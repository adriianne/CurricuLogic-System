// livefresh.test.mjs
// The "Live" refresh (shared/js/app/livefresh.js) and how the Administrator page uses it, plus the other 10 Dec 2026 changes:
// the reason must be written in words, the Active tag lines up, the Programs numbers are centred.
//
//   node --test tests/livefresh.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const L = require('../shared/js/app/livefresh.js');
const PM = require('../shared/js/app/programmanager.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

describe('the choice and the timing', () => {
    test('5 seconds, 15 seconds or Off; anything else is 5 seconds', () => {
        assert.deepEqual(L.CHOICES, [5, 15, 0]);
        for (const v of [undefined, null, '', 'x', '7', '-1']) assert.equal(L.resolveChoice(v), 5);
        assert.equal(L.resolveChoice('15'), 15);
        assert.equal(L.resolveChoice('0'), 0);
        assert.equal(L.resolveChoice(0), 0);
    });
    test('a heavy reload can ask for a slower floor, and Off stays off', () => {
        assert.equal(L.effectiveSeconds(5, 15), 15);
        assert.equal(L.effectiveSeconds(15, 5), 15);
        assert.equal(L.effectiveSeconds(5, 0), 5);
        assert.equal(L.effectiveSeconds(0, 15), 0);
    });
    test('a round runs only when it is on, awake, not paused, not busy and nothing else is loading', () => {
        const ok = { seconds: 5, paused: false, hidden: false, on: true, busy: false, running: false };
        assert.equal(L.shouldRun(ok), true);
        for (const [k, v] of [['seconds', 0], ['paused', true], ['hidden', true], ['on', false], ['busy', true], ['running', true]]) {
            assert.equal(L.shouldRun({ ...ok, [k]: v }), false, k);
        }
    });
    test('"updated" reads naturally', () => {
        assert.equal(L.agoText(0), 'just now');
        assert.equal(L.agoText(2.9), 'just now');
        assert.equal(L.agoText(12), '12 s ago');
        assert.equal(L.agoText(59), '59 s ago');
        assert.equal(L.agoText(125), '2 min ago');
    });
});

describe('the control', () => {
    const src = read('shared/js/app/livefresh.js');
    test('has a Pause button and the 5 s / 15 s / Off choice, and remembers the choice for the tab only', () => {
        assert.match(src, /class="btn-small live-pause"/);
        assert.match(src, /<option value="5">every 5 s<\/option><option value="15">every 15 s<\/option><option value="0">Off<\/option>/);
        assert.match(src, /sessionStorage/);
        assert.match(src, /catch \(e\)/);
    });
    test('never runs while the browser tab is hidden, and catches up when it comes back', () => {
        assert.match(src, /visibilitychange/);
        assert.match(src, /hidden: hidden\(\)/);
    });
    test('the next round is timed from the end of the last one, and a failure shows and tries again', () => {
        assert.match(src, /running = false;\s*paint\(\);\s*schedule\(\);/);
        assert.match(src, /Could not update\. Trying again\./);
    });
    test('touches no database', () => {
        assert.doesNotMatch(src, /supabase/);
    });
});

describe('the Administrator page', () => {
    const js = read('features/admin/admindashboard.js');
    const html = read('features/admin/admindashboard.html');
    test('loads the module and has a place for the control on System logs and Backup', () => {
        assert.match(html, /<script src="\.\.\/\.\.\/shared\/js\/app\/livefresh\.js"><\/script>/);
        assert.match(html, /id="live-logs"/);
        assert.match(html, /id="live-backup"/);
    });
    test('System logs reloads the open tab quietly: no spinner, nothing wiped, new entries marked', () => {
        assert.equal(js.split('if (body && !LIVE_QUIET) body.innerHTML = logsLoading();').length - 1, 4);
        assert.equal(js.split('if (body) body.innerHTML = logsLoading();').length - 1, 0);
        assert.match(js, /ACT\.fresh = LIVE_QUIET && known\.size \? new Set\(ACT\.rows\.filter\(\(r\) => !known\.has\(r\.id\)\)/);
        assert.match(js, /ACT\.fresh\.has\(r\.id\) \? ' class="row-new"' : ''/);
    });
    test('only the first page of Activity is reloaded, and only users, activity and uploads', () => {
        assert.match(js, /if \(tab === 'activity' && ACT\.page > 0\) return;/);
        assert.match(js, /\['users', 'activity', 'uploads'\]\.includes\(tab\)/);
    });
    test('the account list, the heavy reload, waits at least 15 seconds', () => {
        assert.match(js, /minSeconds: \(\) => \(LOGS\.tab === 'users' \? 15 : 0\)/);
    });
    test('a round is skipped while someone types or chooses in the logs page, but not for the live bar itself', () => {
        assert.match(js, /\/\^\(INPUT\|SELECT\|TEXTAREA\)\$\/\.test\(a\.tagName\) && !!a\.closest\('#view-logs'\) && !a\.closest\('\.live-bar'\)/);
    });
    test('the two Backup history cards reload by themselves, and not while a backup is being made', () => {
        assert.match(js, /tick: async \(\) => \{ if \(!PREVIEW && supabase\) await loadLastBackup\(\); \}/);
        assert.match(js, /isBusy: \(\) => backupRunning/);
    });
    test('the live reload is read-only: it uses the same loaders as opening the page', () => {
        const fn = js.slice(js.indexOf('async function liveLogsTick()'), js.indexOf('function liveLogsBusy()'));
        assert.doesNotMatch(fn, /\.insert\(|\.update\(|\.delete\(|\.rpc\(/);
    });
});

describe('no staff limit is promised anywhere (db/134 removed them)', () => {
    test('the Administrator page no longer says a programme can only have two registrars', () => {
        const js = read('features/admin/admindashboard.js');
        assert.doesNotMatch(js, /two registrars|its two registrars/i);
        assert.match(js, /'A registrar can cover programmes from any college\.'/);
    });
});

describe('the look', () => {
    const css = read('shared/css/dashboard.css');
    test('the Programs numbers (Faculty, Registrar, Department, Students) are centred, headings too', () => {
        assert.match(css, /\.prog-num \{ text-align: center;/);
        assert.doesNotMatch(css, /\.prog-num \{ text-align: right;/);
        assert.match(css, /\.data-table th\.prog-num \{ text-align: center; \}/);
        const js = read('features/admin/admindashboard.js');
        assert.equal((js.match(/<th class="prog-num">/g) || []).length, 4);
    });
    test('the Active / Inactive tag starts at the same place on every programme row', () => {
        assert.match(css, /\.pm-table \.pm-code \{ display: inline-block; min-width: 5\.6rem; \}/);
        assert.match(read('shared/js/app/programmanager.js'), /<strong class="pm-code">/);
    });
    test('on a phone the Programme field stacks under its label and never runs off the screen (it made the Students tab scroll sideways)', () => {
        assert.match(css, /\.prog-filter \.topbar-program \{ max-width: 100%; flex-wrap: wrap; \}/);
        assert.match(css, /\.prog-filter \.topbar-program-field \{ display: inline-block; flex: 1 1 14rem; width: 22rem; min-width: 0; max-width: 100%; \}/);
        assert.match(css, /@media \(max-width: 560px\) \{ \.prog-filter \{ display: block; \}/);
    });
    test('the programme list opens in front of the cards below it, not behind them', () => {
        // Above the cards (which sit at the page level) but under the sticky top bar (z-index 20), so scrolling never slides it over the bar.
        assert.match(css, /\.prog-slot \{ position: relative; z-index: 15; \}/);
        assert.ok(Number(/\.topbar \{[^}]*z-index: (\d+)/.exec(css)[1]) > 15);
        assert.match(css, /\.prog-filter \.pswitch-menu \{ z-index: 60;/);
    });
    test('new entries flash and the dot pulses, and both stand still for people who ask for less motion', () => {
        assert.match(css, /\.data-table tr\.row-new td \{ animation: row-arrive/);
        assert.match(css, /prefers-reduced-motion: reduce\) \{ \.live-bar\.is-live \.live-dot/);
    });
});

describe('the reason is written in words (db/145)', () => {
    test('digits and symbols alone are not a reason', () => {
        for (const bad of ['123', '!!!', '', '  ', 'ab', '1 2 3 a b', '--- 99']) assert.equal(PM.reasonOk(bad), false, bad);
    });
    test('three letters are enough, digits may come with them', () => {
        for (const good of ['abc', 'No longer offered', 'Test 12 of the new feature', 'Ya, wala na', 'ñañ']) assert.equal(PM.reasonOk(good), true, good);
    });
    test('300 characters at most', () => {
        assert.equal(PM.reasonOk('a'.repeat(300)), true);
        assert.equal(PM.reasonOk('a'.repeat(301)), false);
    });
    test('the page refuses before anything is sent, and the database rule is the same', () => {
        const src = read('shared/js/app/programmanager.js');
        assert.match(src, /if \(!reasonOk\(reason\)\) return message\(/);
        const sql = read('db/145_reason_in_words.sql');
        assert.match(sql, /regexp_replace\(v_reason, ''\[\^\[:alpha:\]\]'', '''', ''g''\)\) < 3/);
        assert.match(sql, /db\/145: in words/);
        assert.match(sql, /anchor 1 is not found exactly once/);
        assert.match(read('db/145_rollback.sql'), /replace\(replace\(v_def, v_new1, v_old1\), v_new2, v_old2\)/);
    });
    test('db/145 only changes the two switch functions and does not touch data', () => {
        const sql = read('db/145_reason_in_words.sql');
        assert.doesNotMatch(sql, /\b(insert into|update public|delete from|drop table|alter table)\b/i);
        assert.equal((sql.match(/registrar_set_(program|college)_active/g) || []).length >= 4, true);
    });
});
