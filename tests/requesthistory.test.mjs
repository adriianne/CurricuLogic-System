// requesthistory.test.mjs
// The History tab of the Department's Student requests page, and the note a student reads when an overload request is not approved.
//
//   node --test tests/requesthistory.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const H = require('../shared/js/schedule/requesthistory.js');
const O = require('../shared/js/enrolment/overload.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const subjects = { 1: { code: 'PE 104', title: 'Fitness', units: 2 }, 2: { code: 'IT 301', title: 'Networking', units: 3 } };
const base = { id: 1, academic_year: 2024, term: 2, subject_ids: [1, 2], requested_units: 5, reason: 'why', created_at: '2026-12-01T03:00:00Z', student: { first_name: 'Ana', last_name: 'Cruz', student_id: '24001' } };

describe('turning requests into history rows', () => {
    test('a waiting request of this term is not history, an old unanswered one is expired', () => {
        assert.equal(H.fromOverload({ ...base, status: 'pending' }, subjects, 2024, 2), null);
        assert.equal(H.fromOverload({ ...base, status: 'pending', term: 1 }, subjects, 2024, 2).outcome, 'expired');
    });
    test('approved, declined and cancelled keep their reasons, subjects and dates', () => {
        const a = H.fromOverload({ ...base, status: 'approved', approved_units: 5, decided_at: '2026-12-03T03:00:00Z' }, subjects, 2024, 2);
        assert.equal(a.outcome, 'approved'); assert.equal(a.outcomeText, 'Approved +5'); assert.equal(a.what, 'PE 104, IT 301'); assert.equal(a.when, '2026-12-03T03:00:00Z');
        const d = H.fromOverload({ ...base, status: 'declined', decision_reason: 'No letter' }, subjects, 2024, 2);
        assert.equal(d.outcome, 'declined'); assert.equal(d.deanReason, 'No letter'); assert.equal(d.when, base.created_at);
        assert.equal(H.fromOverload({ ...base, status: 'cancelled' }, subjects, 2024, 2).outcome, 'cancelled');
        assert.equal(H.fromOverload({ ...base, status: 'weird' }, subjects, 2024, 2), null);
    });
    test('there are no section-request rows any more: History is about overload requests only', () => {
        assert.equal(H.fromWish, undefined);
        assert.ok(H.SAMPLE_ROWS.every((r) => r.kind === 'overload'));
    });
    test('counts, filters and the search by name or ID', () => {
        const rows = [
            H.fromOverload({ ...base, id: 1, status: 'approved', approved_units: 5 }, subjects, 2024, 2),
            H.fromOverload({ ...base, id: 2, status: 'declined', student: { first_name: 'Ben', last_name: 'Lim', student_id: '24002' } }, subjects, 2024, 2),
            H.fromOverload({ ...base, id: 3, status: 'cancelled' }, subjects, 2024, 2),
        ];
        assert.deepEqual(H.counts(rows), { all: 3, approved: 1, declined: 1, cancelled: 1, expired: 0 });
        assert.equal(H.filterRows(rows, { filter: 'declined' }).length, 1);
        assert.equal(H.filterRows(rows, { search: 'ben' }).length, 1);
        assert.equal(H.filterRows(rows, { search: '24001' }).length, 2);
        assert.equal(H.filterRows(rows, { filter: 'approved', search: 'ben' }).length, 0);
    });
    test('the newest decision comes first', () => {
        const rows = [{ when: '2026-11-01' }, { when: '2026-12-05' }, { when: '2026-12-01' }].sort(H.byNewest);
        assert.deepEqual(rows.map((r) => r.when), ['2026-12-05', '2026-12-01', '2026-11-01']);
    });
});

describe('the History tab', () => {
    const src = read('shared/js/schedule/requesthistory.js');
    test('it only reads, except for the one undo call: no insert, update or delete, and the only function it calls is dept_undo_overload', () => {
        assert.doesNotMatch(src, /\.insert\(|\.update\(|\.delete\(/);
        const calls = [...src.matchAll(/\.rpc\('([a-z_]+)'/g)].map((m) => m[1]);
        assert.deepEqual(calls, ['dept_undo_overload']);
    });
    test('20 at a time, tiles, search, click to read the reasons, an empty state', () => {
        assert.match(src, /const PAGE = 20;/);
        assert.match(src, /from\('overload_request'\)/);
        assert.doesNotMatch(src, /student_wish/);
        for (const part of ['data-rh="toggle"', 'data-rh="more"', 'data-rh="search"', 'Department\'s reason', 'rq-empty', 'No history yet']) assert.ok(src.includes(part), part);
    });
    test('it is read again each time the tab opens, so a request just decided is there', () => {
        const dj = read('features/department/departmentdashboard.js');
        assert.match(dj, /if \(HISTORY && HISTORY_FOR === \(PROGRAM\?\.id \?\? null\)\) \{ await HISTORY\.reload\(\); return; \}/);
    });
    test('the look: kind label, the tinted Department reason, phone layout, dark mode', () => {
        const css = read('shared/css/dashboard.css');
        for (const sel of ['.rq-hrow', '.rq-kind', '.rq-quote-dean', '.rq-row.rq-cancelled']) assert.ok(css.includes(sel), sel);
        assert.match(css, /html\[data-theme="dark"\] \.rq-kind/);
    });
});

describe('the note a student reads when the Dean did not approve', () => {
    test('it shows the Dean\'s reason in a quote, what was asked, the date, and what to do next', () => {
        const html = O.declinedNote({ requested_units: 3, decision_reason: 'No letter was received by the office', decided_at: '2026-12-09T03:00:00Z' });
        assert.match(html, /Your overload request was not approved/);
        assert.match(html, /You asked for \+3 units/);
        assert.match(html, /Reason from the Dean/);
        assert.match(html, /<blockquote class="ov-declined-why">No letter was received by the office<\/blockquote>/);
        assert.match(html, /Dec 9, 2026/);
        assert.match(html, /What you can do/);
        assert.match(html, /send a new request below/);
    });
    test('without a written reason it says so and points to the office, and the reason cannot inject HTML', () => {
        assert.match(O.declinedNote({ requested_units: 1, decision_reason: '' }), /No reason was written/);
        const html = O.declinedNote({ decision_reason: '<img src=x onerror=alert(1)>' });
        assert.doesNotMatch(html, /<img/);
    });
    test('the card uses it for a declined request, and reads the decision date', () => {
        const src = read('shared/js/enrolment/overload.js');
        assert.match(src, /body = \(s\.kind === 'declined' \? declinedNote\(s\.row\) : ''\)/);
        assert.match(src, /decision_reason, decided_at, created_at/);
        assert.match(read('shared/css/dashboard.css'), /\.ov-declined-why/);
    });
});
