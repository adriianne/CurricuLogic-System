// superadmindashboard.js
// The Super Admin's page: create and stop University Administrators (db/139).
//
// Requires config.js, superadmin.js and the shared account-rule scripts to be loaded first.

(function () {
'use strict';

const { SUPABASE_URL, SUPABASE_ANON_KEY, authStorageKey, authOptions } = window.CURRICULOGIC ?? {};

// Same storage bucket as the Administrator (see config.js); the Super Admin has its own login page.
const supabase = (window.supabase && SUPABASE_URL && SUPABASE_ANON_KEY)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: authOptions ? authOptions(['super_administrator']) : { storageKey: authStorageKey?.(['super_administrator']) },
    })
    : null;

const $ = (id) => document.getElementById(id);
const LOGIN_PAGE = '../auth/html/superadminloginpage.html';
const PREVIEW_HOSTS = ['localhost', '127.0.0.1', ''];

const previewRequested = () => PREVIEW_HOSTS.includes(window.location.hostname) && new URLSearchParams(window.location.search).has('preview');

function renderUser(person, email) {
    const name = [person.first_name, person.last_name].filter(Boolean).join(' ').trim() || email || 'Super Admin';
    const initials = ((person.first_name || '')[0] || '') + ((person.last_name || '')[0] || '');
    $('avatar').textContent = (initials || name[0] || '?').toUpperCase();
    $('user-name').textContent = name;
    $('user-sub').textContent = person.employee_id ? `Super Admin · ${person.employee_id}` : 'Super Admin';

    // The Profile tab says the same thing again, in full.
    const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };
    set('prof-avatar', (initials || name[0] || '?').toUpperCase());
    set('prof-name', name);
    set('prof-sub', person.employee_id ? `${person.employee_id} · Super Admin` : 'Super Admin');
    set('d-name', name);
    set('d-eid', person.employee_id || '—');
    set('d-email', person.email || email || '—');
}

/* The richer Profile tab: security, preferences, help (shared/js/app/staffprofile.js). The Super Admin has no password form on
   this page (a forced change at first sign-in is handled by forcepasswordchange.js), so the card leaves that button out. */
let PROFILE_USER = null;
let PROFILE_EXTRA = null;
function startProfileExtras(user) {
    PROFILE_USER = user ?? { created_at: '2026-10-02T08:00:00Z', last_sign_in_at: new Date().toISOString() };    // the preview has no sign-in
    PROFILE_EXTRA = window.CurriculogicProfile?.mount({
        role: 'superadmin', host: $('prof-extra'), noPassword: true,
        getUser: () => PROFILE_USER,
        signOutEverywhere: async () => {
            if (supabase) await supabase.auth.signOut({ scope: 'global' });
            sessionStorage.clear();
            window.location.href = LOGIN_PAGE;
        },
    });
}

/* three pages: #administrators (default), #activity and #profile */
const VIEWS = { administrators: 'Administrators', activity: 'Activity log', profile: 'Profile' };
function route() {
    const name = window.location.hash.replace('#', '').split('/')[0];
    const view = name in VIEWS ? name : 'administrators';
    for (const key of Object.keys(VIEWS)) { const section = $('view-' + key); if (section) section.hidden = key !== view; }
    document.querySelectorAll('.side-nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
    $('topbar-title').textContent = VIEWS[view];
    $('shell')?.classList.remove('nav-open');
    if (view === 'profile') PROFILE_EXTRA?.render();
    window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

/* menu on a phone */
$('menu-toggle')?.addEventListener('click', () => $('shell').classList.toggle('nav-open'));
$('scrim')?.addEventListener('click', () => $('shell').classList.remove('nav-open'));

$('logout')?.addEventListener('click', async () => {
    if (supabase) await supabase.auth.signOut();
    sessionStorage.clear();
    window.location.href = LOGIN_PAGE;
});

(async function init() {
    const root = $('sa-root');

    if (previewRequested()) {
        document.body.classList.add('is-preview');
        renderUser({ first_name: 'Researcher', last_name: 'One', employee_id: 'SUP-01' }, 'researcher@example.com');
        startProfileExtras(null);
        route();
        await window.SuperAdmin.mount(root, { client: null, activityEl: $('sa-activity-root') });
        return;
    }

    if (!supabase) { root.innerHTML = '<p class="dim">Cannot reach the service.</p>'; return; }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { window.location.href = LOGIN_PAGE; return; }

    const { data: me, error } = await supabase
        .from('super_administrator')
        .select('id, employee_id, first_name, last_name, email, is_approved')
        .eq('user_id', session.user.id)
        .maybeSingle();
    if (error) console.warn('super admin load failed:', error.message);

    if (!me || me.is_approved === false) {
        await supabase.auth.signOut();
        window.location.href = LOGIN_PAGE;
        return;
    }

    renderUser(me, session.user.email);
    startProfileExtras(session.user);
    window.CurriculogicForcePassword?.run(supabase, 'admin');
    route();
    await window.SuperAdmin.mount(root, { client: supabase, activityEl: $('sa-activity-root') });
})();

})();
