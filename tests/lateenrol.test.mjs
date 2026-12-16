import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const L = createRequire(import.meta.url)('../shared/js/enrolment/lateenrol.js');
const term = { term: 2, year: 2024 };

function client(status, late) {
    const chain = (result) => {
        const q = { select: () => q, eq: () => q, is: () => Promise.resolve(result), maybeSingle: () => Promise.resolve(result) };
        return q;
    };
    return { from: (t) => chain(t === 'enrolment_status' ? status : late) };
}

test('no row means enrolment is open', async () => {
    const s = await L.load(client({ data: null }, { data: [] }), 'x', term);
    assert.equal(s.open, true);
    assert.equal(L.blocked(s), false);
    assert.equal(L.studentNote(s), '');
});

test('closed blocks a student with no allowance', async () => {
    const s = await L.load(client({ data: { is_open: false } }, { data: [] }), 'x', term);
    assert.equal(L.blocked(s), true);
    assert.equal(L.studentNote(s), L.CLOSED_TEXT);
});

test('an allowance lifts the block', async () => {
    const s = await L.load(client({ data: { is_open: false } }, { data: [{ id: 1, reason: 'sick leave' }] }), 'x', term);
    assert.equal(L.blocked(s), false);
    assert.match(L.studentNote(s), /allowed you to enrol late/);
});

test('an unreadable status does not block the page', async () => {
    const s = await L.load(client({ error: { message: 'no table' } }, { data: [] }), 'x', term);
    assert.equal(L.blocked(s), false);
});

test('the Dean sees a form only while enrolment is closed, and the reason is escaped', () => {
    assert.doesNotMatch(L.deanHtml({ readable: true, open: true, allowance: null }), /data-late-save/);
    assert.match(L.deanHtml({ readable: true, open: false, allowance: null }), /data-late-save/);
    assert.match(L.deanHtml({ readable: true, open: false, allowance: { id: 1, reason: '<b>' } }), /&lt;b&gt;/);
});

test('the Registrar card names the next action', () => {
    assert.match(L.registrarHtml({ readable: true, open: true }), /Close enrolment/);
    assert.match(L.registrarHtml({ readable: true, open: false }), /Open enrolment/);
    assert.doesNotMatch(L.registrarHtml({ readable: false, open: true }), /data-enrol-toggle/);
});
