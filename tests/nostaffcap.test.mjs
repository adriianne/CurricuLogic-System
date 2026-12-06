// nostaffcap.test.mjs
// Panel revision after the defense of 27 Nov 2026: the number of staff accounts per programme is no longer written
// into the code (db/134). The migration patches two long functions in place, so these tests replay the same text
// replacements on the repository's copies of those functions.
//
//   node --test tests/nostaffcap.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('db/134_no_staff_account_capacity.sql');
const back = read('db/134_rollback.sql');
const snapshot = read('db/schema-snapshot-2026-11-15.sql');
const sql130 = read('db/130_stopped_accounts_free_their_seat.sql');
const admin = read('features/admin/admindashboard.js');

/* every  d := replace(d, 'from', 'to');  of a file, in order */
const replacements = (src) => [...src.matchAll(/d := replace\(d, '((?:[^']|'')*)',\s*'((?:[^']|'')*)'\);/g)]
    .map(([, a, b]) => [a.replaceAll("''", "'"), b.replaceAll("''", "'")]);
const apply = (text, pairs) => pairs.reduce((t, [a, b]) => t.split(a).join(b), text);

describe('db/134: what it removes', () => {
    test('the three capacity triggers, their functions and the restore check', () => {
        for (const role of ['faculty', 'registrar', 'department']) {
            assert.match(sql, new RegExp(`drop trigger if exists ${role}_program_cap\\s+on public\\.${role}_program;`));
            assert.match(sql, new RegExp(`drop function if exists public\\.${role}_program_cap\\(\\);`));
        }
        assert.match(sql, /drop function if exists public\._assert_seat_free\(text, uuid\);/);
    });
    test('no data and no table is touched, and the college rule stays', () => {
        assert.doesNotMatch(sql, /\b(delete from|drop table|truncate|update public\.)/i);
        assert.doesNotMatch(sql, /drop trigger[^;]*_program_college/);
    });
    test('it is one transaction and says it is not applied yet', () => {
        assert.match(sql, /\nbegin;\n[\s\S]*\ncommit;\n/);
        assert.match(sql, /STATUS: (DRAFTED, NOT APPLIED|APPLIED to the live database)/);
    });
});

describe('db/134: the in-place patches', () => {
    test('account creation: all three limits become "no limit", and nothing else changes', () => {
        const before = snapshot.slice(snapshot.indexOf('v_limit      integer;'), snapshot.indexOf('insert into auth.users', snapshot.indexOf('v_limit      integer;')));
        const after = apply(before, replacements(sql));
        assert.doesNotMatch(after, /v_limit := \d/);
        assert.equal(after.match(/v_limit := null;/g).length, 3);
        assert.match(after, /if v_limit is not null and v_count >= v_limit then/);
        assert.equal(apply(after, replacements(back).filter(([a]) => a.includes('v_limit'))), before);
    });
    test('restoring an account: the seat check is taken out, and the rollback puts it back', () => {
        const before = sql130.slice(sql130.indexOf('function public.set_account_stopped'), sql130.indexOf('-- ── 3. account creation'));
        const after = apply(before, replacements(sql));
        assert.doesNotMatch(after, /_assert_seat_free/);
        assert.equal(apply(after, replacements(back).filter(([a]) => a.includes('seat'))), before);
    });
});

describe('db/134: the rollback', () => {
    test('brings back the three triggers and the seat check function', () => {
        for (const role of ['faculty', 'registrar', 'department']) {
            assert.match(back, new RegExp(`create or replace function public\\.${role}_program_cap\\(\\)`));
            assert.match(back, new RegExp(`create trigger ${role}_program_cap before insert on public\\.${role}_program`));
        }
        assert.match(back, /create or replace function public\._assert_seat_free/);
    });
});

describe('Admin pages', () => {
    test('no limit is written in the page any more', () => {
        assert.doesNotMatch(admin, /ROLE_LIMIT|capCell|saveSingleProgram/);
    });
    test('the Programs tab shows plain counts', () => {
        for (const role of ['faculty', 'registrar', 'department']) assert.ok(admin.includes('<td class="prog-num">${st.' + role + '}</td>'), role);
    });
});
