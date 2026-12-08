// onboarding-faculty.test.mjs
// The Faculty adviser's first-visit guide: the tour opens each page, and the Getting started checklist ticks from the numbers
// the page already keeps (student counts and the plans waiting for review).
//
//   node --test tests/onboarding-faculty.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('features/faculty/facultydashboard.js');
const html = read('features/faculty/facultydashboard.html');
const block = js.slice(js.indexOf('const ONBOARDING_STEPS'), js.indexOf('let ONBOARDING = null'));
const stepLines = block.split('\n').filter((l) => l.trim().startsWith('{ view:'));
const items = js.slice(js.indexOf('function onboardingItems'), js.indexOf('async function startOnboarding'));

describe('the Faculty tour', () => {
    test('it walks through every page in the menu, in order, then the closing card', () => {
        const views = stepLines.map((l) => /view: '([a-z]+)'/.exec(l)[1]);
        assert.deepEqual(views, ['dashboard', 'dashboard', 'students', 'requests', 'prospectus', 'profile', 'dashboard']);
        for (const v of ['students', 'requests', 'prospectus', 'profile']) {
            assert.ok(html.includes(`data-view="${v}"`), v);
            assert.ok(html.includes(`id="view-${v}"`), v);
            assert.ok(block.includes(`{ view: '${v}', target: '.side-nav a[data-view="${v}"]'`), v);
        }
    });
    test('the texts describe what an adviser does here', () => {
        assert.ok(block.includes('You are a faculty adviser.'));
        assert.ok(block.includes('Access is logged, so open only records you have an advising reason to see.'));
        assert.ok(block.includes('The system already checked each subject, so you open a request to review it and approve or reject it.'));
        assert.ok(block.includes('a student may still be on an older version'));
    });
    test('it ends with the Congratulations card, which is not a numbered step', () => {
        const last = stepLines[stepLines.length - 1];
        assert.ok(last.includes('final: true'));
        assert.ok(last.includes("title: 'Congratulations, you\\'re set!'"));
        assert.equal(stepLines.filter((l) => l.includes('final: true')).length, 1);
    });
    test('the checklist box sits between the menu and the footer, and the script loads before the page script', () => {
        const nav = html.indexOf('</nav>'), card = html.indexOf('id="ob-card"'), foot = html.indexOf('class="side-foot"');
        assert.ok(nav < card && card < foot);
        assert.ok(html.indexOf('shared/js/app/onboarding.js') < html.indexOf('<script src="facultydashboard.js">'));
    });
    test('it starts after the page has loaded, in the real page and in the preview, for this account only', () => {
        assert.equal((js.match(/await startOnboarding\(\);/g) ?? []).length, 2);
        assert.ok(js.includes("role: 'faculty', userId: PREVIEW ? 'preview' : AUTH_UID"));
    });
    test('it uses the shared default for opening a page', () => assert.doesNotMatch(block, /goTo/));
});

describe('the Faculty checklist', () => {
    test('it has four steps, the first always done', () => {
        const ids = [...items.matchAll(/id: '([a-z]+)'/g)].map((m) => m[1]);
        assert.deepEqual(ids, ['password', 'students', 'grades', 'requests']);
        assert.ok(items.includes("id: 'password', label: 'Choose your own password', done: true"));
    });
    test('each step ticks from numbers the page already keeps, with no new queries', () => {
        assert.ok(items.includes('done: COUNTS.total > 0'));
        assert.ok(items.includes('done: COUNTS.verified > 0'));
        assert.ok(items.includes('done: REQUEST_COUNT === 0 && !REQUEST_FAILED'));
        assert.doesNotMatch(items, /supabase|await /);
    });
    test('a count that could not be read never ticks "no plans waiting"', () => {
        assert.ok(items.includes('!REQUEST_FAILED'));
        assert.ok(items.includes('REQUEST_COUNT === 0'));   // null (not counted yet) is not 0
    });
    test('the Administrator makes the students and the Department uploads the grades, and the adviser\'s own step has no name', () => {
        const lines = items.split('\n').filter((l) => l.includes('{ id:'));
        assert.ok(lines.find((l) => l.includes("id: 'students'")).includes("who: 'Administrator'"));
        assert.ok(lines.find((l) => l.includes("id: 'grades'")).includes("who: 'Department'"));
        assert.ok(!lines.find((l) => l.includes("id: 'requests'")).includes('who:'));
    });
    test('each step links to the page where it is done', () => {
        const at = (id) => items.split('\n').find((l) => l.includes(`id: '${id}'`));
        assert.ok(at('students').includes("go: '#students'"));
        assert.ok(at('grades').includes("go: '#students/verified'"));
        assert.ok(at('requests').includes("go: '#requests'"));
    });
    test('the numbers it reads exist on this page', () => {
        assert.ok(js.includes('let COUNTS = { total: 0, verified: 0 };'));
        assert.ok(js.includes('let REQUEST_COUNT = null;'));
        assert.ok(js.includes('let REQUEST_FAILED = false;'));
    });
});
