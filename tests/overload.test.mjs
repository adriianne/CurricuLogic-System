// overload.test.mjs
// Unit overload (db/147): a student asks the Dean for more units than the limit; the Dean approves the extra units; the plan page, the
// server checks and the labels honour it. The live-database checks are db/tools/test_147.sql.
//
//   node --test tests/overload.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const O = require('../shared/js/enrolment/overload.js');
const L = require('../shared/js/schedule/overloadlist.js');
const E = require('../shared/engine/engine.js');
const submitCore = require('../supabase/functions/submit-advising-request/core.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

describe('the engine: extra units', () => {
    test('an approved overload raises both limits and nothing else', () => {
        const base = { maxUnits: 21, maxUnitsGraduating: 21, targetUnits: 150 };
        assert.deepEqual(E.withExtraUnits(base, 3), { maxUnits: 24, maxUnitsGraduating: 24, targetUnits: 150 });
    });
    test('no extra, a bad extra, or no limit changes nothing', () => {
        const base = { maxUnits: 21, maxUnitsGraduating: 21 };
        for (const v of [0, -2, NaN, undefined, null, 'x']) assert.deepEqual(E.withExtraUnits(base, v), base);
        assert.deepEqual(E.withExtraUnits({}, 3), {});
        assert.equal(E.withExtraUnits(undefined, 3), undefined);
    });
    test('a fractional extra is cut to whole units', () => assert.equal(E.withExtraUnits({ maxUnits: 21 }, 2.9).maxUnits, 23));
});

describe('the server check: a plan over the limit needs the Dean\'s approval', () => {
    test('within the limit: fine, nothing over', () => {
        assert.deepEqual(submitCore.planUnits({ selectedUnits: 18, available: 21, extra: 0 }), { ok: true, over: 0 });
    });
    test('over with no approval: refused, and the sentence says how far over and where to ask', () => {
        const r = submitCore.planUnits({ selectedUnits: 24, available: 21, extra: 0 });
        assert.equal(r.ok, false);
        assert.equal(r.over, 3);
        assert.match(r.error, /3 units over your limit of 21/);
        assert.match(r.error, /Ask the Dean for an overload/);
    });
    test('over by what the Dean approved: allowed, and the label carries how many units are used', () => {
        assert.deepEqual(submitCore.planUnits({ selectedUnits: 24, available: 21, extra: 3 }), { ok: true, over: 3 });
        assert.deepEqual(submitCore.planUnits({ selectedUnits: 22, available: 21, extra: 3 }), { ok: true, over: 1 });
    });
    test('over by more than was approved: refused, with how much to remove', () => {
        const r = submitCore.planUnits({ selectedUnits: 25, available: 21, extra: 3 });
        assert.equal(r.ok, false);
        assert.match(r.error, /Dean approved 3 extra/);
        assert.match(r.error, /Remove 1 unit /);
    });
    test('the room counts units already being taken, and never goes below zero', () => {
        assert.equal(submitCore.planUnits({ selectedUnits: 3, available: 0, extra: 0 }).ok, false);
        assert.equal(submitCore.planUnits({ selectedUnits: 3, available: -5, extra: 3 }).over, 3);
    });

    // a small curriculum: 1st year has two regular semesters of 12 units (4 subjects of 3), so the limit is 12
    const subjects = [];
    let id = 1;
    for (const term of [1, 2]) for (let i = 0; i < 4; i++) subjects.push({ id: id++, code: `S${term}${i}`, title: 'T', units: 3, year_level: 1, term, is_active: true });
    const student = { id: 'st', year_level: 1 };
    const input = (picks, extraUnits = 0) => ({ student, records: [], subjects, rules: [], offerings: [], term: 1, selections: picks.map((subjectId) => ({ subjectId })), extraUnits });
    test('with the real engine: the whole semester is within the limit', () => {
        const r = submitCore.unitCheck({ engine: E }, input([1, 2, 3, 4]));
        assert.equal(r.ok, true);
        assert.equal(r.selectedUnits, 12);
        assert.equal(r.available, 12);
    });
    test('with the real engine: one subject more is 3 units over, refused without approval and allowed with it', () => {
        assert.equal(submitCore.unitCheck({ engine: E }, input([1, 2, 3, 4, 5])).ok, false);
        const ok = submitCore.unitCheck({ engine: E }, input([1, 2, 3, 4, 5], 3));
        assert.equal(ok.ok, true);
        assert.equal(ok.over, 3);
    });
    test('the same subject chosen twice is counted once', () => {
        assert.equal(submitCore.unitCheck({ engine: E }, input([1, 1, 2, 3, 4])).selectedUnits, 12);
    });
});

describe('the limits are still read from the curriculum', () => {
    test('assess-student and the student page add the approved units on top, and the edge functions read the approval', () => {
        assert.match(read('supabase/functions/assess-student/core.js'), /engine\.withExtraUnits\(engine\.curriculumLimits\(subjects\), input\.extraUnits\)/);
        assert.match(read('supabase/functions/assess-student/index.ts'), /from\("overload_request"\)[\s\S]*?\.eq\("status", "approved"\)/);
        assert.match(read('supabase/functions/submit-advising-request/index.ts'), /from\("overload_request"\)[\s\S]*?\.eq\("status", "approved"\)/);
        assert.match(read('features/student/studentdashboard.js'), /withExtraUnits\(CurricuLogicEngine\.curriculumLimits\(kb\.subjects\), OVERLOAD_EXTRA\)/);
    });
    test('the submit function refuses before it saves, labels the request after it is saved, and answers the dry run too', () => {
        const src = read('supabase/functions/submit-advising-request/index.ts');
        assert.match(src, /if \(!units\.ok\) return json\(422, \{ error: units\.error, reason: "over_unit_limit", overBy: units\.over \}\);/);
        assert.ok(src.indexOf('core.unitCheck') < src.indexOf('if (dryRun)'));
        assert.match(src, /db\.rpc\("label_overload_request", \{ p_request_id: requestId, p_units: overloadUnits \}\)/);
        assert.doesNotMatch(src, /from\("request"\)\s*\.update/);        // a student cannot update a request (found 11 Dec 2026): it goes through db/148
        assert.match(src, /overloadUnits, dryRun: true/);
    });
    test('the bundles that get deployed were rebuilt with the new code', () => {
        assert.match(read('supabase/functions/submit-advising-request/dist/index.js'), /function unitCheck/);
        assert.match(read('supabase/functions/assess-student/dist/index.js'), /withExtraUnits/);
    });
});

describe('the label', () => {
    test('a plan that uses extra units says so', () => {
        const html = O.pill({ overload_units: 3 });
        assert.match(html, /Approved overload plan \(\+3 units\)/);
        assert.match(O.pill({ overload_units: 1 }), /\+1 unit\)/);
    });
    test('a plan that does not use them has no label', () => {
        for (const r of [{}, { overload_units: 0 }, { overload_units: null }, null, undefined]) assert.equal(O.pill(r), '');
    });
});

describe('the student card', () => {
    const rows = [
        { id: 1, academic_year: 2026, term: 1, status: 'declined', decision_reason: 'No letter', created_at: '2026-12-01' },
        { id: 2, academic_year: 2026, term: 1, status: 'pending', requested_units: 3, created_at: '2026-12-05' },
        { id: 3, academic_year: 2025, term: 2, status: 'approved', approved_units: 6, created_at: '2026-05-01' },
    ];
    test('this term\'s open request first; an earlier term does not count', () => {
        assert.equal(O.currentState(rows, 2026, 1).kind, 'pending');
        assert.equal(O.currentState([rows[2]], 2026, 1).kind, 'none');
    });
    test('an approved request is the one that counts, over a waiting one', () => {
        const s = O.currentState([{ ...rows[1], status: 'approved', approved_units: 3 }, rows[0]], 2026, 1);
        assert.equal(s.kind, 'approved');
    });
    test('a declined request is shown (so the reason is read) when nothing else is open', () => {
        const s = O.currentState([rows[0]], 2026, 1);
        assert.equal(s.kind, 'declined');
        assert.equal(s.row.decision_reason, 'No letter');
        assert.equal(O.currentState([], 2026, 1).kind, 'none');
    });
    test('the request needs a subject and a reason in words', () => {
        assert.match(O.requestProblem({ subjectIds: [], reason: 'Failed Capstone 2' }), /Choose the subject/);
        for (const reason of ['', 'ab', '12345', '!!!!!']) assert.match(O.requestProblem({ subjectIds: [1], reason }), /in words/);
        assert.equal(O.requestProblem({ subjectIds: [1, 1, 2], reason: 'Failed Capstone 2 and must retake it' }), '');
        assert.match(O.requestProblem({ subjectIds: Array.from({ length: 11 }, (_, i) => i + 1), reason: 'Many subjects' }), /at most 10/);
    });
    test('database messages become plain sentences', () => {
        assert.match(O.describeError({ message: 'You already have an overload request this term.' }), /already have an overload request/);
        assert.match(O.describeError({ message: 'Failed to fetch' }), /connection was lost/);
        assert.match(O.describeError({ message: 'One of the subjects is not in your curriculum.' }), /not in your curriculum/);
        assert.match(O.describeError(null), /Could not save/);
    });
    test('the letter note is on the card, and it asks the Dean, not the adviser', () => {
        assert.match(O.LETTER_NOTE, /Subjects over the limit need the Dean's approval\. Submit a letter to the Dean's office\./);
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /Request overload/);
        assert.match(src, /Cancel this request/);
    });
    test('the page is asked without the label column before db/147 is applied', async () => {
        const calls = [];
        const r = await O.withLabel(async (label) => { calls.push(label); return label ? { error: { message: 'column request.overload_units does not exist' } } : { data: [1] }; });
        assert.deepEqual(calls, ['overload_units,', '']);
        assert.deepEqual(r.data, [1]);
        const ok = await O.withLabel(async (label) => ({ data: [label] }));
        assert.deepEqual(ok.data, ['overload_units,']);
    });
});

describe('the Dean\'s list', () => {
    const rows = [
        { id: 1, student_id: 'a', academic_year: 2026, term: 1, status: 'pending', student: { first_name: 'Jessa Mae', last_name: 'Bonifacio', student_id: '24001189' } },
        { id: 2, student_id: 'b', academic_year: 2025, term: 2, status: 'pending', student: { first_name: 'Old', last_name: 'Request', student_id: '23000001' } },
        { id: 3, student_id: 'c', academic_year: 2026, term: 1, status: 'approved', approved_units: 3, student: { first_name: 'Patricia', last_name: 'Arellano', student_id: '24001197' } },
        { id: 4, student_id: 'd', academic_year: 2026, term: 1, status: 'declined', student: { first_name: 'Paulo', last_name: 'Cabahug', student_id: '24001210' } },
        { id: 5, student_id: 'e', academic_year: 2026, term: 1, status: 'cancelled', student: { first_name: 'Gone', last_name: 'Away', student_id: '24009999' } },
    ];
    test('a waiting request of an earlier term is expired, not waiting (extra A)', () => {
        assert.equal(L.stateOf(rows[0], 2026, 1), 'waiting');
        assert.equal(L.stateOf(rows[1], 2026, 1), 'expired');
        assert.equal(L.stateOf(rows[2], 2026, 1), 'approved');
    });
    test('the counts', () => assert.deepEqual(L.counts(rows, 2026, 1), { waiting: 1, approved: 1, declined: 1, all: 5 }));
    test('the filter and the search by name or student ID', () => {
        const f = (o) => L.filterRows(rows, { year: 2026, term: 1, ...o }).map((r) => r.id);
        assert.deepEqual(f({ filter: 'waiting' }), [1]);
        assert.deepEqual(f({ filter: 'approved' }), [3]);
        assert.deepEqual(f({ filter: 'all' }), [1, 2, 3, 4, 5]);
        assert.deepEqual(f({ filter: 'all', search: 'patricia' }), [3]);
        assert.deepEqual(f({ filter: 'all', search: '24001189' }), [1]);
        assert.deepEqual(f({ filter: 'all', search: 'nobody' }), []);
        assert.deepEqual(f({ filter: 'expired' }), [2]);
    });
    test('the load next to a request: units being taken, and the subjects failed (each once, sorted)', () => {
        const recs = [
            { student_id: 'a', status: 'ENROLLED', subject: { code: 'IT-401', units: 9 } },
            { student_id: 'a', status: 'ENROLLED', subject: { code: 'IT-402', units: 3 } },
            { student_id: 'a', status: 'FAILED', subject: { code: 'CAP-102', units: 3 } },
            { student_id: 'a', status: 'FAILED', subject: { code: 'CAP-102', units: 3 } },
            { student_id: 'a', status: 'FAILED', subject: { code: 'ACC-101', units: 3 } },
            { student_id: 'b', status: 'FAILED', subject: { code: 'OTHER', units: 3 } },
        ];
        assert.deepEqual(L.loadSummary(recs, 'a'), { enrolledUnits: 12, failed: ['ACC-101', 'CAP-102'] });
        assert.deepEqual(L.loadSummary([], 'a'), { enrolledUnits: 0, failed: [] });
    });
    test('there is no box for the extra units: the Dean approves the units the student asked for', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        assert.doesNotMatch(src, /data-ol="units"|Extra units|unitsProblem/);
        assert.match(src, /dept_decide_overload', \{ p_id: id, p_approve: true, p_units: null, p_reason: null \}/);
        assert.match(src, /Approve \+\$\{esc\(r\.requested_units\)\}/);          // the button says what it approves
        assert.equal(L.MAX_APPROVE, 30);
        assert.match(src, /Number\(r\.requested_units\) > MAX_APPROVE/);                     // more than the database accepts: no Approve, decline instead
    });
    test('the list is compact: one line per request, details open on click, 20 rows at a time with Show more', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        assert.match(src, /const PAGE = 20;/);
        assert.match(src, /list\.slice\(0, st\.limit\)/);
        assert.match(src, /data-ol=\"more\"/);
        assert.match(src, /data-ol=\"toggle\"/);
        assert.match(src, /st\.limit = PAGE/);
    });
    test('the picker starts with the subjects already ticked in the plan, so PE 104 is not asked twice', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /st\.picked = new Set\(candidates\(\)\.filter\(\(c\) => c\.inPlan && reasonFor\(c, context\(\)\)\)\.map\(\(c\) => c\.id\)\)/);
        assert.match(src, /From your plan/);
        assert.match(src, /Other subjects/);
        assert.match(read('features/student/studentdashboard.js'), /inPlan: SELECTED_SUBJECT_IDS\.has\(e\.subject\.id\)/);
    });
    test('the initials on the avatar', () => {
        assert.equal(L.initialsOf({ first_name: 'Jessa Mae', last_name: 'Bonifacio' }), 'JB');
        assert.equal(L.initialsOf({ first_name: 'patricia', last_name: '' }), 'P');
        assert.equal(L.initialsOf(null), '?');
    });
    test('the card shows who, the subjects, the reason, and the load as three small stats, with a clear Approve and Decline', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        for (const part of ['rq-avatar', 'rq-subjects', 'rq-quote', 'rq-stats', 'Units asked', 'Taking now', 'Failed before', 'rq-approve', 'rq-decline']) assert.ok(src.includes(part), part);
    });
    test('the Overload tab lists only what is waiting; decided requests have moved to History, one tap away', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        assert.match(src, /filterRows\(st\.rows, \{ filter: 'waiting'/);
        assert.match(src, /data-ol="history"/);
        assert.match(src, /onHistory/);
        assert.match(src, /Waiting for your decision/);
        assert.match(src, /rq-empty/);
        assert.match(src, /No request matches that search/);
    });
    test('database messages become plain sentences', () => {
        assert.match(L.describeError({ message: 'This request is from an earlier term and has expired.' }), /expired/);
        assert.match(L.describeError({ message: 'That request was already decided or cancelled.' }), /already decided/);
        assert.match(L.describeError({ message: 'Failed to fetch' }), /connection was lost/);
    });
    test('writes only through dept_decide_overload', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        assert.deepEqual([...new Set([...src.matchAll(/\.rpc\('([a-z_]+)'/g)].map((m) => m[1]))], ['dept_decide_overload']);
        assert.doesNotMatch(src, /\.from\('overload_request'\)\s*\.(insert|update|delete)/);
    });
    test('declining asks for the reason first', () => assert.match(read('shared/js/schedule/overloadlist.js'), /Give the reason for declining, in words/));
    test('names and reasons are written safely', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        assert.match(src, /\$\{esc\(personName\(r\.student\)\)\}/);
        assert.match(src, /\$\{esc\(r\.reason\)\}/);
    });
});

describe('the pages', () => {
    const dh = read('features/department/departmentdashboard.html');
    const dj = read('features/department/departmentdashboard.js');
    test('the Department has ONE Student requests page with two tabs (Overload, History), and the scripts', () => {
        assert.match(dh, /<a href="#requests" data-view="requests">[\s\S]*?Student requests[\s\S]*?id="nav-requests" hidden/);
        assert.match(dh, /role="tablist"/);
        assert.match(dh, /data-req-mode="overload" aria-selected="true"><i[^>]*><\/i><span>Overload requests<\/span>/);
        // the section requests list was removed: no tab, no body, no script
        assert.doesNotMatch(dh, /data-req-mode="wishes"|wishes-body|wishlist\.js|Section requests/);
        assert.match(dh, /data-req-mode="history" aria-selected="false"><i[^>]*><\/i><span>History<\/span>/);
        assert.match(dh, /id="overload-body"/);
        assert.match(dh, /id="reqhistory-body" hidden/);
        assert.match(dh, /shared\/js\/schedule\/requesthistory\.js/);
        assert.match(dh, /shared\/js\/schedule\/overloadlist\.js/);
        assert.equal(L.TAB_LABEL, 'Overload requests');
        assert.match(dj, /requests:\s+'Student requests'/);
        assert.match(dj, /if \(REQ\.mode === 'overload'\) await initOverloadCard\(\); else await initHistoryCard\(\);/);
        assert.doesNotMatch(dj, /initWishesCard|refreshWishBadge|REQ\.wishes/);
        assert.match(dj, /onHistory: \(\) => showRequestMode\('history'\)/);
    });
    test('the switch remembers the tab used in this browser tab, and shows the number waiting as a badge', () => {
        assert.match(dj, /sessionStorage\.setItem\('curriculogic\.dept\.requests', REQ\.mode\)/);
        assert.match(dj, /b\.hidden = !REQ\.overload; b\.textContent = String\(REQ\.overload \|\| ''\);/);
        assert.match(dj, /setAttribute\('aria-selected', String\(b\.dataset\.reqMode === REQ\.mode\)\)/);
    });
    test('the dashboard\'s Needs attention list shows the waiting requests first, and each one opens its list', () => {
        assert.match(dj, /if \(REQ\.overload > 0\) \{\s*items\.push\(\{ kind: 'link', level: 'near', title: `\$\{REQ\.overload\} overload request\$\{REQ\.overload === 1 \? '' : 's'\} waiting`[^}]*href: '#overload'/);
        assert.doesNotMatch(dj, /section request/);
        // the requests come before the section-demand items
        assert.ok(dj.indexOf("href: '#overload'") < dj.indexOf('if (DEMAND_LOADED && SD) {'));
        // the whole row is the link (mouse and keyboard), and the dashboard follows the counts
        assert.match(dj, /role="link" tabindex="0" data-attn-go=/);
        assert.match(dj, /e\.key === 'Enter' \|\| e\.key === ' '/);
        assert.match(dj, /if \(\$\('attention-body'\) && typeof renderDashboardSummary === 'function'\) renderDashboardSummary\(\);/);
        assert.match(dj, /parts\.unshift\(`\$\{REQ\.overload\} student request/);
    });
    test('the look of the page: tabs, tiles, cards and lines, stacked on a phone, in dark mode, calm for reduced motion', () => {
        const css = read('shared/css/dashboard.css');
        for (const sel of ['.req-tab[aria-selected="true"]', '.rq-tiles { display: grid; grid-template-columns: repeat(4', '.rq-card.rq-waiting', '.rq-approve', '.rq-line {', '.attention-item.is-link']) assert.ok(css.includes(sel), sel);
        assert.match(css, /@media \(max-width: 760px\) \{\s*\.rq-tiles \{ grid-template-columns: repeat\(2/);
        assert.match(css, /html\[data-theme="dark"\] \.rq-tile-wait b/);
        assert.match(css, /prefers-reduced-motion: reduce\) \{ \.req-tab, \.rq-tile, \.rq-approve, \.rq-decline, \.attention-item\.is-link \{ transition: none; \} \}/);
    });
    test('the green Approve button keeps its colours even under the paper theme (it showed up empty once)', () => {
        const css = read('shared/css/dashboard.css');
        assert.match(css, /.rq-approve, .theme-paper .rq-approve { background: #059669 !important;[^}]*color: #fff !important; }/);
    });
    test('the section requests list is gone, and an old #wishes link opens the Overload tab', () => {
        assert.equal(existsSync(new URL('../shared/js/schedule/wishlist.js', import.meta.url)), false);
        assert.match(dj, /if \(name === 'wishes' \|\| name === 'overload'\) \{ REQ\.mode = 'overload'; return \{ name: 'requests', param: null \}; \}/);
    });
    test('the count is the waiting requests of this term and programme, and quiet before db/147', () => {
        assert.match(dj, /from\('overload_request'\)\.select\('id', \{ count: 'exact', head: true \}\)[\s\S]*?\.eq\('status', 'pending'\)/);
        assert.match(dj, /before db\/147 the table is not there: no badge, no error/);
    });
    test('the student page has the card on Build your plan, loads the approval first, and shows the label on a request', () => {
        const h = read('features/student/studentdashboard.html');
        assert.match(h, /id="overload-card"/);
        // at the bottom of Build your plan (after the Submit button), not above the subjects: most students never need it
        assert.ok(h.indexOf('id="req-submit"') < h.indexOf('id="overload-card"') && h.indexOf('id="overload-card"') < h.indexOf('id="view-myrequests"'));
        assert.match(h, /shared\/js\/enrolment\/overload\.js/);
        const j = read('features/student/studentdashboard.js');
        assert.match(j, /await loadOverloadExtra\(\);[^\n]*\n\s*RESULT = await runAssessment\(student\);/);
        assert.match(j, /if \(name === 'plan'\)\s+\{ initOverloadCard\(\); loadRequestPicker\(\); \}/);
        assert.match(j, /\$\{window\.Overload\?\.pill\(r\) \?\? ''\}/);
        assert.match(j, /select\('edp_result, edp_reason, ', 'overload_units, '\)/);
    });
    test('the adviser and the Registrar see the label on the plan they approve, and the pages still load before db/147', () => {
        for (const f of ['faculty/facultydashboard', 'registrar/registrardashboard']) {
            const j = read(`features/${f}.js`);
            assert.match(j, /window\.Overload\.withLabel\(\(label\) => supabase/);
            assert.match(j, /countEl\.insertAdjacentHTML\('beforeend', ' ' \+ window\.Overload\.pill\(req\)\)/);
            assert.match(read(`features/${f}.html`), /shared\/js\/enrolment\/overload\.js/);
        }
    });
    test('the card on Build your plan does not exist for the preview data, and nothing is saved there', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /const preview = !supabase;/);
        assert.match(src, /Preview: nothing is saved here\./);
    });
});

describe('the database part (db/147)', () => {
    const sql = read('db/147_overload_request.sql');
    test('the table: one open request per student and term, status and units checked', () => {
        assert.match(sql, /create table if not exists public\.overload_request/);
        assert.match(sql, /status\s+text\s+not null default 'pending' check \(status in \('pending', 'approved', 'declined', 'cancelled'\)\)/);
        assert.match(sql, /approved_units\s+integer check \(approved_units is null or approved_units between 1 and 30\)/);
        assert.match(sql, /overload_request_open\s+on public\.overload_request \(student_id, academic_year, term\) where status in \('pending', 'approved'\)/);
        assert.match(sql, /check \(cardinality\(subject_ids\) between 1 and 10\)/);
    });
    test('read-only for signed-in users; the student, the Department, the Registrar, the adviser and the Administrator may read', () => {
        assert.match(sql, /revoke all on public\.overload_request from anon, authenticated;\s*grant select on public\.overload_request to authenticated;/);
        assert.doesNotMatch(sql, /for (insert|update|delete) to authenticated/);
        for (const f of ['is_department_of_student', 'is_registrar_of_student', 'is_adviser_of_student', 'is_system_admin']) assert.ok(sql.includes(f), f);
    });
    test('the plan can carry the label', () => {
        assert.match(sql, /add column if not exists overload_request_id integer references public\.overload_request\(id\) on delete set null/);
        assert.match(sql, /add column if not exists overload_units integer check \(overload_units is null or overload_units > 0\)/);
    });
    test('the three functions are closed to the public and to visitors', () => {
        for (const f of ['student_request_overload(integer[], text)', 'student_cancel_overload(integer)', 'dept_decide_overload(integer, boolean, integer, text)']) {
            assert.ok(sql.includes(`revoke all on function public.${f} from public, anon;`), f);
            assert.ok(sql.includes(`grant execute on function public.${f} to authenticated;`), f);
        }
    });
    test('a student asks only for subjects of their own curriculum that they have not passed, with a reason in words', () => {
        assert.match(sql, /prospectus_id = v_pros and is_active/);
        assert.match(sql, /status in \('PASSED', 'ENROLLED'\)/);
        assert.match(sql, /Write the reason in words \(5 to 300 characters\)\./);
        assert.match(sql, /You already have an overload request this term\./);
    });
    test('only the Dean of the student\'s programme decides, only in the current term, and a decline needs a reason', () => {
        assert.match(sql, /not public\.is_department_of_student\(v_row\.student_id\)/);
        assert.match(sql, /This request is from an earlier term and has expired\./);
        assert.match(sql, /Give the reason for declining, in words/);
        assert.match(sql, /v_units < 1 or v_units > 30/);
    });
    test('there is no maximum except a sanity bound of 30 units (the team: no maximum, the Dean decides)', () => {
        assert.doesNotMatch(sql, /max_overload|maximum number of extra units/i);
    });
    test('the student is told when it is approved or declined, and every step is audited', () => {
        assert.match(sql, /'overload_approved'/);
        assert.match(sql, /'overload_declined'/);
        for (const a of ['REQUEST_OVERLOAD', 'CANCEL_OVERLOAD', 'APPROVE_OVERLOAD', 'DECLINE_OVERLOAD']) assert.ok(sql.includes(a), a);
    });
    test('the unit limit itself is not changed in the database', () => {
        assert.doesNotMatch(sql, /max_units|curriculumLimits/);
    });
    test('the rollback removes the functions, the two columns, the table and the backup entry', () => {
        const rb = read('db/147_rollback.sql');
        assert.match(rb, /drop function if exists public\.dept_decide_overload\(integer, boolean, integer, text\)/);
        assert.match(rb, /drop column if exists overload_request_id/);
        assert.match(rb, /drop column if exists overload_units/);
        assert.match(rb, /drop table if exists public\.overload_request/);
    });
    test('there is a rolled-back live test that applies the file inside its own batch', () => {
        const t = read('db/tools/test_147.sql');
        assert.match(t, /raise exception E'\\nTEST 147 REPORT/);
        assert.ok(t.includes('create table if not exists public.overload_request'));
        assert.ok(!/^begin;/m.test(t) && !/^commit;/m.test(t));
    });
});

describe('the redesigned student card', () => {
    test('the tracker has three steps, lit by where the request stands', () => {
        assert.deepEqual(O.stepStates('none'), ['todo', 'todo', 'todo']);
        assert.deepEqual(O.stepStates('pending'), ['done', 'current', 'todo']);
        assert.deepEqual(O.stepStates('approved'), ['done', 'done', 'current']);
        assert.deepEqual(O.stepStates('declined'), ['done', 'failed', 'todo']);
        assert.deepEqual(O.stepStates('anything else'), ['todo', 'todo', 'todo']);
    });
    test('the header tag says where it stands, in the same words as the Dean\'s page', () => {
        assert.deepEqual(O.tagFor({ kind: 'none' }), { cls: 'none', text: 'No request' });
        assert.deepEqual(O.tagFor({ kind: 'pending', row: {} }), { cls: 'wait', text: 'Waiting for the Dean' });
        assert.deepEqual(O.tagFor({ kind: 'approved', row: { approved_units: 3 } }), { cls: 'ok', text: 'Approved +3 units' });
        assert.deepEqual(O.tagFor({ kind: 'approved', row: { approved_units: 1 } }), { cls: 'ok', text: 'Approved +1 unit' });
        assert.deepEqual(O.tagFor({ kind: 'declined', row: {} }), { cls: 'off', text: 'Not approved' });
    });
    test('the unit bar: within the limit, over it, and over it with an approved extra', () => {
        const within = O.loadBar({ limit: 20, extra: 0, taking: 3, selected: 9 });
        assert.equal(within.used, 12);
        assert.equal(within.pct, 60);
        assert.equal(within.over, 0);
        assert.equal(within.tone, 'ok');
        assert.equal(within.text, '12 of 20 units');
        const over = O.loadBar({ limit: 20, extra: 0, taking: 0, selected: 23 });
        assert.equal(over.over, 3);
        assert.equal(over.tone, 'bad');
        assert.equal(over.pct, 100);
        const covered = O.loadBar({ limit: 20, extra: 3, taking: 0, selected: 23 });
        assert.equal(covered.tone, 'extra');
        assert.equal(covered.text, '23 of 20 units (+3 approved)');
        assert.equal(covered.pct, 100);
        const still = O.loadBar({ limit: 20, extra: 3, taking: 0, selected: 25 });
        assert.equal(still.tone, 'bad');
    });
    test('the line under the bar says what to do next, by where the request stands', () => {
        assert.match(O.overText('none', 3, 0), /Request an overload below, or remove a subject/);
        assert.match(O.overText('declined', 1, 0), /1 unit over the limit\. Request an overload below/);
        assert.match(O.overText('pending', 3, 0), /You can submit it once the Dean approves/);
        assert.match(O.overText('approved', 5, 3), /still 2 units over, even with the approval\. Remove them, or ask the Dean for more/);
        assert.match(O.overText('approved', 4, 3), /still 1 unit over.*Remove it/);
        assert.equal(O.overText('approved', 3, 3), '');
        assert.equal(O.overText('none', 0, 0), '');
    });
    test('without a limit there is no bar, and bad numbers do not break it', () => {
        assert.equal(O.loadBar(null), null);
        assert.equal(O.loadBar({ limit: 0 }), null);
        assert.equal(O.loadBar({ limit: 'x' }), null);
        assert.equal(O.loadBar({ limit: 20, taking: 'a', selected: undefined }).used, 0);
    });
    test('the page gives the card its load and tells it when the picked subjects change', () => {
        const j = read('features/student/studentdashboard.js');
        assert.match(j, /function overloadLoad\(\)/);
        assert.match(j, /getLoad: overloadLoad,/);
        assert.match(j, /OVERLOAD_UI\?\.setLoad\(\);/);
        assert.match(j, /unitLimits\(\)\.maxUnits - OVERLOAD_EXTRA/);          // the bar shows the limit WITHOUT the approved extra
    });
    test('the card shows the limit, the tracker, the form in numbered parts and the letter note', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /Your limit this term:/);
        assert.match(src, /ov-steps/);
        assert.match(src, /Which subject\(s\) from your plan go over your limit\?/);
        assert.match(src, /Why do you need the extra units\?/);
        assert.match(src, /ov-callout/);
        assert.match(src, /Over the limit|over the limit\. Request an overload below/);
    });
    test('the look: coloured edge per state, stacked on a phone, dark mode, and calm for people who ask for less motion', () => {
        const css = read('shared/css/dashboard.css');
        assert.match(css, /\.ov-card\.ov-pending \{ border-left-color: #f59e0b; \}/);
        assert.match(css, /\.ov-card\.ov-approved \{ border-left-color: #34d399; \}/);
        assert.match(css, /\.ov-card\.ov-declined \{ border-left-color: #fb7185; \}/);
        assert.match(css, /@media \(max-width: 600px\) \{\s*\.ov-steps \{ flex-direction: column;/);
        assert.match(css, /html\[data-theme="dark"\] \.ov-tag-ok/);
        assert.match(css, /prefers-reduced-motion: reduce\) \{ \.ov-bar i, \.ov-opt \{ transition: none; \} \}/);
    });
});

describe('the pop-up after a request is sent', () => {
    test('it says the request is not final until a letter reaches the Dean\'s office, and where the news will come', () => {
        const html = O.letterDialogHtml();
        assert.match(html, /role="alertdialog" aria-modal="true"/);
        assert.match(html, /Request sent to the Dean/);
        assert.match(html, /Your request is not final yet\./);
        assert.match(html, /Submit a letter to the Dean's office<\/strong>/);
        assert.match(html, /notified here and on your phone/);
        assert.match(html, /data-ov-dlg="ok">OK, I understand/);
    });
    test('it opens after a successful send only, and the inline message stays short', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /say\('Sent to the Dean\.', 'success'\);\s*showLetterDialog\(container\.ownerDocument\);/);
        // a failed send (an error) returns before the pop-up, and so does a problem found before sending
        const send = src.slice(src.indexOf("if (act === 'send') {"), src.indexOf("if (act === 'cancel') {"));
        assert.ok(send.indexOf('if (error) return say(describeError(error)') < send.indexOf('showLetterDialog'));
        assert.ok(send.indexOf('if (problem) return say(problem') < send.indexOf('showLetterDialog'));
    });
    test('it closes with the button, the Escape key or a click outside, and is not shown twice', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /e\.key === 'Escape'/);
        assert.match(src, /e\.target === modal \|\| e\.target\.closest\('\[data-ov-dlg="ok"\]'\)/);
        assert.match(src, /d\.querySelector\('\.ov-modal'\)\) return null;/);
        assert.match(src, /back\.focus\(\)/);                  // focus goes back to where it was
    });
    test('the look: centred over the page, above everything, in dark mode, and calm for people who ask for less motion', () => {
        const css = read('shared/css/dashboard.css');
        assert.match(css, /\.ov-modal \{ position: fixed; inset: 0; z-index: 9000; display: grid; place-items: center;/);
        assert.match(css, /html\[data-theme="dark"\] \.ov-dialog/);
        assert.match(css, /prefers-reduced-motion: reduce\) \{ \.ov-modal, \.ov-dialog \{ animation: none; \} \}/);
    });
});

describe('the Minimize button on the student card', () => {
    const src = read('shared/js/enrolment/overload.js');
    test('it folds the card down to its title row and remembers the choice', () => {
        assert.match(src, /data-ov="min"/);
        assert.match(src, /if \(act === 'min'\) \{ st\.min = !st\.min; saveMin\(st\.min\); draw\(\); return; \}/);
        assert.match(src, /localStorage/);
        const css = read('shared/css/dashboard.css');
        assert.match(css, /\.ov-card\.is-min \.ov-body \{ display: none; \}/);
    });
});

describe('the subjects a request named: ticked once when approved, and labelled in the plan list', () => {
    const sj = read('features/student/studentdashboard.js');
    const oj = read('shared/js/enrolment/overload.js');
    test('the card tells the page about a new request, approval or decision, with the request itself', () => {
        assert.match(oj, /const key = s\.kind \+ ':' \+ \(s\.row \? s\.row\.id : ''\);/);
        assert.match(oj, /await onChange\(extra, s\)/);
    });
    test('an approval ticks the named subjects that are still open, once per approval', () => {
        assert.match(sj, /function tickOverloadSubjects\(\)/);
        assert.match(sj, /if \(o\.kind !== 'approved' \|\| !o\.id \|\| !RESULT\) return;/);
        assert.match(sj, /curriculogic\.student\.overload\.ticked\./);
        assert.match(sj, /for \(const e of pickerCandidates\(\)\) if \(o\.ids\.has\(e\.subject\.id\)\) SELECTED_SUBJECT_IDS\.add\(e\.subject\.id\);/);
        assert.match(sj, /tickOverloadSubjects\(\);\s*if \(currentView\(\) === 'plan'\)/);
    });
    test('the list labels them: Overload approved once approved, Overload requested while waiting, nothing otherwise', () => {
        assert.match(sj, /Overload approved<\/span>/);
        assert.match(sj, /Overload requested<\/span>/);
        assert.match(sj, /\$\{overloadChip\(s\.id\)\}/);
        assert.match(sj, /if \(!OVERLOAD_STATE\.ids\.has\(subjectId\)\) return '';/);
    });
});

describe('the form lists only the subjects that can go over the limit', () => {
    const ctx = { yearLevel: 2, term: 2 };
    const sub = (o) => ({ id: 1, code: 'X', title: 'X', units: 3, retake: false, elective: false, yearLevel: 2, termNo: 2, ...o });
    test('a regular subject of the student\'s year and semester is not listed', () => {
        assert.equal(O.reasonFor(sub({}), ctx), '');
    });
    test('a retake, another year level, the other semester and an extra elective are listed, each with its reason', () => {
        assert.equal(O.reasonFor(sub({ retake: true }), ctx), 'Retake');
        assert.equal(O.reasonFor(sub({ yearLevel: 1 }), ctx), 'From year 1');
        assert.equal(O.reasonFor(sub({ yearLevel: 3 }), ctx), 'Ahead: year 3');
        assert.equal(O.reasonFor(sub({ termNo: 1 }), ctx), 'Other semester');
        assert.equal(O.reasonFor(sub({ elective: true, yearLevel: null, termNo: null }), ctx), 'Extra elective');
    });
    test('an elective slot of the student\'s own block is regular, and a subject with no details is always listed', () => {
        assert.equal(O.reasonFor(sub({ elective: true }), ctx), '');
        assert.equal(O.reasonFor({ id: 9, code: 'S', title: 'S', units: 3 }, ctx), 'Open subject');
        assert.equal(O.reasonFor(sub({ termNo: 1 }), {}), '');
    });
    test('the form shows the list, a link to every open subject, and keeps plan subjects ticked only when listed', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /const list = st\.all \? all : all\.filter\(\(c\) => c\.why\);/);
        assert.match(src, /data-ov=\"all\">Show all open subjects/);
        assert.match(src, /if \(act === 'all'\) \{ st\.all = true; draw\(\); return; \}/);
        assert.match(src, /None of your open subjects is normally over the limit/);
        const sj = read('features/student/studentdashboard.js');
        assert.match(sj, /getContext: \(\) => \(\{ yearLevel: Number\(STUDENT\?\.year_level\) \|\| null, term: CURRENT_TERM \}\)/);
        assert.match(sj, /retake: !!e\.retake, elective:/);
    });
});

describe('the Dean can select several waiting requests and approve them together', () => {
    const rows = [
        { id: 1, status: 'pending', academic_year: 2026, term: 1, requested_units: 3 },
        { id: 2, status: 'pending', academic_year: 2026, term: 1, requested_units: 6 },
        { id: 3, status: 'pending', academic_year: 2026, term: 1, requested_units: 31 },
        { id: 4, status: 'approved', academic_year: 2026, term: 1, requested_units: 3, approved_units: 3 },
    ];
    test('only a waiting request of 30 units or less can be picked', () => {
        assert.equal(L.approvable(rows[0], 2026, 1), true);
        assert.equal(L.approvable(rows[2], 2026, 1), false);      // too many units: decline it and ask for fewer subjects
        assert.equal(L.approvable(rows[3], 2026, 1), false);      // already decided
    });
    test('the totals of the picked requests', () => {
        assert.deepEqual(L.bulkTotals(rows, new Set([1, 2])), { count: 2, units: 9 });
        assert.deepEqual(L.bulkTotals(rows, []), { count: 0, units: 0 });
    });
    test('select all, a row checkbox, a confirm step, and one decision at a time', () => {
        const src = read('shared/js/schedule/overloadlist.js');
        for (const part of ['data-ol="pick-all"', 'data-ol="pick"', 'data-ol="bulk"', 'data-ol="bulk-yes"', 'data-ol="bulk-no"', 'Select all (']) assert.ok(src.includes(part), part);
        assert.match(src, /for \(const r of todo\) \{\s*const \{ error \} = await supabase\.rpc\('dept_decide_overload', \{ p_id: r\.id, p_approve: true, p_units: null, p_reason: null \}\);/);
        assert.match(src, /Approved \$\{ok\} of \$\{todo\.length\}\. Not approved:/);
        // a failure reason that ends with a full stop does not get a second one
        assert.ok(src.includes("f.replace(/\\.+$/, '')"));
        // nothing is approved until the Dean confirms
        assert.match(src, /if \(act === 'bulk'\) \{ if \(st\.picked\.size\) \{ st\.confirmBulk = true;/);
        assert.match(read('shared/css/dashboard.css'), /\.rq-bulk \{/);
    });
});

describe('a second step before a single Approve, and undo for ten minutes', () => {
    const lj = read('shared/js/schedule/overloadlist.js');
    const hj = read('shared/js/schedule/requesthistory.js');
    const H = require('../shared/js/schedule/requesthistory.js');
    test('Approve first asks "Approve +N for <name>?"; nothing is sent until "Yes, approve"', () => {
        assert.ok(lj.includes("if (act === 'approve') { st.confirmOne = Number(b.dataset.id);"));
        assert.ok(lj.includes('data-ol="approve-yes"') && lj.includes('data-ol="approve-no"'));
        assert.ok(lj.includes("if (act === 'approve-yes') {"));
        // the first click (approve) runs before the preview and busy checks and never calls the database
        const first = lj.indexOf("if (act === 'approve') { st.confirmOne");
        assert.ok(first > 0 && first < lj.indexOf("rpc('dept_decide_overload'"));
        assert.ok(lj.includes('You can undo it from History for 10 minutes'));
    });
    test('a decision can be undone for ten minutes, only approved or declined, and only for overload requests', () => {
        const now = Date.parse('2026-12-12T10:10:00Z');
        const base = { kind: 'overload', id: 6, outcome: 'approved', decidedAt: '2026-12-12T10:04:00Z' };
        assert.equal(H.canUndo(base, now), true);
        assert.equal(H.canUndo({ ...base, outcome: 'declined' }, now), true);
        assert.equal(H.canUndo({ ...base, decidedAt: '2026-12-12T09:59:00Z' }, now), false);   // 11 minutes ago
        assert.equal(H.canUndo({ ...base, outcome: 'cancelled' }, now), false);
        assert.equal(H.canUndo({ ...base, outcome: 'expired' }, now), false);
        assert.equal(H.canUndo({ ...base, decidedAt: null }, now), false);
        assert.equal(H.UNDO_MS, 600000);
    });
    test('the History line offers Undo, calls the database function, and tells the Overload tab', () => {
        assert.ok(hj.includes('data-rh="undo"') && hj.includes('Undo this decision'));
        assert.ok(hj.includes("supabase.rpc('dept_undo_overload', { p_id: Number(b.dataset.id) })"));
        assert.ok(hj.includes("if (typeof onUndo === 'function') onUndo();"));
        const dj = read('features/department/departmentdashboard.js');
        assert.ok(dj.includes('onUndo: () => { refreshOverloadBadge(); OVERLOAD?.reload(); }'));
    });
    test('db/149 has the function, its rollback and its live test', () => {
        const sql = read('db/149_overload_undo.sql');
        for (const part of ['dept_undo_overload(p_id integer)', "interval '10 minutes'", 'UNDO_OVERLOAD', "'overload_undone'", 'overload_request_id = p_id', 'revoke all on function public.dept_undo_overload(integer) from public, anon']) assert.ok(sql.includes(part), part);
        assert.ok(read('db/149_rollback.sql').includes('drop function if exists public.dept_undo_overload(integer)'));
        assert.ok(read('db/tools/test_149.sql').includes('TEST 149 REPORT'));
    });
});
