// collegecards.test.mjs
// The Registrar's Programs page is one card per college, each with its own "Add programme" row, and a new college can be created
// together with its first programme in one step (db/142).
//
//   node --test tests/collegecards.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../shared/js/app/programmanager.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const src = read('shared/js/app/programmanager.js');
const sql = read('db/142_registrar_college_with_program.sql');
const rollback = read('db/142_rollback.sql');

const colleges = [{ id: 1, name: 'College of Computer Studies' }, { id: 2, name: 'College of Nursing' }, { id: 3, name: 'College of Criminology' }];
const programs = [
    { id: 10, code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies' },
    { id: 11, code: 'ACT', name: 'Associate in Computer Technology', college: 'College of Computer Studies' },
    { id: 12, code: 'BSN', name: 'BS Nursing', college: 'college of nursing' },     // written in another case: still its college
    { id: 13, code: 'OLD', name: 'An old one', college: 'College of Nothing' },     // a college that is not on the list
];
const base = { programs, colleges, editProgram: null, editCollege: null, deans: new Map([[10, ['Pedro Reyes']], [11, ['Pedro Reyes']]]) };

describe('the cards', () => {
    const out = PM.html(base);
    test('there is one card per college, in the order given', () => {
        for (const id of [1, 2, 3]) assert.ok(out.includes(`data-pm-card="c-${id}" data-college-id="${id}"`), String(id));
        assert.ok(out.indexOf('c-1"') < out.indexOf('c-2"') && out.indexOf('c-2"') < out.indexOf('c-3"'));
    });
    test('each card lists only its own programmes, whatever the case of the college name', () => {
        const card = (id) => out.split(`data-pm-card="c-${id}"`)[1].split('</section>')[0];
        const codes = (id) => [...card(id).matchAll(/<td class="mono"><strong class="pm-code">([A-Z]+)<\/strong>(?: <span class="pill[^>]*>[^<]*<\/span>)?<\/td>/g)].map((m) => m[1]);
        assert.deepEqual(codes(1), ['BSIT', 'ACT']);
        assert.deepEqual(codes(2), ['BSN']);
        assert.deepEqual(codes(3), []);
    });
    test('a college with no programme says so and invites the first', () => {
        const card = out.split('data-pm-card="c-3"')[1].split('</section>')[0];
        assert.match(card, /No programme in this college yet\. Add the first one below\./);
        assert.doesNotMatch(card, /<table/);
    });
    test('every card has its own message box and its own Add programme row, with the college already chosen', () => {
        for (const id of [1, 2, 3]) {
            const card = out.split(`data-pm-card="c-${id}"`)[1].split('</section>')[0];
            assert.ok(card.includes('class="msg pm-msg"'));
            assert.ok(card.includes(`id="pm-code-${id}"`) && card.includes(`id="pm-name-${id}"`));
            assert.ok(card.includes('data-pm="add-program"'));
            assert.doesNotMatch(card, /<select/);       // no college to pick: the card is the college
        }
    });
    test('the count of programmes is in each card, in the singular and the plural', () => {
        assert.match(out, /2 programmes/);
        assert.match(out, /1 programme(?! )/);
        assert.match(out, /0 programmes/);
    });
    test('every college can be renamed from its card', () => assert.equal((out.match(/data-pm="edit-college"/g) ?? []).length, 3));
    test('a programme whose college is not on the list gets a card of its own, with a way to move it', () => {
        assert.match(out, /data-pm-card="orphans"/);
        assert.match(out, /Not in a college yet/);
        const lost = out.split('data-pm-card="orphans"')[1];
        assert.match(lost, /OLD/);
        assert.match(lost, /"Move to"/);
        assert.deepEqual(PM.orphansOf(programs, colleges).map((p) => p.code), ['OLD']);
        assert.doesNotMatch(PM.html({ ...base, programs: programs.slice(0, 3) }), /orphans/);
    });
    test('the summary counts colleges, programmes and the ones that need a Dean', () => {
        assert.match(out, /<button type="button" class="pm-chip plain"[^>]*>3 colleges<\/button><button type="button" class="pm-chip on"[^>]*>4 programmes<\/button><button type="button" class="pm-chip warn"[^>]*>2 need a Dean<\/button>/);
        const one = PM.html({ ...base, programs: [programs[0]], colleges: [colleges[0]] });
        assert.match(one, /<button type="button" class="pm-chip plain"[^>]*>1 college<\/button><button type="button" class="pm-chip on"[^>]*>1 programme<\/button><\/span>/);
        assert.doesNotMatch(one, /pm-chip warn|pm-chip off/);
    });
    test('a college with a programme that has no Dean says so in its own card', () => {
        assert.match(out.split('data-pm-card="c-2"')[1].split('</section>')[0], /1 programme · 1 needs a Dean/);
    });
    test('editing a college puts a name box in its card head, with Save and Cancel', () => {
        const edit = PM.html({ ...base, editCollege: 2 });
        assert.match(edit, /<div class="pm-college-edit" data-college="2">/);
        assert.match(edit, /class="pm-edit-college-name" value="College of Nursing"/);
        assert.match(edit, /data-pm="save-college"/);
    });
    test('editing a programme shows its name, Move to, Save and Cancel', () => {
        const edit = PM.html({ ...base, editProgram: 10 });
        assert.match(edit, /class="pm-edit-name" value="BS Information Technology"/);
        assert.match(edit, /Move to <select class="pm-edit-college"/);
        assert.match(edit, /<option value="1" selected>College of Computer Studies<\/option>/);
    });
    test('typed text is escaped everywhere', () => {
        const bad = PM.html({ programs: [{ id: 1, code: 'X', name: '<img src=x>', college: '<i>c</i>' }], colleges: [{ id: 1, name: '<i>c</i>' }], editProgram: null, editCollege: null });
        assert.doesNotMatch(bad, /<img|<i>c/);
        assert.match(bad, /&lt;i&gt;c&lt;\/i&gt;/);
    });
    test('with no college yet, the page says to add the first one', () => {
        assert.match(PM.html({ programs: [], colleges: [], editProgram: null, editCollege: null }), /No college yet\. Add the first one above\./);
    });
});

describe('add a college, with or without its first programme', () => {
    test('the Add a college card has the name, and the first programme as an optional pair', () => {
        const out = PM.html(base).split('data-pm-card="college"')[1].split('</section>')[0];
        assert.match(out, /class="pm-new-college"/);
        assert.match(out, /class="pm-first-code"/);
        assert.match(out, /class="pm-first-name"/);
        assert.match(out, /Its first programme <span class="dim">\(optional: both are created in one step\)<\/span>/);
        assert.match(out, /data-pm="add-college"/);
    });
    test('a college alone goes through the college function, a college with a programme through the one-step function', () => {
        assert.ok(src.includes("save('registrar_save_college', { p_name: checked.name, p_id: null }"));
        assert.ok(src.includes("save('registrar_add_college_with_program', { p_college: checked.name, p_code: code, p_name: name }"));
    });
    test('a half-filled first programme is refused before anything is sent, with a way out', () => {
        assert.ok(src.includes("problem({ code, name, collegeId: 'new' }, state.programs, false)"));
        assert.ok(src.includes('Or leave the first programme empty to add only the college.'));
    });
    test('the strict college-name rules still apply to the new college', () => {
        assert.ok(PM.collegeProblem('BSIT').error);
        assert.equal(PM.collegeProblem('college of engineering').name, 'College of Engineering');
    });
    test('a new college with a programme says it has no Dean yet, as a warning, not an error', () => {
        assert.ok(src.includes('A new college has no Dean yet. Ask the Administrator to create a Department account for it.'));
        assert.ok(src.includes('warn: true,'));
    });
    test('adding a programme inside a card uses that card\'s own college and boxes', () => {
        assert.ok(src.includes("collegeId: card?.dataset.collegeId ?? ''"));
        assert.ok(src.includes("clean(value(card, '.pm-code'))"));
        assert.ok(src.includes("clean(value(card, '.pm-name'))"));
    });
    test('the cursor goes back to the box that was just used', () => {
        assert.ok(src.includes("state.card === 'college' ? NEXT_FOCUS.college : state.card.startsWith('c-') ? NEXT_FOCUS.card : null"));
    });
    test('the page only ever writes through the five Registrar functions (three to save, two to make active or inactive)', () => {
        const calls = [...src.matchAll(/'(registrar_[a-z_]+)'/g)].map((m) => m[1]);
        assert.deepEqual([...new Set(calls)].sort(), ['registrar_add_college_with_program', 'registrar_save_college', 'registrar_save_program',
            'registrar_set_college_active', 'registrar_set_program_active']);
        assert.doesNotMatch(src, /\.delete\(|\.insert\(|\.update\(|\.upsert\(/);
    });
});

describe('the database file (db/142)', () => {
    test('it calls the two existing functions in order, so a failure in either undoes both', () => {
        const body = sql.split('create or replace function public.registrar_add_college_with_program(')[1].split('$function$;')[0];
        assert.ok(body.indexOf('registrar_save_college(p_college, null)') < body.indexOf('registrar_save_program(p_code, p_name, v_college, null)'));
        assert.match(body, /_is_active_registrar\(\)/);
        assert.match(body, /errcode = '42501'/);
    });
    test('it keeps every rule of the two it uses: it adds no checks, no table and no policy of its own', () => {
        assert.equal((sql.match(/create policy|create table|alter table/g) ?? []).length, 0);
    });
    test('it is not callable by anon, and it has a rollback', () => {
        assert.ok(sql.includes('from public, anon;'));
        assert.ok(sql.includes('to authenticated;'));
        assert.ok(rollback.includes('drop function if exists public.registrar_add_college_with_program(text, text, text);'));
    });
});
