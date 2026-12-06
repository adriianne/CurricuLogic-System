// forceunlock.test.mjs
// Force unlock (panel revision, db/135): the Department lets one student take one subject this term without its
// prerequisite or year-level requirement. Co-requisites, the unit limit, sections and clashes still apply.
//
//   node --test tests/forceunlock.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../shared/engine/engine.js');
const U = require('../shared/js/enrolment/unlocks.js');
const submit = require('../supabase/functions/submit-advising-request/core.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const sql = read('db/135_prerequisite_override.sql');

const sub = (id, code, year_level, term = 1) => ({ id, code, title: code + ' title', units: 3, year_level, term });
const A = sub(1, 'A', 1), B = sub(2, 'B', 1), C = sub(3, 'C', 3), LEC = sub(4, 'LEC', 1), LAB = sub(5, 'LAB', 1);
const pre = (s, p) => ({ subject_id: s.id, prerequisite_subject_id: p.id, requirement_type: 'prerequisite', rule_group: 1 });
const co = (s, p) => ({ subject_id: s.id, prerequisite_subject_id: p.id, requirement_type: 'co_requisite', rule_group: 2 });
const kb = (rules, subjects = [A, B, C]) => ({ subjects, rules, offerings: [] });
const run = (rules, unlocked, records = [], subjects) =>
    E.assess({ id: 's', year_level: 1 }, records, kb(rules, subjects), { term: 1, respectOfferings: false, unlocked });
const eligible = (r, s) => r.eligible.find((e) => e.subject.id === s.id);
const locked = (r, s) => r.locked.find((e) => e.subject.id === s.id);

describe('the engine', () => {
    test('without an unlock the subject stays locked', () => {
        assert.ok(locked(run([pre(B, A)], []), B));
    });
    test('an unlock opens it and records what was skipped', () => {
        const r = run([pre(B, A)], [B.id]);
        assert.deepEqual(eligible(r, B).override.waived.map((c) => c.code), ['A']);
    });
    test('it opens only that subject', () => {
        const D = sub(6, 'D', 1);
        const r = run([pre(B, A), pre(D, A)], [B.id], [], [A, B, D]);
        assert.ok(locked(r, D));
    });
    test('the year-level requirement is skipped too', () => {
        assert.ok(locked(run([], [], []), C), 'a 3rd-year subject is held back by the year gate');
        const r = run([], [C.id]);
        assert.ok(eligible(r, C).override.waived.some((c) => c.type === 'standing'));
    });
    test('a co-requisite is still required', () => {
        const rules = [pre(LAB, A), co(LAB, LEC), pre(LEC, B)];
        const r = run(rules, [LAB.id], [], [A, B, LEC, LAB]);
        assert.ok(locked(r, LAB), 'its partner is still locked');
        const both = run(rules, [LAB.id, LEC.id], [], [A, B, LEC, LAB]);
        assert.ok(eligible(both, LAB) && eligible(both, LEC));
    });
    test('a student who qualifies anyway is not marked', () => {
        const r = run([pre(B, A)], [B.id], [{ subject_id: A.id, status: 'PASSED' }]);
        assert.equal(eligible(r, B).override, undefined);
    });
    test('the plan check on the server accepts an unlocked subject and refuses it without the unlock', () => {
        const input = { student: { id: 's', year_level: 1 }, program: null, records: [], subjects: [A, B], rules: [pre(B, A)],
            offerings: [{ id: 10, subject_id: B.id }], term: 1, selections: [{ subjectId: B.id, offeringId: 10 }] };
        assert.equal(submit.evaluateSelections({ engine: E }, input)[0].valid, false);
        assert.equal(submit.evaluateSelections({ engine: E }, { ...input, unlocked: [B.id] })[0].valid, true);
    });
});

describe('the Department panel', () => {
    const rows = [{ id: 7, subject_id: B.id, reason: '<b>late</b> enrollee' }];
    const data = U.panelData(run([pre(B, A), pre(C, A)], [B.id]), rows);
    test('lists active unlocks and the subjects that can still be unlocked', () => {
        assert.deepEqual(data.active.map((a) => a.code), ['B']);
        assert.deepEqual(data.locked.map((s) => [s.code, s.canUnlock]), [['C', true]]);
    });
    test('typed text is escaped', () => {
        assert.doesNotMatch(U.panelHtml(data), /<b>late/);
        assert.doesNotMatch(U.pill(rows, B.id), /<b>late/);
    });
    test('no label for a subject without an unlock', () => assert.equal(U.pill(rows, A.id), ''));
    test('a failed read unlocks nothing', async () => {
        const broken = { from: () => { throw new Error('no table'); } };
        assert.deepEqual(await U.load(broken, 's', { term: 1, year: 2024 }), []);
    });
});

describe('db/135', () => {
    test('it is drafted, one transaction, with a rollback', () => {
        assert.match(sql, /STATUS: (DRAFTED, NOT APPLIED|APPLIED to the live database)/);
        assert.match(sql, /\nbegin;[\s\S]*\ncommit;/);
        assert.match(read('db/135_rollback.sql'), /drop table if exists public\.prerequisite_override/);
    });
    test('rows can only be read directly; writing goes through the two checked functions', () => {
        assert.match(sql, /enable row level security/);
        assert.doesNotMatch(sql, /create policy[^;]*for (insert|update|delete|all)/i);
        assert.equal(sql.match(/public\.is_department_of_student\((p_student_id|v_row\.student_id)\)/g).length, 2);
    });
    test('a reason is required, and both actions are in the audit log', () => {
        assert.match(sql, /Give a reason of 5 to 300 characters/);
        assert.match(sql, /'GRANT_PREREQUISITE_OVERRIDE'/);
        assert.match(sql, /'REVOKE_PREREQUISITE_OVERRIDE'/);
    });
});

describe('every screen and server function uses the unlocks', () => {
    for (const role of ['student', 'faculty', 'registrar', 'department']) {
        test(role, () => {
            assert.match(read(`features/${role}/${role}dashboard.html`), /enrolment\/unlocks\.js/);
            assert.match(read(`features/${role}/${role}dashboard.js`), /window\.Unlocks/);
        });
    }
    for (const fn of ['assess-student', 'submit-advising-request']) {
        test(fn, () => {
            assert.match(read(`supabase/functions/${fn}/index.ts`), /from\("prerequisite_override"\)/);
            assert.match(read(`supabase/functions/${fn}/core.js`), /unlocked: input\.unlocked \?\? \[\]/);
        });
    }
});
