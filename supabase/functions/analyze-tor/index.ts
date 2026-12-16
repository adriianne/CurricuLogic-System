// analyze-tor
// Reads a student's Transcript of Records (PDF or photo) with Gemini and SUGGESTS which subjects of their curriculum each
// line could count for. It saves nothing: the Dean checks and edits the lines, and crediting goes through registrar_credit_many.
//
// Deploy with three files: index.ts, ../_shared/geminicall.mjs and ../_shared/torjudge.mjs. JWT check on; secret GEMINI_API_KEY.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { BUSY_MESSAGE, callGemini } from "./geminicall.mjs";
import { cleanSubjects, promptFor, readAnswer } from "./torjudge.mjs";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const MAX_REQUEST_BYTES = 10_000_000;
const MAX_BASE64_CHARS = 9_000_000; // about 6.5 MB of file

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
  try {
    const denied = await rejectCaller(req);
    if (denied) return denied;
    if (Number(req.headers.get("content-length") ?? "0") > MAX_REQUEST_BYTES) return reply(413, { error: "That file is too large (6 MB maximum)." });

    const { fileBase64, mimeType, subjects } = await req.json();
    if (typeof fileBase64 !== "string" || !fileBase64 || !TYPES.includes(mimeType)) return reply(400, { error: "Use a PDF, JPEG or PNG file." });
    if (fileBase64.length > MAX_BASE64_CHARS) return reply(413, { error: "That file is too large (6 MB maximum)." });
    const list = cleanSubjects(subjects);
    if (!list.length) return reply(400, { error: "This student has no subjects left to credit." });

    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) return reply(500, { error: "Server is not configured for document analysis." });

    const call = await callGemini({
      apiKey,
      body: {
        contents: [{ parts: [{ text: promptFor(list) }, { inline_data: { mime_type: mimeType, data: fileBase64 } }] }],
        generationConfig: { temperature: 0, responseMimeType: "application/json", maxOutputTokens: 16384 },
      },
      models: ["gemini-flash-latest", "gemini-3.1-flash-lite", "gemini-flash-lite-latest"],
    });
    if (!call.ok) {
      console.error("Giving up:", call.detail);
      return reply(call.busy ? 503 : 502, { error: call.busy ? BUSY_MESSAGE : "The AI could not read the file. Try again." });
    }
    const answer = readAnswer(call.data?.candidates?.[0]?.content?.parts?.[0]?.text, list);
    return answer.ok ? reply(200, { lines: answer.lines }) : reply(422, { error: answer.error });
  } catch (err) {
    console.error("analyze-tor:", err);
    return reply(500, { error: "Something went wrong while reading the file." });
  }
});
