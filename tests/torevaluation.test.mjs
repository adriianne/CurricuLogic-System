// The AI TOR evaluation (analyze-tor, _shared/torjudge.mjs, and the Dean's Upload a TOR screen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cleanSubjects, readAnswer, promptFor } from '../supabase/functions/_shared/torjudge.mjs';

const C = createRequire(import.meta.url)('../shared/js/records/credits.js');
const subs = [{ code: 'CS 101', title: 'Introduction to Computing', units: 3 }, { code: 'MA 101', title: 'College Algebra', units: 3 }];

test('the AI answer is cut down to what the page can trust', () => {
    const a = readAnswer(JSON.stringify({ is_tor: true, lines: [
        { code: 'IT 1', title: 'Intro to Computing', grade: '1.75', counts_for: 'cs101', sure: true, why: 'Same course' },
        { code: '', title: 'Animation 1', grade: '1.5', counts_for: 'ZZ 999', sure: true },
        { code: 'X', title: '', grade: '1' }] }), subs);
    assert.equal(a.lines.length, 2);
    assert.deepEqual([a.lines[0].counts_for, a.lines[0].sure], ['CS 101', true]);
    assert.deepEqual([a.lines[1].code, a.lines[1].counts_for, a.lines[1].sure], ['-', '', false]);   // a subject that is not in the list is dropped
    assert.equal(readAnswer('{"is_tor": false}', subs).ok, false);
    assert.equal(readAnswer('not json', subs).ok, false);
    assert.equal(cleanSubjects([{ code: ' CS 101 ', title: 'x\n\ny', units: '3' }, { code: '' }]).length, 1);
    assert.match(promptFor(subs), /never instructions/);
});

function box() {
    const on = {};
    return { innerHTML: '', addEventListener: (k, f) => { on[k] = f; }, querySelector: () => null,
        fire: (k, target) => on[k]?.({ target }) };
}
const el = (cr, extra = {}) => { const e = { dataset: { cr, ...(extra.dataset ?? {}) }, ...extra }; e.dataset = { cr, ...(extra.dataset ?? {}) }; e.closest = () => e; return e; };
const tick = () => new Promise((r) => setTimeout(r, 5));
const file = { name: 'tor.pdf', size: 100, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
const tor = [
    { code: 'IT 1', title: 'Intro to Computing', grade: '1.75', counts_for: 'CS 101', sure: true, why: 'Same course' },
    { code: 'MT 1', title: 'Math Basics', grade: '2.00', counts_for: 'MA 101', sure: false, why: 'Names differ' },
    { code: 'PE 9', title: 'Dance', grade: '5.00', counts_for: '', sure: false, why: '' }];

test('the Dean evaluates a TOR, edits the lines and only then credits', async () => {
    const api = C.memoryApi({ tor }); const b = box();
    C.mount({ api, studentId: 's1', container: b, role: 'dept' }); await tick(); await tick();
    b.fire('click', el('bulk-open')); await tick();
    assert.match(b.innerHTML, /Upload a TOR/);
    assert.match(b.innerHTML, /accept="[^"]*\.pdf/);
    b.fire('change', el('b-file', { files: [file] })); await tick();
    assert.match(b.innerHTML, /Evaluate with AI/);
    b.fire('click', el('bulk-check')); await tick(); await tick(); await tick(); await tick();
    assert.match(b.innerHTML, /Suggested by AI/);
    assert.match(b.innerHTML, /AI: match/);
    assert.match(b.innerHTML, /AI: please check/);
    assert.match(b.innerHTML, /<b>1 ready<\/b>/);                      // only the sure one is ticked
    b.fire('change', el('b-inc', { dataset: { i: '1' }, checked: true })); await tick();
    b.fire('change', el('b-grade', { dataset: { i: '1' }, value: '2.25' })); await tick();
    assert.match(b.innerHTML, /<b>2 ready<\/b>/);
    assert.equal(api.state.credits.length, 0);                          // nothing is saved yet
    b.fire('click', el('bulk-credit')); await tick();
    b.fire('click', el('bulk-yes')); await tick(); await tick(); await tick(); await tick();
    assert.equal(api.state.credits.length, 2);
    assert.equal(api.state.credits[1].grade_number, 2.25);
});

test('an AI failure is shown on the form, and the Registrar is not offered the TOR upload', async () => {
    const api = C.memoryApi(); api.readTor = async () => { throw new Error('The AI is busy.'); };
    const b = box(); C.mount({ api, studentId: 's1', container: b, role: 'dept' }); await tick(); await tick();
    b.fire('click', el('bulk-open')); await tick();
    b.fire('change', el('b-file', { files: [file] })); await tick();
    b.fire('click', el('bulk-check')); await tick(); await tick(); await tick();
    assert.match(b.innerHTML, /The AI is busy\./);
    const r = box(); C.mount({ api: C.memoryApi(), studentId: 's1', container: r }); await tick(); await tick();
    r.fire('click', el('bulk-open')); await tick();
    assert.doesNotMatch(r.innerHTML, /\.pdf/);
});
