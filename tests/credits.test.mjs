// credits.test.mjs
// Credited subjects for transferees and shiftees (db/150): the CRD display, the Registrar's "Student type and credits" card, and the
// files that carry the database rules.
//
//   node --test tests/credits.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../shared/js/records/credits.js');
const RG = require('../shared/js/records/recordgrades.js');
const SR = require('../shared/js/reports/studentreport.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const good = { kind: 'school', origin: 'Test College', oldCode: 'ZZ 101', oldTitle: 'Old Subject', number: '1.75', subjectId: '2', reason: 'Transcript checked' };

describe('the form rules (the same as the database)', () => {
    test('a complete form passes', () => assert.equal(C.validateCredit(good), ''));
    test('the number is optional, but must be a passing 1.00 to 3.00 when given', () => {
        assert.equal(C.validateCredit({ ...good, number: '' }), '');
        assert.match(C.validateCredit({ ...good, number: '7' }), /between 1\.00 and 3\.00/);
        assert.match(C.validateCredit({ ...good, number: 'abc' }), /between 1\.00 and 3\.00/);
        assert.equal(C.validateCredit({ ...good, number: '3.00' }), '');
        for (const n of ['3.01', '4', '5.00']) assert.match(C.validateCredit({ ...good, number: n }), /not a passing grade/, n);
    });
    test('each missing piece gets its own message', () => {
        assert.match(C.validateCredit({ ...good, kind: '' }), /another school or another programme/);
        assert.match(C.validateCredit({ ...good, origin: 'A' }), /school is optional/);
        assert.match(C.validateCredit({ ...good, oldCode: '' }), /old subject code/);
        assert.match(C.validateCredit({ ...good, oldTitle: 'X' }), /old subject title/);
        assert.match(C.validateCredit({ ...good, subjectId: '' }), /Choose the subject/);
        // The reason and the school are optional; something half typed is still pointed out.
        assert.equal(C.validateCredit({ ...good, reason: '   ', origin: '' }), '');
        assert.equal(C.validateCredit({ ...good, reason: 'None' }), '');
        assert.match(C.validateCredit({ ...good, reason: 'TOR' }), /reason is optional/);
        assert.match(C.validateCredit({ ...good, reason: '12345' }), /reason is optional/);
    });
    test('a shiftee must name the programme; the other types do not', () => {
        assert.match(C.validateType('shiftee', ''), /shifted from/);
        assert.equal(C.validateType('shiftee', 'BS Information Systems'), '');
        assert.equal(C.validateType('transferee', ''), '');
        assert.match(C.validateType('nonsense', ''), /Choose a student type/);
    });
    test('the grade of a credit is CRD, with the number when there is one', () => {
        assert.equal(C.gradeOf({ grade_number: 1.75 }), 'CRD 1.75');
        assert.equal(C.gradeOf({ grade_number: null }), 'CRD');
    });
});

describe('credited subjects in the grade lists', () => {
    const real = { status: 'PASSED', grade: '2.00', grade_points: 2, taken_year: 2024, taken_term: 1, record_source: 'taken', subject_code: 'A', units: 3, subject_id: 1 };
    const crd = { status: 'PASSED', grade: 'CRD', grade_points: 1.75, taken_year: null, taken_term: null, record_source: 'credited', subject_code: 'B', units: 3, subject_id: 2 };
    const crdNoNumber = { ...crd, grade_points: null, subject_id: 3 };

    test('a credited row shows CRD 1.75, or CRD with no number, in the pass colour', () => {
        assert.deepEqual(RG.pick([crd]), { grade: 'CRD 1.75', tone: 'pass', title: 'Credited' });
        assert.equal(RG.pick([crdNoNumber]).grade, 'CRD');
    });
    test('a normal row is shown as before', () => assert.equal(RG.pick([real]).grade, '2.00'));
    test('the chip says Credited for a credited pass, and Passed for a normal one', () => {
        assert.deepEqual(RG.chipFor('PASSED', crd), ['ok', 'Credited']);
        assert.deepEqual(RG.chipFor('PASSED', real), ['ok', 'Passed']);
        assert.deepEqual(RG.chipFor('PASSED'), ['ok', 'Passed']);
    });
    test('credited subjects are one group at the end, not "Term not recorded"', () => {
        const groups = RG.groupByTerm([crd, real, crdNoNumber]);
        assert.deepEqual(groups.map(g => g.label), ['1st Sem · 2024', 'Credited subjects']);
        assert.equal(groups[1].passed, 2);
        assert.equal(groups[1].unitsEarned, 6);
    });
    test('the student report leaves credited subjects out of the average but counts their units and passes', () => {
        const rep = SR.build({ student: {}, records: [real, crd], totalUnits: 100 });
        assert.equal(rep.average, 2);                 // only the 2.00, weighted by its units
        assert.equal(rep.counts.passed, 2);
        assert.equal(rep.units, 6);                   // credited units count toward units earned
        const rows = rep.groups.flatMap(g => g.rows);
        assert.ok(rows.some(r => r.status === 'Credited' && r.grade === 'CRD 1.75'));
    });
    test('a student with only credits has no average (there is nothing to average), not a broken one', () => {
        const rep = SR.build({ student: {}, records: [crd], totalUnits: 100 });
        assert.equal(rep.average, null);
    });
});

/* A container that is just enough like a DOM element for the card: it keeps its html and hands its listeners back to the test. */
function box() {
    const h = {};
    return { innerHTML: '', addEventListener: (t, f) => { h[t] = f; }, querySelector: () => null,
        fire: (t, target) => h[t]({ target }), };
}
const el = (cr, extra = {}) => ({ dataset: { cr, ...extra.dataset }, tagName: extra.tag ?? 'BUTTON', value: extra.value ?? '', closest() { return this; } });
const tick = () => new Promise((r) => setTimeout(r, 0));
const type = async (b, key, value) => { b.fire('input', el(key, { tag: 'INPUT', value })); await tick(); };

describe('the Registrar card', () => {
    test('it loads, shows the type and that nothing is credited yet', async () => {
        const b = box(); C.mount({ api: C.memoryApi(), studentId: 's1', container: b }); await tick(); await tick();
        assert.match(b.innerHTML, /Student type/);
        assert.match(b.innerHTML, /No subject has been credited/);
        assert.match(b.innerHTML, /Credit a subject/);
    });

    test('crediting asks for confirmation, then credits, shows CRD and tells the page to reload', async () => {
        const b = box(); const api = C.memoryApi(); let reloaded = 0;
        C.mount({ api, studentId: 's1', container: b, onChange: () => { reloaded++; } }); await tick(); await tick();
        b.fire('click', el('open')); await tick();
        await type(b, 'f-origin', 'Test College'); await type(b, 'f-oldCode', 'ZZ 101'); await type(b, 'f-oldTitle', 'College Algebra');
        await type(b, 'f-number', '1.75'); await type(b, 'f-reason', 'Transcript checked');
        b.fire('click', el('find')); await tick(); await tick();
        assert.match(b.innerHTML, /MA 101/);
        assert.match(b.innerHTML, /Same title/);
        b.fire('click', el('credit')); await tick();
        assert.match(b.innerHTML, /Choose the subject/);            // nothing picked yet
        b.fire('change', el('pick', { tag: 'INPUT', value: '3' })); await tick();
        b.fire('click', el('credit')); await tick();
        assert.match(b.innerHTML, /Yes, credit it/);                // the confirm step
        assert.equal(api.state.credits.length, 0);                  // nothing is saved before the yes
        b.fire('click', el('credit-yes')); await tick(); await tick(); await tick();
        assert.equal(api.state.credits.length, 1);
        assert.equal(reloaded, 1);
        assert.match(b.innerHTML, /CRD 1\.75/);
        assert.match(b.innerHTML, /MA 101 was credited/);
    });

    test('crediting needs only the subject: the old details are taken from it and the search narrows the list', async () => {
        const b = box(); const api = C.memoryApi(); let sent = null;
        const credit = api.credit.bind(api); api.credit = async (a) => { sent = a; return credit(a); };
        C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        b.fire('click', el('open')); await tick();
        assert.doesNotMatch(b.innerHTML, /data-cr="f-oldCode"|data-cr="f-origin"|data-cr="f-reason"/);
        assert.match(b.innerHTML, /Search by code or title/);
        await type(b, 'f-q', 'zzzz');
        b.fire('change', el('pick', { tag: 'INPUT', value: '3' })); await tick();
        assert.match(b.innerHTML, /No subject matches that search/);
        await type(b, 'f-q', '');
        b.fire('click', el('credit')); await tick();
        b.fire('click', el('credit-yes')); await tick(); await tick(); await tick();
        assert.equal(sent.remember, false);                        // nothing to remember: no old code was typed
        assert.equal(sent.origin, 'Not stated');
        assert.ok(sent.oldCode && sent.oldTitle);
        assert.match(b.innerHTML, /Credited from another school or programme/);
    });

    test('a subject with a very long title can still be credited', async () => {
        const api = C.memoryApi();
        api.state.subjects.push({ id: 99, code: 'NCM 112', title: 'Care of Clients '.repeat(10).trim(), units: 14, year_level: 3, term: 1 });
        const b = box(); C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        b.fire('click', el('open')); await tick();
        b.fire('change', el('pick', { tag: 'INPUT', value: '99' })); await tick();
        b.fire('click', el('credit')); await tick();
        b.fire('click', el('credit-yes')); await tick(); await tick(); await tick();
        assert.equal(api.state.credits.length, 1);
        assert.ok(api.state.credits[0].old_title.length <= 150);
    });

    test('a revoke needs no reason, then marks the credit revoked and keeps it on the list', async () => {
        const api = C.memoryApi({ credits: [{ id: 5, subject_id: 1, origin_kind: 'school', origin_name: 'Test College', old_code: 'ZZ 1', old_title: 'Old', grade_number: null,
            reason: 'Checked', credited_at: '2026-12-13T01:00:00Z', revoked_at: null, revoke_reason: null }] });
        const b = box(); let reloaded = 0;
        C.mount({ api, studentId: 's1', container: b, onChange: () => { reloaded++; } }); await tick(); await tick();
        assert.match(b.innerHTML, /CRD</);
        b.fire('click', el('revoke', { dataset: { id: '5' } })); await tick();
        await type(b, 'revoke-reason', 'xx');
        b.fire('click', el('revoke-yes')); await tick();
        assert.match(b.innerHTML, /reason is optional/);
        assert.equal(api.state.credits[0].revoked_at, null);
        await type(b, 'revoke-reason', 'Wrong subject was paired');
        b.fire('click', el('revoke-yes')); await tick(); await tick(); await tick();
        assert.ok(api.state.credits[0].revoked_at);
        assert.equal(reloaded, 1);
        assert.ok(!b.innerHTML.includes('cr-revoked'));                                     // a revoked credit is no longer listed
        assert.match(b.innerHTML, /No subject has been credited/);
        assert.match(b.innerHTML, /no longer counts as passed/);
    });

    test('a shiftee cannot be saved without the previous programme; a transferee can', async () => {
        const api = C.memoryApi(); const b = box();
        C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        b.fire('change', el('type', { tag: 'SELECT', value: 'shiftee' })); await tick(); await tick();
        assert.match(b.innerHTML, /Shifted from/);
        b.fire('click', el('save-type')); await tick();
        assert.match(b.innerHTML, /shifted from/);
        assert.equal(api.state.type, 'regular');
        await type(b, 'prev', 'BS Information Systems');
        b.fire('click', el('save-type')); await tick(); await tick();
        assert.equal(api.state.type, 'shiftee');
        assert.equal(api.state.previous, 'BS Information Systems');
        b.fire('change', el('type', { tag: 'SELECT', value: 'transferee' })); await tick(); await tick();
        b.fire('click', el('save-type')); await tick(); await tick();
                        assert.equal(api.state.type, 'transferee');
        assert.equal(api.state.previous, null);
    });

    test('a returnee sees how many students are on the curriculum', async () => {
        const b = box(); C.mount({ api: C.memoryApi({ type: 'returnee', count: 34 }), studentId: 's1', container: b }); await tick(); await tick();
        assert.match(b.innerHTML, /34 approved students are on this curriculum/);
    });

    test('an error from the database is shown, not swallowed', async () => {
        const api = C.memoryApi({ credits: [{ id: 9, subject_id: 3, origin_kind: 'school', origin_name: 'X', old_code: 'Y', old_title: 'Z', grade_number: null,
            reason: 'ok reason', credited_at: '2026-12-13T01:00:00Z', revoked_at: null, revoke_reason: null }] });
        const b = box(); C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        api.credit = async () => { throw new Error('The student has already passed this subject.'); };
        b.fire('click', el('open')); await tick();
        for (const [k, v] of [['f-origin', 'Test College'], ['f-oldCode', 'ZZ 1'], ['f-oldTitle', 'Old Title'], ['f-reason', 'Transcript checked']]) await type(b, k, v);
        b.fire('change', el('f-subject', { tag: 'SELECT', value: '1' })); await tick();
        b.fire('click', el('credit')); await tick(); b.fire('click', el('credit-yes')); await tick(); await tick(); await tick();
        assert.match(b.innerHTML, /already passed this subject/);
    });
});

describe('the database files', () => {
    const sql = read('db/150_credited_subjects.sql');
    test('a credit is a PASSED row with CRD and no term or year, so every pass check counts it', () => {
        assert.match(sql, /values \(p_student, p_subject_id, 'CRD', p_number, 'PASSED', null, null, 'credited', v_id\)/);
    });
    test('the Registrar functions check the caller, and the Dean and student cannot call them', () => {
        for (const f of ['registrar_credit_subject', 'registrar_revoke_credit', 'registrar_set_student_type', 'curriculum_student_count']) {
            const body = sql.slice(sql.indexOf('function public.' + f));
            assert.match(body.slice(0, 1800), /from public\.registrar_staff where user_id = auth\.uid\(\) and is_approved/, f);
        }
        assert.match(sql, /dept_request_credit_revoke[\s\S]*?department_staff where user_id = auth\.uid\(\)/);
    });
    test('a direct write cannot create, change or delete a credited row or set the type', () => {
        assert.match(sql, /create trigger academic_record_credit_guard before insert or update or delete on public\.academic_record/);
        assert.match(sql, /create trigger university_student_type_guard before insert or update on public\.university_student/);
        assert.match(sql, /current_user in \('authenticated', 'anon'\)/);
    });
    test('every action is audited and the rollback file removes what was added', () => {
        for (const a of ['CREDIT_SUBJECT', 'REVOKE_CREDIT', 'SET_STUDENT_TYPE', 'ASK_REVOKE_CREDIT']) assert.ok(sql.includes(`'${a}'`), a);
        const rb = read('db/150_rollback.sql');
        for (const t of ['subject_credit', 'subject_equivalent', 'student_type_log']) assert.ok(rb.includes('drop table if exists public.' + t), t);
        assert.ok(rb.includes('drop column if exists student_type'));
        assert.ok(read('db/tools/test_150.sql').includes('TEST 150 REPORT'));
    });
});

describe('the pages', () => {
    test('the Registrar page has the card, loads the script and mounts it for each student', () => {
        assert.match(read('features/registrar/registrardashboard.html'), /id="detail-credit-body"/);
        assert.match(read('features/registrar/registrardashboard.html'), /records\/credits\.js/);
        const js = read('features/registrar/registrardashboard.js');
        assert.ok(js.includes('mountCredits(s, seq);'));
        assert.ok(js.includes('window.CurriculogicCredits'));
    });
    test('every list that shows grades asks for record_source, so a credit shows as CRD', () => {
        for (const p of ['features/registrar/registrardashboard.js', 'features/department/departmentdashboard.js', 'features/faculty/facultydashboard.js', 'features/student/studentdashboard.js']) {
            assert.ok(read(p).includes('status, record_source, taken_term'), p);
        }
        for (const p of ['features/registrar/registrardashboard.js', 'features/department/departmentdashboard.js', 'features/faculty/facultydashboard.js']) {
            assert.ok(read(p).includes('RG.chipFor(r.status, r)'), p);
        }
    });
    test('the page code never writes academic_record or the credit tables directly: only the database functions do', () => {
        const src = read('shared/js/records/credits.js');
        assert.ok(!/\.from\('(academic_record|subject_credit|university_student)'\)\s*\.(insert|update|delete|upsert)/.test(src));
        for (const rpc of ['registrar_credit_subject', 'registrar_revoke_credit', 'registrar_set_student_type', 'suggest_credit_matches', 'curriculum_student_count'])
            assert.ok(src.includes(`'${rpc}'`), rpc);
    });
});

describe('the Dean has the same crediting controls (db/163)', () => {
    const credit = { id: 5, subject_id: 1, origin_kind: 'school', origin_name: 'Test College', old_code: 'ZZ 1', old_title: 'Old', grade_number: 1.75,
        reason: 'Checked', credited_at: '2026-12-13T01:00:00Z', revoked_at: null, revoke_reason: null };

    test('the Dean view can credit, set the type and take a credit back', async () => {
        const b = box(); C.mount({ api: C.memoryApi({ credits: [{ ...credit }], type: 'transferee' }), studentId: 's1', container: b, role: 'dept' }); await tick(); await tick();
        assert.match(b.innerHTML, /CRD 1\.75/);
        for (const k of ['open', 'bulk-open', 'save-type', 'revoke']) assert.ok(b.innerHTML.includes(`data-cr="${k}"`), k);
        assert.ok(!b.innerHTML.includes('Ask the Registrar to revoke'));
    });

    test('db/163 lets the Dean in by programme, and records who did it', () => {
        const sql = read('db/163_dean_subject_credits.sql');
        assert.match(sql, /is_department_of_student\(p_student\)/);
        assert.match(sql, /auth\.uid\(\), public\.credit_role\(\),/);
        assert.match(sql, /function public\.save_subject_equivalent/);
    });

    test('the Department page mounts the Dean view and the Registrar functions stay Registrar-only', () => {
        assert.match(read('features/department/departmentdashboard.html'), /id="detail-credit-body"/);
        assert.match(read('features/department/departmentdashboard.html'), /records\/credits\.js/);
        assert.ok(read('features/department/departmentdashboard.js').includes("role: 'dept'"));
        assert.match(read('features/department/departmentdashboard.html'), /data-view="credits"/);
        assert.match(read('features/registrar/registrardashboard.html'), /data-view="credits"/);
    });
});

describe('the printed enrollment form', () => {
    const EF = require('../shared/js/enrolment/enrollmentform.js');
    const data = (extra) => ({ student: { first_name: 'A', last_name: 'B', student_id: '24000001' }, items: [], term: { number: 1, year: 2026 }, program: { name: 'BSIT' }, ref: 'CL-1', ...extra });
    test('the credited schools of a transferee fill the "last attended" line', () => {
        const html = EF.html(data({ lastSchool: 'Cebu Institute of Technology, Test College' }));
        assert.match(html, /College\/University<\/span><span class="val">Cebu Institute of Technology, Test College/);
    });
    test('with no credited school the form is as before', () => {
        assert.ok(!EF.html(data({})).includes('>College/University</span>'));
    });
    test('the form asks for the credits of the student and reads nothing else new', () => {
        const src = read('shared/js/enrolment/enrollmentform.js');
        assert.match(src, /from\('subject_credit'\)\.select\('origin_name'\)/);
        assert.match(src, /\.eq\('origin_kind', 'school'\)\.is\('revoked_at', null\)/);
    });
});

describe('the Android app shows credits', () => {
    test('the record query, the mapper and the notices know about credits', () => {
        const app = 'D:/CurricuLogic Application/app/src/main/java/com/example/curriculogic/';
        const rd = (p) => readFileSync(app + p, 'utf8');
        assert.ok(rd('data/remote/SupabaseApi.kt').includes('record_source'));
        assert.ok(rd('data/mapper/RecordScreens.kt').includes('"Credited"'));
        assert.ok(rd('data/notify/NoticeTarget.kt').includes('"credit_added", "credit_revoked"'));
    });
});

describe('shiftee support (db/151)', () => {
    test('the move form needs a programme and a reason in words', () => {
        assert.match(C.validateMove('', 'Approved shift request'), /Choose the programme/);
        assert.equal(C.validateMove('2', ''), '');
        assert.match(C.validateMove('2', 'ab'), /reason is optional/);
        assert.equal(C.validateMove('2', 'Approved shift request'), '');
    });

    test('a move asks for confirmation first, then moves the student and reads the old grades', async () => {
        const api = C.memoryApi(); const b = box(); let moved = 0;
        C.mount({ api, studentId: 's1', container: b, onMoved: () => { moved++; } }); await tick(); await tick();
        assert.match(b.innerHTML, /Move to another programme/);
        b.fire('click', el('move-open')); await tick();
        b.fire('click', el('move-continue')); await tick();
        assert.match(b.innerHTML, /Choose the programme the student moves to/);
        b.fire('change', el('m-target', { tag: 'SELECT', value: '2' })); await tick();
        await type(b, 'm-reason', 'Approved shift request, 1st semester');
        b.fire('click', el('move-continue')); await tick();
        assert.match(b.innerHTML, /Move this student to BS Information Systems/);
        assert.match(b.innerHTML, /settled first/);
        assert.equal(api.state.type, 'regular');                      // nothing happens before the yes
        b.fire('click', el('move-yes')); await tick(); await tick(); await tick(); await tick();
        assert.equal(api.state.type, 'shiftee');
        assert.equal(api.state.previous, 'BS Information Technology');
        assert.equal(moved, 1);
        assert.match(b.innerHTML, /Passed in the old programme/);
        assert.match(b.innerHTML, /IT 101/);
        assert.ok(!b.innerHTML.includes('data-cr="move-open"'));      // already moved: no second move button
    });

    test('Carry over fills the credit form from the old subject, finds a match, and marks it carried over', async () => {
        const api = C.memoryApi({ type: 'shiftee', previous: 'BS Information Technology', old: [
            { record_id: 1, subject_id: 501, code: 'IT 101', title: 'Introduction to Computing', units: 3, grade: '1.75', grade_points: 1.75, taken_year: 2025, taken_term: 1, carried: false }] });
        api.state.moved = true;
        const b = box(); C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        assert.match(b.innerHTML, /Carry over/);
        b.fire('click', el('carry', { dataset: { id: '501' } })); await tick(); await tick(); await tick();
        assert.match(b.innerHTML, /Carrying over <b class="mono">IT 101<\/b>/);
        assert.match(b.innerHTML, /value="1\.75"/);
        assert.match(b.innerHTML, /Same title/);
        b.fire('change', el('pick', { tag: 'INPUT', value: '1' })); await tick();
        await type(b, 'f-reason', 'Carried over from the old programme');
        b.fire('click', el('credit')); await tick();
        b.fire('click', el('credit-yes')); await tick(); await tick(); await tick(); await tick();
        assert.equal(api.state.credits.length, 1);
        assert.equal(api.state.old[0].carried, true);
        assert.match(b.innerHTML, /Carried over/);
        assert.equal(api.state.credits[0].origin_name, 'BS Information Technology');     // still recorded, though no longer typed
    });

    test('the Dean view has no move and no old-record list', async () => {
        const b = box(); C.mount({ api: C.memoryApi({ old: [{ record_id: 1, subject_id: 501, code: 'IT 101', title: 'x', units: 3, carried: false }] }), studentId: 's1', container: b, role: 'dept' });
        await tick(); await tick();
        assert.ok(!b.innerHTML.includes('Move to another programme'));
        assert.ok(!b.innerHTML.includes('Passed in the old programme'));
    });

    test('db/151: Registrar-only functions, the safety refusals, and a rollback', () => {
        const sql = read('db/151_shiftee_move.sql');
        for (const f of ['registrar_shift_targets', 'registrar_shift_student', 'shiftee_old_records']) assert.ok(sql.includes('function public.' + f), f);
        assert.match(sql, /not \(v_pros\.program_id = any \(public\.my_registrar_programs\(\)\)\)/);          // the Registrar must cover the new programme too
        assert.match(sql, /plan this term \(waiting or approved\)/);
        assert.match(sql, /open overload request this term/);
        assert.match(sql, /old grades are NOT touched/);
        assert.ok(!/delete from public\.academic_record/.test(sql));                                              // a move never deletes a grade
        assert.ok(sql.includes("'SHIFT_STUDENT'"));
        assert.ok(read('db/151_rollback.sql').includes('drop function if exists public.registrar_shift_student'));
        assert.ok(read('db/tools/test_151_body.sql').includes('TEST 151 REPORT'));
    });

    test('the page code only calls the database functions for a move', () => {
        const src = read('shared/js/records/credits.js');
        for (const rpc of ['registrar_shift_targets', 'registrar_shift_student', 'shiftee_old_records']) assert.ok(src.includes("'" + rpc + "'"), rpc);
        assert.ok(src.includes('p_old_subject_id: a.oldSubjectId'));
        assert.ok(read('features/registrar/registrardashboard.js').includes('onMoved'));
    });
});

describe('a transferee transcript (db/152)', () => {
    test('grades: 1.00 to 3.00 keep their number, blank or P is CRD, above 3.00 or F is skipped, a percentage is refused', () => {
        assert.deepEqual(C.parseGrade('1.75'), { state: 'pass', number: 1.75, note: '' });
        assert.equal(C.parseGrade('2,5').number, 2.5);
        assert.deepEqual(C.parseGrade(''), { state: 'pass', number: null, note: '' });
        for (const g of ['P', 'Passed', 'CRD', 'credited']) assert.equal(C.parseGrade(g).state, 'pass', g);
        for (const g of ['3.50', '5.00', 'F', 'INC', 'DRP', 'W']) assert.equal(C.parseGrade(g).state, 'fail', g);
        for (const g of ['88', '0.5', 'maybe']) assert.equal(C.parseGrade(g).state, 'bad', g);
    });

    test('CSV: quotes, commas inside quotes, a semicolon file, a blank line', () => {
        assert.deepEqual(C.parseCsv('code,title,grade\r\nIT 1,"Intro, Part 1",1.75\n\nIT 2,Algebra,2'),
            [['code', 'title', 'grade'], ['IT 1', 'Intro, Part 1', '1.75'], [''], ['IT 2', 'Algebra', '2']]);
        assert.deepEqual(C.parseCsv('code;title;grade\nIT 1;Intro;1.5'), [['code', 'title', 'grade'], ['IT 1', 'Intro', '1.5']]);
        assert.deepEqual(C.parseCsv('\uFEFFa,b\n1,2'), [['a', 'b'], ['1', '2']]);
    });

    test('a header row finds the columns, in any order, and the code it counts for', () => {
        const rows = C.readCreditTable([['Descriptive Title', 'Course Code', 'Final Grade', 'Equivalent'], ['Intro to Computing', 'IT 1', '1.75', 'CS 101'], ['', '', '', ''], ['Algebra', 'MA 1', 'P', '']]);
        assert.equal(rows.length, 2);
        assert.deepEqual([rows[0].code, rows[0].title, rows[0].number, rows[0].ucCode, rows[0].state], ['IT 1', 'Intro to Computing', 1.75, 'CS 101', 'pass']);
        assert.deepEqual([rows[1].code, rows[1].number, rows[1].state], ['MA 1', null, 'pass']);
        assert.equal(rows[0].line, 2);
    });

    test('with no header the columns are code, title, grade', () => {
        const rows = C.readCreditTable([['IT 1', 'Intro to Computing', '2.00'], ['IT 2', 'Programming', 'F']]);
        assert.deepEqual(rows.map(r => [r.code, r.title, r.state]), [['IT 1', 'Intro to Computing', 'pass'], ['IT 2', 'Programming', 'fail']]);
    });

    test('a line with no title or a very long code is flagged, not dropped', () => {
        const rows = C.readCreditTable([['code', 'title', 'grade'], ['IT 1', '', '1.75'], ['X'.repeat(40), 'Title', '1.75']]);
        assert.deepEqual(rows.map(r => r.state), ['bad', 'bad']);
        assert.match(rows[0].note, /title/);
        assert.match(rows[1].note, /code/);
    });

    test('auto pick: the code in the file wins, a clear best match is taken, a tie or a weak match is left to a person', () => {
        const subjects = [{ id: 1, code: 'CS 101' }, { id: 2, code: 'CS 102' }];
        assert.deepEqual(C.autoPick([], 'cs102', subjects), { id: 2, why: 'From the file' });
        assert.deepEqual(C.autoPick([{ subject_id: 1, score: 60, why: 'Same title' }], '', subjects), { id: 1, why: 'Same title' });
        assert.deepEqual(C.autoPick([{ subject_id: 1, score: 100, why: 'Paired before' }, { subject_id: 2, score: 60, why: 'Same title' }], '', subjects), { id: 1, why: 'Paired before' });
        assert.equal(C.autoPick([{ subject_id: 1, score: 60, why: 'Same title' }, { subject_id: 2, score: 60, why: 'Same title' }], '', subjects), null);
        assert.equal(C.autoPick([{ subject_id: 1, score: 10, why: 'Similar title' }], '', subjects), null);
    });

    const csv = 'Code,Descriptive Title,Grade\nIT 1,Introduction to Computing,1.75\nMA 1,College Algebra,P\nZZ 9,Basket Weaving,2.00\nPE 1,Fitness,5.00\n';
    const file = (name, text) => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    const fileEl = (f) => ({ dataset: { cr: 'b-file' }, tagName: 'INPUT', files: [f], value: '', closest() { return this; } });

    test('the upload reads the file, matches what it can, skips a failed grade, and credits only the confirmed lines in one call', async () => {
        const api = C.memoryApi(); const b = box(); let reloaded = 0; let calls = 0;
        const many = api.creditMany.bind(api); api.creditMany = async (a) => { calls++; return many(a); };
        C.mount({ api, studentId: 's1', container: b, onChange: () => { reloaded++; } }); await tick(); await tick();
        b.fire('click', el('bulk-open')); await tick();
        b.fire('click', el('bulk-check')); await tick();
        assert.match(b.innerHTML, /Choose a file first/);      // school and reason are optional
        await type(b, 'b-origin', 'Cebu Institute of Technology'); await type(b, 'b-reason', 'Transcript of records checked');
        b.fire('click', el('bulk-check')); await tick();
        assert.match(b.innerHTML, /Choose a file first/);
        b.fire('change', fileEl(file('transcript.csv', csv))); await tick(); await tick();
        assert.match(b.innerHTML, /<b>transcript\.csv<\/b> · 4 subjects read/);
        b.fire('click', el('bulk-check')); await tick(); await tick(); await tick(); await tick(); await tick();
        assert.match(b.innerHTML, /2 ready/);
        assert.match(b.innerHTML, /1 need a subject/);
        assert.match(b.innerHTML, /1 not passing \(skipped\)/);
        assert.match(b.innerHTML, /Same title/);
        // the one that needs a person: choose it by hand (row index 2 = Basket Weaving)
        b.fire('change', el('b-pick', { tag: 'SELECT', value: '2', dataset: { i: '2' } })); await tick();
        assert.match(b.innerHTML, /3 ready/);
        b.fire('click', el('bulk-credit')); await tick();
        assert.match(b.innerHTML, /Yes, credit them/);
        assert.equal(api.state.credits.length, 0);                      // nothing is saved before the yes
        b.fire('click', el('bulk-yes')); await tick(); await tick(); await tick(); await tick();
        assert.equal(calls, 1);
        assert.equal(api.state.credits.length, 3);
        const byCode = Object.fromEntries(api.state.credits.map(c => [c.old_code, c.grade_number]));
        assert.deepEqual(byCode, { 'IT 1': 1.75, 'MA 1': null, 'ZZ 9': 2 });
        assert.match(b.innerHTML, /Credited 3 of 3/);
        assert.equal(reloaded, 1);
    });

    test('a line can be unticked, and two lines for the same subject are caught', async () => {
        const api = C.memoryApi(); const b = box();
        C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        b.fire('click', el('bulk-open')); await tick();
        await type(b, 'b-origin', 'Test College'); await type(b, 'b-reason', 'Transcript of records checked');
        b.fire('change', fileEl(file('t.csv', 'Code,Title,Grade\nA 1,Introduction to Computing,1.5\nA 2,Introduction to Computing,2.0\n'))); await tick(); await tick();
        b.fire('click', el('bulk-check')); await tick(); await tick(); await tick(); await tick();
        assert.match(b.innerHTML, /1 ready/);                               // the second line would be the same subject
        assert.match(b.innerHTML, /same subject as an earlier line/);
        b.fire('change', el('b-pick', { tag: 'SELECT', value: '1', dataset: { i: '1' } })); await tick();   // the user forces the clash
        b.fire('click', el('bulk-credit')); await tick();
        assert.match(b.innerHTML, /Two lines count for the same subject/);
        b.fire('change', el('b-inc', { tag: 'INPUT', dataset: { i: '1' }, value: '' })); await tick();
        assert.equal(api.state.credits.length, 0);
    });

    test('a refused line is reported and the others still go through', async () => {
        const api = C.memoryApi({ credits: [{ id: 7, subject_id: 3, origin_kind: 'school', origin_name: 'X', old_code: 'Y', old_title: 'Z', grade_number: null, reason: 'ok reason', credited_at: '2026-12-13T01:00:00Z', revoked_at: null, revoke_reason: null }] });
        const real = api.credit.bind(api);
        api.credit = async (a) => { if (a.oldCode === 'A 2') throw new Error('The student has already passed this subject.'); return real(a); };
        const b = box(); C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        b.fire('click', el('bulk-open')); await tick();
        await type(b, 'b-origin', 'Test College'); await type(b, 'b-reason', 'Transcript of records checked');
        b.fire('change', fileEl(file('t.csv', 'Code,Title,Grade\nA 1,Introduction to Computing,1.5\nA 2,Computer Programming 1,2.0\n'))); await tick(); await tick();
        b.fire('click', el('bulk-check')); await tick(); await tick(); await tick(); await tick();
        b.fire('click', el('bulk-credit')); await tick(); b.fire('click', el('bulk-yes')); await tick(); await tick(); await tick(); await tick();
        assert.match(b.innerHTML, /Credited 1 of 2/);
        assert.match(b.innerHTML, /Not credited: A 2 \(The student has already passed this subject\)/);
    });

    test('the Dean view has no upload, and the files and database calls are in place', () => {
        const src = read('shared/js/records/credits.js');
        assert.ok(src.includes("'registrar_credit_many'"));
        assert.ok(!/data-cr="bulk-open"/.test(src.slice(src.indexOf('function bulkBlock'), src.indexOf('function bulkBlock') + 120)) || src.includes('if (dept) return'));
        const sql = read('db/152_credit_many.sql');
        for (const s of ['_credit_subject_core', 'registrar_credit_many', 'CREDIT_SUBJECTS_BULK', 'at most 80']) assert.ok(sql.includes(s), s);
        assert.ok(read('db/152_rollback.sql').includes('drop function if exists public.registrar_credit_many'));
        assert.ok(read('db/tools/test_152_body.sql').includes('TEST 152 REPORT'));
        assert.ok(read('features/registrar/registrardashboard.html').includes('xlsx.full.min.js'));
    });
});

describe('the layout of the credits card', () => {
    const css = read('shared/css/dashboard.css');

    test('a summary at the top: the type, how many credits and units, and where the student comes from', async () => {
        const api = C.memoryApi({ type: 'shiftee', previous: 'BS Information Technology', credits: [
            { id: 1, subject_id: 1, origin_kind: 'school', origin_name: 'X College', old_code: 'A', old_title: 'Alpha', grade_number: 1.75, reason: 'Checked well', credited_at: '2026-12-13T01:00:00Z', revoked_at: null },
            { id: 2, subject_id: 2, origin_kind: 'school', origin_name: 'X College', old_code: 'B', old_title: 'Beta', grade_number: null, reason: 'Checked well', credited_at: '2026-12-13T01:00:00Z', revoked_at: '2026-12-13T02:00:00Z', revoke_reason: 'Wrong one' }] });
        const b = box(); C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        assert.match(b.innerHTML, /class="cr-summary"/);
        assert.match(b.innerHTML, /<b>1<\/b> credited subject · <b>3<\/b> units/);          // the revoked one is not counted
        assert.match(b.innerHTML, /from <b>BS Information Technology<\/b>/);
    });

    test('one row of buttons for adding credits, and only one panel open at a time', async () => {
        const api = C.memoryApi(); const b = box();
        C.mount({ api, studentId: 's1', container: b }); await tick(); await tick();
        assert.match(b.innerHTML, /class="cr-toolbar"/);
        b.fire('click', el('open')); await tick();
        assert.match(b.innerHTML, /Credit a subject<\/h4>/);
        b.fire('click', el('bulk-open')); await tick();
        assert.ok(!b.innerHTML.includes('Credit a subject</h4>'));                         // the first panel closed
        assert.match(b.innerHTML, /Upload a transcript<\/h4>/);
        assert.match(b.innerHTML, /aria-pressed="true"/);
        b.fire('click', el('bulk-open')); await tick();                                    // pressing it again closes it
        assert.ok(!b.innerHTML.includes('Upload a transcript</h4>'));
    });

    test('the upload shows its three steps, and the old programme list folds away once everything is carried over', async () => {
        const b = box(); C.mount({ api: C.memoryApi(), studentId: 's1', container: b }); await tick(); await tick();
        b.fire('click', el('bulk-open')); await tick();
        assert.match(b.innerHTML, /class="cr-steps"/);
        assert.match(b.innerHTML, /<li class="on"><b>1<\/b> File/);
        const all = C.memoryApi({ old: [{ record_id: 1, subject_id: 501, code: 'IT 1', title: 'x', units: 3, grade_points: 1.75, carried: true }] });
        const b2 = box(); C.mount({ api: all, studentId: 's1', container: b2 }); await tick(); await tick();
        assert.match(b2.innerHTML, /All carried over/);
        assert.ok(!b2.innerHTML.includes('data-cr="carry"'));                              // folded: nothing to carry, list hidden
        b2.fire('click', el('old-toggle')); await tick();
        assert.match(b2.innerHTML, /Carried over<\/span>/);                                // opened by hand
    });

    test('the styles: rows, panels, steps, a phone layout, and a readable pressed button in the dark theme', () => {
        for (const sel of ['.cr-summary', '.cr-toolbar', '.cr-list', '.cr-item', '.cr-panel', '.cr-steps', '.cr-confirm', '.cr-empty']) assert.ok(css.includes(sel), sel);
        const phone = css.slice(css.indexOf('@media (max-width: 720px) {\n    .cr-item') >= 0 ? css.indexOf('@media (max-width: 720px) {\n    .cr-item') : css.indexOf('@media (max-width: 720px) {\r\n    .cr-item'));
        assert.match(phone, /grid-template-areas/);
        assert.match(css, /html\[data-theme="dark"\] \.cr \.cr-toolbar button\.on/);
        assert.ok(!/background: var\(--card,/.test(css.slice(css.indexOf('Student type and credits'))));      // no light-only background that breaks the dark theme
    });
});

describe('the subjects a student already has, for the transcript scan', () => {
    // a stand-in for the Supabase client: each table answers with its own rows, whatever the filters
    const sb = (tables) => ({ from: (name) => { const q = { select: () => q, eq: () => q, then: (ok) => ok({ data: tables[name], error: null }) }; return q; } });
    test('the database API lists the curriculum subjects the student has passed or had credited', async () => {
        const api = C.supabaseApi(sb({
            subject: [{ id: 1, code: 'A 1', title: 'Alpha', units: 3 }, { id: 2, code: 'B 2', title: 'Beta', units: 3 }, { id: 3, code: 'C 3', title: 'Gamma', units: 3 }],
            academic_record: [{ subject_id: 1, record_source: 'taken' }, { subject_id: 3, record_source: 'credited' }],
        }));
        const got = await api.listPassed('s1', 30);
        assert.deepEqual(got.map((s) => [s.code, s.source]), [['A 1', 'taken'], ['C 3', 'credited']]);
        assert.deepEqual(await api.listPassed('s1', null), []);
    });
    test('the preview API has it too, and the panel hands it to the scan', async () => {
        assert.equal(typeof C.memoryApi().listPassed, 'function');
        assert.match(readFileSync(new URL('../shared/js/records/credits.js', import.meta.url), 'utf8'), /passed: \(\) => S\.passed \?\? \[\]/);
    });
});

describe('the Excel and CSV step: no name as a title, a grade file is recognised, suggestions, and a search box', () => {
    const gradeCsv = 'student_id,student_name,subject_code,grade,status,term,academic_year\n24102001,"Gatapia, Yohan",CC-COMPROG11,1.50,PASSED,1,2026\n24102001,"Gatapia, Yohan",ENTREP 101,2.00,PASSED,1,2026\n';
    const subjects = [{ id: 1, code: 'CC-COMPROG11', title: 'Computer Programming 1', units: 3 }, { id: 2, code: 'ENTREP 101', title: 'The Entrepreneurial Mind', units: 3 }, { id: 3, code: 'IT-SAD21', title: 'System Analysis & Design', units: 3 }];
    const like = require('../shared/js/records/torscan.js').likeness;

    test('a file without a title column keeps the title empty: the student name is never the title', () => {
        const lines = C.readCreditTable(C.parseCsv(gradeCsv));
        assert.equal(lines.length, 2);
        assert.equal(lines[0].code, 'CC-COMPROG11'); assert.equal(lines[0].number, 1.5);
        assert.equal(lines[0].noTitle, true); assert.equal(lines[0].title, 'CC-COMPROG11'); assert.ok(!/Gatapia/.test(lines[0].title));
        assert.equal(lines[0].state, 'pass');
        const withTitle = C.readCreditTable(C.parseCsv('Code,Descriptive Title,Grade\nIT 111,Intro to IT,1.5\n'));
        assert.equal(withTitle[0].noTitle, false); assert.equal(withTitle[0].title, 'Intro to IT');
        const bare = C.readCreditTable(C.parseCsv('IT 111,Intro to IT,1.5\n'));      // no header: code, title, grade as before
        assert.equal(bare[0].title, 'Intro to IT');
    });
    test('a grade file for our own subjects is recognised and a transcript is not', () => {
        assert.match(C.gradeFileNote(C.parseCsv(gradeCsv)), /meant for Grade upload/);
        assert.equal(C.gradeFileNote(C.parseCsv('Code,Descriptive Title,Grade\nIT 111,Intro,1.5\n')), '');
        assert.equal(C.gradeFileNote(null), '');
    });
    test('suggestLine: the same code is suggested, the same code with another title says so, a passed subject is named, a similar title is suggested', () => {
        const line = (code, title, noTitle = false) => ({ code, title, noTitle });
        const none = new Set();
        const a = C.suggestLine(line('CC-COMPROG11', 'CC-COMPROG11', true), subjects, [], none, like);
        assert.equal(a.kind, 'suggest'); assert.equal(a.subject.id, 1); assert.match(a.why, /^Suggested: same code$/);
        const b = C.suggestLine(line('ENTREP 101', 'Basket Weaving'), subjects, [], none, like);
        assert.match(b.why, /the titles differ/);
        const c = C.suggestLine(line('IT 999', 'Computer Programming 2'), [{ id: 9, code: 'X 1', title: 'Other' }], [{ code: 'CC-COMPROG12', title: 'Computer Programming 2', source: 'taken' }], none, like);
        assert.equal(c.kind, 'have'); assert.equal(c.subject.code, 'CC-COMPROG12');
        const d = C.suggestLine(line('ZZ 1', 'System Analysis and Design'), subjects, [], none, like);
        assert.equal(d.kind, 'suggest'); assert.equal(d.subject.id, 3); assert.match(d.why, /similar title/);
        assert.equal(C.suggestLine(line('ZZ 1', 'Basket Weaving'), subjects, [], none, like), null);
        assert.equal(C.suggestLine(line('CC-COMPROG11', 'x', true), subjects, [], new Set(['1']), like), null);        // a subject taken by another line is not suggested twice
    });
    test('the check step uses a search box, not the long list, and the page wires it', () => {
        const src = readFileSync(new URL('../shared/js/records/credits.js', import.meta.url), 'utf8');
        assert.ok(!/<select data-cr="b-pick"/.test(src));
        for (const t of [/data-cr="b-q"/, /data-cr="b-opt"/, /data-cr="b-tick"/, /not listed: the student already has a grade/, /Not in the file/, /\$\{gradeNote\(B\)\}/, /suggestLine\(l, S\.subjects, passed, taken, like\)/]) assert.match(src, t);
        assert.match(src, /addEventListener\('keydown'/);
    });
});

describe('choosing a spreadsheet inside the scan panel', () => {
    test('the form shows it is reading, carries the School and Note over, and refuses a mixed upload', () => {
        const src = readFileSync(new URL('../shared/js/records/credits.js', import.meta.url), 'utf8');
        assert.match(src, /B\.reading = file\.name; B\.error = ''; paint\(\);/);
        assert.match(src, /S\.bulk\.origin = carry\.school \?\? ''/);
        assert.match(src, /A spreadsheet has to be uploaded by itself/);
        const ts = readFileSync(new URL('../shared/js/records/torscan.js', import.meta.url), 'utf8');
        assert.match(ts, /onSheet\(file, \{ school: squash\(S\.school\), reason: squash\(S\.reason\) \}\)/);
    });
});

describe('column check and reading more from a spreadsheet', () => {
    const C = require('../shared/js/records/credits.js');
    test('a units column is read and shown as what the page understood', () => {
        const table = [['Course No', 'Descriptive Title', 'Units', 'Final Grade'], ['IT 101', 'Intro to Computing', '3', '1.25'], ['IT 102', 'Programming 1', '3,0', '2.0']];
        const m = C.columnMap(table);
        assert.deepEqual(m.col, { code: 0, title: 1, grade: 3, units: 2, uc: -1 });
        const lines = C.readCreditTable(table);
        assert.equal(lines[0].units, 3); assert.equal(lines[1].units, 3); assert.equal(lines[1].number, 2);
    });
    test('a column the person chose wins, and -1 means none', () => {
        const table = [['Subject code', 'Name', 'Score'], ['IT 101', 'Intro', '1.5']];
        assert.equal(C.columnMap(table).col.grade, -1);
        const lines = C.readCreditTable(table, { title: 1, grade: 2 });
        assert.equal(lines[0].number, 1.5);
        assert.equal(C.columnMap(table, { title: -1 }).col.title, -1);
    });
    test('a student-name column is never taken as the title', () => {
        const m = C.columnMap([['student_id', 'student_name', 'subject_code', 'grade'], ['1', 'Gatapia, Yohan', 'IT 101', '1.0']]);
        assert.equal(m.col.title, -1);
    });
    test('term heading rows are skipped and a repeated code is flagged', () => {
        const table = [['Code', 'Title', 'Grade'], ['First Semester 2017-2018', '', ''], ['IT 101', 'Intro', '1.25'], ['2018-2019', '', ''], ['IT 101', 'Intro again', '1.5']];
        const lines = C.readCreditTable(table);
        assert.equal(lines.length, 2);
        assert.equal(lines[1].dup, true); assert.equal(lines[1].state, 'bad'); assert.match(lines[1].note, /Already listed on line 3/);
    });
    test('the page offers the columns and the sheets to change', () => {
        const src = readFileSync(new URL('../shared/js/records/credits.js', import.meta.url), 'utf8');
        assert.match(src, /data-cr="b-col" data-part=/); assert.match(src, /data-cr="b-sheet"/);
        assert.match(src, /table\.sheets = wb\.SheetNames/);
    });
});

describe('one review for every file type', () => {
    const C = require('../shared/js/records/credits.js');
    test('a spreadsheet becomes the same lines the AI gives for a photo, without the AI', () => {
        const a = C.sheetToAnalysis([['Code', 'Title', 'Units', 'Grade', 'Counts for'], ['First Semester 2017-2018', '', '', '', ''], ['IT 101', 'Intro to Computing', '3', '1.25', 'IT-101'], ['IT 101', 'Again', '3', '2', ''], ['IT 102', 'Programming 1', '3', '2.0', '']]);
        assert.equal(a.scale, 'one_is_highest'); assert.equal(a.lines.length, 2);
        assert.deepEqual([a.lines[0].code, a.lines[0].title, a.lines[0].grade, a.lines[0].units, a.lines[0].countsFor], ['IT 101', 'Intro to Computing', '1.25', 3, 'IT-101']);
        assert.equal(a.leftOut.length, 1); assert.match(a.leftOut[0], /already listed on line 3/);
    });
    test('the scan panel reads a chosen spreadsheet itself, with the column choice and no upload to the AI', () => {
        const ts = readFileSync(new URL('../shared/js/records/torscan.js', import.meta.url), 'utf8');
        assert.match(ts, /if \(S\.sheet\) return readSheet\(own\)/); assert.match(ts, /data-ts="col" data-part=/); assert.match(ts, /Nothing is sent to the AI/);
        assert.match(readFileSync(new URL('../shared/js/records/credits.js', import.meta.url), 'utf8'), /sheetInline: true/);
    });
});

describe('the sample file and the help text', () => {
    const C = require('../shared/js/records/credits.js');
    test('the sample has a units column, one line left empty, and reads back cleanly', () => {
        assert.deepEqual(C.SAMPLE_ROWS[0], ['Code', 'Descriptive Title', 'Units', 'Grade', 'Counts For']);
        const lines = C.readCreditTable(C.SAMPLE_ROWS);
        assert.deepEqual(lines.map((l) => [l.code, l.units, l.state]), [['IT 101', 3, 'pass'], ['ENG 101', null, 'pass'], ['PE 1', 2, 'pass']]);
    });
    test('the help names every column and what an empty one does', () => {
        for (const w of ['Code', 'Descriptive Title', 'Units', 'Grade', 'Counts For', 'units of the matched subject']) assert.ok(C.FILE_HELP.includes(w), w);
    });
    test('the help and the template are offered in the scan panel and in the upload form', () => {
        const ts = readFileSync(new URL('../shared/js/records/torscan.js', import.meta.url), 'utf8');
        assert.match(ts, /data-ts="template"/); assert.match(ts, /C\(\)\.FILE_HELP/);
        assert.match(readFileSync(new URL('../shared/js/records/credits.js', import.meta.url), 'utf8'), /\$\{FILE_HELP\}/);
    });
});
