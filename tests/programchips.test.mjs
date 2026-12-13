// programchips.test.mjs
// The chips above the college cards on the Registrar's Programs page are buttons that filter the cards
// (shared/js/app/programmanager.js): all, only active programmes, only those that need a Dean, only what is inactive,
// plus "Copy list" for the programmes that need a Dean.
//
//   node --test tests/programchips.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PM = require('../shared/js/app/programmanager.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

const colleges = [
    { id: 1, name: 'College of Computer Studies', is_active: true },
    { id: 2, name: 'College of Nursing', is_active: true },
    { id: 3, name: 'College of Criminology', is_active: false },
    { id: 4, name: 'College of Arts', is_active: true },
];
const programs = [
    { id: 1, code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies', is_active: true },
    { id: 2, code: 'ACT', name: 'Associate in Computer Technology', college: 'College of Computer Studies', is_active: true },
    { id: 3, code: 'BSN', name: 'BS Nursing', college: 'College of Nursing', is_active: true },
    { id: 4, code: 'MIT', name: 'Master in Information Technology', college: 'College of Computer Studies', is_active: false },
    { id: 5, code: 'BSCRIM', name: 'BS Criminology', college: 'College of Criminology', is_active: false },
];
const deans = PM.deanMap([{ program_id: 1, dean_name: 'Pedro Reyes' }, { program_id: 2, dean_name: 'Pedro Reyes' }]);
const draw = (chip, extra = {}) => PM.html({ programs, colleges, deans, chip, canToggle: true, editProgram: null, editCollege: null, ...extra });
const cardIds = (h) => [...h.matchAll(/data-pm-card="c-(\d+)"/g)].map((m) => Number(m[1]));
const rowCodes = (h) => [...h.matchAll(/<tr data-program="\d+"[^>]*>\s*<td class="mono"><strong class="pm-code">([A-Z]+)</g)].map((m) => m[1]);

describe('the chips are buttons', () => {
    const h = draw(null);
    test('each one is a real button with data-chip and aria-pressed, and the normal view has the first one pressed', () => {
        for (const kind of ['colleges', 'programs', 'dean', 'inactive']) assert.match(h, new RegExp(`<button type="button" class="pm-chip [^"]*" data-pm="chip" data-chip="${kind}" aria-pressed="(true|false)"`));
        assert.match(h, /data-chip="colleges" aria-pressed="true"/);
        assert.match(h, /data-chip="dean" aria-pressed="false"/);
    });
    test('the counts are the same as before', () => {
        assert.match(h, />3 colleges<\/button>/);
        assert.match(h, />3 programmes<\/button>/);
        assert.match(h, />1 needs a Dean<\/button>/);
        assert.match(h, />2 inactive<\/button>/);
    });
    test('the normal view has no filter line', () => {
        assert.doesNotMatch(h, /pm-filter-note/);
    });
    test('an unknown chip is the normal view', () => {
        assert.deepEqual(cardIds(draw('nonsense')), cardIds(draw(null)));
    });
});

describe('what each chip shows', () => {
    test('active programmes: only colleges with one, and only their active programmes', () => {
        const h = draw('programs');
        assert.deepEqual(cardIds(h), [1, 2]);
        assert.deepEqual(rowCodes(h), ['BSIT', 'ACT', 'BSN']);
        assert.match(h, /Showing 3 active programmes/);
        assert.match(h, /aria-pressed="true"[^>]*>3 programmes</);
    });
    test('need a Dean: only those programmes, with a Copy list button', () => {
        const h = draw('dean');
        assert.deepEqual(cardIds(h), [2]);
        assert.deepEqual(rowCodes(h), ['BSN']);
        assert.match(h, /Showing 1 programme that needs a Dean/);
        assert.match(h, /data-pm="copy-dean"/);
    });
    test('inactive: the inactive college and the inactive programmes, with their college', () => {
        const h = draw('inactive');
        assert.deepEqual(cardIds(h).sort(), [1, 3]);
        assert.deepEqual(rowCodes(h).sort(), ['BSCRIM', 'MIT']);
        assert.match(h, /Showing 2 inactive items/);
        assert.doesNotMatch(h, /data-pm="copy-dean"/);
    });
    test('a filtered view leaves out the add-programme row, but keeps the Show all link', () => {
        for (const chip of ['programs', 'dean', 'inactive']) {
            const h = draw(chip);
            assert.doesNotMatch(h, /data-pm="add-program"/, chip);
            assert.match(h, /data-pm="clear-chip">Show all</, chip);
        }
        assert.match(draw(null), /data-pm="add-program"/);
    });
    test('while a filter is on, the Add a college card and the long Dean note are out of the way', () => {
        for (const chip of ['programs', 'dean', 'inactive']) {
            const h = draw(chip);
            assert.match(h, /data-pm-card="college" hidden/, chip);
            assert.doesNotMatch(h, /pm-dean-note/, chip);
        }
        assert.doesNotMatch(draw(null), /data-pm-card="college" hidden/);
        assert.match(draw(null), /pm-dean-note/);
    });
    test('nothing matches: it says so, instead of showing a blank page', () => {
        const allHaveDeans = PM.deanMap([1, 2, 3].map((id) => ({ program_id: id, dean_name: 'X' })));
        assert.match(draw('dean', { deans: allHaveDeans }), /Nothing here\. Every programme has a Dean\./);
        const noneOff = programs.filter((p) => p.is_active);
        assert.match(PM.html({ programs: noneOff, colleges: colleges.filter((c) => c.is_active), deans, chip: 'inactive', canToggle: true }), /Nothing here\. Nothing is inactive\./);
    });
    test('a pressed chip stays on the screen even when its count has dropped to zero', () => {
        const allHaveDeans = PM.deanMap([1, 2, 3].map((id) => ({ program_id: id, dean_name: 'X' })));
        assert.match(draw('dean', { deans: allHaveDeans }), /data-chip="dean" aria-pressed="true"/);
        assert.doesNotMatch(draw(null, { deans: allHaveDeans }), /data-chip="dean"/);
    });
    test('if the Deans could not be read, "need a Dean" matches nothing rather than everything', () => {
        const h = draw('dean', { deans: null });
        assert.deepEqual(cardIds(h), []);
    });
    test('without the active/inactive buttons (before db/144) the chips still work', () => {
        const h = draw('programs', { canToggle: false });
        assert.deepEqual(rowCodes(h), ['BSIT', 'ACT', 'BSN']);
    });
});

describe('Copy list', () => {
    test('lists the programmes that need a Dean, by college, ready to paste', () => {
        const text = PM.deanListText(programs, colleges, deans);
        assert.match(text, /^Programmes that need a Dean \(1\):\n- BSN - BS Nursing \(College of Nursing\)\n/);
        assert.match(text, /Please create a Department account for each/);
    });
    test('says so when there is nothing to ask for', () => {
        const all = PM.deanMap([1, 2, 3].map((id) => ({ program_id: id, dean_name: 'X' })));
        assert.equal(PM.deanListText(programs, colleges, all), 'Every active programme has a Dean.');
    });
    test('an inactive programme is not asked for', () => {
        assert.doesNotMatch(PM.deanListText(programs, colleges, deans), /MIT|BSCRIM/);
    });
});

describe('the page code', () => {
    const src = read('shared/js/app/programmanager.js');
    test('pressing a chip switches the filter, pressing it again clears it, and focus goes back to the chip', () => {
        assert.match(src, /state\.chip = \(kind === 'colleges' \|\| state\.chip === kind\) \? null : kind;/);
        assert.match(src, /el\.querySelector\('\[data-chip="' \+ \(state\.chip \?\? 'colleges'\) \+ '"\]'\)\?\.focus\(/);
    });
    test('the copy goes to the clipboard, and says if it could not', () => {
        assert.match(src, /navigator\.clipboard\.writeText\(text\)/);
        assert.match(src, /Could not copy\. Select the list and copy it by hand\./);
    });
    test('filtering writes nothing to the database', () => {
        const at = src.indexOf("if (act === 'chip' || act === 'clear-chip')");
        const block = src.slice(at, src.indexOf("if (act === 'toggle-inactive')"));
        assert.doesNotMatch(block, /save\(|\.rpc\(|\.insert\(|\.update\(/);
    });
    test('the chips have a hover, a pressed look and a keyboard focus ring, in dark mode too', () => {
        const css = read('shared/css/dashboard.css');
        assert.match(css, /button\.pm-chip\[aria-pressed="true"\]/);
        assert.match(css, /button\.pm-chip:focus-visible/);
        assert.match(css, /html\[data-theme="dark"\] button\.pm-chip\.plain/);
    });
});
