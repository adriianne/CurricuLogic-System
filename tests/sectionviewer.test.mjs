import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const L = createRequire(import.meta.url)('../shared/js/schedule/sectionviewer.js');

const subjects = new Map([
    [1, { code: 'CC-2', title: 'Second', units: 3, program_id: 1 }],
    [2, { code: 'CC-1', title: 'First', units: 3, program_id: 1 }],
    [3, { code: 'BA-1', title: 'Other', units: 3, program_id: 2 }],
]);
const off = (subject_id, section, meeting_type, extra = {}) => ({ subject_id, section, meeting_type, schedule_days: 'MW', start_time: '13:00:00', end_time: '14:30:00', edp_code: '100', room: 'R1', is_open: true, ...extra });
const offerings = [off(1, 'BSIT-2A', 'LAB', { edp_code: '222' }), off(1, 'BSIT-2A', 'LEC'), off(2, 'BSIT-2A', 'LEC'), off(2, 'BSIT-1A', 'LEC', { room: 'R9' }), off(3, 'BSBA-1A', 'LEC')];

test('sections are grouped, sorted, and a lab joins its lecture', () => {
    const g = L.group(offerings, subjects, [1]);
    assert.deepEqual(g.map((x) => x.section), ['BSIT-1A', 'BSIT-2A']);
    assert.deepEqual(g[1].rows.map((r) => r.code), ['CC-1', 'CC-2']);
    assert.deepEqual(g[1].rows[1].meetings.map((m) => m.meeting_type), ['LEC', 'LAB']);
});

test('the programme switch narrows the list', () => {
    assert.equal(L.group(offerings, subjects, [2]).length, 1);
    assert.equal(L.group(offerings, subjects, []).length, 3);
});

test('search by EDP code or room, and by section', () => {
    const g = L.group(offerings, subjects, [1]);
    assert.deepEqual(L.filter(g, '', '222').map((x) => x.rows.length), [1]);
    assert.equal(L.filter(g, '', 'r9')[0].section, 'BSIT-1A');
    assert.equal(L.filter(g, 'BSIT-2A', '').length, 1);
    assert.equal(L.filter(g, '', 'nothing').length, 0);
});

test('the table shows the time, marks a full section and escapes text', () => {
    const g = L.group([off(1, '<b>', 'LEC', { is_open: false })], subjects, [1]);
    const html = L.cardsHtml(g, () => 'BSIT');
    assert.match(html, /MW 1:00 PM–2:30 PM/);
    assert.match(html, /Full/);
    assert.match(html, /&lt;b&gt;/);
    assert.doesNotMatch(html, /<button/);
});
