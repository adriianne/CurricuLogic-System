// superlogin.test.mjs
// The Super Admin can sign in with its ID (SUP-001) as well as its e-mail (db/140). Administrators stay e-mail only.
//
//   node --test tests/superlogin.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const fn = read('supabase/functions/sign-in/index.ts');
const auth = read('shared/js/accounts/auth.js');
const sql = read('db/140_login_by_super_admin_id.sql');
const rollback = read('db/140_rollback.sql');
const superPage = read('features/auth/html/superadminloginpage.html');
const adminPage = read('features/auth/html/adminloginpage.html');

/* identifierProblem() lifted out of auth.js and run for a given page (the list of roles the page accepts). */
function problemFor(roles) {
    const a = auth.indexOf('const EMAIL_SHAPE');
    const b = auth.indexOf('/* DEBUG_LOGIN');
    assert.ok(a > 0 && b > a);
    const make = new Function('PAGE_ALLOWED_ROLES', auth.slice(a, b) + '\nreturn identifierProblem;');
    return make(roles);
}

describe('the login page', () => {
    const superOnly = problemFor(['super_administrator']);
    test('the Super Admin page accepts an e-mail and a SUP- ID, in any case', () => {
        assert.equal(superOnly('someone@example.com'), null);
        assert.equal(superOnly('SUP-001'), null);
        assert.equal(superOnly('sup-001'), null);
        assert.equal(superOnly('SUP-ABC123'), null);
    });
    test('it refuses other shapes, and says what it takes', () => {
        for (const bad of ['SUP-1', 'SUP-', 'SUP-00 1', 'SUP-0000000000000', 'SYS-ADMIN01', 'EMP-00123', 'uc-24001187', '24001187']) {
            assert.match(superOnly(bad), /Super Admin ID \(for example SUP-001\)/, bad);
        }
    });
    test('the Administrator page is still e-mail only: no SUP-, SYS- or EMP- ID', () => {
        const adminOnly = problemFor(['system_administrator']);
        assert.equal(adminOnly('someone@example.com'), null);
        for (const id of ['SUP-001', 'SYS-ADMIN01', 'EMP-00123', 'uc-24001187']) {
            assert.equal(adminOnly(id), 'Enter your administrator email address.', id);
        }
    });
    test('the student and staff pages do not accept a SUP- ID', () => {
        assert.match(problemFor(['university_student'])('SUP-001'), /student ID/);
        assert.match(problemFor(['faculty_staff', 'registrar_staff', 'department_staff'])('SUP-001'), /employee ID/);
    });
    test('the page says e-mail or ID', () => {
        assert.match(superPage, /<label for="identifier">Email or ID<\/label>/);
        assert.ok(superPage.includes('placeholder="E-mail or SUP-001"'));
        assert.ok(!adminPage.includes('SUP-001'));
    });
});

describe('the sign-in service', () => {
    test('it knows the SUP- shape, with the same limits as the table (3 to 12 letters or digits)', () => {
        assert.ok(fn.includes('const SUPER_ID = /^sup-[a-z0-9]{3,12}$/i;'));
        assert.ok(fn.includes('!STAFF_ID.test(identifier) && !SUPER_ID.test(identifier)'));
    });
    test('nothing else was widened: no SYS- shape', () => {
        assert.ok(!/SYS_ID|\/\^sys-/i.test(fn));
    });
    test('an ID still goes through the same lookup and the same lockout as an e-mail', () => {
        assert.ok(fn.includes('admin.rpc("resolve_login_identifier", { identifier })'));
        assert.ok(fn.includes('email !== DECOY_EMAIL'));
    });
    test('the page and the service accept the same SUP- shape', () => {
        assert.ok(auth.includes('const SUPER_SHAPE   = /^sup-[a-z0-9]{3,12}$/i;'));
    });
});

describe('the lookup (db/140)', () => {
    test('it finds the Super Admin by ID and leaves every other rule alone', () => {
        assert.ok(sql.includes("if cleaned ~ ''^SUP-[A-Z0-9]{3,12}$'' then"));
        assert.ok(sql.includes('from super_administrator'));
        assert.ok(!sql.includes('system_administrator'));
    });
    test('only the service role may call it', () => {
        assert.ok(sql.includes('revoke all on function public.resolve_login_identifier(text) from public, anon, authenticated;'));
        assert.ok(sql.includes('grant execute on function public.resolve_login_identifier(text) to service_role;'));
    });
    test('the patch refuses to run if the function changed shape, and is safe to run twice', () => {
        assert.ok(sql.includes('nothing was changed'));
        assert.ok(sql.includes("if d like '%' || marker || '%' then"));
    });
    test('there is a rollback', () => assert.ok(rollback.includes("position('-- db/140: Super Admin ID' in d)")));
});
