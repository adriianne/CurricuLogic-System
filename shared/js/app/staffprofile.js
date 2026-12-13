// staffprofile.js
//
// The richer Profile tab of every role's page (Administrator, Registrar, Dean, Faculty, Student, Super Admin). Each page already draws its own photo,
// name and account details; this file adds, in the same way for all four:
//
//   1. a line on the header card with the role, "Member since" and "Signed in"
//   2. "What you can do": the role's main tasks as buttons that open the right tab
//   3. "Your programmes and colleges" (the Administrator: every programme in the system)
//   4. "Security": the sign-in, a button to the password form, and "Sign out everywhere"
//   5. "Preferences": light or dark, text size (and how often live pages update, for the Administrator)
//   6. "Help": take the tour again, privacy notice, who to ask for a correction
//
//   const profile = CurriculogicProfile.mount({
//       role: 'registrar', host: document.getElementById('prof-extra'),
//       getUser: () => session.user,                 // the sign-in (created_at, last_sign_in_at)
//       getProgrammes: () => [{ code, name, college }],
//       tour: () => ONBOARDING?.start(),             // optional
//       signOutEverywhere: async () => { ... },      // optional: the page signs out and goes to the login page
//       openPassword: () => { ... },                 // optional: the page's own way to the password form
//   });
//   profile.render();                               // call it each time the Profile tab opens
//
// It reads nothing from the database and writes nothing: the page hands it what it already knows. Text and colour choices are
// remembered in this browser only.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(root);
    else root.CurriculogicProfile = factory(root);
}(typeof self !== 'undefined' ? self : this, function (root) {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- the role facts (pure, tested without a browser) ---------- */

const ROLES = {
    admin:      { label: 'System Administrator', icon: 'fa-shield-halved' },
    student:    { label: 'Student',              icon: 'fa-user-graduate' },
    superadmin: { label: 'Super Admin',          icon: 'fa-user-shield' },
    registrar:  { label: 'Registrar Staff',      icon: 'fa-stamp' },
    faculty:    { label: 'Faculty Adviser',      icon: 'fa-user-graduate' },
    department: { label: 'Department Staff',     icon: 'fa-building-columns' },
};

/* Each task opens a tab of the same page (the hash is what that page's own menu uses). */
const TASKS = {
    registrar: [
        { go: '#advising',   icon: 'fa-clipboard-check', title: 'Approve plans',    text: 'Plans the Faculty approved, waiting for you.' },
        { go: '#students',   icon: 'fa-user-graduate',   title: 'Students',         text: 'Search a student and open their record.' },
        { go: '#programs',   icon: 'fa-sitemap',         title: 'Programs',         text: 'Add, rename, or make a college or programme active or inactive.' },
        { go: '#prospectus', icon: 'fa-book-open',       title: 'Prospectus',       text: 'Read the curriculum a record is checked against.' },
        { go: '#dashboard',  icon: 'fa-calendar-days',   title: 'Academic term',    text: 'Change the current term, on the Dashboard.' },
    ],
    faculty: [
        { go: '#requests',   icon: 'fa-inbox',           title: 'Advising requests', text: 'Plans your students sent you to approve.' },
        { go: '#students',   icon: 'fa-user-graduate',   title: 'Students',          text: 'Your advisees and their records.' },
        { go: '#prospectus', icon: 'fa-book-open',       title: 'Prospectus',        text: 'The curriculum your students follow.' },
        { go: '#dashboard',  icon: 'fa-gauge',           title: 'Dashboard',         text: 'Your queue at a glance.' },
    ],
    department: [
        { go: '#curriculum', icon: 'fa-list-check',      title: 'Curriculum',        text: 'Write, check and publish the curriculum.' },
        { go: '#schedule',   icon: 'fa-table-cells',     title: 'Schedule',          text: 'Build the schedule for each section.' },
        { go: '#offsem',     icon: 'fa-calendar-plus',   title: 'Off-semester sections', text: 'Open sections outside the regular term.' },
        { go: '#students',   icon: 'fa-user-graduate',   title: 'Students',          text: 'Your programme\'s students and their records.' },
        { go: '#grades',     icon: 'fa-file-arrow-up',   title: 'Grade upload',      text: 'Upload a grade file for a section.' },
        { go: '#reports',    icon: 'fa-chart-column',    title: 'Reports',           text: 'Progress and demand reports.' },
    ],
    student: [
        { go: '#plan',       icon: 'fa-list-check',     title: 'Build your plan',   text: 'Pick the subjects for next term and send them to your adviser.' },
        { go: '#prospectus', icon: 'fa-book-open',      title: 'My prospectus',     text: 'Every subject in your curriculum, with your status on each.' },
        { go: '#record',     icon: 'fa-clipboard-user', title: 'Academic record',   text: 'The subjects you have taken and your grades.' },
        { go: '#myrequests', icon: 'fa-inbox',          title: 'My requests',       text: 'Every plan you sent and where it stands.' },
        { go: '#ask-ai',     icon: 'fa-comments',       title: 'Ask Cura',          text: 'Ask about your subjects, schedules, or why something is locked.' },
    ],
    admin: [
        { go: '#accounts',   icon: 'fa-user-plus',       title: 'Create account',    text: 'One account at a time, or from a file.' },
        { go: '#staff',      icon: 'fa-users-gear',      title: 'Staff management',  text: 'Every Registrar, Dean and Faculty account.' },
        { go: '#students',   icon: 'fa-user-graduate',   title: 'Students',          text: 'Every student account and its status.' },
        { go: '#edplist',    icon: 'fa-clipboard-list',  title: 'EDP student list',  text: 'The students the EDP office expects.' },
        { go: '#backup',     icon: 'fa-floppy-disk',     title: 'Backup',            text: 'Save a copy of the data, and check a file.' },
        { go: '#logs',       icon: 'fa-wave-square',     title: 'System logs',       text: 'Who did what and when, live.' },
    ],
};

const tasksFor = (role) => (TASKS[role] ?? []).slice();

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function validDate(iso) { const d = new Date(iso); return iso && !Number.isNaN(d.getTime()) ? d : null; }

/* "Oct 2026", or "" when there is no date. */
function memberSince(iso) {
    const d = validDate(iso);
    return d ? MONTHS[d.getMonth()] + ' ' + d.getFullYear() : '';
}

/* "Today, 8:12 AM", "Yesterday, 4:30 PM" or "Dec 8, 2026, 9:05 AM"; "" when there is no date. */
function signedInText(iso, now = new Date()) {
    const d = validDate(iso);
    if (!d) return '';
    const time = (() => { const h = d.getHours(); const m = String(d.getMinutes()).padStart(2, '0'); return (h % 12 || 12) + ':' + m + ' ' + (h < 12 ? 'AM' : 'PM'); })();
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return 'Today, ' + time;
    if (diff === 1) return 'Yesterday, ' + time;
    return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear() + ', ' + time;
}

const TEXT_SIZES = [['normal', 'Normal'], ['large', 'Large'], ['xlarge', 'Extra large']];
const TEXT_KEY = 'curriculogic-textsize';
const textSizeChoice = (stored) => (TEXT_SIZES.some((t) => t[0] === stored) ? stored : 'normal');

const LIVE_CHOICES = [['5', 'Every 5 seconds'], ['15', 'Every 15 seconds'], ['0', 'Off']];
const LIVE_KEY = 'curriculogic.live.default';
const liveChoice = (stored) => (LIVE_CHOICES.some((t) => t[0] === String(stored)) ? String(stored) : '5');

/* The programmes as chips. Sorted by code, with duplicates (the same programme twice) left out. */
function programmeChips(list) {
    const seen = new Set();
    return (list ?? []).filter((p) => p && p.code && !seen.has(p.code) && seen.add(p.code))
        .sort((a, b) => String(a.code).localeCompare(String(b.code)))
        .map((p) => '<li class="sp-chip" title="' + esc(p.name || p.code) + '"><b>' + esc(p.code) + '</b>' + (p.college ? '<span>' + esc(p.college) + '</span>' : '') + '</li>').join('');
}

/* ---------- the page ---------- */

/* Which cards a role gets, in order. The Super Admin only manages Administrators, so it has no tasks or programmes card. */
const SECTIONS = { student: ['tasks', 'programme', 'security', 'prefs', 'help'], superadmin: ['security', 'prefs', 'help'] };
const DEFAULT_SECTIONS = ['tasks', 'programme', 'security', 'prefs', 'help'];

function create(cfg) {
    const doc = (cfg.host && cfg.host.ownerDocument) || (root.document ?? null);
    const role = ROLES[cfg.role] ? cfg.role : 'registrar';
    const store = { get(k) { try { return root.localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { root.localStorage.setItem(k, v); } catch (e) { /* private window: for this page only */ } } };

    function decorateHero() {
        if (!doc) return;
        // Only the header card of the Profile tab (another page view may have a card with the same class).
        const hero = doc.querySelector('#view-profile .prof-hero, #view-profile .profile-hero');
        if (!hero) return;
        hero.classList.add('sp-hero', 'sp-' + role);
        hero.querySelectorAll('.sp-meta').forEach((n) => n.remove());
        const user = (typeof cfg.getUser === 'function' ? cfg.getUser() : null) || {};
        const since = memberSince(user.created_at);
        const last = signedInText(user.last_sign_in_at);
        const bits = [
            '<span><i class="fa-solid ' + ROLES[role].icon + '" aria-hidden="true"></i> ' + esc(ROLES[role].label) + '</span>',
            since ? '<span><i class="fa-regular fa-calendar" aria-hidden="true"></i> Member since ' + esc(since) + '</span>' : '',
            last ? '<span><i class="fa-regular fa-clock" aria-hidden="true"></i> Signed in ' + esc(last) + '</span>' : '',
        ].filter(Boolean).join('');
        const meta = doc.createElement('div');
        meta.className = 'sp-meta';
        meta.innerHTML = bits;
        (hero.querySelector('.profile-hero-inner') || hero).appendChild(meta);
    }

    function tasksCard() {
        const items = tasksFor(role).map((t) =>
            '<a class="sp-task" href="' + esc(t.go) + '"><i class="fa-solid ' + esc(t.icon) + '" aria-hidden="true"></i>'
            + '<span><strong>' + esc(t.title) + '</strong><small>' + esc(t.text) + '</small></span>'
            + '<i class="fa-solid fa-chevron-right sp-go" aria-hidden="true"></i></a>').join('');
        return '<section class="card sp-card" data-sp="tasks"><div class="card-head"><span class="card-title">What you can do</span></div>'
            + '<div class="card-body"><div class="sp-tasks">' + items + '</div></div></section>';
    }

    function studentProgrammeCard() {
        const p = (typeof cfg.getStudentProgramme === 'function' ? cfg.getStudentProgramme() : null) || {};
        const row = (k, v) => '<div class="detail"><dt>' + k + '</dt><dd>' + (v ? esc(v) : '<span class="dim">—</span>') + '</dd></div>';
        return '<section class="card sp-card" data-sp="programmes"><div class="card-head"><span class="card-title">Your programme</span></div><div class="card-body"><dl>'
            + row('Programme', p.name) + row('College', p.college) + row('Curriculum', p.curriculum) + row('Year level', p.year)
            + '</dl><p class="prof-note">Your subjects are checked against this curriculum.</p></div></section>';
    }

    function programmesCard() {
        if (role === 'student') return studentProgrammeCard();
        const list = typeof cfg.getProgrammes === 'function' ? cfg.getProgrammes() : [];
        const chips = programmeChips(list);
        const n = new Set((list ?? []).map((p) => p && p.code).filter(Boolean)).size;
        const title = role === 'admin' ? 'Programmes in the system' : 'Your programmes and colleges';
        const note = role === 'admin' ? 'View only here. The Registrar\'s Office adds and changes them.'
            : 'These decide which students and requests you see.';
        const empty = role === 'admin' ? 'No programme has been added yet.' : 'No programme is assigned to you yet. Ask the System Administrator.';
        return '<section class="card sp-card" data-sp="programmes"><div class="card-head"><span class="card-title">' + esc(title) + '</span>'
            + '<span class="card-note">' + (n ? n + (n === 1 ? ' programme' : ' programmes') : '') + '</span></div>'
            + '<div class="card-body">' + (chips ? '<ul class="sp-chips">' + chips + '</ul>' : '<p class="dim">' + esc(empty) + '</p>')
            + '<p class="prof-note">' + esc(note) + '</p></div></section>';
    }

    function securityCard() {
        const user = (typeof cfg.getUser === 'function' ? cfg.getUser() : null) || {};
        const last = signedInText(user.last_sign_in_at);
        return '<section class="card sp-card" data-sp="security"><div class="card-head"><span class="card-title">Security</span></div><div class="card-body">'
            + '<dl><div class="detail"><dt>Signed in</dt><dd>' + (last ? esc(last) : '<span class="dim">unknown</span>') + '</dd></div>'
            + (cfg.noPassword ? '' : '<div class="detail"><dt>Password</dt><dd>At least 8 characters, with a letter, a number and a special character.</dd></div>') + '</dl>'
            + '<div class="sp-actions">' + (cfg.noPassword ? '' : '<button type="button" class="btn-small" data-sp-act="password"><i class="fa-solid fa-lock" aria-hidden="true"></i> Change password</button>')
            + (typeof cfg.signOutEverywhere === 'function' ? '<button type="button" class="btn-small sp-danger" data-sp-act="ask-signout"><i class="fa-solid fa-arrow-right-from-bracket" aria-hidden="true"></i> Sign out everywhere</button>' : '') + '</div>'
            + '<div class="sp-confirm" data-sp-confirm hidden role="alertdialog" aria-label="Sign out everywhere">'
            + '<p>This signs you out of CurricuLogic on <strong>every</strong> device and browser, including this one. Use it if you left a computer signed in.</p>'
            + '<button type="button" class="btn-small sp-danger" data-sp-act="signout">Sign out everywhere</button> <button type="button" class="btn-link" data-sp-act="cancel-signout">Cancel</button></div>'
            + '<p class="prof-note">Never share your password. Staff of CurricuLogic will never ask for it.</p></div></section>';
    }

    function preferencesCard() {
        const theme = doc && doc.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
        const size = textSizeChoice(store.get(TEXT_KEY));
        const seg = (name, pairs, current) => '<div class="sp-seg" role="group" aria-label="' + esc(name) + '">'
            + pairs.map((p) => '<button type="button" data-sp-pref="' + esc(name) + '" data-value="' + esc(p[0]) + '" aria-pressed="' + (p[0] === current) + '">' + esc(p[1]) + '</button>').join('') + '</div>';
        const live = role === 'admin'
            ? '<div class="sp-pref"><span>Live updates</span>' + seg('live', LIVE_CHOICES, liveChoice(store.get(LIVE_KEY))) + '<small>How often System logs and Backup update by themselves. Applies the next time a page opens.</small></div>' : '';
        return '<section class="card sp-card" data-sp="prefs"><div class="card-head"><span class="card-title">Preferences</span><span class="card-note">Kept in this browser</span></div><div class="card-body">'
            + '<div class="sp-pref"><span>Appearance</span>' + seg('theme', [['light', 'Light'], ['dark', 'Dark']], theme) + '</div>'
            + '<div class="sp-pref"><span>Text size</span>' + seg('textsize', TEXT_SIZES, size) + '<small>Makes the writing on every page larger.</small></div>'
            + live + '</div></section>';
    }

    function helpCard() {
        const who = role === 'admin' || role === 'superadmin' ? ''
            : role === 'student' ? '<p class="prof-note">Something in your details is wrong? Name, student ID and programme are held in the school\'s records. Contact the Registrar\'s Office to correct them.</p>'
            : '<p class="prof-note">Something in your details is wrong? Name, email and ID are held in the school\'s records. Contact the System Administrator to correct them.</p>';
        return '<section class="card sp-card" data-sp="help"><div class="card-head"><span class="card-title">Help</span></div><div class="card-body">'
            + '<div class="sp-actions">' + (typeof cfg.tour === 'function' ? '<button type="button" class="btn-small" data-sp-act="tour"><i class="fa-solid fa-compass" aria-hidden="true"></i> Take the tour again</button>' : '')
            + '<a class="btn-small" href="../auth/html/privacynotice.html"><i class="fa-solid fa-shield" aria-hidden="true"></i> Privacy notice</a></div>' + who + '</div></section>';
    }

    function render() {
        if (!cfg.host) return;
        decorateHero();
        const cards = { tasks: tasksCard, programme: programmesCard, security: securityCard, prefs: preferencesCard, help: helpCard };
        cfg.host.innerHTML = '<div class="sp-grid">' + (SECTIONS[role] ?? DEFAULT_SECTIONS).map((k) => cards[k]()).join('') + '</div>';
    }

    function applyTheme(want) {
        if (!doc || doc.documentElement.dataset.theme === want) return;
        const btn = doc.getElementById('theme-toggle');
        if (btn) btn.click();
        else doc.documentElement.dataset.theme = want;
    }

    function onClick(ev) {
        const pref = ev.target.closest('[data-sp-pref]');
        if (pref) {
            const kind = pref.dataset.spPref;
            const value = pref.dataset.value;
            if (kind === 'theme') applyTheme(value);
            if (kind === 'textsize') { store.set(TEXT_KEY, textSizeChoice(value)); doc.documentElement.dataset.textsize = textSizeChoice(value); }
            if (kind === 'live') store.set(LIVE_KEY, liveChoice(value));
            pref.closest('.sp-seg').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === pref)));
            return;
        }
        const b = ev.target.closest('[data-sp-act]');
        if (!b) return;
        const act = b.dataset.spAct;
        const box = cfg.host.querySelector('[data-sp-confirm]');
        if (act === 'password' && typeof cfg.openPassword === 'function') cfg.openPassword();
        else if (act === 'password') {
            const form = doc.getElementById('prof-pw-form');
            if (form) { form.scrollIntoView({ behavior: 'smooth', block: 'center' }); doc.getElementById('pw-current')?.focus({ preventScroll: true }); }
            else doc.getElementById('p-change-password')?.click();
        }
        else if (act === 'ask-signout') { if (box) { box.hidden = false; box.querySelector('[data-sp-act="signout"]')?.focus(); } }
        else if (act === 'cancel-signout') { if (box) box.hidden = true; }
        else if (act === 'signout') { b.disabled = true; b.textContent = 'Signing out'; Promise.resolve(cfg.signOutEverywhere()).catch(() => { b.disabled = false; b.textContent = 'Sign out everywhere'; }); }
        else if (act === 'tour') cfg.tour();
    }

    if (cfg.host) cfg.host.addEventListener('click', onClick);
    return { render };
}

return { create, mount: create, ROLES, TASKS, SECTIONS, tasksFor, memberSince, signedInText, textSizeChoice, liveChoice, programmeChips, TEXT_SIZES, LIVE_CHOICES, TEXT_KEY, LIVE_KEY };

}));
