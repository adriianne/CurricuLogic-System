// prospectuspopup.test.mjs
// The prospectus table: a prerequisite code shows the subject's name (hover, focus or first tap), and taken / not taken can be told apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('shared/js/curriculum/prospectusgrid.js');
const css = read('shared/css/prospectus.css');

test('a prerequisite code carries the subject name, is reachable by keyboard and keeps a full label', () => {
    assert.match(js, /data-name="\$\{esc\(r\.title\)\}" aria-label="\$\{esc\(r\.code\)\}, \$\{esc\(r\.title\)\}"/);
    assert.match(js, /tabindex="0" role="link"/);
    assert.match(js, /title: byId\.get\(p\.prerequisite_subject_id\)\?\.title/);
});
test('on a phone the first tap shows the name and the second goes to the subject; Enter works too', () => {
    assert.ok(js.includes("matchMedia?.('(hover: none)').matches) { showTip(lk); lk.classList.add('tip'); return; }"));
    assert.match(js, /e\.key === 'Enter' \|\| e\.key === ' '/);
});
test('the name floats above the page on hover, focus and tap, so the table cannot cut it off', () => {
    for (const s of ['.pg-tip', 'position: fixed', '.lk:focus-visible']) assert.ok(css.includes(s), s); assert.match(js, /mouseover[\s\S]*focusin[\s\S]*showTip/);
});
test('credited rows are marked, and a subject not taken yet says so in words', () => {
    assert.match(js, /is-credited/); assert.match(js, /Not taken yet/);
    for (const s of ['tr.is-passed', 'tr.is-credited', 'tr.is-enrolled', '.pg-nt']) assert.ok(css.includes(s), s);
});

test('the Department student page has a Prospectus tab that draws the same grid, with grades, only when opened', () => {
    const html = read('features/department/departmentdashboard.html'), dep = read('features/department/departmentdashboard.js');
    assert.match(html, /data-stu-tab="prospectus"/); assert.match(html, /id="panel-prospectus"[^>]*hidden/); assert.match(html, /id="detail-prospectus-body"/);
    assert.match(dep, /prospectus: 'panel-prospectus'/);
    assert.match(dep, /if \(name === 'prospectus' && STU_VIEW\) renderStudentProspectus/);
    assert.match(dep, /RG \? RG\.attach\(map, records\)/); assert.match(dep, /PG\.render\(supabase, pid, body, statuses/);
    assert.match(dep, /record_source === 'credited'/);
});
