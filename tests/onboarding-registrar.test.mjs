// onboarding-registrar.test.mjs
// The Registrar's first-visit guide: the tour opens each page, and the Getting started checklist ticks from real data.
//
//   node --test tests/onboarding-registrar.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OB = require('../shared/js/app/onboarding.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const js = read('features/registrar/registrardashboard.js');
const html = read('features/registrar/registrardashboard.html');
const mod = read('shared/js/app/onboarding.js');
const block = js.slice(js.indexOf('const ONBOARDING_STEPS'), js.indexOf('let ONBOARDING_FACTS'));
const stepLines = block.split('\n').filter((l) => l.trim().startsWith('{ view:'));

describe('the Registrar tour', () => {
    test('it walks through every page in the Registrar menu, in order, then the closing card', () => {
        const views = stepLines.map((l) => /view: '([a-z]+)'/.exec(l)[1]);
        assert.deepEqual(views, ['dashboard', 'dashboard', 'dashboard', 'advising', 'students', 'prospectus', 'programs', 'profile', 'dashboard']);
        assert.ok(block.includes("{ view: 'dashboard', target: '#term-card', title: 'Academic term'"));
        assert.ok(html.includes('id="term-root"'));
        const menu = [...html.matchAll(/<a href="#([a-z]+)" data-view="([a-z]+)">/g)].map((m) => m[2]);
        for (const v of ['advising', 'students', 'prospectus', 'programs', 'profile']) {
            assert.ok(menu.includes(v), v);
            assert.ok(html.includes(`id="view-${v}"`), v);
            assert.ok(block.includes(`{ view: '${v}', target: '.side-nav a[data-view="${v}"]'`), v);
        }
    });
    test('it is the Registrar\'s office that is welcomed, and Programs says it owns the list', () => {
        assert.ok(block.includes("You are in the Registrar\\'s Office."));
        assert.ok(block.includes('Yours is the office that owns this list.'));
        assert.ok(block.includes('The Administrator then creates the accounts for each programme.'));
    });
    test('Prospectus is described as read-only, with the Dean writing the curricula', () => {
        assert.ok(block.includes("Read-only: the Dean\\'s office writes the curricula."));
    });
    test('it ends with the Congratulations card, which is not a numbered step', () => {
        const last = stepLines[stepLines.length - 1];
        assert.ok(last.includes('final: true'));
        assert.ok(last.includes("title: 'Congratulations, you\\'re set!'"));
        assert.equal(stepLines.filter((l) => l.includes('final: true')).length, 1);
    });
    test('the tour page and the checklist box exist, and the script loads before the page script', () => {
        assert.ok(html.includes('id="ob-card"'));
        const nav = html.indexOf('</nav>'), card = html.indexOf('id="ob-card"'), foot = html.indexOf('class="side-foot"');
        assert.ok(nav < card && card < foot);
        assert.ok(html.indexOf('shared/js/app/onboarding.js') < html.indexOf('registrardashboard.js'));
    });
    test('it starts after the page has loaded, in the real page and in the preview, for this account only', () => {
        assert.equal((js.match(/await startOnboarding\(\);/g) ?? []).length, 2);
        assert.ok(js.includes("role: 'registrar', userId: PREVIEW ? 'preview' : AUTH_UID"));
    });
    test('it uses the shared default for opening a page, so the Registrar page needs no code of its own for that', () => {
        assert.doesNotMatch(block, /goTo/);
        assert.ok(mod.includes('const goTo = opts.goTo || ((view) =>'));
    });
});

describe('the Registrar checklist', () => {
    const fnText = js.slice(js.indexOf('function onboardingItems'), js.indexOf('async function startOnboarding'));
    test('it has six steps, the first always done', () => {
        const ids = [...fnText.matchAll(/id: '([a-z]+)'/g)].map((m) => m[1]);
        assert.deepEqual(ids, ['password', 'programs', 'deans', 'curriculum', 'students', 'grades']);
        assert.ok(fnText.includes("id: 'password', label: 'Choose your own password', done: true"));
    });
    test('steps that other people do carry their name: the Administrator makes the Deans and the students, the Dean publishes', () => {
        assert.ok(fnText.includes("who: 'Administrator' },\n        { id: 'curriculum'"));
        assert.ok(fnText.includes("go: '#prospectus', who: 'Dean'"));
        assert.ok(fnText.includes("go: '#students', who: 'Administrator'"));
    });
    test('the Registrar\'s own steps carry no name: programmes, and grades on file', () => {
        assert.doesNotMatch(fnText.split('\n').find((l) => l.includes("id: 'programs'")), /who:/);
        assert.doesNotMatch(fnText.split('\n').find((l) => l.includes("id: 'grades'")), /who:/);
    });
    test('"Every programme has a Dean" is only ticked when every one of the Registrar\'s programmes has one, and the names could be read', () => {
        assert.ok(fnText.includes('f.deansReadable && f.covered > 0 && f.withDean === f.covered'));
    });
    test('it asks for counts and the Dean list only, and the Dean list comes from the narrow function (db/138)', () => {
        const facts = js.slice(js.indexOf('async function loadOnboardingFacts'), js.indexOf('/* The checklist.'));
        assert.ok(facts.includes("supabase.rpc('program_deans')"));
        assert.ok(facts.includes("{ count: 'exact', head: true }"));
        assert.doesNotMatch(facts, /department_staff|first_name|last_name|email|password/);
    });
    test('the checklist renders with who is expected', () => {
        const out = OB.checklistHtml([
            { id: 'deans', label: 'Every programme has a Dean', done: false, go: '#programs', who: 'Administrator' },
            { id: 'grades', label: 'Grades are on file for students', done: false, go: '#students' },
        ]);
        assert.match(out, /<span class="ob-tag">Administrator<\/span>/);
        assert.equal((out.match(/ob-tag/g) ?? []).length, 1);
    });
});
