// departmentfill.test.mjs
// 16 Dec 2026: on the Admin's Create account form, faculty and Department accounts choose a Department (college) only and cover every
// active programme of it. A Registrar account asks for nothing but the employee ID. Only a student chooses a programme.
//
//   node --test tests/departmentfill.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const DF = require('../shared/js/accounts/departmentfill.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const CCS = 'College of Computer Studies';
const PROGRAMMES = [
    { id: 1, code: 'BSIT', college: CCS, is_active: true },
    { id: 2, code: 'ACT', college: ' college of computer studies ', is_active: true },
    { id: 3, code: 'BSN', college: 'College of Nursing', is_active: true },
    { id: 4, code: 'MIT', college: 'College of Graduate Studies', is_active: false },
    { id: 5, code: 'NEW', college: '', is_active: true },
];

describe('the Department choices', () => {
    test('each college of an active programme, once', () => {
        const list = DF.colleges(PROGRAMMES.filter((p) => p.code !== 'ACT'));
        assert.deepEqual(list, [CCS, 'College of Nursing']);
    });
    test('nothing to offer', () => {
        assert.deepEqual(DF.colleges([]), []);
        assert.deepEqual(DF.colleges(null), []);
    });
});

describe('what a Department choice covers', () => {
    test('every active programme of it, by code, ignoring case and spaces', () => {
        assert.deepEqual(DF.programmesOf(PROGRAMMES, CCS).map((p) => p.code), ['ACT', 'BSIT']);
    });
    test('never an inactive programme', () => assert.deepEqual(DF.programmesOf(PROGRAMMES, 'College of Graduate Studies'), []));
    test('nothing chosen covers nothing', () => {
        assert.deepEqual(DF.programmesOf(PROGRAMMES, ''), []);
        assert.deepEqual(DF.programmesOf(undefined, CCS), []);
    });
});

describe('wiring on the Create account page', () => {
    const js = read('features/admin/admindashboard.js');
    const html = read('features/admin/admindashboard.html');
    const form = html.slice(html.indexOf('id="view-accounts"'), html.indexOf('id="create-account"'));
    const create = js.slice(js.indexOf('async function createAccount()'), js.indexOf('function signInMode()'));
    const update = js.slice(js.indexOf('function updateRoleFields()'), js.indexOf('/* The programme code to send for a student'));

    test('the module loads before the page script', () => {
        const mod = html.indexOf('shared/js/accounts/departmentfill.js');
        assert.ok(mod > 0 && mod < html.indexOf('src="admindashboard.js"'));
    });
    test('Role and placement comes before Who they are', () => {
        assert.ok(form.indexOf('Role and placement') < form.indexOf('Who they are'));
    });
    test('the role names carry no "Staff", and Department is a dropdown', () => {
        const roles = form.slice(form.indexOf('id="a-role"'), form.indexOf('</select>', form.indexOf('id="a-role"')));
        assert.doesNotMatch(roles, /Staff/);
        assert.match(form, /<select id="a-department">/);
    });
    test('only a student is asked for a programme; a Registrar is not asked for a department', () => {
        assert.ok(update.includes("$('a-program-wrap').hidden         = !isStudent;"));
        assert.ok(update.includes("$('a-department-wrap').hidden      = !['faculty', 'department'].includes(role);"));
    });
    test('faculty and Department accounts are linked to every programme of the college', () => {
        assert.ok(create.includes('CurriculogicDepartmentFill.programmesOf(PROGRAMS, department)'));
        assert.ok(create.includes('set_faculty_programs'));
        assert.ok(create.includes('set_department_programs'));
    });
    test('a Registrar account covers the whole office', () => {
        assert.ok(create.includes("department = 'Office of the Registrar';"));
        assert.ok(create.includes("if (programCode || role === 'registrar') params.p_program_code = programCode;"));
    });
});
