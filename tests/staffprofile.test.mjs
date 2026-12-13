// staffprofile.test.mjs
// The richer Profile tab of the four staff pages (shared/js/app/staffprofile.js) and how each page uses it.
//
//   node --test tests/staffprofile.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SP = require('../shared/js/app/staffprofile.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const ROLES = ['admin', 'registrar', 'faculty', 'department'];

describe('the role facts', () => {
    test('every staff role has a label and a list of tasks', () => {
        for (const r of ROLES) {
            assert.ok(SP.ROLES[r].label, r);
            assert.ok(SP.tasksFor(r).length >= 4, r);
        }
    });
    test('every task has an icon, a title, a sentence and a tab to open', () => {
        for (const r of ROLES) for (const t of SP.tasksFor(r)) {
            assert.match(t.go, /^#[a-z]+$/, r + ' ' + t.title);
            assert.match(t.icon, /^fa-/);
            assert.ok(t.title && t.text, r);
        }
    });
    test('every task opens a tab that exists on that page', () => {
        const file = { registrar: 'registrar/registrardashboard', faculty: 'faculty/facultydashboard', department: 'department/departmentdashboard', admin: 'admin/admindashboard' };
        for (const r of ROLES) {
            const html = read(`features/${file[r]}.html`);
            for (const t of SP.tasksFor(r)) {
                const view = t.go.slice(1);
                assert.ok(html.includes(`id="view-${view}"`), `${r}: ${t.go} has no view`);
            }
        }
    });
    test('an unknown role has no tasks', () => {
        assert.deepEqual(SP.tasksFor('nobody'), []);
    });
});

describe('dates', () => {
    test('member since is month and year, and blank for a missing or broken date', () => {
        assert.equal(SP.memberSince('2026-10-02T08:00:00Z'), 'Oct 2026');
        for (const v of [undefined, null, '', 'not a date']) assert.equal(SP.memberSince(v), '');
    });
    test('signed in says today, yesterday or the date', () => {
        const now = new Date(2026, 11, 10, 15, 0, 0);
        assert.equal(SP.signedInText(new Date(2026, 11, 10, 8, 12).toISOString(), now), 'Today, 8:12 AM');
        assert.equal(SP.signedInText(new Date(2026, 11, 9, 16, 30).toISOString(), now), 'Yesterday, 4:30 PM');
        assert.equal(SP.signedInText(new Date(2026, 11, 8, 0, 5).toISOString(), now), 'Dec 8, 2026, 12:05 AM');
        assert.equal(SP.signedInText(new Date(2026, 11, 8, 12, 0).toISOString(), now), 'Dec 8, 2026, 12:00 PM');
        assert.equal(SP.signedInText('', now), '');
    });
});

describe('preferences', () => {
    test('text size: normal, large or extra large; anything else is normal', () => {
        assert.deepEqual(SP.TEXT_SIZES.map((t) => t[0]), ['normal', 'large', 'xlarge']);
        assert.equal(SP.textSizeChoice('large'), 'large');
        for (const v of [undefined, null, '', 'huge', 'LARGE']) assert.equal(SP.textSizeChoice(v), 'normal');
    });
    test('live updates: 5 s, 15 s or Off; anything else is 5 s', () => {
        assert.equal(SP.liveChoice('15'), '15');
        assert.equal(SP.liveChoice(0), '0');
        for (const v of [undefined, null, 'x', '7']) assert.equal(SP.liveChoice(v), '5');
    });
    test('the text size is applied before the first paint, and the CSS reads it', () => {
        assert.match(read('shared/js/app/themeinit.js'), /localStorage\.getItem\('curriculogic-textsize'\)[\s\S]*dataset\.textsize = z/);
        const css = read('shared/css/dashboard.css');
        assert.match(css, /html\[data-textsize="large"\]\s*\{ font-size: 112\.5%; \}/);
        assert.match(css, /html\[data-textsize="xlarge"\]\s*\{ font-size: 125%; \}/);
    });
    test('the live default chosen here is what a live page starts with', () => {
        assert.match(read('shared/js/app/livefresh.js'), /resolveChoice\(read\(\) \?\? readDefault\(\)\)/);
        assert.equal(SP.LIVE_KEY, 'curriculogic.live.default');
    });
});

describe('the programme chips', () => {
    test('sorted by code, one chip per programme, and the college beside it', () => {
        const html = SP.programmeChips([
            { code: 'BSN', name: 'BS Nursing', college: 'College of Nursing' },
            { code: 'ACT', name: 'Assoc', college: 'College of Computer Studies' },
            { code: 'BSN', name: 'BS Nursing', college: 'College of Nursing' },
        ]);
        assert.equal((html.match(/<li class="sp-chip"/g) || []).length, 2);
        assert.ok(html.indexOf('ACT') < html.indexOf('BSN'));
        assert.match(html, /<b>BSN<\/b><span>College of Nursing<\/span>/);
    });
    test('a programme with no code is left out, and nothing breaks with no list', () => {
        assert.equal(SP.programmeChips([{ code: '', name: 'x' }, null, undefined]), '');
        assert.equal(SP.programmeChips(null), '');
    });
    test('names are written safely', () => {
        const html = SP.programmeChips([{ code: 'X<b>', name: '"><img src=x>', college: '<script>' }]);
        assert.doesNotMatch(html, /<img|<script|X<b>/);
    });
});

describe('the module', () => {
    const src = read('shared/js/app/staffprofile.js');
    test('reads nothing from the database and writes nothing', () => {
        assert.doesNotMatch(src, /supabase|\.from\(|\.rpc\(|fetch\(/);
    });
    test('only decorates the header card inside the Profile tab', () => {
        assert.match(src, /querySelector\('#view-profile \.prof-hero, #view-profile \.profile-hero'\)/);
    });
    test('Sign out everywhere asks first and runs only when confirmed', () => {
        assert.match(src, /data-sp-act="ask-signout"/);
        assert.match(src, /data-sp-confirm hidden/);
        assert.match(src, /act === 'signout'\) \{[^}]*cfg\.signOutEverywhere\(\)/);
    });
    test('the live-updates choice is offered to the Administrator only', () => {
        assert.match(src, /role === 'admin'\s*\? '<div class="sp-pref"><span>Live updates/);
    });
    test('the correction note is not shown to the Administrator', () => {
        assert.match(src, /const who = role === 'admin' \|\| role === 'superadmin' \? ''/);
    });
});

describe('the four pages', () => {
    const pages = {
        registrar: ['registrar/registrardashboard', 'registrar'],
        faculty: ['faculty/facultydashboard', 'faculty'],
        department: ['department/departmentdashboard', 'department'],
        admin: ['admin/admindashboard', 'admin'],
    };
    for (const [role, [file]] of Object.entries(pages)) {
        const js = read(`features/${file}.js`);
        const html = read(`features/${file}.html`);
        test(`${role}: loads the module and has a place for the cards at the end of the Profile tab`, () => {
            assert.match(html, /shared\/js\/app\/staffprofile\.js/);
            const at = html.indexOf('id="view-profile"');
            const hostAt = html.indexOf('id="prof-extra"');
            assert.ok(at > 0 && hostAt > at, 'host after the profile view starts');
            assert.equal((html.match(/id="prof-extra"/g) || []).length, 1);
        });
        test(`${role}: starts the profile after the sign-in is known, in the preview too`, () => {
            assert.match(js, new RegExp(`role: '${role}', host: \\$\\('prof-extra'\\)`));
            assert.match(js, /startProfileExtras\(session\.user\);/);
            assert.match(js, /startProfileExtras\(null\);/);
        });
        test(`${role}: draws the cards each time the Profile tab opens`, () => {
            assert.match(js, /if \(name === 'profile'\) PROFILE_EXTRA\?\.render\(\);/);
        });
        test(`${role}: "Sign out everywhere" ends every session, clears this tab and goes to the login page`, () => {
            assert.match(js, /supabase\.auth\.signOut\(\{ scope: 'global' \}\);\s*sessionStorage\.clear\(\);\s*window\.location\.href = LOGIN_PAGE;/);
        });
        test(`${role}: the tour button starts the page's own tour`, () => {
            assert.match(js, /tour: \(\) => ONBOARDING\?\.start\(\),/);
        });
    }
    test('the Registrar, Faculty and Administrator pages have a password form to jump to, the Dean page a button', () => {
        for (const f of ['registrar/registrardashboard', 'faculty/facultydashboard', 'admin/admindashboard']) assert.match(read(`features/${f}.html`), /id="prof-pw-form"/);
        assert.match(read('features/department/departmentdashboard.html'), /id="p-change-password"/);
    });
});

describe('the look', () => {
    const css = read('shared/css/dashboard.css');
    test('the header card has no colour banner (the owner asked for it to go)', () => {
        assert.doesNotMatch(css, /\.sp-hero::before/);
        assert.doesNotMatch(css, /--sp-a|--sp-b/);
    });
    test('the Account details no longer repeat the programme, which has its own card', () => {
        for (const f of ['registrar/registrardashboard', 'faculty/facultydashboard']) {
            const html = read(`features/${f}.html`);
            const profile = html.slice(html.indexOf('id="view-profile"'));
            assert.doesNotMatch(profile, /id="d-program"/, f);
        }
        // the student's Account details no longer repeat programme, year level or curriculum: the "Your programme" card has them
        const stu = read('features/student/studentdashboard.html');
        const stuProfile = stu.slice(stu.indexOf('id="view-profile"'));
        for (const id of ['d-program', 'd-year', 'd-curriculum']) assert.doesNotMatch(stuProfile, new RegExp('id="' + id + '"'), id);
    });
    test('the header card no longer lists the programme codes (BSIT, ACT, ...); the programmes card does', () => {
        for (const f of ['registrar/registrardashboard', 'faculty/facultydashboard']) {
            assert.doesNotMatch(read(`features/${f}.html`), /prof-program-pill/, f);
            assert.doesNotMatch(read(`features/${f}.js`), /prof-program-pill/, f);
        }
    });
    test('the cards stack on a phone and stand still for people who ask for less motion', () => {
        assert.match(css, /@media \(max-width: 820px\) \{ \.sp-grid \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
        assert.match(css, /prefers-reduced-motion: reduce\) \{ \.sp-task \{ transition: none; \} \}/);
    });
});

describe('the student and Super Admin profiles', () => {
    test('the student has tasks that open real tabs, and a "Your programme" card instead of a programmes list', () => {
        const html = read('features/student/studentdashboard.html');
        assert.equal(SP.tasksFor('student').length, 5);
        for (const t of SP.tasksFor('student')) {
            assert.match(t.go, /^#[a-z-]+$/);
            assert.ok(html.includes('id="view-' + t.go.slice(1) + '"'), t.go);
        }
        assert.deepEqual(SP.SECTIONS.student, ['tasks', 'programme', 'security', 'prefs', 'help']);
    });
    test('the Super Admin only gets security, preferences and help', () => {
        assert.deepEqual(SP.SECTIONS.superadmin, ['security', 'prefs', 'help']);
        assert.equal(SP.tasksFor('superadmin').length, 0);
    });
    test('the student card names the programme, college, curriculum and year, with a dash for what is missing', () => {
        const src = read('shared/js/app/staffprofile.js');
        assert.match(src, /row\('Programme', p\.name\) \+ row\('College', p\.college\) \+ row\('Curriculum', p\.curriculum\) \+ row\('Year level', p\.year\)/);
        assert.match(src, /<span class="dim">—<\/span>/);
    });
    test('a page without a password form leaves the password parts out', () => {
        const src = read('shared/js/app/staffprofile.js');
        assert.match(src, /cfg\.noPassword \? '' : '<div class="detail"><dt>Password/);
        assert.match(src, /cfg\.noPassword \? '' : '<button type="button" class="btn-small" data-sp-act="password"/);
    });
    test('the student page starts the profile after sign-in (and in the preview), redraws once the curriculum is known, and signs out everywhere', () => {
        const js = read('features/student/studentdashboard.js');
        assert.match(js, /role: 'student', host: \$\('prof-extra'\)/);
        assert.match(js, /startProfileExtras\(session\.user\);/);
        assert.match(js, /startProfileExtras\(null\);/);
        assert.match(js, /PROFILE_EXTRA\?\.render\(\);\s*\/\/ the curriculum is known now/);
        assert.match(js, /supabase\.auth\.signOut\(\{ scope: 'global' \}\);\s*sessionStorage\.clear\(\);\s*window\.location\.href = LOGIN_PAGE;/);
        assert.match(js, /tour: \(\) => ONBOARDING\?\.start\(\),/);
    });
    test('the student page has the host at the end of the Profile tab and loads the module', () => {
        const html = read('features/student/studentdashboard.html');
        assert.match(html, /shared\/js\/app\/staffprofile\.js/);
        assert.equal((html.match(/id="prof-extra"/g) || []).length, 1);
        assert.ok(html.indexOf('id="prof-extra"') > html.indexOf('id="view-profile"'));
    });
    test('the Super Admin page has a Profile tab in the menu, a view, and the module', () => {
        const html = read('features/superadmin/superadmindashboard.html');
        assert.match(html, /<a href="#profile" data-view="profile">/);
        assert.match(html, /id="view-profile" hidden/);
        assert.match(html, /shared\/js\/app\/staffprofile\.js/);
        assert.equal((html.match(/id="prof-extra"/g) || []).length, 1);
        const js = read('features/superadmin/superadmindashboard.js');
        assert.match(js, /profile: 'Profile'/);
        assert.match(js, /role: 'superadmin', host: \$\('prof-extra'\), noPassword: true/);
        assert.match(js, /if \(view === 'profile'\) PROFILE_EXTRA\?\.render\(\);/);
        assert.match(js, /startProfileExtras\(session\.user\);/);
        assert.match(js, /startProfileExtras\(null\);/);
    });
    test('the Super Admin page asks for no more than before: still the same Content-Security-Policy and no new write', () => {
        const html = read('features/superadmin/superadmindashboard.html');
        assert.match(html, /script-src 'self' https:\/\/cdn\.jsdelivr\.net;/);
        const js = read('features/superadmin/superadmindashboard.js');
        const added = js.slice(js.indexOf('let PROFILE_USER'), js.indexOf('/* three pages'));
        assert.doesNotMatch(added, /\.insert\(|\.update\(|\.delete\(|\.rpc\(|updateUser/);
    });
});
