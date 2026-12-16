// db/164: any curriculum with subjects can be made active, and only the remarks in use are printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('db/164 drops only the forward-only check', () => {
    const sql = read('db/164_activate_any_year.sql');
    assert.doesNotMatch(sql, /v_year < v_active/);
    for (const re of [/Only Department Staff/, /department_covers_program\(v_program\)/, /v_retired is not null/, /has no subjects/, /v_year > v_current/])
        assert.match(sql, re);
});

test('Make active is offered on every version that is not retired', () => {
    assert.match(read('features/department/departmentdashboard.js'), /!v\.retired_at \? `<button class="btn-small" data-activate=/);
});

test('the remarks list only what is used, and a 2nd-year rule beyond Year 1 is shown', () => {
    assert.match(read('shared/js/curriculum/prospectusgrid.js'), /used\.has\(m\)/);
    assert.match(read('shared/js/curriculum/prospectusgrid.js'), /beyondGate/);
    assert.match(read('shared/js/curriculum/curriculumprint.js'), /used\.has\(m\)/);
});

test('no section is named until a year level is picked', () => {
    assert.match(read('features/department/departmentdashboard.js'), /if \(!Number\(level\) \|\| !letter\) return null;/);
});
