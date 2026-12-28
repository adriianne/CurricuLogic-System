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
        assert.match(one({ countsFor: '' }).why, /No subject left/);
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

    async function open({ lines, suggest = async () => [], save, tor = {} }) {
        const h = host(); const saved = []; let closed = 0;
        const ui = T.mount({ host: h, subjects: () => subjects, student: () => ({ first_name: 'Ana', last_name: 'Cruz' }), suggest,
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
        h.fire('click', 'approve', 0); assert.equal(ui.state.rows[0].decision, 'approved');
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
        h.fire('click', 'open', 0); h.fire('click', 'approve', 0);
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
