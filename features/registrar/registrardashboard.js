// registrardashboard.js
// Registrar Staff: account approval and record verification.
//
// This module removes the manual bottleneck — until now, approving a
// student account required someone running SQL by hand.
//
// Requires config.js to be loaded first.

(function () {
'use strict';

const { SUPABASE_URL, SUPABASE_ANON_KEY, authStorageKey, authOptions } = window.CURRICULOGIC ?? {};

// Bucketed storage key (see config.js) -- registrar, faculty and
// department share the "staff" bucket, since they already share one
// login page/form; this just keeps that bucket separate from student
// and admin sessions in other tabs.
const supabase = (window.supabase && SUPABASE_URL && SUPABASE_ANON_KEY)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: authOptions ? authOptions(['registrar_staff']) : { storageKey: authStorageKey?.(['registrar_staff']) },
    })
    : null;

/* The term helper reads system_config with this signed-in client (db/052). */
window.CurriculogicTerm?.setClient(supabase);
/* Exports of reports are recorded in the audit log (db/122). */
window.ReportFile?.setClient(supabase);

const $ = (id) => document.getElementById(id);

const LOGIN_PAGE = '../auth/html/staffloginpage.html';

let AUTH_UID      = null;
let REGISTRAR     = null;   // registrar_staff row
let REGISTRAR_ID  = null;   // registrar_staff.id — the FK target, not user_id
let STUDENTS      = [];
let PREVIEW       = false;
let ADVISING_COUNT = 0;   // requests approved by Faculty, awaiting Registrar


/* preview mode (development only) */

const PREVIEW_HOSTS = ['localhost', '127.0.0.1', ''];

const PREVIEW_REGISTRAR = {
    id: 'reg1', first_name: 'Registrar', last_name: 'Tester',
    employee_id: 'EMP-REG01', email: 'registrartest@gmail.com', is_approved: true,
};

const PREVIEW_STUDENTS = [
    { id: 's1', first_name: 'Althea', last_name: 'Villanueva', student_id: '24001187', program_id: 1, email: 'althea1@gmail.com', year_level: 2, is_approved: true,  record_verified: true,  approval_status: 'approved', declared_path: 'existing', created_at: '2026-08-11T02:00:00Z' },
    { id: 's2', student_type: 'transferee', first_name: 'Marco',  last_name: 'Deveza',     student_id: '2401203', email: 'marco.deveza@uc.edu.ph',     year_level: 2, is_approved: false, record_verified: false, approval_status: 'pending',  declared_path: 'existing', created_at: '2026-08-20T09:15:00Z' },
    { id: 's3', claimed_type: 'shiftee', claimed_previous_program: 'BS Information Systems', first_name: 'Janine', last_name: 'Abella',     student_id: null,          email: 'janine.abella@uc.edu.ph',    year_level: null, is_approved: false, record_verified: false, approval_status: 'pending', declared_path: 'new',     created_at: '2026-08-22T14:40:00Z' },
    { id: 's4', student_type: 'returnee', first_name: 'Paulo',  last_name: 'Cabahug',    student_id: '9999999', email: 'paulo.cabahug@uc.edu.ph',    year_level: null, is_approved: false, record_verified: false, approval_status: 'declined', declared_path: 'existing', created_at: '2026-08-18T11:05:00Z', review_note: 'Student ID not found in the official list.' },
];

const PREVIEW_RECORDS = {
    s1: [
        { id: 'r1', grade: '1.75', grade_points: 1.75, status: 'PASSED',   taken_term: 1, taken_year: 2024, subject: { code: 'ENGL 100',     title: 'Communication Arts',      units: 3 } },
        { id: 'r2', grade: '2.00', grade_points: 2.00, status: 'PASSED',   taken_term: 1, taken_year: 2024, subject: { code: 'CC-INTCOM11',  title: 'Introduction to Computing', units: 3 } },
        { id: 'r3', grade: '5.00', grade_points: 5.00, status: 'FAILED',   taken_term: 2, taken_year: 2024, subject: { code: 'CC-COMPROG12', title: 'Computer Programming 2',  units: 3 } },
        { id: 'r4', grade: null,   grade_points: null, status: 'ENROLLED', taken_term: 1, taken_year: 2026, subject: { code: 'CC-COMPROG12', title: 'Computer Programming 2',  units: 3 } },
    ],
};

const PREVIEW_PLANS = {
    s1: [{
        id: 'p1', status: 'approved', registrar_status: null, requested_term: 1, requested_year: 2023, created_at: '2026-10-01T03:00:00Z',
        request_item: [
            { id: 'i1', status: 'approved', subject: { code: 'CC-INTCOM11', title: 'Introduction to Computing', units: 3 }, offering: { section: 'BSIT-1A', schedule_days: 'MW', start_time: '10:00:00', end_time: '11:30:00' } },
            { id: 'i2', status: 'approved', subject: { code: 'ENTREP 101', title: 'The Entrepreneurial Mind', units: 3 }, offering: { section: 'BSIT-1A', schedule_days: 'TTH', start_time: '08:00:00', end_time: '09:30:00' } },
            { id: 'i3', status: 'approved', subject: { code: 'MATH 101', title: 'Mathematics in the Modern World', units: 3 }, offering: { section: 'BSIT-1A', schedule_days: 'MW', start_time: '13:00:00', end_time: '14:30:00' } },
        ],
    }],
};

function previewRequested() {
    if (!PREVIEW_HOSTS.includes(window.location.hostname)) return false;
    return new URLSearchParams(window.location.search).has('preview');
}


/* view routing */

const VIEWS = {
    dashboard: 'Dashboard',
    advising:  'Approved Subject Plans',
    students:  'Students',
    student:   'Student detail',
    credits:   'Subject Credits',
    prospectus:'Curriculum',
    programs:  'Programs',
    profile:   'Profile',
};

const shell = $('shell');

/* Hash may carry a student id: #student/<uuid> */
function parseHash() {
    const [name, param] = window.location.hash.replace('#', '').split('/');
    return { name: name in VIEWS ? name : 'dashboard', param: param || null };
}

function showView(name, param) {
    Object.keys(VIEWS).forEach((key) => {
        const s = $(`view-${key}`);
        if (s) s.hidden = key !== name;
    });

    document.querySelectorAll('.side-nav a').forEach((link) => {
        // Student detail is reached from Students, so keep that item lit.
        const target = name === 'student' ? 'students' : name;
        link.classList.toggle('active', link.dataset.view === target);  
    });

    const title = $('topbar-title');
    if (title) title.textContent = VIEWS[name];

    shell?.classList.remove('nav-open');
    placeProgramFilter(name);
    if (name === 'profile') PROFILE_EXTRA?.render();

    if (name === 'students') { openStudentList(); loadProgramReport(); }
    if (name === 'student' && param) openStudent(param);
    if (name === 'prospectus') loadProspectus();
    if (name === 'credits') mountSubjectCredits();
    if (name === 'programs') initPrograms();

    if (name === 'advising') {
        const inDetail = !!param;
        const queueEl  = $('adv-sub-queue');
        const detailEl = $('adv-sub-detail');
        if (queueEl)  queueEl.hidden  = inDetail;
        if (detailEl) detailEl.hidden = !inDetail;
        if (inDetail) loadAdvisingDetail(param);
        else          loadAdvisingQueue();
    }
}

/* prospectus */

/* Read-only. The Registrar verifies academic records, and a record only
   means something against the curriculum it is measured by — so the
   version picker matters here as much as the grid. Authoring stays with
   Department Staff; there is no write path on this page. */


async function loadProspectus() {
    const body = $('prospectus-grid');
    const sel  = $('pros-version');
    if (!body || !sel) return;

    if (typeof window.ProspectusGrid === 'undefined') {
        console.error('prospectusgrid.js not loaded');
        body.innerHTML = '<div class="empty"><h3>Could not load the curriculum</h3></div>';
        return;
    }

    if (PREVIEW) {
        body.innerHTML = '<div class="empty"><h3>Preview mode</h3>' +
            '<p>The curriculum is not loaded in preview.</p></div>';
        return;
    }

    // Every published version, active or older: a student may still be on an
    // older curriculum. Drafts are the department's work in progress and are
    // never requested (see ProspectusGrid.mountVersions).
    // Follows the header programme switch: one programme's versions, or every programme this Registrar covers.
    await window.ProspectusGrid.mountVersions(supabase, {
        select: sel, body, title: $('pros-title'),
        programId: PROGRAM_SCOPE === 'all' ? null : PROGRAM_SCOPE,
    });
}

/* Colleges and programmes (db/137, shared/js/app/programmanager.js). After a change the programme names and this
   Registrar's own list are read again, so the header and the switch show the new programme at once. */
function initPrograms() {
    const el = $('programs-manager');
    if (!el || !window.ProgramManager) return;
    window.ProgramManager.mount(el, {
        client: PREVIEW ? null : supabase,
        onChange: async () => {
            await window.CurriculogicPrograms?.load(supabase, { force: true });
            await loadOwnPrograms();
            paintProgramField();
            refreshProgramSwitch();
        },
    });
}

function route() {
    const { name, param } = parseHash();
    showView(name, param);
}
window.addEventListener('hashchange', route);


/* mobile nav + logout */

$('menu-toggle')?.addEventListener('click', () => shell.classList.toggle('nav-open'));
$('scrim')?.addEventListener('click', () => shell.classList.remove('nav-open'));

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') shell?.classList.remove('nav-open');
});

$('logout')?.addEventListener('click', async () => {
    if (supabase) await supabase.auth.signOut();
    sessionStorage.clear();
    window.location.href = LOGIN_PAGE;
});


/* helpers */

const initials = (f, l, fb) =>
    (((f || '').trim()[0] || '') + ((l || '').trim()[0] || '')).toUpperCase()
    || (fb || '?')[0].toUpperCase();

function setText(id, value, className) {
    const el = $(id);
    if (!el) return;
    el.textContent = value;
    if (className) el.className = className;
}

/* One number on the dashboard: set as usual, then counted up from what is
   shown (or from 0 the first time). See shared/js/app/motion.js. */
function setStat(id, n, className) {
    const el = $(id);
    if (!el) return;
    const before = el.textContent.trim();
    setText(id, String(n), className);
    el.textContent = /^\d+$/.test(before) ? before : '0';
    window.CurriculogicMotion?.countUp(el, n);
}

/* A student's degree, looked up from their program_id rather than typed.
   No programme set reads "—". Preview has no database, so it shows the
   sample programme its fixtures describe. */
function programName(row) {
    return window.CurriculogicPrograms?.nameOf(row?.program_id, PREVIEW ? 'BS Information Technology' : '—')
        ?? '—';
}

const ordinal = (n) =>
    ({ 1: '1st Year', 2: '2nd Year', 3: '3rd Year', 4: '4th Year', 5: '5th Year' })[n] || null;

const fullName = (p) => [p?.first_name, p?.last_name].filter(Boolean).join(' ');

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function daysAgo(iso) {
    if (!iso) return '';
    const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (d <= 0) return 'today';
    if (d === 1) return 'yesterday';
    return `${d} days ago`;
}

function showMsg(boxId, text, type = 'error') {
    const box = $(boxId);
    if (!box) return;
    box.textContent = text;
    // An empty message must never carry error styling (same fix already
    // applied on Faculty/Department's showMsg).
    box.className = text ? 'msg ' + type : 'msg';
}


/* profile */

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

function renderProfile(staff, authEmail) {
    const full  = fullName(staff);
    const email = staff?.email || authEmail || '—';

    PHOTO_INITIALS = initials(staff?.first_name, staff?.last_name, email);
    window.CurriculogicPhoto.paint($('avatar'), PHOTO_URL, PHOTO_INITIALS);
    window.CurriculogicPhoto.paint($('prof-avatar'), PHOTO_URL, PHOTO_INITIALS);
    $('user-name').textContent = full || email;
    $('user-sub').textContent  = staff?.employee_id || '';
    $('greeting').textContent  = staff?.first_name ? `Welcome back, ${staff.first_name}` : 'Welcome back';

    setText('prof-name', full || email);
    setText('prof-sub',  [staff?.employee_id, 'Registrar staff'].filter(Boolean).join(' \u00b7 '));

    setText('d-name',  full || '—');
    setText('d-eid',   staff?.employee_id || '—', 'mono');
    setText('d-email', email, 'mono');

    $('d-status').innerHTML = staff?.is_approved
        ? '<span class="pill ok"><i class="fa-solid fa-check"></i> Approved</span>'
        : '<span class="pill waiting"><i class="fa-solid fa-clock"></i> Awaiting approval</span>';
}

function renderNotice(staff) {
    const box = $('status-notice');
    if (!box) return;
    box.innerHTML = staff ? '' : `
        <div class="notice pending">
            <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            <div>
                <strong>No registrar record found</strong>
                Your sign-in worked, but no registrar record is linked to this
                account. Please contact the System Administrator.
            </div>
        </div>`;
}

/* Password change, on the Profile page. Re-authenticate with the current
   password first, then updateUser(). */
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

    const email = REGISTRAR?.email;
    if (!email) return finish('No email on record for this account.', 'error');

    const { error: authErr } = await supabase.auth.signInWithPassword({ email, password: current });
    if (authErr) return finish('Current password is incorrect.', 'error');

    const { error: upErr } = await supabase.auth.updateUser({ password: next });
    if (upErr) return finish(upErr.message || 'Could not change password.');

    if (REGISTRAR?.must_change_password && REGISTRAR_ID) {
        await supabase.rpc('clear_must_change_password');
        REGISTRAR = { ...REGISTRAR, must_change_password: false };
    }

    ['pw-current', 'pw-new', 'pw-confirm'].forEach(id => { const el = $(id); if (el) el.value = ''; });
    finish('Password updated.', 'success');
});


/* data */

const SELECT_COLS =
    'id, first_name, last_name, student_id, email, year_level, is_approved, ' +
    'record_verified, approval_status, declared_path, review_note, created_at, ' +
    'program_id, prospectus_id, user_id, verified_by, verified_at, student_type, previous_program, claimed_type, claimed_previous_program';

/* A student needs a prospectus to be assessed against. Admin provisioning
   sets one, but a self-registered student arrives with none, and Faculty
   cannot compute eligibility for a student who has none (the Student view
   falls back to the active version; Faculty does not). Pin the active
   version when the Registrar approves or verifies, so a returnee also
   stays on the curriculum they entered under if a newer one is published
   later.

   Returns { patch, warning }. The prospectus is the active one for the
   STUDENT'S OWN programme; a student with no programme only gets one when
   there is exactly one active curriculum, because with several, guessing
   would put them on another programme's curriculum. When nothing can be
   attached the patch is empty and `warning` says why, so the Registrar is
   told rather than left with a student who silently has no curriculum. */
let ACTIVE_PROSPECTUSES = null;

async function prospectusPatchFor(student) {
    const none = { patch: {}, warning: null };
    if (!student || student.prospectus_id || PREVIEW || !supabase) return none;

    if (!ACTIVE_PROSPECTUSES) {
        const { data, error } = await supabase
            .from('prospectus')
            .select('id, program_id')
            .eq('is_active', true);
        if (error) {
            console.warn('active prospectus lookup failed:', error.message);
            return { patch: {}, warning: 'The curriculum could not be looked up, so none was attached.' };
        }
        ACTIVE_PROSPECTUSES = data ?? [];
    }

    const pick = window.CurriculogicPrograms.fallbackProspectus(student.program_id, ACTIVE_PROSPECTUSES);
    if (pick) return { patch: { prospectus_id: pick.id, program_id: pick.program_id }, warning: null };

    const why = student.program_id != null
        ? 'No curriculum is published for this student’s programme yet.'
        : ACTIVE_PROSPECTUSES.length === 0
            ? 'No curriculum is published yet.'
            : 'This student has no programme set and more than one programme is active.';
    return { patch: {}, warning: `${why} No curriculum was attached, so eligibility cannot be computed until one is.` };
}

/* The Registrar can have thousands of students, so nothing here loads them all.
   Counts come from the database as counts; the account-request queue is only the
   students still waiting; the Students list fetches one page at a time. STUDENTS
   is a cache of every student shown so far (queue, list pages, detail). */

const PENDING_FILTER = 'approval_status.is.null,approval_status.eq.pending';
const PENDING_LIMIT  = 200;

let COUNTS = { total: 0, pending: 0, approved: 0, declined: 0, verified: 0, transferee: 0, shiftee: 0, returnee: 0, claims: 0, needsCredits: 0 };
let NEEDS_CREDITS = [];   // ids of transferees and shiftees with no credited subject yet

function localCounts() {
    return {
        total:    STUDENTS.length,
        pending:  STUDENTS.filter(s => (s.approval_status ?? 'pending') === 'pending').length,
        approved: STUDENTS.filter(s => s.approval_status === 'approved').length,
        declined: STUDENTS.filter(s => s.approval_status === 'declined').length,
        verified: STUDENTS.filter(s => s.record_verified).length,
        transferee: STUDENTS.filter(s => s.student_type === 'transferee').length,
        shiftee: STUDENTS.filter(s => s.student_type === 'shiftee').length,
        returnee: STUDENTS.filter(s => s.student_type === 'returnee').length,
        claims: STUDENTS.filter(s => s.claimed_type).length,
        // in the preview nobody has a credit yet
        needsCredits: STUDENTS.filter(s => s.student_type === 'transferee' || s.student_type === 'shiftee').length,
    };
}

async function loadCounts() {
    if (PREVIEW || !supabase) return localCounts();
    const head = () => supabase.from('university_student').select('id', { count: 'exact', head: true });
    const [total, pend, appr, decl, ver] = await Promise.all([
        head(),
        head().or(PENDING_FILTER),
        head().eq('approval_status', 'approved'),
        head().eq('approval_status', 'declined'),
        head().eq('record_verified', true),
    ]);
    const n = (r) => r.count ?? 0;
    // The students who say or are marked as transferee, shiftee or returnee, and which of them still have no credited subject.
    const [tr, sh, re, cl] = await Promise.all([
        head().eq('student_type', 'transferee'), head().eq('student_type', 'shiftee'), head().eq('student_type', 'returnee'),
        head().not('claimed_type', 'is', null),
    ]);
    NEEDS_CREDITS = await loadNeedsCredits();
    return { total: n(total), pending: n(pend), approved: n(appr), declined: n(decl), verified: n(ver),
        transferee: n(tr), shiftee: n(sh), returnee: n(re), claims: n(cl), needsCredits: NEEDS_CREDITS.length };
}

/* Transferees and shiftees with no live credit: the ones the Registrar still has to credit. */
async function loadNeedsCredits() {
    try {
        const { data: typed } = await supabase.from('university_student').select('id').in('student_type', ['transferee', 'shiftee']).limit(1000);
        const ids = (typed ?? []).map(r => r.id);
        if (!ids.length) return [];
        const has = new Set();
        for (let i = 0; i < ids.length; i += 100) {
            const { data } = await supabase.from('subject_credit').select('student_id').is('revoked_at', null).in('student_id', ids.slice(i, i + 100));
            for (const r of data ?? []) has.add(r.student_id);
        }
        return ids.filter(id => !has.has(id));
    } catch (err) {
        console.warn('credit counts failed:', err.message);
        return [];
    }
}

/* Put students into the cache (newer data wins). */
function cacheStudents(rows) {
    for (const row of rows ?? []) {
        const i = STUDENTS.findIndex(s => s.id === row.id);
        if (i >= 0) Object.assign(STUDENTS[i], row);
        else STUDENTS.push(row);
    }
}

/* A change made to one student, applied to every copy this page holds. */
function patchKnown(id, patch) {
    for (const list of [STUDENTS, MATCH_POOL, LIST.rows]) {
        const hit = list?.find(s => s.id === id);
        if (hit) Object.assign(hit, patch);
    }
}

async function loadActiveProspectuses() {
    if (ACTIVE_PROSPECTUSES) return ACTIVE_PROSPECTUSES;
    if (PREVIEW || !supabase) return [];
    const { data, error } = await supabase.from('prospectus').select('id, program_id').eq('is_active', true);
    if (error) { console.warn('active prospectus lookup failed:', error.message); return []; }
    ACTIVE_PROSPECTUSES = data ?? [];
    return ACTIVE_PROSPECTUSES;
}

async function loadStudents() {
    if (PREVIEW) {
        STUDENTS = [...PREVIEW_STUDENTS];
        COUNTS = localCounts();
        return afterLoad();
    }

    if (!supabase) return;

    const [counts, res] = await Promise.all([
        loadCounts(),
        supabase
            .from('university_student')
            .select(SELECT_COLS)
            .or(PENDING_FILTER)
            .order('created_at', { ascending: true })
            .limit(PENDING_LIMIT),
    ]);

    if (res.error) {
        console.warn('student load failed:', res.error.message);
        const body = $('requests-body');
        if (body) body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load students</h3>
                <p>${escapeHtml(res.error.message)}</p>
                <p class="dim">If this mentions approval_status, run db/022.</p>
            </div>`;
        return;
    }

    COUNTS = counts;
    STUDENTS = res.data ?? [];
    afterLoad();
}

function afterLoad() {
    renderStats();
    renderDashboardSummary();
    renderRequests();
    renderStudentChips();
    ensureEdpStatus();
}

/* Is each request on the EDP list (db/086)? The Registrar cannot read the list; the database only says
   'on_list', 'not_on_list' or 'no_list' per student. Fetched for the requests on screen, then the queue
   is drawn again with the badges. A failed lookup leaves a request without a badge and never blocks. */
const EDP_STATUS = {};          // student uuid -> status

async function fetchEdpStatus(ids) {
    const want = ids.filter(id => !(id in EDP_STATUS));
    if (PREVIEW || !supabase || want.length === 0) return false;
    for (let i = 0; i < want.length; i += 500) {
        const { data, error } = await supabase.rpc('edp_status', { p_ids: want.slice(i, i + 500) });
        if (error) { console.warn('EDP status lookup failed:', error.message); return false; }
        for (const row of data ?? []) EDP_STATUS[row.student_uuid] = row.status;
    }
    return true;
}

async function ensureEdpStatus() {
    if (await fetchEdpStatus(pending().map(s => s.id))) renderRequests();
}

/* After an approval, a decline or a verification: fresh counts, fresh screens. */
async function refreshAfterChange() {
    COUNTS = await loadCounts();
    afterLoad();
    if (LIST.loaded) loadStudentList();
}

const pending = () => STUDENTS
    .filter(s => (s.approval_status ?? 'pending') === 'pending')
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));


/* dashboard */

function renderStats() {
    setStat('stat-approved', COUNTS.approved, 'stat-value');
    setStat('stat-verified', COUNTS.verified, 'stat-value');

    setStat('prof-stat-students', COUNTS.total);
    setStat('prof-stat-verified', COUNTS.verified);
}

/* The header sentence and the "Needs attention" list: what is waiting for the Registrar, from numbers this page
   already has (the records still to verify and the approved subject plans). Account requests are no longer here: since
   db/095 the EDP list approves a matching registration, so the Registrar has no queue of accounts to review. */
function renderDashboardSummary() {
    const DS = window.DashboardSummary;
    if (!DS) return;

    const unverified = Math.max(0, COUNTS.approved - COUNTS.verified);

    const items = [];
    if (unverified > 0) {
        items.push({
            level: 'info',
            title: DS.count(unverified, 'approved student') + ' waiting for grades',
            detail: 'Their eligibility starts once the Department uploads their grades.',
            go: '#students', label: 'Open students',
        });
    }
    if (COUNTS.claims > 0) {
        items.push({
            level: 'near',
            title: DS.count(COUNTS.claims, 'student') + ' say' + (COUNTS.claims === 1 ? 's' : '') + ' they are a transferee, shiftee or returnee',
            detail: 'Check their papers, then confirm it or dismiss it.',
            go: '#students', label: 'Review', filter: 'claims',
        });
    }
    if (COUNTS.needsCredits > 0) {
        items.push({
            level: 'info',
            title: DS.count(COUNTS.needsCredits, 'transferee or shiftee', 'transferees and shiftees') + ' with no credits yet',
            detail: 'Until their old subjects are credited they may be recommended subjects they have already passed.',
            go: '#students', label: 'Credit them', filter: 'needscredits',
        });
    }
    if (ADVISING_COUNT > 0) {
        items.push({
            level: 'info',
            title: DS.count(ADVISING_COUNT, 'approved subject plan'),
            detail: 'Approved by an adviser, ready to print.',
            go: '#advising', label: 'Open plans',
        });
    }

    const P = window.CurriculogicPrograms;
    const covered = coveredProgramIds().map(id => P?.codeOf(id, '')).filter(Boolean);
    setText('hero-eyebrow', ['Registrar', covered.join(', '), P?.collegeOf(REGISTRAR?.program_id, '') || REGISTRAR?.department].filter(Boolean).join(' \u00b7 '));
    setText('hero-line', DS.sentence([
        COUNTS.claims > 0 && DS.count(COUNTS.claims, 'student') + ' to check',
        unverified > 0 && DS.count(unverified, 'approved student') + ' waiting for grades',
    ], ADVISING_COUNT > 0 ? 'Nothing is waiting for you. ' + DS.count(ADVISING_COUNT, 'approved subject plan') + ' ready.' : 'Nothing is waiting for you right now.'));
    $('hero-line')?.classList.toggle('is-alert', items.some(i => i.level === 'full'));

    setText('attention-note', items.length ? DS.count(items.length, 'item') : '');
    DS.render($('attention-body'), items, escapeHtml);
}

/* account requests */

function renderRequests() {
    const body  = $('requests-body');
    const count = $('requests-count');
    if (!body) return;

    const list = pending();
    if (count) count.textContent = COUNTS.pending > list.length
        ? `${COUNTS.pending} awaiting review (showing the first ${list.length})`
        : (list.length ? `${list.length} awaiting review` : '');

    if (list.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
                <h3>Queue is clear</h3>
                <p>Every account request has been reviewed.</p>
            </div>`;
        return;
    }

    body.innerHTML = list.map(s => `
        <article class="review-card">
            <div class="review-head">
                <div>
                    <h3 class="review-name">${escapeHtml(fullName(s) || '—')}</h3>
                    <p class="review-meta">
                        ${s.declared_path === 'new'
                            ? '' /* a new student has no ID until this request is approved */
                            : `<span class="mono">${escapeHtml(s.student_id || 'No ID given')}</span> · `}
                        ${escapeHtml(s.email || '—')}
                        · requested ${daysAgo(s.created_at)}
                    </p>
                </div>
                <span class="pill ${s.declared_path === 'new' ? 'info' : 'waiting'}">
                    ${s.declared_path === 'new' ? 'New student' : 'Existing record'}
                </span>
            </div>

            <p class="review-hint">
                ${s.declared_path === 'new'
                    ? 'Confirm this person appears on the incoming student list. Their student ID is assigned automatically when you approve.'
                    : 'Match the student ID above against the official student list before approving.'}
            </p>

            ${edpHtml(s)}

            ${matchesHtml(s)}

            ${checklistHtml(s)}

            <div class="review-actions">
                <button class="btn-accent" data-approve="${escapeHtml(s.id)}" ${CurriculogicExpectedStudents.statusBadge(EDP_STATUS[s.id]).block ? 'disabled title="Not on the EDP list"' : ''}>
                    <i class="fa-solid fa-check" aria-hidden="true"></i>
                    <span>Approve</span>
                </button>
                <button class="btn-danger" data-decline="${escapeHtml(s.id)}" aria-expanded="${reqUi(s.id).declining}">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    <span>Decline</span>
                </button>
            </div>

            ${declinePanelHtml(s)}
        </article>`).join('');

    // One handler for the whole queue, replaced on every draw, so redrawing never stacks listeners.
    body.onclick = onRequestsClick;
    body.oninput = onRequestsInput;
}

/* What is open on each request card, kept here so a redraw (the EDP badges arriving, the account matches
   loading) never closes a decline box or clears what the Registrar was typing or ticking. */
const REQ_UI = {};
const reqUi = (id) => (REQ_UI[id] ??= { ticks: [false, false, false], declining: false, reason: '' });

/* Three things to look at before approving. A reminder only: not saved, and Approve does not wait for them. */
function checklistHtml(request) {
    const ui = reqUi(request.id);
    const items = CurriculogicRequestReview.checklist(request.declared_path);
    return `
        <fieldset class="review-check">
            <legend>Before approving <span class="dim">(a reminder, not saved)</span></legend>
            ${items.map((text, i) => `
            <label class="review-check-item">
                <input type="checkbox" data-tick="${escapeHtml(request.id)}" data-i="${i}" ${ui.ticks[i] ? 'checked' : ''}>
                <span>${escapeHtml(text)}</span>
            </label>`).join('')}
        </fieldset>`;
}

/* The decline box, opened inside the card. The reason is saved and shown to the student. */
function declinePanelHtml(request) {
    const ui = reqUi(request.id);
    if (!ui.declining) return '';
    const id = escapeHtml(request.id);
    const max = CurriculogicRequestReview.MAX_REASON;
    return `
        <div class="decline-panel">
            <label for="dr-${id}" class="decline-label">Reason for declining <span class="dim">(the student sees this)</span></label>
            <div class="decline-quick" role="group" aria-label="Common reasons">
                ${CurriculogicRequestReview.QUICK_REASONS.map((q, i) =>
                    `<button type="button" class="btn-small" data-quick="${id}" data-i="${i}">${escapeHtml(q.label)}</button>`).join('')}
            </div>
            <textarea id="dr-${id}" class="decline-text" data-reason="${id}" rows="3" maxlength="${max}"
                      placeholder="Say what the student can do next.">${escapeHtml(ui.reason)}</textarea>
            <p class="decline-meta"><span class="decline-count" data-count="${id}">${ui.reason.length}/${max}</span></p>
            <p class="decline-error" data-error="${id}" role="alert" hidden></p>
            <div class="review-actions">
                <button class="btn-danger" data-decline-confirm="${id}">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    <span>Confirm decline</span>
                </button>
                <button type="button" class="btn-small" data-decline-cancel="${id}">Cancel</button>
            </div>
        </div>`;
}

function onRequestsClick(e) {
    const t = e.target;
    const approve = t.closest('[data-approve]');
    if (approve) return decide(approve.dataset.approve, 'approved');

    const open = t.closest('[data-decline]');
    if (open) {
        const ui = reqUi(open.dataset.decline);
        ui.declining = !ui.declining;
        renderRequests();
        if (ui.declining) $('dr-' + open.dataset.decline)?.focus();
        return;
    }

    const quick = t.closest('[data-quick]');
    if (quick) {
        const id = quick.dataset.quick;
        const ui = reqUi(id);
        ui.reason = CurriculogicRequestReview.QUICK_REASONS[Number(quick.dataset.i)].text;
        const box = $('dr-' + id);
        if (box) { box.value = ui.reason; box.focus(); }
        updateReasonCount(id);
        return;
    }

    const cancel = t.closest('[data-decline-cancel]');
    if (cancel) {
        reqUi(cancel.dataset.declineCancel).declining = false;
        return renderRequests();
    }

    const confirmBtn = t.closest('[data-decline-confirm]');
    if (confirmBtn) return confirmDecline(confirmBtn.dataset.declineConfirm);
}

function onRequestsInput(e) {
    const tick = e.target.closest('[data-tick]');
    if (tick) { reqUi(tick.dataset.tick).ticks[Number(tick.dataset.i)] = tick.checked; return; }

    const box = e.target.closest('[data-reason]');
    if (box) { reqUi(box.dataset.reason).reason = box.value; updateReasonCount(box.dataset.reason); }
}

function updateReasonCount(id) {
    const count = document.querySelector(`[data-count="${CSS.escape(id)}"]`);
    if (count) count.textContent = `${reqUi(id).reason.length}/${CurriculogicRequestReview.MAX_REASON}`;
    const err = document.querySelector(`[data-error="${CSS.escape(id)}"]`);
    if (err) err.hidden = true;
}

/* Checked here, before saving, because the box has no way to refuse a reason the database would
   (db/050); the problem is said inside the card, next to the box. */
function confirmDecline(id) {
    const reason = reqUi(id).reason;
    const problem = CurriculogicRequestReview.reasonProblem(reason);
    if (problem) {
        const err = document.querySelector(`[data-error="${CSS.escape(id)}"]`);
        if (err) { err.textContent = problem; err.hidden = false; }
        return;
    }
    delete REQ_UI[id];
    decide(id, 'declined', reason.trim());
}

/* The EDP list line of a request card: a badge, and for "not on the list" what to do about it. */
function edpHtml(request) {
    const badge = CurriculogicExpectedStudents.statusBadge(EDP_STATUS[request.id]);
    if (!badge.kind) return '';
    return '<p class="review-matches ' + (badge.block ? '' : 'none') + '">'
        + '<span class="pill ' + badge.kind + '">' + escapeHtml(badge.label) + '</span>'
        + (badge.block ? ' ' + escapeHtml(CurriculogicExpectedStudents.NOT_ON_LIST_NOTE) : '')
        + '</p>';
}

/* Other accounts that look like the same person (same ID, e-mail or name). It
   only covers accounts this Registrar can see, so it is a prompt to look
   closer, not proof: the decision still rests on the school's own records. */
function matchesHtml(request) {
    const found = window.CurriculogicAccountMatches
        ? window.CurriculogicAccountMatches.findMatches(request, MATCH_POOL ?? STUDENTS)
        : [];

    if (found.length === 0) {
        return '<p class="review-matches none">No other account here has this name, ID or e-mail.</p>';
    }

    const items = found.slice(0, 5).map(({ account, reasons }) => {
        const status = account.approval_status === 'approved' ? 'already has an account'
                     : account.approval_status === 'declined' ? 'was declined earlier'
                     : 'another pending request';
        return '<li><strong>' + escapeHtml(fullName(account) || '—') + '</strong>'
            + (account.student_id ? ' <span class="mono">' + escapeHtml(account.student_id) + '</span>' : '')
            + ' · ' + escapeHtml(status)
            + ' <span class="dim">(' + escapeHtml(window.CurriculogicAccountMatches.reasonText(reasons)) + ')</span></li>';
    }).join('');
    const more = found.length > 5 ? '<li class="dim">and ' + (found.length - 5) + ' more</li>' : '';

    return '<div class="review-matches"><p><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> '
        + 'Possible match' + (found.length === 1 ? '' : 'es') + ' with an existing account:</p><ul>' + items + more + '</ul></div>';
}

/* A NEW student's ID is issued by the database at the moment of approval
   (db/045): the registrar types nothing, and anything sent here is ignored.
   An EXISTING student typed their own ID at registration, and it is approved
   as it stands. */

/* Declining is done in the card itself (declinePanelHtml above), not in a browser pop-up. */

async function decide(id, status, note = null) {
    // The queue's badge can be a moment old, so Approve asks again before saving.
    if (status === 'approved') {
        delete EDP_STATUS[id];
        await fetchEdpStatus([id]);
        if (CurriculogicExpectedStudents.statusBadge(EDP_STATUS[id]).block) {
            renderRequests();
            return showMsg('request-msg', CurriculogicExpectedStudents.NOT_ON_LIST_NOTE);
        }
    }

    const patch = {
        approval_status: status,
        is_approved:     status === 'approved',
        review_note:     note,
        reviewed_by:     REGISTRAR_ID,
        reviewed_at:     new Date().toISOString(),
    };

    let pinWarning = null;
    if (status === 'approved') {
        const pin = await prospectusPatchFor(STUDENTS.find(s => s.id === id));
        Object.assign(patch, pin.patch);
        pinWarning = pin.warning;
    }

    if (PREVIEW) {
        patchKnown(id, patch);
        await refreshAfterChange();
        return showMsg('request-msg', `Request ${status} (preview only — not saved).`, 'success');
    }

    // The ID of a new student is set by the database during this update, so
    // it is read back from the saved row rather than assumed.
    const { data: saved, error } = await supabase
        .from('university_student')
        .update(patch)
        .eq('id', id)
        .select('student_id')
        .maybeSingle();

    if (error) {
        console.error('decision failed:', error.message);
        return showMsg('request-msg', 'Could not save that decision. Please try again.');
    }

    const student = STUDENTS.find(s => s.id === id) ?? {};
    patchKnown(id, patch);
    if (saved?.student_id) patchKnown(id, { student_id: saved.student_id });
    Object.assign(student, patch);
    if (saved?.student_id) student.student_id = saved.student_id;
    await refreshAfterChange();

    const idNote = (status === 'approved' && student.declared_path === 'new' && saved?.student_id)
        ? ` Student ID ${saved.student_id} was assigned (they sign in with uc-${saved.student_id}).`
        : '';
    const outcome = status === 'approved'
        ? `${fullName(student)} approved.${idNote} They can now sign in.`
        : `${fullName(student)} declined.`;

    // The approval itself succeeded; a warning is an addition, shown in the
    // error style so it is not missed.
    showMsg('request-msg',
        pinWarning ? `${outcome} ${pinWarning}` : outcome,
        pinWarning ? 'error' : 'success');
}


/* students */

function statusPill(s) {
    const status = s.approval_status ?? 'pending';
    // Approved on paper but switched off: the Admin stopped this account (db/088).
    if (status === 'approved' && s.is_approved === false) return '<span class="pill bad">Stopped</span>';
    if (status === 'approved') return '<span class="pill ok">Approved</span>';
    if (status === 'declined') return '<span class="pill bad">Declined</span>';
    return '<span class="pill waiting">Pending</span>';
}

const recordPill = (s) => s.record_verified
    ? '<span class="pill ok">Grades on file</span>'
    : '<span class="pill waiting">Waiting for grades</span>';

const STUDENT_PAGE_SIZE = 20;

/* A small tag beside the name: the type when it is not Regular, and what the student said when the Registrar has not answered yet. */
function typeTag(s) {
    const cap = (t) => ({ transferee: 'Transferee', shiftee: 'Shiftee', returnee: 'Returnee' }[t] ?? '');
    const out = [];
    if (s.student_type && s.student_type !== 'regular' && cap(s.student_type)) out.push(`<span class="pill info stu-type">${escapeHtml(cap(s.student_type))}</span>`);
    if (s.claimed_type && cap(s.claimed_type)) out.push(`<span class="pill waiting stu-type" title="The student's own answer when requesting the account. The Registrar confirms it.">Says: ${escapeHtml(cap(s.claimed_type))}</span>`);
    return out.join('');
}

/* The Students list: which page, which filters, and what came back. `seq` makes
   sure a slow answer to an old search never overwrites a newer one. */
const LIST = { page: 1, filter: 'all', year: 'all', search: '', rows: [], total: 0, loaded: false, seq: 0 };

const SL = () => window.CurriculogicStudentList;

function previewMatches(s) {
    const status = s.approval_status ?? 'pending';
    if (LIST.filter === 'approved'   && status !== 'approved') return false;
    if (LIST.filter === 'pending'    && status !== 'pending')  return false;
    if (LIST.filter === 'declined'   && status !== 'declined') return false;
    if (LIST.filter === 'unverified' && s.record_verified)     return false;
    if (['transferee', 'shiftee', 'returnee'].includes(LIST.filter) && s.student_type !== LIST.filter) return false;
    if (LIST.filter === 'claims' && !s.claimed_type) return false;
    if (LIST.filter === 'needscredits' && !(s.student_type === 'transferee' || s.student_type === 'shiftee')) return false;
    if (LIST.year !== 'all' && String(s.year_level) !== LIST.year) return false;
    const hay = [s.first_name, s.last_name, s.student_id, s.email].filter(Boolean).join(' ').toLowerCase();
    return SL().searchTokens(LIST.search).every(t => hay.includes(t.toLowerCase()));
}

/* One page of students from the database (or from the sample set in preview). */
async function fetchStudentPage() {
    const { from, to } = SL().rangeFor(LIST.page, STUDENT_PAGE_SIZE);

    if (PREVIEW) {
        const all = STUDENTS.filter(previewMatches)
            .sort((a, b) => fullName(a).localeCompare(fullName(b)));
        return { rows: all.slice(from, to + 1), total: all.length };
    }

    let q = scopeStudents(supabase.from('university_student').select(SELECT_COLS, { count: 'exact' }));
    if (LIST.filter === 'approved')   q = q.eq('approval_status', 'approved');
    if (LIST.filter === 'pending')    q = q.or(PENDING_FILTER);
    if (LIST.filter === 'declined')   q = q.eq('approval_status', 'declined');
    if (LIST.filter === 'unverified') q = q.eq('record_verified', false);
    if (['transferee', 'shiftee', 'returnee'].includes(LIST.filter)) q = q.eq('student_type', LIST.filter);
    if (LIST.filter === 'claims')       q = q.not('claimed_type', 'is', null);
    if (LIST.filter === 'needscredits') q = q.in('id', NEEDS_CREDITS.length ? NEEDS_CREDITS.slice(0, 150) : ['00000000-0000-0000-0000-000000000000']);
    if (LIST.year !== 'all')          q = q.eq('year_level', Number(LIST.year));
    // Every word of the search must match the name, the ID or the e-mail.
    for (const token of SL().searchTokens(LIST.search)) q = q.or(SL().searchClause(token));

    const { data, error, count } = await q
        .order('last_name', { ascending: true })
        .order('first_name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
    if (error) throw error;
    return { rows: data ?? [], total: count ?? 0 };
}

async function loadStudentList() {
    const body = $('students-body');
    if (!body) return;
    const seq = ++LIST.seq;
    body.classList.add('is-loading');

    let result;
    try {
        result = await fetchStudentPage();
        // A page past the end (the last student of the last page was removed): go back.
        const pages = SL().pageCount(result.total, STUDENT_PAGE_SIZE);
        if (LIST.page > pages) { LIST.page = pages; result = await fetchStudentPage(); }
    } catch (err) {
        if (seq !== LIST.seq) return;
        console.warn('student list failed:', err.message);
        body.classList.remove('is-loading');
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load students</h3>
                <p>${escapeHtml(err.message)}</p>
            </div>`;
        return;
    }
    if (seq !== LIST.seq) return;

    LIST.rows = result.rows;
    LIST.total = result.total;
    LIST.loaded = true;
    cacheStudents(result.rows);
    body.classList.remove('is-loading');
    renderStudentList();
    enrichStudentRows(result.rows, seq);
}

/* The Programme report for the programme(s) this Registrar covers (follows the header programme switch). */
let PROGRAM_REPORT = null;
async function loadProgramReport() {
    const line = $('report-program-line');
    if (!line || PREVIEW || !supabase) return;
    const P = window.CurriculogicPrograms;
    const name = PROGRAM_SCOPE === 'all'
        ? coveredProgramIds().map(id => P?.codeOf(id, '')).filter(Boolean).join(', ')
        : (P?.nameOf(PROGRAM_SCOPE, '') || '');
    setText('report-program-note', name);
    window.ProgramReport.mount($('report-program-actions'), () => PROGRAM_REPORT);
    try {
        const raw = await window.ProgramReport.load(supabase, { programId: PROGRAM_SCOPE === 'all' ? null : PROGRAM_SCOPE });
        let term = null;
        try { term = await window.CurriculogicTerm?.load() ?? null; } catch (_) { term = null; }
        const termText = term ? window.CurriculogicTerm.formatLabel(term.term, term.year) : '';
        PROGRAM_REPORT = window.ProgramReport.build(raw, { programName: name, termText });
        const r = PROGRAM_REPORT;
        line.textContent = `${r.total} student${r.total === 1 ? '' : 's'} · average progress ${r.averagePercent === null ? '—' : r.averagePercent + '%'} · ${r.nearGraduation} within ${r.near} units of graduating · ${r.noGrades} without grades yet.`;
    } catch (err) {
        console.warn('programme report failed:', err.message);
        PROGRAM_REPORT = null;
        line.textContent = 'Could not load the report. Try again.';
    }
}

function openStudentList() {
    renderStudentChips();
    if (!LIST.loaded) { loadStudentList(); return; }
    loadStudentList();   // always fresh: a student may have been verified since
}

/* Filter buttons with their live counts. */
function renderStudentChips() {
    const box = $('student-chips');
    if (!box) return;
    const unverified = Math.max(0, COUNTS.total - COUNTS.verified);
    const defs = [
        ['all',        'All',             COUNTS.total],
        ['approved',   'Approved',        COUNTS.approved],
        ['pending',    'Awaiting review', COUNTS.pending],
        ['declined',   'Declined',        COUNTS.declined],
        ['unverified', 'Waiting for grades', unverified],
        ['claims',       'Needs checking',   COUNTS.claims],
        ['needscredits', 'Needs credits',    COUNTS.needsCredits],
        ['transferee',   'Transferees',      COUNTS.transferee],
        ['shiftee',      'Shiftees',         COUNTS.shiftee],
        ['returnee',     'Returnees',        COUNTS.returnee],
    ].filter(([key, , n]) => !(['pending', 'declined', 'unverified', 'claims', 'needscredits', 'transferee', 'shiftee', 'returnee'].includes(key) && n === 0 && LIST.filter !== key));
    // Since db/095 the EDP list approves accounts, so these two chips show only while old requests of that kind exist.
    box.innerHTML = defs.map(([key, label, n]) => `
        <button type="button" class="stu-chip${LIST.filter === key ? ' on' : ''}" data-student-filter="${key}"
                aria-pressed="${LIST.filter === key}">${escapeHtml(label)}<b>${n}</b></button>`).join('');
}

function studentRowHtml(s) {
    const approved = (s.approval_status ?? 'pending') === 'approved';
    const initials = SL().initialsOf(s.first_name, s.last_name, s.email);
    return `
    <div class="stu-row" data-open="${escapeHtml(s.id)}" tabindex="0" role="link"
         aria-label="Open ${escapeHtml(fullName(s) || 'student')}">
        <span class="stu-avatar" data-avatar="${escapeHtml(s.id)}">${escapeHtml(initials)}</span>
        <span class="stu-who">
            <strong>${escapeHtml(fullName(s) || '—')}</strong>${typeTag(s)}
            <span class="stu-meta"><span class="mono">${escapeHtml(s.student_id || 'No ID yet')}</span>
                · ${escapeHtml(ordinal(s.year_level) || 'Year not set')} · ${escapeHtml(programName(s))}</span>
        </span>
        <span class="stu-prog" data-prog="${escapeHtml(s.id)}">
            ${approved
                ? '<span class="stu-bar"><i style="width:0"></i></span><span class="stu-bar-text">&nbsp;</span>'
                : `<span class="stu-bar-text dim">${escapeHtml(s.email || '')}</span>`}
        </span>
        <span class="stu-pills">${statusPill(s)}${approved ? recordPill(s) : ''}</span>
        <i class="fa-solid fa-chevron-right dim" aria-hidden="true"></i>
    </div>`;
}

function renderStudentList() {
    const body  = $('students-body');
    const count = $('students-count');
    if (!body) return;

    const pages = SL().pageCount(LIST.total, STUDENT_PAGE_SIZE);
    const { from } = SL().rangeFor(LIST.page, STUDENT_PAGE_SIZE);
    const searching = LIST.search.trim() !== '' || LIST.filter !== 'all' || LIST.year !== 'all';
    if (count) count.textContent = LIST.total
        ? (searching ? `${LIST.total} match${LIST.total === 1 ? '' : 'es'}` : `${LIST.total} students`)
        : '';

    if (LIST.rows.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <h3>${searching ? 'No matches' : 'No students yet'}</h3>
                <p>${searching
                    ? 'No student matches that search or filter.'
                    : 'Student accounts will appear here once they have registered.'}</p>
            </div>`;
        return;
    }

    body.innerHTML = `
        <div class="stu-list">${LIST.rows.map(studentRowHtml).join('')}</div>
        ${pages > 1 ? `
        <div class="pager">
            <span class="dim">${from + 1}–${from + LIST.rows.length} of ${LIST.total}</span>
            <span class="pager-btns">
                <button type="button" class="btn-small" data-student-page="prev" ${LIST.page === 1 ? 'disabled' : ''}>Previous</button>
                <span class="pager-now">Page ${LIST.page} of ${pages}</span>
                <button type="button" class="btn-small" data-student-page="next" ${LIST.page === pages ? 'disabled' : ''}>Next</button>
            </span>
        </div>` : ''}`;
}

/* Prospectus facts: how many units the whole curriculum has, and which year it
   is. Cached; a few queries however many students are on screen. */
const PROSPECTUS_FACTS = new Map();

async function prospectusFacts(ids) {
    const want = [...new Set(ids.filter(x => x != null))].filter(id => !PROSPECTUS_FACTS.has(id));
    if (want.length && supabase && !PREVIEW) {
        const [subs, pros] = await Promise.all([
            supabase.from('subject').select('prospectus_id, units')
                .in('prospectus_id', want).not('year_level', 'is', null).eq('is_active', true),
            supabase.from('prospectus').select('id, academic_year, is_active').in('id', want),
        ]);
        const units = new Map();
        for (const r of subs.data ?? []) units.set(r.prospectus_id, (units.get(r.prospectus_id) || 0) + Number(r.units || 0));
        for (const p of pros.data ?? []) {
            PROSPECTUS_FACTS.set(p.id, {
                units: units.get(p.id) || 0,
                label: p.academic_year ? `${p.academic_year}–${Number(p.academic_year) + 1}` : '',
                year: p.academic_year ?? null,
                active: !!p.is_active,
            });
        }
    }
    return PROSPECTUS_FACTS;
}

/* The curriculum a student is measured against: the one they are pinned to, or
   their programme's active one. */
async function prospectusIdOf(s) {
    if (s.prospectus_id) return s.prospectus_id;
    const pick = window.CurriculogicPrograms?.fallbackProspectus(s.program_id, await loadActiveProspectuses());
    return pick?.id ?? null;
}

const chunksOf = (list, n) => {
    const out = [];
    for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
    return out;
};

function setBar(id, percent, text) {
    const cell = document.querySelector(`[data-prog="${CSS.escape(id)}"]`);
    if (!cell) return;
    const bar = cell.querySelector('.stu-bar i');
    const label = cell.querySelector('.stu-bar-text');
    if (label) label.textContent = text;
    if (bar) requestAnimationFrame(() => { bar.style.width = `${percent}%`; });
}

/* The photos and the progress bars arrive after the rows, so the page is never
   waiting on them. */
async function enrichStudentRows(rows, seq) {
    const Photo = window.CurriculogicPhoto;

    if (PREVIEW) {
        for (const s of rows) {
            const recs = PREVIEW_RECORDS[s.id];
            if (!recs || (s.approval_status ?? 'pending') !== 'approved') continue;
            const p = SL().progress(recs.map(r => ({ subject_id: r.subject?.code, status: r.status, units: r.subject?.units })), 161);
            setBar(s.id, p.percent, `${p.units} of ${p.total} units`);
        }
        return;
    }

    // photos: one request for the whole page
    Photo.signedUrls(supabase, rows.map(s => s.user_id)).then((urls) => {
        if (seq !== LIST.seq) return;
        for (const s of rows) {
            const url = urls.get(s.user_id);
            if (!url) continue;
            const el = document.querySelector(`[data-avatar="${CSS.escape(s.id)}"]`);
            if (el) Photo.paint(el, url, SL().initialsOf(s.first_name, s.last_name, s.email));
        }
    }).catch(() => {});

    // progress: passed units of the approved students on the page
    const approved = rows.filter(s => (s.approval_status ?? 'pending') === 'approved');
    if (!approved.length) return;
    try {
        // Ten students per request keeps every answer well under the row limit.
        const answers = await Promise.all(chunksOf(approved.map(s => s.id), 10).map(ids =>
            supabase.from('academic_record')
                .select('student_id, subject_id, status, subject:subject_id (units)')
                .in('student_id', ids).eq('status', 'PASSED')));
        const byStudent = new Map();
        for (const a of answers) for (const r of a.data ?? []) {
            if (!byStudent.has(r.student_id)) byStudent.set(r.student_id, []);
            byStudent.get(r.student_id).push(r);
        }
        const pids = new Map();
        for (const s of approved) pids.set(s.id, await prospectusIdOf(s));
        const facts = await prospectusFacts([...pids.values()]);
        if (seq !== LIST.seq) return;
        for (const s of approved) {
            const total = facts.get(pids.get(s.id))?.units ?? 0;
            const p = SL().progress(byStudent.get(s.id) ?? [], total);
            setBar(s.id, p.percent, total ? `${p.units} of ${total} units` : `${p.units} units`);
        }
    } catch (err) {
        console.warn('progress bars failed:', err.message);
    }
}


/* student detail */

let DETAIL_SEQ = 0;

const longDate = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—'
        : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

async function fetchStudentById(id) {
    if (!supabase || PREVIEW) return null;
    const { data, error } = await supabase.from('university_student').select(SELECT_COLS).eq('id', id).maybeSingle();
    if (error) { console.warn('student lookup failed:', error.message); return null; }
    if (data) cacheStudents([data]);
    return data ?? null;
}

async function openStudent(studentRowId) {
    const seq = ++DETAIL_SEQ;
    let s = STUDENTS.find(x => x.id === studentRowId) ?? await fetchStudentById(studentRowId);
    if (seq !== DETAIL_SEQ) return;

    if (!s) {
        setText('detail-name', 'Student not found');
        setText('detail-sub', '');
        $('detail-pills').innerHTML = '';
        $('detail-actions').innerHTML = '';
        $('detail-term-body').innerHTML = '';
        $('detail-progress-body').innerHTML = '';
        $('detail-status').innerHTML = '';
        $('detail-record-body').innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>No such student</h3>
                <p>That student could not be found.</p>
            </div>`;
        return;
    }

    renderStudentHero(s);
    paintDetailPhoto(s, seq);
    resetStudentTabs(s);

    // Everything else arrives on its own, so a slow one never holds up the rest.
    const records = loadStudentRecord(s, seq);
    loadStudentPlan(s, seq);
    mountCredits(s, seq);
    mountYearCard(s);
    records.then(list => renderStudentProgress(s, list, seq));
    records.then(list => renderDegreeAudit(s, list, seq));
    loadVerifiedBy(s, seq);
}

/* The three tabs under a student's summary: Grades, Degree audit, Type & credits. The last one is shown for a transferee, a shiftee or a
   returnee, and for anyone with a credit or a waiting claim; for everyone else a small button reveals it, so a student wrongly marked
   Regular can still be fixed. It opens first when something is waiting for the Registrar. */
const STU_TAB = { id: null, tab: 'grades', revealed: false, chosen: false };
const TAB_PANELS = { grades: 'panel-grades', audit: 'panel-audit', credits: 'detail-credit-card' };

function selectStudentTab(name, byUser) {
    if (byUser) STU_TAB.chosen = true;
    if (name === 'credits' && $('tab-credits')?.hidden) name = 'grades';
    STU_TAB.tab = name;
    for (const [key, panelId] of Object.entries(TAB_PANELS)) {
        const on = key === name;
        const panel = $(panelId); if (panel) panel.hidden = !on;
        const btn = $('tab-' + key);
        if (btn) { btn.setAttribute('aria-selected', on ? 'true' : 'false'); btn.tabIndex = on ? 0 : -1; }
    }
}

function resetStudentTabs(s) {
    STU_TAB.id = s.id; STU_TAB.revealed = false; STU_TAB.chosen = false;
    if ($('tab-credits')) $('tab-credits').hidden = true;
    if ($('credits-reveal')) $('credits-reveal').hidden = true;
    if ($('tab-credits-dot')) $('tab-credits-dot').hidden = true;
    selectStudentTab('grades', false);
}

/* Called each time the credits card has (re)loaded. */
function updateCreditsTab(s, info) {
    if (STU_TAB.id !== s.id) return;
    const st = info.student ?? {};
    const live = (info.credits ?? []).filter(c => !c.revoked_at).length;
    const type = st.student_type ?? 'regular';
    const relevant = type !== 'regular' || !!st.claimed_type || live > 0;
    const needs = !!st.claimed_type || ((type === 'transferee' || type === 'shiftee') && live === 0);
    const shown = relevant || STU_TAB.revealed;
    if ($('tab-credits')) $('tab-credits').hidden = !shown;
    if ($('credits-reveal')) $('credits-reveal').hidden = shown;
    if ($('tab-credits-dot')) $('tab-credits-dot').hidden = !needs;
    if (!shown && STU_TAB.tab === 'credits') selectStudentTab('grades', false);
    else if (needs && !STU_TAB.chosen) selectStudentTab('credits', false);   // something is waiting: open it first
}

$('detail-tabs')?.addEventListener('click', (e) => {
    const t = e.target.closest('[data-stu-tab]');
    if (t) { selectStudentTab(t.dataset.stuTab, true); return; }
    if (e.target.closest('#credits-reveal')) {
        STU_TAB.revealed = true;
        if ($('tab-credits')) $('tab-credits').hidden = false;
        if ($('credits-reveal')) $('credits-reveal').hidden = true;
        selectStudentTab('credits', true);
    }
});
$('detail-tabs')?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const tabs = [...document.querySelectorAll('#detail-tabs [data-stu-tab]')].filter(b => !b.hidden);
    const i = tabs.indexOf(document.activeElement); if (i < 0) return;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    next.focus(); selectStudentTab(next.dataset.stuTab, true);
});

/* Set a student's year level, or give it back to the grades (shared/js/records/yearlevel.js, db/167 and db/168). */
function mountYearCard(s) {
    const host = $('detail-year-body');
    const card = $('detail-year-card');
    if (!host || !card) return;
    card.hidden = PREVIEW || !window.CurriculogicYearLevel;
    if (card.hidden) return;
    host.innerHTML = '';
    const box = document.createElement('div');
    host.appendChild(box);   // a new box each time, so an earlier student's listeners are gone
    window.CurriculogicYearLevel.mount({ supabase, studentId: s.id, container: box,
        onChanged: () => { fetchStudentById(s.id).then(() => { openStudent(s.id); return refreshAfterChange(); }); } });
}

/* The "Student type and credits" card (shared/js/records/credits.js, db/150). After a credit or a revoke the grades, the progress and the
   degree audit are read again, because a credited subject counts as passed. */
function mountCredits(s, seq) {
    const host = $('detail-credit-body');
    if (!host || !window.CurriculogicCredits) return;
    host.innerHTML = '';
    const box = document.createElement('div');
    host.appendChild(box);   // a new box each time, so an earlier student's listeners are gone
    const C = window.CurriculogicCredits;
    const api = PREVIEW ? C.memoryApi({ type: s.student_type ?? 'regular', previous: s.previous_program ?? null, claimed: s.claimed_type ?? null, claimedPrevious: s.claimed_previous_program ?? null }) : C.supabaseApi(supabase);
    // In the preview there is no database: the credits kept in memory are put into the sample grades, so the grade list can be seen changing.
    const baseRows = PREVIEW ? (PREVIEW_RECORDS[s.id] ?? []).filter(r => r.record_source !== 'credited') : null;
    C.mount({
        api,
        studentId: s.id,
        container: box,
        onReady: (info) => updateCreditsTab(s, info),
        // After a move to another programme the whole student page is read again: the programme, the curriculum and the grades have changed.
        onMoved: async () => {
            if (seq !== DETAIL_SEQ) return;
            if (!PREVIEW) { await fetchStudentById(s.id); openStudent(s.id); return; }
            renderStudentHero({ ...s, program_id: 2 });
        },
        onChange: () => {
            if (seq !== DETAIL_SEQ) return;
            // The type, a confirmed claim or a new credit changes the tag, the filters and the dashboard.
            if (!PREVIEW) fetchStudentById(s.id).then(() => { renderStudentHero(s); return refreshAfterChange(); });
            if (PREVIEW) {
                PREVIEW_RECORDS[s.id] = [...baseRows, ...api.state.credits.filter(c => !c.revoked_at).map(c => {
                    const sub = api.state.subjects.find(x => x.id === c.subject_id) ?? {};
                    return { id: 'c' + c.id, subject_id: 900 + c.subject_id, grade: 'CRD', grade_points: c.grade_number, status: 'PASSED', record_source: 'credited',
                        taken_term: null, taken_year: null, subject: { code: sub.code, title: sub.title, units: sub.units } };
                })];
            }
            const again = loadStudentRecord(s, seq);
            again.then(list => renderStudentProgress(s, list, seq));
            again.then(list => renderDegreeAudit(s, list, seq));
        },
    });
}

function renderStudentHero(s) {
    const initials = SL().initialsOf(s.first_name, s.last_name, s.email);
    const avatar = $('detail-avatar');
    window.CurriculogicPhoto.paint(avatar, null, initials);

    setText('detail-name', fullName(s) || '—');
    setText('detail-sub',
        `${s.student_id || 'No ID yet'} · ${ordinal(s.year_level) || 'Year not set'} · ${programName(s)}`);
    $('detail-pills').innerHTML =
        `${statusPill(s)}${(s.approval_status ?? 'pending') === 'approved' ? recordPill(s) : ''}
         <span class="pill info">${s.declared_path === 'new' ? 'New student' : 'Existing record'}</span>${typeTag(s)}`;

    renderStudentDetails(s, null);

    // The Registrar no longer verifies records (db/096): a first-year is marked as soon as the account is
    // approved, and any other student when the Department uploads their first grade. This view is read-only.
    $('detail-actions').innerHTML = s.approval_status !== 'approved'
        ? '<p class="prose">This account has not been approved yet.</p>'
        : (s.record_verified ? ''
            : '<p class="prose">No grades are on file yet. Recommendations start once the Department uploads them.</p>');
}

function renderStudentDetails(s, verifiedBy, curriculum) {
    const verifiedLine = s.record_verified
        ? `<span class="pill ok">Grades on file</span>${s.verified_at
            ? ` <span class="dim">${escapeHtml(longDate(s.verified_at))}${verifiedBy ? ` · by ${escapeHtml(verifiedBy)}` : ''}</span>` : ''}`
        : '<span class="pill waiting">Waiting for grades</span>';
    $('detail-status').innerHTML = `
        <div class="detail"><dt>University email</dt><dd class="mono">${escapeHtml(s.email || '—')}</dd></div>
        <div class="detail"><dt>Registered</dt><dd>${escapeHtml(longDate(s.created_at))}</dd></div>
        <div class="detail"><dt>Curriculum</dt><dd>${curriculum || '<span class="dim">Not assigned yet</span>'}</dd></div>
        <div class="detail"><dt>Account</dt><dd>${statusPill(s)}</dd></div>
        <div class="detail"><dt>Record</dt><dd>${verifiedLine}</dd></div>
        ${s.review_note ? `<div class="detail"><dt>Review note</dt><dd>${escapeHtml(s.review_note)}</dd></div>` : ''}`;
}

async function paintDetailPhoto(s, seq) {
    if (PREVIEW || !supabase || !s.user_id) return;
    const url = await window.CurriculogicPhoto.signedUrl(supabase, s.user_id);
    if (seq !== DETAIL_SEQ || !url) return;
    window.CurriculogicPhoto.paint($('detail-avatar'), url, SL().initialsOf(s.first_name, s.last_name, s.email));
}

async function loadVerifiedBy(s, seq) {
    if (PREVIEW || !supabase || !s.record_verified || !s.verified_by) return;
    const { data } = await supabase.from('registrar_staff')
        .select('first_name, last_name').eq('id', s.verified_by).maybeSingle();
    if (seq !== DETAIL_SEQ || !data) return;
    renderStudentDetails(s, fullName(data), CURRICULUM_HTML.get(s.id));
}

const CURRICULUM_HTML = new Map();

/* This term's plan. */
async function loadStudentPlan(s, seq) {
    const body = $('detail-term-body');
    const label = $('detail-term-label');
    if (!body) return;
    body.innerHTML = '<div class="empty"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><h3>Loading</h3></div>';

    const RS = window.CurriculogicRequestStatus;
    let requests;
    if (PREVIEW) {
        requests = PREVIEW_PLANS[s.id] ?? [];
    } else {
        const { data, error } = await supabase
            .from('request')
            .select(`
                id, status, registrar_status, requested_term, requested_year, created_at,
                request_item (
                    id, status, remarks, subject_id,
                    subject:subject_id (code, title, units),
                    offering:offering_id (section, schedule_days, start_time, end_time, room)
                )`)
            .eq('student_id', s.id)
            .order('created_at', { ascending: false })
            .limit(20);
        if (seq !== DETAIL_SEQ) return;
        if (error) {
            console.warn('plan load failed:', error.message);
            body.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load the plan</h3><p>${escapeHtml(error.message)}</p></div>`;
            return;
        }
        requests = data ?? [];
    }

    const cfg = await window.CurriculogicTerm?.load();
    if (seq !== DETAIL_SEQ) return;
    const termText = cfg ? window.CurriculogicTerm.formatLabel(cfg.term, cfg.year) : '';
    if (label) label.textContent = termText;

    const plan = SL().pickPlan(requests, cfg, RS.finalApproved);
    if (!plan) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-calendar-xmark" aria-hidden="true"></i>
                <h3>No plan for this term</h3>
                <p>The student has not submitted a subject plan${termText ? ` for ${escapeHtml(termText)}` : ''} yet.</p>
            </div>`;
        return;
    }

    const final = RS.finalApproved(plan);
    const items = (plan.request_item ?? []).filter(i => !final || i.status === 'approved');
    const units = items.reduce((t, i) => t + Number(i.subject?.units || 0), 0);
    const stage = final ? '<span class="pill ok"><i class="fa-solid fa-check"></i> Approved for enrollment</span>'
        : RS.sentBack(plan) ? '<span class="pill bad">Closed</span>'
        : plan.status === 'rejected' ? '<span class="pill bad">Not approved</span>'
        : '<span class="pill waiting"><i class="fa-solid fa-clock"></i> Waiting for the adviser</span>';

    // The lecture AND the lab of each section (shared/js/schedule/sectionmeetings.js).
    if (!PREVIEW) await window.CurriculogicSectionMeetings.attach(supabase, items, plan.requested_year, plan.requested_term);
    const sched = (item) => window.CurriculogicSectionMeetings.scheduleText(item, window.ScheduleConflicts.describeMeetings);

    body.innerHTML = `
        <div class="stu-plan-head">${stage}
            <span class="dim">${items.length} subject${items.length === 1 ? '' : 's'} · ${units} units · submitted ${escapeHtml(longDate(plan.created_at))}</span>
        </div>
        <div class="table-wrap">
            <table class="data-table">
                <thead><tr><th>Code</th><th>Descriptive title</th><th class="num">Units</th></tr></thead>
                <tbody>${items.map(i => `
                    <tr>
                        <td class="mono">${escapeHtml(i.subject?.code ?? '')}</td>
                        <td>${escapeHtml(i.subject?.title ?? '')}
                            <span class="row-sub">${escapeHtml(sched(i))}</span></td>
                        <td class="num">${escapeHtml(i.subject?.units ?? '—')}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>`;
}

/* The grades, one table per term (newest first), like the transcript the
   Faculty adviser sees. Resolves to the flat records for the progress card. */
async function loadStudentRecord(s, seq) {
    const body  = $('detail-record-body');
    const count = $('detail-record-count');
    if (!body) return [];

    body.innerHTML = `
        <div class="empty">
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
            <h3>Loading</h3>
            <p>Fetching grades.</p>
        </div>`;

    let rows = [];

    if (PREVIEW) {
        rows = PREVIEW_RECORDS[s.id] ?? [];
    } else {
        const { data, error } = await supabase
            .from('academic_record')
            .select('id, subject_id, grade, grade_points, status, record_source, taken_term, taken_year, subject:subject_id (code, title, units)')
            .eq('student_id', s.id)
            .order('taken_year', { ascending: true })
            .order('taken_term', { ascending: true });
        if (seq !== DETAIL_SEQ) return [];

        if (error) {
            console.warn('record load failed:', error.message);
            body.innerHTML = `
                <div class="empty">
                    <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                    <h3>Could not load grades</h3>
                    <p>${escapeHtml(error.message)}</p>
                </div>`;
            return [];
        }
        rows = data ?? [];
    }

    const records = rows.map(r => ({
        ...r,
        subject_code: r.subject?.code, subject_title: r.subject?.title, units: r.subject?.units,
    }));

    const units = SL().passedUnits(records);
    if (count) {
        count.textContent = records.length
            ? `${records.length} subject${records.length === 1 ? '' : 's'} · ${units} units earned`
            : '';
    }

    if (records.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-file-circle-question" aria-hidden="true"></i>
                <h3>No grades on file</h3>
                <p>
                    No academic record has been uploaded for this student.
                    Grade files are uploaded by Department Staff.
                </p>
            </div>`;
        return records;
    }

    const RG = window.CurriculogicRecordGrades;
    body.innerHTML = RG.groupByTerm(records).map((g) => `
        <section class="rec-group">
            <h4 class="rec-term">${escapeHtml(g.label)}
                <span>${g.subjects} subject${g.subjects === 1 ? '' : 's'} · ${g.passed} passed · ${g.unitsEarned} units earned</span>
            </h4>
            <div class="table-wrap">
                <table class="data-table rec-table">
                    <thead>
                        <tr>
                            <th>Code</th><th>Descriptive title</th>
                            <th class="num">Units</th><th class="num">Grade</th>
                            <th>Status</th>
                        </tr>
                    </thead>
                    <tbody>${g.rows.map((r) => {
                        const [chipClass, chipText] = RG.chipFor(r.status, r);
                        const shown = r.status === 'DROPPED' ? null : RG.pick([r]);
                        return `
                        <tr>
                            <td class="mono">${escapeHtml(r.subject_code ?? '—')}</td>
                            <td>${escapeHtml(r.subject_title || '—')}</td>
                            <td class="num">${escapeHtml(r.units ?? '—')}</td>
                            <td class="num rec-grade ${shown ? escapeHtml(shown.tone) : ''}">${shown ? escapeHtml(shown.grade) : '—'}</td>
                            <td><span class="pg-chip ${escapeHtml(chipClass)}">${escapeHtml(chipText)}</span></td>
                        </tr>`;
                    }).join('')}</tbody>
                </table>
            </div>
        </section>`).join('');
    return records;
}

/* How far through the degree, and which curriculum they follow. */
async function renderStudentProgress(s, records, seq) {
    const body = $('detail-progress-body');
    if (!body || seq !== DETAIL_SEQ) return;

    let total = 0;
    let curriculum = '';
    let curriculumLabel = '';
    if (PREVIEW) {
        total = 161;
        curriculum = '2024–2025 <span class="pill ok">Active</span>';
        curriculumLabel = '2024–2025';
    } else {
        const pid = await prospectusIdOf(s);
        const facts = await prospectusFacts([pid]);
        if (seq !== DETAIL_SEQ) return;
        const f = pid != null ? facts.get(pid) : null;
        total = f?.units ?? 0;
        if (f?.label) { curriculum = `${escapeHtml(f.label)} ${f.active ? '<span class="pill ok">Active</span>' : '<span class="pill waiting">Older version</span>'}`; curriculumLabel = f.label; }
    }
    CURRICULUM_HTML.set(s.id, curriculum);
    renderStudentDetails(s, null, curriculum);
    window.StudentReport.mount($('detail-report'), () => window.StudentReport.build({
        student: s, program: programName(s), curriculum: curriculumLabel, totalUnits: total, records,
    }));

    const p = SL().progress(records, total);
    const subjects = (status) => new Set(records.filter(r => r.status === status).map(r => r.subject_id ?? r.subject_code)).size;
    const passed = subjects('PASSED');
    const failed = [...new Set(records.filter(r => r.status === 'FAILED').map(r => r.subject_id ?? r.subject_code))]
        .filter(id => !records.some(r => r.status === 'PASSED' && (r.subject_id ?? r.subject_code) === id)).length;
    const taking = subjects('ENROLLED');

    body.innerHTML = `
        <div class="stu-big"><strong>${p.units}</strong><span>${total ? `of ${total} units` : 'units earned'}</span></div>
        <div class="stu-bar big"><i style="width:0"></i></div>
        <p class="stu-bar-text">${total ? `${p.percent}% of the degree` : 'No curriculum assigned yet'}</p>
        <div class="stu-mini">
            <div><strong>${passed}</strong><span>Passed</span></div>
            <div><strong>${failed}</strong><span>To retake</span></div>
            <div><strong>${taking}</strong><span>Taking</span></div>
        </div>`;
    const bar = body.querySelector('.stu-bar i');
    if (bar) requestAnimationFrame(() => { bar.style.width = `${p.percent}%`; });
}

/* ---- degree audit ----
   The student's whole curriculum with each subject's standing and grade, the way the Faculty adviser sees it, so
   the record can be compared with the transcript on one screen. Read-only: the same engine run on the records
   already on file, against the curriculum the student follows. */

const AUDIT_KB = new Map();   // prospectus id -> { subjects, rules }, kept while the page is open

async function auditKbFor(prospectusId) {
    if (AUDIT_KB.has(prospectusId)) return AUDIT_KB.get(prospectusId);
    const [subs, rules] = await Promise.all([
        supabase.from('subject')
            .select('id, code, title, units, lec_units, lab_units, year_level, term, is_elective, elective_type, category, is_active')
            .eq('prospectus_id', prospectusId),
        supabase.from('prerequisite')
            .select('subject_id, prerequisite_subject_id, requirement_type, rule_type, rule_group, threshold_value'),
    ]);
    if (subs.error) console.warn('audit: subject load failed:', subs.error.message);
    if (rules.error) console.warn('audit: rule load failed:', rules.error.message);
    // Offerings are not consulted: an audit is about what the student has done, not what runs this term.
    const kb = { subjects: subs.data ?? [], rules: rules.data ?? [], offerings: [] };
    AUDIT_KB.set(prospectusId, kb);
    return kb;
}

/* assess() output -> the grid's status map. */
function auditStatusMap(result) {
    const map = new Map();
    if (!result) return map;
    for (const s of result.completed) map.set(s.id, { state: 'passed', detail: 'Passed' });
    for (const s of result.inProgress) map.set(s.id, { state: 'enrolled', detail: 'Currently enrolled' });
    for (const e of result.eligible) {
        map.set(e.subject.id, {
            state: e.retake ? 'retake' : 'eligible',
            detail: e.retake ? 'Previously failed. Eligible to retake.' : 'All requirements met.',
        });
    }
    for (const l of result.locked) {
        map.set(l.subject.id, { state: 'blocked', detail: l.unmet.map(u => u.detail).join(' ') });
    }
    return map;
}

const auditEmpty = (icon, heading, text) => `
    <div class="empty">
        <i class="fa-solid ${icon}" aria-hidden="true"></i>
        <h3>${escapeHtml(heading)}</h3>
        <p>${escapeHtml(text)}</p>
    </div>`;

async function renderDegreeAudit(s, records, seq) {
    const body = $('detail-audit-body');
    const note = $('detail-audit-note');
    if (!body || seq !== DETAIL_SEQ) return;
    if (note) note.textContent = '';

    if (PREVIEW || !supabase) {
        body.innerHTML = auditEmpty('fa-eye-slash', 'Not shown in preview', 'The degree audit reads the live curriculum.');
        return;
    }
    if (typeof CurricuLogicEngine === 'undefined' || typeof window.ProspectusGrid === 'undefined') {
        console.error('engine.js or prospectusgrid.js not loaded: check script order');
        body.innerHTML = auditEmpty('fa-triangle-exclamation', 'Could not run the audit', 'The inference engine did not load.');
        return;
    }

    body.innerHTML = auditEmpty('fa-spinner fa-spin', 'Auditing', 'Checking this student against the curriculum.');

    const pid = await prospectusIdOf(s);
    if (seq !== DETAIL_SEQ) return;
    if (pid == null) {
        body.innerHTML = auditEmpty('fa-triangle-exclamation', 'No curriculum assigned', 'This student is not linked to a curriculum version yet.');
        return;
    }

    const kb = await auditKbFor(pid);
    if (seq !== DETAIL_SEQ) return;
    if (!kb.subjects.length) {
        body.innerHTML = auditEmpty('fa-diagram-project', 'Curriculum not yet encoded', 'This curriculum version has no subjects.');
        return;
    }

    const unlocks = await window.Unlocks?.load(supabase, s.id, await window.CurriculogicTerm?.load()) ?? [];
    if (seq !== DETAIL_SEQ) return;
    const result = CurricuLogicEngine.assess(
        { id: s.id, year_level: s.year_level }, records, kb, { respectOfferings: false, unlocked: unlocks.map(u => u.subject_id) });
    if (note && result) {
        note.textContent = `${result.completed.length} passed · ${result.inProgress.length} taking · ${result.locked.length} locked`;
    }
    const RG = window.CurriculogicRecordGrades;
    const statuses = RG ? RG.attach(auditStatusMap(result), records) : auditStatusMap(result);

    // Printed in the look of the curriculum, with this student's name, ID and grades filled in.
    const { data: version } = await supabase.from('prospectus').select('academic_year').eq('id', pid).maybeSingle();
    if (seq !== DETAIL_SEQ) return;
    const P = window.CurriculogicPrograms;
    await window.ProspectusGrid.render(supabase, pid, body, statuses, null, {
        label: 'Print degree audit (1 page)',
        program: programName(s),
        college: P?.collegeOf(s.program_id, '') ?? '',
        effective: version?.academic_year ? `${version.academic_year}–${version.academic_year + 1}` : '',
        student: { name: fullName(s), id: s.student_id ?? '' },
    });
}

const statusClass = (s) =>
    ({ PASSED: 'ok', FAILED: 'bad', ENROLLED: 'info', DROPPED: 'waiting' })[s] || 'waiting';

const statusLabel = (s) =>
    // An unknown status is shown as it is, but as text: this goes into HTML.
    ({ PASSED: 'Passed', FAILED: 'Failed', ENROLLED: 'Enrolled', DROPPED: 'Dropped' })[s] || escapeHtml(s);

/* The programme this account is assigned to, shown in the header next to the
   term (same field as the Department header). Static: it only changes when an
   admin reassigns the account. */
/* Every programme this Registrar covers (db/110), the main one first. Falls back to the main programme alone. */
let REGISTRAR_PROGRAM_IDS = [];

/* What the header programme switch has chosen: 'all' (every programme this Registrar covers) or one programme id. It
   scopes the Approved Subject Plans list, the Students list and the dashboard numbers. The database rules already limit
   everything to the programmes covered, so 'all' needs no filter. */
let PROGRAM_SCOPE = 'all';
let PROGRAM_SWITCH = null;
const scopeStudents = (q) => (PROGRAM_SCOPE === 'all' ? q : q.eq('program_id', PROGRAM_SCOPE));
function coveredProgramIds() {
    const main = REGISTRAR?.program_id;
    const ids = REGISTRAR_PROGRAM_IDS.length ? [...REGISTRAR_PROGRAM_IDS] : (main != null ? [main] : []);
    return ids.sort((a, b) => (b === main) - (a === main));
}

async function loadOwnPrograms() {
    if (PREVIEW || !supabase || !REGISTRAR?.id) return;
    const { data, error } = await supabase.from('registrar_program').select('program_id').eq('registrar_id', REGISTRAR.id);
    if (error) return console.warn('own programmes failed:', error.message);
    REGISTRAR_PROGRAM_IDS = (data ?? []).map(r => r.program_id);
}

function paintProgramField() {
    const field = document.getElementById('topbar-program');
    if (!field) return;
    const P = window.CurriculogicPrograms;
    const ids = coveredProgramIds();
    const codes = ids.map(id => P?.codeOf(id, '')).filter(Boolean);
    const names = ids.map(id => P?.nameOf(id, '')).filter(Boolean);

    // One programme reads "BSIT — BS Information Technology"; several read "BSIT, BSED, BSHM" (names in the tooltip).
    field.value = codes.length === 1
        ? `${codes[0]} — ${names[0] || ''}`
        : codes.length > 1
            ? codes.join(', ')
            : (PREVIEW ? 'BSIT — BS Information Technology' : 'No programme assigned');
    field.title = codes.length > 1 ? names.map((n, i) => `${codes[i]} — ${n}`).join('\n') : field.value;

    // The programmes are listed on the Profile tab by its own "Your programmes and colleges" card (staffprofile.js).
    refreshProgramSwitch();
}

const termLabel = (t) => ({ 1: '1st Sem', 2: '2nd Sem', 3: 'Summer' })[t] || '—';

async function setVerified(id, verified) {
    const patch = {
        record_verified: verified,
        verified_by:     verified ? REGISTRAR_ID : null,
        verified_at:     verified ? new Date().toISOString() : null,
    };

    let pinWarning = null;
    if (verified) {
        const pin = await prospectusPatchFor(STUDENTS.find(s => s.id === id));
        Object.assign(patch, pin.patch);
        pinWarning = pin.warning;

        // Verifying a student with nothing on file gives them an empty
        // eligibility run that looks like "everything is open". Department
        // Staff uploads the grades; make the Registrar confirm they mean it.
        // A new student (declared_path 'new') has no history by definition.
        const isNew = STUDENTS.find(s => s.id === id)?.declared_path === 'new';
        if (!PREVIEW && supabase && !isNew) {
            const { count } = await supabase
                .from('academic_record')
                .select('id', { count: 'exact', head: true })
                .eq('student_id', id);

            if (count === 0 && !window.confirm(
                'This student has no grades on file yet. Verifying now means ' +
                'eligibility will be computed from an empty record.\n\n' +
                'Verify anyway?')) {
                return;
            }
        }
    }

    if (PREVIEW) {
        patchKnown(id, patch);
        await refreshAfterChange();
        return showMsg('student-msg', 'Updated (preview only — not saved).', 'success');
    }

    const { error } = await supabase
        .from('university_student')
        .update(patch)
        .eq('id', id);

    if (error) {
        console.error('verification failed:', error.message);
        return showMsg('student-msg', 'Could not update the record.');
    }

    const student = STUDENTS.find(s => s.id === id) ?? {};
    patchKnown(id, patch);
    Object.assign(student, patch);
    await refreshAfterChange();

    const outcome = verified
        ? `${fullName(student)}'s record verified.${pinWarning ? '' : ' Eligibility can now be computed.'}`
        : `${fullName(student)}'s record marked unverified.`;

    showMsg('student-msg',
        pinWarning ? `${outcome} ${pinWarning}` : outcome,
        pinWarning ? 'error' : 'success');
}

let searchTimer = null;
$('student-search')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        LIST.search = e.target.value;
        LIST.page = 1;
        loadStudentList();
    }, 250);
});
// "Review" and "Credit them" on the dashboard open the Students list already filtered.
window.addEventListener('attn-filter', (e) => { LIST.filter = String(e.detail || 'all'); LIST.page = 1; });
$('student-year')?.addEventListener('change', (e) => {
    LIST.year = e.target.value;
    LIST.page = 1;
    loadStudentList();
});
$('student-chips')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-student-filter]');
    if (!b) return;
    LIST.filter = b.dataset.studentFilter;
    LIST.page = 1;
    renderStudentChips();
    loadStudentList();
});
$('students-body')?.addEventListener('click', (e) => {
    const pager = e.target.closest('[data-student-page]');
    if (pager) {
        if (pager.disabled) return;
        LIST.page += pager.dataset.studentPage === 'next' ? 1 : -1;
        loadStudentList();
        return;
    }
    const row = e.target.closest('[data-open]');
    if (row) window.location.hash = `#student/${row.dataset.open}`;
});
$('students-body')?.addEventListener('keydown', (e) => {
    const row = e.target.closest?.('[data-open]');
    if (row && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        window.location.hash = `#student/${row.dataset.open}`;
    }
});

/* Every account on file (just names, IDs and e-mails), used only to warn that a
   request looks like someone who already has an account. Loaded the first time
   the Account requests page is opened, a thousand at a time. */
let MATCH_POOL = null;

async function ensureMatchPool() {
    if (MATCH_POOL || PREVIEW || !supabase) return;
    const rows = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
            .from('university_student')
            .select('id, first_name, last_name, student_id, email, approval_status')
            .order('id', { ascending: true })
            .range(from, from + 999);
        if (error) { console.warn('account match list failed:', error.message); return; }
        rows.push(...(data ?? []));
        if ((data ?? []).length < 1000) break;
    }
    MATCH_POOL = rows;
    renderRequests();
}

/* Approved Subject Plans. The adviser's approval is final (shared/js/enrolment/requeststatus.js),
   so this is not a queue to decide: it lists the plans an adviser approved and
   lets the Registrar look one up and reprint its enrollment form. The
   Registrar's own checks come earlier: confirming who a student is (account
   requests) and that their record is right (verification). */

const ADV_PAGE_SIZE = 20;
let ADV_PLANS = [];            // every plan the adviser approved, as loaded
let ADV_PAGE = 1;
let ADV_SORT = { key: 'date', dir: 'desc' };
let ADV_DEFAULT_TERM = null;   // "term|year" of the current term, if any plan is in it
let ADV_TERM_SET = false;      // the term filter is only defaulted once

const planTermKey = (r) => `${r.requested_term ?? ''}|${r.requested_year ?? ''}`;

function planFacts(req) {
    const items = req.request_item ?? [];
    const approved = items.filter(i => i.status === 'approved');
    return {
        approved: approved.length,
        total: items.length,
        units: approved.reduce((sum, i) => sum + Number(i.subject?.units || 0), 0),
    };
}

/* The programme filter lives in the Students, Prospectus and Subject Credits tabs only (not in the top bar): the box moves into the slot of
   the tab that is open, and is hidden on every other tab. */
function placeProgramFilter(view) {
    const box = document.getElementById('prog-filter');
    if (!box) return;
    const slot = view === 'students' ? document.getElementById('prog-slot-students')
        : view === 'prospectus' ? document.getElementById('prog-slot-prospectus')
        : view === 'credits' ? document.getElementById('prog-slot-credits') : null;
    if (slot) { slot.appendChild(box); box.hidden = false; } else box.hidden = true;
}

/* The programme filter: shown only when the Registrar covers more than one programme. Choosing a programme re-scopes the
   page. */
function refreshProgramSwitch() {
    const P = window.CurriculogicPrograms;
    if (!PROGRAM_SWITCH && window.CurriculogicProgramSwitch) {
        PROGRAM_SWITCH = window.CurriculogicProgramSwitch.create({
            wrap: document.getElementById('topbar-program-wrap'),
            key: 'registrar',
            onChange: (value) => { PROGRAM_SCOPE = value; applyProgramScope(); },
        });
    }
    if (!PROGRAM_SWITCH) return;
    PROGRAM_SCOPE = PROGRAM_SWITCH.setOptions(coveredProgramIds().map(id => ({
        id, code: P?.codeOf(id, '') || String(id), name: P?.nameOf(id, '') || '',
    })));
}

/* A new choice: the student list from page 1, the programme report, the prospectus. Only the Students and Prospectus tabs
   have the filter; the Dashboard and Approved Subject Plans always show every programme this Registrar covers. */
async function applyProgramScope() {
    if (LIST.loaded) { LIST.page = 1; loadStudentList(); }
    if (parseHash().name === 'students') loadProgramReport();
    if (parseHash().name === 'prospectus') loadProspectus();   // any other visit rebuilds it for the new choice
    if (parseHash().name === 'credits') mountSubjectCredits();
}

function mountSubjectCredits() {
    if (PREVIEW) return;
    window.SubjectCredits?.mount($('subject-credits-body'), { supabase, role: 'registrar', programId: PROGRAM_SCOPE === 'all' ? null : PROGRAM_SCOPE });
}

function filteredPlans() {
    const q = ($('adv-search')?.value || '').trim().toLowerCase();
    const termSel = $('adv-term')?.value || 'all';
    const statusSel = $('adv-status')?.value || 'all';
    // Text like "CL-2026-000021" finds that plan; a bare number stays a student-ID search.
    const refId = CurriculogicRequestRef.fromSearch(q);

    const list = ADV_PLANS.filter((r) => {
        if (termSel !== 'all' && planTermKey(r) !== termSel) return false;
        if (statusSel === 'approved' && r.status !== 'approved') return false;
        if (statusSel === 'partial' && r.status !== 'partially_approved') return false;
        if (refId !== null) return Number(r.id) === refId;
        if (q && !`${fullName(r.student)} ${r.student?.student_id ?? ''}`.toLowerCase().includes(q)) return false;
        return true;
    });

    const dir = ADV_SORT.dir === 'asc' ? 1 : -1;
    const val = {
        id:    (r) => String(r.student?.student_id ?? ''),
        ref:   (r) => Number(r.id),
        name:  (r) => fullName(r.student).toLowerCase(),
        term:  (r) => `${r.requested_year ?? 0}-${r.requested_term ?? 0}`,
        units: (r) => planFacts(r).units,
        date:  (r) => new Date(r.created_at).getTime(),
    }[ADV_SORT.key] || (() => 0);
    return list.sort((a, b) => {
        const x = val(a), y = val(b);
        return (x < y ? -1 : x > y ? 1 : 0) * dir;
    });
}

function fillTermFilter() {
    const sel = $('adv-term');
    if (!sel) return;
    const seen = new Map();
    ADV_PLANS.forEach((r) => {
        const k = planTermKey(r);
        if (!seen.has(k)) seen.set(k, `${termLabel(r.requested_term)} ${r.requested_year || ''}`.trim());
    });
    const keys = [...seen.keys()].sort().reverse();
    const keep = sel.value;
    sel.innerHTML = '<option value="all">All terms</option>' +
        keys.map(k => `<option value="${escapeHtml(k)}">${escapeHtml(seen.get(k))}</option>`).join('');
    if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
    if (!ADV_TERM_SET) {
        ADV_TERM_SET = true;
        if (ADV_DEFAULT_TERM && seen.has(ADV_DEFAULT_TERM)) sel.value = ADV_DEFAULT_TERM;
    }
}

/* Plans ticked for printing. They stay ticked while the list is filtered, sorted, or paged. At most
   PRINT_MANY_MAX forms go to one print job: each one is read from the server first. */
const PRINT_MANY_MAX = 50;
const ADV_PICK = new Set();

function updatePickBar() {
    const bar = $('adv-pick-bar');
    if (!bar) return;
    bar.hidden = ADV_PICK.size === 0;
    const count = $('adv-pick-count');
    if (count) {
        count.textContent = ADV_PICK.size > PRINT_MANY_MAX
            ? ADV_PICK.size + ' selected. Only ' + PRINT_MANY_MAX + ' can be printed at a time.'
            : ADV_PICK.size + ' selected';
    }
    const btn = $('adv-print-selected');
    if (btn) btn.disabled = ADV_PICK.size === 0 || ADV_PICK.size > PRINT_MANY_MAX;
}

function renderAdvisingList() {
    const queue   = $('adv-queue');
    const countEl = $('adv-queue-count');
    if (!queue) return;

    const list = filteredPlans();
    // Approved Subject Plans cover every programme this Registrar covers; the programme filter belongs to Students and Prospectus.
    const inScope = ADV_PLANS;
    const partial = inScope.filter(r => r.status === 'partially_approved').length;
    if (countEl) {
        countEl.textContent = inScope.length
            ? `${list.length} of ${inScope.length} · ${partial} partly approved`
            : '';
    }

    if (list.length === 0) {
        queue.innerHTML = ADV_PLANS.length === 0
            ? `<div class="empty">
                   <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                   <h3>No approved subject plans yet</h3>
                   <p>Plans appear here once a faculty adviser approves them.</p>
               </div>`
            : `<div class="empty">
                   <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                   <h3>No matches</h3>
                   <p>No plan matches that search or filter.</p>
               </div>`;
        return;
    }

    const pages = Math.max(1, Math.ceil(list.length / ADV_PAGE_SIZE));
    ADV_PAGE = Math.min(Math.max(1, ADV_PAGE), pages);
    const from = (ADV_PAGE - 1) * ADV_PAGE_SIZE;
    const shown = list.slice(from, from + ADV_PAGE_SIZE);

    const th = (key, label, cls = '') => {
        const on = ADV_SORT.key === key;
        const arrow = on ? (ADV_SORT.dir === 'asc' ? ' ▲' : ' ▼') : '';
        return `<th class="${cls}" aria-sort="${on ? (ADV_SORT.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">
            <button type="button" class="sort-btn" data-adv-sort="${key}">${escapeHtml(label)}${arrow}</button></th>`;
    };

    queue.innerHTML = `
        <div class="table-wrap">
            <table class="data-table">
                <thead>
                    <tr>
                        <th class="pick-cell"><input type="checkbox" data-adv-pick-page aria-label="Select every plan on this page"
                            ${shown.length && shown.every(r => ADV_PICK.has(Number(r.id))) ? 'checked' : ''}></th>
                        ${th('id', 'Student ID')}${th('ref', 'Reference')}${th('name', 'Name')}${th('term', 'Term')}
                        <th class="num">Subjects</th>${th('units', 'Units', 'num')}
                        <th>Status</th>${th('date', 'Submitted')}
                        <th></th>
                    </tr>
                </thead>
                <tbody>${shown.map((r) => {
                    const f = planFacts(r);
                    const termLbl = `${termLabel(r.requested_term)} ${r.requested_year || ''}`.trim();
                    return `
                    <tr class="row-link" data-view-plan="${escapeHtml(r.id)}" tabindex="0" role="link">
                        <td class="pick-cell"><input type="checkbox" data-adv-pick="${escapeHtml(r.id)}"
                            aria-label="Select the plan of ${escapeHtml(fullName(r.student))}" ${ADV_PICK.has(Number(r.id)) ? 'checked' : ''}></td>
                        <td class="mono">${escapeHtml(r.student?.student_id || '—')}</td>
                        <td class="mono">${escapeHtml(CurriculogicRequestRef.format(r.id, r.created_at) || '—')}</td>
                        <td><strong>${escapeHtml(fullName(r.student) || '—')}</strong></td>
                        <td>${escapeHtml(termLbl)}</td>
                        <td class="num">${f.approved} of ${f.total}</td>
                        <td class="num">${f.units}</td>
                        <td>${r.status === 'partially_approved'
                            ? '<span class="pill waiting"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Partly approved</span>'
                            : '<span class="pill ok"><i class="fa-solid fa-check" aria-hidden="true"></i> Approved</span>'}</td>
                        <td class="dim">${escapeHtml(new Date(r.created_at).toLocaleDateString())}</td>
                        <td class="num">
                            <button type="button" class="btn-small" data-print-uc-form="${escapeHtml(r.id)}"
                                    aria-label="Print enrollment form for ${escapeHtml(fullName(r.student))}" title="Print enrollment form">
                                <i class="fa-solid fa-print" aria-hidden="true"></i>
                            </button>
                            <i class="fa-solid fa-chevron-right dim" aria-hidden="true"></i>
                        </td>
                    </tr>`;
                }).join('')}
                </tbody>
            </table>
        </div>
        ${pages > 1 ? `
        <div class="pager">
            <span class="dim">${from + 1}–${from + shown.length} of ${list.length}</span>
            <span class="pager-btns">
                <button type="button" class="btn-small" data-adv-page="prev" ${ADV_PAGE === 1 ? 'disabled' : ''}>Previous</button>
                <span class="pager-now">Page ${ADV_PAGE} of ${pages}</span>
                <button type="button" class="btn-small" data-adv-page="next" ${ADV_PAGE === pages ? 'disabled' : ''}>Next</button>
            </span>
        </div>` : ''}`;

    updatePickBar();
    queue.querySelectorAll('tr[data-view-plan]').forEach((row) => {
        row.addEventListener('keydown', (e) => {
            if (e.target !== row) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); window.location.hash = `#advising/${row.dataset.viewPlan}`; }
        });
    });
}

$('adv-search')?.addEventListener('input', () => { ADV_PAGE = 1; renderAdvisingList(); });
$('adv-term')?.addEventListener('change', () => { ADV_PAGE = 1; renderAdvisingList(); });
$('adv-status')?.addEventListener('change', () => { ADV_PAGE = 1; renderAdvisingList(); });
$('adv-queue')?.addEventListener('click', (e) => {
    const sort = e.target.closest('[data-adv-sort]');
    if (sort) {
        const key = sort.dataset.advSort;
        ADV_SORT = { key, dir: ADV_SORT.key === key && ADV_SORT.dir === 'asc' ? 'desc' : (key === 'date' || key === 'units' ? 'desc' : 'asc') };
        ADV_PAGE = 1;
        return renderAdvisingList();
    }
    const pager = e.target.closest('[data-adv-page]');
    if (pager && !pager.disabled) {
        ADV_PAGE += pager.dataset.advPage === 'next' ? 1 : -1;
        return renderAdvisingList();
    }
});

async function loadAdvisingQueue({ quiet = false } = {}) {
    const queue = $('adv-queue');
    if (!queue) return;

    if (PREVIEW) {
        queue.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-flask" aria-hidden="true"></i>
                <h3>Preview mode</h3>
                <p>The approved subject plans read live data and are not simulated here.</p>
            </div>`;
        const c = $('adv-queue-count');
        if (c) c.textContent = '';
        return;
    }

    if (!supabase) return;

    // Includes partially_approved: the subjects the adviser rejected are simply
    // left off the printed form, not brought back.
    const { data: requests, error } = await supabase
        .from('request')
        .select(`
            id, status, registrar_status, requested_term, requested_year, created_at,
            student:student_id (id, first_name, last_name, student_id, year_level, program_id),
            request_item (id, status, subject:subject_id (units))
        `)
        .in('status', ['approved', 'partially_approved'])
        .order('created_at', { ascending: false });

    if (error) {
        console.warn('loadAdvisingQueue failed:', error.message);
        if (quiet) return;   // an automatic refresh never replaces a list that is showing with an error
        queue.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load the plans</h3>
                <p>${escapeHtml(error.message)}</p>
            </div>`;
        return;
    }

    // Old plans the Registrar once sent back stay closed and are not listed.
    ADV_PLANS = (requests ?? []).filter(r => window.CurriculogicRequestStatus.finalApproved(r));

    // Open on the current term when there are plans in it, otherwise on all terms.
    const cfg = await window.CurriculogicTerm?.load();
    ADV_DEFAULT_TERM = cfg ? `${cfg.term}|${cfg.year}` : null;
    fillTermFilter();
    if (!quiet) ADV_PAGE = 1;   // an automatic refresh keeps the page, filters and ticked plans where they were
    renderAdvisingList();
}

/* Keeps the plans list and the dashboard count current without reloading the page: every minute while the tab is
   showing, and straight away when the Registrar comes back to it. The list itself is reloaded only while the list is
   on screen (not while a plan is open). */
const ADVISING_REFRESH_MS = 60 * 1000;
let ADVISING_REFRESH_BUSY = false;
async function refreshAdvising() {
    if (PREVIEW || !supabase || !REGISTRAR || document.hidden || ADVISING_REFRESH_BUSY) return;
    ADVISING_REFRESH_BUSY = true;
    try {
        await loadAdvisingCount();
        const { name, param } = parseHash();
        if (name === 'advising' && !param && $('adv-sub-detail')?.hidden) await loadAdvisingQueue({ quiet: true });
    } finally {
        ADVISING_REFRESH_BUSY = false;
    }
}
function startAdvisingRefresh() {
    if (PREVIEW) return;
    setInterval(refreshAdvising, ADVISING_REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAdvising(); });
}

async function loadAdvisingDetail(requestId) {
    const nameEl    = $('adv-detail-name');
    const countEl   = $('adv-detail-count');
    const actionsEl = $('adv-detail-actions');
    const bodyEl    = $('adv-detail-body');
    if (!bodyEl) return;

    bodyEl.innerHTML = `
        <div class="empty">
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
            <h3>Loading</h3>
        </div>`;
    if (actionsEl) actionsEl.innerHTML = '';
    if ($('adv-detail-foot')) $('adv-detail-foot').innerHTML = '';

    // overload_units (db/147): the plan uses extra units the Dean approved. Asked without it before db/147 is applied.
    const { data: req, error } = await window.Overload.withLabel((label) => supabase
        .from('request')
        .select(`
            id, status, registrar_status, requested_term, requested_year, created_at, ${label}
            student:student_id (id, first_name, last_name, student_id, year_level),
            request_item (
                id, status, remarks, offering_id, subject_id,
                subject:subject_id (code, title, units),
                offering:offering_id (section, schedule_days, start_time, end_time, room)
            )
        `)
        .eq('id', requestId)
        .maybeSingle());

    if (error || !req) {
        console.warn('loadAdvisingDetail failed:', error?.message);
        bodyEl.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load that plan</h3>
                <p>It may have been reviewed on another device.</p>
            </div>`;
        return;
    }

    const items = req.request_item ?? [];
    await window.CurriculogicSectionMeetings.attach(supabase, items, req.requested_year, req.requested_term);
    const units = items.reduce((sum, i) =>
        i.status === 'approved' ? sum + Number(i.subject?.units || 0) : sum, 0);

    setText('adv-detail-name', fullName(req.student) || '—');

    const subParts = [
        req.student?.student_id || 'No ID',
        CurriculogicRequestRef.format(req.id, req.created_at) || null,
        ordinal(req.student?.year_level) || 'Year not set',
        [termLabel(req.requested_term), req.requested_year].filter(Boolean).join(' ') || null,
        `submitted ${new Date(req.created_at).toLocaleDateString()}`,
    ].filter(Boolean);
    setText('adv-detail-sub', subParts.join(' · '));

    if (countEl) {
        countEl.textContent =
            `${items.length} subject${items.length === 1 ? '' : 's'} · ${units} units`;
        if (window.Overload?.pill(req)) countEl.insertAdjacentHTML('beforeend', ' ' + window.Overload.pill(req));
    }

    // The status line is on the left of a bar under the subjects, the print button on the right
    // (the same bar as on the Faculty request page).
    if (actionsEl) actionsEl.innerHTML = '';
    const footEl = $('adv-detail-foot');
    if (footEl) {
        const RS = window.CurriculogicRequestStatus;
        if (RS.finalApproved(req)) {
            footEl.innerHTML = `
                <p class="dim">
                    <i class="fa-solid fa-check" aria-hidden="true"></i>
                    Approved for enrollment. Print the enrollment form for the student to sign.
                    <small class="print-history" data-print-history></small>
                </p>
                <button class="btn-small" data-print-uc-form="${req.id}">
                    <i class="fa-solid fa-print" aria-hidden="true"></i>
                    Print enrollment form
                </button>`;
            window.EnrollmentForm?.showHistory(supabase, req.id, footEl.querySelector('[data-print-history]'));
        } else if (RS.sentBack(req)) {
            footEl.innerHTML = `
                <p class="dim">
                    <i class="fa-solid fa-arrow-rotate-left" aria-hidden="true"></i>
                    This plan was sent back earlier. It is closed; the student will submit a new one.
                </p>`;
        } else {
            footEl.innerHTML = '';
        }
    }

    // Read-only: the adviser's per-subject decisions are shown as they were made.
    const unlocks = await window.Unlocks?.load(supabase, req.student?.id, { term: req.requested_term, year: req.requested_year }) ?? [];
    const clashRows = await window.ClashAllow?.load(supabase, req.student?.id, { term: req.requested_term, year: req.requested_year }) ?? [];
    window.ClashAllow?.mark(items, clashRows);
    bodyEl.innerHTML = renderAdvisingTable(items, unlocks);
}

function renderAdvisingTable(items, unlocks = []) {
    const rows = items.map(item => {
        const o = item.offering;
        const time = (o?.start_time && o?.end_time)
            ? `${o.start_time.slice(0, 5)}–${o.end_time.slice(0, 5)}`
            : '';
        const sched = window.CurriculogicSectionMeetings.scheduleText(item, window.ScheduleConflicts.describeMeetings);

        let statusHtml;
        if (item.status === 'approved') {
            // The adviser's note for this subject, if they left one when approving it.
            statusHtml = `<span class="req-status is-approved">
                <i class="fa-solid fa-check" aria-hidden="true"></i> Approved
            </span>${item.remarks ? `<span class="dim" style="display:block;font-size:12px;margin-top:2px;">${escapeHtml(item.remarks)}</span>` : ''}`;
        } else if (item.status === 'rejected') {
            statusHtml = `<span class="req-status is-rejected" title="${escapeHtml(item.remarks || '')}">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i> Not approved
            </span>`;
        } else {
            statusHtml = `<span class="req-status">${escapeHtml(item.status)}</span>`;
        }

        return `
            <tr data-item-id="${item.id}">
                <td class="mono">${escapeHtml(item.subject?.code ?? '')}</td>
                <td>${escapeHtml(item.subject?.title ?? '')} ${window.Unlocks?.pill(unlocks, item.subject_id) ?? ''} ${window.ClashAllow?.pill(item) ?? ''}</td>
                <td class="num">${item.subject?.units != null
                    ? Number(item.subject.units).toFixed(1)
                    : '—'}</td>
                <td class="dim">${escapeHtml(sched)}</td>
                <td class="req-status-cell">${statusHtml}</td>
            </tr>`;
    }).join('');

    return `
        <div class="table-wrap">
            <table class="req-table">
                <thead>
                    <tr>
                        <th>Code</th>
                        <th>Descriptive title</th>
                        <th class="num">Units</th>
                        <th>Schedule</th>
                        <th class="req-status-col"></th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
}

async function loadAdvisingCount() {
    if (PREVIEW) {
        setText('stat-advising', '—', 'stat-value muted');
        setText('prof-stat-plans', '—');
        return;
    }
    if (!supabase) return;

    // Approved Subject Plans, not counting the old ones the Registrar sent back.
    // With one programme chosen, count only plans whose student is in it (an inner join on the student).
    let countQuery = supabase
        .from('request')
        .select('id', { count: 'exact', head: true })
        .in('status', ['approved', 'partially_approved'])
        .or('registrar_status.is.null,registrar_status.neq.rejected');
    const { count, error } = await countQuery;

    if (error) {
        console.warn('advising count failed:', error.message);
        setText('stat-advising', '—', 'stat-value muted');
        return;
    }

    ADVISING_COUNT = count ?? 0;
    setStat('stat-advising', ADVISING_COUNT, 'stat-value');
    setStat('prof-stat-plans', ADVISING_COUNT);
    renderDashboardSummary();

    // Nothing is waiting on the Registrar any more, so the sidebar carries no badge.
    const badge = $('nav-advising');
    if (badge) badge.hidden = true;
}

// The plans on the page of the list that is showing.
function advPageIds() {
    return [...document.querySelectorAll('#adv-queue [data-adv-pick]')].map(c => Number(c.dataset.advPick));
}
$('adv-queue')?.addEventListener('change', (e) => {
    const one = e.target.closest('[data-adv-pick]');
    if (one) {
        const id = Number(one.dataset.advPick);
        if (one.checked) ADV_PICK.add(id); else ADV_PICK.delete(id);
        return renderAdvisingList();
    }
    if (e.target.closest('[data-adv-pick-page]')) {
        const on = e.target.checked;
        advPageIds().forEach(id => (on ? ADV_PICK.add(id) : ADV_PICK.delete(id)));
        renderAdvisingList();
    }
});
$('adv-pick-clear')?.addEventListener('click', () => { ADV_PICK.clear(); renderAdvisingList(); });
$('adv-print-selected')?.addEventListener('click', async () => {
    if (!supabase || ADV_PICK.size === 0 || ADV_PICK.size > PRINT_MANY_MAX) return;
    if (typeof window.EnrollmentForm === 'undefined') return showMsg('adv-msg', 'Could not open the print view.');
    const result = await window.EnrollmentForm.printApprovedRequests(supabase, [...ADV_PICK], { programName });
    if (!result.ok) return showMsg('adv-msg', result.error);
    showMsg('adv-msg', result.skipped
        ? 'Opened ' + result.printed + ' forms. ' + result.skipped + ' could not be printed (no longer approved).'
        : 'Opened ' + result.printed + ' forms in one print window.', 'success');
});

$('view-advising')?.addEventListener('click', (e) => {
    // A tick box is not a click on the row: do not open the plan.
    if (e.target.closest('.pick-cell')) return;
    const ucFormBtn = e.target.closest('[data-print-uc-form]');
    if (ucFormBtn) return printUcForm(ucFormBtn.dataset.printUcForm);

    const viewCard = e.target.closest('[data-view-plan]');
    if (viewCard) {
        window.location.hash = `#advising/${viewCard.dataset.viewPlan}`;
        return;
    }
});

/* Reprints the university's own UC-Form 1A of an approved plan (enrollmentform.js). The loading and the form
   are shared with the faculty adviser: both print the same snapshot of what the adviser approved. */
async function printUcForm(requestId) {
    if (!supabase) return;
    // The list and the detail page each have their own message line.
    const msgBox = $('adv-sub-detail')?.hidden === false ? 'adv-detail-msg' : 'adv-msg';
    if (typeof window.EnrollmentForm === 'undefined') return showMsg(msgBox, 'Could not open the print view.');
    const result = await window.EnrollmentForm.printApprovedRequest(supabase, requestId, { programName });
    if (!result.ok) return showMsg(msgBox, result.error);
    // On the plan page, refresh "Printed N times" (the list's icon has no such line).
    window.EnrollmentForm.showHistory(supabase, requestId, document.querySelector('#adv-detail-foot [data-print-history]'));
}


/* ---------- academic term (db/141, shared/js/app/termcontrol.js): the Registrar's Office changes it ---------- */

function initTermCard() {
    const el = document.getElementById('term-root');
    if (!el || !window.TermControl) return;
    window.TermControl.mount(el, {
        client: PREVIEW ? null : supabase,
        canChange: true,
        onChange: (t) => {
            // The header was painted from the old term, and the page's cached term is out of date: reset both.
            const bar = document.getElementById('topbar-term');
            if (bar) bar.textContent = window.TermControl.label(t.term, t.year);
            if (!PREVIEW) window.CurriculogicTerm?.setClient(supabase);
            initEnrolCard(t);
        },
    }).then((state) => initEnrolCard(state?.term));
}

/* ---------- late enrolment (db/159, shared/js/enrolment/lateenrol.js): the Registrar's Office opens and closes it ---------- */

function initEnrolCard(term) {
    const el = document.getElementById('enrol-root');
    if (!el || !window.LateEnrol || PREVIEW || !supabase) return;
    window.LateEnrol.mountRegistrar(el, { client: supabase, term });
}


/* ---------- first-visit guide: the tour and the Getting started checklist (shared/js/app/onboarding.js) ---------- */

const ONBOARDING_STEPS = [
    { view: 'dashboard', target: null, title: 'Welcome to CurricuLogic', text: 'You are in the Registrar\'s Office. This one-minute tour shows where things are. You can take it again any time from the Getting started box.' },
    { view: 'dashboard', target: '#ob-card', title: 'Getting started', text: 'These steps tick themselves as the school is set up. Some belong to the Administrator or the Dean, and show who is expected to do them.' },
    { view: 'dashboard', target: '#term-card', title: 'Academic term', text: 'Your office sets the school term here. When you change it, every student, faculty member and the Department switch to it right away.' },
    { view: 'advising', target: '.side-nav a[data-view="advising"]', title: 'Approved Subject Plans', text: 'Plans the faculty adviser has approved. Nothing here needs a decision: look a plan up and reprint its enrollment form if a student needs another copy.' },
    { view: 'students', target: '.side-nav a[data-view="students"]', title: 'Students', text: 'Every registered student. Search by name or ID, then open a record to review and verify their grades.' },
    { view: 'prospectus', target: '.side-nav a[data-view="prospectus"]', title: 'Curriculum', text: 'The curriculum a student\'s record is checked against. Read-only: the Dean\'s office writes the curricula.' },
    { view: 'programs', target: '.side-nav a[data-view="programs"]', title: 'Programs', text: 'Add the colleges and degree programmes here. Yours is the office that owns this list. The Administrator then creates the accounts for each programme.' },
    { view: 'profile', target: '.side-nav a[data-view="profile"]', title: 'Profile', text: 'Your details and your photo.' },
    { view: 'dashboard', target: null, final: true, title: 'Congratulations, you\'re set!', text: 'Enjoy your work in the Registrar\'s Office! You can take the tour again any time from the Getting started box.', button: 'Get started' },
];

let ONBOARDING_FACTS = { published: 0, covered: 0, withDean: 0, deansReadable: true };
let ONBOARDING = null;

async function loadOnboardingFacts() {
    if (PREVIEW || !supabase) return { published: 1, covered: 1, withDean: 1, deansReadable: true };
    try {
        const [c, d] = await Promise.all([
            supabase.from('prospectus').select('id', { count: 'exact', head: true }).not('published_at', 'is', null),
            supabase.rpc('program_deans'),      // db/138: a programme and its Dean's name, only the Registrar's own programmes
        ]);
        const withDean = new Set((d.data ?? []).map(r => r.program_id));
        const covered = coveredProgramIds();
        return { published: c.count ?? 0, covered: covered.length, withDean: covered.filter(id => withDean.has(id)).length, deansReadable: !d.error };
    } catch { return ONBOARDING_FACTS; }
}

/* The checklist. Steps the Administrator or the Dean does are shown with who, until they are done. */
function onboardingItems() {
    const f = ONBOARDING_FACTS;
    return [
        { id: 'password', label: 'Choose your own password', done: true, go: '#profile' },
        { id: 'programs', label: 'Your colleges and programmes are added', done: f.covered > 0, go: '#programs' },
        { id: 'deans', label: 'Every programme has a Dean', done: f.deansReadable && f.covered > 0 && f.withDean === f.covered, go: '#programs', who: 'Administrator' },
        { id: 'curriculum', label: 'A curriculum is published', done: f.published > 0, go: '#prospectus', who: 'Dean' },
        { id: 'students', label: 'Students are registered', done: STUDENTS.length > 0 || (COUNTS?.approved ?? 0) > 0, go: '#students', who: 'Administrator' },
        { id: 'grades', label: 'Grades are on file for students', done: (COUNTS?.verified ?? 0) > 0, go: '#students' },
    ];
}

async function startOnboarding() {
    ONBOARDING_FACTS = await loadOnboardingFacts();
    ONBOARDING = window.Onboarding?.mount({
        role: 'registrar', userId: PREVIEW ? 'preview' : AUTH_UID, cardEl: document.getElementById('ob-card'),
        steps: ONBOARDING_STEPS, getItems: onboardingItems,
    });
    window.addEventListener('hashchange', async () => { ONBOARDING_FACTS = await loadOnboardingFacts(); ONBOARDING?.refresh(); });
}


/* boot */

/* The richer Profile tab: tasks, programmes, security, preferences, help (shared/js/app/staffprofile.js). It is drawn each time
   the Profile tab opens, from what this page already knows. */
let PROFILE_USER = null;
let PROFILE_EXTRA = null;
function startProfileExtras(user) {
    PROFILE_USER = user ?? { created_at: '2026-10-02T08:00:00Z', last_sign_in_at: new Date().toISOString() };    // the preview has no sign-in
    PROFILE_EXTRA = window.CurriculogicProfile?.mount({
        role: 'registrar', host: $('prof-extra'),
        getUser: () => PROFILE_USER,
        getProgrammes: () => { const P = window.CurriculogicPrograms; const list = coveredProgramIds().map(id => ({ code: P?.codeOf(id, ''), name: P?.nameOf(id, ''), college: P?.collegeOf(id, '') })).filter(p => p.code); return list.length || !PREVIEW ? list : [{ code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies' }]; },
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
        REGISTRAR = PREVIEW_REGISTRAR;
        REGISTRAR_ID = PREVIEW_REGISTRAR.id;
        document.body.classList.add('is-preview');
        renderProfile(REGISTRAR, PREVIEW_REGISTRAR.email);
        startProfileExtras(null);
        renderNotice(REGISTRAR);
        paintProgramField();
        await loadStudents();
        await loadAdvisingCount();
        route();
        initTermCard();
        await startOnboarding();
        return;
    }

    if (!supabase) {
        setText('greeting', 'Cannot reach the service');
        console.error('registrardashboard.js: Supabase client not created. Is config.js loaded?');
        return;
    }

    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { window.location.href = LOGIN_PAGE; return; }

    AUTH_UID = session.user.id;

    const { data: staff, error } = await supabase
        .from('registrar_staff')
        .select('id, user_id, first_name, last_name, employee_id, email, program_id, is_approved, must_change_password')
        .eq('user_id', AUTH_UID)
        .maybeSingle();

    if (error) {
        // A failed lookup is not proof this is the wrong kind of account;
        // do not bounce a real registrar because the network blinked.
        console.warn('registrar load failed:', error.message);
        setText('greeting', 'Could not load your account');
        return;
    }

    if (staff && staff.is_approved === false) {
        await supabase.auth.signOut();
        window.location.href = LOGIN_PAGE;
        return;
    }

    // A signed-in user with no registrar row (a student or faculty member
    // who edited the URL) has no business here. Send them back instead of
    // showing an empty shell. Not signed out: they are validly signed in,
    // just somewhere else.
    if (!staff) {
        window.location.href = LOGIN_PAGE;
        return;
    }

    REGISTRAR = staff;
    // reviewed_by / verified_by reference registrar_staff.id, not user_id.
    REGISTRAR_ID = staff?.id ?? null;

    renderProfile(staff, session.user.email);
    startProfileExtras(session.user);
    renderNotice(staff);
    window.CurriculogicForcePassword?.run(supabase, 'registrar');

    // Looked up, not typed: each student's line names their own degree.
    await window.CurriculogicPrograms?.load(supabase);
    await loadOwnPrograms();
    paintProgramField();
    loadPhoto();

    await loadStudents();
    await loadAdvisingCount();
    startAdvisingRefresh();
    route();
    initTermCard();
    await startOnboarding();
})();

})();