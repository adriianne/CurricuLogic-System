// adminstudenttype.test.mjs
// The Admin's Create Accounts form can make a transferee or a shiftee (db/153).
//
//   node --test tests/adminstudenttype.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const html = read('features/admin/admindashboard.html');
const js = read('features/admin/admindashboard.js');
const sql = read('db/153_admin_student_type.sql');

describe('the form', () => {
    test('the student type has four choices, and a "Shifted from" field that starts hidden', () => {
        const select = html.slice(html.indexOf('id="a-declared-path"'), html.indexOf('</select>', html.indexOf('id="a-declared-path"')));
        for (const v of ['new', 'existing', 'transferee', 'shiftee']) assert.ok(select.includes(`value="${v}"`), v);
        assert.match(html, /id="a-previous-program-wrap" hidden/);
        assert.match(html, /id="a-previous-program"[^>]*maxlength="120"/);
    });

    test('a transferee or a shiftee is saved as "existing", and the type is set right after the account exists', () => {
        assert.ok(js.includes("const declaredPath = background ? 'existing' : (typeChoice || 'existing');"));
        assert.ok(js.includes("supabase.rpc('set_student_background'"));
        assert.ok(js.indexOf("rpc('create_user_account'") < js.indexOf("rpc('set_student_background'"));
        assert.ok(js.includes("p_previous_program: background === 'shiftee' ? previousProgram : null"));
    });

    test('a shiftee must name the programme before anything is created, and a failed type does not undo the account', () => {
        const before = js.slice(0, js.indexOf("const btn = $('create-account');", js.indexOf('const background =')));
        assert.ok(before.includes("Name the programme the student shifted from (2 to 120 characters)."));
        assert.ok(js.includes('could not be set (the Registrar can set it)'));
    });

    test('the shiftee field shows only for a student who is a shiftee, and the form clears it', () => {
        assert.ok(js.includes("$('a-declared-path')?.value === 'shiftee'"));
        assert.ok(js.includes("$('a-declared-path')?.addEventListener('change', updatePreviousProgramField);"));
        assert.ok(js.includes("if (pp) pp.value = '';"));
    });
});

describe('the database function', () => {
    test('it is for the System Administrator only, on a fresh account, and it is logged', () => {
        assert.match(sql, /if not public\.is_system_admin\(\) then/);
        assert.match(sql, /v_type not in \('transferee', 'shiftee'\)/);
        assert.match(sql, /exists \(select 1 from public\.academic_record where student_id = s\.id\)/);
        assert.match(sql, /insert into public\.student_type_log/);
        assert.ok(sql.includes("'SET_STUDENT_TYPE'"));
        assert.ok(read('db/153_rollback.sql').includes('drop function if exists public.set_student_background'));
        assert.ok(read('db/tools/test_153_body.sql').includes('TEST 153 REPORT'));
    });

    test('the large account creator is not touched', () => {
        assert.ok(!sql.includes('_provision_account'.replace('_provision', 'create or replace function public._provision')));
        assert.ok(!/create or replace function public\.(create_user_account|_provision_account)/.test(sql));
    });
});
