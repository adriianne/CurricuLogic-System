// The Subject Credits page (shared/js/records/subjectcredits.js, db/163).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const P = createRequire(import.meta.url)('../shared/js/records/subjectcredits.js');
const students = [
    { id: 'a', student_id: '24000001', first_name: 'Ana', last_name: 'Cruz', student_type: 'regular' },
    { id: 'b', student_id: '24000002', first_name: 'Ben', last_name: 'Diaz', student_type: 'transferee' },
];

test('transferees and shiftees are listed first', () => {
    assert.deepEqual(P.findStudents(students, '').map(s => s.id), ['b', 'a']);
});

test('the search takes a name or an ID', () => {
    assert.deepEqual(P.findStudents(students, 'cruz').map(s => s.id), ['a']);
    assert.deepEqual(P.findStudents(students, '0002').map(s => s.id), ['b']);
    assert.deepEqual(P.findStudents(students, 'zzz'), []);
});

test('the page follows the programme dropdown', () => {
    assert.deepEqual(P.scopePrograms([1, 2], 2), [2]);
    assert.deepEqual(P.scopePrograms([1, 2], null), [1, 2]);
    assert.deepEqual(P.scopePrograms([1, 2], 9), [1, 2]);   // never one the person does not cover
});

test('the list can be narrowed to one kind of student', () => {
    assert.deepEqual(P.findStudents(students, '', 'transferee').map(s => s.id), ['b']);
    assert.deepEqual(P.findStudents(students, '', 'regular').map(s => s.id), ['a']);
});

test('the sample template reads back as three passing lines', async () => {
    const C = (await import('../shared/js/records/credits.js')).default;
    const lines = C.readCreditTable(C.SAMPLE_ROWS);
    assert.deepEqual(lines.map((l) => [l.code, l.state]), [['IT 101', 'pass'], ['ENG 101', 'pass'], ['PE 1', 'pass']]);
    assert.ok(lines.every((l) => l.ucCode === ''));
});

const subs = [
    { id: 1, code: 'CC-COMPROG11', title: 'Computer Programming 1', curriculum: 'BSIT 2024' },
    { id: 2, code: 'CC-INTCOM11', title: 'Introduction to Computing', curriculum: 'BSIT 2024' },
    { id: 3, code: 'PE 101', title: 'Movement Competency Training', curriculum: 'BSIT 2024' },
];
const pair = (id, code, title, sid) => ({ id, old_code: code, old_title: title, subject_id: sid, subject: subs.find((s) => s.id === sid) });

test('the subject search matches code or title, in any order of words, and lists the ones that start with them first', () => {
    assert.deepEqual(P.findSubjects(subs, 'prog').map((s) => s.id), [1]);
    assert.deepEqual(P.findSubjects(subs, 'computing intro').map((s) => s.id), [2]);
    assert.deepEqual(P.findSubjects(subs, 'pe').map((s) => s.id), [3]);
    assert.equal(P.findSubjects(subs, '').length, 3);
    assert.equal(P.findSubjects(subs, 'zzz').length, 0);
    assert.equal(P.findSubjects(subs, '', 2).length, 2);
});

test('a pair already in the list is caught, whatever the spacing or case of the old code', () => {
    const pairs = [pair(1, 'IT 101', 'Intro', 2)];
    assert.ok(P.checkPair(pairs, { oldCode: 'it101', subjectId: '2' }).same);
    assert.equal(P.checkPair(pairs, { oldCode: 'IT 101', subjectId: '1' }).same, null);
    assert.equal(P.checkPair(pairs, { oldCode: 'IT 101', subjectId: '1' }).other.length, 1);
    assert.equal(P.checkPair(pairs, { oldCode: 'IT 101', subjectId: '2' }, 1).same, null);   // editing that very pair
    assert.deepEqual(P.checkPair(pairs, { oldCode: '', subjectId: '2' }), { same: null, other: [] });
});

test('the list is narrowed by words and sorted by old subject, by what it counts for, or by use', () => {
    const pairs = [pair(1, 'PE 1', 'Fitness', 3), pair(2, 'IT 101', 'Intro', 2), pair(3, 'IS 101', 'Programming', 1)];
    const used = new Map([['PE1|3', 5], ['IT101|2', 1]]);
    assert.deepEqual(P.shownPairs(pairs, used, '').map((p) => p.id), [3, 2, 1]);
    assert.deepEqual(P.shownPairs(pairs, used, '', { key: 'for', dir: 1 }).map((p) => p.id), [3, 2, 1]);
    assert.deepEqual(P.shownPairs(pairs, used, '', { key: 'used', dir: -1 }).map((p) => p.id), [1, 2, 3]);
    assert.deepEqual(P.shownPairs(pairs, used, '', { key: 'old', dir: -1 }).map((p) => p.id), [1, 2, 3]);
    assert.deepEqual(P.shownPairs(pairs, used, 'computer prog').map((p) => p.id), [3]);
    assert.deepEqual(P.shownPairs(pairs, used, 'zzz'), []);
});

test('the page has the upload button, the help line, the search boxes and the used-for column', async () => {
    const fs = await import('node:fs');
    const js = fs.readFileSync(new URL('../shared/js/records/subjectcredits.js', import.meta.url), 'utf8');
    for (const re of [/data-sc="scan"/, /Upload a transcript/, /How this list is used/, /data-sc="pairQ"/, /data-sc="subjectQ"/, /'Used for'/, /from\('subject_credit'\)/, /No credits yet/]) assert.match(js, re);
});
