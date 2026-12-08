// onboarding-pages.test.mjs
// The tour opens each page as it explains it, and spotlights the page's main area (option 1).
//
//   node --test tests/onboarding-pages.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OB = require('../shared/js/app/onboarding.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const src = read('shared/js/app/onboarding.js');
const adminJs = read('features/admin/admindashboard.js');
const css = read('shared/css/dashboard.css');

describe('a whole page area', () => {
    const desktop = { width: 1568, height: 764 };
    const area = { left: 196, top: 72, width: 1372, height: 692 };   // the page next to the sidebar, as seen
    const pop = { width: 336, height: 200 };

    test('the card sits inside it, top-right, on a computer', () => {
        const p = OB.place(area, pop, desktop);
        assert.equal(p.side, 'inside');
        assert.equal(p.arrow, 0);
        assert.equal(p.left, 196 + 1372 - 336 - 24);
        assert.equal(p.top, 72 + 24);
    });
    test('on a phone it sits along the bottom, centred, so the page above stays visible', () => {
        const phone = { width: 390, height: 740 };
        const p = OB.place({ left: 0, top: 56, width: 390, height: 684 }, { width: 336, height: 200 }, phone);
        assert.equal(p.side, 'inside');
        assert.equal(p.left, 27);
        assert.equal(p.top, 740 - 200 - 16);
    });
    test('a small target (a menu item) still gets an arrow card beside it', () => {
        assert.equal(OB.place({ left: 10, top: 200, width: 180, height: 40 }, pop, desktop).side, 'right');
    });
    test('the card never leaves the screen', () => {
        for (const vp of [desktop, { width: 390, height: 740 }, { width: 900, height: 600 }]) {
            const p = OB.place({ left: 0, top: 0, width: vp.width, height: vp.height }, pop, vp);
            assert.ok(p.left >= 12 && p.left + 336 <= vp.width, JSON.stringify([vp, p]));
            assert.ok(p.top >= 12 && p.top + 200 <= vp.height, JSON.stringify([vp, p]));
        }
    });
});

describe('only the visible part is lit', () => {
    const vp = { width: 1000, height: 700 };
    test('a tall page area is cut at the bottom of the window', () => {
        assert.deepEqual(OB.clipRect({ left: 200, top: 70, width: 800, height: 3000 }, vp), { left: 200, top: 70, width: 800, height: 630 });
    });
    test('a box scrolled partly off the top or the left is cut there too', () => {
        assert.deepEqual(OB.clipRect({ left: -20, top: -50, width: 300, height: 200 }, vp), { left: 0, top: 0, width: 280, height: 150 });
    });
    test('a box wholly off screen has no size', () => {
        const r = OB.clipRect({ left: 0, top: 800, width: 300, height: 100 }, vp);
        assert.equal(r.height, 0);
    });
});

describe('opening the pages', () => {
    test('a step with a view opens it first, once, and waits for the page before measuring', () => {
        assert.ok(src.includes('if (step.view && step.view !== shownView)'));
        assert.ok(src.includes('await goTo(step.view)'));
        assert.ok(src.includes('shownView = step.view; navigated = true;'));
        assert.ok(src.indexOf('await goTo(step.view)') < src.indexOf('doc.querySelector(step.target)'));
    });
    test('a window resize does not open the page again', () => assert.ok(src.includes('step.view !== shownView')));
    test('when the tour ends, or is skipped, the person lands on the home page (only if the tour moved them)', () => {
        assert.ok(src.includes('if (navigated) { try { goTo(homeView); }'));
        assert.ok(src.includes("const homeView = opts.homeView || 'dashboard';"));
        assert.ok(adminJs.includes("goTo: onboardingGoTo, homeView: 'dashboard'"));
    });
    test('the Admin page opens a view by its address, without adding browser history, and scrolls to the top', () => {
        const fn = adminJs.slice(adminJs.indexOf('function onboardingGoTo'), adminJs.indexOf('async function startOnboarding'));
        assert.ok(fn.includes("window.location.replace('#' + view)"));
        assert.ok(fn.includes('window.scrollTo(0, 0)'));
        assert.doesNotMatch(fn, /location\.hash\s*=/);
    });
    test('a failed page change does not stop the tour', () => {
        assert.ok(src.includes('catch { /* the page stays where it was */ }'));
    });
    test('the pointer arrow is hidden for the inside card', () => assert.ok(css.includes('.ob-pop.side-inside .ob-arrow { display: none; }')));
});

describe('the sidebar item stays lit while its page opens behind (the look the owner prefers)', () => {
    test('the Admin steps point at the sidebar items, and each also opens its page', () => {
        const block = adminJs.slice(adminJs.indexOf('const ONBOARDING_STEPS'), adminJs.indexOf('let ONBOARDING_FACTS'));
        for (const v of ['accounts', 'staff', 'students', 'edplist', 'programs', 'backup', 'logs', 'profile']) {
            assert.ok(block.includes(`{ view: '${v}', target: '.side-nav a[data-view="${v}"]'`), v);
        }
        assert.ok(!block.includes("target: '#view-"));
    });
    test('while a real page is open behind, the dimming is lighter so it can be read', () => {
        assert.ok(src.includes("root.classList.toggle('live', !!(rect && step.view))"));
        assert.ok(css.includes('.ob-root.live .ob-spot { box-shadow: 0 0 0 100vmax rgba(10, 12, 20, 0.4); }'));
    });
});
