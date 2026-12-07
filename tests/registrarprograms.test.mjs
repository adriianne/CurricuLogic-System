// registrarprograms.test.mjs
// Panel revision (db/137): the Registrar's Office adds colleges and programmes, the Administrator only views them,
// and off-semester sections belong to the Department.
//
//   node --test tests/registrarprograms.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../shared/js/app/programmanager.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('db/137_registrar_programs.sql');
const snapshot = read('db/schema-snapshot-2026-11-15.sql');
const sql133 = read('db/133_offsem_sections.sql');
const adminHtml = read('features/admin/admindashboard.html');
const admin = read('features/admin/admindashboard.js');

describe('the programme form', () => {
    const programs = [{ id: 1, code: 'BSIT' }];
    const good = { code: 'BSN', name: 'BS Nursing', collegeId: '2' };
    const said = (form, editing) => PM.say(PM.problem(form, programs, editing));
    test('a complete new programme can be sent', () => assert.equal(PM.problem(good, programs), null));
    test('the code is letters only and used once', () => {
        assert.match(said({ ...good, code: 'BS-N' }), /not valid.*2 to 10 letters.*Example: BSN/);
        assert.match(said({ ...good, code: 'bsit' }), /BSIT is already used.*different code/);
    });
    test('a name and a listed college are required', () => {
        assert.match(said({ ...good, name: 'x' }), /enter the programme name.*Example: Bachelor of Science in Nursing/);
        assert.match(said({ ...good, collegeId: '' }), /choose a college.*"Add a college" card/);
    });
    test('when editing, the code is not checked again', () => assert.equal(PM.problem({ ...good, code: 'BSIT' }, programs, true), null));
    test('typed text is escaped', () => {
        const out = PM.html({ programs: [{ id: 1, code: 'X', name: '<img src=x>', college: '"><b>' }], colleges: [{ id: 1, name: '<i>c</i>' }], editProgram: null });
        assert.doesNotMatch(out, /<img|<b>|<i>c/);
    });
    test('the colleges are a table in the programmes format, after the Add a college card', () => {
        const state = { programs: [{ id: 1, code: 'BSN', name: 'BS Nursing', college: 'College of Nursing' }], colleges: [{ id: 1, name: 'College of Nursing' }], editProgram: null, editCollege: null };
        const out = PM.html(state);
        assert.ok(out.indexOf('data-pm-card="college"') < out.indexOf('data-pm-card="colleges"') && out.indexOf('data-pm-card="colleges"') < out.indexOf('data-pm-card="add"'));
        assert.match(out, /<th>College<\/th><th>Programmes<\/th>/);
        assert.match(out, /<td class="mono">BSN<\/td>/);
        assert.match(out, /data-pm="edit-college"/);
        assert.match(out, /<option value="1">College of Nursing<\/option>/);
    });
    test('editing a college shows a box with Save and Cancel', () => {
        const out = PM.html({ programs: [], colleges: [{ id: 1, name: 'College of Nursing' }], editProgram: null, editCollege: 1 });
        assert.match(out, /class="pm-edit-college-name" value="College of Nursing"/);
        assert.match(out, /data-pm="save-college"/);
    });
});

describe('the college name is strict', () => {
    const ok = (raw) => PM.collegeProblem(raw).name;
    const bad = (raw) => PM.say(PM.collegeProblem(raw).error);
    test('real college names pass, written the usual way', () => {
        assert.equal(ok('College of Nursing'), 'College of Nursing');
        assert.equal(ok('  college   of computer studies '), 'College of Computer Studies');
        assert.equal(ok('COLLEGE OF ARTS AND SCIENCES'), 'College of Arts and Sciences');
        assert.equal(ok('School of Law'), 'School of Law');
        assert.equal(ok('Institute of Information-Technology'), 'Institute of Information-Technology');
        assert.equal(ok('Faculty of Engineering & Architecture'), 'Faculty of Engineering & Architecture');
        assert.equal(ok('Graduate School'), 'Graduate School');
    });
    test('a programme code or a bare word is refused', () => {
        for (const raw of ['BSIT', 'bsit', 'BSN', 'Nursing', 'IT', 'Computer Studies', 'Department of Nursing']) assert.match(bad(raw), /does not look like a college name.*begins with.*Example: College of Nursing/, raw);
    });
    test('digits, symbols and empty text are refused', () => {
        assert.match(bad('College of Nursing 2'), /characters a college name cannot have.*letters only/);
        assert.match(bad('College of <b>X</b>'), /characters a college name cannot have/);
        assert.match(bad("College of Children's Studies"), /characters a college name cannot have/);
        assert.match(bad('   '), /enter the college name.*Example: College of Nursing/);
        assert.match(bad('College of'), /does not look like a college name/);
        for (const raw of ['College of &', 'College of X', 'College of -', 'School of  1']) assert.ok(bad(raw), raw);
    });
    test('the database applies the same two rules and the same capitals', () => {
        assert.match(sql, /v_name !~ '\^\[A-Za-z&, -\]\+\$'/);
        assert.match(sql, /\^\(\(College\|School\|Institute\|Faculty\) of \+\[A-Za-z\]\{2\}\)\|\^Graduate School\( \|\$\)/);
        assert.match(sql, /v_name := initcap\(lower\(v_name\)\);/);
    });
});

describe('the Dean column (read-only)', () => {
    const rows = [
        { program_id: 1, dean_name: 'Pedro Reyes' },
        { program_id: 1, dean_name: 'Ana Cruz' },
        { program_id: 1, dean_name: 'Ana Cruz' },
        { program_id: 3, dean_name: '' },
    ];
    test('lists the Deans of each programme by name, once each, in order', () => {
        const map = PM.deanMap(rows);
        assert.deepEqual(map.get(1), ['Ana Cruz', 'Pedro Reyes']);
        assert.deepEqual(map.get(3), ['Unnamed']);
        assert.equal(map.get(2), undefined);
    });
    test('the page reads the Deans only through program_deans(), never the Department accounts (a Registrar cannot read them)', () => {
        const src = read('shared/js/app/programmanager.js');
        assert.match(src, /client\.rpc\('program_deans'\)/);
        assert.doesNotMatch(src, /from\('department_staff'\)|department_staff\(/);
        const sql138 = read('db/138_registrar_sees_deans.sql');
        assert.match(sql138, /returns table \(program_id integer, dean_name text\)/);
        const code = sql138.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');   // the comments may say what is NOT returned
        assert.doesNotMatch(code, /email|employee_id/);
        assert.match(sql138, /_is_active_registrar\(\) and dp\.program_id = any \(public\.my_registrar_programs\(\)\)/);
    });
    const state = (deans) => ({ programs: [{ id: 1, code: 'BSIT', name: 'BS IT', college: 'C' }, { id: 2, code: 'BSN', name: 'BS Nursing', college: 'C' }], colleges: [], editProgram: null, editCollege: null, deans });
    test('a programme with no Dean is flagged, and the count is in the card note', () => {
        const out = PM.html(state(PM.deanMap(rows)));
        assert.match(out, /<th>Dean<\/th>/);
        assert.match(out, /Ana Cruz/);
        assert.match(out, /Needs a Dean/);
        assert.match(out, /1 needs a Dean/);
    });
    test('when the Deans cannot be read, no programme is flagged', () => {
        const out = PM.html(state(null));
        assert.doesNotMatch(out, /Needs a Dean|need a Dean/);
        assert.match(out, /The Deans could not be read/);
    });
    test('names are escaped', () => {
        const out = PM.html(state(PM.deanMap([{ program_id: 1, dean_name: '<b>x y' }])));
        assert.doesNotMatch(out, /<b>x/);
    });
    test('the page only reads the Deans, never writes them', () => {
        assert.doesNotMatch(read('shared/js/app/programmanager.js'), /department_program'\)\s*\.(insert|update|delete|upsert)/);
    });
});

describe('keyboard and focus', () => {
    const src = read('shared/js/app/programmanager.js');
    test('Enter saves and Escape cancels in an edit row', () => {
        assert.match(src, /el\.onkeydown = /);
        assert.match(src, /\['Enter', 'Escape'\]/);
    });
    test('a failed call cannot leave the page busy', () => {
        assert.match(src, /finally \{\s*state\.busy = false;/);
    });
    test('the cursor returns to the form after an add', () => {
        assert.match(src, /college: '\.pm-new-college', add: '\.pm-code'/);
    });
});

describe('what the database says is put in plain words', () => {
    test('known errors get a headline and a next step', () => {
        assert.match(PM.say(PM.friendly('That college is already on the list. Choose it...')), /already on the list.*dropdown/);
        assert.match(PM.say(PM.friendly('A programme with the code BSN already exists.')), /code is already used.*different code/);
        assert.match(PM.say(PM.friendly("Only the Registrar's Office can add or change programmes.")), /not allowed.*Registrar account/);
    });
    test('a lost connection says nothing was saved and what to do', () => {
        assert.match(PM.say(PM.friendly('Failed to fetch')), /connection was lost.*Nothing was saved.*press the button again/);
    });
    test('an unknown error is still shown', () => {
        assert.match(PM.say(PM.friendly('something odd')), /could not be saved.*something odd/);
    });
});

describe('db/137', () => {
    test('drafted, one transaction, with a rollback', () => {
        assert.match(sql, /STATUS: (DRAFTED, NOT APPLIED|APPLIED to the live database)/);
        assert.match(sql, /\nbegin;[\s\S]*\ncommit;/);
        assert.match(read('db/137_rollback.sql'), /create policy "admin creates programs"/);
    });
    test('writing goes only through the Registrar functions', () => {
        assert.match(sql, /drop policy if exists "admin creates programs" on public\.program;/);
        assert.match(sql, /drop policy if exists "admin updates programs" on public\.program;/);
        assert.equal(sql.match(/auth\.uid\(\) is null or not public\._is_active_registrar\(\)/g).length, 2);
        assert.doesNotMatch(sql, /create policy[^;]*on public\.(college|program)\s+for (insert|update|delete|all)/i);
    });
    test('a new programme follows its college: the Deans covering the college get it too, and it is logged', () => {
        assert.match(sql, /insert into public\.department_program \(department_id, program_id\)\s+select distinct dp\.department_id, v_id/);
        assert.match(sql, /d\.is_approved/);
        assert.match(sql, /lower\(btrim\(p\.college\)\) = lower\(v_college\)/);
        assert.match(sql, /'AUTO_ASSIGN_DEAN'/);
    });
    test('the page says who got a new programme, and warns (amber) when there is no Dean', () => {
        const src = read('shared/js/app/programmanager.js');
        assert.match(src, /to the Dean of its college: \$\{names\.join\(', '\)\}/);
        assert.match(src, /has no Dean yet[\s\S]*warn: true/);
        assert.match(src, /m\.warn \? 'warning'/);
    });
    test('a new programme goes to every active Registrar', () => {
        assert.match(sql, /insert into public\.registrar_program \(registrar_id, program_id\)\s+select r\.id, v_id from public\.registrar_staff r where r\.is_approved/);
    });
    test('the account patch fits the live function: the line is there exactly once', () => {
        assert.equal(snapshot.split("if v_role in ('student', 'faculty', 'registrar', 'department') then").length, 2);
    });
    test('the off-semester patch fits both functions', () => {
        assert.equal(sql133.split('v_admin := public.is_system_admin();').length, 3);
    });
});

describe('the pages', () => {
    test('the Admin cannot add or edit a programme', () => {
        assert.doesNotMatch(adminHtml, /id="program-form"/);
        assert.doesNotMatch(admin, /data-prog-edit|from\('program'\)\s*\.(insert|update)/);
    });
    test('an account for the whole Registrar office sends a blank programme', () => {
        assert.match(admin, /const wholeOffice = role === 'registrar'/);
        assert.match(admin, /if \(programCode \|\| wholeOffice\) params\.p_program_code = programCode;/);
    });
    test('the Registrar has a Programs page', () => {
        const html = read('features/registrar/registrardashboard.html');
        assert.match(html, /data-view="programs"/);
        assert.match(html, /id="programs-manager"/);
        assert.match(html, /app\/programmanager\.js/);
        assert.match(read('features/registrar/registrardashboard.js'), /if \(name === 'programs'\) initPrograms\(\);/);
    });
});
