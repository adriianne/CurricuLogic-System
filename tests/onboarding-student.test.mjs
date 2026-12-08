// onboarding-student.test.mjs
// The student website's first-visit guide: the tour opens each page, and the Getting started checklist ticks from what the
// page already loaded (the academic record and the student's own requests).
//
//   node --test tests/onboarding-student.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('features/student/studentdashboard.js');
const html = read('features/student/studentdashboard.html');
const status = read('shared/js/enrolment/requeststatus.js');
const block = js.slice(js.indexOf('const ONBOARDING_STEPS'), js.indexOf('let ONBOARDING = null'));
const stepLines = block.split('\n').filter((l) => l.trim().startsWith('{ view:'));
const items = js.slice(js.indexOf('function onboardingItems'), js.indexOf('async function startOnboarding'));

describe('the student tour', () => {
    test('it walks through every page in the menu, in order, then the closing card', () => {
        const views = stepLines.map((l) => /view: '([a-z-]+)'/.exec(l)[1]);
        assert.deepEqual(views, ['dashboard', 'dashboard', 'prospectus', 'record', 'plan', 'myrequests', 'ask-ai', 'profile', 'dashboard']);
        for (const v of ['prospectus', 'record', 'plan', 'myrequests', 'ask-ai', 'profile']) {
            assert.ok(html.includes(`data-view="${v}"`), v);
            assert.ok(html.includes(`id="view-${v}"`), v);
            assert.ok(block.includes(`{ view: '${v}', target: '.side-nav a[data-view="${v}"]'`), v);
        }
    });
    test('the texts describe what a student does here, and name Cura', () => {
        assert.ok(block.includes('This is where you plan your next semester.'));
        assert.ok(block.includes('What you are eligible for is worked out from this list.'));
        assert.ok(block.includes('Each one is checked against your record first.'));
        assert.ok(block.includes("title: 'Ask AI (Cura)'"));
        assert.ok(block.includes('why something is locked'));
    });
    test('it ends with the Congratulations card, which is not a numbered step', () => {
        const last = stepLines[stepLines.length - 1];
        assert.ok(last.includes('final: true'));
        assert.ok(last.includes("title: 'Congratulations, you\\'re set!'"));
        assert.equal(stepLines.filter((l) => l.includes('final: true')).length, 1);
    });
    test('the checklist box sits after the menu and the chat list, before the footer, and the script loads first', () => {
        const nav = html.indexOf('</nav>'), chats = html.indexOf('id="side-chats"'), card = html.indexOf('id="ob-card"'), foot = html.indexOf('class="side-foot"');
        assert.ok(nav < chats && chats < card && card < foot);
        assert.ok(html.indexOf('shared/js/app/onboarding.js') < html.indexOf('<script src="studentdashboard.js">'));
    });
    test('it starts after the page has loaded, in the real page and in the preview, for this account only', () => {
        assert.equal((js.match(/await startOnboarding\(\);/g) ?? []).length, 2);
        assert.ok(js.includes("role: 'student', userId: PREVIEW ? 'preview' : AUTH_UID"));
    });
    test('it uses the shared default for opening a page', () => assert.doesNotMatch(block, /goTo/));
});

describe('the student checklist', () => {
    test('it has four steps, the first always done', () => {
        const ids = [...items.matchAll(/id: '([a-z]+)'/g)].map((m) => m[1]);
        assert.deepEqual(ids, ['password', 'grades', 'plan', 'approved']);
        assert.ok(items.includes("id: 'password', label: 'Choose your own password', done: true"));
    });
    test('each step ticks from what the page already loaded, with no new queries', () => {
        assert.ok(items.includes('done: RECORDS.length > 0'));
        assert.ok(items.includes('mine.some((r) => !RS?.withdrawn(r))'));
        assert.ok(items.includes('mine.some((r) => RS?.finalApproved(r))'));
        assert.doesNotMatch(items, /supabase|await /);
    });
    test('the status helpers it uses exist and mean what the step says', () => {
        assert.match(status, /const withdrawn = /);
        assert.match(status, /const finalApproved = \(r\) => adviserApproved\(r\) && !sentBack\(r\);/);
        const exported = status.split('\n').find((l) => l.startsWith('return {'));
        assert.ok(exported.includes('withdrawn') && exported.includes('finalApproved'));
    });
    test('the Department uploads the grades and the adviser approves the plan, and the student\'s own step has no name', () => {
        const at = (id) => items.split('\n').find((l) => l.includes(`id: '${id}'`));
        assert.ok(at('grades').includes("who: 'Department'"));
        assert.ok(at('approved').includes("who: 'Adviser'"));
        assert.ok(!at('plan').includes('who:'));
    });
    test('each step links to the page where it is done', () => {
        const at = (id) => items.split('\n').find((l) => l.includes(`id: '${id}'`));
        assert.ok(at('grades').includes("go: '#record'"));
        assert.ok(at('plan').includes("go: '#plan'"));
        assert.ok(at('approved').includes("go: '#myrequests'"));
    });
    test('the checklist is redrawn when the student\'s requests arrive', () => {
        const fn = js.slice(js.indexOf('async function loadDashboardRequestSummary'), js.indexOf('let notifsLoaded'));
        assert.ok(fn.includes('ONBOARDING?.refresh();'));
        assert.ok(fn.indexOf('ONBOARDING?.refresh();') < fn.indexOf('if (!requests.length)'));
    });
    test('the lists it reads exist on this page', () => {
        assert.ok(js.includes('let MY_REQUESTS = [];'));
        assert.ok(js.includes('let RECORDS  = [];'));
    });
});
