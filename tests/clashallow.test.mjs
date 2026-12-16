// Clash override (db/156): the Department lets one student take two sections that overlap, this term only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CA = require('../shared/js/enrolment/clashallow.js');
const SC = require('../shared/js/schedule/scheduleconflicts.js');
const Check = require('../shared/js/enrolment/systemcheck.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const meet = (start, end) => ({ schedule_days: 'MW', start_time: start, end_time: end });
const item = (id, subjectId, section, start = '09:00', end = '10:30') => ({
    id, subject_id: subjectId, status: 'valid', subject: { code: 'S' + subjectId }, offering: { section, ...meet(start, end) },
});
const rows = [{ id: 7, subject_a: 1, section_a: 'A', subject_b: 2, section_b: 'B', reason: 'Behind <b>' }];

test('allows() works either way round, for the exact sections only', () => {
    assert.ok(CA.allows(rows, 1, 'A', 2, 'B'));
    assert.ok(CA.allows(rows, 2, 'B', 1, 'A'));
    assert.equal(CA.allows(rows, 1, 'B', 2, 'B'), null);
    assert.equal(CA.allows([], 1, 'A', 2, 'B'), null);
});

test('the adviser is not blocked by an allowed pair, and the note says it was allowed', () => {
    const items = CA.mark([item(10, 1, 'A'), item(11, 2, 'B', '09:30', '11:00')], rows);
    assert.equal(Check.blocked(items, SC.meetingsClash).ids.size, 0);
    assert.match(Check.noteHtml(items, SC.meetingsClash), /allowed by the Dean: S1 with S2/);
});

test('a third overlapping subject is still blocked', () => {
    const items = CA.mark([item(10, 1, 'A'), item(11, 2, 'B'), item(12, 3, 'C')], rows);
    const b = Check.blocked(items, SC.meetingsClash);
    assert.deepEqual([...b.clashing].sort(), [10, 11, 12]);
    assert.deepEqual(b.clashWith.get(10), ['S3']);
});

test('without the allowance the pair is blocked', () => {
    const items = CA.mark([item(10, 1, 'A'), item(11, 2, 'B')], []);
    assert.equal(Check.blocked(items, SC.meetingsClash).clashing.size, 2);
});

test('the label is escaped and only on the covered section', () => {
    const [a, b, c] = CA.mark([item(10, 1, 'A'), item(11, 2, 'B'), item(12, 3, 'C')], rows);
    assert.match(CA.pill(a), /Clash allowed by Dean/);
    assert.match(CA.pill(b), /Clash allowed by Dean/);
    assert.doesNotMatch(CA.pill(a), /<b>/);
    assert.equal(CA.pill(c), '');
});

test('the Department can only allow two sections that really overlap', () => {
    const s = (subjectId, section, m) => ({ subjectId, section, meetings: [m] });
    assert.equal(CA.check(s(1, 'A', meet('09:00', '10:00')), s(2, 'B', meet('09:30', '11:00')), [], SC).ok, true);
    assert.equal(CA.check(s(1, 'A', meet('09:00', '10:00')), s(2, 'B', meet('10:00', '11:00')), [], SC).ok, false);
    assert.equal(CA.check(s(1, 'A', meet('09:00', '10:00')), s(1, 'B', meet('09:00', '10:00')), [], SC).ok, false);
    assert.equal(CA.check(s(1, 'A', meet('09:00', '10:00')), s(2, 'B', meet('09:00', '10:00')), rows, SC).ok, false);
});

test('a failed read allows nothing', async () => {
    const client = { from: () => { throw new Error('no table'); } };
    assert.deepEqual(await CA.load(client, 'x', { term: 1, year: 2026 }), []);
});

test('every page that needs it loads the module, and only the Department functions write', () => {
    // 16 Dec 2026: the Dean can no longer allow a clash (not what the panel meant), so the Department page has no card for it.
    assert.doesNotMatch(read('features/department/departmentdashboard.html'), /clashallow|detail-clash-body/);
    for (const who of ['faculty', 'registrar', 'student']) {
        assert.match(read(`features/${who}/${who}dashboard.html`), /enrolment\/clashallow\.js/);
    }
    const sql = read('db/156_clash_override.sql');
    assert.match(sql, /grant select on public\.clash_override to authenticated/);
    assert.match(sql, /is_department_of_student\(p_student_id\)/);
});
