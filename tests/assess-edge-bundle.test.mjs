// assess-edge-bundle.test.mjs
// Runs the REAL deployed bundle of assess-student (supabase/functions/assess-student/dist/index.js) in Node, with the Deno server and the
// Supabase client replaced by stand-ins and a small fake database. The real engine, core and index code run. It checks that the unit limit
// Cura and the phone app plan with includes the extra units the Dean approved (db/147), and only those.
//
//   node --test tests/assess-edge-bundle.test.mjs

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const bundleSource = readFileSync(new URL('../supabase/functions/assess-student/dist/index.js', import.meta.url), 'utf8');

const state = { tables: {}, user: { id: 'u1' } };
function builder(table) {
    const filters = [];
    let max = null;
    const rows = () => {
        let out = (state.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        if (max != null) out = out.slice(0, max);
        return out;
    };
    const b = {
        select() { return b; },
        eq(col, val) { filters.push((r) => r[col] === val); return b; },
        in(col, vals) { filters.push((r) => vals.includes(r[col])); return b; },
        is(col, val) { filters.push((r) => (val === null ? r[col] == null : r[col] === val)); return b; },
        not(col, op, val) { if (op === 'is' && val === null) filters.push((r) => r[col] != null); return b; },
        order() { return b; },
        limit(n) { max = n; return b; },
        maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }); },
        then(res, rej) { return Promise.resolve({ data: rows(), error: null }).then(res, rej); },
    };
    return b;
}
const fakeClient = () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: state.user ? null : { message: 'no user' } }) },
    from: (table) => builder(table),
    rpc: async () => ({ data: null, error: null }),
});

let handler;
before(async () => {
    globalThis.Deno = { env: { get: (k) => (k === 'SUPABASE_URL' ? 'http://fake' : 'fake-key') } };
    globalThis.__serve = (fn) => { handler = fn; };
    globalThis.__createClient = () => fakeClient();
    const src = bundleSource
        .replace(/^import \{ serve \} from "https:\/\/deno\.land[^\n]*\n/m, 'const serve = globalThis.__serve;\n')
        .replace(/^import \{ createClient \} from "npm:@supabase\/supabase-js@2";\n/m, 'const createClient = globalThis.__createClient;\n');
    assert.ok(!/^import /m.test(src), 'both imports were replaced');
    await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
    assert.equal(typeof handler, 'function');
});

/* the curriculum: two years, four regular semesters of 4 subjects x 3 units = 12 units each, so the limit is 12; every subject has a section this term.
   Subjects S10-S13 and S20-S23 are year 1 (terms 1 and 2); T10-T13 and T20-T23 are year 2. */
function seed({ approved = null } = {}) {
    const subjects = [];
    let id = 1;
    for (const [year, tag] of [[1, 'S'], [2, 'T']]) for (const term of [1, 2]) for (let i = 0; i < 4; i++) subjects.push({ id: id++, code: `${tag}${term}${i}`, title: 'T', units: 3, year_level: year, term, is_elective: false, elective_type: null, is_active: true });
    state.tables = {
        university_student: [{ id: 'S1', user_id: 'u1', student_id: '24000001', first_name: 'Test', last_name: 'Student', year_level: 1, is_approved: true, record_verified: true, prospectus_id: 30, program_id: 1 }],
        program: [{ id: 1, code: 'BSIT', name: 'BS IT' }],
        prospectus: [{ id: 30, program_id: 1, academic_year: 2024, is_active: true }],
        subject: subjects.map((s) => ({ ...s, prospectus_id: 30 })),
        system_config: [{ id: 1, current_term: 1, current_academic_year: 2026 }],
        prerequisite: [],
        subject_offering: subjects.map((s) => ({ id: 100 + s.id, subject_id: s.id, section: 'BSIT-1A', meeting_type: 'LEC', schedule_days: 'MW', start_time: '08:00:00', end_time: '09:30:00', room: 'R1', edp_code: String(11100 + s.id), is_open: true, academic_year: 2026, term: 1 })),
        academic_record: [],
        student_preference: [],
        request: [],
        request_item: [],
        prerequisite_override: [],
        overload_request: approved ? [{ id: 7, student_id: 'S1', academic_year: 2026, term: 1, status: 'approved', approved_units: approved }] : [],
    };
    state.user = { id: 'u1' };
}
const assess = async () => {
    const res = await handler(new Request('http://fake/', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: '{}' }));
    return { status: res.status, body: await res.json() };
};

describe('the limit Cura and the phone app plan with', () => {
    beforeEach(() => seed());
    test('without an approval it is the curriculum\'s limit: 12 units', async () => {
        const r = await assess();
        assert.equal(r.status, 200);
        assert.equal(r.body.assessed !== false, true);
        assert.equal(r.body.load.maxUnits, 12);
        assert.equal(r.body.load.availableUnits, 12);
        assert.equal(r.body.load.overloadUnits, 0);
        assert.ok(r.body.load.recommendedUnits <= 12);
    });
    test('with 3 approved extra units it is 15', async () => {
        seed({ approved: 3 });
        const r = await assess();
        assert.equal(r.body.load.maxUnits, 15);
        assert.equal(r.body.load.availableUnits, 15);
        assert.equal(r.body.load.overloadUnits, 3);
    });
    test('the team\'s scenario: a student with a failed subject has room for it plus the regular semester only with the approved overload', async () => {
        // a 2nd-year student who passed everything in year 1 except S20 (1st year, 2nd semester), which they failed
        const history = () => [1, 2, 3, 4, 6, 7, 8].map((subject_id) => ({ student_id: 'S1', subject_id, status: 'PASSED', grade: '2.00', grade_points: 2, taken_term: 1, taken_year: 2025 }))
            .concat([{ student_id: 'S1', subject_id: 5, status: 'FAILED', grade: '5.00', grade_points: 5, taken_term: 2, taken_year: 2025 }]);
        const run = async (approved) => {
            seed({ approved });
            state.tables.academic_record = history();
            state.tables.university_student[0].year_level = 2;
            return (await assess()).body;
        };
        const without = await run(null);
        const withIt = await run(3);
        // the retake (3 units) and the regular semester of year 2 (12 units) are 15 units: room for 12 without approval, 15 with it
        assert.equal(without.load.availableUnits, 12);
        assert.equal(withIt.load.availableUnits, 15);
        for (const body of [without, withIt]) {
            assert.ok(body.recommended.some((x) => x.code === 'S20' && x.retake), 'the failed subject is suggested as a retake');
            assert.equal(body.alsoOpen.filter((x) => /^T1/.test(x.code)).length, 4, 'the year 2 semester is open to choose');
        }
        assert.ok(withIt.load.recommendedUnits <= 15 && without.load.recommendedUnits <= 12);
    });
    test('an approval that is waiting, declined, cancelled, from another term or another student changes nothing', async () => {
        for (const change of [{ status: 'pending' }, { status: 'declined' }, { status: 'cancelled' }, { term: 2 }, { academic_year: 2025 }, { student_id: 'S2' }]) {
            seed({ approved: 3 });
            Object.assign(state.tables.overload_request[0], change);
            const r = await assess();
            assert.equal(r.body.load.maxUnits, 12, JSON.stringify(change));
            assert.equal(r.body.load.overloadUnits, 0, JSON.stringify(change));
        }
    });
    test('units already being taken still count against the raised limit', async () => {
        seed({ approved: 3 });
        state.tables.academic_record = [{ student_id: 'S1', subject_id: 8, status: 'ENROLLED', grade: null, grade_points: null, taken_term: 1, taken_year: 2026 }];     // 3 units being taken now
        const r = await assess();
        assert.equal(r.body.load.maxUnits, 15);
        assert.equal(r.body.load.enrolledUnits, 3);
        assert.equal(r.body.load.availableUnits, 12);
    });
    test('someone not signed in is refused', async () => {
        seed();
        state.user = null;
        assert.equal((await assess()).status, 401);
    });
});
