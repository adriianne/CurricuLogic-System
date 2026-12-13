// admindashboard.js
// System Administrator: create and manage staff accounts.
//
// This module provisions pre-approved accounts for faculty, registrar,
// and department staff. It bypasses the normal registration queue —
// accounts created here are immediately active.
//
// Requires config.js to be loaded first.

(function () {
'use strict';

const { SUPABASE_URL, SUPABASE_ANON_KEY, authStorageKey, authOptions } = window.CURRICULOGIC ?? {};

// Bucketed storage key (see config.js) -- keeps an admin session in this
// tab from colliding with a different role signed in in another tab.
const supabase = (window.supabase && SUPABASE_URL && SUPABASE_ANON_KEY)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: authOptions ? authOptions(['system_administrator']) : { storageKey: authStorageKey?.(['system_administrator']) },
    })
    : null;

/* The term helper reads system_config with this signed-in client (db/052). */
window.CurriculogicTerm?.setClient(supabase);
/* Backups are recorded in the audit log (db/122). */
window.ReportFile?.setClient(supabase);

const $ = (id) => document.getElementById(id);

const LOGIN_PAGE = '../auth/html/adminloginpage.html';

let AUTH_UID = null;
let ADMIN    = null;
let STAFF    = [];
let PROGRAMS = [];                 // [{ id, code, name, is_active }]
/* db/144: a programme the Registrar's Office made inactive takes nothing new. One with no flag (before that migration) is active. */
const activePrograms = () => PROGRAMS.filter((p) => p.is_active !== false);
/* The programmes with their flag. Before db/144 the column does not exist: read the old columns instead, and all count as active. */
async function readPrograms(columns) {
    const first = await supabase.from('program').select(`${columns}, is_active`).order('code');
    if (first.error && /is_active/.test(first.error.message ?? '')) return supabase.from('program').select(columns).order('code');
    return first;
}
let CURRICULA = null;              // Map: programme id -> Set of PUBLISHED curriculum years (null until loaded)
let RETIRED_CURRICULA = new Map(); // Map: programme id -> Set of retired years (kept, but not offered for new students)
let DRAFT_CURRICULA = new Map();   // Map: programme id -> Set of years that exist only as a draft (only used to word a message)

/* The curriculum years that exist for each programme (prospectus.academic_year), read once. A file or a form that names
   a year with no curriculum is refused before anything is saved. */
const CURRICULUM_BY_ID = new Map();   // prospectus id -> { year, active } of the published curricula
async function loadCurricula(force = false) {
    if (CURRICULA && !force) return CURRICULA;
    const map = new Map();
    if (PREVIEW) {
        for (const p of PROGRAMS) map.set(p.id, new Set([2023, 2024]));
    } else {
        // Only PUBLISHED curricula can be given to a student (db/105). Drafts are read too, only so a message can say "it exists as a draft".
        const { data, error } = await supabase.from('prospectus').select('id, program_id, academic_year, is_active, published_at, retired_at');
        if (error) console.warn('curricula load failed:', error.message);
        DRAFT_CURRICULA = new Map();
        RETIRED_CURRICULA = new Map();
        for (const r of data ?? []) {
            if (r.academic_year == null) continue;
            if (!r.published_at) {
                if (!DRAFT_CURRICULA.has(r.program_id)) DRAFT_CURRICULA.set(r.program_id, new Set());
                DRAFT_CURRICULA.get(r.program_id).add(Number(r.academic_year));
                continue;
            }
            CURRICULUM_BY_ID.set(r.id, { year: r.academic_year, active: !!r.is_active });
            if (r.retired_at) {
                if (!RETIRED_CURRICULA.has(r.program_id)) RETIRED_CURRICULA.set(r.program_id, new Set());
                RETIRED_CURRICULA.get(r.program_id).add(Number(r.academic_year));
                continue;
            }
            if (!map.has(r.program_id)) map.set(r.program_id, new Set());
            map.get(r.program_id).add(Number(r.academic_year));
        }
    }
    CURRICULA = map;
    return map;
}
let PROGRAMS_READY = false;        // false until the program table loads
let STUDENTS = [];
let PREVIEW  = false;


/* ---------- preview mode (development only) ---------- */

const PREVIEW_HOSTS = ['localhost', '127.0.0.1', ''];

const PREVIEW_ADMIN = {
    id: 'admin1',
    first_name: 'System',
    last_name: 'Admin',
    employee_id: 'EMP-ADMIN001',
    username: 'admin',
    email: 'admin@uc.edu.ph',
    is_approved: true,
};

const PREVIEW_STAFF = [
    { id: 'f1', role: 'faculty',    first_name: 'Rhea',      last_name: 'Lumactod',  email: 'rhea.lumactod@uc.edu.ph', employee_id: 'EMP-00871',  is_approved: true },
    { id: 'r1', role: 'registrar',  first_name: 'Registrar', last_name: 'Staff',     email: 'registrar@uc.edu.ph',    employee_id: 'EMP-REG01',  is_approved: true },
    { id: 'd1', role: 'department', first_name: 'Dept',      last_name: 'Staff',     email: 'dept@uc.edu.ph',         employee_id: 'EMP-DEPT01', is_approved: true },
];

const PREVIEW_STUDENTS = [
    { id: 's1', first_name: 'Althea', last_name: 'Villanueva', student_id: '24001187', program_id: 1, email: 'althea1@gmail.com',   is_approved: true,  approval_status: 'approved' },
    { id: 's2', first_name: 'Marco',  last_name: 'Deveza',     student_id: '2401203', email: 'marco.deveza@uc.edu.ph', is_approved: false, approval_status: 'pending' },
    { id: 's3', first_name: 'Janine', last_name: 'Abella',     student_id: null,       email: 'janine.abella@uc.edu.ph', is_approved: false, approval_status: 'pending' },
];

function previewRequested() {
    if (!PREVIEW_HOSTS.includes(window.location.hostname)) return false;
    return new URLSearchParams(window.location.search).has('preview');
}


/* ---------- view routing ---------- */

const VIEWS = {
    dashboard: 'Dashboard',
    accounts:  'Create account',
    bulk:      'Create account',   // the same page as #accounts, in its file mode
    staff:     'Staff management',
    programs:  'Programs',
    students:  'Students',
    edplist:   'EDP student list',
    backup:    'Backup',
    logs:      'System logs',
    profile:   'Profile',
};

const shell = $('shell');

/* #staff/faculty: the part after the slash is a choice for the page (here, which role to list), not a page. */
function parseHash() {
    const name = window.location.hash.replace('#', '').split('/')[0];
    return name in VIEWS ? name : 'dashboard';
}

const STAFF_ROLES = ['faculty', 'registrar', 'department'];
function hashChoice() {
    return window.location.hash.replace('#', '').split('/')[1] || null;
}

function showView(name) {
    Object.keys(VIEWS).forEach((key) => {
        const section = $(`view-${key}`);
        if (section) section.hidden = key !== name;
    });

    document.querySelectorAll('.side-nav a').forEach((link) => {
        // Bulk upload is the second mode of Create account, not a page of its own.
        const owner = name === 'bulk' ? 'accounts' : name;
        link.classList.toggle('active', link.dataset.view === owner);
    });

    const title = $('topbar-title');
    if (title) title.textContent = VIEWS[name];

    shell?.classList.remove('nav-open');
    if (name === 'profile') PROFILE_EXTRA?.render();

    if (name === 'staff') {
        // A dashboard tile opens this page for one role (#staff/faculty). Without a choice the filter stays as it was.
        const choice = hashChoice();
        const filter = $('staff-filter');
        if (filter && STAFF_ROLES.includes(choice)) { filter.value = choice; STAFF_PAGE = 1; }
        loadStaff();
    }
    if (name === 'programs') loadPrograms();
    if (name === 'students') loadStudents();
    if (name === 'bulk')     initBulkUpload();
    if (name === 'edplist')  initEdpList();

    if (name === 'backup')   initBackup();
    if (name === 'logs')     initLogs();
}

function route() {
    showView(parseHash());
}

window.addEventListener('hashchange', route);


/* ---------- mobile nav ---------- */

$('menu-toggle')?.addEventListener('click', () => shell.classList.toggle('nav-open'));
$('scrim')?.addEventListener('click', () => shell.classList.remove('nav-open'));

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') shell?.classList.remove('nav-open');
});


/* ---------- logout ---------- */

$('logout')?.addEventListener('click', async () => {
    if (supabase) await supabase.auth.signOut();
    sessionStorage.clear();
    window.location.href = LOGIN_PAGE;
});


/* ---------- helpers ---------- */

function initials(first, last, fallback) {
    const a = (first || '').trim()[0] || '';
    const b = (last || '').trim()[0] || '';
    return (a + b).toUpperCase() || (fallback || '?')[0].toUpperCase();
}

function setText(id, value, className) {
    const el = $(id);
    if (!el) return;
    el.textContent = value;
    if (className) el.className = className;
}

function fullName(p) {
    return [p?.first_name, p?.middle_name, p?.last_name].filter(Boolean).join(' ');
}

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

function showMsg(boxId, text, type = 'error') {
    const box = $(boxId);
    if (!box) return;
    box.textContent = text;
    box.className = text ? 'msg ' + type : 'msg';   // an empty message hides the box, instead of showing an empty red bar
}

function daysAgo(iso) {
    if (!iso) return '';
    const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (d <= 0) return 'today';
    if (d === 1) return 'yesterday';
    return `${d} days ago`;
}

function normalizeHeader(h) {
    return String(h || '').trim().toLowerCase().replace(/\s+/g, '_');
}


/* ---------- password visibility ---------- */

document.querySelectorAll('.toggle-pw').forEach((btn) => {
    btn.addEventListener('click', () => {
        const input = $(btn.dataset.target);
        if (!input) return;
        const hidden = input.type === 'password';
        input.type = hidden ? 'text' : 'password';
        const icon = btn.querySelector('i');
        if (icon) icon.className = hidden ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye';
        btn.setAttribute('aria-label', hidden ? 'Hide password' : 'Show password');
    });
});


/* ---------- profile ---------- */

function renderProfile(admin, authEmail) {
    const full  = fullName(admin);
    const email = admin?.email || authEmail || '—';

    PHOTO_INITIALS = initials(admin?.first_name, admin?.last_name, email);
    window.CurriculogicPhoto.paint($('avatar'), PHOTO_URL, PHOTO_INITIALS);
    $('user-name').textContent = full || admin?.username || 'Admin';
    $('user-sub').textContent  = admin?.employee_id || 'System Administrator';

    $('greeting').textContent = admin?.first_name
        ? `Welcome back, ${admin.first_name}`
        : 'Welcome back';

    window.CurriculogicPhoto.paint($('prof-avatar'), PHOTO_URL, PHOTO_INITIALS);
    setText('prof-name',   full || admin?.username || email);
    setText('prof-sub',    [admin?.employee_id, 'System Administrator'].filter(Boolean).join(' \u00b7 '));

    setText('d-name',  full || '—');
    setText('d-eid',   admin?.employee_id || '—', 'mono');
    setText('d-username', admin?.username || '—', 'mono');
    setText('d-email', email, 'mono');

    const f = $('edit-first'), l = $('edit-last'), e = $('edit-email');
    if (f && document.activeElement !== f) f.value = admin?.first_name || '';
    if (l && document.activeElement !== l) l.value = admin?.last_name || '';
    if (e && document.activeElement !== e) e.value = email === '—' ? '' : email;
}

/* Profile photo: stored privately per account (db/064), helpers in
   shared/js/app/profilephoto.js. Preview has no storage, so a picture chosen there
   only lives until the page is closed. */
let PHOTO_URL = null;
let PHOTO_INITIALS = '';

function showPhoto(url) {
    PHOTO_URL = url || null;
    window.CurriculogicPhoto.paint($('avatar'), PHOTO_URL, PHOTO_INITIALS);
    window.CurriculogicPhoto.paint($('prof-avatar'), PHOTO_URL, PHOTO_INITIALS);
    const rm = $('photo-remove');
    if (rm) rm.hidden = !PHOTO_URL;
}

async function loadPhoto() {
    if (PREVIEW || !supabase || !AUTH_UID) return;
    showPhoto(await window.CurriculogicPhoto.signedUrl(supabase, AUTH_UID));
}

function photoMessage(text, isError) {
    const box = $('photo-msg');
    if (!box) return;
    box.textContent = text || '';
    box.classList.toggle('is-error', !!isError);
}

$('photo-change')?.addEventListener('click', () => $('photo-file')?.click());

$('photo-file')?.addEventListener('change', async (ev) => {
    const input = ev.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    const Photo = window.CurriculogicPhoto;
    const bad = Photo.problem(file);
    if (bad) return photoMessage(bad, true);

    photoMessage('Saving…');
    $('photo-change').disabled = true;
    try {
        const blob = await Photo.prepare(file);
        if (PREVIEW || !supabase || !AUTH_UID) {
            showPhoto(URL.createObjectURL(blob));
            photoMessage('Photo updated (preview only, not saved).');
        } else {
            await Photo.upload(supabase, AUTH_UID, blob);
            showPhoto(await Photo.signedUrl(supabase, AUTH_UID));
            photoMessage('Photo updated.');
        }
    } catch (err) {
        photoMessage(err.message || 'The photo could not be saved.', true);
    } finally {
        $('photo-change').disabled = false;
    }
});

$('photo-remove')?.addEventListener('click', async () => {
    photoMessage('Removing…');
    try {
        if (!PREVIEW && supabase && AUTH_UID) await window.CurriculogicPhoto.remove(supabase, AUTH_UID);
        showPhoto(null);
        photoMessage('Photo removed.');
    } catch (err) {
        photoMessage(err.message || 'The photo could not be removed.', true);
    }
});

/* Edit name and email. A new email goes through Supabase Auth, which sends a
   confirmation link; the table's email follows once the sign-in email changes
   (synced at the next load, see syncEmailFromAuth). */
$('prof-edit-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();

    const first = CurriculogicNameRules.clean($('edit-first').value);
    const last  = CurriculogicNameRules.clean($('edit-last').value);
    const email = CurriculogicEmailRules.clean($('edit-email').value);
    const pw    = $('edit-pw').value;

    const firstProblem = CurriculogicNameRules.problem(first, 'first name');
    if (firstProblem) return showMsg('edit-msg', firstProblem);
    const lastProblem = CurriculogicNameRules.problem(last, 'last name');
    if (lastProblem) return showMsg('edit-msg', lastProblem);
    const emailProblem = CurriculogicEmailRules.problem(email);
    if (emailProblem) return showMsg('edit-msg', emailProblem);

    const emailChanged = email.toLowerCase() !== String(ADMIN?.email || '').toLowerCase();
    const nameChanged  = first !== (ADMIN?.first_name || '') || last !== (ADMIN?.last_name || '');
    if (!emailChanged && !nameChanged) return showMsg('edit-msg', 'Nothing to save: no details were changed.');
    if (emailChanged && !PREVIEW && !pw) return showMsg('edit-msg', 'Enter your current password to change your email.');

    const btn = $('edit-submit');
    const finish = (msg, type) => {
        if (btn) { btn.disabled = false; btn.textContent = 'Save changes'; }
        showMsg('edit-msg', msg, type);
    };
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

    if (PREVIEW) {
        ADMIN = { ...ADMIN, first_name: first, last_name: last };
        renderProfile(ADMIN, ADMIN?.email);
        return finish('Saved (preview only).', 'success');
    }
    if (!supabase || !ADMIN?.id) return finish('Your admin record could not be found.');

    if (emailChanged) {
        const { error: authErr } = await supabase.auth.signInWithPassword({ email: ADMIN.email, password: pw });
        if (authErr) return finish('Current password is incorrect.');
    }

    if (nameChanged) {
        const { error } = await supabase.from('system_administrator')
            .update({ first_name: first, last_name: last }).eq('id', ADMIN.id);
        if (error) return finish(error.message || 'Could not save your name.');
        ADMIN = { ...ADMIN, first_name: first, last_name: last };
        renderProfile(ADMIN, ADMIN.email);
    }

    if (emailChanged) {
        const { error } = await supabase.auth.updateUser({ email });
        if (error) return finish(error.message || 'Could not change your email.');
        $('edit-pw').value = '';
        return finish(`Saved. We sent a confirmation link to ${email}. Your email changes once you open it.`, 'success');
    }

    $('edit-pw').value = '';
    finish('Saved.', 'success');
});

/* If the email was confirmed since last time, bring the admin record in line. */
async function syncEmailFromAuth(authEmail) {
    if (!authEmail || !ADMIN?.id) return;
    if (authEmail.toLowerCase() === String(ADMIN.email || '').toLowerCase()) return;
    const { error } = await supabase.from('system_administrator')
        .update({ email: authEmail }).eq('id', ADMIN.id);
    if (error) return console.warn('email sync failed:', error.message);
    ADMIN = { ...ADMIN, email: authEmail };
    renderProfile(ADMIN, authEmail);
}

/* Change password */
$('prof-pw-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();

    const current = $('pw-current')?.value ?? '';
    const next    = $('pw-new')?.value ?? '';
    const confirm = $('pw-confirm')?.value ?? '';

    if (!current) return showMsg('pw-msg', 'Enter your current password.');
    const pwProblem = CurriculogicPasswordRules.problem(next);
    if (pwProblem) return showMsg('pw-msg', pwProblem);
    if (next !== confirm) return showMsg('pw-msg', 'New passwords do not match.');
    if (next === current) return showMsg('pw-msg', 'Choose a password different from your current one.');

    const btn = $('pw-submit');
    const finish = (msg, type) => {
        if (btn) { btn.disabled = false; btn.textContent = 'Change password'; }
        showMsg('pw-msg', msg, type);
    };
    if (btn) { btn.disabled = true; btn.textContent = 'Updating…'; }

    if (PREVIEW) return finish('Password updated (preview only).', 'success');

    const email = ADMIN?.email;
    if (!supabase || !email) return finish('No email on record for this account.');

    const { error: authErr } = await supabase.auth.signInWithPassword({ email, password: current });
    if (authErr) return finish('Current password is incorrect.');

    const { error: upErr } = await supabase.auth.updateUser({ password: next });
    if (upErr) return finish(upErr.message || 'Could not change password.');

    // A new password replaces any temporary one (db/057).
    await supabase.rpc('clear_must_change_password');

    ['pw-current', 'pw-new', 'pw-confirm'].forEach(id => { const el = $(id); if (el) el.value = ''; });
    finish('Password updated.', 'success');
});

function renderNotice(admin) {
    const box = $('status-notice');
    if (!box) return;
    box.innerHTML = admin ? '' : `
        <div class="notice pending">
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            <div>
                <strong>No admin record found</strong>
                Your sign-in worked, but no admin record is linked to this account.
                Please contact IT support.
            </div>
        </div>`;
}


/* ---------- data loading ---------- */

async function loadStaff(force = false) {
    if (PREVIEW) {
        STAFF = [...PREVIEW_STAFF];
        PROGRAMS = [{ id: 1, code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies' },
                    { id: 2, code: 'BSCS', name: 'BS Computer Science', college: 'College of Computer Studies' },
                    { id: 3, code: 'BSIS', name: 'BS Information Systems', college: 'College of Computer Studies' },
                    { id: 4, code: 'BSAI', name: 'BS Artificial Intelligence', college: 'College of Computer Studies' },
                    { id: 5, code: 'BSBA', name: 'BS Business Administration', college: 'College of Business' },
                    { id: 6, code: 'BSA',  name: 'BS Accountancy', college: 'College of Business', is_active: false }];   // one inactive, to see the Status column
        PROGRAMS_READY = true;
        renderStats();
        renderStaff();
        return;
    }

    if (!supabase) return;

    // Each staff table carries its own program_id since db/030 -- no more
    // separate join-table query or per-faculty Set of programs. One
    // programme per account, same shape as university_student.
    const [faculty, registrar, department, programs, facultyPrograms, registrarPrograms, departmentPrograms] = await Promise.all([
        supabase.from('faculty_staff')
            .select('id, first_name, last_name, email, employee_id, department, program_id, is_approved, created_at'),
        supabase.from('registrar_staff')
            .select('id, first_name, last_name, email, employee_id, department, program_id, is_approved, created_at'),
        supabase.from('department_staff')
            .select('id, first_name, last_name, email, employee_id, department, program_id, is_approved, created_at'),
        readPrograms('id, code, name, college'),
        // Every programme a faculty member covers (db/107). Registrar and Department keep one.
        supabase.from('faculty_program').select('faculty_id, program_id'),
        // The same for a Registrar, with no college rule (db/110).
        supabase.from('registrar_program').select('registrar_id, program_id'),
        // And a Department account (a dean), related programmes only: one college (db/114).
        supabase.from('department_program').select('department_id, program_id'),
    ]);

    if (facultyPrograms.error) console.warn('faculty programmes load failed:', facultyPrograms.error.message);
    if (registrarPrograms.error) console.warn('registrar programmes load failed:', registrarPrograms.error.message);
    if (departmentPrograms.error) console.warn('department programmes load failed:', departmentPrograms.error.message);
    const coverage = new Map();
    for (const r of facultyPrograms.data ?? []) {
        if (!coverage.has(r.faculty_id)) coverage.set(r.faculty_id, []);
        coverage.get(r.faculty_id).push(r.program_id);
    }
    const registrarCoverage = new Map();
    for (const r of registrarPrograms.data ?? []) {
        if (!registrarCoverage.has(r.registrar_id)) registrarCoverage.set(r.registrar_id, []);
        registrarCoverage.get(r.registrar_id).push(r.program_id);
    }
    const departmentCoverage = new Map();
    for (const r of departmentPrograms.data ?? []) {
        if (!departmentCoverage.has(r.department_id)) departmentCoverage.set(r.department_id, []);
        departmentCoverage.get(r.department_id).push(r.program_id);
    }

    if (faculty.error)  console.warn('faculty load failed:', faculty.error.message);
    if (registrar.error) console.warn('registrar load failed:', registrar.error.message);
    if (department.error) console.warn('department load failed:', department.error.message);

    PROGRAMS_READY = !programs.error;
    if (!PROGRAMS_READY) {
        console.warn('programs unavailable:', programs.error.message);
    }
    PROGRAMS = programs.data ?? [];

    STAFF = [
        ...(faculty.data ?? []).map(s => ({ ...s, role: 'faculty', programs: coverage.get(s.id) ?? (s.program_id != null ? [s.program_id] : []) })),
        ...(registrar.data ?? []).map(s => ({ ...s, role: 'registrar', programs: registrarCoverage.get(s.id) ?? (s.program_id != null ? [s.program_id] : []) })),
        ...(department.data ?? []).map(s => ({ ...s, role: 'department', programs: departmentCoverage.get(s.id) ?? (s.program_id != null ? [s.program_id] : []) })),
    ];

    refreshColleges();
    renderProgramPicker();
    renderStats();
    renderStaff();
}

async function loadStudents(force = false) {
    if (PREVIEW) {
        STUDENTS = [...PREVIEW_STUDENTS];
        renderStudentStats();
        renderStudents();
        return;
    }

    if (!supabase) return;

    // The Programme column needs the programme list even if Staff was never opened.
    if (!PROGRAMS_READY) {
        const prog = await readPrograms('id, code, name');
        if (!prog.error) { PROGRAMS = prog.data ?? []; PROGRAMS_READY = true; }
    }

    const { data, error } = await supabase
        .from('university_student')
        .select('id, first_name, last_name, student_id, email, program_id, prospectus_id, is_approved, approval_status, created_at')
        .order('created_at', { ascending: false });

    if (error) {
        console.warn('student load failed:', error.message);
        return;
    }

    await loadCurricula();
    STUDENTS = data ?? [];
    renderStudentStats();
    renderStudents();
}


/* ---------- dashboard stats ---------- */

/* One number on the dashboard: set as usual, then counted up from what is
   shown (or from 0 the first time). See shared/js/app/motion.js. */
function setStat(id, n) {
    const el = $(id);
    const before = (el?.textContent ?? '').trim();
    setText(id, String(n), 'stat-value');
    if (!el) return;
    el.textContent = /^\d+$/.test(before) ? before : '0';
    window.CurriculogicMotion?.countUp(el, n);
}

/* The four numbers on the profile page, counted up from what is shown. */
function renderProfileStats() {
    const pending = STUDENTS.filter(s =>
        (s.approval_status || (s.is_approved ? 'approved' : 'pending')) === 'pending').length;
    const set = (id, n) => {
        const el = $(id);
        if (!el) return;
        if (!/^\d+$/.test(el.textContent.trim())) el.textContent = '0';
        window.CurriculogicMotion?.countUp(el, n);
    };
    set('p-stat-staff',    STAFF.length);
    set('p-stat-students', STUDENTS.length);
    set('p-stat-programs', activePrograms().length);
    set('p-stat-pending',  pending);
}

function renderStats() {
    renderProfileStats();
    const faculty    = STAFF.filter(s => s.role === 'faculty').length;
    const registrar  = STAFF.filter(s => s.role === 'registrar').length;
    const department = STAFF.filter(s => s.role === 'department').length;

    setStat('stat-faculty',    faculty);
    setStat('stat-registrar',  registrar);
    setStat('stat-department', department);
    setStat('stat-students',   STUDENTS.length);
}

function renderStudentStats() {
    setStat('stat-students', STUDENTS.length);
    renderProfileStats();
}


/* ---------- system status ---------- */

function renderSystemStatus() {
    const body = $('system-body');
    const note = $('system-note');
    if (!body) return;

    if (note) note.textContent = 'All systems operational';

    body.innerHTML = `
        <div class="table-wrap">
            <table class="data-table">
                <thead>
                    <tr><th>Component</th><th>Status</th><th>Details</th></tr>
                </thead>
                <tbody>
                    <tr>
                        <td><strong>Supabase Auth</strong></td>
                        <td><span class="pill ok"><i class="fa-solid fa-check"></i> Connected</span></td>
                        <td class="dim">User authentication active</td>
                    </tr>
                    <tr>
                        <td><strong>Database</strong></td>
                        <td><span class="pill ok"><i class="fa-solid fa-check"></i> Connected</span></td>
                        <td class="dim">PostgreSQL accessible</td>
                    </tr>
                    <tr>
                        <td><strong>Staff accounts</strong></td>
                        <td><span class="pill ok"><i class="fa-solid fa-check"></i> ${STAFF.length} configured</span></td>
                        <td class="dim">Faculty, registrar, department</td>
                    </tr>
                    <tr>
                        <td><strong>Student accounts</strong></td>
                        <td><span class="pill ok"><i class="fa-solid fa-check"></i> ${STUDENTS.length} registered</span></td>
                        <td class="dim">Awaiting or approved</td>
                    </tr>
                </tbody>
            </table>
        </div>`;
}


/* ---------- stop and restore an account (db/088) ----------
   Stopping is reversible and erases nothing: the person cannot sign in or reach any data until the Admin
   restores them. It covers students and faculty, registrar and department staff. The rules (what counts as
   stopped, the reason limit, the wording) are in shared/js/accounts/accountstop.js. */

let STOPPED = new Set();       // 'role:id' of every account the log says is stopped now
let PREVIEW_STOP_LOG = [];     // preview only: the log kept in memory
let ACCT_BUSY = false;         // an action is being saved
// What is open on each row, kept so a redraw never closes the box or clears the typed reason.
const ACCT_UI = {};            // 'role:id' -> { mode: 'stop' | 'restore' | null, reason: '' }
const acctKey = (role, id) => `${role}:${id}`;
const acctUi = (role, id) => (ACCT_UI[acctKey(role, id)] ??= { mode: null, reason: '' });

async function loadStopLog() {
    if (PREVIEW) { STOPPED = CurriculogicAccountStop.latestStops(PREVIEW_STOP_LOG); return; }
    if (!supabase) return;
    const rows = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
            .from('account_stop_log')
            .select('role, target_id, action, seq')
            .order('seq', { ascending: true })
            .range(from, from + 999);
        if (error) { console.warn('stop log load failed:', error.message); return; }
        rows.push(...(data ?? []));
        if ((data ?? []).length < 1000) break;
    }
    STOPPED = CurriculogicAccountStop.latestStops(rows);
}

/* The button at the end of a row: Stop for an active account, Restore for a stopped one, nothing otherwise. */
function acctActionCell(role, row, state) {
    const A = CurriculogicAccountStop;
    const open = acctUi(role, row.id).mode;
    if (A.canStop(state)) {
        return `<button type="button" class="btn-small" data-acct="stop" data-role="${role}" data-id="${escapeHtml(row.id)}" aria-expanded="${open === 'stop'}">Stop</button>`;
    }
    if (A.canRestore(state)) {
        // Delete is a second step after Stop (db/131); it is only offered on a stopped account.
        const del = A.canDelete(state, role)
            ? ` <button type="button" class="btn-small btn-danger" data-acct="delete" data-role="${role}" data-id="${escapeHtml(row.id)}" aria-expanded="${open === 'delete'}">Delete</button>`
            : '';
        return `<button type="button" class="btn-small" data-acct="restore" data-role="${role}" data-id="${escapeHtml(row.id)}" aria-expanded="${open === 'restore'}">Restore</button>${del}`;
    }
    return '';
}

/* The row under an account that opens when Stop or Restore is chosen. */
function acctPanelRow(role, row, state, colspan) {
    const ui = acctUi(role, row.id);
    if (!ui.mode) return '';
    const A = CurriculogicAccountStop;
    const id = escapeHtml(row.id);
    const who = escapeHtml(fullName(row) || 'this account');

    if (ui.mode === 'stop' && A.canStop(state)) {
        return `
        <tr class="acct-row"><td colspan="${colspan}">
            <div class="decline-panel">
                <label for="as-${id}" class="decline-label">Stop ${who}? <span class="dim">They cannot sign in or reach any data until you restore them. Nothing is deleted.</span></label>
                <textarea id="as-${id}" class="decline-text" rows="2" maxlength="${A.REASON_MAX}" data-acct-reason="${role}" data-id="${id}"
                          placeholder="Why is this account being stopped? (kept in its history)">${escapeHtml(ui.reason)}</textarea>
                <p class="decline-meta"><span data-acct-count="${role}:${id}">${ui.reason.length}/${A.REASON_MAX}</span></p>
                <p class="decline-error" data-acct-error="${role}:${id}" role="alert" hidden></p>
                <div class="review-actions">
                    <button type="button" class="btn-danger" data-acct-confirm="stop" data-role="${role}" data-id="${id}">Stop account</button>
                    <button type="button" class="btn-small" data-acct-cancel="${role}" data-id="${id}">Cancel</button>
                </div>
            </div>
        </td></tr>`;
    }
    if (ui.mode === 'delete' && A.canDelete(state, role)) {
        const ident = A.deleteIdentifier(role, row);
        const ok = A.deleteConfirmMatches(ui.typed, ident);
        return `
        <tr class="acct-row"><td colspan="${colspan}">
            <div class="decline-panel acct-delete">
                <p class="decline-label">Delete ${who} for good? <span class="dim">This cannot be undone. The sign-in and the account are removed.
                    An account that has records, decisions or uploads on file is refused: keep it stopped instead.</span></p>
                <label for="ad-${id}" class="decline-label">Type <strong>${escapeHtml(ident)}</strong> to confirm</label>
                <input id="ad-${id}" class="decline-text" type="text" autocomplete="off" spellcheck="false" data-acct-typed="${role}" data-id="${id}"
                       value="${escapeHtml(ui.typed ?? '')}" placeholder="${escapeHtml(ident)}">
                <p class="decline-error" data-acct-error="${role}:${id}" role="alert" hidden></p>
                <div class="review-actions">
                    <button type="button" class="btn-danger" data-acct-delete="${role}" data-id="${id}" ${ok ? '' : 'disabled'}>Delete account</button>
                    <button type="button" class="btn-small" data-acct-cancel="${role}" data-id="${id}">Cancel</button>
                </div>
            </div>
        </td></tr>`;
    }
    if (ui.mode === 'restore' && A.canRestore(state)) {
        return `
        <tr class="acct-row"><td colspan="${colspan}">
            <div class="decline-panel acct-restore">
                <p class="decline-label">Restore ${who}? <span class="dim">They can sign in again and see everything they had before.</span></p>
                <div class="review-actions">
                    <button type="button" class="btn-accent" data-acct-confirm="restore" data-role="${role}" data-id="${id}">Restore account</button>
                    <button type="button" class="btn-small" data-acct-cancel="${role}" data-id="${id}">Cancel</button>
                </div>
            </div>
        </td></tr>`;
    }
    return '';
}

const acctRedraw = (role) => (role === 'student' ? renderStudents() : renderStaff());
const acctMsgBox = (role) => (role === 'student' ? 'student-msg' : 'staff-msg');

function onAcctClick(e) {
    const open = e.target.closest('[data-acct]');
    if (open) {
        const { acct: mode, role, id } = open.dataset;
        const ui = acctUi(role, id);
        ui.mode = ui.mode === mode ? null : mode;
        acctRedraw(role);
        if (ui.mode === 'stop') document.getElementById('as-' + id)?.focus();
        if (ui.mode === 'delete') document.getElementById('ad-' + id)?.focus();
        return;
    }
    const del = e.target.closest('[data-acct-delete]');
    if (del) return deleteAcct(del.dataset.acctDelete, del.dataset.id);
    const cancel = e.target.closest('[data-acct-cancel]');
    if (cancel) {
        acctUi(cancel.dataset.acctCancel, cancel.dataset.id).mode = null;
        return acctRedraw(cancel.dataset.acctCancel);
    }
    const confirmBtn = e.target.closest('[data-acct-confirm]');
    if (confirmBtn) return confirmAcct(confirmBtn.dataset.role, confirmBtn.dataset.id, confirmBtn.dataset.acctConfirm === 'stop');
}

function onAcctInput(e) {
    // Delete: the typed ID switches the button on only when it matches exactly (the database checks it again).
    const typed = e.target.closest('[data-acct-typed]');
    if (typed) {
        const { acctTyped: tRole, id: tId } = typed.dataset;
        const ui = acctUi(tRole, tId);
        ui.typed = typed.value;
        const row = (tRole === 'student' ? STUDENTS : STAFF).find(r => r.id === tId);
        const btn = document.querySelector(`[data-acct-delete="${CSS.escape(tRole)}"][data-id="${CSS.escape(tId)}"]`);
        if (btn) btn.disabled = !CurriculogicAccountStop.deleteConfirmMatches(typed.value, CurriculogicAccountStop.deleteIdentifier(tRole, row));
        const err = document.querySelector(`[data-acct-error="${CSS.escape(tRole + ':' + tId)}"]`);
        if (err) err.hidden = true;
        return;
    }
    const box = e.target.closest('[data-acct-reason]');
    if (!box) return;
    const { acctReason: role, id } = box.dataset;
    acctUi(role, id).reason = box.value;
    const count = document.querySelector(`[data-acct-count="${CSS.escape(role + ':' + id)}"]`);
    if (count) count.textContent = `${box.value.length}/${CurriculogicAccountStop.REASON_MAX}`;
    const err = document.querySelector(`[data-acct-error="${CSS.escape(role + ':' + id)}"]`);
    if (err) err.hidden = true;
}

async function confirmAcct(role, id, stop) {
    if (ACCT_BUSY) return;
    const ui = acctUi(role, id);
    const row = (role === 'student' ? STUDENTS : STAFF).find(r => r.id === id);
    if (!row) return;

    if (stop) {
        const problem = CurriculogicAccountStop.reasonProblem(ui.reason);
        if (problem) {
            const err = document.querySelector(`[data-acct-error="${CSS.escape(role + ':' + id)}"]`);
            if (err) { err.textContent = problem; err.hidden = false; }
            return;
        }
    }

    ACCT_BUSY = true;
    const box = acctMsgBox(role);
    try {
        if (PREVIEW) {
            const seq = PREVIEW_STOP_LOG.length + 1;
            PREVIEW_STOP_LOG.push({ role, target_id: id, action: stop ? 'stop' : 'restore', seq });
        } else {
            const { error } = await supabase.rpc('set_account_stopped', {
                p_role: role, p_target: id, p_stop: stop, p_reason: stop ? ui.reason.trim() : null,
            });
            if (error) { showMsg(box, error.message); return; }
        }
        row.is_approved = !stop;
        delete ACCT_UI[acctKey(role, id)];
        await loadStopLog();
        showMsg(box, stop
            ? `${fullName(row)} is stopped. They cannot sign in until you restore them.`
            : `${fullName(row)} is restored and can sign in again.`, 'success');
        acctRedraw(role);
    } catch (err) {
        console.error('stop/restore failed:', err);
        showMsg(box, 'Could not save that. ' + err.message);
    } finally {
        ACCT_BUSY = false;
    }
}

/* Delete for good (db/131): only a stopped account, with its ID typed. The database refuses an account that has history
   and says why; that message is shown as it is. */
async function deleteAcct(role, id) {
    if (ACCT_BUSY) return;
    const ui = acctUi(role, id);
    const list = role === 'student' ? STUDENTS : STAFF;
    const row = list.find(r => r.id === id);
    if (!row) return;
    const ident = CurriculogicAccountStop.deleteIdentifier(role, row);
    if (!CurriculogicAccountStop.deleteConfirmMatches(ui.typed, ident)) return;

    ACCT_BUSY = true;
    const box = acctMsgBox(role);
    const name = fullName(row);
    try {
        if (!PREVIEW) {
            const { error } = await supabase.rpc('delete_account', { p_role: role, p_target: id, p_confirm: ui.typed.trim() });
            if (error) {
                const err = document.querySelector(`[data-acct-error="${CSS.escape(role + ':' + id)}"]`);
                if (err) { err.textContent = error.message; err.hidden = false; } else showMsg(box, error.message);
                return;
            }
        }
        const at = list.findIndex(r => r.id === id);
        if (at >= 0) list.splice(at, 1);
        delete ACCT_UI[acctKey(role, id)];
        await loadStopLog();
        showMsg(box, `${name} was deleted.`, 'success');
        acctRedraw(role);
    } catch (err) {
        console.error('delete failed:', err);
        showMsg(box, 'Could not delete that. ' + err.message);
    } finally {
        ACCT_BUSY = false;
    }
}

$('student-body')?.addEventListener('click', onAcctClick);
$('student-body')?.addEventListener('input', onAcctInput);
$('staff-body')?.addEventListener('click', onAcctClick);
$('staff-body')?.addEventListener('input', onAcctInput);


/* ---------- staff listing ---------- */

function filteredStaff() {
    const term   = ($('staff-search')?.value || '').trim().toLowerCase();
    const filter = $('staff-filter')?.value || 'all';

    return STAFF.filter((s) => {
        if (filter !== 'all' && s.role !== filter) return false;
        if (!term) return true;
        // Name, email and employee ID, the role ("faculty", "registrar", "department"), and every programme the person
        // covers (its code and its name: "BSIT", "computer science").
        const programmes = staffProgramIds(s).map(id => PROGRAMS.find(p => p.id === id)).filter(Boolean)
            .map(p => p.code + ' ' + p.name);
        return [s.first_name, s.last_name, s.email, s.employee_id, s.role, ...programmes]
            .filter(Boolean).join(' ').toLowerCase().includes(term);
    });
}

const ROLE_PILLS = {
    faculty:    '<span class="pill info role-pill">Faculty</span>',
    registrar:  '<span class="pill ok role-pill">Registrar</span>',
    department: '<span class="pill waiting role-pill">Department</span>',
};

const STAFF_PAGE_SIZE = 20;
let STAFF_PAGE = 1;

/* Tick boxes in Staff management (db/129): the accounts the admin has ticked, one role at a time, kept across pages.
   Only faculty and registrars can be ticked: a Department account is changed one person at a time. */
const BULK_ROLES = ['faculty', 'registrar'];
const STAFF_SEL = { role: null, ids: new Set() };

function clearStaffSelection() { STAFF_SEL.role = null; STAFF_SEL.ids.clear(); }

/* The ticked accounts that still exist, so a stale tick (an account deleted since) is never sent. */
function selectedStaff() {
    return STAFF.filter(s => s.role === STAFF_SEL.role && STAFF_SEL.ids.has(s.id));
}

function renderStaff() {
    const body  = $('staff-body');
    const count = $('staff-count');
    if (!body) return;

    const list = filteredStaff();

    // 20 staff a page; a search or filter change goes back to page 1.
    const pages = Math.max(1, Math.ceil(list.length / STAFF_PAGE_SIZE));
    STAFF_PAGE = Math.min(Math.max(1, STAFF_PAGE), pages);
    const from = (STAFF_PAGE - 1) * STAFF_PAGE_SIZE;
    const shown = list.slice(from, from + STAFF_PAGE_SIZE);

    if (count) {
        count.textContent = STAFF.length
            ? `${list.length} of ${STAFF.length}`
            : '';
    }

    if (STAFF.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-users-slash" aria-hidden="true"></i>
                <h3>No staff accounts yet</h3>
                <p>Create the first staff account using the <a href="#accounts" class="link-quiet">Create account</a> tab.</p>
            </div>`;
        return;
    }

    if (list.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <h3>No matches</h3>
                <p>No staff account matches that search or filter.</p>
            </div>`;
        return;
    }

    // Select-all follows the role filter and covers every page of it, not just the 20 shown.
    const roleFilter = $('staff-filter')?.value || 'all';
    const pickable = BULK_ROLES.includes(roleFilter) ? list : [];
    const allPicked = pickable.length > 0 && STAFF_SEL.role === roleFilter && pickable.every(s => STAFF_SEL.ids.has(s.id));
    const picked = selectedStaff();
    const roleNoun = (MULTI_ROLES[STAFF_SEL.role]?.noun ?? 'account');

    // Visible "Select all" buttons: one per role that is in the list (all roles shows both). They follow the search and
    // the role filter and cover every page, and a role whose accounts are all ticked says so instead of offering again.
    const pickButtons = BULK_ROLES.filter(r => roleFilter === 'all' || roleFilter === r).map(r => {
        const mine = list.filter(s => s.role === r);
        if (!mine.length) return '';
        const noun = r === 'registrar' ? 'registrars' : 'faculty';
        const every = STAFF_SEL.role === r && mine.every(s => STAFF_SEL.ids.has(s.id));
        return every
            ? `<span class="bulk-all-done"><i class="fa-solid fa-check" aria-hidden="true"></i> All ${mine.length} ${escapeHtml(noun)} selected</span>`
            : `<button type="button" class="btn-small" data-bulk-selectrole="${escapeHtml(r)}">Select all ${escapeHtml(noun)} (${mine.length})</button>`;
    }).join('');

    body.innerHTML = `
        ${pickButtons ? `<div class="bulk-pickrow">${pickButtons}</div>` : ''}
        ${picked.length ? `
        <div class="bulk-bar" role="region" aria-label="Selected accounts">
            <span class="bulk-bar-text"><strong>${picked.length}</strong> ${escapeHtml(roleNoun)} account${picked.length === 1 ? '' : 's'} selected</span>
            <button type="button" class="btn-primary btn-small" data-bulk-open>Set programmes…</button>
            <button type="button" class="btn-small" data-bulk-clear>Clear</button>
        </div>` : ''}
        <div class="table-wrap">
            <table class="data-table">
                <thead>
                    <tr>
                        <th class="col-pick"><input type="checkbox" data-bulk-all ${pickable.length ? '' : 'disabled'} ${allPicked ? 'checked' : ''}
                            aria-label="Select all ${escapeHtml(roleFilter)} accounts in this list"
                            title="${pickable.length ? `Select all ${pickable.length} ${escapeHtml(roleFilter)} account${pickable.length === 1 ? '' : 's'} in this list` : 'Choose Faculty or Registrar in the role filter to select them all'}"></th>
                        <th>Employee ID</th>
                        <th>Name</th>
                        <th>Email</th>
                        <th>Role</th>
                        <th>Programme</th>
                        <th>Status</th>
                        <th>Created</th>
                        <th></th>
                    </tr>
                </thead>
                <tbody>
                    ${shown.map(s => {
                        const state = CurriculogicAccountStop.accountState(s.role, s, STOPPED);
                        const badge = CurriculogicAccountStop.stateBadge(s.role, state);
                        const isPicked = STAFF_SEL.role === s.role && STAFF_SEL.ids.has(s.id);
                        return `
                        <tr${isPicked ? ' class="is-picked"' : ''}>
                            <td class="col-pick">${BULK_ROLES.includes(s.role)
                                ? `<input type="checkbox" data-bulk-pick="${escapeHtml(s.id)}" data-role="${escapeHtml(s.role)}" ${isPicked ? 'checked' : ''} aria-label="Select ${escapeHtml(fullName(s) || s.employee_id || 'this account')}">`
                                : ''}</td>
                            <td class="mono">${escapeHtml(s.employee_id || '—')}</td>
                            <td><strong>${escapeHtml(fullName(s) || '—')}</strong></td>
                            <td class="dim">${escapeHtml(s.email || '—')}</td>
                            <td>${ROLE_PILLS[s.role] || '—'}</td>
                            <td>${staffProgramCell(s)}</td>
                            <td><span class="pill ${badge.kind}">${escapeHtml(badge.label)}</span></td>
                            <td class="dim">${daysAgo(s.created_at)}</td>
                            <td>${acctActionCell(s.role, s, state)}</td>
                        </tr>
                        ${acctPanelRow(s.role, s, state, 9)}`;
                    }).join('')}
                </tbody>
            </table>
        </div>
        ${pages > 1 ? `
        <div class="pager">
            <span class="dim">${from + 1}–${from + shown.length} of ${list.length}</span>
            <span class="pager-btns">
                <button type="button" class="btn-small" data-staff-page="prev" ${STAFF_PAGE === 1 ? 'disabled' : ''}>Previous</button>
                <span class="pager-now">Page ${STAFF_PAGE} of ${pages}</span>
                <button type="button" class="btn-small" data-staff-page="next" ${STAFF_PAGE === pages ? 'disabled' : ''}>Next</button>
            </span>
        </div>` : ''}`;
}

/* Which programme a staff member belongs to (db/030 -- one per account,
   same shape as a student's). For faculty specifically, this is also
   which students' advising requests reach them for review
   (is_adviser_of_student compares program_id directly). */
/* Faculty (db/107) and Department (db/114) can cover several programmes of ONE college; Registrar (db/110) any programmes.
   All three are edited in the same dialog. */
const MULTI_ROLES = {
    faculty:   { rpc: 'set_faculty_programs',   idArg: 'p_faculty_id',   table: 'faculty_staff',   oneCollege: true,  noun: 'faculty',   label: 'Faculty' },
    registrar: { rpc: 'set_registrar_programs', idArg: 'p_registrar_id', table: 'registrar_staff', oneCollege: false, noun: 'registrar', label: 'Registrar' },
    // A dean: a Department account over related programmes (one college).
    department: { rpc: 'set_department_programs', idArg: 'p_department_id', table: 'department_staff', oneCollege: true, noun: 'department', label: 'Department' },
};

/* Every programme this account covers, main one first. */
function staffProgramIds(s) {
    const ids = MULTI_ROLES[s.role] && Array.isArray(s.programs) && s.programs.length
        ? [...s.programs]
        : (s.program_id != null ? [s.program_id] : []);
    const code = (id) => String(PROGRAMS.find(p => p.id === id)?.code ?? '');
    return ids.sort((a, b) => ((b === s.program_id) - (a === s.program_id)) || code(a).localeCompare(code(b)));
}

function staffProgramCell(s) {
    if (!PROGRAMS_READY) {
        return '<span class="dim" title="Programs could not be loaded">Not set up</span>';
    }

    const mine = PROGRAMS.find(p => p.id === s.program_id);
    const covered = MULTI_ROLES[s.role] ? staffProgramIds(s).map(id => PROGRAMS.find(p => p.id === id)).filter(Boolean) : [];

    // One row: the programme(s) (fixed-width pills, so every Edit lines up) and its Edit link.
    // A faculty member can cover several; the main one comes first.
    const SHOWN = 3;
    const pillOf = (p, main) => `<span class="pill info${main ? ' is-main' : ''}" title="${escapeHtml(p.name)}${main ? ' (main)' : ''}">${escapeHtml(p.code)}</span>`;
    const pills = covered.length
        ? covered.slice(0, SHOWN).map(p => pillOf(p, covered.length > 1 && p.id === s.program_id)).join('') +
          (covered.length > SHOWN
              ? `<span class="pill-more" title="${escapeHtml(covered.slice(SHOWN).map(p => p.code + ' - ' + p.name).join('\n'))}">+${covered.length - SHOWN}</span>`
              : '')
        : (mine
            ? `<span class="pill info" title="${escapeHtml(mine.name)}">${escapeHtml(mine.code)}</span>`
            : '<span class="pill waiting" title="No programme assigned">None</span>');
    return `
        <div class="prog-cell">
            ${pills}
            <button type="button" class="btn-link prog-edit-btn" data-program-edit="${escapeHtml(s.id)}" data-role="${escapeHtml(s.role)}">
                <i class="fa-solid fa-pen" aria-hidden="true"></i> Edit
            </button>
        </div>`;
}

/* The whole list is replaced through set_faculty_programs (db/107), set_registrar_programs (db/110) or
   set_department_programs (db/114). There is no limit on accounts per programme (db/134).
   Returns { ok, error }. The dialog shows the error; the page shows the success line. */
async function saveStaffPrograms(role, staffId, ids, main) {
    const cfg = MULTI_ROLES[role];
    const staff = cfg && STAFF.find(s => s.id === staffId && s.role === role);
    if (!staff) return { ok: false, error: 'That account is no longer in the list.' };
    if (!ids.length) return { ok: false, error: 'Choose at least one programme.' };
    const wantMain = ids.includes(main) ? main : ids[0];

    const done = () => {
        staff.programs = [...ids];
        staff.program_id = wantMain;
        renderStaff();
    };

    if (PREVIEW || !supabase) {
        done();
        showMsg('staff-msg', 'Programmes updated (preview only, not saved).', 'success');
        return { ok: true };
    }

    const { error } = await supabase.rpc(cfg.rpc, { [cfg.idArg]: staffId, p_program_ids: ids });
    if (error) {
        console.warn(role + ' programmes update failed:', error.message);
        return { ok: false, error: /maximum of/.test(error.message) ? error.message : 'Could not update the programmes. Please try again.' };
    }

    // The function keeps the current main programme if it is still covered, else takes the first. Move it if asked.
    const keptMain = ids.includes(staff.program_id) ? staff.program_id : ids[0];
    if (wantMain !== keptMain) {
        const { error: mainError } = await supabase.from(cfg.table).update({ program_id: wantMain }).eq('id', staffId);
        if (mainError) {
            console.warn('main programme update failed:', mainError.message);
            staff.programs = [...ids];
            staff.program_id = keptMain;
            renderStaff();
            return { ok: false, error: 'The programmes were saved, but the main programme could not be changed.' };
        }
    }
    done();
    showMsg('staff-msg', 'Programmes updated.', 'success');
    return { ok: true };
}

/* ---------- the programmes dialog (faculty, registrar and department) ----------
   Tick every programme the person covers, grouped by college, and star the main one. Faculty and Department are
   limited to one college; a Registrar is not. */
const PD = { staff: null, chosen: new Set(), main: null, start: '', search: '', busy: false };
const pdOriginal = () => staffProgramIds(PD.staff);

const collegeKey = (p) => String(p?.college ?? '').trim().toLowerCase();

/* The college the ticked programmes belong to; null while nothing is ticked, so any college can be started. */
function pdCollege() {
    for (const id of PD.chosen) {
        const p = PROGRAMS.find(x => x.id === id);
        if (p) return collegeKey(p);
    }
    return null;
}

function pdKey() { return [...PD.chosen].sort((a, b) => a - b).join(',') + '|' + PD.main; }

function pdRender() {
    const list = $('prog-dlg-list');
    if (!list) return;
    const term = PD.search.trim().toLowerCase();
    const rows = PROGRAMS.filter(p => !term || (p.code + ' ' + p.name).toLowerCase().includes(term));
    const colleges = [...new Set(rows.map(p => p.college || 'Other'))].sort((x, y) => x.localeCompare(y));

    list.innerHTML = colleges.length ? colleges.map(c => `
        <div class="prog-dlg-group">${escapeHtml(c)}</div>
        ${rows.filter(p => (p.college || 'Other') === c).sort((x, y) => x.code.localeCompare(y.code)).map(p => {
            const on = PD.chosen.has(p.id);
            const lock = MULTI_ROLES[PD.staff.role].oneCollege ? pdCollege() : null;
            const otherCollege = !on && lock !== null && collegeKey(p) !== lock;
            const isMain = on && PD.main === p.id;
            return `
            <div class="prog-dlg-row${on ? ' is-on' : ''}${otherCollege ? ' is-full' : ''}">
                <label class="prog-dlg-pick">
                    <input type="checkbox" data-pd-pick="${p.id}" ${on ? 'checked' : ''} ${otherCollege ? 'disabled' : ''}>
                    <span class="prog-dlg-code">${escapeHtml(p.code)}</span>
                    <span class="prog-dlg-name">${escapeHtml(p.name)}</span>
                </label>
                ${otherCollege ? '<span class="prog-dlg-full prog-dlg-other" title="Programmes covered together must be from one college">Different college</span>' : ''}
                ${on ? `<button type="button" class="prog-dlg-star${isMain ? ' is-main' : ''}" data-pd-main="${p.id}"
                        aria-pressed="${isMain}" title="${isMain ? 'Main programme' : 'Make this the main programme'}">
                        <i class="fa-${isMain ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i>${isMain ? ' Main' : ''}</button>` : ''}
            </div>`;
        }).join('')}`).join('')
        : '<p class="prog-dlg-empty">No programme matches that search.</p>';

    const n = PD.chosen.size;
    $('prog-dlg-count').textContent = n ? `${n} selected` : 'Pick at least one programme';
    $('prog-dlg-save').disabled = PD.busy || n === 0 || pdKey() === PD.start;
}

function openProgramDialog(staffId, role = 'faculty') {
    const staff = MULTI_ROLES[role] && STAFF.find(s => s.id === staffId && s.role === role);
    const dlg = $('prog-dialog');
    if (!staff || !dlg) return;
    PD.staff = staff;
    PD.chosen = new Set(staffProgramIds(staff));
    PD.main = PD.chosen.has(staff.program_id) ? staff.program_id : [...PD.chosen][0] ?? null;
    PD.start = pdKey();
    PD.search = '';
    PD.busy = false;
    $('prog-dlg-search').value = '';
    $('prog-dlg-title').textContent = 'Programmes for ' + (fullName(staff) || 'this account');
    $('prog-dlg-sub').textContent = [MULTI_ROLES[role].label, staff.employee_id].filter(Boolean).join(' \u00b7 ');
    $('prog-dlg-hint-text').textContent = role === 'department'
        ? 'A Department account (a dean) can cover related programmes only: all from one college. To move to another college, untick everything first.'
        : MULTI_ROLES[role].oneCollege
            ? 'An adviser can cover related programmes only: all from one college. To move to another college, untick everything first.'
            : 'A registrar can cover any programmes, from any college.';
    const msg = $('prog-dlg-msg'); msg.hidden = true; msg.textContent = '';
    pdRender();
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

function closeProgramDialog() {
    const dlg = $('prog-dialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
    PD.staff = null;
}

$('prog-dlg-list')?.addEventListener('change', (e) => {
    const box = e.target.closest('[data-pd-pick]');
    if (!box) return;
    const id = Number(box.dataset.pdPick);
    if (box.checked) { PD.chosen.add(id); if (PD.main == null) PD.main = id; }
    else {
        PD.chosen.delete(id);
        if (PD.main === id) PD.main = [...PD.chosen].sort((a, b) => a - b)[0] ?? null;
    }
    const msg = $('prog-dlg-msg'); msg.hidden = true;
    pdRender();
});
$('prog-dlg-list')?.addEventListener('click', (e) => {
    const star = e.target.closest('[data-pd-main]');
    if (!star) return;
    PD.main = Number(star.dataset.pdMain);
    pdRender();
});
$('prog-dlg-search')?.addEventListener('input', (e) => { PD.search = e.target.value; pdRender(); });
$('prog-dlg-close')?.addEventListener('click', closeProgramDialog);
$('prog-dlg-cancel')?.addEventListener('click', closeProgramDialog);
$('prog-dialog')?.addEventListener('click', (e) => { if (e.target === e.currentTarget) closeProgramDialog(); });
$('prog-dlg-form')?.addEventListener('submit', (e) => e.preventDefault());
$('prog-dlg-save')?.addEventListener('click', async () => {
    if (!PD.staff || PD.busy) return;
    PD.busy = true;
    const btn = $('prog-dlg-save'); btn.disabled = true; btn.textContent = 'Saving\u2026';
    const result = await saveStaffPrograms(PD.staff.role, PD.staff.id, [...PD.chosen], PD.main);
    btn.textContent = 'Save changes';
    PD.busy = false;
    if (result.ok) return closeProgramDialog();
    const msg = $('prog-dlg-msg');
    msg.textContent = result.error; msg.hidden = false;
    pdRender();
});

$('staff-body')?.addEventListener('click', (e) => {
    const pg = e.target.closest('[data-staff-page]');
    if (pg) {
        if (pg.disabled) return;
        STAFF_PAGE += pg.dataset.staffPage === 'next' ? 1 : -1;
        return renderStaff();
    }

    const edit = e.target.closest('[data-program-edit]');
    if (edit && MULTI_ROLES[edit.dataset.role]) return openProgramDialog(edit.dataset.programEdit, edit.dataset.role);
});

$('staff-search')?.addEventListener('input', () => { STAFF_PAGE = 1; renderStaff(); });
$('staff-filter')?.addEventListener('change', () => { STAFF_PAGE = 1; renderStaff(); });

/* ---------- tick many accounts, set their programmes in one action (db/129) ---------- */

$('staff-body')?.addEventListener('change', (e) => {
    const one = e.target.closest('[data-bulk-pick]');
    if (one) {
        // One role at a time: ticking an account of the other role starts a new selection.
        if (STAFF_SEL.role !== one.dataset.role) { clearStaffSelection(); STAFF_SEL.role = one.dataset.role; }
        if (one.checked) STAFF_SEL.ids.add(one.dataset.bulkPick); else STAFF_SEL.ids.delete(one.dataset.bulkPick);
        if (!STAFF_SEL.ids.size) STAFF_SEL.role = null;
        return renderStaff();
    }

    const all = e.target.closest('[data-bulk-all]');
    if (all) {
        const role = $('staff-filter')?.value || 'all';
        if (!BULK_ROLES.includes(role)) return;
        const ids = filteredStaff().map(s => s.id);
        if (all.checked) { clearStaffSelection(); STAFF_SEL.role = role; ids.forEach(id => STAFF_SEL.ids.add(id)); }
        else clearStaffSelection();
        renderStaff();
    }
});

$('staff-body')?.addEventListener('click', (e) => {
    const sel = e.target.closest('[data-bulk-selectrole]');
    if (sel && BULK_ROLES.includes(sel.dataset.bulkSelectrole)) {
        const role = sel.dataset.bulkSelectrole;
        clearStaffSelection();                     // one role at a time
        STAFF_SEL.role = role;
        filteredStaff().filter(s => s.role === role).forEach(s => STAFF_SEL.ids.add(s.id));
        return renderStaff();
    }
    if (e.target.closest('[data-bulk-clear]')) { clearStaffSelection(); return renderStaff(); }
    if (e.target.closest('[data-bulk-open]')) openBulkDialog();
});

const BD = { role: null, ids: [], chosen: new Set(), mode: 'add', previewKey: null, previewChanged: 0, busy: false, done: false, search: '' };

const bdKey = () => BD.mode + '|' + [...BD.chosen].sort((a, b) => a - b).join(',') + '|' + BD.ids.join(',');

function bdMessage(text) {
    const msg = $('bulk-dlg-msg');
    if (!msg) return;
    msg.textContent = text || '';
    msg.hidden = !text;
}

function bdRender() {
    const list = $('bulk-dlg-list');
    if (!list) return;
    // The search only decides which programmes are shown: a ticked programme that is filtered out stays chosen.
    const term = BD.search.trim().toLowerCase();
    const shown = PROGRAMS.filter(p => !term || (p.code + ' ' + p.name + ' ' + (p.college || '')).toLowerCase().includes(term));
    const colleges = [...new Set(shown.map(p => p.college || 'Other'))].sort((x, y) => x.localeCompare(y));
    list.innerHTML = colleges.length ? colleges.map(c => `
        <div class="prog-dlg-group">${escapeHtml(c)}</div>
        ${shown.filter(p => (p.college || 'Other') === c).sort((x, y) => x.code.localeCompare(y.code)).map(p => `
            <div class="prog-dlg-row${BD.chosen.has(p.id) ? ' is-on' : ''}">
                <label class="prog-dlg-pick">
                    <input type="checkbox" data-bd-pick="${p.id}" ${BD.chosen.has(p.id) ? 'checked' : ''} ${BD.busy || BD.done ? 'disabled' : ''}>
                    <span class="prog-dlg-code">${escapeHtml(p.code)}</span>
                    <span class="prog-dlg-name">${escapeHtml(p.name)}</span>
                </label>
            </div>`).join('')}`).join('')
        : `<p class="prog-dlg-empty">${term ? 'No programme matches that search.' : 'No programmes yet.'}</p>`;

    const n = BD.chosen.size;
    // Apply is greyed until the choice has been previewed and the preview found a change: say what to do next, so it does not look broken.
    const next = window.CurriculogicBulkApplyHint?.nextStep({
        chosen: n, busy: BD.busy, done: BD.done, previewKey: BD.previewKey, key: bdKey(), previewChanged: BD.previewChanged,
    }) ?? '';
    $('bulk-dlg-count').textContent = n ? `${n} programme${n === 1 ? '' : 's'} chosen${next ? ' · ' + next : ''}` : 'Choose at least one programme';
    $('bulk-dlg-preview-btn').disabled = BD.busy || BD.done || n === 0;
    $('bulk-dlg-apply').disabled = BD.busy || BD.done || BD.previewKey !== bdKey() || BD.previewChanged === 0;
    $('bulk-dlg-apply').title = $('bulk-dlg-apply').disabled && next ? next.charAt(0).toUpperCase() + next.slice(1) + '.' : '';
}

/* The answer of bulk_set_staff_programs, as a summary line and a table: who changes, who is skipped and why. */
function bdShowResult(out, applied) {
    const box = $('bulk-dlg-preview');
    const results = Array.isArray(out?.results) ? out.results : [];
    const chip = (r) => r.status === 'changed'
        ? `<span class="pill ok">${applied ? 'Changed' : 'Will change'}</span>`
        : r.status === 'unchanged'
            ? '<span class="pill waiting">Already so</span>'
            : '<span class="pill bad">Skipped</span>';
    const codes = (a) => (Array.isArray(a) && a.length ? a.map(escapeHtml).join(', ') : '—');

    box.innerHTML = `
        <div class="bulk-sum">
            <span>${applied ? 'Done' : 'Preview'}:</span>
            <span>${out.changed} ${applied ? 'changed' : 'will change'}</span>
            <span>· ${out.unchanged} already so</span>
            <span>· ${out.skipped} skipped</span>
        </div>
        <table>
            <thead><tr><th>Account</th><th>Programmes</th><th>Result</th></tr></thead>
            <tbody>${results.map(r => `
                <tr>
                    <td><strong>${escapeHtml(r.name || '—')}</strong><br><span class="dim">${escapeHtml(r.employee_id || '')}</span></td>
                    <td>${codes(r.before)}<span class="bulk-arrow">→</span>${codes(r.after)}</td>
                    <td>${chip(r)}${r.reason ? `<div class="bulk-reason">${escapeHtml(r.reason)}</div>` : ''}</td>
                </tr>`).join('')}
            </tbody>
        </table>`;
    box.hidden = false;
}

function openBulkDialog() {
    const dlg = $('bulk-dialog');
    const picked = selectedStaff();
    if (!dlg || !picked.length) return;

    BD.role = STAFF_SEL.role;
    BD.ids = picked.map(s => s.id).sort();
    BD.chosen = new Set();
    BD.mode = 'add';
    BD.previewKey = null;
    BD.previewChanged = 0;
    BD.busy = false;
    BD.done = false;
    BD.search = '';
    $('bulk-dlg-search').value = '';

    const cfg = MULTI_ROLES[BD.role];
    $('bulk-dlg-title').textContent = `Set programmes for ${picked.length} ${cfg.noun} account${picked.length === 1 ? '' : 's'}`;
    $('bulk-dlg-sub').textContent = cfg.oneCollege
        ? 'Faculty can cover programmes from one college only. Someone who cannot take the change is skipped, with the reason.'
        : 'A registrar can cover programmes from any college.';
    document.querySelectorAll('input[name="bulk-mode"]').forEach(r => { r.checked = r.value === 'add'; r.disabled = false; });
    $('bulk-dlg-cancel').textContent = 'Cancel';
    $('bulk-dlg-preview').hidden = true;
    $('bulk-dlg-preview').innerHTML = '';
    bdMessage('');
    bdRender();
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

function closeBulkDialog() {
    const dlg = $('bulk-dialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
}

/* apply = false: the preview (does the work and undoes it); apply = true: keeps it. Same function, same answer. */
async function bdRun(apply) {
    if (BD.busy || BD.done || !BD.chosen.size) return;
    if (PREVIEW || !supabase) return bdMessage('This is the preview page: nothing can be saved here.');

    BD.busy = true;
    bdMessage('');
    bdRender();
    $(apply ? 'bulk-dlg-apply' : 'bulk-dlg-preview-btn').textContent = apply ? 'Applying…' : 'Checking…';

    const key = bdKey();
    const { data, error } = await supabase.rpc('bulk_set_staff_programs', {
        p_role: BD.role, p_staff_ids: BD.ids, p_mode: BD.mode, p_program_ids: [...BD.chosen], p_apply: apply,
    });

    BD.busy = false;
    $('bulk-dlg-apply').textContent = 'Apply';
    $('bulk-dlg-preview-btn').textContent = 'Preview';

    if (error || !data) {
        console.warn('bulk programmes failed:', error?.message);
        bdMessage(/Only an administrator/.test(error?.message ?? '')
            ? 'Only the System Administrator can change programmes.'
            : 'Could not do that. Please try again.');
        return bdRender();
    }

    bdShowResult(data, apply);

    if (!apply) {
        BD.previewKey = key;
        BD.previewChanged = data.changed;
        if (!data.changed) bdMessage('Nothing would change, so there is nothing to apply.');
        return bdRender();
    }

    BD.done = true;
    document.querySelectorAll('input[name="bulk-mode"]').forEach(r => { r.disabled = true; });
    $('bulk-dlg-cancel').textContent = 'Close';
    clearStaffSelection();
    await loadStaff(true);
    showMsg('staff-msg',
        `Programmes updated for ${data.changed} account${data.changed === 1 ? '' : 's'}` +
        (data.skipped ? `; ${data.skipped} skipped.` : '.'),
        'success');
    bdRender();
}

$('bulk-dlg-list')?.addEventListener('change', (e) => {
    const pick = e.target.closest('[data-bd-pick]');
    if (!pick) return;
    const id = Number(pick.dataset.bdPick);
    if (pick.checked) BD.chosen.add(id); else BD.chosen.delete(id);
    BD.previewKey = null;          // what was previewed is no longer what is chosen
    BD.previewChanged = 0;
    $('bulk-dlg-preview').hidden = true;
    bdMessage('');
    bdRender();
});

$('bulk-dlg-form')?.addEventListener('change', (e) => {
    if (!e.target.matches('input[name="bulk-mode"]')) return;
    BD.mode = e.target.value;
    BD.previewKey = null;
    BD.previewChanged = 0;
    $('bulk-dlg-preview').hidden = true;
    bdMessage('');
    bdRender();
});

$('bulk-dlg-search')?.addEventListener('input', (e) => { BD.search = e.target.value; bdRender(); });

$('bulk-dlg-preview-btn')?.addEventListener('click', () => bdRun(false));
$('bulk-dlg-apply')?.addEventListener('click', () => bdRun(true));
$('bulk-dlg-cancel')?.addEventListener('click', closeBulkDialog);
$('bulk-dlg-close')?.addEventListener('click', closeBulkDialog);


/* ---------- students listing ---------- */

function filteredStudents() {
    const term   = ($('student-search')?.value || '').trim().toLowerCase();
    const filter = $('student-filter')?.value || 'all';

    return STUDENTS.filter((s) => {
        // 'approved' now means active: a stopped student is approved on paper but has no access.
        const state = CurriculogicAccountStop.accountState('student', s, STOPPED);
        const status = state === 'active' ? 'approved' : state;
        if (filter !== 'all' && status !== filter) return false;
        if (!term) return true;
        return [s.first_name, s.last_name, s.student_id, s.email]
            .filter(Boolean).join(' ').toLowerCase().includes(term);
    });
}

const STUDENT_PAGE_SIZE = 20;
let STUDENT_PAGE = 1;

function renderStudents() {
    const body  = $('student-body');
    const count = $('student-count');
    if (!body) return;

    const list = filteredStudents();

    // 20 students a page; a search or filter change goes back to page 1.
    const pages = Math.max(1, Math.ceil(list.length / STUDENT_PAGE_SIZE));
    STUDENT_PAGE = Math.min(Math.max(1, STUDENT_PAGE), pages);
    const from = (STUDENT_PAGE - 1) * STUDENT_PAGE_SIZE;
    const shown = list.slice(from, from + STUDENT_PAGE_SIZE);

    if (count) {
        count.textContent = STUDENTS.length
            ? `${list.length} of ${STUDENTS.length}`
            : '';
    }

    if (STUDENTS.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-user-graduate" aria-hidden="true"></i>
                <h3>No students yet</h3>
                <p>Student accounts will appear here once they register.</p>
            </div>`;
        return;
    }

    if (list.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <h3>No matches</h3>
                <p>No student matches that search or filter.</p>
            </div>`;
        return;
    }

    body.innerHTML = `
        <div class="table-wrap">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Student ID</th>
                        <th>Name</th>
                        <th>Programme</th>
                        <th>Curriculum</th>
                        <th>Email</th>
                        <th>Status</th>
                        <th>EDP list</th>
                        <th>Requested</th>
                        <th></th>
                    </tr>
                </thead>
                <tbody>
                    ${shown.map(s => {
                        const state = CurriculogicAccountStop.accountState('student', s, STOPPED);
                        const badge = CurriculogicAccountStop.stateBadge('student', state);
                        return `
                        <tr>
                            <td class="mono">${escapeHtml(s.student_id || '—')}</td>
                            <td><strong>${escapeHtml(fullName(s) || '—')}</strong></td>
                            <td>${escapeHtml(PROGRAMS.find(p => p.id === s.program_id)?.code || '—')}</td>
                            <td>${curriculumCell(s)}</td>
                            <td class="dim">${escapeHtml(s.email || '—')}</td>
                            <td><span class="pill ${badge.kind}">${escapeHtml(badge.label)}</span></td>
                            <td>${edpPill(s)}</td>
                            <td class="dim">${daysAgo(s.created_at)}</td>
                            <td>${acctActionCell('student', s, state)}${curriculumButton(s)}</td>
                        </tr>
                        ${acctPanelRow('student', s, state, 9)}
                        ${curriculumPanelRow(s, 9)}`;
                    }).join('')}
                </tbody>
            </table>
        </div>
        ${pages > 1 ? `
        <div class="pager">
            <span class="dim">${from + 1}–${from + shown.length} of ${list.length}</span>
            <span class="pager-btns">
                <button type="button" class="btn-small" data-student-page="prev" ${STUDENT_PAGE === 1 ? 'disabled' : ''}>Previous</button>
                <span class="pager-now">Page ${STUDENT_PAGE} of ${pages}</span>
                <button type="button" class="btn-small" data-student-page="next" ${STUDENT_PAGE === pages ? 'disabled' : ''}>Next</button>
            </span>
        </div>` : ''}`;

    ensureStudentEdpStatus(shown);
}

/* ---- Curriculum of a student ----
   Chosen when the account is created; afterwards only the System Administrator can change it (db/106), and every
   change goes to the audit log. Only published curricula are offered: a draft is never given to a student. */
let CURR_OPEN = null;    // student uuid whose Change box is open

function curriculumCell(s) {
    const c = CURRICULUM_BY_ID.get(s.prospectus_id);
    return c ? `${c.year}–${Number(c.year) + 1}${c.active ? '' : ' <span class="dim">(older)</span>'}` : '<span class="dim">—</span>';
}

const curriculumButton = (s) => s.program_id && (s.approval_status ?? 'pending') === 'approved'
    ? ` <button type="button" class="btn-small" data-curr-open="${escapeHtml(String(s.id))}" aria-expanded="${CURR_OPEN === s.id}">Curriculum</button>` : '';

function curriculumPanelRow(s, colspan) {
    if (CURR_OPEN !== s.id) return '';
    const years = [...(CURRICULA?.get(s.program_id) ?? [])].sort((a, b) => b - a);
    const now = CURRICULUM_BY_ID.get(s.prospectus_id)?.year;
    return `<tr class="acct-panel"><td colspan="${colspan}"><div class="curr-change">
        <label class="dim" for="curr-pick">Move ${escapeHtml(fullName(s))} to</label>
        <select id="curr-pick">${years.map(y => `<option value="${y}"${Number(y) === Number(now) ? ' selected' : ''}>${y}–${y + 1}</option>`).join('')}</select>
        <button type="button" class="btn-accent btn-small" data-curr-save="${escapeHtml(String(s.id))}">Save</button>
        <button type="button" class="btn-small" data-curr-cancel>Cancel</button>
        <p class="dim curr-note">Only published curricula are listed. The change is written to the audit log, and the student's progress and degree audit use the new curriculum.</p>
        <p class="curr-msg" id="curr-msg" role="status"></p></div></td></tr>`;
}

async function saveCurriculum(id) {
    const s = STUDENTS.find(x => String(x.id) === String(id));
    const pick = $('curr-pick');
    const msg = $('curr-msg');
    if (!s || !pick) return;
    const year = Number(pick.value);
    if (!year) { if (msg) msg.textContent = 'This programme has no published curriculum.'; return; }
    if (year === Number(CURRICULUM_BY_ID.get(s.prospectus_id)?.year)) { if (msg) msg.textContent = 'The student is already on that curriculum.'; return; }
    try {
        if (!PREVIEW) {
            const { data, error } = await supabase.rpc('set_student_curriculum', { p_student_id: s.student_id, p_year: year });
            if (error) throw new Error(error.message);
            s.prospectus_id = data;
        }
        CURR_OPEN = null;
        showMsg('student-msg', `${fullName(s)} is now on the ${year}–${year + 1} curriculum. The change is in the audit log.`, 'success');
        renderStudents();
    } catch (err) {
        if (msg) msg.textContent = 'Could not change it. ' + err.message;
    }
}

$('student-body')?.addEventListener('click', (e) => {
    const open = e.target.closest('[data-curr-open]');
    if (open) { CURR_OPEN = CURR_OPEN === open.dataset.currOpen ? null : open.dataset.currOpen; renderStudents(); return; }
    if (e.target.closest('[data-curr-cancel]')) { CURR_OPEN = null; renderStudents(); return; }
    const save = e.target.closest('[data-curr-save]');
    if (save) saveCurriculum(save.dataset.currSave);
});

/* Is each student on the EDP list (db/086)? Asked only for the page on screen, then the table is drawn
   again with the badges. Forgotten whenever the list changes. A failed lookup shows no badge. */
const STUDENT_EDP = {};         // student uuid -> 'on_list' | 'not_on_list' | 'no_list'

const edpPill = (s) => {
    const b = CurriculogicExpectedStudents.statusBadge(STUDENT_EDP[s.id]);
    return b.kind ? `<span class="pill ${b.kind}">${escapeHtml(b.label)}</span>` : '<span class="dim">—</span>';
};

async function ensureStudentEdpStatus(rows) {
    const want = rows.map(s => s.id).filter(id => !(id in STUDENT_EDP));
    if (PREVIEW || !supabase || want.length === 0) return;
    const { data, error } = await supabase.rpc('edp_status', { p_ids: want });
    if (error) { console.warn('EDP status lookup failed:', error.message); return; }
    for (const id of want) STUDENT_EDP[id] = null;    // asked once, even if no row comes back
    for (const row of data ?? []) STUDENT_EDP[row.student_uuid] = row.status;
    renderStudents();
}

const forgetStudentEdp = () => { for (const k of Object.keys(STUDENT_EDP)) delete STUDENT_EDP[k]; };

$('student-search')?.addEventListener('input', () => { STUDENT_PAGE = 1; renderStudents(); });
$('student-filter')?.addEventListener('change', () => { STUDENT_PAGE = 1; renderStudents(); });
$('student-body')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-student-page]');
    if (!b || b.disabled) return;
    STUDENT_PAGE += b.dataset.studentPage === 'next' ? 1 : -1;
    renderStudents();
});


/* ---------- create single account ---------- */


async function createAccount() {
    const boxId = 'create-msg';
    showMsg(boxId, '');

    const first      = CurriculogicNameRules.clean($('a-first-name').value);
    const last       = CurriculogicNameRules.clean($('a-last-name').value);
    // Only a student has a middle name on record (staff tables have no such column).
    const middle     = $('a-role').value === 'student' ? CurriculogicNameRules.clean($('a-middle-name')?.value) : '';
    const email      = CurriculogicEmailRules.clean($('a-email').value);
    const studentId  = $('a-student-id')?.value.trim() ?? '';
    // The official employee ID of faculty, registrar and department staff; blank means "assign one" (db/115).
    const employeeId = ['faculty', 'registrar', 'department'].includes($('a-role').value)
        ? ($('a-employee-id')?.value ?? '').trim().toUpperCase() : '';
    const yearLevel  = $('a-year-level')?.value ?? '';
    const curriculumYear = $('a-curriculum-year')?.value ?? '';
    const role       = $('a-role').value;
    const password   = $('a-password').value;
    const confirm    = $('a-confirm').value;
    // "link": no password is typed; the person is emailed a one-time link to
    // choose their own (db/072). "password": the old way, a temporary password
    // the admin hands over, kept for when email is not set up.
    const sendLink   = signInMode() === 'link';

    // Validation. Employee ID is only meaningful for staff roles; a
    // student has no employee record at all, so requiring it here was
    // what made the single-account form unable to create a student even
    // after "University Student" is selectable in the dropdown.
    const firstProblem = CurriculogicNameRules.problem(first, 'first name');
    if (firstProblem) return showMsg(boxId, firstProblem);
    const lastProblem = CurriculogicNameRules.problem(last, 'last name');
    if (lastProblem) return showMsg(boxId, lastProblem);
    const middleProblem = CurriculogicNameRules.middleProblem(middle);
    if (middleProblem) return showMsg(boxId, middleProblem);
    if (!email)     return showMsg(boxId, 'Enter an email address.');
    const emailProblem = CurriculogicEmailRules.problem(email);
    if (emailProblem) return showMsg(boxId, emailProblem);

    // Staff (faculty, registrar, department) may be given their official EMP- ID here; left blank, the database
    // assigns the next number when the account is created (db/115).
    if (employeeId && !STAFF_EMPLOYEE_ID.test(employeeId)) return showMsg(boxId, `The employee ID must be ${STAFF_EMPLOYEE_ID_HELP}`);
    // A student with no ID yet is fine: leave it blank and the database
    // issues one (db/045). A typed ID is checked there (8 digits, unique).

    // Every role in this form belongs to exactly one programme (db/030) --
    // a student's decides their curriculum, and a staff role's decides
    // what the account covers. Every role here needs one chosen, never
    // assumed.
    const wholeOffice = role === 'registrar' && !($('a-program')?.value ?? '');
    const pc = wholeOffice ? { value: '' } : resolveProgramCode($('a-program')?.value ?? '');
    if (pc.error) return showMsg(boxId, pc.error);
    const programCode = pc.value;

    // Free-text label only now (db/030 retired the department-text-to-
    // college matching that used to link faculty to programmes) -- still
    // asked for because it is a useful human-readable note on the account.
    const dep = resolveDepartment(role, $('a-department')?.value.trim() ?? '');
    if (dep.error) return showMsg(boxId, dep.error);
    const department = dep.value;

    if (!sendLink) {
        const pwProblem = CurriculogicPasswordRules.problem(password, role);
        if (pwProblem) return showMsg(boxId, pwProblem);
        if (password !== confirm) return showMsg(boxId, 'The two passwords do not match.');
    }

    // A transferee or a shiftee (db/153): the type is set right after the account is made. A shiftee names the programme they came from.
    const typeChoice = role === 'student' ? ($('a-declared-path')?.value ?? 'existing') : 'existing';
    const background = (typeChoice === 'transferee' || typeChoice === 'shiftee') ? typeChoice : null;
    const previousProgram = background === 'shiftee' ? ($('a-previous-program')?.value ?? '').replace(/\s+/g, ' ').trim() : '';
    if (background === 'shiftee' && (previousProgram.length < 2 || previousProgram.length > 120)) {
        return showMsg(boxId, 'Name the programme the student shifted from (2 to 120 characters).');
    }

    const btn = $('create-account');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Creating…';

    try {
        if (PREVIEW) {
            STAFF.push({
                id: Date.now().toString(),
                role,
                first_name: first,
                middle_name: middle || null,
                last_name: last,
                email,
                employee_id: employeeId || 'EMP-(assigned on save)',
                program_id: PROGRAMS.find(p => p.code === programCode)?.id ?? null,
                is_approved: true,
                created_at: new Date().toISOString(),
            });
            renderStats();
            renderStaff();
            clearCreateForm();
            showMsg(boxId, `${first} ${last} created (preview only — not saved).`, 'success');
            return;
        }

        // create_user_account is the generic RPC -- it already accepts a
        // role plus both employee/student identifiers as optional, which is
        // what the bulk-upload path uses. create_staff_account was staff-only
        // and required an employee ID unconditionally, which is why this form
        // could never create a student even once the role were selectable.
        // Transferee and shiftee are saved as "existing" (the account's path is only new or existing); the type itself is set right after.
        const declaredPath = background ? 'existing' : (typeChoice || 'existing');

        const params = {
            p_first_name: first,
            p_last_name: last,
            p_email: email,
            // A blank password makes the database give the account a random one
            // that nobody sees (db/072); the emailed link replaces it.
            p_password: sendLink ? null : password,
            p_role: role,
            p_employee_id: employeeId || null,
            p_student_id: role === 'student' ? studentId : null,
            p_department: department,
            p_year_level: role === 'student' ? yearLevel : null,
            p_declared_path: role === 'student' ? declaredPath : 'existing',
        };
        // Every role sends one now (db/030) -- only skipped when resolution
        // above came back empty, in which case the database keeps its own
        // default rather than being sent an explicit blank.
        if (programCode || wholeOffice) params.p_program_code = programCode;   // blank = every programme (db/137)

        const { data, error } = await supabase.rpc('create_user_account', params);

        if (error) {
            console.error('create account failed:', error.message);
            return showMsg(boxId, 'Could not create account. ' + error.message);
        }

        // The middle name, when one was typed (create_user_account does not take it; db/104 sets it afterwards).
        let middleNote = '';
        if (role === 'student' && middle) {
            const { error: mnErr } = await supabase.rpc('set_student_middle_name',
                { p_student_id: data?.student_id ?? studentId, p_middle: middle });
            if (mnErr) middleNote = ` The middle name could not be saved: ${mnErr.message}`;
        }

        // The curriculum the student started under, when one was chosen (the account starts on the active one).
        let curriculumNote = '';
        if (role === 'student' && curriculumYear) {
            const { error: cyErr } = await supabase.rpc('set_student_curriculum',
                { p_student_id: data?.student_id ?? studentId, p_year: Number(curriculumYear) });
            curriculumNote = cyErr
                ? ` The curriculum ${curriculumYear} could not be set: ${cyErr.message}`
                : ` Curriculum ${curriculumYear} was set.`;
        }

        // The student type (transferee or shiftee), set on the account that was just created.
        let backgroundNote = '';
        if (role === 'student' && background) {
            const { error: bgErr } = await supabase.rpc('set_student_background',
                { p_student_id: data?.student_id ?? studentId, p_type: background, p_previous_program: background === 'shiftee' ? previousProgram : null });
            backgroundNote = bgErr
                ? ` The type ${background} could not be set (the Registrar can set it): ${bgErr.message}`
                : ` Marked as a ${background}.`;
        }

        clearCreateForm();
        let assigned = data?.employee_id ? ` Employee ID: ${data.employee_id}.`
            : (role === 'student' && !studentId && data?.student_id)
                ? ` Student ID ${data.student_id} was assigned (they sign in with uc-${data.student_id}).`
                : '';
        assigned += curriculumNote + backgroundNote + middleNote;
        if (sendLink) {
            // The account exists whatever happens next, so a failed email is
            // reported on its own and never as a failed creation.
            const mail = await CurriculogicPasswordReset.sendSetupLink(
                supabase, email, CurriculogicPasswordReset.setPasswordUrl(window.location.href));
            showMsg(boxId, mail.ok
                ? `${first} ${last} account created.${assigned} A link to choose a password was emailed to ${email}.`
                : `${first} ${last} account created.${assigned} The setup email could not be sent: ${mail.message} ` +
                  'They can ask for it themselves with "Forgot password" on the login page.',
                mail.ok ? 'success' : 'pending');
        } else {
            showMsg(boxId, `${first} ${last} account created.${assigned} They can now sign in with the temporary password.`, 'success');
        }
        await loadStaff(true);

    } catch (err) {
        console.error(err);
        showMsg(boxId, 'Something went wrong. Please try again.');
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-user-plus" aria-hidden="true"></i><span>Create account</span>';
    }
}

/* How the new account gets its password: 'link' (emailed, the default) or
   'password' (a temporary one typed here). */
function signInMode() {
    return document.querySelector('input[name="a-signin"]:checked')?.value ?? 'link';
}

function updateSignInMode() {
    const typed = signInMode() === 'password';
    const fields = $('a-password-fields');
    if (fields) fields.hidden = !typed;
    const sub = $('a-signin-sub');
    if (sub) {
        sub.textContent = typed
            ? 'At least 8 characters with a letter, a number and a special character (! @ # $ %). Admin accounts need 12. They will be asked to choose their own at first sign-in.'
            : 'The person is emailed a one-time link to choose their own password. You never see or type it.';
    }
}

document.querySelectorAll('input[name="a-signin"]').forEach(r => r.addEventListener('change', updateSignInMode));

/* The choices of the Curriculum box: the active curriculum, or any year that exists for the chosen programme. */
async function fillCurriculumYears() {
    const sel = $('a-curriculum-year');
    if (!sel) return;
    const code = resolveProgramCode($('a-program')?.value ?? '').value;
    const prog = PROGRAMS.find(p => p.code === code);
    const years = prog ? [...((await loadCurricula()).get(prog.id) ?? [])].sort((a, b) => b - a) : [];
    const keep = sel.value;
    sel.innerHTML = '<option value="">The active curriculum</option>' + years.map(y => `<option value="${y}">${y}</option>`).join('');
    if (years.map(String).includes(keep)) sel.value = keep;
}
$('a-program')?.addEventListener('change', fillCurriculumYears);

/* "Department / college" follows the programme (shared/js/accounts/departmentfill.js): a faculty member or a department head is linked to
   programmes THROUGH the college name, so the box takes the college set for the chosen programme on the Programs page. A programme change
   always refills it; a role change fills it only when it is empty. A Registrar's and a student's department are not colleges: left alone. */
function fillDepartmentFromProgramme(onlyIfEmpty) {
    const box = $('a-department');
    if (!box) return;
    const next = window.CurriculogicDepartmentFill?.pick({
        role: $('a-role')?.value,
        programmes: PROGRAMS,
        code: resolveProgramCode($('a-program')?.value ?? '').value,
        current: box.value,
        onlyIfEmpty,
    });
    if (next) box.value = next;
}
$('a-program')?.addEventListener('change', () => fillDepartmentFromProgramme(false));

/* "Shifted from" is asked only when the student type is Shiftee. */
function updatePreviousProgramField() {
    const wrap = $('a-previous-program-wrap');
    if (wrap) wrap.hidden = !($('a-role')?.value === 'student' && $('a-declared-path')?.value === 'shiftee');
}
$('a-declared-path')?.addEventListener('change', updatePreviousProgramField);

function clearCreateForm() {
    ['a-first-name', 'a-middle-name', 'a-last-name', 'a-email', 'a-employee-id', 'a-student-id', 'a-department', 'a-password', 'a-confirm']
        .forEach(id => { const el = $(id); if (el) el.value = ''; });

        const dp = $('a-declared-path');
        if (dp) dp.value = 'new';
        const pp = $('a-previous-program');
        if (pp) pp.value = '';

    $('a-role').value = 'faculty';
    updateRoleFields();
    $('a-first-name').focus();
}

// Show Employee ID for staff roles, Student ID + Year level for a student.
// The two field sets are mutually exclusive, not just cosmetically --
// createAccount() sends only the pair matching the selected role, and a
// hidden field the user never touched should not be read as if it were.
//
// Programme is shown for every role in this dropdown now (db/030) --
// faculty, registrar and department staff each belong to exactly one
// programme too, the same as a student.
function updateRoleFields() {
    const isStudent = $('a-role').value === 'student';
    $('a-employee-id-wrap').hidden     = isStudent;
    $('a-student-id-wrap').hidden      = !isStudent;
    $('a-middle-name-wrap').hidden     = !isStudent;
    $('a-year-level-wrap').hidden      = !isStudent;
    $('a-curriculum-year-wrap').hidden = !isStudent;
    fillCurriculumYears();
    $('a-declared-path-wrap').hidden   = !isStudent;
    updatePreviousProgramField();
    $('a-program-wrap').hidden         = false;
    // A student's department is not used; their programme is what matters.
    $('a-department-wrap').hidden      = isStudent;
    renderProgramPicker();                     // the Registrar has the "All programmes" choice
    fillDepartmentFromProgramme(true);        // a role change fills a blank box from the chosen programme; it never overwrites one
}

/* The programme code to send for a student, from what was typed or picked.
   With one programme it is that one; with several, one must be named, so a
   student is never filed under whichever happens to come first. When the
   list could not be loaded, nothing is sent and the database default holds. */
function resolveProgramCode(typed) {
    const value = String(typed ?? '').trim();
    if (PROGRAMS.length === 0) return { value: '' };

    const open = activePrograms();       // db/144: nothing new goes into an inactive programme
    const codes = open.map(p => p.code).join(', ');
    if (value) {
        const match = PROGRAMS.find(p => p.code.toLowerCase() === value.toLowerCase());
        if (match && match.is_active === false) {
            return { error: `${match.code} is inactive, so no new account can be added to it. The Registrar's Office can make it active again.` };
        }
        return match
            ? { value: match.code }
            : { error: `Unknown programme "${value}". Known programmes: ${codes}.` };
    }
    if (open.length === 0) return { error: "No programme is active. The Registrar's Office makes a programme active on its Programs page." };
    if (open.length === 1) return { value: open[0].code };
    return { error: `Choose a programme (${codes}).` };
}

/* The department to send for an account -- a free-text label only since
   db/030 (staff are linked to their programme through program_id, chosen
   explicitly via resolveProgramCode() above, not by matching this text to
   a college). A blank is filled in when there is exactly one college it
   could mean; the Registrar is university-wide. */
function resolveDepartment(role, typed) {
    const value = String(typed ?? '').trim();
    if (value) return { value };
    if (role === 'registrar') return { value: 'Office of the Registrar' };
    if (role === 'student') return { value: knownColleges()[0] ?? '' };

    const colleges = knownColleges();
    if (colleges.length === 1) return { value: colleges[0] };
    return { error: 'Enter the department or college. Faculty are linked to programmes through it.' };
}

$('a-role')?.addEventListener('change', updateRoleFields);
updateRoleFields();

$('create-account')?.addEventListener('click', createAccount);

// Enter key submits
document.querySelectorAll('#view-accounts input').forEach((input) => {
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') createAccount();
    });
});


/* ============================================================
   BULK ACCOUNT CREATION (ALL ROLES)
   ============================================================ */

const BULK_HEADERS = [
    'first_name', 'middle_name', 'last_name', 'email', 'role',
    'employee_id', 'student_id', 'program_code', 'department', 'year_level', 'curriculum_year', 'password', 'username',
    'student_type', 'previous_program'   // optional (db/153): transferee or shiftee, and the programme a shiftee came from
];

const VALID_ROLES = ['student', 'faculty', 'registrar', 'department', 'admin'];

/* The official employee ID of faculty, registrar and department staff may be typed (db/115): EMP- and then 3 to 12
   letters or digits, single hyphens between groups. A blank one is assigned by the database. The same shape is in
   db/115, supabase/functions/sign-in/index.ts and shared/js/accounts/auth.js. */
const STAFF_EMPLOYEE_ID = /^EMP-(?=[A-Z0-9-]{3,12}$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const STAFF_EMPLOYEE_ID_HELP = 'EMP- followed by 3 to 12 letters or digits (for example EMP-00871 or EMP-2019-0123), or leave it blank to have one assigned.';

let PENDING_BULK = [];
let PENDING_BULK_BAD = [];       // rejected rows from the last validation, kept so
                                  // re-filtering (role/program) doesn't lose them
let PENDING_BULK_FILE = '';
let PENDING_BULK_RAW = [];       // the file's rows as read, so choosing another
                                 // programme can re-check them without a re-upload
let BULK_HISTORY = [];
let bulkInitialized = false;

function initBulkUpload() {
    if (bulkInitialized) return;
    bulkInitialized = true;

    // Toggle upload pane
    $('toggle-bulk-upload')?.addEventListener('click', () => {
        const pane = $('bulk-upload-pane');
        pane.hidden = !pane.hidden;
        $('toggle-bulk-upload').textContent = pane.hidden ? 'Show' : 'Hide';
    });

    // Template download
    $('bulk-template')?.addEventListener('click', downloadBulkTemplate);

    // File input
    $('bulk-file')?.addEventListener('change', handleBulkFile);
    bindBulkTable();

    // Role and programme filters
    const rerenderOnFilterChange = () => {
        if (PENDING_BULK.length > 0 || PENDING_BULK_BAD.length > 0) {
            renderBulkPreview(PENDING_BULK, PENDING_BULK_BAD, PENDING_BULK_FILE);
        }
    };
    // Role and programme decide which rows are acceptable, not only which
    // are shown, so choosing another one checks the loaded file again.
    const recheck = () => {
        if (PENDING_BULK_RAW.length > 0) validateBulkRows(PENDING_BULK_RAW, PENDING_BULK_FILE);
    };
    $('bulk-role-filter')?.addEventListener('change', recheck);
    $('bulk-program-filter')?.addEventListener('change', recheck);

    // Programme options mirror the Role dropdown: every programme that
    // currently exists, available as soon as the page loads -- not only
    // once a file has been parsed. init() awaits loadStaff() (which
    // populates PROGRAMS) before calling this, so the list is ready here.
    refreshBulkProgramFilter();

    // Load history
    loadBulkHistory();
}

function downloadBulkTemplate() {
    // NOTE: no sample "admin" row here on purpose. Admin accounts CAN be
    // created through this same bulk path (create_user_account ->
    // _provision_account already refuses to run for anyone who isn't
    // is_system_admin(), and every provision is written to audit_log
    // with 'via': 'ADMIN_BULK') — but a template that ships an admin
    // row as boilerplate invites someone to bulk-upload a real batch of
    // students/faculty without noticing they left a sample admin row
    // in the sheet. commitBulk() below adds a typed confirmation gate
    // specifically for admin rows so that can't happen silently.
    // Sample values come from the programmes that exist, not from a literal
    // that is only right for one of them. program_code is required for
    // every role below except admin (db/030).
    // The programme chosen above the upload is the one the sample rows
    // carry; with "All programmes" it is the first that exists.
    const selected = $('bulk-program-filter')?.value || 'all';
    const sample = CurriculogicBulkAccounts.templateProgram(activePrograms(), selected);
    const sampleProgram = sample?.code ?? '';
    const sampleCollege = sample?.college ?? knownColleges()[0] ?? '';
    // The Role chosen above the upload keeps only that role's sample row.
    // An admin sample appears only when admin is chosen on purpose.
    const selectedRole = $('bulk-role-filter')?.value || 'all';
    const SAMPLE_ROWS = {
        faculty:    { first_name: 'Juan', middle_name: '', last_name: 'Dela Cruz', email: 'juan.delacruz@uc.edu.ph', role: 'faculty', employee_id: '', student_id: '', program_code: sampleProgram, department: sampleCollege, year_level: '', password: '', username: '' },
        registrar:  { first_name: 'Maria', middle_name: '', last_name: 'Santos', email: 'maria.santos@uc.edu.ph', role: 'registrar', employee_id: '', student_id: '', program_code: sampleProgram, department: 'Office of the Registrar', year_level: '', password: '', username: '' },
        department: { first_name: 'Pedro', middle_name: '', last_name: 'Reyes', email: 'pedro.reyes@uc.edu.ph', role: 'department', employee_id: '', student_id: '', program_code: sampleProgram, department: sampleCollege, year_level: '', password: '', username: '' },
        student:    { first_name: 'Althea', middle_name: 'Reyes', last_name: 'Villanueva', email: 'althea.villanueva@uc.edu.ph', role: 'student', employee_id: '', student_id: '24001187', program_code: sampleProgram, department: '', year_level: '2', password: '', username: '' },
        // An admin belongs to no programme, whatever is chosen above.
        admin:      { first_name: 'Alex', middle_name: '', last_name: 'Rivera', email: 'alex.rivera@uc.edu.ph', role: 'admin', employee_id: 'SYS-ADMIN02', student_id: '', program_code: '', department: '', year_level: '', password: '', username: 'alex.rivera' },
    };
    const rows = CurriculogicBulkAccounts.sampleRoles(selectedRole).map(role => SAMPLE_ROWS[role]);

    // Create worksheet with proper headers
    const ws = XLSX.utils.json_to_sheet(rows, { header: BULK_HEADERS });
    
    // Set column widths for readability
    ws['!cols'] = [
        { wch: 15 },  // first_name
        { wch: 16 },  // middle_name
        { wch: 20 },  // last_name
        { wch: 30 },  // email
        { wch: 12 },  // role
        { wch: 15 },  // employee_id
        { wch: 15 },  // student_id
        { wch: 14 },  // program_code
        { wch: 30 },  // department
        { wch: 12 },  // year_level
        { wch: 16 },  // curriculum_year
        { wch: 15 },  // password
        { wch: 15 },  // username
        { wch: 14 },  // student_type
        { wch: 26 },  // previous_program
    ];

    // Create workbook
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Accounts');
    
    // Download as Excel file
    XLSX.writeFile(wb, CurriculogicBulkAccounts.templateFileName(selected, selectedRole));
}

/* ---- the status bar ----
   state: 'working' | 'done' | 'wait' | 'error' | null (hide). The percentage is
   measured work, not an estimate: see shared/js/records/uploadprogress.js. */
function bulkStatus(state, text, percent = null) {
    const box = $('bulk-status');
    if (!box) return;
    if (!state) { box.hidden = true; return; }
    box.hidden = false;
    box.className = 'gu-status' + (state === 'working' ? '' : ' is-' + state);
    setText('bulk-status-text', text);
    const pct = percent == null ? null : Math.max(0, Math.min(100, Math.round(percent)));
    setText('bulk-status-pct', pct == null ? '' : pct + '%');
    const fill = $('bulk-status-fill');
    if (fill) fill.style.width = (pct ?? 0) + '%';
}
const bulkProgress = (u) => bulkStatus('working', u.detail ? `${u.label}: ${u.detail}` : u.label, u.percent);
const yieldToUi = () => new Promise(r => setTimeout(r, 0));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function handleBulkFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    showMsg('bulk-msg', '');

    const t = window.UploadProgress.tracker([
        { id: 'read',  weight: 70, label: 'Reading the file' },
        { id: 'check', weight: 30, label: 'Checking the rows' },
    ]);
    bulkProgress(t.update('read', 0));
    await yieldToUi();                       // let the bar paint before the file is parsed

    try {
        const rows = await readBulkFile(file);
        bulkProgress(t.update('check', 0, plural(rows.length, 'row')));
        await yieldToUi();
        await loadCurricula();
        await loadExistingAccounts();
        validateBulkRows(rows, file.name);
        bulkStatus('done', `${plural(rows.length, 'row')} read and checked${rows.sheetNote ? ' (' + rows.sheetNote + ')' : ''}`, t.finish().percent);
    } catch (err) {
        console.error('bulk parse failed:', err);
        bulkStatus('error', 'Could not read that file.');
        showMsg('bulk-msg', 'Could not read that file. ' + err.message);
    }
}

async function readBulkFile(file) {
    const fileIssue = CurriculogicUploadLimits.fileProblem(file, 'accounts');
    if (fileIssue) throw new Error(fileIssue);

    if (typeof XLSX === 'undefined') {
        await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = '../../shared/js/vendor/xlsx.full.min.js';
            s.onload = resolve;
            s.onerror = () => reject(new Error('Spreadsheet library failed to load.'));
            document.head.appendChild(s);
        });
    }

    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', raw: false, cellDates: false });
    if (!wb.SheetNames.length) throw new Error('File has no readable sheet.');

    // Use the sheet whose header looks like the account columns, not blindly the first one.
    const picked = CurriculogicBulkAccounts.pickSheet(wb.SheetNames.map(name => ({
        name,
        aoa: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false }).slice(0, 1),
    })));
    if (!picked) {
        throw new Error('No sheet in this file has the account columns (first_name, last_name, email, role...). Download the template and fill it in.');
    }
    const ws = wb.Sheets[picked.name];

    const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
    if (rows.length === 0) throw new Error('File is empty.');

    const rowsIssue = CurriculogicUploadLimits.rowsProblem(rows.length, 'accounts');
    if (rowsIssue) throw new Error(rowsIssue);

    // Normalize headers
    const parsed = rows.map((r, i) => {
        const out = { __line: i + 2 };
        for (const [k, v] of Object.entries(r)) {
            out[normalizeHeader(k)] = String(v ?? '').trim();
        }
        return out;
    });
    // Which sheet was read, said on the status line when the file had others.
    parsed.sheetNote = picked.skipped.length
        ? `sheet "${picked.name}" used, ${plural(picked.skipped.length, 'other sheet')} skipped`
        : '';
    return parsed;
}

/* ---------- bulk upload: one check for every row, used by the review table ---------- */

let BULK_RESULTS = [];           // one entry per row of PENDING_BULK_RAW: { ok, base, why }
let BULK_EXISTING = null;        // accounts that already exist: { emails, studentIds, names, staffNames (first+last -> "Faculty"/"Department"...) }

/* A name without case, accents or extra spaces, so "JOSÉ  Cruz" and "jose cruz" are the same name. */
const bulkNameKey = (first, last, middle = '') => [first, middle, last]
    .map(s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim())
    .join('|');

/* The accounts that exist now, read once per file, so a row that repeats an e-mail, a student ID or a student's
   name is marked before anything is saved. The database refuses duplicates as well; this only says so earlier. */
async function loadExistingAccounts() {
    BULK_EXISTING = { emails: new Set(), studentIds: new Set(), names: new Map(), staffNames: new Map() };
    if (PREVIEW) return;
    const addEmail = (e) => { if (e) BULK_EXISTING.emails.add(String(e).trim().toLowerCase()); };
    try {
        for (let from = 0; ; from += 1000) {
            const { data, error } = await supabase.from('university_student')
                .select('student_id, first_name, middle_name, last_name, email').range(from, from + 999);
            if (error) throw error;
            for (const s of data ?? []) {
                addEmail(s.email);
                if (s.student_id) BULK_EXISTING.studentIds.add(s.student_id);
                BULK_EXISTING.names.set(bulkNameKey(s.first_name, s.last_name, s.middle_name), s.student_id || 'an existing student');
            }
            if ((data ?? []).length < 1000) break;
        }
        const staffTables = { faculty_staff: 'Faculty', registrar_staff: 'Registrar', department_staff: 'Department', system_administrator: 'System Administrator' };
        for (const [table, label] of Object.entries(staffTables)) {
            const { data } = await supabase.from(table).select('email, first_name, last_name').limit(5000);
            for (const s of data ?? []) {
                addEmail(s.email);
                const key = bulkNameKey(s.first_name, s.last_name);
                if (key !== '||') BULK_EXISTING.staffNames.set(key, label);
            }
        }
    } catch (err) {
        console.warn('Existing accounts could not be read; the database still refuses duplicates:', err.message);
    }
}

/* Checks every row and returns one result per row, in the same order: { ok, base, why }.
   A row with a problem is never created, whatever the person does on the page. */
function checkBulkRows(rows) {
    const selectedProgram = $('bulk-program-filter')?.value || 'all';
    const selectedRole = $('bulk-role-filter')?.value || 'all';
    const results = [];
    const seenEmails = new Map();       // e-mail -> line of its first row
    const seenEmployeeIds = new Map();
    const seenStudentIds = new Map();
    const seenNames = new Map();        // name key -> line of its first row

    for (const r of rows) {
        const first = CurriculogicNameRules.clean(r.first_name);
        const last = CurriculogicNameRules.clean(r.last_name);
        let middle = CurriculogicNameRules.clean(r.middle_name);
        const email = CurriculogicEmailRules.clean(r.email);
        const role = String(r.role || '').trim().toLowerCase();
        const employeeId = String(r.employee_id || '').trim().toUpperCase();
        const studentId = String(r.student_id || '').replace(/[\s-]/g, '');
        const department = String(r.department || '').trim();
        const yearText = String(r.year_level ?? '').trim();
        const yearLevel = yearText ? parseInt(yearText, 10) : null;
        // A blank password column means "email a setup link" (db/072): the person chooses their own and nobody has to
        // be told one. A typed one is still accepted, for when email is not set up.
        const password = String(r.password ?? '').trim();
        const viaLink = password === '';
        const username = String(r.username || '').trim();

        const base = { line: r.__line, first, middle, last, email, role, employeeId, studentId, programCode: '', department, yearLevel, curriculumYear: null, password, viaLink, username };
        const fail = (why, extra = {}) => { results.push({ ok: false, base: { ...base, ...extra }, why }); };

        const firstProblem = first ? CurriculogicNameRules.problem(first, 'first name') : 'Missing first name.';
        if (firstProblem) { fail(firstProblem); continue; }
        const lastProblem = last ? CurriculogicNameRules.problem(last, 'last name') : 'Missing last name.';
        if (lastProblem) { fail(lastProblem); continue; }
        const middleProblem = CurriculogicNameRules.middleProblem(middle);
        if (middleProblem) { fail(middleProblem); continue; }
        // Staff have no middle-name field. A middle name on a staff row is not an error: the row is accepted, the name is
        // left out, and the row says so, so nothing is lost without a word.
        if (middle && role && role !== 'student') {
            middle = '';
            base.middle = '';
            base.note = 'Middle name is not kept for staff accounts, so it was left out.';
        }
        if (!email) { fail('Missing email.'); continue; }
        const emailProblem = CurriculogicEmailRules.problem(email);
        if (emailProblem) { fail(emailProblem); continue; }
        if (!role) { fail('Choose a role.'); continue; }
        if (!VALID_ROLES.includes(role)) { fail(`"${role}" is not a valid role.`); continue; }

        // With a role or programme chosen above the upload, a row for another one is rejected here, with the reason.
        const roleCheck = CurriculogicBulkAccounts.roleGate(selectedRole, role);
        if (roleCheck.error) { fail(roleCheck.error); continue; }

        const gate = CurriculogicBulkAccounts.programmeGate(selectedProgram, role, r.program_code);
        if (gate.error) { fail(gate.error, { programCode: String(r.program_code || '').trim().toUpperCase() }); continue; }
        if (!viaLink) {
            const pwProblem = CurriculogicPasswordRules.problem(password, role);
            if (pwProblem) { fail(pwProblem); continue; }
        }

        if (role === 'student') {
            // A blank student_id is fine: the database issues the number.
            if (studentId) {
                if (!/^\d{8}$/.test(studentId)) { fail('Student ID must be 8 digits, or left blank to be assigned automatically.'); continue; }
                if (seenStudentIds.has(studentId)) { fail(`Duplicate student ID in file (same as line ${seenStudentIds.get(studentId)}).`); continue; }
                if (BULK_EXISTING?.studentIds.has(studentId)) { fail('A student with this ID already exists.'); continue; }
            }
            if (yearText && !/^[1-4]$/.test(yearText)) { fail('Year level must be 1 to 4, or left blank.'); continue; }
        }

        // db/139: an Administrator is created by the Super Admin only (the database refuses it here too).
        if (role === 'admin') { fail('An administrator account can only be created by the Super Admin, not from this page. Remove this row.'); continue; }

        // Every role except admin belongs to exactly one programme (db/030).
        if (role !== 'admin') {
            const pc = resolveProgramCode(gate.value ?? (r.program_code || ''));
            if (pc.error) { fail(pc.error); continue; }
            base.programCode = pc.value;
        }

        // The curriculum a student started under: blank means the active one; a year must exist for the programme.
        const cyText = String(r.curriculum_year ?? '').trim();
        if (cyText) {
            if (role !== 'student') { fail('Curriculum year is only for students.'); continue; }
            const cy = CurriculogicExpectedStudents.parseCurriculumYear(cyText);
            if (cy.error) { fail(cy.error); continue; }
            const prog = PROGRAMS.find(p => p.code === base.programCode);
            const have = prog ? CURRICULA?.get(prog.id) : null;
            if (CURRICULA && (!have || !have.has(cy.value))) {
                fail(CurriculogicExpectedStudents.missingCurriculumMessage(cy.value, base.programCode, have, prog ? DRAFT_CURRICULA.get(prog.id) : undefined, prog ? RETIRED_CURRICULA.get(prog.id) : undefined)); continue;
            }
            base.curriculumYear = cy.value;
        }

        // A transferee or a shiftee (db/153): left blank for everyone else. The type is set right after the account is created.
        const typeText = String(r.student_type ?? '').trim().toLowerCase();
        if (typeText && typeText !== 'regular') {
            if (role !== 'student') { fail('Student type is only for students.'); continue; }
            if (typeText !== 'transferee' && typeText !== 'shiftee') { fail('Student type must be transferee, shiftee or blank.'); continue; }
            base.studentType = typeText;
            if (typeText === 'shiftee') {
                const prev = String(r.previous_program ?? '').replace(/\s+/g, ' ').trim();
                if (prev.length < 2 || prev.length > 120) { fail('A shiftee needs the programme they shifted from (2 to 120 characters) in previous_program.'); continue; }
                base.previousProgram = prev;
            }
        }

        // A free-text label only (db/030 retired the department-text-to-college matching).
        const dep = resolveDepartment(role, department);
        if (dep.error) { fail(dep.error); continue; }
        base.department = dep.value;

        if (['faculty', 'registrar', 'department', 'admin'].includes(role)) {
            if (role === 'admin') {
                if (!/^SYS-[A-Z0-9]{3,12}$/.test(employeeId)) { fail('An admin needs an employee ID that starts with SYS- (for example SYS-ADMIN02).'); continue; }
            } else if (employeeId && !STAFF_EMPLOYEE_ID.test(employeeId)) {
                fail(`"${employeeId}" is not a valid employee ID. Use ${STAFF_EMPLOYEE_ID_HELP}`); continue;
            }
            if (employeeId) {
                if (seenEmployeeIds.has(employeeId)) { fail(`Duplicate employee ID in file (same as line ${seenEmployeeIds.get(employeeId)}).`); continue; }
            }
        }

        if (role === 'admin' && !username) { fail('Username is required for admin accounts.'); continue; }

        // The same e-mail, or the same name, twice: in this file or already in the system.
        if (seenEmails.has(email)) { fail(`Duplicate email in file (same as line ${seenEmails.get(email)}).`); continue; }
        if (BULK_EXISTING?.emails.has(email)) { fail('An account with this e-mail already exists.'); continue; }
        const nameKey = (role === 'student' ? 's|' : 't|') + bulkNameKey(first, last, middle);
        if (seenNames.has(nameKey)) { fail(`Same name as line ${seenNames.get(nameKey)}. Check for a repeated row or a typo; two people with the same name cannot be created from one file.`); continue; }
        if (role === 'student' && BULK_EXISTING?.names.has(bulkNameKey(first, last, middle))) {
            fail(`A student with this name already exists (${BULK_EXISTING.names.get(bulkNameKey(first, last, middle))}). If this is a different person, create the account by hand.`); continue;
        }

        // A staff row with the same first and last name as an existing staff account is allowed, but says so (a notice, not a refusal).
        if (role && role !== 'student') {
            const sameName = CurriculogicExpectedStudents.sameNameStaffNote(BULK_EXISTING?.staffNames.get(bulkNameKey(first, last)), first, last);
            if (sameName) base.note = [base.note, sameName].filter(Boolean).join(' ');
        }

        if (studentId) seenStudentIds.set(studentId, r.__line);
        if (employeeId) seenEmployeeIds.set(employeeId, r.__line);
        seenEmails.set(email, r.__line);
        seenNames.set(nameKey, r.__line);
        results.push({ ok: true, base, note: base.note || '' });
    }
    return results;
}

/* Re-checks every row (after a cell was edited, a row removed, or a filter changed) and keeps the lists the
   "Create" button uses in step with what the table shows. */
function refreshBulkResults() {
    BULK_RESULTS = checkBulkRows(PENDING_BULK_RAW);
    PENDING_BULK = BULK_RESULTS.filter(x => x.ok).map(x => x.base);
    PENDING_BULK_BAD = BULK_RESULTS.filter(x => !x.ok).map(x => ({ ...x.base, why: x.why }));
}

function validateBulkRows(rows, fileName) {
    PENDING_BULK_RAW = rows;
    PENDING_BULK_FILE = fileName;
    refreshBulkResults();
    renderBulkPreview(PENDING_BULK, PENDING_BULK_BAD, fileName);
}


/* Mirrors the Role dropdown: every programme that currently exists in
   the system, listed as soon as PROGRAMS loads -- not only the ones
   that happen to appear in whatever file was last uploaded. Called
   once at init, and again whenever the Programs page might have
   changed PROGRAMS since (loadPrograms() calls this too). */
function refreshBulkProgramFilter() {
    const sel = $('bulk-program-filter');
    if (!sel) return;
    const current = sel.value;

    const codes = [...new Set(activePrograms().map(p => p.code))].sort();
    sel.innerHTML = ['<option value="all">All programmes</option>']
        .concat(codes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`))
        .join('');
    if (codes.includes(current)) sel.value = current;
}

const BULK_COLUMNS = [
    ['first_name', 'First name', 'w-name'], ['middle_name', 'Middle name', 'w-name'], ['last_name', 'Last name', 'w-name'], ['email', 'Email', 'w-email'],
    ['role', 'Role', 'w-role'], ['program_code', 'Programme', 'w-short'], ['student_id', 'Student ID', 'w-id'],
    ['year_level', 'Year', 'w-tiny'], ['curriculum_year', 'Curriculum', 'w-short'], ['department', 'Department', 'w-name'],
    ['password', 'Password', 'w-name'], ['employee_id', 'Employee ID', 'w-id'], ['username', 'Username', 'w-name'],
    ['student_type', 'Type', 'w-short'], ['previous_program', 'Shifted from', 'w-name'],
];

/* The choices of a row's Curriculum box: the active curriculum, plus every year that exists for THAT row's programme.
   A year typed in the file that does not exist stays visible (marked) so the row's problem makes sense; the person
   can then pick a real one. */
function bulkCurriculumOptions(r) {
    const selectedProgram = $('bulk-program-filter')?.value || 'all';
    const typed = String(r.program_code ?? '').trim() || (selectedProgram !== 'all' ? selectedProgram : '');
    const code = typed ? resolveProgramCode(typed).value : '';
    const prog = PROGRAMS.find(p => p.code === code);
    const years = prog ? [...(CURRICULA?.get(prog.id) ?? [])].sort((a, b) => b - a) : [];
    const current = String(r.curriculum_year ?? '').trim();
    // "2024-2025" and "2024" are the same curriculum (parseCurriculumYear reads both). Compare the year, not the text, so a row
    // that says 2024-2025 selects 2024 instead of being marked "not published" (17 Nov 2026).
    const typedYear = current ? CurriculogicExpectedStudents.parseCurriculumYear(current).value : null;
    const matches = (y) => typedYear !== null && Number(y) === typedYear;
    const extra = current && !years.some(matches)
        ? `<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (not published)</option>` : '';
    return '<option value="">The active curriculum</option>'
        + years.map(y => `<option value="${y}"${matches(y) ? ' selected' : ''}>${y}</option>`).join('')
        + extra;
}

/* The editable review table: every row of the file, every column, a status for each row. Rows with a problem are
   marked and say what is wrong; they are skipped when the accounts are created, and the rest are saved. */
function renderBulkPreview(ok, bad, fileName) {
    const box = $('bulk-preview');
    if (!box) return;

    const rows = PENDING_BULK_RAW;
    box.innerHTML = `
        <div class="notice info" id="bulk-summary"></div>
        <p class="dim bulk-help">Change anything in the table to fix a typo or fill a blank. Each row is checked again as you type.
            Rows marked <b>Needs a fix</b> are not saved; the other rows are.</p>
        <div class="table-wrap bulk-grid-wrap">
            <table class="data-table bulk-grid">
                <thead><tr><th>#</th><th>Status</th>${BULK_COLUMNS.map(c => `<th>${c[1]}</th>`).join('')}<th></th></tr></thead>
                <tbody>${rows.map((r, i) => `
                    <tr data-bulk-row="${i}">
                        <td class="num">${escapeHtml(String(r.__line ?? i + 2))}</td>
                        <td class="bulk-status" data-bulk-status="${i}"></td>
                        ${BULK_COLUMNS.map(([key, label, cls]) => key === 'curriculum_year'
                            ? `<td><select class="${cls}" data-bulk-cell="${key}" aria-label="${escapeHtml(label)}, row ${i + 1}">${bulkCurriculumOptions(r)}</select></td>`
                            : key === 'role'
                            ? `<td><select class="${cls}" data-bulk-cell="${key}" aria-label="${escapeHtml(label)}, row ${i + 1}">
                                    <option value="">Choose…</option>
                                    ${VALID_ROLES.map(v => `<option value="${v}"${String(r.role ?? '').trim().toLowerCase() === v ? ' selected' : ''}>${v}</option>`).join('')}
                               </select></td>`
                            : `<td><input type="text" class="${cls}" data-bulk-cell="${key}" value="${escapeHtml(String(r[key] ?? ''))}"
                                    aria-label="${escapeHtml(label)}, row ${i + 1}" autocomplete="off" spellcheck="false" maxlength="254"></td>`).join('')}
                        <td><button type="button" class="btn-small" data-bulk-remove="${i}" title="Remove this row" aria-label="Remove row ${i + 1}">
                            <i class="fa-solid fa-trash" aria-hidden="true"></i></button></td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>
        <div class="bulk-actions">
            <button class="btn-accent" id="commit-bulk"></button>
            <button type="button" class="btn-small" id="cancel-bulk" title="Remove this file and start again">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i> Cancel
            </button>
        </div>
        <p class="dim" id="bulk-skip-note" style="margin-top:var(--s2);"></p>`;
    updateBulkStatus();
}

/* Writes the status of every row, the summary above the table and the label of the Create button.
   Only text and classes change, so the cell being typed in keeps its cursor. */
function updateBulkStatus() {
    const box = $('bulk-preview');
    if (!box) return;
    BULK_RESULTS.forEach((res, i) => {
        const tr = box.querySelector(`tr[data-bulk-row="${i}"]`);
        const cell = box.querySelector(`[data-bulk-status="${i}"]`);
        if (!tr || !cell) return;
        tr.classList.toggle('bulk-row-bad', !res.ok);
        cell.innerHTML = res.ok
            ? '<span class="pill ok">Ready</span>' + (res.note ? `<div class="bulk-why bulk-note">${escapeHtml(res.note)}</div>` : '')
            : `<span class="pill bad">Needs a fix</span><div class="bulk-why">${escapeHtml(res.why)}</div>`;
    });

    const ready = PENDING_BULK.length;
    const problems = PENDING_BULK_BAD.length;
    const summary = $('bulk-summary');
    if (summary) {
        summary.className = 'notice ' + (problems ? 'pending' : 'info');
        summary.innerHTML = `
            <i class="fa-solid ${problems ? 'fa-triangle-exclamation' : 'fa-circle-info'}" aria-hidden="true"></i>
            <div><strong>${plural(ready, 'account')} ready${problems ? `, ${problems} need${problems === 1 ? 's' : ''} a fix` : ''}</strong>
            <span class="dim"> · ${escapeHtml(PENDING_BULK_FILE)}</span></div>`;
    }
    const btn = $('commit-bulk');
    if (btn) {
        btn.disabled = ready === 0;
        btn.innerHTML = `<i class="fa-solid fa-check" aria-hidden="true"></i> <span>Create ${plural(ready, 'account')}</span>`;
    }
    setText('bulk-skip-note', problems
        ? `${plural(problems, 'row')} with a problem will be skipped, not saved. Fix them above first if you want them created.`
        : '');
}

/* One listener for the whole table: typing in a cell, removing a row, pressing Create. */
function bindBulkTable() {
    const box = $('bulk-preview');
    if (!box || box.dataset.bound) return;
    box.dataset.bound = '1';

    const onEdit = (e) => {
        const cell = e.target.closest('[data-bulk-cell]');
        if (!cell) return;
        const i = Number(cell.closest('tr')?.dataset.bulkRow);
        if (!Number.isInteger(i) || !PENDING_BULK_RAW[i]) return;
        PENDING_BULK_RAW[i][cell.dataset.bulkCell] = cell.value;
        if (cell.dataset.bulkCell === 'program_code') {
            const sel = cell.closest('tr').querySelector('[data-bulk-cell="curriculum_year"]');
            if (sel) sel.innerHTML = bulkCurriculumOptions(PENDING_BULK_RAW[i]);
        }
        refreshBulkResults();
        updateBulkStatus();
    };
    box.addEventListener('input', onEdit);
    box.addEventListener('change', onEdit);

    box.addEventListener('click', (e) => {
        const remove = e.target.closest('[data-bulk-remove]');
        if (remove) {
            PENDING_BULK_RAW.splice(Number(remove.dataset.bulkRemove), 1);
            refreshBulkResults();
            renderBulkPreview(PENDING_BULK, PENDING_BULK_BAD, PENDING_BULK_FILE);
            return;
        }
        if (e.target.closest('#cancel-bulk')) { cancelBulkUpload(); return; }
        if (e.target.closest('#commit-bulk')) commitBulk(PENDING_BULK_FILE, PENDING_BULK_BAD);
    });
}

/* Cancel: throw away the file that was read and everything checked from it, and empty the file box so the same
   file can be chosen again. Nothing has been saved at this point, so there is nothing to undo. */
function cancelBulkUpload() {
    PENDING_BULK = [];
    PENDING_BULK_BAD = [];
    PENDING_BULK_FILE = '';
    PENDING_BULK_RAW = [];
    BULK_RESULTS = [];
    const input = $('bulk-file');
    if (input) input.value = '';
    const box = $('bulk-preview');
    if (box) box.innerHTML = '';
    bulkStatus(null);
    showMsg('bulk-msg', 'Upload cancelled. The file was removed and no accounts were created.', 'pending');
}

async function commitBulk(fileName, bad) {
    // Check every row once more, right now: a row with a problem is never created, however the page got here.
    refreshBulkResults();
    const skipped = [...PENDING_BULK_BAD];
    if (PENDING_BULK.length === 0) return;

    const roleFilter = $('bulk-role-filter')?.value || 'all';
    const programFilter = $('bulk-program-filter')?.value || 'all';
    const toCreate = PENDING_BULK
        .filter(r => roleFilter === 'all' || r.role === roleFilter)
        .filter(r => programFilter === 'all' || r.programCode === programFilter);

    if (toCreate.length === 0) return;

    // Admin accounts are the most sensitive thing this dashboard can
    // create. The server already refuses the RPC unless the caller is
    // an admin themselves, and every provision is audited — but a
    // spreadsheet with dozens of rows makes it easy to wave through an
    // admin row you didn't mean to include along with a batch of real
    // student/faculty onboarding. Require the operator to type a fixed
    // word before any admin row in this batch is created; this cannot
    // be dismissed with Enter the way window.confirm() can.
    const adminRows = toCreate.filter(r => r.role === 'admin');
    if (adminRows.length > 0) {
        const names = adminRows.map(r => `${r.first} ${r.last} <${r.email}>`).join('\n  - ');
        const typed = window.prompt(
            `This batch includes ${adminRows.length} ADMIN account${adminRows.length === 1 ? '' : 's'}:\n  - ${names}\n\n` +
            `Admin accounts get full system access with no further approval step. ` +
            `Type CONFIRM (in capitals) to proceed with creating them along with the rest of this batch, ` +
            `or Cancel to stop and remove the admin row(s) from the file first.`
        );
        if (typed !== 'CONFIRM') {
            showMsg('bulk-msg', 'Cancelled — no accounts were created.', 'pending');
            return;
        }
    }

    const btn = $('commit-bulk');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Creating…';
    }
    // Once creating has started it cannot be cancelled from here.
    const cancelBtn = $('cancel-bulk');
    if (cancelBtn) cancelBtn.disabled = true;

    const success = [];
    const failed = [];

    const total = toCreate.length;
    const t = window.UploadProgress.tracker([
        { id: 'create',  weight: 55, label: 'Creating accounts' },
        { id: 'email',   weight: 40, label: 'Emailing setup links' },
        { id: 'history', weight: 5,  label: 'Saving the upload history' },
    ]);
    bulkProgress(t.update('create', 0, `0 of ${total}`));
    await yieldToUi();

    for (const [i, row] of toCreate.entries()) {
        // i accounts are finished before this one starts
        bulkProgress(t.update('create', window.UploadProgress.fraction(i, total), `${i} of ${total}`));
        try {
            if (PREVIEW) {
                // Just simulate success in preview, slowly enough to see the bar
                await new Promise(r => setTimeout(r, 120));
                success.push(row);
                continue;
            }

            const params = {
                p_first_name: row.first,
                p_last_name: row.last,
                p_email: row.email,
                p_password: row.viaLink ? null : row.password,
                p_role: row.role,
                p_employee_id: row.employeeId || null,
                p_student_id: row.studentId || null,
                p_department: row.department,
                p_year_level: row.yearLevel,
                p_username: row.username || null,
            };
            // Every role sends one now (db/030), except admin which has
            // none to send -- left out when there is none, so the
            // database default holds.
            if (row.programCode) params.p_program_code = row.programCode;

            const { data, error } = await supabase.rpc('create_user_account', params);

            if (error) {
                failed.push({ ...row, why: error.message });
            } else {
                success.push(row);
                // The middle name, when the row has one (create_user_account does not take it; db/104).
                if (row.role === 'student' && row.middle) {
                    const { error: mnErr } = await supabase.rpc('set_student_middle_name',
                        { p_student_id: data?.student_id ?? row.studentId, p_middle: row.middle });
                    if (mnErr) row.curriculumNote = (row.curriculumNote ? row.curriculumNote + ' ' : '') + 'Middle name not saved: ' + mnErr.message;
                }
                // A transferee or a shiftee: the type, on the account that was just created (db/153).
                if (row.role === 'student' && row.studentType) {
                    const { error: bgErr } = await supabase.rpc('set_student_background',
                        { p_student_id: data?.student_id ?? row.studentId, p_type: row.studentType, p_previous_program: row.studentType === 'shiftee' ? row.previousProgram : null });
                    if (bgErr) row.curriculumNote = (row.curriculumNote ? row.curriculumNote + ' ' : '') + 'The type ' + row.studentType + ' was not saved (the Registrar can set it): ' + bgErr.message;
                }
                // The curriculum the student started under, when the row names one (the account starts on the active one).
                if (row.role === 'student' && row.curriculumYear) {
                    const { error: cyErr } = await supabase.rpc('set_student_curriculum',
                        { p_student_id: data?.student_id ?? row.studentId, p_year: row.curriculumYear });
                    if (cyErr) row.curriculumNote = cyErr.message;
                }
            }
        } catch (err) {
            failed.push({ ...row, why: err.message });
        }
    }

    bulkProgress(t.update('create', 1, `${total} of ${total}`));

    // Setup links, one email per account. A failed email never undoes an
    // account: it is shown in the result, and the person can ask for the link
    // again with "Forgot password". When the sender says its limit is reached
    // the rest are marked and skipped, instead of failing one by one.
    const toMail = success.filter(r => r.viaLink);
    if (toMail.length) {
        const redirectTo = CurriculogicPasswordReset.setPasswordUrl(window.location.href);
        let stopped = null;
        for (const [i, row] of toMail.entries()) {
            bulkProgress(t.update('email', window.UploadProgress.fraction(i, toMail.length), `${i} of ${toMail.length}`));
            if (stopped) { row.mail = { ok: false, message: stopped }; continue; }

            row.mail = PREVIEW
                ? { ok: true }
                : await CurriculogicPasswordReset.sendSetupLink(supabase, row.email, redirectTo);

            // Rate limit reached, or the sender itself is broken: every further
            // row would fail the same way, so mark them without trying.
            if (!row.mail.ok && /Too many emails|check the email settings/.test(row.mail.message)) stopped = row.mail.message;
            if (!PREVIEW) await new Promise(r => setTimeout(r, 700));
        }
    }
    bulkProgress(t.update('email', 1, `${toMail.length} of ${toMail.length}`));
    const mailed     = toMail.filter(r => r.mail?.ok).length;
    const notMailed  = toMail.length - mailed;

    // Save history (if not preview)
    if (!PREVIEW) {
        bulkProgress(t.update('history', 0));
        await saveBulkHistory(fileName, success.length, failed.length);
    }

    const finished = t.finish();
    bulkStatus(
        failed.length ? 'wait' : 'done',
        failed.length
            ? `Created ${success.length} of ${total}, ${failed.length} failed`
            : `Created ${plural(success.length, 'account')}`,
        finished.percent,
    );

    // Render results
    const box = $('bulk-preview');
    if (box) {
        box.innerHTML = `
            <div class="notice ${failed.length ? 'pending' : 'success'}">
                <i class="fa-solid ${failed.length ? 'fa-triangle-exclamation' : 'fa-circle-check'}" aria-hidden="true"></i>
                <div>
                    <strong>${success.length} account${success.length === 1 ? '' : 's'} created${failed.length ? `, ${failed.length} failed` : ''}</strong>
                    ${toMail.length ? `<br>${mailed} setup link${mailed === 1 ? '' : 's'} emailed${notMailed ? `, ${notMailed} not sent (the account exists; the person can use "Forgot password" on the login page)` : ''}.` : ''}
                </div>
            </div>
            ${success.length ? `
                <div class="table-wrap" style="margin-top:var(--s2);">
                    <table class="data-table">
                        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Sign-in</th></tr></thead>
                        <tbody>${success.map(s => `
                            <tr>
                                <td>${escapeHtml(s.first)} ${escapeHtml(s.last)}</td>
                                <td class="mono">${escapeHtml(s.email)}</td>
                                <td><span class="pill info">${escapeHtml(s.role)}</span></td>
                                ${s.viaLink
                                    ? (s.mail?.ok
                                        ? '<td><span class="pill ok">Link emailed</span></td>'
                                        : `<td><span class="pill waiting">Not sent</span> <span class="dim">${escapeHtml(s.mail?.message ?? '')}</span></td>`)
                                    : `<td class="mono dim">${escapeHtml(s.password)}</td>`}
                            </tr>
                        `).join('')}</tbody>
                    </table>
                </div>` : ''}
            ${skipped.length ? `
                <h3 class="group-head" style="margin-top:var(--s3);">Not saved: these rows had a problem (${skipped.length})</h3>
                <div class="table-wrap">
                    <table class="data-table">
                        <thead><tr><th>Line</th><th>Name</th><th>Email</th><th>Problem</th></tr></thead>
                        <tbody>${skipped.map(b => `
                            <tr><td class="num">${escapeHtml(String(b.line ?? ''))}</td>
                                <td>${escapeHtml(b.first)} ${escapeHtml(b.last)}</td>
                                <td class="mono">${escapeHtml(b.email)}</td>
                                <td>${escapeHtml(b.why)}</td></tr>`).join('')}</tbody>
                    </table>
                </div>` : ''}
            ${failed.length ? `
                <h3 class="group-head" style="margin-top:var(--s3);">Failed</h3>
                <div class="table-wrap">
                    <table class="data-table">
                        <thead><tr><th>Name</th><th>Email</th><th>Reason</th></tr></thead>
                        <tbody>${failed.map(f => `
                            <tr>
                                <td>${escapeHtml(f.first)} ${escapeHtml(f.last)}</td>
                                <td class="mono">${escapeHtml(f.email)}</td>
                                <td>${escapeHtml(f.why)}</td>
                            </tr>
                        `).join('')}</tbody>
                    </table>
                </div>` : ''}
        `;
    }

    // Clear file input
    $('bulk-file').value = '';

    // Refresh data
    if (!PREVIEW) {
        await loadStaff(true);
        await loadStudents(true);
        renderStats();
    }
    await loadBulkHistory();

    // Clear pending
    PENDING_BULK = [];
    PENDING_BULK_BAD = [];
    PENDING_BULK_FILE = '';

    const msg = `${success.length} account${success.length === 1 ? '' : 's'} created.`;
    const notes = (failed.length ? ` ${failed.length} failed.` : '') + (skipped.length ? ` ${skipped.length} row${skipped.length === 1 ? '' : 's'} skipped because of a problem.` : '');
    showMsg('bulk-msg', msg + notes, 'success');
}

async function saveBulkHistory(fileName, successCount, failedCount) {
    if (PREVIEW) return;

    try {
        await supabase.from('bulk_upload_history').insert([{
            admin_id: ADMIN?.id,
            file_name: String(fileName ?? '').slice(0, 255),
            total_rows: successCount + failedCount,
            success_count: successCount,
            failed_count: failedCount,
            created_at: new Date().toISOString(),
        }]);
    } catch (err) {
        console.warn('could not save bulk history:', err.message);
    }
}

async function loadBulkHistory() {
    const body = $('bulk-history-body');
    const count = $('bulk-history-count');
    if (!body) return;

    if (PREVIEW) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i>
                <h3>No history in preview</h3>
                <p>Preview mode does not save upload history.</p>
            </div>`;
        return;
    }

    try {
        const { data, error } = await supabase
            .from('bulk_upload_history')
            .select('file_name, total_rows, success_count, failed_count, created_at')
            .order('created_at', { ascending: false })
            .limit(20);

        if (error) throw error;

        BULK_HISTORY = data ?? [];

        if (count) count.textContent = BULK_HISTORY.length ? `${BULK_HISTORY.length} uploads` : '';

        if (BULK_HISTORY.length === 0) {
            body.innerHTML = `
                <div class="empty">
                    <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                    <h3>No uploads yet</h3>
                    <p>Bulk upload history will appear here once you upload a file.</p>
                </div>`;
            return;
        }

        body.innerHTML = `
            <div class="table-wrap">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>File</th>
                            <th class="num">Total</th>
                            <th class="num">Created</th>
                            <th class="num">Failed</th>
                            <th>Date</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${BULK_HISTORY.map(h => `
                            <tr>
                                <td>${escapeHtml(h.file_name)}</td>
                                <td class="num">${h.total_rows}</td>
                                <td class="num"><span class="pill ok">${h.success_count}</span></td>
                                <td class="num">${h.failed_count ? `<span class="pill bad">${h.failed_count}</span>` : '0'}</td>
                                <td class="dim">${daysAgo(h.created_at)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>`;
    } catch (err) {
        console.warn('bulk history load failed:', err.message);
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load history</h3>
                <p>${escapeHtml(err.message)}</p>
            </div>`;
    }
} 


/* ---------- programmes ---------- */

/* The degree programmes. Creating one here is what lets the rest of the
   system hold a second programme at all: students, faculty and curricula all
   hang off a program row. Codes are 2 to 10 letters because section names
   (BSN-1A) are built from them and read back with a letters-only pattern.
   A programme is never deleted from the app: a prospectus, students and
   faculty links depend on it. */


let PROGRAM_STATS = new Map();   // program id -> { faculty, students, curriculum }


/* Colleges the system already knows: on programmes, and as the department
   text on faculty and department accounts. Offered as suggestions so a
   college is spelled the same way everywhere, because faculty are linked to
   a programme by exact match on it. */
function knownColleges() {
    const set = new Set();
    for (const p of PROGRAMS) if (p.college) set.add(p.college);
    for (const s of STAFF) if (s.department && s.role !== 'registrar') set.add(s.department);
    return [...set].sort();
}

function refreshColleges() {
    const list = $('college-list');
    if (list) {
        list.innerHTML = knownColleges()
            .map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
    }
}

/* The programme dropdown on the student account form. With one programme
   it is preselected; with several the admin must choose, so a student is
   never quietly filed under whichever came first. */
function renderProgramPicker() {
    const sel = $('a-program');
    if (!sel) return;
    const current = sel.value;

    // A Registrar may be made for the whole office (db/137), which is also the only way before any programme exists.
    const office = $('a-role')?.value === 'registrar';
    const open = activePrograms();       // db/144: only active programmes take a new account
    if (open.length === 0) {
        sel.innerHTML = office
            ? '<option value="">All programmes (Registrar\'s Office)</option>'
            : PROGRAMS.length ? '<option value="">No active programme</option>' : '<option value="">No programmes yet</option>';
        return;
    }
    sel.innerHTML =
        (office ? '<option value="">All programmes (Registrar\'s Office)</option>'
            : open.length > 1 ? '<option value="">Select programme…</option>' : '') +
        open.map(p =>
            `<option value="${escapeHtml(p.code)}">${escapeHtml(p.code)} — ${escapeHtml(p.name)}</option>`
        ).join('');
    if (current && open.some(p => p.code === current)) sel.value = current;
}

async function loadPrograms() {
    const body = $('programs-body');
    if (!body) return;

    if (PREVIEW || !supabase) {
        PROGRAM_STATS = new Map(PROGRAMS.map(p => [p.id, { faculty: 1, registrar: 0, department: 0, students: 0, curriculum: p.id === 1 }]));
        refreshColleges();
        renderProgramPicker();
        refreshBulkProgramFilter();
        return renderPrograms();
    }

    const [progs, faculty, registrar, department, studs, actives] = await Promise.all([
        readPrograms('id, code, name, college'),
        // Each link comes with its account's is_approved: only active accounts are counted (db/130).
        supabase.from('faculty_program').select('program_id, faculty_staff(is_approved)'),
        supabase.from('registrar_program').select('program_id, registrar_staff(is_approved)'),
        // Every programme a Department account covers (db/114), the main one included: Pedro covers ACT, BSCS, BSCSAI and BSIT, and the table
        // showed only BSIT, because department_staff.program_id holds just the MAIN programme (24 Nov 2026). Faculty and Registrar already read theirs this way.
        supabase.from('department_program').select('program_id, department_staff(is_approved)'),
        supabase.from('university_student').select('program_id'),
        supabase.from('prospectus').select('program_id').eq('is_active', true),
    ]);

    if (progs.error) {
        console.warn('program load failed:', progs.error.message);
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load programmes</h3>
                <p>${escapeHtml(progs.error.message)}</p>
            </div>`;
        return;
    }

    PROGRAMS = progs.data ?? [];
    PROGRAM_STATS = new Map(PROGRAMS.map(p => [p.id, { faculty: 0, registrar: 0, department: 0, students: 0, curriculum: false }]));
    for (const f of faculty.data ?? [])    { const s = PROGRAM_STATS.get(f.program_id); if (s && f.faculty_staff?.is_approved === true) s.faculty++; }
    for (const r of registrar.data ?? [])  { const s = PROGRAM_STATS.get(r.program_id); if (s && r.registrar_staff?.is_approved === true) s.registrar++; }
    for (const d of department.data ?? []) { const s = PROGRAM_STATS.get(d.program_id); if (s && d.department_staff?.is_approved === true) s.department++; }
    for (const s of studs.data ?? []) { const x = PROGRAM_STATS.get(s.program_id); if (x) x.students++; }
    for (const a of actives.data ?? []) { const x = PROGRAM_STATS.get(a.program_id); if (x) x.curriculum = true; }

    refreshColleges();
    renderProgramPicker();
    refreshBulkProgramFilter();
    renderPrograms();
}

function renderPrograms() {
    const body  = $('programs-body');
    const count = $('programs-count');
    if (!body) return;

    if (count) count.textContent = PROGRAMS.length ? `${activePrograms().length}` : '';

    if (!PROGRAMS.length) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-graduation-cap" aria-hidden="true"></i>
                <h3>No programmes yet</h3>
                <p>The Registrar's Office adds them on its Programs page.</p>
            </div>`;
        return;
    }

    body.innerHTML = `
        <div class="table-wrap">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Code</th><th>Name</th><th>College</th><th>Status</th>
                        <th class="prog-num">Faculty</th>
                        <th class="prog-num">Registrar</th>
                        <th class="prog-num">Department</th>
                        <th class="prog-num">Students</th>
                        <th>Curriculum</th>
                    </tr>
                </thead>
                <tbody>
                    ${PROGRAMS.map(p => {
                        const st = PROGRAM_STATS.get(p.id) ?? { faculty: 0, registrar: 0, department: 0, students: 0, curriculum: false };
                        const off = p.is_active === false;
                        return `
                        <tr${off ? ' class="row-off"' : ''}>
                            <td class="mono"><strong>${escapeHtml(p.code)}</strong></td>
                            <td>${escapeHtml(p.name)}</td>
                            <td>${p.college ? escapeHtml(p.college) : '<span class="pill waiting">not set</span>'}</td>
                            <td>${off
                                ? '<span class="pill off" title="Nothing new can be added to it. Its students and staff keep working. The Registrar\'s Office can make it active again.">Inactive</span>'
                                : '<span class="pill ok">Active</span>'}</td>
                            <td class="prog-num">${st.faculty}</td>
                            <td class="prog-num">${st.registrar}</td>
                            <td class="prog-num">${st.department}</td>
                            <td class="prog-num">${st.students}</td>
                            <td>${st.curriculum
                                ? '<span class="pill ok">Published</span>'
                                : '<span class="pill waiting" title="Department Staff has not activated a curriculum">None yet</span>'}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>`;
}

/* ---------- academic term (read-only here) ---------- */

/* The Registrar's Office changes the term (db/141). The Administrator only sees it, here and in the header. The card is drawn by
   shared/js/app/termcontrol.js, which writes only through registrar_set_term, and that refuses anyone who is not a Registrar. */
async function loadTermConfig() {
    const el = $('term-root');
    if (!el || !window.TermControl) return;
    await window.TermControl.mount(el, { client: PREVIEW ? null : supabase, canChange: false });
}


/* ---------- EDP student list (db/084) ---------- */

/* The students the EDP office has confirmed. Self-registration is checked against this later. An upload
   adds new IDs and updates the ones already there; it never removes anyone. */

const EDP_PAGE_SIZE = 20;
const EDP_BATCH = 500;
let EDP = [];                  // rows as stored, each with program_code added
let EDP_OK = [];               // rows of the file that passed, waiting for "Save"
let EDP_BAD = [];
let EDP_FILE = '';
let EDP_PAGE = 1;
let EDP_ARMED = null;          // student_id whose Delete button is waiting for its second click
let edpInitialized = false;

function initEdpList() {
    if (!edpInitialized) {
        edpInitialized = true;
        $('edp-file')?.addEventListener('change', handleEdpFile);
        $('edp-template')?.addEventListener('click', downloadEdpTemplate);
        $('edp-search')?.addEventListener('input', () => { EDP_PAGE = 1; EDP_ARMED = null; renderEdpList(); });
        $('edp-body')?.addEventListener('click', onEdpBodyClick);
        $('edp-find')?.addEventListener('click', findEdpAccountsToCreate);
        $('edp-create-preview')?.addEventListener('click', onEdpCreateClick);
        setText('edp-batch-size', String(EDP_CREATE_BATCH));
    }
    loadEdpList();
}

async function loadEdpList() {
    if (PREVIEW) { renderEdpList(); return; }
    if (!supabase) return;

    if (!PROGRAMS_READY) {
        const prog = await readPrograms('id, code, name');
        if (!prog.error) { PROGRAMS = prog.data ?? []; PROGRAMS_READY = true; }
    }

    // The server returns at most 1000 rows a request, so read the list in pages of that size.
    const rows = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
            .from('expected_student')
            .select('student_id, first_name, middle_name, last_name, program_id, email, year_level, curriculum_year, updated_at')
            .order('student_id')
            .range(from, from + 999);
        if (error) {
            console.warn('EDP list load failed:', error.message);
            showMsg('edp-msg', 'Could not load the list. ' + error.message);
            return;
        }
        rows.push(...data);
        if (data.length < 1000) break;
    }
    EDP = rows.map(r => ({ ...r, program_code: PROGRAMS.find(p => p.id === r.program_id)?.code ?? '' }));
    renderEdpList();
}

const edpIds = () => new Set(EDP.map(r => r.student_id));
const edpRegistered = () => new Set(STUDENTS.map(s => s.student_id).filter(Boolean));

function renderEdpList() {
    const body  = $('edp-body');
    const count = $('edp-count');
    if (!body) return;

    const list = CurriculogicExpectedStudents.search(EDP, $('edp-search')?.value);
    const pages = Math.max(1, Math.ceil(list.length / EDP_PAGE_SIZE));
    EDP_PAGE = Math.min(Math.max(1, EDP_PAGE), pages);
    const from = (EDP_PAGE - 1) * EDP_PAGE_SIZE;
    const shown = list.slice(from, from + EDP_PAGE_SIZE);

    if (count) count.textContent = EDP.length ? `${list.length} of ${EDP.length}` : '';

    if (EDP.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-clipboard-list" aria-hidden="true"></i>
                <h3>The list is empty</h3>
                <p>Upload the file EDP sent you and the students will appear here.</p>
            </div>`;
        return;
    }
    if (list.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <h3>No matches</h3>
                <p>No one on the list matches that search.</p>
            </div>`;
        return;
    }

    const registered = edpRegistered();
    body.innerHTML = `
        <div class="table-wrap">
            <table class="data-table">
                <thead>
                    <tr>
                        <th>Student ID</th>
                        <th>Name</th>
                        <th>Programme</th>
                        <th>Year</th>
                        <th>Curriculum</th>
                        <th>Email on file</th>
                        <th>Account</th>
                        <th></th>
                    </tr>
                </thead>
                <tbody>
                    ${shown.map(s => `
                    <tr>
                        <td class="mono">${escapeHtml(s.student_id)}</td>
                        <td><strong>${escapeHtml(fullName(s))}</strong></td>
                        <td>${escapeHtml(s.program_code || '—')}</td>
                        <td>${s.year_level ? escapeHtml(String(s.year_level)) : '<span class="dim">—</span>'}</td>
                        <td>${edpCurriculumCell(s.year_level, s.curriculum_year ?? null)}</td>
                        <td class="dim">${escapeHtml(s.email)}</td>
                        <td>${registered.has(s.student_id) ? '<span class="pill ok">Registered</span>' : '<span class="pill waiting">Not yet</span>'}${EDP_ARMED === s.student_id && registered.has(s.student_id) ? '<div class="dim edp-keep">Already has an account. It stays.</div>' : ''}</td>
                        <td>
                            <button type="button" class="btn-small" data-edp-delete="${escapeHtml(s.student_id)}">
                                ${EDP_ARMED === s.student_id ? 'Click again to remove from list' : 'Remove from list'}
                            </button>
                        </td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>
        <p class="dim edp-note">Removing a student only takes them off this list, so they can no longer register on their own. An account that already exists is not affected. To stop an account, use Stop on the Students page.</p>
        ${pages > 1 ? `
        <div class="pager">
            <span class="dim">${from + 1}–${from + shown.length} of ${list.length}</span>
            <span class="pager-btns">
                <button type="button" class="btn-small" data-edp-page="prev" ${EDP_PAGE === 1 ? 'disabled' : ''}>Previous</button>
                <span class="pager-now">Page ${EDP_PAGE} of ${pages}</span>
                <button type="button" class="btn-small" data-edp-page="next" ${EDP_PAGE === pages ? 'disabled' : ''}>Next</button>
            </span>
        </div>` : ''}`;
}

async function onEdpBodyClick(e) {
    const pageBtn = e.target.closest('[data-edp-page]');
    if (pageBtn && !pageBtn.disabled) {
        EDP_PAGE += pageBtn.dataset.edpPage === 'next' ? 1 : -1;
        EDP_ARMED = null;
        renderEdpList();
        return;
    }

    const del = e.target.closest('[data-edp-delete]');
    if (!del) return;
    const id = del.dataset.edpDelete;

    // Removing someone is not undone by an upload, so it takes a second click.
    if (EDP_ARMED !== id) { EDP_ARMED = id; renderEdpList(); return; }
    EDP_ARMED = null;

    if (!PREVIEW) {
        const { error } = await supabase.from('expected_student').delete().eq('student_id', id);
        if (error) { showMsg('edp-msg', 'Could not remove that student. ' + error.message); renderEdpList(); return; }
    }
    EDP = EDP.filter(r => r.student_id !== id);
    forgetStudentEdp();
    showMsg('edp-msg', `Student ${id} removed from the list.`, 'success');
    renderEdpList();
}

function downloadEdpTemplate() {
    const code = PROGRAMS[0]?.code ?? '';
    const rows = [{ student_id: '24001187', first_name: 'Althea', middle_name: 'Reyes', last_name: 'Villanueva', program_code: code, email: 'althea.villanueva@uc.edu.ph', year_level: '2', curriculum_year: '2023' }];
    const ws = XLSX.utils.json_to_sheet(rows, { header: CurriculogicExpectedStudents.COLUMNS });
    ws['!cols'] = [{ wch: 14 }, { wch: 16 }, { wch: 16 }, { wch: 20 }, { wch: 14 }, { wch: 32 }, { wch: 12 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'EDP list');
    XLSX.writeFile(wb, 'edp-student-list-template.xlsx');
}

function edpStatus(state, text, percent = null) {
    const box = $('edp-status');
    if (!box) return;
    if (!state) { box.hidden = true; return; }
    box.hidden = false;
    box.className = 'gu-status' + (state === 'working' ? '' : ' is-' + state);
    setText('edp-status-text', text);
    const pct = percent == null ? null : Math.max(0, Math.min(100, Math.round(percent)));
    setText('edp-status-pct', pct == null ? '' : pct + '%');
    const fill = $('edp-status-fill');
    if (fill) fill.style.width = (pct ?? 0) + '%';
}
const edpProgress = (u) => edpStatus('working', u.detail ? `${u.label}: ${u.detail}` : u.label, u.percent);

async function handleEdpFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    showMsg('edp-msg', '');
    EDP_OK = []; EDP_BAD = [];
    $('edp-preview').innerHTML = '';

    const t = window.UploadProgress.tracker([
        { id: 'read',  weight: 70, label: 'Reading the file' },
        { id: 'check', weight: 30, label: 'Checking the rows' },
    ]);
    edpProgress(t.update('read', 0));
    await yieldToUi();

    try {
        const rows = await readEdpFile(file);
        edpProgress(t.update('check', 0, plural(rows.length, 'row')));
        await yieldToUi();
        const curricula = await loadCurricula();
        const { ok, bad } = CurriculogicExpectedStudents.checkRows(rows, PROGRAMS, edpIds(), new Map(EDP.map(s => [String(s.email ?? '').trim().toLowerCase(), s.student_id])), curricula, DRAFT_CURRICULA, RETIRED_CURRICULA);
        EDP_OK = ok; EDP_BAD = bad; EDP_FILE = file.name;
        renderEdpPreview();
        edpStatus('done', `${plural(rows.length, 'row')} read and checked${rows.sheetNote ? ' (' + rows.sheetNote + ')' : ''}`, t.finish().percent);
    } catch (err) {
        console.error('EDP list parse failed:', err);
        edpStatus('error', 'Could not read that file.');
        showMsg('edp-msg', 'Could not read that file. ' + err.message);
    }
}

async function readEdpFile(file) {
    const fileIssue = CurriculogicUploadLimits.fileProblem(file, 'edplist');
    if (fileIssue) throw new Error(fileIssue);
    if (!PROGRAMS_READY && !PREVIEW && supabase) {
        const prog = await readPrograms('id, code, name');
        if (!prog.error) { PROGRAMS = prog.data ?? []; PROGRAMS_READY = true; }
    }

    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: false, cellDates: false });
    if (!wb.SheetNames.length) throw new Error('File has no readable sheet.');

    const picked = CurriculogicExpectedStudents.pickSheet(wb.SheetNames.map(name => ({
        name,
        aoa: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: false }).slice(0, 1),
    })));
    if (!picked) {
        throw new Error('No sheet in this file has the columns student_id and email. Download the template and fill it in.');
    }

    // raw:false returns what the cell shows, so a student ID stored as a number keeps its digits.
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[picked.name], { defval: '', raw: false });
    if (rows.length === 0) throw new Error('File is empty.');
    const rowsIssue = CurriculogicUploadLimits.rowsProblem(rows.length, 'edplist');
    if (rowsIssue) throw new Error(rowsIssue);

    const parsed = rows.map((r, i) => {
        const out = { __line: i + 2 };
        for (const [k, v] of Object.entries(r)) out[normalizeHeader(k)] = String(v ?? '').trim();
        return out;
    });
    parsed.sheetNote = picked.skipped.length
        ? `sheet "${picked.name}" used, ${plural(picked.skipped.length, 'other sheet')} skipped`
        : '';
    return parsed;
}

/* The Curriculum cell of an EDP row, in the preview and in the list: the year, "Active" when blank, and a warning mark when a
   student above Year 1 has no year (they would land on the active curriculum). */
function edpCurriculumCell(yearLevel, curriculumYear, isUpdate = false) {
    if (curriculumYear) return escapeHtml(String(curriculumYear));
    if (curriculumYear === undefined && isUpdate) return '<span class="dim">kept</span>';
    const warn = CurriculogicExpectedStudents.blankCurriculumWarning(yearLevel, curriculumYear ?? null, isUpdate);
    return warn
        ? `<span class="edp-year-warn" title="${escapeHtml(warn)}"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Active</span>`
        : '<span class="dim">Active</span>';
}

function renderEdpPreview() {
    const box = $('edp-preview');
    if (!box) return;
    const ok = EDP_OK, bad = EDP_BAD;
    const updates = ok.filter(r => r.isUpdate).length;
    const adds = ok.length - updates;
    const noYear = ok.filter(r => CurriculogicExpectedStudents.blankCurriculumWarning(r.yearLevel, r.curriculumYear, r.isUpdate)).length;

    box.innerHTML = `
        <div class="notice ${bad.length ? 'pending' : 'info'}">
            <i class="fa-solid ${bad.length ? 'fa-triangle-exclamation' : 'fa-circle-info'}" aria-hidden="true"></i>
            <div>
                <strong>${plural(ok.length, 'student')} ready${bad.length ? `, ${bad.length} rejected` : ''}</strong>
                <span class="dim"> · ${escapeHtml(EDP_FILE)}${ok.length ? ` · ${adds} new, ${updates} updated` : ''}</span>
            </div>
        </div>`;

    if (noYear) {
        box.innerHTML += `
        <div class="notice pending">
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            <div>
                <strong>${plural(noYear, 'student')} above Year 1 ${noYear === 1 ? 'has' : 'have'} no curriculum year.</strong>
                <span class="dim"> They will be placed on the active curriculum when they register. If they started earlier, add the year they started to the file. You can still save as it is.</span>
            </div>
        </div>`;
    }

    if (bad.length) {
        box.innerHTML += `
            <h3 class="group-head" style="margin-top:var(--s3);">Rejected rows</h3>
            <div class="table-wrap">
                <table class="data-table">
                    <thead><tr><th>Line</th><th>Student ID</th><th>Name</th><th>Reason</th></tr></thead>
                    <tbody>${bad.slice(0, 10).map(b => `
                        <tr>
                            <td class="num">${b.line}</td>
                            <td class="mono">${escapeHtml(b.studentId || '—')}</td>
                            <td>${escapeHtml(b.first)} ${escapeHtml(b.last)}</td>
                            <td>${escapeHtml(b.why)}</td>
                        </tr>`).join('')}</tbody>
                </table>
                ${bad.length > 10 ? `<p class="dim" style="margin-top:var(--s2);">and ${bad.length - 10} more</p>` : ''}
            </div>`;
    }

    if (ok.length) {
        box.innerHTML += `
            <h3 class="group-head" style="margin-top:var(--s3);">Ready to save (${ok.length})</h3>
            <div class="table-wrap">
                <table class="data-table">
                    <thead><tr><th>Student ID</th><th>Name</th><th>Programme</th><th>Year</th><th>Curriculum</th><th>Email</th><th></th></tr></thead>
                    <tbody>${ok.slice(0, 10).map(r => `
                        <tr>
                            <td class="mono">${escapeHtml(r.studentId)}</td>
                            <td>${escapeHtml(r.first)} ${escapeHtml(r.last)}</td>
                            <td>${escapeHtml(r.programCode)}</td>
                            <td>${r.yearLevel ? escapeHtml(String(r.yearLevel)) : '<span class="dim">\u2014</span>'}</td>
                            <td>${edpCurriculumCell(r.yearLevel, r.curriculumYear, r.isUpdate)}</td>
                            <td class="dim">${escapeHtml(r.email)}</td>
                            <td>${r.isUpdate ? '<span class="pill info">Update</span>' : '<span class="pill ok">New</span>'}</td>
                        </tr>`).join('')}</tbody>
                </table>
                ${ok.length > 10 ? `<p class="dim" style="margin-top:var(--s2);">and ${ok.length - 10} more</p>` : ''}
            </div>
            <button class="btn-accent" id="edp-commit" style="margin-top:var(--s3);">
                <i class="fa-solid fa-check" aria-hidden="true"></i>
                <span>Save ${plural(ok.length, 'student')} to the list</span>
            </button>`;
    }

    $('edp-commit')?.addEventListener('click', commitEdpList);
}

async function commitEdpList() {
    if (EDP_OK.length === 0) return;
    const btn = $('edp-commit');
    if (btn) btn.disabled = true;

    const total = EDP_OK.length;
    const t = window.UploadProgress.tracker([{ id: 'save', weight: 100, label: 'Saving the list' }]);
    edpProgress(t.update('save', 0, `0 of ${total}`));

    const now = new Date().toISOString();
    const records = EDP_OK.map(r => ({
        student_id: r.studentId, first_name: r.first, middle_name: r.middle, last_name: r.last,
        program_id: r.programId, email: r.email, year_level: r.yearLevel, curriculum_year: r.curriculumYear, updated_at: now,
    }));

    try {
        if (!PREVIEW) {
            for (let i = 0; i < records.length; i += EDP_BATCH) {
                const { error } = await supabase.from('expected_student').upsert(records.slice(i, i + EDP_BATCH), { onConflict: 'student_id' });
                if (error) throw new Error(error.message);
                edpProgress(t.update('save', window.UploadProgress.fraction(Math.min(i + EDP_BATCH, total), total), `${Math.min(i + EDP_BATCH, total)} of ${total}`));
            }
        }
    } catch (err) {
        console.error('EDP list save failed:', err);
        edpStatus('error', 'Saving stopped.');
        showMsg('edp-msg', 'Could not save the list. ' + err.message + ' Rows saved before the error stay saved; upload the file again to finish.');
        if (btn) btn.disabled = false;
        await loadEdpList();
        return;
    }

    const adds = EDP_OK.filter(r => !r.isUpdate).length;
    const updates = total - adds;
    if (PREVIEW) {
        const byId = new Map(EDP.map(r => [r.student_id, r]));
        for (const r of records) byId.set(r.student_id, { ...r, program_code: PROGRAMS.find(p => p.id === r.program_id)?.code ?? '' });
        EDP = [...byId.values()];
    }
    EDP_OK = []; EDP_BAD = [];
    forgetStudentEdp();
    $('edp-preview').innerHTML = '';
    $('edp-file').value = '';
    edpStatus('done', `${plural(total, 'student')} saved`, 100);
    showMsg('edp-msg', `Saved: ${adds} new, ${updates} updated.`, 'success');
    if (!PREVIEW) await loadEdpList(); else renderEdpList();
}


/* ---- create accounts from the list ----
   A listed student gets a pre-approved account (create_user_account, the same path as the bulk upload) and
   a setup link at the address EDP has on file. Opening that link and choosing a password is what proves
   the person is the student, so the Registrar's approval is not needed for them. Self-registration stays,
   for everyone who is not on the list. At most EDP_CREATE_BATCH accounts a go: the email sender has hourly
   and daily limits, and a second click picks up the rest. */

const EDP_CREATE_BATCH = 50;
let EDP_TODO = null;           // { create, skipped, later } from the last check
let EDP_CREATE_ARMED = false;  // the create button is waiting for its second click

/* Which of these students already have an account, by student ID or by email. Asked of the database, not
   of the Students list on screen, which may not hold everyone. */
async function findTakenAccounts(rows) {
    const ids = new Set(), emails = new Set();
    if (PREVIEW) {
        STUDENTS.forEach(s => { if (s.student_id) ids.add(s.student_id); if (s.email) emails.add(s.email.toLowerCase()); });
        return { ids, emails };
    }
    for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const [byId, byEmail] = await Promise.all([
            supabase.from('university_student').select('student_id').in('student_id', chunk.map(r => r.student_id)),
            supabase.from('university_student').select('email').in('email', chunk.map(r => r.email.toLowerCase())),
        ]);
        if (byId.error) throw new Error(byId.error.message);
        if (byEmail.error) throw new Error(byEmail.error.message);
        byId.data.forEach(r => ids.add(r.student_id));
        byEmail.data.forEach(r => emails.add(String(r.email).toLowerCase()));
    }
    return { ids, emails };
}

async function findEdpAccountsToCreate() {
    const box = $('edp-create-preview');
    if (!box) return;
    EDP_CREATE_ARMED = false;
    showMsg('edp-msg', '');
    if (EDP.length === 0) { box.innerHTML = ''; return showMsg('edp-msg', 'The list is empty. Upload the EDP file first.'); }

    box.innerHTML = '<p class="dim" style="margin-top:var(--s2);">Checking…</p>';
    try {
        const taken = await findTakenAccounts(EDP);
        EDP_TODO = CurriculogicExpectedStudents.accountCandidates(EDP, taken.ids, taken.emails, EDP_CREATE_BATCH);
    } catch (err) {
        console.error('EDP account check failed:', err);
        box.innerHTML = '';
        return showMsg('edp-msg', 'Could not check the existing accounts. ' + err.message);
    }
    renderEdpCreatePreview();
}

function renderEdpCreatePreview() {
    const box = $('edp-create-preview');
    if (!box || !EDP_TODO) return;
    const { create, skipped, later } = EDP_TODO;

    let html = `
        <div class="notice ${create.length ? 'info' : 'pending'}" style="margin-top:var(--s2);">
            <i class="fa-solid ${create.length ? 'fa-circle-info' : 'fa-circle-check'}" aria-hidden="true"></i>
            <div>
                <strong>${create.length
                    ? `${plural(create.length, 'account')} can be created now`
                    : 'Nobody on the list needs an account'}</strong>
                <span class="dim">${skipped.length ? ` · ${skipped.length} skipped (already have one)` : ''}${later ? ` · ${later} more after this batch` : ''}</span>
            </div>
        </div>`;

    if (create.length) {
        html += `
            <div class="table-wrap">
                <table class="data-table">
                    <thead><tr><th>Student ID</th><th>Name</th><th>Programme</th><th>Year</th><th>Setup link goes to</th></tr></thead>
                    <tbody>${create.slice(0, 10).map(r => `
                        <tr>
                            <td class="mono">${escapeHtml(r.student_id)}</td>
                            <td>${escapeHtml(fullName(r))}</td>
                            <td>${escapeHtml(r.program_code || '—')}</td>
                            <td>${r.year_level ? escapeHtml(String(r.year_level)) : '<span class="dim">—</span>'}</td>
                            <td class="dim">${escapeHtml(r.email)}</td>
                        </tr>`).join('')}</tbody>
                </table>
                ${create.length > 10 ? `<p class="dim" style="margin-top:var(--s2);">and ${create.length - 10} more</p>` : ''}
            </div>
            <button class="btn-accent" id="edp-create" style="margin-top:var(--s3);">
                <i class="fa-solid fa-user-plus" aria-hidden="true"></i>
                <span>${EDP_CREATE_ARMED
                    ? `Click again to create ${plural(create.length, 'account')} and send ${plural(create.length, 'email')}`
                    : `Create ${plural(create.length, 'account')} and email the setup links`}</span>
            </button>`;
    }
    box.innerHTML = html;
}

async function onEdpCreateClick(e) {
    if (!e.target.closest('#edp-create')) return;
    // Creating accounts and sending email cannot be taken back, so it takes a second click.
    if (!EDP_CREATE_ARMED) { EDP_CREATE_ARMED = true; return renderEdpCreatePreview(); }
    EDP_CREATE_ARMED = false;
    await createEdpAccounts();
}

async function createEdpAccounts() {
    const todo = EDP_TODO?.create ?? [];
    if (todo.length === 0) return;
    const btn = $('edp-create');
    if (btn) btn.disabled = true;

    const dep = resolveDepartment('student', '');
    const total = todo.length;
    const t = window.UploadProgress.tracker([
        { id: 'create', weight: 55, label: 'Creating accounts' },
        { id: 'email',  weight: 40, label: 'Emailing setup links' },
        { id: 'history', weight: 5, label: 'Saving the history' },
    ]);
    edpProgress(t.update('create', 0, `0 of ${total}`));
    await yieldToUi();

    const success = [], failed = [];
    for (const [i, row] of todo.entries()) {
        edpProgress(t.update('create', window.UploadProgress.fraction(i, total), `${i} of ${total}`));
        if (PREVIEW) { await new Promise(r => setTimeout(r, 80)); success.push(row); continue; }
        try {
            const { error } = await supabase.rpc('create_user_account', {
                p_first_name: row.first_name,
                p_last_name: row.last_name,
                p_email: row.email,
                p_password: null,                       // a random one nobody sees; they choose their own
                p_role: 'student',
                p_student_id: row.student_id,
                p_department: dep.value ?? '',
                p_year_level: row.year_level ? String(row.year_level) : null,
                p_program_code: row.program_code,
                p_declared_path: 'existing',
            });
            if (error) { failed.push({ ...row, why: error.message }); }
            else {
                success.push(row);
                // The middle name the list gives (create_user_account does not take it; db/104).
                if (row.middle_name) {
                    const { error: mnErr } = await supabase.rpc('set_student_middle_name', { p_student_id: row.student_id, p_middle: row.middle_name });
                    if (mnErr) console.warn('Middle name not saved for', row.student_id, mnErr.message);
                }
                // The curriculum the student started under, when the list says one (the account starts on the active one).
                if (row.curriculum_year) {
                    const { error: cyErr } = await supabase.rpc('set_student_curriculum', { p_student_id: row.student_id, p_year: row.curriculum_year });
                    if (cyErr) row.curriculumNote = cyErr.message;
                }
            }
        } catch (err) {
            failed.push({ ...row, why: err.message });
        }
    }
    edpProgress(t.update('create', 1, `${total} of ${total}`));

    // One setup link per account. A failed email never undoes an account: the person can ask for the link
    // again with "Forgot password". When the sender says its limit is reached the rest are marked and skipped.
    const redirectTo = CurriculogicPasswordReset.setPasswordUrl(window.location.href);
    let stopped = null;
    for (const [i, row] of success.entries()) {
        edpProgress(t.update('email', window.UploadProgress.fraction(i, success.length), `${i} of ${success.length}`));
        if (stopped) { row.mail = { ok: false, message: stopped }; continue; }
        row.mail = PREVIEW ? { ok: true } : await CurriculogicPasswordReset.sendSetupLink(supabase, row.email, redirectTo);
        if (!row.mail.ok && /Too many emails|check the email settings/.test(row.mail.message)) stopped = row.mail.message;
        if (!PREVIEW) await new Promise(r => setTimeout(r, 700));
    }
    edpProgress(t.update('email', 1, `${success.length} of ${success.length}`));
    const mailed = success.filter(r => r.mail?.ok).length;
    const notMailed = success.length - mailed;

    edpProgress(t.update('history', 0));
    await saveBulkHistory('EDP list: create accounts', success.length, failed.length);

    edpStatus(failed.length ? 'wait' : 'done',
        failed.length ? `Created ${success.length} of ${total}, ${failed.length} failed` : `Created ${plural(success.length, 'account')}`,
        t.finish().percent);

    // What happened, and what to do about anything that did not work.
    const box = $('edp-create-preview');
    if (box) {
        box.innerHTML = `
            <div class="notice ${failed.length || notMailed ? 'pending' : 'success'}" style="margin-top:var(--s2);">
                <i class="fa-solid ${failed.length || notMailed ? 'fa-triangle-exclamation' : 'fa-circle-check'}" aria-hidden="true"></i>
                <div>
                    <strong>${plural(success.length, 'account')} created, ${mailed} emailed${failed.length ? `, ${failed.length} failed` : ''}</strong>
                    ${notMailed ? `<div>${plural(notMailed, 'person')} did not get the email${stopped ? ` (${escapeHtml(stopped)})` : ''}. They can use "Forgot password" on the sign-in page to get a link.</div>` : ''}
                </div>
            </div>
            ${failed.length ? `
            <div class="table-wrap">
                <table class="data-table">
                    <thead><tr><th>Student ID</th><th>Name</th><th>Reason</th></tr></thead>
                    <tbody>${failed.slice(0, 10).map(f => `
                        <tr><td class="mono">${escapeHtml(f.student_id)}</td><td>${escapeHtml(fullName(f))}</td><td>${escapeHtml(f.why)}</td></tr>`).join('')}</tbody>
                </table>
                ${failed.length > 10 ? `<p class="dim" style="margin-top:var(--s2);">and ${failed.length - 10} more</p>` : ''}
            </div>` : ''}`;
    }
    EDP_TODO = null;
    forgetStudentEdp();
    showMsg('edp-msg', `${plural(success.length, 'account')} created from the list.`, 'success');
    if (!PREVIEW) { await loadStudents(); renderEdpList(); } else renderEdpList();
}


/* ---------- system logs (read-only) ----------
   Shows the project's own log tables to the Administrator: audit_log (activity), account_stop_log (accounts),
   bulk_upload_history (uploads), maintenance_log (nightly cleanup) and cura_usage (Cura speed and failures).
   Every rule about wording, masking and summing is in shared/js/records/systemlogs.js, which is tested.
   Nothing here writes. The database lets only an Administrator read these tables (db/089 and earlier). */

const SL = window.CurriculogicSystemLogs;
const LOGS_PAGE = 50;
const LOG_ROLE_TABLES = ['system_administrator', 'registrar_staff', 'faculty_staff', 'department_staff', 'university_student'];
const LOG_ROLE_OF_TABLE = {
    system_administrator: 'system_administrator', registrar_staff: 'registrar_staff', faculty_staff: 'faculty_staff',
    department_staff: 'department_staff', university_student: 'student',
};

const LOGS = {
    tab: 'users',
    people: new Map(),    // sign-in id -> "Name (Role)", filled as rows are read
    maint: [],            // maintenance_log rows (the latest 300)
    cura: [],             // cura_usage rows from the last 7 days
    users: [],            // one row per account for the User status table (SL.buildUsers)
    rolesFor: null,       // the users array the role cards were last built from
    signIns: new Map(),   // 'role:id' -> when that account last signed in; null when the times could not be read
};
let logsInitialized = false;

/* Sample data for ?preview, so the page can be seen without signing in. */
const PREVIEW_NOW = Date.now();
const prevAgo = (h) => new Date(PREVIEW_NOW - h * 3600000).toISOString().replace('Z', '');
const PREVIEW_PEOPLE = new Map([['u1', 'System Admin (Administrator)'], ['u2', 'Dept Staff (Department)'], ['u3', 'Registrar Staff (Registrar)']]);
const PREVIEW_STOPS = [
    { seq: 2, role: 'student', target_id: 's1', action: 'restore', reason: null, actor_id: 'u1', created_at: prevAgo(10) + 'Z' },
    { seq: 1, role: 'student', target_id: 's1', action: 'stop', reason: 'Not enrolled this year', actor_id: 'u1', created_at: prevAgo(60) + 'Z' },
];
const PREVIEW_UPLOADS = [
    { id: 'b1', admin_id: 'admin1', file_name: 'edp-list-2026.csv', total_rows: 40, success_count: 38, failed_count: 2, created_at: prevAgo(80) + 'Z' },
];
const PREVIEW_MAINT = [
    { ran_at: prevAgo(20) + 'Z', task: 'unconfirmed_signups', rows_found: 0, dry_run: false },
    { ran_at: prevAgo(20) + 'Z', task: 'read_notifications', rows_found: 2, dry_run: false },
    { ran_at: prevAgo(20) + 'Z', task: 'stg_subject', rows_found: 5, dry_run: false },
];
const PREVIEW_CURA = [
    { created_at: prevAgo(0.2) + 'Z', client: 'web', status: 'ok', duration_ms: 37659, model: 'gemini-flash-lite-latest', attempts: 3, had_wishes: false },
    { created_at: prevAgo(1) + 'Z', client: 'web', status: 'ok', duration_ms: 4200, model: 'gemini-3.1-flash-lite', attempts: 1, had_wishes: true },
    { created_at: prevAgo(3) + 'Z', client: 'app', status: 'busy', duration_ms: 46100, model: 'gemini-flash-lite-latest', attempts: 6, had_wishes: false },
    { created_at: prevAgo(5) + 'Z', client: 'web', status: 'ok', duration_ms: 5100, model: 'gemini-3.1-flash-lite', attempts: 1, had_wishes: false },
    { created_at: prevAgo(30) + 'Z', client: 'web', status: 'error', duration_ms: 900, model: null, attempts: 2, had_wishes: false },
];

function logsWhen(iso) {
    const t = SL.parseTime(iso);
    if (!Number.isFinite(t)) return '';
    return new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function logsEmpty(text) {
    return `<div class="empty"><i class="fa-solid fa-inbox" aria-hidden="true"></i><h3>${escapeHtml(text)}</h3></div>`;
}

function logsLoading(text = 'Loading') {
    return `<div class="empty"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><h3>${escapeHtml(text)}</h3></div>`;
}

/* Names for sign-in ids, read once per id from the role tables (an Administrator may read all of them). */
async function logsLearnPeople(userIds) {
    if (PREVIEW) { for (const [k, v] of PREVIEW_PEOPLE) LOGS.people.set(k, v); return; }
    const ids = [...new Set(userIds.filter(Boolean))].filter(id => !LOGS.people.has(id));
    if (!ids.length || !supabase) return;
    await Promise.all(LOG_ROLE_TABLES.map(async (table) => {
        const { data, error } = await supabase.from(table).select('user_id, first_name, last_name').in('user_id', ids);
        if (error) { console.warn(`logs: names from ${table} failed:`, error.message); return; }
        for (const p of data ?? []) {
            LOGS.people.set(p.user_id, `${fullName(p) || 'Unnamed'} (${SL.roleLabel(LOG_ROLE_OF_TABLE[table])})`);
        }
    }));
}

function logsPerson(id, role) {
    if (!id) return SL.roleLabel(role);
    return LOGS.people.get(id) ?? `Removed account (${SL.roleLabel(role)})`;
}

/* ---- User status: every account, its state, and when it last signed in ----
   The accounts come from the lists the Staff and Students pages already read; the state (active, stopped,
   pending, declined) is decided by accountstop.js, the same rule as those pages; the last sign-in time comes
   from admin_last_sign_ins (db/094), which answers only an Administrator. Nothing here writes. */

const USER_TABLE_LIMIT = 200;   // rows drawn at once; a filter narrows the rest
const USER_ROLE_NAMES = { student: 'Student', faculty: 'Faculty', registrar: 'Registrar', department: 'Department' };
const USER_STATE_LABELS = { active: 'Active', stopped: 'Stopped', pending: 'Pending', declined: 'Declined' };
const USER_STATE_PILL = { active: 'ok', stopped: 'bad', pending: 'waiting', declined: 'bad' };

/* Last sign-in times: a Map of 'role:id' -> time, or null when they could not be read. */
async function loadSignIns() {
    if (PREVIEW) {
        const m = new Map();
        [...PREVIEW_STUDENTS.map(r => ['student', r]), ...PREVIEW_STAFF.map(r => [r.role, r])].forEach(([role, r], i) => {
            if (i % 3 !== 2) m.set(`${role}:${r.id}`, new Date(PREVIEW_NOW - (i * 9 + 1) * 3600000).toISOString());
        });
        return m;
    }
    if (!supabase) return null;
    const { data, error } = await supabase.rpc('admin_last_sign_ins');
    if (error) { console.warn('logs: sign-in times failed:', error.message); return null; }
    return new Map((data ?? []).map(r => [`${r.role}:${r.account_id}`, r.last_sign_in_at]));
}

async function loadUsers() {
    const body = $('logs-users-body');
    if (body && !LIVE_QUIET) body.innerHTML = logsLoading();
    const [signIns] = await Promise.all([loadSignIns(), loadStopLog(), loadStaff(), loadStudents()]);
    LOGS.signIns = signIns;
    LOGS.users = SL.buildUsers({
        students: STUDENTS,
        staff: STAFF,
        signIns: signIns ?? new Map(),
        stateOf: (role, row) => CurriculogicAccountStop.accountState(role, row, STOPPED),
    });
    setText('logs-tabcount-users', LOGS.users.length ? String(LOGS.users.length) : '');
    renderLogsStats();
    renderUsers();
    loadAccountsLog();          // the stop and restore history, in the card below
}

/* A card for each kind of account: how many are active, and what the rest are. The whole card and each status pill
   are buttons: pressing one filters the table below (see applyUserFilter). */
function renderRoles(counts) {
    const roles = $('logs-roles');
    if (!roles) return;
    roles.innerHTML = SL.USER_ROLES.map((role) => {
        const c = counts[role];
        const pill = (state, cls, text) => c[state]
            ? `<button type="button" class="pill ${cls}" data-pick-role="${escapeHtml(role)}" data-pick-state="${state}" aria-pressed="false" title="Show only these accounts">${c[state]} ${escapeHtml(text)}</button>`
            : '';
        const rolePills = [pill('stopped', 'bad', 'stopped'), pill('pending', 'waiting', 'pending'), pill('declined', 'bad', 'declined')].join('')
            || (c.total ? '<span class="dim">All active</span>' : '<span class="dim">No accounts yet</span>');
        return `<div class="logs-role" data-role="${escapeHtml(role)}">
            <button type="button" class="logs-role-main" data-pick-role="${escapeHtml(role)}" aria-pressed="false" aria-label="Show ${USER_ROLE_NAMES[role]} accounts">
                <span class="stat-label">${USER_ROLE_NAMES[role]}</span><b class="n">${c.active}</b><span class="sub">active of ${c.total}</span>
            </button>
            <div class="logs-role-pills">${rolePills}</div></div>`;
    }).join('');
}

/* Marks the card, pill or tile that matches the filters now. Runs after every change of the filters, typed or pressed. */
function paintRoleSelection() {
    const role = $('logs-u-role')?.value || '';
    const state = $('logs-u-state')?.value || '';
    document.querySelectorAll('#logs-roles .logs-role').forEach((card) => {
        const on = card.dataset.role === role && state === '';
        card.classList.toggle('is-picked', on);
        card.querySelector('.logs-role-main')?.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('#logs-roles .pill[data-pick-state]').forEach((pill) => {
        const on = pill.dataset.pickRole === role && pill.dataset.pickState === state;
        pill.classList.toggle('is-picked', on);
        pill.setAttribute('aria-pressed', String(on));
    });
    const tile = document.querySelector('[data-act="active-accounts"]');
    const tileOn = role === '' && state === 'active';
    tile?.classList.toggle('is-picked', tileOn);
    tile?.setAttribute('aria-pressed', String(tileOn));
}

/* A card, a pill or the Active accounts tile was pressed: set the two filters (or clear them if it was already on). */
function applyUserFilter(pick) {
    const next = SL.toggleUserFilter({ role: $('logs-u-role')?.value || '', state: $('logs-u-state')?.value || '' }, pick);
    if ($('logs-u-role')) $('logs-u-role').value = next.role;
    if ($('logs-u-state')) $('logs-u-state').value = next.state;
    if ($('logs-u-term')) $('logs-u-term').value = '';
    renderUsers();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (next.role || next.state) $('logs-users-body')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
}

function renderUsers() {
    const body = $('logs-users-body');
    if (!body) return;

    // The cards are built once for each load of the data; pressing one only repaints them (so the focus stays).
    if (LOGS.rolesFor !== LOGS.users) { renderRoles(SL.statusCounts(LOGS.users)); LOGS.rolesFor = LOGS.users; }

    const list = SL.filterUsers(LOGS.users, {
        role: $('logs-u-role')?.value || '',
        state: $('logs-u-state')?.value || '',
        term: $('logs-u-term')?.value || '',
    });
    setText('logs-users-count', LOGS.users.length ? `${list.length} of ${LOGS.users.length} accounts` : '');
    paintRoleSelection();
    const note = $('logs-users-note');
    const noteText = SL.userFilterNote({ role: $('logs-u-role')?.value || '', state: $('logs-u-state')?.value || '' }, list.length, LOGS.users.length);
    if (note) {
        note.hidden = !noteText;
        note.innerHTML = noteText ? `${escapeHtml(noteText)} <button type="button" class="btn-link" data-clear-users>Show all accounts</button>` : '';
    }

    if (!LOGS.users.length) { body.innerHTML = logsEmpty('No accounts to show.'); return; }
    if (!list.length) { body.innerHTML = logsEmpty('No account matches these filters.'); return; }

    const shown = list.slice(0, USER_TABLE_LIMIT);
    const rows = shown.map((u) => {
        const signIn = LOGS.signIns === null
            ? '<span class="dim">Not available</span>'
            : (() => {
                const si = SL.signInText(u.lastSignIn);
                return si.never
                    ? '<span class="never">Never signed in</span>'
                    : `${escapeHtml(si.text)}<br><span class="dim">${escapeHtml(logsWhen(new Date(u.lastSignIn).toISOString()))}</span>`;
            })();
        const programme = PROGRAMS.find(p => p.id === u.programId)?.code || '—';
        const sub = [u.ident, u.email].filter(Boolean).join(' · ');
        return `<tr class="logs-row">
            <td data-label="Account"><div class="logs-who"><span class="avatar" aria-hidden="true">${escapeHtml(SL.initials(u.name))}</span><div>${escapeHtml(u.name)}${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</div></div></td>
            <td data-label="Kind"><span class="logs-chip">${USER_ROLE_NAMES[u.role]}</span></td>
            <td data-label="Programme">${escapeHtml(programme)}</td>
            <td data-label="Status"><span class="pill ${USER_STATE_PILL[u.state] ?? 'waiting'}">${USER_STATE_LABELS[u.state] ?? escapeHtml(u.state)}</span></td>
            <td data-label="Last sign-in">${signIn}</td>
            <td data-label="Created">${u.createdAt ? escapeHtml(logsWhen(u.createdAt)) : '<span class="dim">—</span>'}</td>
        </tr>`;
    }).join('');

    body.innerHTML = `<div class="table-wrap logs-scroll"><table class="data-table logs-cards">
        <thead><tr><th>Account</th><th>Kind</th><th>Programme</th><th>Status</th><th>Last sign-in</th><th>Created</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
        ${list.length > shown.length ? `<p class="dim" style="margin:var(--s2) 0 0;">Showing the first ${shown.length} of ${list.length}. Narrow the filters to see the rest.</p>` : ''}`;
}

/* ---- Accounts ---- */

async function loadAccountsLog() {
    const body = $('logs-accounts-body');
    if (body && !LIVE_QUIET) body.innerHTML = logsLoading();

    let rows = [];
    if (PREVIEW) rows = PREVIEW_STOPS;
    else {
        const { data, error } = await supabase.from('account_stop_log')
            .select('seq, role, target_id, action, reason, actor_id, created_at')
            .order('seq', { ascending: false }).limit(100);
        if (error) { console.warn('logs: accounts failed:', error.message); if (body && !LIVE_QUIET) body.innerHTML = logsEmpty('Could not load this log.'); return; }
        rows = data ?? [];
    }

    // Who was stopped is a row id in that role's own table, not a sign-in id.
    const names = new Map();
    if (PREVIEW) names.set('student:s1', 'Maria Santos');
    else {
        const byTable = { student: 'university_student', faculty: 'faculty_staff', registrar: 'registrar_staff', department: 'department_staff' };
        await Promise.all(Object.entries(byTable).map(async ([role, table]) => {
            const ids = [...new Set(rows.filter(r => r.role === role).map(r => r.target_id))];
            if (!ids.length) return;
            const { data } = await supabase.from(table).select('id, first_name, last_name').in('id', ids);
            for (const p of data ?? []) names.set(`${role}:${p.id}`, fullName(p) || 'Unnamed');
        }));
    }
    await logsLearnPeople(rows.map(r => r.actor_id));

    setText('logs-accounts-count', rows.length ? `${rows.length} shown` : '');
    if (!body) return;
    if (!rows.length) { body.innerHTML = logsEmpty('No account has been stopped or restored yet.'); return; }

    body.innerHTML = `<div class="table-wrap logs-scroll"><table class="data-table">
        <thead><tr><th>When</th><th>Account</th><th>What</th><th>Reason</th><th>Done by</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
            <td>${escapeHtml(logsWhen(r.created_at))}<br><span class="dim">${escapeHtml(SL.agoLabel(r.created_at))}</span></td>
            <td>${escapeHtml(names.get(`${r.role}:${r.target_id}`) ?? 'Removed account')}<br><span class="dim">${escapeHtml(SL.roleLabel(r.role === 'student' ? 'student' : `${r.role}_staff`))}</span></td>
            <td><span class="pill ${r.action === 'stop' ? 'bad' : 'ok'}">${r.action === 'stop' ? 'Stopped' : 'Restored'}</span></td>
            <td>${r.reason ? escapeHtml(r.reason) : '<span class="dim">&mdash;</span>'}</td>
            <td>${escapeHtml(logsPerson(r.actor_id, 'system_administrator'))}</td>
        </tr>`).join('')}</tbody></table></div>`;
}

/* ---- Uploads ---- */

async function loadUploadsLog() {
    const body = $('logs-uploads-body');
    if (body && !LIVE_QUIET) body.innerHTML = logsLoading();

    let rows = [];
    const admins = new Map();
    if (PREVIEW) { rows = PREVIEW_UPLOADS; admins.set('admin1', 'System Admin'); }
    else {
        const { data, error } = await supabase.from('bulk_upload_history')
            .select('id, admin_id, file_name, total_rows, success_count, failed_count, created_at')
            .order('created_at', { ascending: false }).limit(100);
        if (error) { console.warn('logs: uploads failed:', error.message); if (body && !LIVE_QUIET) body.innerHTML = logsEmpty('Could not load this log.'); return; }
        rows = data ?? [];
        const ids = [...new Set(rows.map(r => r.admin_id).filter(Boolean))];
        if (ids.length) {
            const { data: people } = await supabase.from('system_administrator').select('id, first_name, last_name').in('id', ids);
            for (const p of people ?? []) admins.set(p.id, fullName(p) || 'Unnamed');
        }
    }

    setText('logs-uploads-count', rows.length ? `${rows.length} shown` : '');
    if (!body) return;
    if (!rows.length) { body.innerHTML = logsEmpty('No bulk upload has been run yet.'); return; }

    setText('logs-tabcount-uploads', String(rows.length));
    body.innerHTML = `<div class="table-wrap logs-scroll"><table class="data-table">
        <thead><tr><th>When</th><th>File</th><th>Done by</th><th class="num">Rows</th><th class="num">Created</th><th class="num">Rejected</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
            <td>${escapeHtml(logsWhen(r.created_at))}<br><span class="dim">${escapeHtml(SL.agoLabel(r.created_at))}</span></td>
            <td>${escapeHtml(r.file_name ?? '')}</td>
            <td>${escapeHtml(admins.get(r.admin_id) ?? 'Removed account')}</td>
            <td class="num">${escapeHtml(r.total_rows ?? '')}</td>
            <td class="num">${escapeHtml(r.success_count ?? '')}</td>
            <td class="num">${r.failed_count ? `<span class="pill bad">${escapeHtml(r.failed_count)}</span>` : '0'}</td>
        </tr>`).join('')}</tbody></table></div>`;
}

/* ---- System health: the nightly cleanup and Cura ---- */

async function loadHealthData() {
    if (PREVIEW) { LOGS.maint = PREVIEW_MAINT; LOGS.cura = PREVIEW_CURA; return true; }
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const [m, c] = await Promise.all([
        supabase.from('maintenance_log').select('ran_at, task, rows_found, dry_run').order('ran_at', { ascending: false }).limit(300),
        supabase.from('cura_usage').select('created_at, client, status, duration_ms, model, attempts, had_wishes')
            .gte('created_at', weekAgo).order('created_at', { ascending: false }).limit(5000),
    ]);
    if (m.error) console.warn('logs: maintenance failed:', m.error.message);
    if (c.error) console.warn('logs: cura usage failed:', c.error.message);
    LOGS.maint = m.data ?? [];
    LOGS.cura = c.data ?? [];
    return !m.error && !c.error;
}

function renderLogsStats() {
    const now = Date.now();
    const active = LOGS.users.filter(u => u.state === 'active').length;
    setText('logs-stat-users', LOGS.users.length ? String(active) : '—', 'stat-value');
    setText('logs-stat-users-hint', LOGS.users.length ? `of ${LOGS.users.length} accounts` : 'All kinds of account');

    const clean = SL.lastCleanup(LOGS.maint, now);
    if (clean.state === 'none') {
        setText('logs-stat-cleanup', 'Not yet', 'stat-value warn');
        setText('logs-stat-cleanup-hint', 'No run recorded');
    } else {
        setText('logs-stat-cleanup', SL.agoLabel(clean.ranAt, now), clean.state === 'ok' ? 'stat-value' : 'stat-value warn');
        setText('logs-stat-cleanup-hint', clean.state === 'ok' ? 'On time' : 'Late: it should run every night');
    }

    const day = SL.curaSummary(LOGS.cura, now, 24);
    setText('logs-stat-cura', day.successRate === null ? '—' : `${day.successRate}%`, 'stat-value');
    setText('logs-stat-cura-hint', day.total ? `${day.ok} of ${day.total} went well` : 'No requests yet');
    setText('logs-stat-time', day.avgMs === null ? '—' : SL.durationLabel(day.avgMs), 'stat-value');
    setText('logs-stat-time-hint', day.maxMs === null ? 'Last 24 hours' : `Slowest ${SL.durationLabel(day.maxMs)}`);
}

function renderCleanup() {
    const body = $('logs-cleanup-body');
    if (!body) return;
    const c = SL.lastCleanup(LOGS.maint, Date.now());
    if (c.state === 'none') {
        setText('logs-cleanup-note', '');
        body.innerHTML = logsEmpty('The nightly cleanup has not run yet.');
        return;
    }
    setText('logs-cleanup-note', `Last run ${logsWhen(c.ranAt)} (${SL.agoLabel(c.ranAt)})`);
    body.innerHTML = `
        ${c.state === 'late' ? `<div class="notice pending logs-warn"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><div><strong>The cleanup is late</strong>It should run every night and last ran ${escapeHtml(String(c.hoursAgo))} hours ago. Check that the scheduled job is still active in the database.</div></div>` : ''}
        <div class="table-wrap logs-scroll"><table class="data-table">
            <thead><tr><th>Rule</th><th class="num">Rows removed</th></tr></thead>
            <tbody>${c.tasks.map(t => `<tr><td>${escapeHtml(t.task.replace(/_/g, ' '))}</td><td class="num">${escapeHtml(t.rowsFound)}</td></tr>`).join('')}</tbody>
        </table></div>`;
}

function renderCuraHealth() {
    const body = $('logs-cura-body');
    if (!body) return;
    const now = Date.now();
    const d = SL.curaSummary(LOGS.cura, now, 24);
    const w = SL.curaSummary(LOGS.cura, now, 168);

    if (!w.total) { body.innerHTML = logsEmpty('No Cura requests in the last 7 days.'); return; }

    const mix = (s) => `
        <div class="logs-mix">
            <span><b>${s.total}</b> requests</span>
            <span><b>${s.ok}</b> OK</span>
            <span><b>${s.busy}</b> busy</span>
            <span><b>${s.error}</b> errors</span>
            <span><b>${s.badRequest}</b> refused</span>
            <span>average <b>${escapeHtml(SL.durationLabel(s.avgMs))}</b></span>
            <span>95% within <b>${escapeHtml(SL.durationLabel(s.p95Ms))}</b></span>
            <span>slowest <b>${escapeHtml(SL.durationLabel(s.maxMs))}</b></span>
            <span>average tries <b>${s.avgAttempts ?? '—'}</b></span>
            <span><b>${s.withWishes}</b> with plan wishes</span>
        </div>`;

    // A plain reading of the numbers, only when there is something to say.
    const notes = [];
    // Two or three requests say nothing about a pattern, so both warnings wait for at least five.
    if (w.total >= 5 && w.retried / w.total >= 0.3) {
        notes.push(`${w.retried} of ${w.total} answers in the last 7 days needed more than one try. Cura retries when the AI service is busy or fails, which is what makes some answers slow.`);
    }
    if (w.total >= 5 && w.successRate !== null && w.successRate < 80) {
        notes.push(`Only ${w.successRate}% of requests in the last 7 days went well.`);
    }

    const recent = LOGS.cura.slice(0, 15).map(r => {
        const pill = SL.statusPill(r.status);
        return `<tr>
            <td>${escapeHtml(logsWhen(r.created_at))}<br><span class="dim">${escapeHtml(SL.agoLabel(r.created_at))}</span></td>
            <td>${escapeHtml(r.client ?? '—')}</td>
            <td><span class="pill ${pill.cls}">${escapeHtml(pill.label)}</span></td>
            <td class="num">${escapeHtml(SL.durationLabel(r.duration_ms))}</td>
            <td>${escapeHtml(r.model ?? '—')}</td>
            <td class="num">${escapeHtml(r.attempts ?? '—')}</td>
            <td>${r.had_wishes ? 'Yes' : ''}</td>
        </tr>`;
    }).join('');

    // The last 7 days as a donut: how many answers went well, were busy, failed or were refused.
    const slices = [
        { label: 'Went well', n: w.ok,         color: '#0f8a5f' },
        { label: 'Busy',      n: w.busy,       color: '#d99a1e' },
        { label: 'Error',     n: w.error,      color: '#c0392b' },
        { label: 'Refused',   n: w.badRequest, color: '#8a93a6' },
    ];
    let acc = 0;
    const stops = slices.filter(s => s.n > 0).map(s => {
        const from = acc / w.total * 100;
        acc += s.n;
        return `${s.color} ${from.toFixed(2)}% ${(acc / w.total * 100).toFixed(2)}%`;
    });
    // Any request with a status not listed above is grey, so the ring always closes.
    if (acc < w.total) stops.push(`#cbd2de ${(acc / w.total * 100).toFixed(2)}% 100%`);
    const donut = `
        <div class="logs-donut-row">
            <div class="logs-donut" style="background:conic-gradient(${stops.join(', ')})" role="img"
                 aria-label="${w.successRate ?? 0}% of ${w.total} Cura requests went well in the last 7 days">
                <div class="logs-donut-label"><b>${w.successRate ?? 0}%</b><span>went well</span></div>
            </div>
            <ul class="logs-legend">
                ${slices.map(s => `<li><span class="dot" style="background:${s.color}"></span>${escapeHtml(s.label)}<span class="n">${s.n}</span></li>`).join('')}
                <li class="dim"><span class="dot" style="background:transparent"></span>Last 7 days<span class="n">${w.total}</span></li>
            </ul>
        </div>`;

    body.innerHTML = `
        ${notes.map(n => `<div class="notice pending logs-warn"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><div>${escapeHtml(n)}</div></div>`).join('')}
        ${donut}
        <h3 class="logs-sub">Last 24 hours</h3>${d.total ? mix(d) : '<p class="dim">No requests in the last 24 hours.</p>'}
        <h3 class="logs-sub">Last 7 days</h3>${mix(w)}
        <p class="dim" style="margin:0 0 var(--s3);">Models used: ${w.byModel.length ? w.byModel.map(m => `${escapeHtml(m.model)} (${m.count})`).join(', ') : 'none recorded'}</p>
        <div class="table-wrap logs-scroll"><table class="data-table">
            <thead><tr><th>When</th><th>From</th><th>Result</th><th class="num">Time</th><th>Model</th><th class="num">Tries</th><th>Wishes</th></tr></thead>
            <tbody>${recent}</tbody>
        </table></div>`;
}

async function loadHealth() {
    const ok = await loadHealthData();
    if (!ok) showMsg('logs-msg', 'Some of the health numbers could not be loaded.');
    renderLogsStats();
    renderCleanup();
    renderCuraHealth();
}

/* ---- the page ---- */

const LOGS_TAB_LOADERS = {
    users: loadUsers,
    activity: loadActivity,
    uploads: loadUploadsLog,
    health: loadHealth,
};

function setLogsTab(name) {
    if (!(name in LOGS_TAB_LOADERS)) return;
    LOGS.tab = name;
    document.querySelectorAll('[data-logs-tab]').forEach((btn) => {
        const on = btn.dataset.logsTab === name;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', String(on));
    });
    document.querySelectorAll('[data-logs-panel]').forEach((panel) => { panel.hidden = panel.dataset.logsPanel !== name; });
    LOGS_TAB_LOADERS[name]();
}

/* ---- Activity: who did what, from audit_log (search, filter, export) ---- */

/* True while the live refresh reloads a log in the background: no loading spinner, nothing wiped on an error. */
let LIVE_QUIET = false;
let LIVE_LOGS = null;
let LIVE_BACKUP = null;
const ACT = { page: 0, total: 0, rows: [], seq: 0, fresh: new Set() };
const ACT_PAGE = 25;
const ACT_EXPORT_MAX = 5000;
let activityReady = false;

function activityChoices() {
    return {
        group: $('logs-a-action')?.value ?? '',
        role: $('logs-a-role')?.value ?? '',
        range: $('logs-a-range')?.value ?? '7d',
        term: $('logs-a-term')?.value ?? '',
    };
}

/* People whose name matches what was typed: their sign-in ids, so a search for "Pedro" finds what Pedro did. */
async function activityActorIds(term) {
    if (!term || term.length < 2) return [];
    const like = `*${term}*`;
    const found = await Promise.all(LOG_ROLE_TABLES.map(async (table) => {
        const { data } = await supabase.from(table).select('user_id').or(`first_name.ilike.${like},last_name.ilike.${like}`).limit(25);
        return (data ?? []).map((p) => p.user_id);
    }));
    return found.flat().filter(Boolean);
}

/* What the current choices mean for the database, with the sign-in ids of any people the search text names. Async because the
   names are looked up first: the QUERY is then built by activityQuery, which is NOT async (a query builder must not be awaited
   before .range(), or it runs without paging). */
async function activityFilter() {
    const spec = SL.activitySpec(activityChoices());
    const ids = spec.term ? await activityActorIds(spec.term) : [];
    return { spec, ids };
}

/* The audit_log query for a filter (no paging yet). Returns the builder: add .range() and then await it. */
function activityQuery(filter, select, options) {
    const { spec, ids } = filter;
    let q = supabase.from('audit_log').select(select, options).order('id', { ascending: false });
    if (spec.prefixes) q = q.or(spec.prefixes.map((p) => `action.like.${p}*`).join(','));
    if (spec.roles) q = q.in('actor_role', spec.roles);
    if (spec.since) q = q.gte('created_at', spec.since);
    if (spec.term) {
        const like = `*${spec.term}*`;
        const parts = [`action.ilike.${like}`, `table_name.ilike.${like}`, `record_id.ilike.${like}`];
        if (ids.length) parts.push(`actor_id.in.(${ids.join(',')})`);
        q = q.or(parts.join(','));
    }
    return q;
}

const ACT_COLUMNS = 'id, actor_id, actor_role, action, table_name, record_id, old_values, new_values, created_at';

function renderActivity() {
    const body = $('logs-activity-body');
    if (!body) return;
    setText('logs-activity-count', SL.activityCount(ACT.rows.length, ACT.total) || '');
    if (!ACT.rows.length) { body.innerHTML = logsEmpty('Nothing matches these choices.'); renderActivityPager(); return; }
    body.innerHTML = `<div class="table-wrap logs-scroll"><table class="data-table">
        <thead><tr><th>When</th><th>Who</th><th>What happened</th><th>Area</th><th>Change</th></tr></thead>
        <tbody>${ACT.rows.map((r) => {
            const who = SL.splitPerson(logsPerson(r.actor_id, r.actor_role));
            return `<tr${ACT.fresh.has(r.id) ? ' class="row-new"' : ''}>
                <td>${escapeHtml(logsWhen(r.created_at))}<br><span class="dim">${escapeHtml(SL.agoLabel(r.created_at))}</span></td>
                <td><strong>${escapeHtml(who.name)}</strong><br><span class="dim">${escapeHtml(SL.roleLabel(r.actor_role))}</span></td>
                <td><span class="pill ${SL.actionTone(r.action)}">${escapeHtml(SL.actionLabel(r.action))}</span></td>
                <td>${escapeHtml(SL.tableLabel(r.table_name))}${r.record_id ? `<br><span class="dim mono">${escapeHtml(r.record_id)}</span>` : ''}</td>
                <td class="dim">${escapeHtml(SL.entrySummary(r))}</td>
            </tr>`;
        }).join('')}</tbody></table></div>`;
    renderActivityPager();
}

function renderActivityPager() {
    const pager = $('logs-activity-pager');
    if (!pager) return;
    const pages = Math.max(1, Math.ceil(ACT.total / ACT_PAGE));
    pager.hidden = ACT.total <= ACT_PAGE;
    setText('logs-a-page', `Page ${ACT.page + 1} of ${pages}`);
    const prev = $('logs-a-prev');
    const next = $('logs-a-next');
    if (prev) prev.disabled = ACT.page === 0;
    if (next) next.disabled = ACT.page + 1 >= pages;
}

async function loadActivity() {
    const body = $('logs-activity-body');
    if (!activityReady) {
        activityReady = true;
        const again = () => { ACT.page = 0; loadActivity(); };
        for (const id of ['logs-a-action', 'logs-a-role', 'logs-a-range']) $(id)?.addEventListener('change', again);
        let timer = null;
        $('logs-a-term')?.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(again, 350); });
        $('logs-a-prev')?.addEventListener('click', () => { if (ACT.page > 0) { ACT.page--; loadActivity(); } });
        $('logs-a-next')?.addEventListener('click', () => { ACT.page++; loadActivity(); });
        $('logs-a-export')?.addEventListener('click', (e) => {
            const b = e.target.closest('[data-export]');
            if (b) exportActivity(b.dataset.export);
        });
    }
    if (PREVIEW || !supabase) { if (body) body.innerHTML = logsEmpty('The activity log needs the live database.'); return; }
    const seq = ++ACT.seq;
    if (body && !LIVE_QUIET) body.innerHTML = logsLoading();
    const from = ACT.page * ACT_PAGE;
    const filter = await activityFilter();
    const { data, error, count } = await activityQuery(filter, ACT_COLUMNS, { count: 'exact' }).range(from, from + ACT_PAGE - 1);
    if (seq !== ACT.seq) return;                       // a newer choice replaced this one while it loaded
    if (error) { console.warn('logs: activity failed:', error.message); if (body && !LIVE_QUIET) body.innerHTML = logsEmpty('Could not load the activity log.'); return; }
    // A background reload marks the entries that were not on the screen before, so they can be seen arriving.
    const known = new Set(ACT.rows.map((r) => r.id));
    ACT.rows = data ?? [];
    ACT.fresh = LIVE_QUIET && known.size ? new Set(ACT.rows.filter((r) => !known.has(r.id)).map((r) => r.id)) : new Set();
    ACT.total = count ?? ACT.rows.length;
    await logsLearnPeople(ACT.rows.map((r) => r.actor_id));
    if (seq !== ACT.seq) return;
    setText('logs-tabcount-activity', ACT.total ? String(ACT.total) : '');
    renderActivity();
}

/* Save everything the current choices match (up to ACT_EXPORT_MAX entries) as CSV or Excel, and record the export. */
async function exportActivity(kind) {
    if (PREVIEW || !supabase) return;
    const btns = document.querySelectorAll('#logs-a-export [data-export]');
    btns.forEach((b) => { b.disabled = true; });
    showMsg('logs-msg', '');
    try {
        const entries = [];
        const filter = await activityFilter();
        for (let from = 0; from < ACT_EXPORT_MAX; from += 1000) {
            const { data, error } = await activityQuery(filter, ACT_COLUMNS, {}).range(from, Math.min(from + 999, ACT_EXPORT_MAX - 1));
            if (error) throw new Error(error.message);
            entries.push(...(data ?? []));
            if ((data ?? []).length < 1000) break;
        }
        await logsLearnPeople(entries.map((r) => r.actor_id));
        const rows = SL.activityRows(entries, (r) => logsPerson(r.actor_id, r.actor_role));
        const stamp = new Date().toISOString().slice(0, 10);
        const name = `Activity-log-${stamp}`;
        window.ReportFile.logExport('system_logs', kind, null, entries.length);
        if (kind === 'xlsx') window.ReportFile.downloadXlsx(name + '.xlsx', [{ name: 'Activity', rows }]);
        else window.ReportFile.download(name + '.csv', window.ReportFile.csv(rows));
        const capped = entries.length >= ACT_EXPORT_MAX ? ` Only the newest ${ACT_EXPORT_MAX} are included: narrow the choices to get the rest.` : '';
        showMsg('logs-msg', `Saved ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}.${capped}`, capped ? 'warning' : 'success');
    } catch (err) {
        console.warn('logs: export failed:', err.message);
        showMsg('logs-msg', `The export could not be created: ${err.message}`, 'error');
    } finally {
        btns.forEach((b) => { b.disabled = false; });
    }
}

/* ---------- Backup (manual; shared/js/reports/backup.js, db/127) ---------- */

let backupInitialized = false;
let backupRunning = false;

const sizeText = (chars) => (chars >= 1048576 ? `${(chars / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(chars / 1024))} KB`);

const BACKUP_RESULT = {
    completed:    ['ok', 'Completed'],
    failed:       ['bad', 'Failed'],
    unfinished:   ['waiting', 'Not finished'],
    complete:     ['ok', 'File is complete'],
    'not usable': ['bad', 'File not usable'],
};

/* Both lists (Backup history and Check files history) are drawn the same way from the audit log: one row per backup or per file check. */
const hDash = '<span class="dim">—</span>';
const hText = (v) => (v === null || v === undefined || v === '' ? hDash : escapeHtml(String(v)));
const hWhen = (ms) => escapeHtml(new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
const hBy = (b, names) => escapeHtml(names.get(b.actorId) ?? 'Removed account');
const hResult = (b) => {
    const [tone, label] = BACKUP_RESULT[b.result] ?? ['waiting', b.result];
    return `<span class="pill ${tone}">${escapeHtml(label)}</span>${b.reason ? `<span class="row-sub">${escapeHtml(b.reason)}</span>` : ''}`;
};
const hFile = (b) => `${b.fileName ? `<span class="mono">${escapeHtml(b.fileName)}</span>` : hDash}${b.checksum ? `<span class="row-sub">${escapeHtml(String(b.checksum).slice(0, 16))}…</span>` : ''}`;

function historyTable(lines, names, emptyText) {
    if (!lines.length) return `<p class="dim">${emptyText}</p>`;
    return `<div class="table-wrap logs-scroll"><table class="data-table">
        <thead><tr><th>Date and time</th><th>By</th><th>Result</th><th class="num">Tables</th><th class="num">Rows</th><th class="num">Size</th><th>File and checksum</th></tr></thead>
        <tbody>${lines.map((b) => `<tr>
                <td>${hWhen(b.at)}</td>
                <td>${hBy(b, names)}</td>
                <td>${hResult(b)}</td>
                <td class="num">${hText(b.tables)}</td>
                <td class="num">${hText(b.rows)}</td>
                <td class="num">${b.bytes ? sizeText(Number(b.bytes)) : hDash}</td>
                <td>${hFile(b)}</td>
            </tr>`).join('')}</tbody></table></div>`;
}

/* Backup history: the backups only (Completed, Failed, Not finished). File checks have their own card. */
const backupHistoryTable = (lines, names) => historyTable(lines, names, 'No backup has been made yet.');
/* Check files history: every time a backup file was checked (File is complete, File not usable). */
const checkHistoryTable = (lines, names) => historyTable(lines, names, 'No backup file has been checked yet.');

/* What the two cards show in preview mode (the page then has the PREVIEW MODE bar and no sign-in): sample rows, so the
   cards can be seen and captured. They are never used outside preview. Newest first, like history(). */
const SAMPLE_ACTOR = 'sample-administrator';
function sampleBackupLines() {
    const now = Date.now();
    const hour = 3600000;
    const day = 24 * hour;
    const file = (ago) => `curriculogic-backup-${new Date(now - ago).toISOString().slice(0, 10)}-1030.json`;
    const row = (ago, kind, result, more = {}) => ({ at: now - ago, actorId: SAMPLE_ACTOR, kind, result, tables: null, rows: null, bytes: null, fileName: null, checksum: null, reason: null, ...more });
    const made = (ago, rows, bytes, checksum) => ({ tables: 36, rows, bytes, fileName: file(ago), checksum });
    return [
        row(1 * hour, 'check', 'complete', made(2 * hour, 9412, 3250000, '9f2c41ab7d03e65c11aa')),
        row(2 * hour, 'backup', 'completed', made(2 * hour, 9412, 3250000, '9f2c41ab7d03e65c11aa')),
        row(5 * day, 'check', 'not usable', { ...made(19 * day, 8630, 2900000, '4be08d12c9a7f30198bb'), reason: 'The data was changed after the backup was made (the checksum does not match).' }),
        row(2 * day, 'backup', 'failed', { reason: 'The connection was lost while reading the grades table.' }),
        row(2 * day + 4 * 60000, 'backup', 'unfinished'),
        row(19 * day, 'check', 'complete', made(19 * day, 8630, 2900000, '4be08d12c9a7f30198bb')),
        row(19 * day + 60000, 'backup', 'completed', made(19 * day, 8630, 2900000, '4be08d12c9a7f30198bb')),
    ].sort((a, b) => b.at - a.at);
}

/* Both history cards and the "Last backup" line, all from the audit log. */
async function loadLastBackup() {
    const el = $('backup-last');
    const box = $('backup-history');
    const checkBox = $('backup-check-history');
    const failed = () => {
        if (el) el.textContent = 'Last backup: could not be checked.';
        const note = '<p class="dim">The history could not be loaded.</p>';
        if (box) box.innerHTML = note;
        if (checkBox) checkBox.innerHTML = note;
    };
    let lines;
    const names = new Map();
    if (PREVIEW) {
        lines = sampleBackupLines();
        names.set(SAMPLE_ACTOR, 'System Admin');
    } else if (!supabase) {
        failed();
        return;
    } else {
        const { data, error } = await supabase.from('audit_log')
            .select('id, created_at, actor_id, action, new_values')
            .or(window.DatabaseBackup.HISTORY_FILTER)
            .order('id', { ascending: false }).limit(200);
        if (error) { failed(); return; }
        lines = window.DatabaseBackup.history(data);
        const ids = [...new Set(lines.map((b) => b.actorId).filter(Boolean))];
        if (ids.length) {
            const { data: admins } = await supabase.from('system_administrator').select('user_id, first_name, last_name').in('user_id', ids);
            for (const a of admins ?? []) names.set(a.user_id, [a.first_name, a.last_name].filter(Boolean).join(' '));
        }
    }
    if (box) box.innerHTML = backupHistoryTable(lines.filter((b) => b.kind !== 'check'), names);
    if (checkBox) checkBox.innerHTML = checkHistoryTable(lines.filter((b) => b.kind === 'check'), names);
    if (!el) return;
    const last = lines.find((b) => b.kind === 'backup' && b.result === 'completed');
    if (!last) { el.textContent = 'No backup has been made yet.'; return; }
    const who = names.has(last.actorId) ? ` by ${names.get(last.actorId)}` : '';
    el.textContent = `Last backup: ${new Date(last.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}${who}${last.rows ? ` · ${last.rows} rows` : ''}`;
}

/* Writes a backup event to the audit log (db/136). Resolves to false when it could not be written. */
async function recordBackupEvent(event, details) {
    try {
        const { error } = await supabase.rpc('log_backup_event', { p_event: event, p_details: details });
        if (error) { console.warn('backup event not recorded:', error.message); return false; }
        return true;
    } catch (err) {
        console.warn('backup event not recorded:', err.message);
        return false;
    }
}

async function createBackup() {
    if (backupRunning) return;
    const btn = $('backup-create');
    const box = $('backup-progress');
    const bar = $('backup-bar');
    const text = $('backup-progress-text');
    if (PREVIEW || !supabase) { showMsg('backup-msg', 'A backup needs the live database (this is the preview).', 'error'); return; }
    backupRunning = true;
    btn.disabled = true;
    showMsg('backup-msg', '');
    box.hidden = false;
    bar.style.width = '0%';
    text.textContent = 'Starting.';
    try {
        const made = await window.DatabaseBackup.create(supabase, {
            onProgress: (p) => {
                bar.style.width = `${p.total ? Math.round((p.done / p.total) * 100) : 0}%`;
                text.textContent = `Table ${p.tableIndex + 1} of ${p.tables}: ${p.table} (${p.tableRows} of ${p.tableTotal} rows)`;
            },
        });
        bar.style.width = '100%';
        const fileName = window.DatabaseBackup.fileName(new Date());
        window.ReportFile.download(fileName, made.text, 'application/json', { bom: false });
        const recorded = await recordBackupEvent('completed', {
            file_name: fileName, rows: made.rows, tables: Object.keys(made.file.tables).length,
            bytes: made.text.length, checksum: made.file.sha256,
        });
        // before db/136 is applied the finished backup is still on the record as an export
        if (!recorded) await window.ReportFile.logExport('backup', 'file', null, made.rows);
        text.textContent = `Done: ${made.rows} rows in ${Object.keys(made.file.tables).length} tables, ${sizeText(made.text.length)}.`;
        const extra = made.warnings.length ? ` Note: ${made.warnings.join(' ')}` : '';
        showMsg('backup-msg', `Backup saved to your downloads. Keep it somewhere safe: it contains student data.${extra}`, made.warnings.length ? 'warning' : 'success');
        loadLastBackup();
    } catch (err) {
        console.warn('backup failed:', err.message);
        text.textContent = '';
        showMsg('backup-msg', `The backup could not be completed: ${err.message}`, 'error');
        await recordBackupEvent('failed', { reason: err.message });
        loadLastBackup();
    } finally {
        backupRunning = false;
        btn.disabled = false;
    }
}

let BK_FILE = null;          // the parsed file being looked at, for the table previews

function backupTable(summary) {
    const max = Math.max(1, ...summary.tables.map((t) => t.rows));
    const day = (d) => (d ? escapeHtml(d) : '<span class="dim">—</span>');
    return `<div class="table-wrap logs-scroll"><table class="data-table">
        <thead><tr><th>Table</th><th>Area</th><th class="num">Rows</th><th>Oldest</th><th>Newest</th><th></th></tr></thead>
        <tbody>${summary.tables.map((t) => `<tr data-bk-table="${escapeHtml(t.name)}">
            <td><strong>${escapeHtml(t.label)}</strong><br><span class="dim mono">${escapeHtml(t.name)}</span></td>
            <td class="dim">${escapeHtml(t.areaLabel)}</td>
            <td class="num">${t.rows} <span class="bk-bar"><i style="width:${t.rows ? Math.max(3, Math.round((t.rows / max) * 100)) : 0}%"></i></span></td>
            <td>${day(t.oldest)}</td><td>${day(t.newest)}</td>
            <td>${t.rows ? `<button type="button" class="btn-small" data-bk-preview="${escapeHtml(t.name)}">Preview</button>` : '<span class="dim">empty</span>'}</td>
        </tr>`).join('')}</tbody></table></div>`;
}

function backupChart(summary) {
    const max = Math.max(1, ...summary.areas.map((a) => a.rows));
    return `<div class="bk-chart" role="img" aria-label="Rows in each area of the backup">${summary.areas.map((a) => `
        <div class="bk-row">
            <span class="bk-label">${escapeHtml(a.label)}</span>
            <span class="bk-track"><i style="width:${a.rows ? Math.max(2, Math.round((a.rows / max) * 100)) : 0}%"></i></span>
            <span class="bk-num">${a.rows}</span>
        </div>`).join('')}</div>`;
}

function backupContents(summary) {
    // the date is the big number and the time sits in the label, so the tile stays one short line
    const when = summary.createdAt ? new Date(summary.createdAt) : null;
    const made = when ? when.toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—';
    const madeLabel = when ? `Made at ${when.toLocaleTimeString(undefined, { timeStyle: 'short' })}` : 'Made';
    const tile = (value, label) => `<div class="stat"><span class="stat-value">${escapeHtml(value)}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;
    return `
        <div class="stats is-slim bk-tiles">
            ${tile(made, madeLabel)}
            ${tile(String(summary.tables.length), 'Tables')}
            ${tile(String(summary.totalRows), 'Rows')}
            ${tile(summary.bytes ? sizeText(summary.bytes) : '—', 'File size')}
        </div>
        ${summary.checksum ? `<p class="dim">Checksum ${escapeHtml(summary.checksum)}…</p>` : ''}
        <h4 class="bk-h">What is inside</h4>
        ${summary.facts.length ? `<ul class="bk-facts">${summary.facts.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : '<p class="dim">Nothing yet.</p>'}
        <h4 class="bk-h">Rows by area</h4>
        ${backupChart(summary)}
        <h4 class="bk-h">Every table</h4>
        ${backupTable(summary)}
        <p class="dim">This file was read on this computer only: nothing was sent anywhere. Previews hide passwords, photo links and phone numbers, and shorten emails.</p>`;
}

/* The first rows of one table, in a row under it. A second press closes it. */
function toggleBackupPreview(tr) {
    const next = tr.nextElementSibling;
    if (next?.classList.contains('bk-preview-row')) { next.remove(); return; }
    const name = tr.dataset.bkTable;
    const p = window.DatabaseBackup.preview(BK_FILE, name);
    const open = document.createElement('tr');
    open.className = 'bk-preview-row';
    open.innerHTML = `<td colspan="6">
        <div class="bk-preview">
            <table class="data-table"><thead><tr>${p.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>
            <tbody>${p.rows.map((r) => `<tr>${r.map((v) => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>
        </div>
        <p class="dim">First ${p.rows.length} of ${p.total} rows${p.more ? `, ${p.more} more column${p.more === 1 ? '' : 's'} not shown` : ''}.</p>
    </td>`;
    tr.after(open);
}

async function checkBackupFile(file) {
    const out = $('backup-check-result');
    if (!out) return;
    BK_FILE = null;
    if (!file) { out.innerHTML = ''; return; }
    out.textContent = 'Checking.';
    let result;
    let text = '';
    try {
        text = await file.text();
        result = await window.DatabaseBackup.verify(text);
    } catch (err) { result = { ok: false, problems: [`The file could not be read: ${err.message}`], warnings: [], info: null }; }
    const list = (items) => items.length ? `<ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : '';
    const made = result.info?.createdAt ? new Date(result.info.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    let head = result.ok
        ? `<p><span class="pill ok">Complete</span> Made ${escapeHtml(made)}: ${result.info.tables} tables, ${result.info.rows} rows. The data is unchanged since it was made.</p>${list(result.warnings)}`
        : `<p><span class="pill waiting">Not usable</span> This file has problems:</p>${list(result.problems)}${list(result.warnings)}`;
    // A file that is a backup but fails the check still shows what it holds, so the problem can be understood.
    let contents = '';
    try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.format === window.DatabaseBackup.FORMAT && parsed.tables && typeof parsed.tables === 'object') {
            BK_FILE = parsed;
            contents = backupContents(window.DatabaseBackup.summarize(parsed, { bytes: text.length }));
        }
    } catch (err) { /* not JSON: the problem list already says so */ }
    out.innerHTML = head + contents;
    if (!PREVIEW && supabase) {
        await recordBackupEvent('checked', {
            file_name: file.name, result: result.ok ? 'complete' : 'not usable',
            rows: result.info?.rows, tables: result.info?.tables, bytes: file.size, made_at: result.info?.createdAt,
            checksum: BK_FILE?.sha256, reason: result.ok ? undefined : result.problems[0],
        });
        loadLastBackup();
    }
}

function initBackup() {
    if (!LIVE_BACKUP && window.CurriculogicLive && $('live-backup')) {
        // The two history cards: a backup or a file check made in another window shows up here by itself.
        LIVE_BACKUP = window.CurriculogicLive.create({
            host: $('live-backup'), key: 'backup',
            tick: async () => { if (!PREVIEW && supabase) await loadLastBackup(); },
            isOn: () => !$('view-backup')?.hidden,
            isBusy: () => backupRunning,
        });
    }
    if (!backupInitialized) {
        backupInitialized = true;
        $('backup-create')?.addEventListener('click', createBackup);
        $('backup-check-file')?.addEventListener('change', (e) => checkBackupFile(e.target.files?.[0]));
        $('backup-check-result')?.addEventListener('click', (e) => {
            const b = e.target.closest('[data-bk-preview]');
            if (b) toggleBackupPreview(b.closest('tr'));
        });
    }
    loadLastBackup();
}

function initLogs() {
    if (!SL) { showMsg('logs-msg', 'The log page could not start (a script did not load).'); return; }
    if (!logsInitialized) {
        logsInitialized = true;
        $('logs-tabs')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-logs-tab]');
            if (btn) setLogsTab(btn.dataset.logsTab);
        });
        for (const id of ['logs-u-role', 'logs-u-state']) $(id)?.addEventListener('change', renderUsers);
        $('logs-u-term')?.addEventListener('input', renderUsers);
        // The role cards, their status pills, and the Active accounts tile.
        $('logs-roles')?.addEventListener('click', (e) => {
            const b = e.target.closest('[data-pick-role]');
            if (b) applyUserFilter({ role: b.dataset.pickRole, state: b.dataset.pickState || '' });
        });
        $('logs-users-note')?.addEventListener('click', (e) => {
            if (e.target.closest('[data-clear-users]')) applyUserFilter({ role: '', state: '' });
        });
        const tile = document.querySelector('[data-act="active-accounts"]');
        const pickActive = () => {
            applyUserFilter({ role: '', state: 'active' });
            if (LOGS.tab !== 'users') setLogsTab('users');
        };
        tile?.addEventListener('click', pickActive);
        tile?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickActive(); } });
    }
    if (!LIVE_LOGS && window.CurriculogicLive && $('live-logs')) {
        LIVE_LOGS = window.CurriculogicLive.create({
            host: $('live-logs'), key: 'logs', tick: liveLogsTick,
            isOn: () => !$('view-logs')?.hidden,
            isBusy: liveLogsBusy,
            minSeconds: () => (LOGS.tab === 'users' ? 15 : 0),     // the account list is a heavier reload
        });
    }
    // The summary tiles are on every tab; the open tab loads its own table.
    loadHealthData().then(() => renderLogsStats());
    setLogsTab(LOGS.tab);
    LIVE_LOGS?.wake();
}

/* The background reload of System logs: the summary tiles and the open tab, quietly (no spinner, filters and page kept). The
   Activity list is reloaded only on its first page, because new entries appear on top and would push a later page. */
async function liveLogsTick() {
    if (PREVIEW || !supabase) return;
    const tab = LOGS.tab;
    if (!['users', 'activity', 'uploads'].includes(tab)) return;
    if (tab === 'activity' && ACT.page > 0) return;
    LIVE_QUIET = true;
    try {
        await loadHealthData().then(() => renderLogsStats());
        await LOGS_TAB_LOADERS[tab]();
    } finally { LIVE_QUIET = false; }
}

/* A round is skipped while someone is typing or choosing in the logs page (the live bar's own choice does not count). */
function liveLogsBusy() {
    const a = document.activeElement;
    return !!a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && !!a.closest('#view-logs') && !a.closest('.live-bar');
}


/* ---------- boot ---------- */

/* ---------- first-visit guide: the tour and the Getting started checklist (shared/js/app/onboarding.js) ---------- */

const ONBOARDING_STEPS = [
    { view: 'dashboard', target: null, title: 'Welcome to CurricuLogic', text: 'You are the University Administrator. This one-minute tour shows where things are. You can take it again any time from the Getting started box.' },
    { view: 'dashboard', target: '#ob-card', title: 'Getting started', text: 'These steps tick themselves as the school is set up. Some belong to the Registrar or the Dean, and show who is expected to do them.' },
    { view: 'accounts', target: '.side-nav a[data-view="accounts"]', title: 'Create account', text: 'Create accounts for the Registrar\'s Office, Deans, Faculty and students, one at a time or from a file.' },
    { view: 'staff', target: '.side-nav a[data-view="staff"]', title: 'Staff management', text: 'See every Registrar, Dean and Faculty account. Stop an account, or restore it, here.' },
    { view: 'students', target: '.side-nav a[data-view="students"]', title: 'Students', text: 'Every student account and its status.' },
    { view: 'edplist', target: '.side-nav a[data-view="edplist"]', title: 'EDP student list', text: 'The list of students the EDP office expects, used to check student accounts.' },
    { view: 'programs', target: '.side-nav a[data-view="programs"]', title: 'Programs', text: 'A read-only view of the colleges and programmes. The Registrar\'s Office adds and changes them.' },
    { view: 'backup', target: '.side-nav a[data-view="backup"]', title: 'Backup', text: 'Download a full copy of the data, and see when backups were made.' },
    { view: 'logs', target: '.side-nav a[data-view="logs"]', title: 'System logs', text: 'Who did what and when, including backups and maintenance.' },
    { view: 'profile', target: '.side-nav a[data-view="profile"]', title: 'Profile', text: 'Your details and your photo.' },
    { view: 'dashboard', target: null, final: true, title: 'Congratulations, you\'re set!', text: 'Enjoy monitoring! You can take the tour again any time from the Getting started box.', button: 'Start monitoring' },
];

let ONBOARDING_FACTS = { programs: 0, published: 0 };
let ONBOARDING = null;

async function loadOnboardingFacts() {
    if (PREVIEW || !supabase) return { programs: 2, published: 1 };
    try {
        const [p, c] = await Promise.all([
            supabase.from('program').select('id', { count: 'exact', head: true }),
            supabase.from('prospectus').select('id', { count: 'exact', head: true }).not('published_at', 'is', null),
        ]);
        return { programs: p.count ?? 0, published: c.count ?? 0 };
    } catch { return ONBOARDING_FACTS; }
}

/* The checklist. Steps the Registrar or the Dean does are shown with who, until they are done. */
function onboardingItems() {
    const active = (role) => STAFF.some(s => s.role === role && s.is_approved !== false);
    return [
        { id: 'password', label: 'Choose your own password', done: true, go: '#profile' },
        { id: 'registrar', label: 'Create the Registrar\'s Office accounts', done: active('registrar'), go: '#accounts' },
        { id: 'staff', label: 'Create the Deans and Faculty', done: active('department') && active('faculty'), go: '#accounts' },
        { id: 'programs', label: 'Colleges and programmes are added', done: ONBOARDING_FACTS.programs > 0, go: '#programs', who: 'Registrar' },
        { id: 'curriculum', label: 'A curriculum is published', done: ONBOARDING_FACTS.published > 0, go: '#programs', who: 'Dean' },
        { id: 'students', label: 'Add the students', done: STUDENTS.length > 0, go: '#accounts' },
    ];
}

/* The tour opens each page as it explains it. The page's own router (hashchange) shows it; replace keeps the tour out of the browser history. */
function onboardingGoTo(view) {
    if (window.location.hash !== '#' + view) window.location.replace('#' + view);
    window.scrollTo(0, 0);
}

async function startOnboarding() {
    ONBOARDING_FACTS = await loadOnboardingFacts();
    ONBOARDING = window.Onboarding?.mount({
        role: 'admin', userId: PREVIEW ? 'preview' : AUTH_UID, cardEl: $('ob-card'), steps: ONBOARDING_STEPS, getItems: onboardingItems,
        goTo: onboardingGoTo, homeView: 'dashboard',
    });
    window.addEventListener('hashchange', async () => { ONBOARDING_FACTS = await loadOnboardingFacts(); ONBOARDING?.refresh(); });
}

/* The richer Profile tab: tasks, programmes, security, preferences, help (shared/js/app/staffprofile.js). It is drawn each time
   the Profile tab opens, from what this page already knows. */
let PROFILE_USER = null;
let PROFILE_EXTRA = null;
function startProfileExtras(user) {
    PROFILE_USER = user ?? { created_at: '2026-10-02T08:00:00Z', last_sign_in_at: new Date().toISOString() };    // the preview has no sign-in
    PROFILE_EXTRA = window.CurriculogicProfile?.mount({
        role: 'admin', host: $('prof-extra'),
        getUser: () => PROFILE_USER,
        getProgrammes: () => PROGRAMS.map(p => ({ code: p.code, name: p.name, college: p.college })),
        tour: () => ONBOARDING?.start(),
        signOutEverywhere: async () => {
            if (supabase) await supabase.auth.signOut({ scope: 'global' });
            sessionStorage.clear();
            window.location.href = LOGIN_PAGE;
        },
    });
}

(async function init() {

    if (previewRequested()) {
        PREVIEW = true;
        ADMIN = PREVIEW_ADMIN;
        document.body.classList.add('is-preview');
        renderProfile(ADMIN, PREVIEW_ADMIN.email);
        startProfileExtras(null);
        renderNotice(ADMIN);
        await loadStaff();
        await loadStudents();
        await loadTermConfig();
        await loadStopLog();
        renderStudents(); renderStaff();
        renderSystemStatus();
        initBulkUpload();
        route();
        await startOnboarding();
        return;
    }

    if (!supabase) {
        setText('greeting', 'Cannot reach the service');
        console.error('admindashboard.js: Supabase client not created. Is config.js loaded?');
        return;
    }

    const { data: { session } } = await supabase.auth.getSession();

    if (!session) {
        window.location.href = LOGIN_PAGE;
        return;
    }

    AUTH_UID = session.user.id;

    const { data: admin, error } = await supabase
        .from('system_administrator')
        .select('id, employee_id, first_name, last_name, username, email, is_approved')
        .eq('user_id', AUTH_UID)
        .maybeSingle();

    if (error) console.warn('admin load failed:', error.message);

    if (!admin || admin.is_approved === false) {
        await supabase.auth.signOut();
        window.location.href = LOGIN_PAGE;
        return;
    }

    ADMIN = admin;
    renderProfile(admin, session.user.email);
    startProfileExtras(session.user);
    loadPhoto();
    syncEmailFromAuth(session.user.email);
    renderNotice(admin);
    window.CurriculogicForcePassword?.run(supabase, 'admin');

    await loadStaff();
    await loadStudents();
    await loadTermConfig();
    await loadStopLog();
    renderStudents(); renderStaff();
    renderSystemStatus();
    initBulkUpload();

    route();
    await startOnboarding();
})();

})();