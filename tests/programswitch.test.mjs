// programswitch.test.mjs
// The header "Programme" switch for a Faculty member or Registrar who covers several programmes
// (shared/js/app/programswitch.js) and how the two pages use it.
//
//   node --test tests/programswitch.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PS = require('../shared/js/app/programswitch.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const options = [{ id: 7, code: 'BSIT', name: 'BS Information Technology' }, { id: 14, code: 'BSN', name: 'BS Nursing' }];

describe('the choice', () => {
    test('nothing remembered means every programme', () => {
        for (const v of [undefined, null, '', 'all']) assert.equal(PS.resolveChoice(v, options), 'all');
    });
    test('a remembered programme is kept while it is still on offer, as a number', () => {
        assert.equal(PS.resolveChoice('14', options), 14);
    });
    test('a remembered programme the person no longer covers falls back to every programme', () => {
        assert.equal(PS.resolveChoice('99', options), 'all');
        assert.equal(PS.resolveChoice('7', []), 'all');
    });
    test('the button says what is chosen', () => {
        assert.equal(PS.labelFor('all', options), 'All programmes (2)');
        assert.equal(PS.labelFor(7, options), 'BS Information Technology');     // the full name, not the code
        assert.equal(PS.labelFor(7, [{ id: 7, code: 'BSIT' }]), 'BSIT');         // no name on file: the code is better than nothing
        assert.equal(PS.labelFor(99, options), 'All programmes (2)');
    });
});

describe('the control', () => {
    const src = read('shared/js/app/programswitch.js');
    test('shows only with two or more programmes, and then hides the plain label', () => {
        assert.match(src, /const many = options\.length > 1/);
        assert.match(src, /host\.hidden = !many/);
        assert.match(src, /cfg\.wrap\.hidden = many/);
    });
    test('is a listbox that closes on Escape or an outside click and works from the keyboard', () => {
        assert.match(src, /role="listbox"/);
        assert.match(src, /aria-haspopup="listbox"/);
        assert.match(src, /e\.key === 'Escape'/);
        assert.match(src, /!host\.contains\(e\.target\)/);
        assert.match(src, /ArrowDown/);
    });
    test('remembers the choice for the browser tab only, and never fails without storage', () => {
        assert.match(src, /sessionStorage/);
        assert.match(src, /catch \(e\)/);
    });
    test('the list shows each programme by its full name, not its code', () => {
        assert.match(src, /'<span class="pswitch-title">' \+ esc\(name \|\| code\) \+ '<\/span>'/);
        assert.doesNotMatch(src, /pswitch-code/);
        assert.match(read('shared/css/dashboard.css'), /\.pswitch-title \{ flex: 1; min-width: 0; white-space: normal;/);
    });
    test('touches no database', () => {
        assert.doesNotMatch(src, /supabase/);
    });
});

describe('the pages', () => {
    for (const page of ['faculty', 'registrar']) {
        const js = read(`features/${page}/${page}dashboard.js`);
        const html = read(`features/${page}/${page}dashboard.html`);
        test(`${page}: loads the switch and creates it on the header label`, () => {
            assert.match(html, /programswitch\.js/);
            assert.match(js, /CurriculogicProgramSwitch\.create\(\{\s*wrap: document\.getElementById\('topbar-program-wrap'\)/);
        });
        if (page === 'registrar') continue;   // the Registrar page is tested below: its filter lives in Students and Prospectus
        test(`${page}: the choice filters student counts, the list and recent students`, () => {
            assert.match(js, /const scopeStudents = \(q\) => \(PROGRAM_SCOPE === 'all' \? q : q\.eq\('program_id', PROGRAM_SCOPE\)\)/);
            assert.match(js, /scopeStudents\(supabase\.from\('university_student'\)\.select\('id', \{ count: 'exact', head: true \}\)\)/);
            assert.match(js, /let q = scopeStudents\(supabase\.from\('university_student'\)\.select\((STUDENT_COLS|SELECT_COLS), \{ count: 'exact' \}\)\)/);
        });
        test(`${page}: the plan count joins the student only when one programme is chosen`, () => {
            assert.match(js, /PROGRAM_SCOPE === 'all' \? 'id' : 'id, student:student_id!inner\(program_id\)'/);
            assert.match(js, /countQuery\.eq\('student\.program_id', PROGRAM_SCOPE\)/);
        });
        test(`${page}: choosing a programme starts again from page 1`, () => {
            assert.match(js, /async function applyProgramScope\(\)/);
            assert.match(js, /LIST\.page = 1; loadStudentList\(\)/);
        });
    }
    test('faculty: requests and approved plans are filtered by the chosen programme', () => {
        const js = read('features/faculty/facultydashboard.js');
        assert.match(js, /REQ_PENDING = \(requests \?\? \[\]\)\.filter\(inScope\)/);
        assert.match(js, /\.filter\(inScope\);/);
        assert.match(js, /student:student_id \(id, first_name, last_name, student_id, year_level, program_id\)/);
    });
    test('registrar: the programme filter is in the Students and Prospectus tabs, not in the top bar', () => {
        const html = read('features/registrar/registrardashboard.html');
        const top = html.slice(html.indexOf('<header class="topbar">'), html.indexOf('</header>'));
        assert.doesNotMatch(top, /topbar-program-wrap/);
        assert.match(html, /id="prog-slot-students"[\s\S]*id="prog-filter"[\s\S]*id="topbar-program-wrap"/);
        assert.match(html, /id="prog-slot-prospectus"/);
        const js = read('features/registrar/registrardashboard.js');
        assert.match(js, /function placeProgramFilter\(view\)/);
        assert.match(js, /placeProgramFilter\(name\);/);
        assert.match(js, /view === 'students' \? document\.getElementById\('prog-slot-students'\)/);
        assert.match(js, /view === 'prospectus' \? document\.getElementById\('prog-slot-prospectus'\)/);
    });
    test('registrar: the filter scopes the student list, the programme report and the prospectus', () => {
        const js = read('features/registrar/registrardashboard.js');
        assert.match(js, /let q = scopeStudents\(supabase\.from\('university_student'\)\.select\(SELECT_COLS, \{ count: 'exact' \}\)\)/);
        assert.match(js, /programId: PROGRAM_SCOPE === 'all' \? null : PROGRAM_SCOPE/);
        assert.match(js, /async function applyProgramScope\(\) \{\s*if \(LIST\.loaded\) \{ LIST\.page = 1; loadStudentList\(\); \}/);
    });
    test('registrar: the Dashboard numbers, the pending queue and Approved plans do not follow the filter', () => {
        const js = read('features/registrar/registrardashboard.js');
        assert.match(js, /const head = \(\) => supabase\.from\('university_student'\)\.select\('id', \{ count: 'exact', head: true \}\);/);
        assert.doesNotMatch(js, /PROGRAM_SCOPE !== 'all' && Number\(r\.student/);
        assert.doesNotMatch(js, /student:student_id!inner\(program_id\)/);
        assert.match(js, /const inScope = ADV_PLANS;/);
    });
    test('the old in-page programme filter is gone', () => {
        assert.doesNotMatch(read('features/registrar/registrardashboard.html'), /id="adv-program"/);
    });
});
