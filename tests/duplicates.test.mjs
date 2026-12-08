// duplicates.test.mjs
// The same programme code, programme name or college name cannot be used twice: the page says so before it sends anything, and
// the database refuses it too (db/143 adds the missing programme-name rule).
//
//   node --test tests/duplicates.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../shared/js/app/programmanager.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const src = read('shared/js/app/programmanager.js');
const sql = read('db/143_programme_name_once.sql');
const rollback = read('db/143_rollback.sql');

const programs = [
    { id: 1, code: 'BSIT', name: 'Bachelor of Science in Information Technology', college: 'College of Computer Studies' },
    { id: 2, code: 'BSN', name: 'Bachelor of Science in Nursing', college: 'College of Nursing' },
];
const say = (form, editing, selfId) => PM.say(PM.problem(form, programs, editing, selfId));
const fresh = { code: 'BSCE', name: 'Bachelor of Science in Civil Engineering', collegeId: '3' };

describe('the same programme name', () => {
    test('a new name with a new code can be sent', () => assert.equal(PM.problem(fresh, programs), null));
    test('the same name is refused, and the message says which programme has it', () => {
        const text = say({ ...fresh, name: 'Bachelor of Science in Nursing' });
        assert.match(text, /A programme called "Bachelor of Science in Nursing" already exists \(BSN\)/);
        assert.match(text, /Use a different name, or change that programme in its college card/);
    });
    test('capital letters and extra spaces make no difference', () => {
        assert.match(say({ ...fresh, name: 'BACHELOR OF SCIENCE IN NURSING' }), /already exists \(BSN\)/);
        assert.match(say({ ...fresh, name: '  bachelor   of science  in nursing ' }), /already exists \(BSN\)/);
    });
    test('another college does not make it allowed: a name is used once across the university', () => {
        assert.match(say({ ...fresh, name: 'Bachelor of Science in Information Technology', collegeId: '99' }), /already exists \(BSIT\)/);
    });
    test('a programme keeps its own name when it is edited', () => {
        assert.equal(PM.problem({ code: 'BSN', name: 'Bachelor of Science in Nursing', collegeId: '2' }, programs, true, 2), null);
    });
    test('but cannot be renamed to the name of another programme', () => {
        assert.match(say({ code: 'BSN', name: 'Bachelor of Science in Information Technology', collegeId: '2' }, true, 2), /already exists \(BSIT\)/);
    });
    test('the code rules still come first, then the name rules', () => {
        assert.match(say({ ...fresh, code: 'bsit' }), /code BSIT is already used/);
        assert.match(say({ ...fresh, code: 'B-N' }), /not valid/);
        assert.match(say({ ...fresh, name: 'x' }), /Please enter the programme name/);
    });
});

describe('the same college name', () => {
    const colleges = [{ id: 1, name: 'College of Computer Studies' }, { id: 2, name: 'College of Nursing' }];
    test('a college already on the list is found, whatever the capitals', () => {
        assert.equal(PM.sameCollege(colleges, 'College of Nursing')?.id, 2);
        assert.equal(PM.sameCollege(colleges, 'college of nursing')?.id, 2);
        assert.equal(PM.sameCollege(colleges, '  COLLEGE OF   NURSING ')?.id, 2);
        assert.equal(PM.sameCollege(colleges, 'College of Engineering'), undefined);
    });
    test('a college keeps its own name when it is renamed, but cannot take another college\'s', () => {
        assert.equal(PM.sameCollege(colleges, 'College of Nursing', 2), undefined);
        assert.equal(PM.sameCollege(colleges, 'College of Computer Studies', 2)?.id, 1);
    });
    test('adding and renaming both check it before anything is sent', () => {
        assert.ok(src.includes('const dupAdd = sameCollege(state.colleges, checked.name);'));
        assert.ok(src.includes('const dupRename = sameCollege(state.colleges, checked.name, Number(row.dataset.college));'));
        assert.ok(src.includes('Its card is below. Add the programme there, or rename it.'));
    });
    test('editing a programme passes its own id, so it can keep its own name', () => {
        assert.ok(src.includes('problem(form, state.programs, id !== null, id)'));
    });
});

describe('what the database says, in plain words', () => {
    test('a refused programme name has its own message, not the one for codes or colleges', () => {
        const f = PM.friendly('The programme name "X" is already in use. Use a different name, or change the programme that has it.');
        assert.equal(f.title, 'That programme name is already used.');
        assert.match(f.tip, /different name/);
    });
    test('the other two refusals keep theirs', () => {
        assert.match(PM.friendly('A programme with the code BSN already exists.').title, /programme code is already used/);
        assert.match(PM.friendly('That college is already on the list. Find its card on the page, or rename it there.').title, /college is already on the list/);
    });
});

describe('the database file (db/143)', () => {
    test('a name is refused when another programme has it, ignoring capitals and spaces, for adding and editing', () => {
        assert.ok(sql.includes('lower(btrim(pr.name)) = lower(v_name) and pr.id is distinct from p_id'));
        assert.ok(sql.includes('errcode = \'\'23505\'\''));
        assert.ok(sql.includes('The programme name "%" is already in use.'));
    });
    test('it is patched into the live function in one place, and refuses to run if that place is not found exactly once', () => {
        assert.ok(sql.includes("anchor constant text := 'if p_id is not null then';"));
        assert.ok(sql.includes('was not found exactly once, nothing was changed'));
        assert.ok(sql.includes("if d not like '%' || marker || '%' then"));       // safe to run twice
    });
    test('a unique index makes it hold even when two registrars save at the same moment', () => {
        assert.ok(sql.includes('create unique index if not exists program_name_once on public.program (lower(btrim(name)));'));
    });
    test('the old college message stops pointing at screens that are gone', () => {
        assert.ok(sql.includes("'Find its card on the page, or rename it there.'"));
    });
    test('it has a rollback', () => {
        assert.ok(rollback.includes('drop index if exists public.program_name_once;'));
        assert.ok(rollback.includes("-- db/143: a programme name is used once"));
    });
});
