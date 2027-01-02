// analyze-tor
// Reads a student's Transcript of Records (photos or a PDF) with Gemini and SUGGESTS which subject of the curriculum each
// line could count for. It saves nothing: the page applies the rules, the Dean approves each line, and crediting goes
// through registrar_credit_many.
//
// Deployed (seen answering on 28 Dec 2026). See docs/HANDOFF.md, entry 12. To deploy again, upload three files side by side: index.ts, ../_shared/geminicall.mjs and
// ../_shared/torjudge.mjs. JWT check on; uses the existing secret GEMINI_API_KEY.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { BUSY_MESSAGE, callGeminiHedged, DEFAULT_MODELS } from "./geminicall.mjs";
import { checkFiles, cleanPassed, cleanSubjects, failureMessage, MAX_BASE64_CHARS, promptFor, readAnswer, textOf, worth } from "./torjudge.mjs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// The same order as analyze-curriculum-document: the most accurate model first.
const MODELS = ["gemini-flash-latest", ...DEFAULT_MODELS.filter((m) => m !== "gemini-flash-latest")];
const TOTAL_MS = 140_000;     // the platform stops a function at 150 s, counted from when the request arrived
const MIN_CALL_MS = 25_000;

// Only an approved Department account. The anon key is a validly signed token, so the JWT check alone is not enough.
async function rejectCaller(req: Request): Promise<Response | null> {
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return reply(500, { error: "Server is not configured." });
  const noSession = { auth: { persistSession: false, autoRefreshToken: false } };
  const asCaller = createClient(url, anon, { ...noSession, global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data, error } = await asCaller.auth.getUser();
  if (error || !data?.user) return reply(401, { error: "Not signed in." });
  const { data: row } = await createClient(url, service, noSession)
    .from("department_staff").select("id").eq("user_id", data.user.id).eq("is_approved", true).maybeSingle();
  return row ? null : reply(403, { error: "Not allowed." });
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const startedAt = Date.now();
  try {
    const denied = await rejectCaller(req);
    if (denied) return denied;
    if (Number(req.headers.get("content-length") ?? "0") > MAX_BASE64_CHARS + 500_000) {
      return reply(413, { error: "Those files are too large together. Send fewer pages at a time." });
    }

    const { files, subjects, passed } = await req.json();
    const bad = checkFiles(files);
    if (bad) return reply(400, { error: bad });
    const list = cleanSubjects(subjects);
    const had = cleanPassed(passed);
    if (!list.length) return reply(400, { error: "This student has no subjects left to credit." });

    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) return reply(500, { error: "Server is not configured for document analysis." });
    const left = TOTAL_MS - (Date.now() - startedAt);
    if (left < MIN_CALL_MS) return reply(503, { error: BUSY_MESSAGE });

    const call = await callGeminiHedged({
      apiKey,
      models: MODELS,
      deadlineMs: left,
      accept: (data: unknown) => worth(data, list, had),
      body: {
        contents: [{
          parts: [
            ...files.flatMap((f: { mimeType: string; data: string }, i: number) => [
              { text: `File ${i + 1}:` },
              { inline_data: { mime_type: f.mimeType, data: f.data } },
            ]),
            { text: promptFor(list, had) },
          ],
        }],
        generationConfig: { temperature: 0, responseMimeType: "application/json", maxOutputTokens: 32768 },
      },
    });
    if (!call.ok) {
      console.error("Giving up:", call.detail);
      return reply(call.busy ? 503 : 502, { error: failureMessage(call, BUSY_MESSAGE) });
    }
    // Never log what was read: it is a student's record.
    const { ok, ...answer } = readAnswer(textOf(call.data), list, had) as { ok: boolean; error?: string; lines?: unknown[] };
    console.log(`Answered by ${call.model} after ${Math.round((Date.now() - startedAt) / 1000)} s; lines: ${answer.lines?.length ?? 0}`);
    return ok ? reply(200, answer) : reply(422, answer);
  } catch (err) {
    console.error("analyze-tor:", (err as Error)?.name);
    return reply(500, { error: "Something went wrong while reading the transcript." });
  }
});
