// termmove.test.mjs
// The academic term moves from the Administrator to the Registrar's Office (db/141). The Administrator keeps a read-only view.
//
//   node --test tests/termmove.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TC = require('../shared/js/app/termcontrol.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('db/141_registrar_sets_term.sql');
const rollback = read('db/141_rollback.sql');
const adminJs = read('features/admin/admindashboard.js');
const adminHtml = read('features/admin/admindashboard.html');
const regJs = read('features/registrar/registrardashboard.js');
const regHtml = read('features/registrar/registrardashboard.html');
const mod = read('shared/js/app/termcontrol.js');

describe('the choice', () => {
    const current = { term: 2, year: 2024 };
    test('a different term or year can be asked about', () => {
        assert.equal(TC.problem(2025, 1, current), null);
        assert.equal(TC.problem(2024, 3, current), null);
    });
    test('the same term is refused, with a tip', () => {
        const p = TC.problem(2024, 2, current);
        assert.match(p.title, /already the current term/);
        assert.ok(p.tip);
    });
    test('a bad year or term is refused', () => {
        for (const y of [1999, 2101, 20.5, NaN]) assert.match(TC.problem(y, 1, current).title, /academic year/, String(y));
        for (const t of [0, 4, NaN]) assert.match(TC.problem(2025, t, current).title, /choose a term/i, String(t));
    });
    test('labels read 2nd Sem · AY 2024–2025', () => {
        assert.equal(TC.label(2, 2024), '2nd Sem · AY 2024–2025');
        assert.equal(TC.label(3, 2026), 'Summer · AY 2026–2027');
        assert.equal(TC.yearHint(2026), 'AY 2026–2027');
        assert.equal(TC.yearHint(1500), '');
    });
});

describe('the confirmation', () => {
    test('it says how many offerings are scheduled, in the singular and the plural', () => {
        assert.match(TC.confirmHtml(1, 2025, 1), /1 offering is scheduled/);
        assert.match(TC.confirmHtml(1, 2025, 96), /96 offerings are scheduled/);
    });
    test('an empty term is a warning, and a count that could not be read says so', () => {
        assert.match(TC.confirmHtml(1, 2025, 0), /term-warn.*No schedule exists/);
        assert.match(TC.confirmHtml(1, 2025, null), /could not check/);
    });
    test('it names the term and says everyone switches', () => {
        const out = TC.confirmHtml(2, 2024, 5);
        assert.match(out, /<strong>2nd Sem · AY 2024–2025<\/strong>/);
        assert.match(out, /Every student, faculty member and the Department will switch/);
    });
});

describe('the card', () => {
    const term = { term: 2, year: 2024, updated_at: '2026-11-26T20:57:40Z' };
    test('the Registrar sees the form: year, term, Change term and the confirmation', () => {
        const out = TC.html({ term, canChange: true });
        for (const id of ['term-form', 'term-year', 'term-term', 'term-change', 'term-confirm', 'term-confirm-yes', 'term-confirm-no']) assert.ok(out.includes(`id="${id}"`), id);
        assert.match(out, /<option value="2" selected>2nd Sem<\/option>/);
        assert.match(out, /Currently <strong id="term-current">2nd Sem · AY 2024–2025<\/strong>/);
        assert.match(out, /changed 27 Nov 2026/);   // 20:57 UTC on the 26th is the 27th in Manila
    });
    test('the Administrator sees the term and who changes it, and no form at all', () => {
        const out = TC.html({ term, canChange: false });
        assert.match(out, /2nd Sem · AY 2024–2025/);
        assert.match(out, /The Registrar's Office changes the term/);
        for (const gone of ['term-form', 'term-year', 'term-change', 'term-confirm', '<button', '<input', '<select']) assert.ok(!out.includes(gone), gone);
    });
    test('a term that could not be read says so, in both views', () => {
        assert.match(TC.html({ term: null, canChange: false }), /not available/);
        assert.match(TC.html({ term: null, canChange: true }), /not available/);
    });
    test('an error is explained, and a refusal says who may change it', () => {
        assert.match(TC.friendly({ message: 'Only the Registrar\'s Office can change the academic term.' }).tip, /Registrar's Office/);
        assert.match(TC.friendly(new Error('Failed to fetch')).tip, /not changed/);
        for (const m of ['x', '', 'permission denied']) { const f = TC.friendly({ message: m }); assert.ok(f.title && f.tip, m); }
    });
    test('values are escaped', () => assert.doesNotMatch(TC.html({ term: { term: 1, year: '<b>', updated_at: null }, canChange: true }), /<b>/));
});

describe('the database file (db/141)', () => {
    test('the term is changed by one function, which only an active Registrar may call', () => {
        const body = sql.split('function public.registrar_set_term(')[1].split('$function$;')[0];
        assert.match(body, /_is_active_registrar\(\)/);
        assert.match(body, /errcode = '42501'/);
        assert.ok(!body.includes('is_system_admin'));
    });
    test('it checks the term and the year, refuses "no change", and stamps who changed it', () => {
        assert.match(sql, /p_term not between 1 and 3/);
        assert.match(sql, /p_year not between 2000 and 2100/);
        assert.match(sql, /already the current term/);
        assert.match(sql, /updated_by = auth\.uid\(\)/);
        assert.match(sql, /for update/);
    });
    test('the Administrator\'s direct write rule is dropped, so the function is the only way', () => {
        assert.ok(sql.includes('drop policy if exists "only system admin can update system_config" on public.system_config;'));
        assert.equal((sql.match(/create policy/g) ?? []).length, 0);
    });
    test('the schedule count is only a number, for a Registrar or the Administrator', () => {
        const body = sql.split('function public.term_offering_count(')[1].split('$function$;')[0];
        assert.match(body, /_is_active_registrar\(\) or public\.is_system_admin\(\)/);
        assert.match(body, /count\(\*\)::integer/);
        assert.doesNotMatch(body, /select \*/);
    });
    test('neither function is callable by anon', () => {
        assert.equal((sql.match(/from public, anon;/g) ?? []).length, 2);
        assert.equal((sql.match(/to authenticated;/g) ?? []).length, 2);
    });
    test('there is a rollback that gives the Administrator the write rule back', () => {
        assert.ok(rollback.includes('create policy "only system admin can update system_config"'));
        assert.ok(rollback.includes('drop function if exists public.registrar_set_term(integer, integer);'));
    });
});

describe('the pages', () => {
    test('the Registrar dashboard carries the card, with a place for it and the script', () => {
        assert.ok(regHtml.includes('id="term-root"'));
        assert.ok(regHtml.indexOf('shared/js/app/termcontrol.js') < regHtml.indexOf('registrardashboard.js'));
        assert.equal((regJs.match(/initTermCard\(\);/g) ?? []).length, 2);
        assert.ok(regJs.includes('canChange: true'));
    });
    test('after a change the Registrar\'s header and the cached term are refreshed', () => {
        assert.ok(regJs.includes("document.getElementById('topbar-term')"));
        assert.ok(regJs.includes('window.CurriculogicTerm?.setClient(supabase)'));
    });
    test('the Administrator page has only the read-only view: no form, no handlers, no write', () => {
        assert.ok(adminHtml.includes('id="term-root"'));
        for (const gone of ['id="term-form"', 'id="term-year"', 'term-confirm-yes']) assert.ok(!adminHtml.includes(gone), gone);
        assert.ok(adminJs.includes('canChange: false'));
        for (const gone of ['TERM_PENDING', 'termLabel', "$('term-form')", "from('system_config')"]) assert.ok(!adminJs.includes(gone), gone);
    });
    test('no page writes system_config directly any more: only the function does', () => {
        const dirs = ['features/admin', 'features/registrar', 'features/department', 'features/faculty', 'features/student', 'shared/js/app'];
        for (const d of dirs) {
            for (const f of readdirSync(new URL('../' + d, import.meta.url)).filter((n) => n.endsWith('.js'))) {
                const src = read(`${d}/${f}`);
                assert.ok(!/from\('system_config'\)\s*\.update\(/.test(src.replace(/\s+/g, ' ')), `${d}/${f}`);
            }
        }
        assert.ok(mod.includes("client.rpc('registrar_set_term'"));
        assert.ok(mod.includes("client.rpc('term_offering_count'"));
    });
});
