// studenttypes.test.mjs
// Finding transferees, shiftees and returnees (db/154): the claim on the registration page, the Registrar's list and dashboard,
// the Admin's bulk upload column; and what happens when the type a student gave is wrong.
//
//   node --test tests/studenttypes.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../shared/js/records/credits.js');
const E = require('../shared/engine/engine.js');
const SL = require('../shared/js/records/studentlist.js');
const DS = require('../shared/js/records/dashboardsummary.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const { assess, PASSED, FAILED } = E;

/* ---- a box that is just enough like a DOM element for the credits card ---- */
function box() { const h = {}; return { innerHTML: '', addEventListener: (t, f) => { h[t] = f; }, querySelector: () => null, fire: (t, target) => h[t]({ target }) }; }
const el = (cr, extra = {}) => ({ dataset: { cr, ...extra.dataset }, tagName: extra.tag ?? 'BUTTON', value: extra.value ?? '', closest() { return this; } });
const tick = () => new Promise((r) => setTimeout(r, 0));
const type = async (b, key, value) => { b.fire('input', el(key, { tag: 'INPUT', value })); await tick(); };
const mounted = async (seed, opts = {}) => { const b = box(); const api = C.memoryApi(seed); C.mount({ api, studentId: 's1', container: b, ...opts }); await tick(); await tick(); return { b, api }; };

describe('the registration page asks what fits, and only records a claim', () => {
    const html = read('features/auth/html/registerpage.html');
    const js = read('shared/js/accounts/register.js');

    test('an optional answer with three choices, and the programme field for a shiftee that starts hidden', () => {
        const sel = html.slice(html.indexOf('id="situation"'), html.indexOf('</select>', html.indexOf('id="situation"')));
        for (const v of ['transferee', 'shiftee', 'returnee']) assert.ok(sel.includes(`value="${v}"`), v);
        assert.match(html, /id="previous-wrap" hidden/);
        assert.match(html, /They confirm it against your papers/);
    });

    test('it sends claimed_type and claimed_previous_program, never the real type', () => {
        assert.ok(js.includes('row.claimed_type = situation();'));
        assert.ok(js.includes('row.claimed_previous_program = previousProgram();'));
        assert.ok(!/row\.student_type|row\.previous_program/.test(js));
        assert.ok(js.includes("const SITUATIONS = ['transferee', 'shiftee', 'returnee'];"));
    });

    test('a shiftee must name the programme before anything is created', () => {
        const validate = js.slice(js.indexOf('function validate()'), js.indexOf('/* ---------- submit ---------- */'));
        assert.match(validate, /situation\(\) === 'shiftee' && \(previousProgram\(\)\.length < 2/);
    });
});

describe('the database file', () => {
    const sql = read('db/154_claimed_type.sql');
    test('the claim is limited to three values and is cleared when answered; only the Registrar can answer', () => {
        assert.match(sql, /claimed_type in \('returnee', 'transferee', 'shiftee'\)/);
        assert.match(sql, /registrar_resolve_claim/);
        assert.match(sql, /not exists \(select 1 from public\.registrar_staff|exists \(select 1 from public\.registrar_staff where user_id = auth\.uid\(\) and is_approved\)/);
        assert.ok(sql.includes("'CONFIRM_STUDENT_CLAIM'") && sql.includes("'DISMISS_STUDENT_CLAIM'"));
        assert.ok(read('db/154_rollback.sql').includes('drop function if exists public.registrar_resolve_claim'));
        assert.ok(read('db/tools/test_154_body.sql').includes('TEST 154 REPORT'));
    });
    test('the claim never sets the type or a credit by itself', () => {
        assert.ok(!/insert into public\.academic_record|insert into public\.subject_credit/.test(sql));
        assert.ok(!/student_type\s*=\s*new\.claimed_type/.test(sql));
    });
});

describe('the Registrar sees them: tags, filters and the dashboard', () => {
    const js = read('features/registrar/registrardashboard.js');
    test('the list asks for the columns, counts each kind, and filters by them', () => {
        assert.match(js, /student_type, previous_program, claimed_type, claimed_previous_program';/);
        for (const k of ['transferee', 'shiftee', 'returnee', 'claims', 'needscredits']) assert.ok(js.includes(`'${k}'`), k);
        assert.ok(js.includes('NEEDS_CREDITS'));
        assert.ok(js.includes("q = q.not('claimed_type', 'is', null);"));
        assert.ok(js.includes("window.addEventListener('attn-filter'"));
    });
    test('each row carries a tag for the type, and a different one for what the student said', () => {
        assert.ok(js.includes('function typeTag(s)'));
        assert.match(js, /Says: \$\{escapeHtml\(cap\(s\.claimed_type\)\)\}/);
        assert.ok(js.includes('<strong>${escapeHtml(fullName(s) || \'—\')}</strong>${typeTag(s)}'));
    });
    test('the dashboard lists students to check and students with no credits, each opening the list already filtered', () => {
        assert.match(js, /filter: 'claims'/);
        assert.match(js, /filter: 'needscredits'/);
        const html = DS.itemsHtml([{ level: 'near', title: 'x', go: '#students', label: 'Review', filter: 'claims' }], (s) => String(s));
        assert.match(html, /data-attn-go="#students" data-attn-filter="claims"/);
        assert.ok(!DS.itemsHtml([{ level: 'info', title: 'y', go: '#x' }], (s) => String(s)).includes('data-attn-filter'));
    });
});

describe('the Admin bulk upload', () => {
    const js = read('features/admin/admindashboard.js');
    test('two optional columns, checked before anything is created, and applied right after each account', () => {
        assert.ok(js.includes("'student_type', 'previous_program'"));
        assert.match(js, /Student type must be transferee, shiftee or blank\./);
        assert.match(js, /A shiftee needs the programme they shifted from/);
        assert.match(js, /Student type is only for students\./);
        assert.ok(js.indexOf("rpc('create_user_account', params)") < js.indexOf("supabase.rpc('set_student_background',\n                        { p_student_id: data?.student_id ?? row.studentId"));
    });
});

describe('the credits card answers a claim', () => {
    test('confirming a claim sets the type and clears the banner', async () => {
        const { b, api } = await mounted({ claimed: 'transferee' });
        assert.match(b.innerHTML, /The student says they are a transferee/);
        assert.match(b.innerHTML, /Confirm as transferee/);
        b.fire('click', el('claim-yes')); await tick(); await tick(); await tick(); await tick();
        assert.equal(api.state.type, 'transferee');
        assert.ok(!b.innerHTML.includes('The student says'));
        assert.match(b.innerHTML, /Confirmed: Transferee/);
    });

    test('dismissing needs no reason and leaves the type as it was', async () => {
        const { b, api } = await mounted({ claimed: 'shiftee', claimedPrevious: 'BS Information Systems' });
        b.fire('click', el('claim-dismiss')); await tick();
        await type(b, 'claim-reason', 'xx');
        b.fire('click', el('claim-dismiss-yes')); await tick();
        assert.match(b.innerHTML, /reason is optional/);
        assert.equal(api.state.claimed, 'shiftee');
        await type(b, 'claim-reason', 'Papers show a regular student');
        b.fire('click', el('claim-dismiss-yes')); await tick(); await tick(); await tick(); await tick();
        assert.equal(api.state.claimed, null);
        assert.equal(api.state.type, 'regular');
    });

    test('a shiftee claim with no programme asks the Registrar for one', async () => {
        const { b, api } = await mounted({ claimed: 'shiftee' });
        b.fire('click', el('claim-yes')); await tick();
        assert.match(b.innerHTML, /Name the programme the student shifted from/);
        assert.equal(api.state.type, 'regular');
        await type(b, 'claim-prev', 'BS Computer Science');
        b.fire('click', el('claim-yes')); await tick(); await tick(); await tick(); await tick();
        assert.equal(api.state.type, 'shiftee');
        assert.equal(api.state.previous, 'BS Computer Science');
    });

    test('the Dean sees the claim but cannot answer it', async () => {
        const { b } = await mounted({ claimed: 'transferee' }, { role: 'dept' });
        assert.match(b.innerHTML, /The student says they are a transferee/);
        assert.ok(!b.innerHTML.includes('data-cr="claim-yes"'));
    });
});

/* ---------------------------------------------------------------------------------------------------------------------------------------
   What if the student chose "regular" (or something else) and the real status is different?
   The type is only a label: what the system DOES depends on the passed subjects. So the right answer is always the same: the Registrar
   sets the type, credits the old subjects, and the engine follows the credits. */
describe('wrong or missing type: the scenarios', () => {
    // a small curriculum: A and B open; C needs A; D needs B; E needs C and D
    let id = 1;
    const subj = (code, year, term, units = 3) => ({ id: id++, code, title: code, units, year_level: year, term, is_elective: false });
    const A = subj('A', 1, 1), B = subj('B', 1, 1), Cc = subj('C', 1, 2), D = subj('D', 1, 2), Ee = subj('E', 2, 1);
    const rule = (s, req, g = 1) => ({ subject_id: s.id, prerequisite_subject_id: req.id, requirement_type: 'prerequisite', rule_type: 'and', rule_group: g, threshold_value: null });
    const kb = { subjects: [A, B, Cc, D, Ee], rules: [rule(Cc, A), rule(D, B), rule(Ee, Cc), rule(Ee, D)], offerings: [] };
    const opts = { respectOfferings: false };
    const stu = { id: 's', year_level: 1 };
    const taken = (s, status = PASSED) => ({ subject_id: s.id, status, grade: status === PASSED ? '2.00' : '5.00', taken_year: 2025, taken_term: 1, record_source: 'taken' });
    const credit = (s) => ({ subject_id: s.id, status: PASSED, grade: 'CRD', grade_points: 1.75, taken_year: null, taken_term: null, record_source: 'credited' });
    const open = (out) => out.eligible.map(e => e.subject.code).sort();

    test('1. a transferee marked Regular: before crediting, the system treats them like a new student', () => {
        assert.deepEqual(open(assess(stu, [], kb, opts)), ['A', 'B']);
    });

    test('2. once the Registrar credits their old subjects, the next subjects open and the credited ones are not offered again', () => {
        const out = assess(stu, [credit(A), credit(B)], kb, opts);
        assert.deepEqual(open(out), ['C', 'D']);
        assert.ok(out.locked.some(l => l.subject.code === 'E'));
    });

    test('3. a credit counts exactly like a grade the student earned: the same result', () => {
        assert.deepEqual(open(assess(stu, [credit(A), credit(B)], kb, opts)), open(assess(stu, [taken(A), taken(B)], kb, opts)));
    });

    test('4. a credit that is taken back (the row is removed) puts the student back where they were', () => {
        const before = open(assess(stu, [], kb, opts));
        const after = open(assess(stu, [credit(A)], kb, opts));
        const revoked = open(assess(stu, [], kb, opts));
        assert.notDeepEqual(before, after);
        assert.deepEqual(revoked, before);
    });

    test('5. the type label itself changes nothing: Regular, Transferee and Shiftee with the same records get the same plan', () => {
        const records = [credit(A)];
        const plans = ['regular', 'transferee', 'shiftee'].map(t => open(assess({ ...stu, student_type: t }, records, kb, opts)));
        assert.deepEqual(plans[0], plans[1]);
        assert.deepEqual(plans[0], plans[2]);
    });

    test('6. a student who CLAIMS to be a transferee but is not gets nothing from it: no credit, same plan as before', () => {
        assert.deepEqual(open(assess({ ...stu, claimed_type: 'transferee' }, [], kb, opts)), open(assess(stu, [], kb, opts)));
    });

    test('7. a subject credited and then also graded here counts once in progress', () => {
        const rows = [{ ...credit(A), subject: { units: 3 } }, { ...taken(A), subject: { units: 3 } }, { ...credit(B), subject: { units: 3 } }];
        assert.equal(SL.progress(rows, 30).units, 6);
    });

    test('8. a failed grade here plus a credit for the same subject: the credit passes it', () => {
        const out = assess(stu, [taken(A, FAILED), credit(A)], kb, opts);
        assert.ok(open(out).includes('C'));
    });

    test('9. a regular student with credits gets a hint to set the type; with the type set there is no hint', async () => {
        const credits = [{ id: 1, subject_id: 1, origin_kind: 'school', origin_name: 'X', old_code: 'A', old_title: 'B', grade_number: 2, reason: 'Checked well', credited_at: '2026-12-13T01:00:00Z', revoked_at: null }];
        const { b } = await mounted({ credits });
        assert.match(b.innerHTML, /marked Regular/);
        const { b: b2 } = await mounted({ credits, type: 'transferee' });
        assert.ok(!b2.innerHTML.includes('marked Regular'));
    });

    test('10. putting the type back to Regular keeps the credits and says so', async () => {
        const credits = [{ id: 1, subject_id: 1, origin_kind: 'school', origin_name: 'X', old_code: 'A', old_title: 'B', grade_number: 2, reason: 'Checked well', credited_at: '2026-12-13T01:00:00Z', revoked_at: null }];
        const { b, api } = await mounted({ credits, type: 'transferee' });
        b.fire('change', el('type', { tag: 'SELECT', value: 'regular' })); await tick(); await tick();
        assert.match(b.innerHTML, /Why is the type changing?/);
        await type(b, 'type-reason', 'The papers show a regular student');
        b.fire('click', el('save-type')); await tick(); await tick(); await tick();
        assert.equal(api.state.type, 'regular');
        assert.equal(api.state.credits.filter(c => !c.revoked_at).length, 1);
        assert.match(b.innerHTML, /The credited subjects stay: only the label changed/);
    });

    test('12. a reason box shows only when a tag that is already set is changing; the first tag needs none', async () => {
        const { b, api } = await mounted({});                               // Regular: setting the first tag
        b.fire('change', el('type', { tag: 'SELECT', value: 'transferee' })); await tick(); await tick();
        assert.ok(!b.innerHTML.includes('data-cr="type-reason"'));
        b.fire('click', el('save-type')); await tick(); await tick(); await tick();
        assert.equal(api.state.type, 'transferee');
        b.fire('change', el('type', { tag: 'SELECT', value: 'returnee' })); await tick(); await tick();
        assert.match(b.innerHTML, /data-cr="type-reason"/);                 // now one is asked
        b.fire('click', el('save-type')); await tick(); await tick();
        assert.equal(api.state.type, 'returnee');                           // optional: saved without typing one
    });

    test('13. the validator and the database rule agree', () => {
        assert.equal(C.validateType('returnee', '', '', true), '');       // empty is saved as "No reason given", which the database accepts
        assert.match(C.validateType('returnee', '', '12345', true), /reason is optional/);
        assert.equal(C.validateType('returnee', '', 'Papers show a returning student', true), '');
        assert.equal(C.validateType('returnee', '', '', false), '');
        const sql = read('db/155_type_change_reason.sql');
        assert.match(sql, /if v_stud\.student_type <> 'regular' and not \(v_type = v_stud\.student_type and v_prev is not distinct from v_stud\.previous_program\)/);
        assert.ok(read('db/155_rollback.sql').includes('registrar_set_student_type'));
        assert.ok(read('db/tools/test_155_body.sql').includes('TEST 155 REPORT'));
    });

    test('11. setting the real type by hand while a claim is waiting settles the claim', async () => {
        const { api } = await mounted({ claimed: 'returnee' });
        await api.setType('s1', 'returnee', null);
        assert.equal(api.state.type, 'returnee');
    });
});

describe('the tabs on the student page (Registrar)', () => {
    const html = read('features/registrar/registrardashboard.html');
    const js = read('features/registrar/registrardashboard.js');

    test('three tabs: Grades, Degree audit, Type & credits; the last one starts hidden, with a button to reveal it', () => {
        const bar = html.slice(html.indexOf('id="detail-tabs"'), html.indexOf('id="panel-grades"'));
        for (const k of ['grades', 'audit', 'credits']) assert.ok(bar.includes('data-stu-tab="' + k + '"'), k);
        assert.match(bar, /id="tab-credits"[^>]*hidden/);
        assert.match(bar, /id="credits-reveal" hidden/);
        assert.ok(html.includes('role="tablist"'));
        assert.match(html, /id="panel-audit"[^>]*hidden/);
        assert.match(html, /id="detail-credit-card"[^>]*hidden/);
        assert.ok(html.includes('id="detail-record-body"') && html.includes('id="detail-audit-body"') && html.includes('id="detail-credit-body"'));
    });

    test('the credits tab shows for a tagged student, a claim or a credit; the dot and the first view follow what is waiting', () => {
        assert.match(js, /const relevant = type !== 'regular' \|\| !!st\.claimed_type \|\| live > 0;/);
        assert.match(js, /const needs = !!st\.claimed_type \|\| \(\(type === 'transferee' \|\| type === 'shiftee'\) && live === 0\);/);
        assert.ok(js.includes("else if (needs && !STU_TAB.chosen) selectStudentTab('credits', false);"));
        assert.ok(js.includes('onReady: (info) => updateCreditsTab(s, info),'));
        assert.ok(js.includes('resetStudentTabs(s);'));
    });

    test('the tabs work from the keyboard, and the card tells the page when it has loaded', () => {
        assert.match(js, /e\.key !== 'ArrowRight' && e\.key !== 'ArrowLeft'/);
        assert.ok(read('shared/js/records/credits.js').includes("typeof opts.onReady === 'function'"));
        assert.ok(read('shared/css/dashboard.css').includes('.stu-tabs [role="tab"][aria-selected="true"]'));
    });

    test('the card reports its student and credits to onReady', async () => {
        let got = null;
        const b = box(); C.mount({ api: C.memoryApi({ type: 'transferee' }), studentId: 's1', container: b, onReady: (i) => { got = i; } });
        await tick(); await tick();
        assert.equal(got.student.student_type, 'transferee');
        assert.deepEqual(got.credits, []);
    });
});
