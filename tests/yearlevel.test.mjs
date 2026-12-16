// The Year level card (shared/js/records/yearlevel.js, db/167 and db/168).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const Y = createRequire(import.meta.url)('../shared/js/records/yearlevel.js');

test('Automatic is offered only when the grades and the level on file differ, or the level was set by hand', () => {
    assert.doesNotMatch(Y.markup({ level: 4, computed: 4, locked: false, last: 4 }), /value="auto"/);
    assert.match(Y.markup({ level: 4, computed: 3, locked: false, last: 4 }), /value="auto"[^>]*>Automatic \(3rd Year/);
    assert.match(Y.markup({ level: 3, computed: 4, locked: true, last: 4 }), /Set by hand/);
});

test('both the Dean and the Registrar pages load the card', () => {
    for (const p of ['department/departmentdashboard', 'registrar/registrardashboard']) {
        assert.match(createRequire(import.meta.url)('node:fs').readFileSync(new URL(`../features/${p}.html`, import.meta.url), 'utf8'), /records\/yearlevel\.js/);
    }
});

test('the button sends the chosen level, null for Automatic, and shows a refusal instead of reloading', async () => {
    for (const [value, sent, error] of [['3', 3, null], ['auto', null, null], ['2', 2, { message: 'Not allowed.' }]]) {
        const on = {}; const calls = []; let reloaded = 0;
        const line = { textContent: '', classList: { add() {} } };
        const pick = { value: '', addEventListener: (_, f) => { on.pick = f; } };
        const save = { disabled: true, addEventListener: (_, f) => { on.save = f; } };
        const container = { innerHTML: '', querySelector: (q) => (q === 'select' ? pick : q === 'button' ? save : line) };
        const supabase = { rpc: async (name, args) => {
            calls.push([name, args]);
            return name === 'dean_year_level' ? { data: { level: 4, computed: 3, locked: false, last: 4 } } : { error };
        } };
        await Y.mount({ supabase, studentId: 's1', container, onChanged: () => { reloaded++; } });
        pick.value = value; on.pick();
        assert.equal(save.disabled, false);
        await on.save();
        assert.deepEqual(calls[1], ['dean_set_year_level', { p_student: 's1', p_level: sent }]);
        assert.equal(reloaded, error ? 0 : 1);
        if (error) assert.equal(line.textContent, 'Not allowed.');
    }
});
