// submit-advising-request
//
// The only path that creates a `request` and its `request_item` rows.
// Every selected subject is run through the real engine before any row is
// written, so an invalid subject reaches Faculty's queue already flagged, and
// no client-supplied status is ever trusted.
//
// The rules are NOT reimplemented here. core.js calls the same shared engine
// the website and assess-student run; build.mjs bundles it into dist/index.js,
// which is what gets deployed, so the deployed copy cannot drift.
//
// Body: { items: [{ subjectId, offeringId }], term, year, dryRun? }
// With dryRun: true nothing is written; the answer is what would happen.
// Returns { requestId, items: [{ subjectId, offeringId, valid, reason }], flaggedCount }.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
// @ts-ignore: plain JavaScript, bundled by build.mjs
import core from "./core.js";
// @ts-ignore
import engine from "../../../shared/engine/engine.js";
// @ts-ignore
import start from "../../../shared/js/curriculum/curriculumstart.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

/* The active prospectus a student falls back to when they have none of their
   own. Same rule as CurriculogicPrograms.fallbackProspectus on the website. */
function fallbackProspectus(programId: number | null, actives: { id: number; program_id: number }[]) {
  if (programId !== null && programId !== undefined) {
    return actives.find((p) => p.program_id === programId) ?? null;
  }
  return actives.length === 1 ? actives[0] : null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !anon) {
      console.error("SUPABASE_URL / SUPABASE_ANON_KEY are not set.");
      return json(500, { error: "Server is not configured." });
    }

    const db = createClient(url, anon, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userData, error: authError } = await db.auth.getUser();
    if (authError || !userData?.user) return json(401, { error: "Not signed in." });

    let body: any = null;
    try { body = await req.json(); } catch { /* handled below */ }
    const selections = body?.items;
    if (!Array.isArray(selections) || selections.length === 0) {
      return json(400, { error: "Select at least one subject." });
    }
    const dryRun = body?.dryRun === true;

    const { data: student, error: studentError } = await db
      .from("university_student")
      .select("id, year_level, prospectus_id, program_id, record_verified")
      .eq("user_id", userData.user.id)
      .maybeSingle();
    if (studentError || !student) {
      return json(403, { error: "No student record found for this account." });
    }
    if (!student.record_verified) {
      return json(403, { error: "Your academic record has not been verified yet." });
    }

    // The student's own curriculum, else their programme's active one.
    let prospectusId: number | null = student.prospectus_id ?? null;
    if (prospectusId === null) {
      const { data: actives } = await db.from("prospectus").select("id, program_id").eq("is_active", true);
      prospectusId = fallbackProspectus(student.program_id, actives ?? [])?.id ?? null;
    }
    if (prospectusId === null) {
      return json(403, { error: "No curriculum is assigned to your account yet." });
    }

    const { data: subjects, error: subjectError } = await db.from("subject")
      .select("id, code, title, units, year_level, term, is_elective, elective_type, is_active")
      .eq("prospectus_id", prospectusId);
    if (subjectError) {
      console.error("subjects failed:", subjectError.message);
      return json(500, { error: "Could not load your academic data." });
    }
    const subjectIds = (subjects ?? []).map((s: { id: number }) => s.id);

    const { data: config } = await db.from("system_config")
      .select("current_term, current_academic_year").eq("id", 1).maybeSingle();
    const term = config?.current_term ?? 1;
    const year = config?.current_academic_year ?? new Date().getUTCFullYear();

    // Late enrolment (db/159): once the Registrar closes the term, only a student the Dean allowed may send a plan.
    // No row means open. If the status cannot be read, nothing is sent: a closed term must not open by accident.
    if (!dryRun) {
      const { data: enrolment, error: enrolmentError } = await db.from("enrolment_status")
        .select("is_open").eq("academic_year", year).eq("term", term).maybeSingle();
      if (enrolmentError) {
        console.error("enrolment status failed:", enrolmentError.message);
        return json(500, { error: "Could not check whether enrolment is open. Please try again." });
      }
      if (enrolment?.is_open === false) {
        const { data: late } = await db.from("late_enrolment").select("id")
          .eq("student_id", student.id).eq("academic_year", year).eq("term", term).is("revoked_at", null);
        if (!late?.length) {
          return json(403, {
            error: "Enrolment is closed for this term. Ask the Dean to allow you to enrol late.",
            reason: "enrolment_closed",
          });
        }
      }
    }

    const [rulesRes, offeringsRes, recordsRes, requestsRes] = await Promise.all([
      db.from("prerequisite")
        .select("subject_id, prerequisite_subject_id, requirement_type, rule_type, rule_group, threshold_value")
        .in("subject_id", subjectIds),
      db.from("subject_offering").select("id, subject_id, section, is_open")
        .eq("academic_year", year).eq("term", term),
      db.from("academic_record")
        .select("subject_id, status, grade, grade_points, taken_term, taken_year")
        .eq("student_id", student.id),
      db.from("request")
        .select("id, status, registrar_status, created_at, request_item(subject_id, status)")
        .eq("student_id", student.id)
        .order("created_at", { ascending: false }),
    ]);
    if (rulesRes.error || offeringsRes.error || recordsRes.error) {
      console.error("data load failed:", rulesRes.error, offeringsRes.error, recordsRes.error);
      return json(500, { error: "Could not load your academic data." });
    }
    if (requestsRes.error) {
      console.error("existing request load failed:", requestsRes.error.message);
      return json(500, { error: "Could not verify your existing requests. Please try again." });
    }

    // A curriculum that takes effect in a later year cannot be chosen from by a
    // student with no curriculum of their own or no record yet. If the year
    // cannot be read, nothing is refused on that account.
    const { data: chosenVersion } = await db.from("prospectus")
      .select("academic_year").eq("id", prospectusId).maybeSingle();
    if (start.notStarted({
      curriculumYear: chosenVersion?.academic_year,
      currentYear: year,
      ownProspectus: student.prospectus_id != null,
      recordCount: (recordsRes.data ?? []).length,
    })) {
      return json(403, { error: start.message(chosenVersion.academic_year), reason: "curriculum_not_started" });
    }

    // A second tab or a racing click can still send a subject whose request
    // is already in flight: refuse the whole submission if so.
    const lockedIds = core.lockedSubjectIds(requestsRes.data ?? []);
    const blocked = selections.filter((sel: { subjectId: number }) => lockedIds.has(sel.subjectId));
    if (blocked.length > 0) {
      const byId = new Map((subjects ?? []).map((s: { id: number; code: string }) => [s.id, s]));
      const codes = blocked.map((sel: { subjectId: number }) => (byId.get(sel.subjectId) as any)?.code).filter(Boolean);
      return json(409, {
        error: codes.length
          ? `Already submitted and awaiting a decision: ${codes.join(", ")}. Refresh Build Your Plan and try again.`
          : "One or more selected subjects already have a request awaiting a decision. Refresh Build Your Plan and try again.",
      });
    }

    const idSet = new Set(subjectIds);
    // Full sections the Dean allowed this student into (db/158) count as open. An unreadable table allows nothing.
    const { data: sectionRows } = await db.from("section_override")
      .select("subject_id, section")
      .eq("student_id", student.id).eq("academic_year", year).eq("term", term).is("revoked_at", null);
    const offerings = (offeringsRes.data ?? []).filter((o: { subject_id: number }) => idSet.has(o.subject_id))
      .map((o: { subject_id: number; section: string; is_open: boolean }) =>
        (sectionRows ?? []).some((r: { subject_id: number; section: string }) => r.subject_id === o.subject_id && r.section === o.section)
          ? { ...o, is_open: true } : o);

    // Force unlocks for this student this term (db/135). Optional: an unreadable table unlocks nothing.
    const { data: unlockRows } = await db.from("prerequisite_override")
      .select("subject_id")
      .eq("student_id", student.id).eq("academic_year", year).eq("term", term).is("revoked_at", null);

    const evalInput = {
      unlocked: (unlockRows ?? []).map((r: { subject_id: number }) => r.subject_id),
      student,
      records: recordsRes.data ?? [],
      subjects: subjects ?? [],
      rules: rulesRes.data ?? [],
      offerings, term, selections,
    };
    const evaluated = core.evaluateSelections({ engine }, evalInput);
    const flaggedCount = evaluated.filter((e: { valid: boolean }) => !e.valid).length;

    // A subject that cannot be enrolled in this semester is refused outright
    // rather than flagged for the adviser: it should never reach the queue.
    // A subject with no section posted is refused with its own sentence: there would be no schedule, EDP code or room.
    const noSection = evaluated.filter((e: { noSection?: boolean }) => e.noSection);
    if (noSection.length > 0) {
      const byId = new Map((subjects ?? []).map((s: { id: number; code: string }) => [s.id, s]));
      const codes = noSection.map((e: { subjectId: number }) => (byId.get(e.subjectId) as any)?.code).filter(Boolean);
      return json(422, {
        error: `No section is posted yet for: ${codes.join(", ")}. The schedule for this term is not posted, so these cannot be sent. Try again once the schedule is posted.`,
      });
    }

    const unavailable = evaluated.filter((e: { unavailable?: boolean }) => e.unavailable);
    if (unavailable.length > 0) {
      const byId = new Map((subjects ?? []).map((s: { id: number; code: string }) => [s.id, s]));
      const codes = unavailable.map((e: { subjectId: number }) => (byId.get(e.subjectId) as any)?.code).filter(Boolean);
      return json(422, {
        error: `Not available this semester: ${codes.join(", ")}. Refresh Build Your Plan and choose again.`,
      });
    }

    // The unit limit (db/147). It comes from the curriculum. A plan that needs more units than the student has room for is allowed
    // only when the Dean approved that many extra units this term; the plan then carries the label "Approved overload plan".
    // Optional read: an unreadable table approves nothing.
    const { data: overloadRow } = await db.from("overload_request")
      .select("id, approved_units")
      .eq("student_id", student.id).eq("academic_year", year).eq("term", term).eq("status", "approved").maybeSingle();
    const units = core.unitCheck({ engine }, { ...evalInput, extraUnits: overloadRow?.approved_units ?? 0 });
    if (!units.ok) return json(422, { error: units.error, reason: "over_unit_limit", overBy: units.over });
    const overloadUnits = units.over;

    if (dryRun) return json(200, { requestId: null, items: evaluated, flaggedCount, overloadUnits, dryRun: true });

    // Real submissions only: a student cannot flood their adviser with requests.
    const limit = core.submissionLimit(requestsRes.data ?? []);
    if (!limit.ok) return json(429, { error: limit.error });

    // The re-check and both inserts happen in ONE database transaction behind a per-student lock (db/128), so two
    // submissions sent at the same moment cannot both get through, and a request is never left without its subjects.
    const { data: requestId, error: submitError } = await db.rpc("submit_advising_request", {
      p_prospectus_id: prospectusId,
      p_term: body?.term ?? null,
      p_year: body?.year ?? null,
      p_items: evaluated.map((e: any) => ({
        subject_id: e.subjectId,
        offering_id: e.offeringId,
        status: e.valid ? "valid" : "flagged",
        remarks: e.reason,
      })),
    });
    if (submitError) {
      const known = core.describeSubmitError(submitError.message);
      if (known) return json(known.status, { error: known.error });
      console.error("submit_advising_request failed:", submitError.message);
      return json(500, { error: "Could not create the request." });
    }

    // The plan uses the extra units: say so on the request, so the adviser and the Registrar see "Approved overload plan".
    // This runs with the student's own permissions and a student cannot update a request, so it goes through a database function
    // (db/148) that checks the plan is theirs and that the Dean approved that many units.
    if (overloadUnits > 0 && overloadRow?.id) {
      const { error: labelError } = await db.rpc("label_overload_request", { p_request_id: requestId, p_units: overloadUnits });
      if (labelError) console.error("could not label the overload plan:", labelError.message);
    }

    return json(200, { requestId, items: evaluated, flaggedCount, overloadUnits });
  } catch (err) {
    console.error("Unexpected error in submit-advising-request:", err);
    return json(500, { error: "Something went wrong submitting your request." });
  }
});
