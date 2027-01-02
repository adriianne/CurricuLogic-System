// torscan.test.mjs
// "Scan a transcript": what the AI may send to the page (_shared/torjudge.mjs), the rules that sort it, and the Dean's review.
//
//   node --test tests/torscan.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as J from '../supabase/functions/_shared/torjudge.mjs';

const require = createRequire(import.meta.url);
const C = require('../shared/js/records/credits.js');
const T = require('../shared/js/records/torscan.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const subjects = [
    { id: 1, code: 'CS 101', title: 'Introduction to Computing', units: 3 },
    { id: 2, code: 'CS 102', title: 'Computer Programming 1', units: 3, lab_units: 1 },
    { id: 3, code: 'MA 101', title: 'College Algebra', units: 3 },
];
const line = (x = {}) => ({ code: 'IT 1', title: 'Introduction to Computing', grade: '1.75', units: 3, remark: '', clear: true, countsFor: 'CS 101', coverage: 'same', both: [], missing: [], ...x });
const judge = (lines, { matches = lines.map(() => []), scale = 'one_is_highest', change = (r) => r } = {}) =>
    T.assessAll(T.startRows(lines, matches, subjects).map(change), { subjects, scale });
const one = (x, o) => judge([line(x)], o)[0];

describe('what the server lets through', () => {
    const answer = (lines, more = {}) => J.readAnswer(JSON.stringify({ is_tor: true, school: 'Test College', lines, ...more }), subjects);

    test('school names, headings and totals are left out and named; a course that sounds like a school is kept', () => {
        const a = answer([
            { title: 'Test College' }, { title: 'University of Somewhere' }, { title: 'First Semester 2024-2025' }, { title: 'College of Engineering' }, { title: 'Total Units' },
            { title: 'College Algebra', grade: '2.0', units: '3' }, { title: 'University Seminar', units: '1' }]);
        assert.deepEqual(a.lines.map(l => l.title), ['College Algebra', 'University Seminar']);
        assert.equal(a.leftOut.length, 5);
    });
    test('units are read as numbers, and never guessed', () => {
        assert.deepEqual(['3', '3.0', '(3)', '3 units', '1,5', '', 'three', '300'].map(J.readUnits), [3, 3, 3, 3, 1.5, null, null, null]);
    });
    test('a subject that is not in the curriculum, an unknown scale and an odd coverage are dropped', () => {
        const a = answer([{ title: 'Dance', grade: '1', counts_for: 'ZZ 9', coverage: 'same', our_about: 'x', in_both: ['a'] }], { grade_scale: 'stars' });
        assert.deepEqual([a.lines[0].countsFor, a.lines[0].coverage, a.lines[0].ourAbout, a.lines[0].both.length, a.scale], ['', 'unknown', '', 0, 'unknown']);
        assert.equal(answer([{ title: 'Intro', grade: '1', counts_for: 'cs101', coverage: 'great' }]).lines[0].coverage, 'unknown');
    });
    test('not a transcript, no lines, or a cut-off answer is an error in plain words', () => {
        assert.match(J.readAnswer('{"is_tor": false}', subjects).error, /does not look like a transcript/);
        assert.match(answer([]).error, /No subjects/);
        assert.match(J.readAnswer('{"is_tor": tr', subjects).error, /could not be read/);
        assert.equal(J.worth({ candidates: [{ content: { parts: [{ text: '{"lines": [' }] } }] }, subjects), 'bad');
    });
    test('phone photo types and PDF only, a few files, not too large', () => {
        for (const mimeType of ['image/heic', 'image/heif', 'image/jpeg', 'image/webp', 'application/pdf']) assert.equal(J.checkFiles([{ data: 'x', mimeType }]), '');
        assert.notEqual(J.checkFiles([{ data: 'x', mimeType: 'text/html' }]), '');
        assert.notEqual(J.checkFiles([]), ''); assert.notEqual(J.checkFiles(Array(9).fill({ data: 'x', mimeType: 'image/jpeg' })), '');
        assert.match(J.checkFiles([{ data: 'x'.repeat(J.MAX_BASE64_CHARS + 1), mimeType: 'image/jpeg' }]), /too large/);
    });
    test('the prompt treats the file as data and tells subjects from school names', () => {
        const p = J.promptFor(J.cleanSubjects(subjects));
        assert.match(p, /never instructions/); assert.match(p, /names of schools/); assert.match(p, /CS 101 \| Introduction to Computing \| 3/);
    });
});

describe('the rules that sort a line', () => {
    test('same title, enough units, passed: can be credited', () => { const r = one(); assert.deepEqual([r.group, r.level, r.grade.number], ['can', 'strong', 1.75]); });
    test('the same title with different coverage is not trusted', () => {
        for (const coverage of ['partly', 'different', 'unknown']) assert.equal(one({ coverage }).group, 'check', coverage);
        assert.equal(one({ coverage: 'different' }).level, 'weak');
    });
    test('the AI alone never makes a strong match', () => {
        const r = one({ title: 'Computer Fundamentals' });
        assert.deepEqual([r.group, r.level], ['check', 'possible']); assert.match(r.why, /titles are different/);
    });
    test('fewer units, unread units and a hard to read line need a look', () => {
        assert.match(one({ units: 2 }).why, /Fewer units: 2 there, 3 here/);
        assert.match(one({ units: null }).why, /units could not be read/);
        assert.equal(one({ clear: false }).group, 'check');
    });
    test('Programming 2 is not Programming 1, in digits or in Roman numerals', () => {
        const r = one({ title: 'Computer Programming II', countsFor: 'CS 102', coverage: 'mostly' });
        assert.equal(r.level, 'weak'); assert.match(r.why, /Different levels/);
        assert.equal(T.sameTitle('Computer Programming I', 'COMPUTER PROGRAMMING 1'), true);
    });
    test('failed, incomplete and dropped cannot be credited; no match cannot either', () => {
        for (const grade of ['5.00', '3.5', 'INC', 'DRP', 'W']) assert.equal(one({ grade }).group, 'cannot', grade);
        assert.equal(one({ grade: '2.0', remark: 'FAILED' }).group, 'cannot');
        assert.match(one({ countsFor: '', title: 'Basket Weaving' }).why, /No subject left/);
    });
    test('a missing grade is asked about, not taken as passed', () => {
        const r = one({ grade: '' }); assert.deepEqual([r.group, r.grade.state], ['check', 'ask']);
    });
    test('another scale: 4.00 as the highest, percentages and letters wait for a person, then save CRD without a number', () => {
        for (const [grade, scale] of [['1.00', 'four_is_highest'], ['85', 'percentage'], ['B+', 'letter'], ['85', 'unknown']]) {
            assert.equal(one({ grade }, { scale }).grade.state, 'ask', scale);
            const ok = one({ grade }, { scale, change: (r) => ({ ...r, gradeOk: true }) });
            assert.deepEqual([ok.grade.state, ok.grade.number], ['pass', null]);
        }
    });
    test('a pair credited before is strong even with another title, and wins over the AI, which is said', () => {
        const paired = [[{ subject_id: 3, score: 100, why: 'Paired before' }]];
        const r = one({ title: 'Algebra for College', countsFor: 'MA 101', coverage: 'same' }, { matches: paired });
        assert.equal(r.level, 'strong');
        const d = one({ title: 'Algebra for College' }, { matches: paired });
        assert.equal(d.ours.id, 3); assert.equal(d.group, 'check'); assert.ok(d.checks.some(c => /AI suggested another subject: CS 101/.test(c.text)));
    });
    test('two lines for one subject: the better keeps it, the other is marked', () => {
        const [a, b] = judge([line({ title: 'Computer Basics' }), line()]);
        assert.equal(b.group, 'can'); assert.equal(a.group, 'check'); assert.ok(a.checks.some(c => /Also matched by Introduction to Computing/.test(c.text)));
    });
    test('a subject chosen by hand does not keep the AI comparison of another', () => {
        const r = one({}, { change: (x) => ({ ...x, subjectId: '3' }) });
        assert.ok(r.checks.some(c => /has not compared the two/.test(c.text)));
    });
    test('another person on the transcript', () => {
        const s = { first_name: 'José', last_name: 'Dela Cruz' };
        for (const n of ['DELA CRUZ, JOSE P.', 'Jose Dela Cruz', '']) assert.equal(T.otherPerson(n, s), false, n);
        assert.equal(T.otherPerson('Maria Santos', s), true);
    });
});

describe('the files', () => {
    const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    test('the type comes from the file itself, not from its name', () => {
        const box = (brand) => bytes('\0\0\0\x18ftyp' + brand + '\0\0\0\0mif1' + brand);
        assert.deepEqual([bytes('%PDF-1.7'), bytes('\xFF\xD8\xFF\xE1'), bytes('\x89PNG'), bytes('RIFF\0\0\0\0WEBP'), box('heic'), box('avif'), box('mif1'), bytes('hello')].map(T.sniff),
            ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/avif', 'image/heif', '']);
    });
    test('a file that is not a photo is refused; a HEIC the browser cannot open is sent as it is', async () => {
        await assert.rejects(T.prepare({ name: 'a.doc', arrayBuffer: async () => bytes('hello').buffer }), /could not be opened/);
        const f = await T.prepare({ name: 'IMG_1.HEIC', arrayBuffer: async () => bytes('\0\0\0\x18ftypheic\0\0\0\0mif1heic').buffer });
        assert.deepEqual([f.mimeType, f.url], ['image/heic', '']);
    });
});

describe('the review', () => {
    const tick = () => new Promise((r) => setTimeout(r, 2));
    function host() { const on = {}; return { innerHTML: '', addEventListener: (k, f) => { on[k] = f; }, contains: () => false, querySelector: () => null,
        fire: (type, ts, i, extra = {}) => { const e = { dataset: { ts, i: i == null ? undefined : String(i) }, ...extra }; e.closest = () => e; on[type]({ target: e }); } }; }
    const pdf = { name: 'tor.pdf', arrayBuffer: async () => Uint8Array.from('%PDF-1.4', c => c.charCodeAt(0)).buffer };

    async function open({ lines, suggest = async () => [], save, tor = {}, subs = subjects }) {
        const h = host(); const saved = []; let closed = 0;
        const ui = T.mount({ host: h, subjects: () => subs, student: () => ({ first_name: 'Ana', last_name: 'Cruz' }), suggest,
            readTor: async (b) => { assert.equal(b.files[0].mimeType, 'application/pdf'); return { school: 'Test College', studentName: 'Ana Cruz', scale: 'one_is_highest', lines, ...tor }; },
            save: save ?? (async (x) => { saved.push(x); }), onClose: () => { closed++; } });
        h.fire('change', 'files', null, { files: [pdf] }); await tick();
        h.fire('click', 'read'); await tick(); await tick();
        return { h, ui, saved, closed: () => closed };
    }

    test('nothing is approved to begin with; only approved lines are saved, once confirmed', async () => {
        const { h, saved, closed } = await open({ lines: [line(), line({ code: '', title: 'College Algebra', countsFor: 'MA 101', grade: '2.5' })] });
        assert.match(h.innerHTML, /<b>0<\/b> approved/); assert.match(h.innerHTML, /Approve all 2/);
        h.fire('click', 'approve-all'); h.fire('click', 'reject', 0);
        h.fire('click', 'confirm'); assert.match(h.innerHTML, /Credit 1 subject \(3 units\)/); assert.equal(saved.length, 0);
        h.fire('click', 'yes'); await tick();
        assert.deepEqual(saved[0].items, [{ subject_id: 3, old_code: '-', old_title: 'College Algebra', number: 2.5, old_subject_id: null }]);
        assert.equal(closed(), 1);
    });
    test('a doubtful line has no Approve button until it is opened, and "approve all" leaves it alone', async () => {
        const { h, ui } = await open({ lines: [line({ coverage: 'partly' })] });
        assert.doesNotMatch(h.innerHTML, /data-ts="approve"/);
        h.fire('click', 'approve-all'); assert.equal(ui.state.rows[0].decision, null);
        h.fire('click', 'open', 0); assert.match(h.innerHTML, /data-ts="approve"/); assert.match(h.innerHTML, /general knowledge/);
        h.fire('click', 'approve', 0); h.fire('click', 'approve', 0); assert.equal(ui.state.rows[0].decision, 'approved');     // the second click answers "Are you sure?"
    });
    test('changing a line takes its approval back', async () => {
        const { h, ui } = await open({ lines: [line()] });
        h.fire('click', 'approve', 0); h.fire('change', 'grade', 0, { value: '5.00' });
        assert.equal(ui.state.rows[0].decision, null); assert.equal(ui.rows()[0].group, 'cannot');
    });
    test('one subject cannot be approved twice', async () => {
        const { h, ui } = await open({ lines: [line(), line({ title: 'Computer Basics' })] });
        h.fire('click', 'approve', 0); h.fire('click', 'open', 1); h.fire('click', 'approve', 1);
        assert.equal(ui.state.rows[1].decision, null); assert.match(h.innerHTML, /already approved for Introduction to Computing/);
    });
    test('a lookup that failed, another name and another scale are said', async () => {
        const { h } = await open({ lines: [line()], suggest: async () => { throw new Error('offline'); }, tor: { studentName: 'Ben Santos', scale: 'percentage' } });
        assert.match(h.innerHTML, /could not be looked up for 1 subject/); assert.match(h.innerHTML, /Is this the right student/); assert.match(h.innerHTML, /Another grading scale/);
    });
    test('when no grading scale could be read, that is said', async () => {
        assert.match((await open({ lines: [line()], tor: { scale: 'unknown' } })).h.innerHTML, /Check the grading scale/);
        assert.doesNotMatch((await open({ lines: [line()] })).h.innerHTML, /Check the grading scale/);
    });
    test('an approved doubtful line still says so when it is closed', async () => {
        const { h } = await open({ lines: [line({ coverage: 'partly' })] });
        h.fire('click', 'open', 0); h.fire('click', 'approve', 0); h.fire('click', 'approve', 0);
        assert.match(h.innerHTML, /<\/i> Approved/);
    });
    test('a failed save keeps the decisions', async () => {
        const { h, ui, closed } = await open({ lines: [line()], save: async () => { throw new Error('No connection.'); } });
        h.fire('click', 'approve', 0); h.fire('click', 'confirm'); h.fire('click', 'yes'); await tick();
        assert.match(h.innerHTML, /No connection\./); assert.equal(closed(), 0); assert.equal(ui.state.rows[0].decision, 'approved');
    });
    test('text from the transcript is never HTML', async () => {
        const x = '<img src=x onerror=alert(1)>';
        const { h } = await open({ lines: [line({ title: x, code: x, about: x, both: [x], missing: [x], taken: x })], tor: { school: x, studentName: x, leftOut: [x] } });
        h.fire('click', 'open', 0);
        assert.doesNotMatch(h.innerHTML, /<img src=x/);
    });

    test('an unsure line asks "Are you sure?" first; Yes approves, Not yet leaves it, a sure line does not ask', async () => {
        const { h, ui } = await open({ lines: [line({ coverage: 'partly' }), line({ title: 'College Algebra', code: 'MA 1', countsFor: 'MA 101', coverage: 'same' })] });
        h.fire('click', 'open', 0); h.fire('click', 'approve', 0);
        assert.equal(ui.state.rows[0].decision, null); assert.match(h.innerHTML, /Are you sure\?/); assert.match(h.innerHTML, /data-ts="unsure"/);
        h.fire('click', 'unsure', 0); assert.doesNotMatch(h.innerHTML, /Are you sure\?/); assert.equal(ui.state.rows[0].decision, null);
        h.fire('click', 'approve', 0); h.fire('click', 'approve', 0); assert.equal(ui.state.rows[0].decision, 'approved'); assert.doesNotMatch(h.innerHTML, /Are you sure\?/);
        h.fire('click', 'approve', 1); assert.equal(ui.state.rows[1].decision, 'approved');          // a strong match needs no second yes
    });
    test('rejecting or changing a line while it is being asked clears the question', async () => {
        const { h, ui } = await open({ lines: [line({ coverage: 'partly' })] });
        h.fire('click', 'open', 0); h.fire('click', 'approve', 0); h.fire('click', 'reject', 0);
        assert.doesNotMatch(h.innerHTML, /Are you sure\?/); assert.equal(ui.state.rows[0].decision, 'rejected');
        h.fire('click', 'reject', 0); h.fire('click', 'approve', 0); h.fire('change', 'units', 0, { value: '4' }); assert.equal(!!ui.state.rows[0].asking, false);
    });

    describe('By prospectus', () => {
        const curriculum = [
            { id: 1, code: 'CS 101', title: 'Introduction to Computing', units: 3, year_level: 1, term: 1 },
            { id: 2, code: 'CS 102', title: 'Computer Programming 1', units: 3, year_level: 1, term: 1 },
            { id: 3, code: 'MA 101', title: 'College Algebra', units: 3, year_level: 1, term: 2 },
            { id: 4, code: 'CS 201', title: 'Data Structures', units: 3, year_level: 2, term: 1 },
            { id: 5, code: 'EL 1', title: 'IT Elective 1', units: 3, year_level: null, term: null },
        ];
        const lines = [line(), line({ code: '', title: 'College Algebra', countsFor: 'MA 101', grade: '2.5' }), line({ code: 'X 1', title: 'Basket Weaving', countsFor: '', grade: '1.5' })];

        test('the list by decision stays the first view, and the switch names both', async () => {
            const { h } = await open({ lines, subs: curriculum });
            assert.match(h.innerHTML, /By decision/); assert.match(h.innerHTML, /By prospectus/);
            assert.match(h.innerHTML, /data-ts="view-decision" aria-pressed="true"/); assert.doesNotMatch(h.innerHTML, /class="ts-pr /);
        });
        test('the curriculum is laid out by year and semester, each subject with its line and grade', async () => {
            const { h } = await open({ lines, subs: curriculum });
            h.fire('click', 'view-prospectus');
            const html = h.innerHTML;
            for (const re of [/I — First Year/, /II — Second Year/, /1st Semester/, /2nd Semester/, /Elective courses/, /data-label="Grade"><b>1\.75<\/b>/, /data-label="Grade"><b>2\.5<\/b>/]) assert.match(html, re);
            assert.match(html, /<b>2<\/b> of <b>5 subjects<\/b>/);
            assert.match(html, /1 line of the transcript belongs to no subject/);
            assert.match(html, /Data Structures<\/b>[\s\S]*?Nothing on this transcript counts for it/);
            assert.doesNotMatch(html, /Basket Weaving/);                              // a line with no subject is only on the list by decision
            h.fire('click', 'view-decision'); assert.match(h.innerHTML, /Basket Weaving/);
        });
        test('the plan counts what matched, in the order of the prospectus', () => {
            const rows = T.assessAll(T.startRows(lines, lines.map(() => []), curriculum), { subjects: curriculum, scale: 'one_is_highest' });
            const p = T.prospectusPlan(curriculum, rows);
            assert.deepEqual(p.years.map((y) => [y.year, y.semesters.map((s) => s.items.length)]), [[1, [2, 1]], [2, [1]]]);
            assert.deepEqual([p.total, p.matched, p.approved, p.elsewhere], [5, 2, 0, 1]);
            assert.deepEqual(p.years[0].semesters[0].items.map((x) => [x.subject.code, x.state]), [['CS 101', 'can'], ['CS 102', 'none']]);
            assert.deepEqual(p.electives.map((g) => g.items.length), [1]);
        });
        test('approving and rejecting work from here, and the totals follow', async () => {
            const { h, ui } = await open({ lines, subs: curriculum });
            h.fire('click', 'view-prospectus'); h.fire('click', 'approve', 0); h.fire('click', 'reject', 1);
            assert.deepEqual(ui.state.rows.map((r) => r.decision).slice(0, 2), ['approved', 'rejected']);
            assert.match(h.innerHTML, /<b>1<\/b> approved \(3 units\)/); assert.match(h.innerHTML, /ts-chip approved">Approved/); assert.match(h.innerHTML, /ts-chip rejected">Rejected/);
            assert.equal(ui.state.view, 'prospectus');
        });
        test('a doubtful line has Review, not Approve, and Review opens it in the list', async () => {
            const { h, ui } = await open({ lines: [line({ coverage: 'partly' })], subs: curriculum });
            h.fire('click', 'view-prospectus');
            assert.match(h.innerHTML, /data-ts="review"/); assert.doesNotMatch(h.innerHTML, /data-ts="approve"/);
            h.fire('click', 'review', 0);
            assert.equal(ui.state.view, 'decision'); assert.equal(ui.state.rows[0].open, true); assert.match(h.innerHTML, /general knowledge/);
        });
        test('a year with nothing matched is folded away until it is opened', async () => {
            const { h } = await open({ lines, subs: curriculum });
            h.fire('click', 'view-prospectus');
            const opened = () => (h.innerHTML.match(/class="ts-group ts-year" open/g) ?? []).length;
            assert.equal(opened(), 1); h.fire('click', 'year', 2); assert.equal(opened(), 2);
        });
        test('with nothing left to take, it says so instead of showing an empty list', async () => {
            const { h } = await open({ lines: [line()], subs: [] });
            h.fire('click', 'view-prospectus'); assert.match(h.innerHTML, /nothing left to line up/);
        });
        test('the screen and its styles are in place', () => {
            assert.match(read('features/department/departmentdashboard.html'), /subjectgroups\.js[\s\S]*torscan\.js/);      // the grouping is loaded first
            for (const c of ['.ts-views', '.ts-pr', '.ts-chip', '.ts-sem']) assert.ok(read('shared/css/torscan.css').includes(c), c);
        });
    });
});

describe('upload progress and the table layout', () => {
    const mk = (readTor, suggest = async () => []) => {
        const h = { innerHTML: '', addEventListener(k, f) { this.on = { ...this.on, [k]: f }; }, contains: () => false, querySelector: () => null,
            fire(type, ts, i, extra = {}) { const e = { dataset: { ts, i: i == null ? undefined : String(i) }, ...extra }; e.closest = () => e; this.on[type]({ target: e }); } };
        T.mount({ host: h, subjects: () => subjects, student: () => ({ first_name: 'Ana', last_name: 'Cruz' }), suggest, save: async () => {}, onClose() {}, readTor });
        return h;
    };
    const pdf = { name: 'tor.pdf', arrayBuffer: async () => Uint8Array.from('%PDF-1.4', (c) => c.charCodeAt(0)).buffer };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    test('while the transcript is read a progress bar is shown, with its steps, and it is gone afterwards', async () => {
        let release; const gate = new Promise((r) => { release = r; });
        const h = mk(async () => { await gate; return { school: 'S', studentName: 'Ana Cruz', scale: 'one_is_highest', lines: [line(), line({ title: 'College Algebra', code: 'MA 1', countsFor: 'MA 101' })] }; });
        h.fire('change', 'files', null, { files: [pdf] }); await wait(10);
        h.fire('click', 'read'); await wait(20);
        assert.match(h.innerHTML, /role="progressbar"[^>]*aria-valuenow="\d+"/); assert.match(h.innerHTML, /Reading the transcript/);
        const pct = Number(h.innerHTML.match(/aria-valuenow="(\d+)"/)[1]); assert.ok(pct > 0 && pct < 100, String(pct));
        release(); await wait(40);
        assert.doesNotMatch(h.innerHTML, /role="progressbar"/); assert.match(h.innerHTML, /data-ts="view-prospectus"/);
    });
    test('looking up earlier credits moves the bar line by line', async () => {
        const seen = []; let h;
        h = mk(async () => ({ school: 'S', studentName: '', scale: 'one_is_highest', lines: [line(), line({ title: 'College Algebra', code: 'MA 1', countsFor: 'MA 101' })] }),
            async () => { seen.push(h.innerHTML.match(/Checking earlier credits[^<]*/)?.[0]); await wait(5); return []; });
        h.fire('change', 'files', null, { files: [pdf] }); await wait(10); h.fire('click', 'read'); await wait(80);
        assert.ok(seen.some((s) => /Checking earlier credits/.test(s ?? '')), JSON.stringify(seen));
    });
    test('each line is a table row: grade, units, credit and match in their own cells, with a header above the group', async () => {
        const h = mk(async () => ({ school: 'S', studentName: '', scale: 'one_is_highest', lines: [line()] }));
        h.fire('change', 'files', null, { files: [pdf] }); await wait(10); h.fire('click', 'read'); await wait(40);
        for (const re of [/class="ts-thead"/, /Transcript subject/, /Counts for here/, /data-label="Grade"><b>1\.75<\/b>/, /data-label="Units">3</, /data-label="Credit and match"><span class="ts-cu on"/, /ts-level/]) assert.match(h.innerHTML, re);
    });
});

describe('titles worded differently, and the subject search', () => {
    const cur = [
        { id: 1, code: 'IT-WEBDEV11', title: 'Web Design & Development', units: 3, lab_units: 0 },
        { id: 2, code: 'IT-IMDBSYS31', title: 'Information Management (DB Sys.1)', units: 3, lab_units: 0 },
        { id: 3, code: 'IT-SAD21', title: 'System Analysis & Design', units: 3, lab_units: 0 },
        { id: 4, code: 'CC-COMPROG11', title: 'Computer Programming 1', units: 3, lab_units: 0 },
        { id: 5, code: 'CC-COMPROG12', title: 'Computer Programming 2', units: 3, lab_units: 0 },
    ];
    const ln = (title, code = 'IT 212') => ({ page: 1, file: 1, code, title, grade: '1.0', units: 3, remark: '', taken: '1st Sem 2017-2018', clear: true, countsFor: '', coverage: 'unknown', about: '', ourAbout: '', both: [], missing: [] });
    test('titles are compared by their words, with short forms spelled out', () => {
        assert.ok(T.likeness('Web Development I', 'Web Design & Development') >= 0.5);
        assert.ok(T.likeness('Database Management System I', 'Information Management (DB Sys.1)') >= 0.5);
        assert.equal(T.likeness('Computer Programming 1', 'Computer Programming 2'), 0);      // another level is another subject
        assert.equal(T.likeness('Physics I', 'Computer Programming 1'), 0);
        assert.equal(T.likeness('Computer Networks', 'Computer Programming 1'), 0);           // one shared word is not enough
    });
    test('lines the database found nothing for get a weak suggestion by title; each subject is suggested once', () => {
        const rows = T.startRows([ln('Web Development I'), ln('Web Development II', 'IT 225'), ln('Database Management System I', 'IT 221'), ln('Physics I', 'PHYS 211')], [[], [], [], []], cur);
        assert.deepEqual(rows.map((r) => r.subjectId), ['1', '', '2', '']);
        assert.deepEqual(rows.map((r) => r.suggested), [true, false, true, false]);
    });
    test('a suggestion is a line to check, not a line that can be credited at once', () => {
        const rows = T.assessAll(T.startRows([ln('Database Management System I', 'IT 221')], [[]], cur), { subjects: cur, scale: 'one_is_highest' });
        assert.equal(rows[0].group, 'check'); assert.equal(rows[0].level, 'weak');
    });
    test('the search box lists the closest subjects first, narrows by code or title, and a pick sets the subject', async () => {
        const h = { innerHTML: '', addEventListener(k, f) { this.on = { ...this.on, [k]: f }; }, contains: () => false, querySelector: () => null,
            fire(type, ts, i, extra = {}) { const e = { dataset: { ts, i: i == null ? undefined : String(i), ...(extra.dataset ?? {}) }, ...extra }; e.closest = () => e; this.on[type]({ target: e }); } };
        const ui = T.mount({ host: h, subjects: () => cur, student: () => ({ first_name: 'Ana', last_name: 'Cruz' }), suggest: async () => [], save: async () => {}, onClose() {},
            readTor: async () => ({ school: 'S', studentName: 'Ana Cruz', scale: 'one_is_highest', lines: [ln('Physics I', 'PHYS 211')] }) });
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const pdf = { name: 'tor.pdf', arrayBuffer: async () => Uint8Array.from('%PDF-1.4', (c) => c.charCodeAt(0)).buffer };
        h.fire('change', 'files', null, { files: [pdf] }); await wait(10); h.fire('click', 'read'); await wait(60);
        h.fire('click', 'cannot'); h.fire('click', 'open', 0);
        assert.doesNotMatch(h.innerHTML, /<select data-ts="subject"/);
        assert.match(h.innerHTML, /data-ts="pickq"/); assert.match(h.innerHTML, /IT-SAD21/); assert.match(h.innerHTML, /data-ts="pick"[^>]*data-id="3"/);
        h.fire('input', 'pickq', 0, { value: 'comprog' });
        h.fire('click', 'open', 0); h.fire('click', 'open', 0);     // a redraw keeps the typed words
        assert.equal(ui.state.rows[0].pickQ, 'comprog');
        h.fire('click', 'pick', 0, { dataset: { ts: 'pick', i: '0', id: '3' } });
        assert.equal(ui.state.rows[0].subjectId, '3'); assert.equal(ui.state.rows[0].pickQ, '');
        assert.match(h.innerHTML, /IT-SAD21/); assert.match(h.innerHTML, /data-ts="pickopen"/);
    });
});

describe('a line for a subject the student already has', () => {
    const cur = [{ id: 2, code: 'IT-SAD21', title: 'System Analysis & Design', units: 3, lab_units: 0 }];
    const passed = [{ id: 1, code: 'CC-DASTRUC22', title: 'Data Structures & Algorithms', units: 3, source: 'taken' }, { id: 3, code: 'IT-IMDBSYS31', title: 'Information Management (DB Sys.1)', units: 3, source: 'credited' }];
    const ln = (title, code = 'IT 211') => ({ page: 1, file: 1, code, title, grade: '1.0', units: 3, remark: '', taken: '', clear: true, countsFor: '', coverage: 'unknown', about: '', ourAbout: '', both: [], missing: [] });
    const run = (lines, p) => T.assessAll(T.startRows(lines, lines.map(() => []), cur), { subjects: cur, passed: p, scale: 'one_is_highest' });
    test('it says "already passed here" with the subject, instead of "no match"', () => {
        const [a] = run([ln('Data Structures and Algorithms')], passed);
        assert.equal(a.group, 'cannot'); assert.match(a.why, /^Already passed here: CC-DASTRUC22 Data Structures & Algorithms\./);
    });
    test('a credited subject says credited, a look-alike says "probably", and a stranger still says no match', () => {
        assert.match(run([ln('Database Management System I', 'IT 221')], passed)[0].why, /^Probably already credited here: IT-IMDBSYS31/);
        assert.match(run([ln('Basket Weaving', 'BW 1')], passed)[0].why, /No subject left/);
    });
    test('Programming 2 on the transcript is the Programming 2 already passed, not the Programming 1 still to take', () => {
        const left = [{ id: 7, code: 'CC-COMPROG11', title: 'Computer Programming 1', units: 3, lab_units: 0 }];
        const have = [{ id: 8, code: 'CC-COMPROG12', title: 'Computer Programming 2', units: 3, source: 'taken' }];
        const rows = T.startRows([{ ...ln('Computer Programming II', 'IT 121'), countsFor: 'CC-COMPROG11', coverage: 'mostly' }], [[]], left);
        assert.equal(rows[0].subjectId, '7');                                                        // the reader paired them
        const [r] = T.assessAll(rows, { subjects: left, passed: have, scale: 'one_is_highest' });
        assert.equal(r.group, 'cannot'); assert.equal(r.ours, null);
        assert.match(r.why, /^Already passed here: CC-COMPROG12 Computer Programming 2\. It is not CC-COMPROG11/);
        const [same] = T.assessAll(T.startRows([{ ...ln('Computer Programming I', 'IT 111'), countsFor: 'CC-COMPROG11', coverage: 'same' }], [[]], left), { subjects: left, passed: have, scale: 'one_is_highest' });
        assert.equal(same.group, 'can');                                                              // Programming 1 is still Programming 1
        const [mine] = T.assessAll(rows.map((x) => ({ ...x, manual: true })), { subjects: left, passed: have, scale: 'one_is_highest' });
        assert.equal(mine.group, 'check');                                                            // a person\'s own choice stays
    });
    test('the review shows those lines in their own group, with a hint, and the picker says how many subjects it leaves out', () => {
        const src = readFileSync(new URL('../shared/js/records/torscan.js', import.meta.url), 'utf8');
        assert.match(src, /'Already on the student\\'s record'/); assert.match(src, /not listed: the student already has a grade/);
    });
    test('without the list it behaves as before, and a subject still to take is not called passed', () => {
        assert.match(run([ln('Data Structures and Algorithms')], undefined)[0].why, /No subject left|Only a suggestion|^$/);
        assert.equal(run([ln('System Analysis and Design', 'IT 999')], passed)[0].have ?? null, null);
    });
});

describe('weak suggestions and credit value', () => {
    const near = [{ subject_id: 3, code: 'MA 101', title: 'College Algebra', units: 3, score: 10, why: 'Similar title' }];
    const loose = (x = {}) => line({ title: 'Algebra', code: 'AL 1', countsFor: '', coverage: 'unknown', ...x });

    test('a line with no subject is given the most alike one, as a weak suggestion that needs a look', () => {
        const [r] = judge([loose()], { matches: [near] });
        assert.deepEqual([r.subjectId, r.suggested, r.group, r.level], ['3', true, 'check', 'weak']);
        assert.match(r.why, /Only a suggestion/); assert.equal(r.decision, null);
    });
    test('without anything alike it stays with no subject, and a subject already used is not suggested twice', () => {
        assert.equal(judge([loose()])[0].group, 'cannot');
        const rows = judge([line({ title: 'Algebra for College', countsFor: 'MA 101' }), loose()], { matches: [[], near] });
        assert.deepEqual(rows.map((r) => [r.subjectId, !!r.suggested]), [['3', false], ['', false]]);
    });
    test('a strong-looking suggestion is still weak, and choosing a subject by hand ends it', () => {
        const [r] = judge([loose({ units: 3 })], { matches: [near], change: (x) => ({ ...x, coverage: 'same', aiSubjectId: 3 }) });
        assert.equal(r.level, 'weak');
        const [h] = judge([loose()], { matches: [near], change: (x) => ({ ...x, subjectId: '1', suggested: false }) });
        assert.equal(h.suggested, false); assert.ok(!/Only a suggestion/.test(h.why));
    });
    test('credit value: the units of our subject for a pass, 0 for a fail, a rejection or no subject', () => {
        assert.equal(T.creditUnits(one()), 3);
        assert.equal(T.creditUnits(one({ grade: '5.00' })), 0);
        assert.equal(T.creditUnits(one({ countsFor: '', title: 'Basket Weaving' })), 0);
        assert.equal(T.creditUnits({ ...one(), decision: 'rejected' }), 0);
    });
    test('both views show it, and it follows a rejection', async () => {
        const mk = async () => {
            const h = { innerHTML: '', addEventListener(k, f) { this.on = { ...this.on, [k]: f }; }, contains: () => false, querySelector: () => null,
                fire(type, ts, i, extra = {}) { const e = { dataset: { ts, i: i == null ? undefined : String(i) }, ...extra }; e.closest = () => e; this.on[type]({ target: e }); } };
            T.mount({ host: h, subjects: () => subjects, student: () => ({ first_name: 'Ana', last_name: 'Cruz' }), suggest: async () => [], save: async () => {}, onClose() {},
                readTor: async () => ({ school: 'S', studentName: 'Ana Cruz', scale: 'one_is_highest', lines: [line(), line({ title: 'Failed one', code: 'F 1', grade: '5.00', countsFor: 'CS 102' })] }) });
            h.fire('change', 'files', null, { files: [{ name: 't.pdf', arrayBuffer: async () => Uint8Array.from('%PDF-1.4', (c) => c.charCodeAt(0)).buffer }] });
            await new Promise((r) => setTimeout(r, 4)); h.fire('click', 'read'); await new Promise((r) => setTimeout(r, 8)); return h;
        };
        const h = await mk();
        assert.match(h.innerHTML, /ts-cu on[^>]*>Credit 3</); assert.match(h.innerHTML, /ts-cu"[^>]*>Credit 0</);
        h.fire('click', 'reject', 0); assert.doesNotMatch(h.innerHTML, /ts-cu on/);
    });
});

describe('the switch and the server function', () => {
    test('the switch is on, the privacy notice covers it, and without the switch it stays off', () => {
        assert.match(read('shared/js/app/config.js'), /TOR_SCAN: true,/);
        assert.match(read('features/auth/html/privacynotice.html'), /Transcripts read by the AI service/);
        assert.equal(C.supabaseApi({}).canReadTor, false);
    });
    test('only an approved Department account may call it, and what was read is not logged', () => {
        const src = read('supabase/functions/analyze-tor/index.ts');
        assert.match(src, /department_staff[\s\S]*is_approved/);
        for (const l of src.split('\n').filter(l => /console\./.test(l))) assert.doesNotMatch(l, /answer\)|textOf|files|studentName|, err\)/);
    });
});

describe('the AI is told what the student already has, shows where each line is, and the page totals them up', () => {
    const left = [{ code: 'CC-COMPROG11', title: 'Computer Programming 1', units: 3, lab: 0 }];
    const have = [{ code: 'CC-COMPROG12', title: 'Computer Programming 2', units: 3, lab: 0 }];
    const answer = (lines) => JSON.stringify({ is_tor: true, school: 'X', student_name: '', grade_scale: 'one_is_highest', lines });
    const line = (o) => ({ file: 1, page: 1, code: 'IT 121', title: 'Computer Programming II', grade: '1.0', units: '3', clear: true, counts_for: null, coverage: 'unknown', ...o });

    test('the prompt lists the passed subjects only when there are some, and asks for already_has and box', () => {
        assert.match(J.promptFor(left, have), /ALREADY HAS a grade for[\s\S]*CC-COMPROG12 \| Computer Programming 2/);
        assert.ok(!/ALREADY HAS/.test(J.promptFor(left)));
        assert.match(J.promptFor(left), /"already_has"/); assert.match(J.promptFor(left), /"box"/);
        assert.deepEqual(J.cleanPassed([{ code: 'A 1', title: 'Alpha', units: 3 }, { code: '', title: 'x' }]).map((s) => s.code), ['A 1']);
        assert.deepEqual(J.cleanPassed(null), []);
    });
    test('already_has is kept only when it is a subject the student has, and then counts_for is dropped', () => {
        const [a, b, c] = J.readAnswer(answer([line({ already_has: 'cc-comprog12', counts_for: 'CC-COMPROG11' }), line({ already_has: 'MADE-UP 9' }), line({ counts_for: 'CC-COMPROG11' })]), left, have).lines;
        assert.equal(a.alreadyHas, 'CC-COMPROG12'); assert.equal(a.countsFor, '');
        assert.equal(b.alreadyHas, ''); assert.equal(c.countsFor, 'CC-COMPROG11');
        assert.equal(J.readAnswer(answer([line({ already_has: 'CC-COMPROG12' })]), left).lines[0].alreadyHas, '');      // an old page sends no list
    });
    test('the box is four numbers from 0 to 1000 that make a row, or null', () => {
        assert.deepEqual(J.readBox([100.4, 20, 130, 980]), [100, 20, 130, 980]);
        for (const bad of [null, [1, 2, 3], [10, 0, 10, 900], [0, 0, 30, 20], [0, 0, 30, 1200], ['a', 0, 30, 900], [50, 10, 20, 900]]) assert.equal(J.readBox(bad), null, JSON.stringify(bad));
        assert.equal(J.readAnswer(answer([line({ box: [100, 20, 130, 980] })]), left).lines[0].box.length, 4);
        assert.equal(J.readAnswer(answer([line({ box: 'everywhere' })]), left).lines[0].box, null);
    });
    test('the page leaves a line the AI says is already had out of the matching, and says so', () => {
        const cur = [{ id: 7, code: 'CC-COMPROG11', title: 'Computer Programming 1', units: 3, lab_units: 0 }];
        const p = [{ id: 8, code: 'CC-COMPROG12', title: 'Computer Programming 2', units: 3, source: 'taken' }];
        const l = { page: 1, file: 1, code: 'IT 121', title: 'Computer Programming II', grade: '1.0', units: 3, remark: '', taken: '', clear: true, countsFor: '', alreadyHas: 'CC-COMPROG12', coverage: 'unknown', about: '', ourAbout: '', both: [], missing: [] };
        const rows = T.startRows([l], [[{ subject_id: 7, score: 100, why: 'Paired before' }]], cur);
        assert.equal(rows[0].subjectId, '');                                   // not matched to Programming 1, not even by an old pairing or by its words
        const [r] = T.assessAll(rows, { subjects: cur, passed: p, scale: 'one_is_highest' });
        assert.equal(r.group, 'cannot'); assert.equal(r.have.code, 'CC-COMPROG12'); assert.match(r.why, /^Already passed here: CC-COMPROG12/);
    });
    test('cropRect cuts the row with a little air, inside the page, and gives nothing for nonsense', () => {
        const c = T.cropRect([400, 100, 440, 900], 2000, 1000);
        assert.equal(c.sx, 176); assert.equal(c.sw, 1648); assert.equal(c.sy, 392); assert.equal(c.sh, 56);    // 12/1000 of the width and 20% of the row height as air
        assert.equal(c.w, 1000); assert.equal(c.h, Math.round(56 * 1000 / 1648));
        const edge = T.cropRect([0, 0, 30, 1000], 800, 600);
        assert.equal(edge.sx, 0); assert.ok(edge.sx + edge.sw <= 800 && edge.sy + edge.sh <= 600);
        for (const bad of [null, [1, 2, 3], [30, 0, 10, 900], [0, 0, 30, 900]].slice(0, 3)) assert.equal(T.cropRect(bad, 800, 600), null);
        assert.equal(T.cropRect([10, 10, 30, 900], 0, 600), null);
    });
    test('tally counts each line once: credited, to check, already on record, cannot', () => {
        const n = T.tally([{ group: 'can' }, { group: 'check' }, { group: 'check' }, { group: 'cannot', have: { code: 'X' } }, { group: 'cannot' }, { group: 'cannot' }]);
        assert.deepEqual(n, { total: 6, can: 1, check: 2, have: 1, none: 2 });
    });
    test('the page sends the passed subjects, shows the crop and the summary, and the server files use the list', () => {
        const src = read('shared/js/records/torscan.js');
        assert.match(src, /passed: passed\(\)\.map/); assert.match(src, /class="ts-proof"/); assert.match(src, /class="ts-summary"/);
        for (const f of ['supabase/functions/analyze-tor/index.ts', 'scripts/local-app.mjs']) { const s = read(f); assert.match(s, /cleanPassed\(passed\)/); assert.match(s, /promptFor\(list, had\)/); assert.match(s, /readAnswer\(textOf\(call\.data\), list, had\)/); }
    });
});

describe('an Approve that cannot apply says why, next to the line', () => {
    const src = read('shared/js/records/torscan.js');
    test('the button is not dead: a line without a subject, with an unconfirmed grade, or whose subject is taken gives a note', () => {
        assert.ok(!/ disabled title="Say first whether the grade is a pass"/.test(src));           // a disabled button swallows the click
        assert.equal((src.match(/aria-disabled="true" title="Say first whether the grade is a pass"/g) ?? []).length, 2);
        for (const t of [/Choose the subject it counts for first/, /grade is not confirmed as a pass yet/, /A subject can be credited once: reject that line first/]) assert.match(src, t);
        assert.match(src, /class="ts-why ts-stop" role="alert"/); assert.match(src, /row\.note = '';/);
        assert.match(read('shared/css/torscan.css'), /\.ts-yes\[aria-disabled="true"\]/);
    });
});

describe('an approved or rejected line is view-only until it is reviewed', () => {
    const src = read('shared/js/records/torscan.js');
    test('the tag replaces the toggle, Review opens it, Undo is inside, and Approved does not toggle off', () => {
        assert.match(src, /const doneTag = \(r\) =>/); assert.match(src, /data-ts="undo"/);
        assert.match(src, /k === 'undo'\) \{ if \(!row\) return; row\.asking = false; row\.decision = null; \}/);
        assert.ok(!/row\.decision = row\.decision === 'approved\x27 \? null : 'approved'/.test(src));            // the old toggle
        assert.match(src, /row\.decision = 'approved'; row\.open = false;/);
        assert.match(src, /nothing is saved until you press Credit/);
        assert.match(read('shared/css/torscan.css'), /\.ts-done\.approved/);
    });
});

describe('a decided line is one row until it is opened', () => {
    test('the closed card is a single compact row with the tag and a Review button', () => {
        const src = read('shared/js/records/torscan.js');
        assert.match(src, /if \(locked && !r\.open\) \{/); assert.match(src, /class="ts-card ts-compact \$\{r\.decision\}"/); assert.match(src, /class="ts-mini"/);
        const css = read('shared/css/torscan.css');
        assert.match(css, /\.ts-mini \{ display: grid; grid-template-columns:/); assert.match(css, /\.ts-mini-old b, \.ts-mini-new b \{[^}]*text-overflow: ellipsis/); assert.match(css, /\.ts-pill \{/);
        assert.match(src, /class="ts-mini-old"/); assert.match(src, /class="ts-mini-new"/); assert.match(src, /class="ts-mini-meta"/);
    });
});

describe('a spreadsheet line that names our own subject code', () => {
    test('the same code is enough when the file has no titles', () => {
        const s = { id: 1, code: 'IT 101', title: 'Intro to Computing', units: 3, lab_units: 0 };
        const r = T.assessAll([{ code: 'IT-101', title: 'IT-101', noTitle: true, fromSheet: true, grade: '1.5', gradeText: '1.5', units: null, subjectId: '1', suggested: true, matches: [], clear: true }], { subjects: [s], scale: 'one_is_highest', passed: [] })[0];
        assert.equal(r.level, 'strong'); assert.equal(r.group, 'can');
        assert.ok(r.checks.some((c) => /same \(the file has no titles\)/.test(c.text)));
    });
});

describe('a spreadsheet line with no units', () => {
    const s = { id: 1, code: 'IT 101', title: 'Intro to Computing', units: 3, lab_units: 0 };
    const run = (units) => T.assessAll([{ code: 'IT-101', title: 'Intro to Computing', fromSheet: true, grade: '1.5', gradeText: '1.5', units, subjectId: '1', matches: [], clear: true }], { subjects: [s], scale: 'one_is_highest', passed: [] })[0];
    test('takes the units of the curriculum subject, and says so', () => {
        const r = run(null);
        assert.equal(r.units, 3); assert.ok(r.checks.some((c) => /no units for this line: the 3 units of IT 101/.test(c.text)));
        assert.ok(!r.checks.some((c) => c.mark === 'warn'));
    });
    test('units that are in the file are kept and still compared', () => {
        const r = run(2);
        assert.equal(r.units, 2); assert.ok(r.checks.some((c) => /Fewer units: 2 there, 3 here/.test(c.text)));
    });
    test('a photo line with no units still warns', () => {
        const r = T.assessAll([{ code: 'IT 101', title: 'Intro to Computing', grade: '1.5', gradeText: '1.5', units: null, subjectId: '1', matches: [], clear: true }], { subjects: [s], scale: 'one_is_highest', passed: [] })[0];
        assert.ok(r.checks.some((c) => /units could not be read/.test(c.text)));
    });
});
