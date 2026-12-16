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
