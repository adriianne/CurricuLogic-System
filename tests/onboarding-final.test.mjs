// onboarding-final.test.mjs
// The tour ends with a "Congratulations, you're set! Enjoy monitoring!" card that is not a numbered step.
//
//   node --test tests/onboarding-final.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const src = read('shared/js/app/onboarding.js');
const adminJs = read('features/admin/admindashboard.js');
const css = read('shared/css/dashboard.css');
const block = adminJs.slice(adminJs.indexOf('const ONBOARDING_STEPS'), adminJs.indexOf('let ONBOARDING_FACTS'));

describe('the closing card', () => {
    test('the Admin tour ends with it, with the wording the owner asked for', () => {
        assert.ok(block.includes('title: \'Congratulations, you\\\'re set!\''));
        assert.ok(block.includes("text: 'Enjoy monitoring!"));
        assert.ok(block.includes("button: 'Start monitoring'"));
        const steps = block.split('\n').filter((l) => l.trim().startsWith('{ view:'));
        assert.ok(steps[steps.length - 1].includes('final: true'), 'it is the last step');
        assert.equal(steps.filter((l) => l.includes('final: true')).length, 1);
    });
    test('the step before it is Profile, and it no longer says that is all', () => {
        assert.ok(block.includes("title: 'Profile', text: 'Your details and your photo.' }"));
    });
    test('it is not counted: the steps say "of 10", not "of 11"', () => {
        assert.ok(src.includes('steps.filter((s) => !s.final).length'));
        assert.ok(src.includes("step.final ? '' : stepLabel(index, numbered)"));
    });
    test('it has its own button label, no counter or dots, a success icon, and a class for the styles', () => {
        assert.ok(src.includes("(step.button || 'Done')"));
        assert.ok(src.includes("q('.ob-foot').hidden = !!step.final"));
        assert.ok(src.includes('class="ob-icon" hidden'));
        assert.ok(src.includes("(step.final ? ' final' : '')"));
        for (const cls of ['.ob-pop.final', '.ob-icon', '@keyframes ob-pop-in']) assert.ok(css.includes(cls), cls);
    });
    test('the icon animation stops for people who asked for less motion', () => {
        assert.ok(css.includes('prefers-reduced-motion: reduce) { .ob-icon { animation: none; } }'));
    });
    test('it has no Skip button (it is the last card) and finishing it marks the tour as seen', () => {
        assert.ok(src.includes("q('.ob-skip').hidden = last;"));
        assert.ok(src.includes("write({ tour: 'done' })"));
    });
});
