// core.js -- what submit-advising-request decides, apart from the database.
//
// Pure: no network, no Deno. Two decisions live here:
//   1. which subjects already have a request awaiting a decision (so a second
//      submission cannot duplicate them), and
//   2. whether each chosen subject is really open to this student.
//
// The second uses the SAME engine the website and assess-student use
// (shared/engine/engine.js), so a subject the student sees as open is never
// flagged here, and one that is locked never slips through. No client-supplied
// status is trusted.

'use strict';

/* The subjects that are locked by an earlier request. Only the most recent
   request per subject counts, and a subject stays resubmittable when the whole
   plan was sent back by the Registrar or Faculty rejected that item.
   Mirrors computeSubjectLocks() on the website.
   requests: newest first, each { registrar_status, request_item: [{subject_id, status}] } */
function lockedSubjectIds(requests) {
    const latest = new Map();
    for (const req of requests ?? []) {
        // A plan the student took back (db/113) holds nothing: its subjects are free to be requested again.
        if (req.status === 'withdrawn') continue;
        for (const item of req.request_item ?? []) {
            if (!latest.has(item.subject_id)) latest.set(item.subject_id, { req, item });
        }
    }
    const locked = new Set();
    for (const [subjectId, { req, item }] of latest) {
        const sentBack = req.registrar_status === 'rejected';
        const rejected = item.status === 'rejected';
        if (!sentBack && !rejected) locked.add(subjectId);
    }
    return locked;
}

/* How often one student may send a plan. Subjects already awaiting a decision
   are refused separately (lockedSubjectIds); this stops someone from sending
   request after request to flood their adviser's queue.
   requests: the student's requests, any order, each { created_at }.
   Returns { ok: true } or { ok: false, error, retryAfterSeconds }. */
const MAX_PER_DAY = 5;
const MIN_GAP_SECONDS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function submissionLimit(requests, now = Date.now()) {
    const times = (requests ?? [])
        .map(r => new Date(r.created_at).getTime())
        .filter(t => Number.isFinite(t) && t <= now)
        .sort((a, b) => b - a);

    const sinceLast = times.length ? Math.ceil((now - times[0]) / 1000) : Infinity;
    if (sinceLast < MIN_GAP_SECONDS) {
        const wait = MIN_GAP_SECONDS - sinceLast;
        return { ok: false, retryAfterSeconds: wait,
                 error: `Please wait ${wait} second${wait === 1 ? '' : 's'} before sending another request.` };
    }

    const recent = times.filter(t => now - t < DAY_MS);
    if (recent.length >= MAX_PER_DAY) {
        const oldest = recent[MAX_PER_DAY - 1];
        const wait = Math.ceil((oldest + DAY_MS - now) / 1000);
        const hours = Math.ceil(wait / 3600);
        return { ok: false, retryAfterSeconds: wait,
                 error: `You have already sent ${MAX_PER_DAY} requests in the last 24 hours. Try again in about ${hours} hour${hours === 1 ? '' : 's'}, or talk to your adviser.` };
    }
    return { ok: true };
}

/* deps:  { engine }
   input: { student, program, records, subjects, rules, offerings, term, selections }
   selections: [{ subjectId, offeringId }]
   returns [{ subjectId, offeringId, valid, reason }] in the order given. */
function evaluateSelections(deps, input) {
    const { engine } = deps;
    const { student, program, records, subjects, rules, term, selections } = input;
    // a section the Department closed (is_open = false) cannot be chosen
    const offerings = input.offerings.filter(o => o.is_open !== false);

    const result = engine.assess(
        { id: student.id, year_level: student.year_level },
        records,
        { subjects, rules, offerings },
        {
            ...engine.curriculumLimits(subjects),
            unlocked: input.unlocked ?? [],
            term,
            respectOfferings: offerings.length > 0,
        },
    );

    const open = new Map(result.eligible.map(e => [e.subject.id, e]));
    const locked = new Map(result.locked.map(l => [l.subject.id, l]));
    const passed = new Set(result.completed.map(s => s.id));
    const taking = new Set(result.inProgress.map(s => s.id));

    // offering id -> subject id, to check a chosen section belongs to its subject.
    const offeringSubject = new Map(offerings.map(o => [o.id, o.subject_id]));

    const picked = new Set(selections.map(sel => sel.subjectId));

    return selections.map(sel => {
        const base = { subjectId: sel.subjectId, offeringId: sel.offeringId ?? null };
        const no = (reason) => ({ ...base, valid: false, reason });

        if (passed.has(sel.subjectId)) return no('This subject is already passed.');
        if (taking.has(sel.subjectId)) return no('This subject is already in progress.');

        if (locked.has(sel.subjectId)) {
            const unmet = (locked.get(sel.subjectId).unmet ?? []).map(u => u.detail).join(' ');
            return no(unmet || 'Requirements for this subject are not met.');
        }
        if (!open.has(sel.subjectId)) return no('Subject not found in the current curriculum.');

        // Eligible is not enough: it must be something that can be enrolled in this semester.
        const entry = open.get(sel.subjectId);
        if (entry.availableThisTerm === false) {
            const why = entry.scheduleState === 'not-run'
                ? 'The department is not running this subject this term.'
                : entry.subject.year_level == null
                    ? 'No section is open for this elective this term.'
                    : 'This subject belongs to another semester and has no section this term.';
            return { ...no(why), unavailable: true };
        }

        // A subject with no section cannot be enrolled in: without one the enrollment form has no schedule, no EDP code and
        // no room, and the adviser would be approving a plan that cannot be printed. Refused here, for every client.
        if (base.offeringId == null) {
            return { ...no(`No section is posted for ${entry.subject.code} yet.`), unavailable: true, noSection: true };
        }

        // A subject that must be taken together with another needs it in the same request.
        const missing = (entry.alongside ?? []).filter(a => !picked.has(a.id));
        if (missing.length) {
            return no(`${entry.subject.code} must be taken together with ${missing.map(m => m.code).join(' and ')}. Add it to the same request.`);
        }

        if (base.offeringId != null && offeringSubject.get(base.offeringId) !== sel.subjectId) {
            return no('The chosen section is not offered for this subject this term.');
        }
        return { ...base, valid: true, reason: null };
    });
}

/* The unit check of a submission (db/147). The limit comes from the curriculum (nothing is typed in); a plan that needs more units than
   the student has room for is allowed only when the Dean approved that many extra units this term.
   available: the room the engine finds with the plain limit (limit minus the units already being taken); extra: the approved units. */
function planUnits({ selectedUnits, available, extra }) {
    const room = Math.max(0, Number(available) || 0);
    const over = Math.max(0, (Number(selectedUnits) || 0) - room);
    const allowed = Math.max(0, Math.floor(Number(extra) || 0));
    const s = (n) => (n === 1 ? '' : 's');
    if (over === 0) return { ok: true, over: 0 };
    if (allowed === 0) {
        return { ok: false, over, error: `These subjects are ${over} unit${s(over)} over your limit of ${room}. Ask the Dean for an overload first (Request overload in Build your plan).` };
    }
    if (over > allowed) {
        return { ok: false, over, error: `These subjects are ${over} unit${s(over)} over your limit of ${room}, but the Dean approved ${allowed} extra. Remove ${over - allowed} unit${s(over - allowed)} or ask the Dean for more.` };
    }
    return { ok: true, over };
}

/* deps: { engine }; input: as evaluateSelections, plus extraUnits. The room is measured WITHOUT the extra units, so the label can say how
   many of them the plan really uses. */
function unitCheck(deps, input) {
    const { engine } = deps;
    const { student, records, subjects, rules, term, selections } = input;
    const offerings = input.offerings.filter(o => o.is_open !== false);
    const result = engine.assess(
        { id: student.id, year_level: student.year_level },
        records,
        { subjects, rules, offerings },
        { ...engine.curriculumLimits(subjects), unlocked: input.unlocked ?? [], term, respectOfferings: offerings.length > 0 },
    );
    const byId = new Map(subjects.map(s => [s.id, s]));
    const picked = [...new Set(selections.map(sel => sel.subjectId))];
    const selectedUnits = picked.reduce((t, id) => t + (Number(byId.get(id)?.units) || 0), 0);
    return { ...planUnits({ selectedUnits, available: result.availableUnits, extra: input.extraUnits }), selectedUnits, available: result.availableUnits };
}

/* What the database function submit_advising_request (db/128) answers when it refuses, turned into the HTTP status and
   the sentence the student reads. The function re-checks inside a lock, so these are the cases where two submissions
   raced: the same sentences the early checks above give.
   message: the error message from the database. Returns { status, error } or null if it is not one of ours. */
function describeSubmitError(message) {
    const m = String(message ?? '');
    let hit;
    if ((hit = m.match(/ALREADY_SUBMITTED:(.*)$/))) {
        const codes = hit[1].trim();
        return { status: 409, error: codes
            ? `Already submitted and awaiting a decision: ${codes}. Refresh Build Your Plan and try again.`
            : 'One or more selected subjects already have a request awaiting a decision. Refresh Build Your Plan and try again.' };
    }
    if ((hit = m.match(/RATE_GAP:(\d+)/))) {
        const wait = Number(hit[1]);
        return { status: 429, error: `Please wait ${wait} second${wait === 1 ? '' : 's'} before sending another request.` };
    }
    if ((hit = m.match(/RATE_DAY:(\d+)/))) {
        const hours = Number(hit[1]);
        return { status: 429, error: `You have already sent ${MAX_PER_DAY} requests in the last 24 hours. Try again in about ${hours} hour${hours === 1 ? '' : 's'}, or talk to your adviser.` };
    }
    if (/NOT_A_STUDENT/.test(m)) return { status: 403, error: 'No student record found for this account.' };
    if (/NO_ITEMS/.test(m)) return { status: 400, error: 'Select at least one subject.' };
    return null;
}

module.exports = { lockedSubjectIds, evaluateSelections, planUnits, unitCheck, submissionLimit, describeSubmitError, MAX_PER_DAY, MIN_GAP_SECONDS };
