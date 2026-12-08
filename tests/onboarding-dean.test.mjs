// onboarding-dean.test.mjs
// The Dean's (Department) first-visit guide: the tour opens each page, and the Getting started checklist ticks from the
// numbers the page already keeps for the programme being worked on.
//
//   node --test tests/onboarding-dean.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('features/department/departmentdashboard.js');
const html = read('features/department/departmentdashboard.html');
const block = js.slice(js.indexOf('const ONBOARDING_STEPS'), js.indexOf('let ONBOARDING = null'));
const stepLines = block.split('\n').filter((l) => l.trim().startsWith('{ view:'));
const items = js.slice(js.indexOf('function onboardingItems'), js.indexOf('async function startOnboarding'));

describe('the Dean tour', () => {
    test('it walks through every page in the menu, in order, then the closing card', () => {
        const views = stepLines.map((l) => /view: '([a-z]+)'/.exec(l)[1]);
        assert.deepEqual(views, ['dashboard', 'dashboard', 'prospectus', 'curriculum', 'schedule', 'offsem', 'students', 'reports', 'grades', 'profile', 'dashboard']);
        for (const v of ['prospectus', 'curriculum', 'schedule', 'offsem', 'students', 'reports', 'grades', 'profile']) {
            assert.ok(html.includes(`data-view="${v}"`), v);
            assert.ok(html.includes(`id="view-${v}"`), v);
            assert.ok(block.includes(`{ view: '${v}', target: '.side-nav a[data-view="${v}"]'`), v);
        }
    });
    test('the Subject page is not in the tour: it has no menu item of its own (it is opened from Curriculum)', () => {
        assert.ok(html.includes('data-view="subject" hidden'));
        assert.ok(!block.includes("view: 'subject'"));
    });
    test('the texts describe what the Dean really does here', () => {
        assert.ok(block.includes('Publish, retire or restore a version here.'));
        assert.ok(block.includes('the conditions a student must meet before taking it'));
        assert.ok(block.includes('The term is set by the Registrar\\\'s Office.'));
        assert.ok(block.includes('Post a section of a subject from another semester in the current term'));
        assert.ok(block.includes('unlock a subject for them despite its prerequisite'));
        assert.ok(block.includes('checked against the student directory and the curriculum before anything is saved'));
    });
    test('it ends with the Congratulations card, which is not a numbered step', () => {
        const last = stepLines[stepLines.length - 1];
        assert.ok(last.includes('final: true'));
        assert.ok(last.includes("title: 'Congratulations, you\\'re set!'"));
        assert.equal(stepLines.filter((l) => l.includes('final: true')).length, 1);
    });
    test('the checklist box exists between the menu and the footer, and the script loads before the page script', () => {
        const nav = html.indexOf('</nav>'), card = html.indexOf('id="ob-card"'), foot = html.indexOf('class="side-foot"');
        assert.ok(nav < card && card < foot);
        assert.ok(html.indexOf('shared/js/app/onboarding.js') < html.indexOf('<script src="departmentdashboard.js">'));
    });
    test('it starts after the page has loaded, in the real page and in the preview, for this account only', () => {
        assert.equal((js.match(/await startOnboarding\(\);/g) ?? []).length, 2);
        assert.ok(js.includes("role: 'department', userId: PREVIEW ? 'preview' : AUTH_UID"));
    });
    test('it uses the shared default for opening a page', () => assert.doesNotMatch(block, /goTo/));
});

describe('the Dean checklist', () => {
    test('it has five steps, the first always done', () => {
        const ids = [...items.matchAll(/id: '([a-z]+)'/g)].map((m) => m[1]);
        assert.deepEqual(ids, ['password', 'curriculum', 'schedule', 'students', 'grades']);
        assert.ok(items.includes("id: 'password', label: 'Choose your own password', done: true"));
    });
    test('each step ticks from the numbers the page already keeps (READY), with no new queries', () => {
        assert.ok(items.includes('done: !!READY.prospectus && READY.subjects > 0'));
        assert.ok(items.includes('done: READY.offerings > 0'));
        assert.ok(items.includes('done: READY.students > 0'));
        assert.ok(items.includes('done: READY.gradeFiles > 0'));
        assert.doesNotMatch(items, /supabase|await /);
    });
    test('only the student step shows another person: the Administrator makes the accounts', () => {
        const lines = items.split('\n').filter((l) => l.includes('{ id:'));
        const withWho = lines.filter((l) => l.includes('who:'));
        assert.equal(withWho.length, 1);
        assert.ok(withWho[0].includes("id: 'students'") && withWho[0].includes("who: 'Administrator'"));
    });
    test('each step links to the page where it is done', () => {
        for (const [id, go] of [['curriculum', '#prospectus'], ['schedule', '#schedule'], ['students', '#students'], ['grades', '#grades']]) {
            assert.ok(items.split('\n').find((l) => l.includes(`id: '${id}'`)).includes(`go: '${go}'`), id);
        }
    });
    test('the numbers are read again when the page changes, so a published schedule ticks the step', () => {
        assert.ok(js.includes("window.addEventListener('hashchange', async () => { try { await loadReadiness(); }"));
    });
    test('READY has the fields the checklist uses', () => {
        const ready = js.slice(js.indexOf('let READY = {'), js.indexOf('};', js.indexOf('let READY = {')));
        for (const f of ['prospectus', 'subjects', 'students', 'offerings', 'gradeFiles']) assert.ok(ready.includes(f + ':'), f);
    });
});
