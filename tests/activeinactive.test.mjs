// activeinactive.test.mjs
// The Registrar's Office can make a programme or a college inactive (the adviser's suggestion, 9 Dec 2026). Inactive means nothing NEW can be
// added to it; its students and staff keep working. The page (Registrar > Programs) and db/144.
//
//   node --test tests/activeinactive.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../shared/js/app/programmanager.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const src = read('shared/js/app/programmanager.js');
const sql = read('db/144_programme_college_active.sql');
const rollback = read('db/144_rollback.sql');

const colleges = [
    { id: 1, name: 'College of Computer Studies', is_active: true },
    { id: 2, name: 'College of Nursing', is_active: true },
    { id: 3, name: 'College of Criminology', is_active: false },
];
const programs = [
    { id: 1, code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies', is_active: true },
    { id: 2, code: 'MIT', name: 'Master in Information Technology', college: 'College of Computer Studies', is_active: false },
    { id: 3, code: 'BSN', name: 'BS Nursing', college: 'College of Nursing', is_active: true },
    { id: 4, code: 'BSCRIM', name: 'BS Criminology', college: 'College of Criminology', is_active: false },
];
const deans = new Map([[1, ['Pedro Reyes']], [3, ['Ana Cruz']]]);
const draw = (extra = {}) => PM.html({ programs, colleges, editProgram: null, editCollege: null, deans, ...extra });
const card = (out, id) => (out.split(`data-pm-card="c-${id}"`)[1] ?? '').split('</section>')[0];

describe('a flag that is missing counts as active', () => {
    test('rows from before db/144 have no flag', () => {
        assert.equal(PM.isActive({ id: 1 }), true);
        assert.equal(PM.isActive({ id: 1, is_active: true }), true);
        assert.equal(PM.isActive({ id: 1, is_active: false }), false);
        assert.equal(PM.isActive(undefined), true);
    });
    test('a programme is "in an inactive college" only when its college says so', () => {
        assert.equal(PM.inactiveCollege(colleges, programs[3]), true);
        assert.equal(PM.inactiveCollege(colleges, programs[1]), false);     // MIT is inactive itself, but its college is active
    });
});

describe('what the list shows by default', () => {
    const out = draw();
    test('inactive programmes and colleges are hidden, and the summary counts them once', () => {
        assert.ok(!out.includes('>MIT<') && !out.includes('BSCRIM'));
        assert.ok(!out.includes('data-pm-card="c-3"'));
        assert.match(out, /aria-label="2 colleges · 2 programmes · 2 inactive"/);          // Criminology (college) + MIT; BSCRIM is inside an inactive college
        assert.match(out, /<button type="button" class="pm-chip off"[^>]*>2 inactive<\/button>/);
    });
    test('a "Show inactive" box says how many are hidden, and a college card says how many of its programmes are', () => {
        assert.match(out, /<input type="checkbox" data-pm="toggle-inactive"> Show inactive \(2\)/);
        assert.match(card(out, 1), /1 programme · 1 inactive hidden/);
    });
    test('nothing is offered when nothing is inactive', () => {
        const plain = PM.html({ programs: programs.filter((p) => p.is_active), colleges: colleges.filter((c) => c.is_active), editProgram: null, editCollege: null, deans });
        assert.ok(!plain.includes('toggle-inactive'));
        assert.ok(!plain.includes('pill off') && !plain.includes('pm-chip off'));
    });
    test('an old database with no flag shows no active/inactive buttons at all', () => {
        const old = draw({ canToggle: false });
        assert.ok(!old.includes('ask-off-') && !old.includes('activate-') && !old.includes('toggle-inactive'));
    });
});

describe('with "Show inactive" on', () => {
    const out = draw({ showInactive: true });
    test('an inactive programme has an Inactive tag, a muted row and a Make active button', () => {
        const row = out.split('data-program="2"')[1].split('</tr>')[0];
        assert.match(row, /class="pm-off"/);
        assert.match(row, /<span class="pill off"[^>]*>Inactive<\/span>/);
        assert.match(row, /data-pm="activate-program"/);
    });
    test('an active programme has a Make inactive button, and no Needs-a-Dean warning is shown for an inactive one', () => {
        assert.match(out.split('data-program="1"')[1].split('</tr>')[0], /data-pm="ask-off-program"/);
        assert.ok(!out.split('data-program="2"')[1].split('</tr>')[0].includes('Needs a Dean'));
    });
    test('an inactive college is a dashed, tagged card with no Add programme row, listed after the active ones', () => {
        const c = card(out, 3);
        assert.match(out.split('data-pm-card="c-3"')[0].slice(-80), /pm-college pm-off/);
        assert.match(c, /Inactive<\/span>/);
        assert.match(c, /Nothing new can be added to it or its programmes until it is made active again\./);
        assert.ok(!c.includes('data-pm-form="program"'));
        assert.ok(out.indexOf('data-pm-card="c-3"') > out.indexOf('data-pm-card="c-2"'));
    });
    test('a programme cannot be made active on its own while its college is inactive', () => {
        const row = out.split('data-program="4"')[1].split('</tr>')[0];
        assert.match(row, /data-pm="activate-program" disabled title="Its college is inactive\. Make the college active first\."/);
    });
    test('a college has Make inactive when active and Make active when not', () => {
        assert.match(card(out, 1), /data-pm="ask-off-college" data-college="1"/);
        assert.match(card(out, 3), /data-pm="activate-college" data-college="3"/);
    });
    test('the box is ticked', () => assert.match(out, /data-pm="toggle-inactive" checked> Show inactive \(2\)/));
});

describe('the question before making something inactive', () => {
    test('for a programme: the student count, what stops, and a required reason', () => {
        const q = card(draw({ confirming: { kind: 'program', id: 1, students: 36 } }), 1);
        assert.match(q, /Make BSIT inactive\?/);
        assert.match(q, /36 students stay as they are\./);
        assert.match(q, /no registrations, new accounts, EDP list rows or off-semester sections/);
        assert.match(q, /Its staff keep their access\./);
        assert.match(q, /<label for="pm-reason">Reason \(required\)<\/label>/);
        assert.match(q, /maxlength="300"/);
        assert.match(q, /data-pm="confirm-off"/);
        assert.match(q, /data-pm="cancel"/);
    });
    test('one student is "1 student", and an unreadable count is left out instead of guessed', () => {
        assert.match(card(draw({ confirming: { kind: 'program', id: 1, students: 1 } }), 1), /1 student stay as they are/);
        const unknown = card(draw({ confirming: { kind: 'program', id: 1, students: null } }), 1);
        assert.ok(!/stay as they are/.test(unknown));
        assert.match(unknown, /Make BSIT inactive\?/);
    });
    test('for a college: how many active programmes become inactive too, and that they do not come back by themselves', () => {
        const q = card(draw({ confirming: { kind: 'college', id: 1, students: 36 } }), 1);
        assert.match(q, /Make College of Computer Studies inactive\?/);
        assert.match(q, /Its 1 active programme become inactive too\./);
        assert.match(q, /does not bring its programmes back: make each one active by itself/);
    });
    test('it appears inside the card that holds the item, and only there', () => {
        const out = draw({ confirming: { kind: 'program', id: 3, students: 27 } });
        assert.ok(card(out, 2).includes('Make BSN inactive?'));
        assert.equal(out.split('Make BSN inactive?').length - 1, 1);
    });
    test('what is typed in a name cannot become markup', () => {
        const evil = [{ id: 9, code: 'X<b>', name: 'n', college: 'College of Nursing', is_active: true }];
        const out = PM.html({ programs: evil, colleges, editProgram: null, editCollege: null, deans: null, confirming: { kind: 'program', id: 9, students: 0 } });
        assert.ok(!out.includes('X<b>'));
        assert.ok(out.includes('X&lt;b&gt;'));
    });
});

describe('the Needs-a-Dean count only counts programmes that are active', () => {
    test('an inactive programme with no Dean is not a problem', () => {
        const out = draw();
        assert.ok(!out.includes('need'), 'BSIT and BSN both have a Dean, MIT and BSCRIM are inactive');
    });
});

describe('the page logic', () => {
    test('it asks for the flag, and reads the old columns (without buttons) while the database has none', () => {
        assert.ok(src.includes(".select('id, code, name, college, is_active')"));
        assert.ok(src.includes(".select('id, name, is_active')"));
        assert.match(src, /if \(\/is_active\/\.test\(`\$\{p\.error\?\.message \?\? ''\} \$\{c\.error\?\.message \?\? ''\}`\)\) \{\s*state\.canToggle = false;/);
    });
    test('making inactive sends the reason, making active sends none, and the college and programme functions are not mixed up', () => {
        assert.ok(src.includes("save('registrar_set_program_active', { p_id: q.id, p_active: false, p_reason: reason }"));
        assert.ok(src.includes("save('registrar_set_college_active', { p_id: q.id, p_active: false, p_reason: reason }"));
        assert.ok(src.includes("p_active: true, p_reason: null }"));
        assert.equal(src.split("p_active: true, p_reason: null }").length - 1, 2);
    });
    test('a reason of fewer than 3 characters is refused before anything is sent', () => {
        assert.ok(src.includes('if (!reasonOk(reason)) return message('));
    });
    test('the student count is a head count, read when the question is asked, and a failed read is "unknown", not zero', () => {
        assert.ok(src.includes(".select('*', { count: 'exact', head: true }).in('program_id', ids)"));
        assert.match(src, /return error \? null : \(count \?\? 0\);/);
    });
    test('after making something inactive the inactive ones are shown, so the message and the result stay in sight', () => {
        assert.match(src, /state\.showInactive = true;\s*state\.chip = null;\s*if \(q\.kind === 'program'\)/);
    });
    test('Enter in the reason box confirms and Escape cancels', () => {
        assert.ok(src.includes("ev.target.classList?.contains('pm-reason')"));
    });
    test('what the database says is shown in plain words', () => {
        assert.match(PM.friendly('That programme is already inactive.').title, /already inactive/);
        assert.match(PM.friendly('That college is already active.').title, /already active/);
        assert.match(PM.friendly('Its college is inactive. Make the college active first.').title, /college is inactive/);
        assert.match(PM.friendly('Give a reason (at least 3 characters).').title, /give a reason/i);
    });
    test('the preview has an inactive college and programmes to look at, and the counts for the question', () => {
        const sample = src.split('const SAMPLE = {')[1].split('};')[0];
        assert.match(sample, /is_active: false/);
        assert.match(sample, /students: \{/);
    });
});

describe('the database file (db/144)', () => {
    test('drafted, one transaction, with a rollback', () => {
        assert.match(sql, /STATUS: (DRAFTED, NOT APPLIED|APPLIED to the live database)/);
        assert.match(sql, /\nbegin;[\s\S]*\ncommit;/);
        assert.match(rollback, /\nbegin;[\s\S]*\ncommit;/);
    });
    test('both tables get a flag that is true for everything that exists today, and the date it was switched off', () => {
        for (const t of ['college', 'program']) {
            assert.ok(sql.includes(`alter table public.${t} add column if not exists is_active boolean not null default true;`));
            assert.ok(sql.includes(`alter table public.${t} add column if not exists inactive_at timestamptz;`));
        }
    });
    test('only the Registrar\'s Office can switch, and not anon', () => {
        assert.equal(sql.split('not public._is_active_registrar()').length - 1, 2);
        assert.ok(sql.includes('revoke all on function public.registrar_set_program_active(integer, boolean, text) from public, anon;'));
        assert.ok(sql.includes('revoke all on function public.registrar_set_college_active(integer, boolean, text) from public, anon;'));
        assert.ok(sql.includes('grant execute on function public.registrar_set_program_active(integer, boolean, text) to authenticated;'));
    });
    test('switching off needs a reason of 3 to 300 characters, switching on does not, and a change to the same state is refused', () => {
        assert.equal(sql.split("raise exception 'Give a reason (at least 3 characters).'").length - 1, 2);
        assert.equal(sql.split("raise exception 'The reason is too long (300 characters at most).'").length - 1, 2);
        assert.ok(sql.includes("raise exception 'That programme is already %.'"));
        assert.ok(sql.includes("raise exception 'That college is already %.'"));
    });
    test('a college switched off switches its programmes off; switched on, it does not bring them back', () => {
        const college = sql.split('create or replace function public.registrar_set_college_active')[1].split('$fn$;')[0];
        assert.match(college, /if not p_active then[\s\S]*update public\.program[\s\S]*is_active = false/);
        assert.ok(!/is_active = true/.test(college.split('if not p_active then')[1] ?? ''));
    });
    test('a programme cannot be switched on while its college is off', () => {
        assert.ok(sql.includes("raise exception 'Its college is inactive. Make the college active first.'"));
    });
    test('every change is in the audit log with its reason', () => {
        for (const a of ['REACTIVATE_PROGRAM', 'DEACTIVATE_PROGRAM', 'REACTIVATE_COLLEGE', 'DEACTIVATE_COLLEGE']) assert.ok(sql.includes(`'${a}'`), a);
        assert.equal(sql.split("'reason', case when p_active then null else v_reason end").length - 1, 2);
    });
    test('nothing new goes into an inactive programme: accounts of every role, self-registration, off-semester sections and the EDP list', () => {
        assert.match(sql, /-- db\/144: nothing new is added to an inactive programme\./);
        assert.ok(sql.includes("where p.id = new.program_id and p.is_active)"));
        assert.match(sql, /-- db\/144: no new section for an inactive programme\./);
        assert.match(sql, /create trigger expected_student_active_programme before insert on public\.expected_student/);
    });
    test('nothing is added to an inactive college, and a programme is not moved into one', () => {
        assert.match(sql, /-- db\/144: nothing is added to an inactive college\./);
        assert.ok(sql.includes('(p_id is null or not exists (select 1 from public.program pr where pr.id = p_id and lower(btrim(pr.college)) = lower(btrim(v_college))))'));
    });
    test('each patch is checked against the live function and refuses to run if its place is not found exactly once', () => {
        assert.equal(sql.split('was not found exactly once, nothing was changed').length - 1, 4);
    });
    test('staff programme assignments are left alone on purpose', () => {
        assert.ok(!/create or replace function public\.set_(faculty|department|registrar)_programs/.test(sql));
        assert.match(sql, /Staff programme assignments \(set_\*_programs\): staff of an inactive programme keep their access\./);
    });
    test('the rollback removes the trigger, the two functions, every patch and the columns', () => {
        assert.ok(rollback.includes('drop trigger if exists expected_student_active_programme on public.expected_student;'));
        assert.ok(rollback.includes('drop function if exists public.registrar_set_program_active(integer, boolean, text);'));
        assert.ok(rollback.includes('drop function if exists public.registrar_set_college_active(integer, boolean, text);'));
        for (const t of ['program', 'college']) for (const c of ['is_active', 'inactive_at']) assert.ok(rollback.includes(`alter table public.${t} drop column if exists ${c};`));
        for (const m of ['-- db/144: nothing is added to an inactive college.', '-- db/144: nothing new is added to an inactive programme.', 'and p.is_active)', '-- db/144: no new section for an inactive programme.']) {
            assert.ok(rollback.includes(m), m);
        }
    });
});

/* ---------- the other pages ---------- */

const ES = require('../shared/js/accounts/expectedstudents.js');
const admin = read('features/admin/admindashboard.js');
const register = read('shared/js/accounts/register.js');

describe('Administrator > Create account and uploads: nothing new goes into an inactive programme', () => {
    // run the page's own function, with its own list of programmes
    const grab = (start) => {
        const a = admin.indexOf(start);
        const b = admin.indexOf('\n}\n', a) + 3;
        return admin.slice(a, b);
    };
    const resolver = (list) => new Function('PROGRAMS', `${grab('const activePrograms')}\n${grab('function resolveProgramCode')}\nreturn resolveProgramCode;`)(list);
    const two = [{ code: 'BSIT', is_active: true }, { code: 'BSN', is_active: true }, { code: 'MIT', is_active: false }];

    test('typing the code of an inactive programme is refused with the reason, and the Registrar\'s Office is named as the way out', () => {
        const r = resolver(two)('mit');
        assert.match(r.error, /MIT is inactive, so no new account can be added to it\./);
        assert.match(r.error, /Registrar's Office can make it active again/);
    });
    test('an active code is accepted in any capitals, and an unknown one lists only the active programmes', () => {
        assert.deepEqual(resolver(two)('bsn'), { value: 'BSN' });
        assert.match(resolver(two)('XYZ').error, /Known programmes: BSIT, BSN\./);
    });
    test('with one active programme it is the default, even if inactive ones exist; with two, one must be chosen', () => {
        assert.deepEqual(resolver([{ code: 'BSIT' }, { code: 'MIT', is_active: false }])(''), { value: 'BSIT' });
        assert.match(resolver(two)('').error, /Choose a programme \(BSIT, BSN\)/);
    });
    test('with no active programme the message says so', () => {
        assert.match(resolver([{ code: 'MIT', is_active: false }])('').error, /No programme is active/);
    });
    test('a programme with no flag (before db/144) is active', () => assert.deepEqual(resolver([{ code: 'BSIT' }])('bsit'), { value: 'BSIT' }));

    test('the page reads the flag, and falls back to the old columns while the database has none', () => {
        assert.match(admin, /async function readPrograms\(columns\) \{[\s\S]*?\/is_active\/\.test\(first\.error\.message \?\? ''\)/);
        assert.equal(admin.split("readPrograms('id, code, name, college')").length - 1, 2);
        assert.equal(admin.split("readPrograms('id, code, name')").length - 1, 3);
        assert.ok(!admin.includes("supabase.from('program').select('id, code, name')"));
    });
    test('the Create account box, the bulk template and the bulk programme filter use the active programmes only', () => {
        assert.ok(admin.includes('const open = activePrograms();       // db/144: only active programmes take a new account'));
        assert.ok(admin.includes('CurriculogicBulkAccounts.templateProgram(activePrograms(), selected)'));
        assert.ok(admin.includes('const codes = [...new Set(activePrograms().map(p => p.code))].sort();'));
    });
    test('the Programs table shows Active or Inactive for each programme, muted when inactive, and counts the active ones', () => {
        assert.ok(admin.includes('<th>Code</th><th>Name</th><th>College</th><th>Status</th>'));
        assert.ok(admin.includes('<span class="pill ok">Active</span>'));
        assert.ok(admin.includes(`<tr\${off ? ' class="row-off"' : ''}>`));
        assert.ok(admin.includes('count.textContent = PROGRAMS.length ? `${activePrograms().length}` : \'\';'));
        assert.match(admin, /code: 'BSA',[^\n]*is_active: false/);          // the preview has one to look at
    });
    test('it stays view-only: the Administrator page still has no way to switch a programme', () => {
        assert.ok(!/registrar_set_(program|college)_active/.test(admin));
    });
});

describe('the EDP list upload', () => {
    const list = [{ id: 1, code: 'BSIT' }, { id: 2, code: 'MIT', is_active: false }, { id: 3, code: 'BSN', is_active: true }];
    test('a row for an inactive programme is refused at the preview, with the way out', () => {
        const r = ES.matchProgram(list, 'mit');
        assert.match(r.error, /MIT is inactive, so no new student can be added to its EDP list\./);
        assert.match(r.error, /Registrar's Office can make it active again/);
        assert.equal(r.program, undefined);
    });
    test('active programmes still match, with or without a flag, and the "known programmes" lists only the active ones', () => {
        assert.equal(ES.matchProgram(list, 'bsit').program.id, 1);
        assert.equal(ES.matchProgram(list, 'BSN').program.id, 3);
        assert.match(ES.matchProgram(list, 'ZZZ').error, /Known programmes: BSIT, BSN\./);
    });
    test('a whole file: the row of the inactive programme is the only bad row', () => {
        const row = (n, code) => ({ __line: n, student_id: `2601000${n}`, first_name: 'Ana', last_name: 'Cruz', program_code: code, email: `a${n}@uc.edu.ph`, year_level: '1' });
        const out = ES.checkRows([row(1, 'BSIT'), row(2, 'MIT'), row(3, 'BSN')], list);
        assert.deepEqual(out.ok.map((r) => r.programCode), ['BSIT', 'BSN']);
        assert.equal(out.bad.length, 1);
        assert.match(out.bad[0].why, /MIT is inactive/);
    });
});

describe('student registration', () => {
    test('the programme box offers only active programmes, and falls back to the old read while the database has no flag', () => {
        assert.ok(register.includes(".eq('is_active', true)"));
        assert.match(register, /if \(error && \/is_active\/\.test\(error\.message \?\? ''\)\) \{\s*\(\{ data, error \} = await supabase\.from\('program'\)\.select\('id, code, name'\)\.order\('code'\)\);/);
    });
});

describe('System logs: made active or inactive, with the reason', () => {
    const SL = require('../shared/js/records/systemlogs.js');
    const say = (action, v) => SL.entrySummary({ action, new_values: v });
    test('a programme made inactive says who, how many students stay, and why', () => {
        assert.equal(say('DEACTIVATE_PROGRAM', { code: 'MIT', students: 0, reason: 'No longer offered' }), 'MIT made inactive · 0 students stay · Reason: No longer offered');
        assert.equal(say('DEACTIVATE_PROGRAM', { code: 'BSN', students: 1, reason: 'Closed' }), 'BSN made inactive · 1 student stay · Reason: Closed');
    });
    test('a college made inactive also says how many programmes were switched off', () => {
        assert.equal(say('DEACTIVATE_COLLEGE', { name: 'College of Criminology', programmes_switched_off: 1, students: 28, reason: 'Merged' }),
            'College of Criminology made inactive · 1 programme switched off · 28 students stay · Reason: Merged');
        assert.match(say('DEACTIVATE_COLLEGE', { name: 'X College', programmes_switched_off: 3, students: 0, reason: 'r1' }), /3 programmes switched off/);
    });
    test('made active again needs no reason', () => {
        assert.equal(say('REACTIVATE_PROGRAM', { code: 'MIT' }), 'MIT made active again');
        assert.equal(say('REACTIVATE_COLLEGE', { name: 'College of Nursing' }), 'College of Nursing made active again');
    });
    test('an entry with nothing in it still reads sensibly', () => {
        assert.equal(say('DEACTIVATE_PROGRAM', {}), 'Programme made inactive');
        assert.equal(say('REACTIVATE_COLLEGE', {}), 'College made active again');
    });
    test('the filter picks exactly these four actions, and does not catch the curriculum ones (ACTIVATE)', () => {
        const spec = SL.activitySpec({ group: 'SWITCHED' });
        assert.deepEqual(spec.prefixes, ['DEACTIVATE', 'REACTIVATE']);
        const curriculum = SL.ACTION_GROUPS.find((g) => g.value === 'CURRICULUM').prefixes;
        for (const p of spec.prefixes) assert.ok(!['ACTIVATE_PROGRAM', 'ACTIVATE_CURRICULUM'].some((a) => a.startsWith(p)));
        assert.ok(curriculum.includes('ACTIVATE'));
    });
    test('the log names the action and the table in words', () => {
        const row = { action: 'DEACTIVATE_COLLEGE', table_name: 'college', actor_role: 'registrar_staff', created_at: '2026-12-09 01:00:00', record_id: '3', new_values: { name: 'College of Criminology', reason: 'Merged' } };
        const out = SL.activityRows([row]).slice(1)[0];
        assert.equal(out[3], 'Made inactive');           // What happened
        assert.equal(out[5], 'College');                 // Area
        assert.match(out[7], /Reason: Merged/);
    });
    test('a reason that starts with a formula sign is only ever text (the exports guard it, and the screen escapes it)', () => {
        const admin2 = read('features/admin/admindashboard.js');
        assert.ok(admin2.includes('escapeHtml(SL.entrySummary(r))'));
    });
});

describe('the Administrator filter has the same option as the module', () => {
    test('the page lists every group the module has, with the same value and words', () => {
        const SL = require('../shared/js/records/systemlogs.js');
        const html = read('features/admin/admindashboard.html');
        const select = html.split('id="logs-a-action"')[1].split('</select>')[0];
        for (const g of SL.ACTION_GROUPS.filter((x) => x.value)) assert.ok(select.includes(`<option value="${g.value}">${g.label}</option>`), g.value);
    });
});

describe('the colours', () => {
    const css = read('shared/css/dashboard.css');
    const out = draw({ showInactive: true });
    test('every programme and college carries a coloured status pill: green Active, rose Inactive', () => {
        assert.match(out.split('data-program="1"')[1].split('</tr>')[0], /<span class="pill ok"[^>]*>Active<\/span>/);
        assert.match(out.split('data-program="2"')[1].split('</tr>')[0], /<span class="pill off"[^>]*>Inactive<\/span>/);
        assert.match(card(out, 1), /<span class="pill ok">Active<\/span>/);
        assert.match(card(out, 3), /<span class="pill off"[^>]*>Inactive<\/span>/);
    });
    test('before db/144 there is no status to colour: no Active pill, no coloured card edge', () => {
        const old = draw({ canToggle: false, showInactive: true });
        assert.ok(!old.includes('pill ok') && !old.includes('pm-on'));
    });
    test('the cards have a green or rose edge, and the summary is made of coloured chips', () => {
        assert.match(out.split('data-pm-card="c-1"')[0].slice(-60), /pm-college pm-on/);
        assert.match(out.split('data-pm-card="c-3"')[0].slice(-60), /pm-college pm-off/);
        assert.match(out, /<button type="button" class="pm-chip plain"[^>]*>2 colleges<\/button>/);
        assert.match(out, /<button type="button" class="pm-chip on"[^>]*>2 programmes<\/button>/);
        assert.match(out, /<button type="button" class="pm-chip off"[^>]*>2 inactive<\/button>/);
    });
    test('switching off is a rose button and switching on is a green one', () => {
        assert.match(out.split('data-program="1"')[1].split('</tr>')[0], /class="btn-link pm-btn-off" data-pm="ask-off-program"/);
        assert.match(out.split('data-program="2"')[1].split('</tr>')[0], /class="btn-link pm-btn-on" data-pm="activate-program"/);
        assert.match(card(out, 1), /class="btn-link pm-btn-off" data-pm="ask-off-college"/);
        assert.match(card(out, 3), /class="btn-link pm-btn-on" data-pm="activate-college"/);
    });
    test('each colour has a light and a dark version in the stylesheet', () => {
        for (const sel of ['.pill.off', '.pm-chip.on', '.pm-chip.warn', '.pm-chip.off', '.pm-college.pm-on', '.pm-college.pm-off', '.btn-link.pm-btn-off', '.btn-link.pm-btn-on']) {
            assert.ok(css.includes(`\n${sel} {`) || css.includes(`\n${sel}:`), `light ${sel}`);
            assert.ok(css.includes(`html[data-theme="dark"] ${sel} {`) || css.includes(`html[data-theme="dark"] ${sel}:`), `dark ${sel}`);
        }
    });
    test('the Administrator Programs table uses the same green and rose pills', () => {
        assert.ok(admin.includes('<span class="pill ok">Active</span>'));
        assert.ok(admin.includes('<span class="pill off" title="Nothing new can be added to it.'));
        assert.ok(css.includes('.data-table tr.row-off td { background: rgba(244, 63, 94, 0.05); }'));
    });
});
