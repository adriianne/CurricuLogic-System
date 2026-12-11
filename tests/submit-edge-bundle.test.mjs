// submit-edge-bundle.test.mjs
// Runs the REAL deployed bundle of submit-advising-request (supabase/functions/submit-advising-request/dist/index.js) in Node, with the two
// imports replaced by stand-ins (Deno's server and the Supabase client) and a small fake database. Nothing is mocked inside the function:
// the real engine, core and the real index code run. It checks the unit limit and the overload label (db/147, db/148).
//
//   node --test tests/submit-edge-bundle.test.mjs

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const bundleSource = readFileSync(new URL('../supabase/functions/submit-advising-request/dist/index.js', import.meta.url), 'utf8');

/* ---- a fake database: the tables as arrays; a query builder that filters like PostgREST does ---- */
const state = { tables: {}, rpcCalls: [], user: { id: 'u1' }, rpcErrors: {} };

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
    rpc: async (name, args) => {
        state.rpcCalls.push({ name, args });
        if (state.rpcErrors[name]) return { data: null, error: { message: state.rpcErrors[name] } };
        return { data: name === 'submit_advising_request' ? 501 : { ok: true }, error: null };
    },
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

/* the curriculum: 1st year, two regular semesters of 4 subjects x 3 units = 12 units, so the limit is 12 */
function seed({ approved = null } = {}) {
    const subjects = [];
    let id = 1;
    for (const term of [1, 2]) for (let i = 0; i < 4; i++) subjects.push({ id: id++, code: `S${term}${i}`, title: 'T', units: 3, year_level: 1, term, is_elective: false, elective_type: null, is_active: true });
    state.tables = {
        university_student: [{ id: 'S1', user_id: 'u1', year_level: 1, prospectus_id: 30, program_id: 1, record_verified: true }],
        prospectus: [{ id: 30, program_id: 1, academic_year: 2024, is_active: true }],
        subject: subjects.map((s) => ({ ...s, prospectus_id: 30 })),
        system_config: [{ id: 1, current_term: 1, current_academic_year: 2026 }],
        prerequisite: [],
        subject_offering: subjects.map((s) => ({ id: 100 + s.id, subject_id: s.id, is_open: true, academic_year: 2026, term: 1 })),
        academic_record: [],
        request: [],
        prerequisite_override: [],
        overload_request: approved ? [{ id: 7, student_id: 'S1', academic_year: 2026, term: 1, status: 'approved', approved_units: approved }] : [],
    };
    state.rpcCalls = [];
    state.rpcErrors = {};
    state.user = { id: 'u1' };
}
const pick = (ids) => ids.map((subjectId) => ({ subjectId, offeringId: 100 + subjectId }));
const call = async (items, extra = {}) => {
    const res = await handler(new Request('http://fake/', { method: 'POST', headers: { Authorization: 'Bearer t' }, body: JSON.stringify({ items, term: 1, year: 2026, ...extra }) }));
    return { status: res.status, body: await res.json() };
};

describe('the unit limit on submit (it is read from the curriculum: here 12 units)', () => {
    beforeEach(() => seed());
    test('a plan within the limit is accepted and is not labelled', async () => {
        const r = await call(pick([1, 2, 3, 4]));
        assert.equal(r.status, 200);
        assert.equal(r.body.requestId, 501);
        assert.equal(r.body.overloadUnits, 0);
        assert.deepEqual(state.rpcCalls.map((c) => c.name), ['submit_advising_request']);
    });
    test('a plan over the limit with no approval is refused before anything is saved', async () => {
        const r = await call(pick([1, 2, 3, 4, 5]));
        assert.equal(r.status, 422);
        assert.equal(r.body.reason, 'over_unit_limit');
        assert.equal(r.body.overBy, 3);
        assert.match(r.body.error, /3 units over your limit of 12/);
        assert.match(r.body.error, /Ask the Dean for an overload/);
        assert.equal(state.rpcCalls.length, 0, 'nothing was saved');
    });
});

describe('with an overload the Dean approved', () => {
    test('a plan over the limit by the approved units is accepted and labelled through db/148', async () => {
        seed({ approved: 3 });
        const r = await call(pick([1, 2, 3, 4, 5]));
        assert.equal(r.status, 200);
        assert.equal(r.body.requestId, 501);
        assert.equal(r.body.overloadUnits, 3);
        assert.deepEqual(state.rpcCalls.map((c) => c.name), ['submit_advising_request', 'label_overload_request']);
        assert.deepEqual(state.rpcCalls[1].args, { p_request_id: 501, p_units: 3 });
    });
    test('a plan that uses only part of the approval is labelled with the units it really uses', async () => {
        seed({ approved: 6 });
        const r = await call(pick([1, 2, 3, 4, 5]));
        assert.equal(r.body.overloadUnits, 3);
        assert.deepEqual(state.rpcCalls[1].args, { p_request_id: 501, p_units: 3 });
    });
    test('a plan within the limit is not labelled even when an overload is approved', async () => {
        seed({ approved: 3 });
        const r = await call(pick([1, 2, 3]));
        assert.equal(r.status, 200);
        assert.equal(r.body.overloadUnits, 0);
        assert.deepEqual(state.rpcCalls.map((c) => c.name), ['submit_advising_request']);
    });
    test('a plan over by MORE than the approval is refused, and says how much to remove', async () => {
        seed({ approved: 2 });
        const r = await call(pick([1, 2, 3, 4, 5]));
        assert.equal(r.status, 422);
        assert.match(r.body.error, /Dean approved 2 extra/);
        assert.match(r.body.error, /Remove 1 unit /);
        assert.equal(state.rpcCalls.length, 0);
    });
    test('an approval from another term does not count', async () => {
        seed({ approved: 3 });
        state.tables.overload_request[0].term = 2;
        const r = await call(pick([1, 2, 3, 4, 5]));
        assert.equal(r.status, 422);
    });
    test('a request that is only waiting, declined or cancelled does not count', async () => {
        for (const status of ['pending', 'declined', 'cancelled']) {
            seed({ approved: 3 });
            state.tables.overload_request[0].status = status;
            assert.equal((await call(pick([1, 2, 3, 4, 5]))).status, 422, status);
        }
    });
    test('another student\'s approval does not count', async () => {
        seed({ approved: 3 });
        state.tables.overload_request[0].student_id = 'S2';
        assert.equal((await call(pick([1, 2, 3, 4, 5]))).status, 422);
    });
    test('the dry run answers the same, saves nothing, and reports the extra units', async () => {
        seed({ approved: 3 });
        const r = await call(pick([1, 2, 3, 4, 5]), { dryRun: true });
        assert.equal(r.status, 200);
        assert.equal(r.body.dryRun, true);
        assert.equal(r.body.overloadUnits, 3);
        assert.equal(state.rpcCalls.length, 0);
        seed();
        assert.equal((await call(pick([1, 2, 3, 4, 5]), { dryRun: true })).status, 422);
    });
    test('if labelling fails the plan is still sent (the adviser still sees the subjects), and the failure is logged', async () => {
        seed({ approved: 3 });
        state.rpcErrors.label_overload_request = 'This plan is already labelled.';
        const errors = [];
        const original = console.error;
        console.error = (...a) => errors.push(a.join(' '));
        try {
            const r = await call(pick([1, 2, 3, 4, 5]));
            assert.equal(r.status, 200);
            assert.equal(r.body.requestId, 501);
        } finally { console.error = original; }
        assert.ok(errors.some((e) => /could not label the overload plan/.test(e)));
    });
});

describe('the rest of the function still behaves', () => {
    test('someone not signed in is refused', async () => {
        seed();
        state.user = null;
        assert.equal((await call(pick([1]))).status, 401);
    });
    test('a plan with nothing in it is refused', async () => {
        seed();
        assert.equal((await call([])).status, 400);
    });
    test('the label is written only through the database function, never by updating the request directly', () => {
        assert.match(bundleSource, /rpc\("label_overload_request"/);
        assert.doesNotMatch(bundleSource, /from\("request"\)\s*\.update/);
    });
});
