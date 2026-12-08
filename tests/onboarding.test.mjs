// onboarding.test.mjs
// The first-visit guide for the Administrator: a spotlight tour and a Getting started checklist
// (shared/js/app/onboarding.js, wired into the Admin page).
//
//   node --test tests/onboarding.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OB = require('../shared/js/app/onboarding.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const adminJs = read('features/admin/admindashboard.js');
const adminHtml = read('features/admin/admindashboard.html');
const css = read('shared/css/dashboard.css');

describe('where the explanation card goes', () => {
    const vp = { width: 1200, height: 800 };
    const pop = { width: 336, height: 180 };
    const navItem = { left: 10, top: 200, width: 180, height: 40 };

    test('a sidebar item gets the card on its right, pointing back at it', () => {
        const p = OB.place(navItem, pop, vp);
        assert.equal(p.side, 'right');
        assert.equal(p.left, 10 + 180 + 14);
        assert.ok(p.arrow >= 20 && p.arrow <= pop.height - 20);
    });
    test('a step with no target is centred and has no arrow', () => {
        const p = OB.place(null, pop, vp);
        assert.deepEqual(p, { left: 432, top: 310, side: 'center', arrow: 0 });
    });
    test('with no room on the right it goes below, then left, then above', () => {
        assert.equal(OB.place({ left: 1000, top: 100, width: 150, height: 40 }, pop, vp).side, 'bottom');
        assert.equal(OB.place({ left: 1000, top: 760, width: 150, height: 40 }, pop, { width: 1200, height: 800 }).side, 'left');
        assert.equal(OB.place({ left: 100, top: 760, width: 1090, height: 40 }, pop, { width: 1200, height: 800 }).side, 'top');
    });
    test('the card always stays inside the screen, even on a phone', () => {
        const phone = { width: 390, height: 740 };
        for (const target of [navItem, { left: 330, top: 10, width: 50, height: 40 }, { left: 0, top: 700, width: 390, height: 40 }, null]) {
            const p = OB.place(target, { width: 336, height: 190 }, phone);
            assert.ok(p.left >= 12 && p.left + 336 <= 390 - 12 + 0.5, JSON.stringify(p));
            assert.ok(p.top >= 12 && p.top + 190 <= 740 - 12 + 0.5, JSON.stringify(p));
        }
    });
});

describe('progress and the checklist', () => {
    const items = [
        { id: 'a', label: 'Choose your own password', done: true, go: '#profile' },
        { id: 'b', label: 'Colleges and programmes are added', done: false, go: '#programs', who: 'Registrar' },
        { id: 'c', label: 'Add the <students>', done: false, go: '#accounts' },
    ];
    test('it counts what is done', () => {
        assert.deepEqual(OB.progress(items), { done: 1, total: 3, percent: 33, allDone: false });
        assert.equal(OB.progress(items.map((i) => ({ ...i, done: true }))).allDone, true);
        assert.deepEqual(OB.progress([]), { done: 0, total: 0, percent: 0, allDone: false });
    });
    test('the card shows the count, a bar, each step, who is expected, and a way to take the tour again', () => {
        const out = OB.checklistHtml(items);
        assert.match(out, /1 of 3 done/);
        assert.match(out, /role="progressbar"/);
        assert.match(out, /aria-valuenow="1"/);
        assert.match(out, /<span class="ob-tag">Registrar<\/span>/);
        assert.match(out, /data-ob="tour"/);
        assert.match(out, /data-ob="collapse"/);
        assert.ok(out.includes('data-ob-go="#programs"'));
    });
    test('a finished step shows no "who", and screen readers hear done or to do', () => {
        const out = OB.checklistHtml([{ id: 'x', label: 'Done thing', done: true, go: '#a', who: 'Dean' }]);
        assert.doesNotMatch(out, /ob-tag/);
        assert.match(out, /\(done\)/);
        assert.match(OB.checklistHtml(items), /\(to do\)/);
    });
    test('step names are escaped', () => {
        const out = OB.checklistHtml(items);
        assert.doesNotMatch(out, /<students>/);
        assert.match(out, /Add the &lt;students&gt;/);
    });
    test('when everything is done it says so', () => {
        const out = OB.checklistHtml(items.map((i) => ({ ...i, done: true })));
        assert.match(out, /All set/);
        assert.match(out, /Everything is set up/);
    });
    test('folded away it is one line with the count', () => {
        const out = OB.checklistHtml(items, { collapsed: true });
        assert.match(out, /Getting started/);
        assert.match(out, /1\/3/);
        assert.match(out, /data-ob="expand"/);
        assert.doesNotMatch(out, /ob-list/);
    });
    test('step labels and the saved key', () => {
        assert.equal(OB.stepLabel(1, 10), 'Step 2 of 10');
        assert.equal(OB.storageKey('admin', 'u1'), 'cl-onboarding-admin-u1');
        assert.notEqual(OB.storageKey('admin', 'u1'), OB.storageKey('admin', 'u2'));
    });
});

describe('mount, with a stand-in page', () => {
    function stub() {
        const store = new Map();
        const listeners = {};
        const card = { hidden: true, innerHTML: '', listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
        const win = {
            localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
            addEventListener: (type, fn) => { listeners[type] = fn; },
            setTimeout: (fn) => 0,
            location: { hash: '' },
        };
        const doc = { getElementById: () => null };
        return { store, card, win, doc };
    }
    const base = (s, items) => ({ role: 'admin', userId: 'u1', cardEl: s.card, win: s.win, doc: s.doc, autoStart: false, steps: [{ target: null, title: 't', text: 'x' }], getItems: () => items });

    test('the checklist is drawn into the sidebar card', () => {
        const s = stub();
        OB.mount(base(s, [{ id: 'a', label: 'One', done: false, go: '#x' }]));
        assert.equal(s.card.hidden, false);
        assert.match(s.card.innerHTML, /0 of 1 done/);
    });
    test('with nothing to show the card stays hidden', () => {
        const s = stub();
        OB.mount(base(s, []));
        assert.equal(s.card.hidden, true);
    });
    test('folding it away is remembered for this account only, and unfolding brings it back', () => {
        const s = stub();
        OB.mount(base(s, [{ id: 'a', label: 'One', done: true }]));
        s.card.listeners.click({ target: { closest: (sel) => (sel === '[data-ob-go]' ? null : { dataset: { ob: 'collapse' } }) } });
        assert.match(s.card.innerHTML, /data-ob="expand"/);
        assert.match(s.store.get('cl-onboarding-admin-u1'), /"folded":true/);
        assert.equal(s.store.has('cl-onboarding-admin-u2'), false);
        s.card.listeners.click({ target: { closest: (sel) => (sel === '[data-ob-go]' ? null : { dataset: { ob: 'expand' } }) } });
        assert.match(s.card.innerHTML, /ob-list/);
    });
    test('a step opens its page by changing the address', () => {
        const s = stub();
        OB.mount(base(s, [{ id: 'a', label: 'One', done: false, go: '#programs' }]));
        s.card.listeners.click({ target: { closest: (sel) => (sel === '[data-ob-go]' ? { dataset: { obGo: '#programs' } } : null) } });
        assert.equal(s.win.location.hash, '#programs');
    });
    test('if the browser blocks storage it still works', () => {
        const s = stub();
        s.win.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
        const guide = OB.mount(base(s, [{ id: 'a', label: 'One', done: true }]));
        assert.equal(guide.seen(), false);
        assert.doesNotThrow(() => s.card.listeners.click({ target: { closest: (sel) => (sel === '[data-ob-go]' ? null : { dataset: { ob: 'collapse' } }) } }));
    });
});

describe('the Admin page', () => {
    test('the tour covers every sidebar page, and each target exists in the page', () => {
        const block = adminJs.slice(adminJs.indexOf('const ONBOARDING_STEPS'), adminJs.indexOf('let ONBOARDING_FACTS'));
        const views = [...block.matchAll(/view: '([a-z]+)'/g)].map((m) => m[1]);
        assert.deepEqual(views, ['dashboard', 'dashboard', 'accounts', 'staff', 'students', 'edplist', 'programs', 'backup', 'logs', 'profile', 'dashboard']);
        for (const v of new Set(views)) {
            assert.ok(adminHtml.includes(`data-view="${v}"`), v);
            assert.ok(adminHtml.includes(`id="view-${v}"`), v);
        }
        for (const v of views.filter((x) => x !== 'dashboard')) assert.ok(block.includes(`target: '.side-nav a[data-view="${v}"]'`), v);
        assert.ok(adminHtml.includes('id="ob-card"'));
    });
    test('the Administrator is told the Registrar adds programmes and the Dean publishes curricula, not the Admin', () => {
        assert.ok(adminJs.includes("who: 'Registrar'"));
        assert.ok(adminJs.includes("who: 'Dean'"));
        assert.match(adminJs, /The Registrar\\?'s Office adds and changes them/);
    });
    test('it starts after the page has loaded, in the real page and in the preview', () => {
        assert.equal((adminJs.match(/await startOnboarding\(\);/g) ?? []).length, 2);
        assert.ok(adminJs.includes("userId: PREVIEW ? 'preview' : AUTH_UID"));
    });
    test('the page loads the script, and the sidebar card sits between the menu and the footer', () => {
        assert.ok(adminHtml.includes('shared/js/app/onboarding.js'));
        const nav = adminHtml.indexOf('</nav>'), card = adminHtml.indexOf('id="ob-card"'), foot = adminHtml.indexOf('class="side-foot"');
        assert.ok(nav < card && card < foot);
    });
    test('it asks for the counts it needs, and nothing about people', () => {
        const fn = adminJs.slice(adminJs.indexOf('async function loadOnboardingFacts'), adminJs.indexOf('/* The checklist.'));
        assert.ok(fn.includes("{ count: 'exact', head: true }"));
        assert.doesNotMatch(fn, /email|first_name|last_name|password/);
    });
});

describe('the module', () => {
    const src = read('shared/js/app/onboarding.js');
    test('it sends nothing anywhere and keeps only two things in the browser', () => {
        assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|\.rpc\(|supabase/);
        assert.ok(src.includes('folded'));
        assert.ok(src.includes("tour: 'done'"));
    });
    test('it waits for the forced password change before it starts by itself', () => {
        assert.ok(src.includes("getElementById('force-password-overlay')"));
    });
    test('it can be closed with the keyboard and keeps focus inside', () => {
        assert.ok(src.includes("ev.key === 'Escape'"));
        assert.ok(src.includes("ev.key === 'Tab'"));
        assert.ok(src.includes('aria-modal'));
    });
    test('on a phone it opens the slide-in menu for a menu step, at the same width as the stylesheet', () => {
        assert.equal(OB.PHONE_MAX, 900);
        assert.ok(css.includes('@media (max-width: 900px)'));
        assert.ok(src.includes("closest('.sidebar')"));
    });
    test('the styles exist, follow the theme, and respect reduced motion', () => {
        for (const cls of ['.ob-root', '.ob-spot', '.ob-pop', '.ob-card', '.ob-bar', '.ob-tag', '.ob-mini']) assert.ok(css.includes(cls), cls);
        assert.ok(css.includes('var(--surface'));
        assert.ok(css.includes('prefers-reduced-motion: reduce) { .ob-spot'));
    });
});
