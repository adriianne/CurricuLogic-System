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
}

/* two pages: #administrators (default) and #activity */
const VIEWS = { administrators: 'Administrators', activity: 'Activity log' };
function route() {
    const name = window.location.hash.replace('#', '').split('/')[0];
    const view = name in VIEWS ? name : 'administrators';
    for (const key of Object.keys(VIEWS)) { const section = $('view-' + key); if (section) section.hidden = key !== view; }
    document.querySelectorAll('.side-nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
    $('topbar-title').textContent = VIEWS[view];
    $('shell')?.classList.remove('nav-open');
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
    window.CurriculogicForcePassword?.run(supabase, 'admin');
    route();
    await window.SuperAdmin.mount(root, { client: supabase, activityEl: $('sa-activity-root') });
})();

})();
