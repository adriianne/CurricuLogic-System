// studentdashboard.js
// Session guard, hash-routed views, read-only academic record.
//
// Eligibility stays empty until the prospectus is encoded. The academic
// record is read-only: grades arrive through the validated GradeFile
// upload performed by Department Staff, not student self-report.
// See db/013_enforce_erd_record_flow.sql.
//
// Requires config.js to be loaded first. In preview mode (?preview on
// localhost) also requires studentpreview.js loaded first — see the
// PREVIEW block below.

(function () {
'use strict';

const { SUPABASE_URL, SUPABASE_ANON_KEY, authStorageKey, authOptions } = window.CURRICULOGIC ?? {};

// Bucketed storage key (see config.js) -- keeps a student session in
// this tab from colliding with a different role signed in in another
// tab.
const supabase = (window.supabase && SUPABASE_URL && SUPABASE_ANON_KEY)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: authOptions ? authOptions(['university_student']) : { storageKey: authStorageKey?.(['university_student']) },
    })
    : null;

/* The term helper reads system_config with this signed-in client (db/052). */
window.CurriculogicTerm?.setClient(supabase);

const $ = (id) => document.getElementById(id);

const LOGIN_PAGE = '../auth/html/loginpage.html';

/* Session state, populated at boot. */
let AUTH_UID        = null;   // auth.users.id  == university_student.user_id
let STUDENT_ROW_ID  = null;   // university_student.id — the FK target
let STUDENT  = null;
let RECORDS  = [];
let PREVIEW  = false;

/* Knowledge base and the engine's verdict, loaded once per session. */
let KB     = null;
let RESULT = null;

/* The student's own preferences (time of day, load). They never change what
   the engine says a student MAY take; shared/engine/preferences.js applies
   them on top, as a visible step, to pick sections and trim the load. */
let PREFS        = { timeOfDay: null, load: null };
let PREF_STORAGE = 'browser';   // 'account' once student_preference is reachable

/* Set students curriculum to default prospectus if not set */
let ACTIVE_PROSPECTUS_ID = null;
let ACTIVE_PROSPECTUS_YEAR = null;   // its effective year, for the "not started yet" rule

/* The term the recommendation is for. These are fallback defaults only
   -- loadCurrentTermYear() below overwrites both from the new
   system_config table (shared/js/app/systemconfig.js) before either is
   ever read, so the topbar and this file can no longer drift out of
   sync with each other or with the actual scheduled term. */
let CURRENT_TERM   = 1;
let CURRENT_YEAR   = 2023;
const MAX_UNITS    = 24;   // only while no curriculum is loaded

/* The unit limit comes from the student's curriculum: its heaviest regular semester. */
function unitLimits() {
    return { maxUnits: (CurricuLogicEngine.curriculumLimits(KB?.subjects).maxUnits ?? MAX_UNITS) + OVERLOAD_EXTRA };
}

/* Unit overload (db/147, shared/js/enrolment/overload.js). The extra units the Dean approved for this student this term: they raise the
   limit for the plan page, and the server checks (submit-advising-request, assess-student) read the same approval. */
let OVERLOAD_EXTRA = 0;
let OVERLOAD_UI = null;
/* This term's request: where it stands and which subjects it named. The plan list labels those subjects, and an approval ticks them once. */
let OVERLOAD_STATE = { kind: 'none', ids: new Set(), id: null };
function overloadChip(subjectId) {
    if (!OVERLOAD_STATE.ids.has(subjectId)) return '';
    if (OVERLOAD_STATE.kind === 'approved') return '<span class="pg-chip ok" title="The Dean approved extra units for this subject">Overload approved</span>';
    if (OVERLOAD_STATE.kind === 'pending') return '<span class="pg-chip info" title="Waiting for the Dean">Overload requested</span>';
    return '';
}
/* The first time an approval is seen on this device, the subjects it named are ticked in the plan (those that are still open to the student).
   It happens once per approval, so a subject the student unticks later stays unticked. */
function tickOverloadSubjects() {
    const o = OVERLOAD_STATE;
    if (o.kind !== 'approved' || !o.id || !RESULT) return;
    const key = 'curriculogic.student.overload.ticked.' + o.id;
    try { if (window.localStorage.getItem(key)) return; } catch (e) { /* private window: tick again next time */ }
    try {
        for (const e of pickerCandidates()) if (o.ids.has(e.subject.id)) SELECTED_SUBJECT_IDS.add(e.subject.id);
    } catch (e) { return; }
    try { window.localStorage.setItem(key, '1'); } catch (e) { /* fine */ }
}

/* Reads the live term/year once, at boot, before loadKB() or
   submitAdvisingRequest() ever consult CURRENT_TERM/CURRENT_YEAR.
   Falls back to the defaults above (rather than leaving them
   undefined) if systemconfig.js did not load or the query failed --
   an advising request should still be submittable, just possibly
   against a stale term, rather than crashing outright. */
async function loadCurrentTermYear() {
    const cfg = await window.CurriculogicTerm?.load?.();
    if (cfg?.term && cfg?.year) {
        CURRENT_TERM = cfg.term;
        CURRENT_YEAR = cfg.year;
    } else {
        console.warn('studentdashboard.js: could not load system_config, using fallback term/year.');
    }
}


/* preview mode (development only) */

const PREVIEW_HOSTS = ['localhost', '127.0.0.1', ''];

/* Fixture data lives in studentpreview.js (window.CL_PREVIEW) — real
   subject/rule ids from the live prospectus, built specifically so the
   engine has something to match against. This used to be a second,
   separate set of fixtures defined here with fake codes ("IT 111",
   "MATH 101") that do not exist in the actual subject table, which meant
   every assessment matched nothing. Read from CL_PREVIEW instead of
   duplicating it. */
const PREVIEW_STATES = {
    ready: window.CL_PREVIEW ? window.CL_PREVIEW.STUDENT : null,
    unverified: window.CL_PREVIEW
        ? { ...window.CL_PREVIEW.STUDENT, record_verified: false }
        : null,
    orphan: null,
};

const PREVIEW_EMAIL = window.CL_PREVIEW?.EMAIL ?? 'preview@example.com';

function previewStudent() {
    if (!PREVIEW_HOSTS.includes(window.location.hostname)) return undefined;
    const params = new URLSearchParams(window.location.search);
    if (!params.has('preview')) return undefined;
    const key = params.get('preview');
    return key in PREVIEW_STATES ? PREVIEW_STATES[key] : PREVIEW_STATES.ready;
}


/* view routing */

const VIEWS = {
    dashboard:   'Dashboard',
    prospectus:  'My prospectus',
    record:      'Academic record',
    plan:        'Build your plan',
    myrequests:  'My requests',
    'ask-ai':    'Ask AI',
    profile:     'Profile',
};

const shell = $('shell');

function currentView() {
    const hash = window.location.hash.replace('#', '');
    return hash in VIEWS ? hash : 'dashboard';
}

function showView(name) {
    Object.keys(VIEWS).forEach((key) => {
        const section = $(`view-${key}`);
        if (section) section.hidden = key !== name;
    });

    document.querySelectorAll('.side-nav a').forEach((link) => {
        link.classList.toggle('active', link.dataset.view === name);
    });

    const title = $('topbar-title');
    if (title) title.textContent = VIEWS[name];

    // The chat list lives in the menu, and only the Ask AI page uses it. The menu's own
    // links stop growing so the list can take the room that is left.
    const sideChats = $('side-chats');
    if (sideChats) sideChats.hidden = name !== 'ask-ai';
    document.querySelector('.sidebar')?.classList.toggle('has-chats', name === 'ask-ai');

    // Close the mobile drawer on navigation, or the new view is hidden
    // behind it on small screens.
    shell?.classList.remove('nav-open');

    // Views that fetch on first visit rather than at boot.
    if (name === 'prospectus')  loadProspectus();
    if (name === 'record')      loadRecords();
    if (name === 'ask-ai')      initChatIfNeeded();
    if (name === 'plan')        { initOverloadCard(); loadRequestPicker(); }
    if (name === 'myrequests')  loadRequestHistory();
    if (name === 'profile')     renderProfileExtras();
}

function route() {
    showView(currentView());
}

window.addEventListener('hashchange', route);


/* mobile nav */

$('menu-toggle')?.addEventListener('click', () => shell.classList.toggle('nav-open'));
$('scrim')?.addEventListener('click', () => shell.classList.remove('nav-open'));

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') shell?.classList.remove('nav-open');
});


/* logout */

$('logout')?.addEventListener('click', async () => {
    if (supabase) await supabase.auth.signOut();
    sessionStorage.clear();
    window.location.href = LOGIN_PAGE;
});


/* helpers */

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

function ordinal(n) {
    const map = { 1: '1st Year', 2: '2nd Year', 3: '3rd Year', 4: '4th Year', 5: '5th Year' };
    return map[n] || null;
}

function termLabel(t) {
    return { 1: '1st Sem', 2: '2nd Sem', 3: 'Summer' }[t] || '—';
}

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

/* Message box helper, same shape as the one on the staff dashboards.
   An empty text means "clear the message" — do not apply a status
   class, or the box renders as a colored bar with no content. */
function showMsg(id, text, type = 'error') {
    const box = $(id);
    if (!box) return;
    box.textContent = text;
    box.className = text ? 'msg ' + type : 'msg';
}

/* The student's degree, looked up from their program_id. A student with no
   programme set reads "—", never somebody else's degree. Preview has no
   database, so it shows the sample programme its fixtures describe. */
const PREVIEW_PROGRAM = 'BS Information Technology';

function programName(student) {
    return window.CurriculogicPrograms?.nameOf(student?.program_id, PREVIEW ? PREVIEW_PROGRAM : '—')
        ?? '—';
}

function programCode(student) {
    return window.CurriculogicPrograms?.codeOf(student?.program_id, PREVIEW ? 'BSIT' : '')
        ?? '';
}

/* profile + dashboard render */

function renderProfile(student, authEmail) {
    const first = student?.first_name || '';
    const last  = student?.last_name  || '';
    const full  = [first, last].filter(Boolean).join(' ');
    const email = student?.email || authEmail || '—';

    PHOTO_INITIALS = initials(first, last, email);
    $('avatar').textContent    = PHOTO_INITIALS;
    $('user-name').textContent = full || email;
    $('user-sub').textContent  = student?.student_id || '';

    $('greeting').textContent = first ? `Welcome back, ${first}` : 'Welcome back';

    setText('d-name',  full || '—');
    setText('d-sid',   student?.student_id || 'Not yet assigned', 'mono');
    setText('d-email', email, 'mono');
    setText('d-year',  ordinal(student?.year_level) || 'Pending verification');
    setText('d-program', programName(student));
    setText('pros-program', programName(student));

    $('d-status').innerHTML = student?.is_approved
        ? '<span class="pill ok"><i class="fa-solid fa-check"></i> Approved</span>'
        : '<span class="pill waiting"><i class="fa-solid fa-clock"></i> Awaiting approval</span>';

    $('d-verified').innerHTML = student?.record_verified
        ? '<span class="pill ok"><i class="fa-solid fa-check"></i> Verified</span>'
        : '<span class="pill waiting"><i class="fa-solid fa-clock"></i> Waiting for grades</span>';

    // Profile header: the same facts again, given a face.
    setText('prof-avatar', PHOTO_INITIALS);
    setText('prof-name', full || email);
    setText('prof-sub', [student?.student_id, programName(student), ordinal(student?.year_level)]
        .filter(Boolean).join(' · '));
}

/* Profile photo. Stored privately per account (db/064); everything the page
   needs is in shared/js/app/profilephoto.js. Preview has no storage, so a picture
   chosen there is only held in memory until the page is closed. */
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

$('photo-file')?.addEventListener('change', async (e) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';                      // choosing the same file again must still fire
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

/* The parts of Profile that need data beyond the student row: progress
   from the assessment already computed at boot, and the curriculum
   version's academic year (one small query, cached). Runs each time the
   view opens, so it reflects a plan approved since the page loaded. */
let CURRICULUM_LABEL = null;

async function renderProfileExtras() {
    renderProfileProgress();

    if (CURRICULUM_LABEL === null) {
        CURRICULUM_LABEL = '—';
        const pid = effectiveProspectusId(STUDENT);
        if (!PREVIEW && supabase && pid) {
            const { data } = await supabase
                .from('prospectus')
                .select('academic_year')
                .eq('id', pid)
                .maybeSingle();
            if (data?.academic_year) {
                const code = programCode(STUDENT);
                CURRICULUM_LABEL =
                    `${code ? code + ' prospectus' : 'Prospectus'}, AY ${data.academic_year}–${data.academic_year + 1}`;
            }
        } else if (PREVIEW) {
            CURRICULUM_LABEL = `${programCode(STUDENT)} prospectus, AY 2023–2024`;
        }
    }
    PROFILE_EXTRA?.render();       // the curriculum is known now: draw the "Your programme" card
}

function renderProfileProgress() {
    const box = $('prof-progress');
    const note = $('prof-progress-note');
    if (!box) return;

    if (!RESULT) {
        if (note) note.textContent = '';
        box.innerHTML = `<p class="dim">Your progress will appear here once your
            grades are on file.</p>`;
        return;
    }

    const earned = Number(RESULT.facts.unitsEarned) || 0;
    const total  = Number(RESULT.totalUnits) || 0;
    const pct    = total > 0 ? Math.min(100, Math.round((earned / total) * 100)) : 0;

    if (note) note.textContent = `${pct}% complete`;

    // Counts come straight from the assessment: nothing here is a second
    // opinion on what the dashboard already says.
    const stat = (n, label) => `
        <div class="prof-stat"><strong>${n}</strong><span>${label}</span></div>`;

    box.innerHTML = `
        <div class="prof-bar-head">
            <span><strong>${earned}</strong> of ${total} units earned</span>
        </div>
        <div class="unit-meter" role="img" aria-label="${pct} percent of units earned">
            <div class="unit-meter-fill" style="width:${pct}%"></div>
        </div>
        <div class="prof-stats">
            ${stat(RESULT.facts.passedCount, 'Subjects passed')}
            ${stat(RESULT.inProgress.length, 'In progress')}
            ${stat(RESULT.eligible.length, 'Open to you now')}
            ${stat(RESULT.locked.length, 'Still locked')}
        </div>`;
}

/* Password change. Same steps as the Faculty and Registrar pages —
   re-authenticate with the current password (which also catches a
   mistyped one), then updateUser() — but inline on the page rather than
   in a modal. Unlike theirs it does not clear must_change_password:
   students have no UPDATE permission on their own row, so that write
   would fail; the flag is not read anywhere on this dashboard. */
$('prof-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();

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

    const email = STUDENT?.email;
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

/* The prospectus to assess this student against. Their own if it was
   set at registration (a returnee stays on their original curriculum),
   otherwise whatever is currently active. Returns null only when
   neither exists — a fresh system with no versions at all. */
function effectiveProspectusId(student) {
    return student?.prospectus_id ?? ACTIVE_PROSPECTUS_ID;
}

function renderNotice(student) {
    const box = $('status-notice');
    if (!box) return;

    if (!student) {
        box.innerHTML = `
            <div class="notice pending">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <div>
                    <strong>No student record found</strong>
                    Your sign-in worked, but no student record is linked to this account.
                    Please contact the Office of the Registrar.
                </div>
            </div>`;
        return;
    }

    if (!student.record_verified) {
        box.innerHTML = `
            <div class="notice pending">
                <i class="fa-solid fa-clock" aria-hidden="true"></i>
                <div>
                    <strong>No grades on file yet</strong>
                    Subject eligibility cannot be computed until your subject history is
                    uploaded by your department. It starts as soon as your grades are in.
                </div>
            </div>`;
        return;
    }

    box.innerHTML = '';
}

/* Counts derived from the academic record. These are real numbers even
   with no curriculum encoded — completed subjects and units earned do not
   depend on the knowledge base. Eligible and locked do, and stay dashed. */
function renderStats() {
    const passed = RECORDS.filter(r => r.status === 'PASSED');
    const units  = passed.reduce((sum, r) => sum + Number(r.units || 0), 0);

    setText('stat-done',  String(passed.length), 'stat-value');
    setText('stat-units', String(units),         'stat-value');

    const hint = $('stat-eligible-hint');

    if (!RESULT) {
        setText('stat-eligible', '—', 'stat-value muted');
        setText('stat-locked',   '—', 'stat-value muted');
        if (hint) hint.textContent = 'Awaiting curriculum data';
        return;
    }

    setText('stat-eligible', String(RESULT.eligible.length), 'stat-value');
    setText('stat-locked',   String(RESULT.locked.length),   'stat-value');
    if (hint) hint.textContent = `${(personalised()?.recommended ?? RESULT.recommended).length} suggested this term`;
}

/* assess() output -> the grid's status map.
   A failed subject that is eligible again is a retake, not merely
   available — the distinction is what a student most needs to see. */
function statusMap(result, records) {
    const map = new Map();
    if (!result) return map;

    const graded = new Map();
    for (const r of records) {
        if (r.status === 'PASSED' && r.subject_id) graded.set(r.subject_id, r.grade);
    }

    for (const s of result.completed) {
        // An elective slot filled by a catalogue subject: say which one.
        map.set(s.id, s.filledBy
            ? { state: 'passed', detail: `Filled by ${s.filledBy.code}`,
                filledBy: { code: s.filledBy.code, title: s.filledBy.title } }
            : { state: 'passed', detail: graded.get(s.id) ? `Grade ${graded.get(s.id)}` : 'Passed' });
    }
    for (const s of result.inProgress) map.set(s.id, { state: 'enrolled', detail: 'Currently enrolled' });

    for (const e of result.eligible) {
        map.set(e.subject.id, {
            state: e.retake ? 'retake' : 'eligible',
            detail: e.retake ? 'Previously failed. Retake available.' : 'All requirements met.',
        });
    }

    for (const l of result.locked) {
        map.set(l.subject.id, {
            state: 'blocked',
            detail: l.unmet.map(u => u.detail).join(' '),
        });
    }

    // A subject already in a live request is no longer just "Can take".
    // Only eligible/retake rows are overridden: passed, enrolled and
    // locked subjects keep the status the engine gave them.
    for (const [id, lock] of SUBJECT_LOCKS.locked) {
        const cur = map.get(id);
        if (!cur || (cur.state !== 'eligible' && cur.state !== 'retake')) continue;
        map.set(id, {
            state: lock.itemStatus === 'approved' ? 'approved' : 'pending',
            detail: requestChipFor(id)?.label ?? 'In a request',
        });
    }

    return map;
}

/* eligibility */

async function loadKnowledgeBase(student) {
    if (KB) return KB;

    if (PREVIEW) {
        // The old preview branch returned an empty KB unconditionally,
        // which meant the engine always had zero subjects and zero rules
        // to reason over — every "if-then" check matched nothing. Use the
        // real fixture from studentpreview.js instead.
        KB = window.CL_PREVIEW?.KB ?? { subjects: [], rules: [], offerings: [] };
        return KB;
    }

    if (!supabase) return;

    const [subs, rules, offerings] = await Promise.all([
        supabase.from('subject')
            .select('id, code, title, units, year_level, term, is_elective, elective_type, is_active')
            .eq('prospectus_id', effectiveProspectusId(student)),
        supabase.from('prerequisite')
            .select('subject_id, prerequisite_subject_id, requirement_type, rule_type, rule_group, threshold_value'),
        supabase.from('subject_offering')
            .select('id, subject_id, section, meeting_type, schedule_days, start_time, end_time, room, edp_code')
            .eq('academic_year', CURRENT_YEAR)
            .eq('term', CURRENT_TERM)
            // a section the Department closed is not offered
            .eq('is_open', true),
    ]);

    console.log('[kb] prospectus', student.prospectus_id,
                'subjects', subs.data?.length, subs.error?.message,
                'rules', rules.data?.length, rules.error?.message,
                'offerings', offerings.data?.length, offerings.error?.message);

    if (subs.error)  console.warn('subject load failed:', subs.error.message);
    if (rules.error) console.warn('rule load failed:', rules.error.message);

    // A section this student reported full (EDP office result) is not offered to them again.
    let offeringRows = offerings.data ?? [];
    if (window.EdpResult) {
        const reported = await supabase.from('request_item').select('offering_id')
            .eq('edp_result', 'rejected').eq('edp_reason', 'full').not('offering_id', 'is', null);
        if (!reported.error) {
            offeringRows = window.EdpResult.dropByOfferingIds(offeringRows, (reported.data ?? []).map(x => x.offering_id));
        }
    }

    KB = {
        subjects:  subs.data  ?? [],
        rules:     rules.data ?? [],
        /* An empty offering table means nothing has been scheduled yet.
           Treating that as "nothing is available" would show a student an
           empty recommendation for a reason they cannot see, so the engine
           is told to ignore availability until a schedule exists. */
        offerings: offeringRows,
    };

    return KB;
}

async function runAssessment(student) {
    if (!student || !student.record_verified) return null;

    // Preview is fully self-contained — loadKnowledgeBase() ignores the
    // prospectus id entirely and returns the CL_PREVIEW fixture — so it
    // should not bail just because the mock student has no real
    // prospectus_id and no live "active prospectus" was fetched.
    if (!PREVIEW) {
        const pid = effectiveProspectusId(student);
        if (!pid) {
            console.warn('no prospectus available — cannot assess');
            return null;
        }
    }

    // A curriculum that takes effect in a later year is not assessed for a student with no
    // curriculum of their own or no record yet. The server functions apply the same rule.
    if (!PREVIEW && supabase) {
        let curriculumYear = ACTIVE_PROSPECTUS_YEAR;
        if (student.prospectus_id != null) {
            const { data } = await supabase.from('prospectus')
                .select('academic_year').eq('id', student.prospectus_id).maybeSingle();
            curriculumYear = data?.academic_year ?? null;
        }
        if (window.CurriculogicCurriculumStart.notStarted({
            curriculumYear, currentYear: CURRENT_YEAR,
            ownProspectus: student.prospectus_id != null,
            recordCount: RECORDS.length,
        })) {
            const box = $('status-notice');
            if (box) box.innerHTML = `
                <div class="notice pending">
                    <i class="fa-solid fa-clock" aria-hidden="true"></i>
                    <div>
                        <strong>Your curriculum has not started yet</strong>
                        ${escapeHtml(window.CurriculogicCurriculumStart.message(curriculumYear))}
                    </div>
                </div>`;
            return null;
        }
    }

    const kb = await loadKnowledgeBase(student);

    // Subjects the Dean force-unlocked for this student this term (db/135).
    const unlocks = PREVIEW ? [] : await window.Unlocks?.load(supabase, STUDENT_ROW_ID, { term: CURRENT_TERM, year: CURRENT_YEAR }) ?? [];

    return CurricuLogicEngine.assess(
        { id: STUDENT_ROW_ID, year_level: student.year_level },
        RECORDS,
        kb,
        { ...CurricuLogicEngine.withExtraUnits(CurricuLogicEngine.curriculumLimits(kb.subjects), OVERLOAD_EXTRA), term: CURRENT_TERM, respectOfferings: kb.offerings.length > 0,
          unlocked: unlocks.map(u => u.subject_id) },
    );
}

/* ---- preferences ---- */

const prefKey = () => `cl-pref-${STUDENT_ROW_ID ?? 'guest'}`;

function readLocalPrefs() {
    try {
        const raw = JSON.parse(localStorage.getItem(prefKey()) || 'null');
        return window.CurricuLogicPreferences.clean(raw);
    } catch { return window.CurricuLogicPreferences.clean(null); }
}

function writeLocalPrefs() {
    try { localStorage.setItem(prefKey(), JSON.stringify(PREFS)); } catch { /* private mode */ }
}

/* Account storage (db/037) when it exists, this browser otherwise. Either
   way the page works; the bar says which one it is. */
async function loadPreferences() {
    PREFS = readLocalPrefs();
    if (!supabase || !STUDENT_ROW_ID || PREVIEW) return;

    // "compact" (fewest gaps, db/081) comes with the rest; before that column exists the two
    // older ones are read on their own, so the saved choices still load.
    let { data, error } = await supabase
        .from('student_preference')
        .select('time_of_day, load, compact')
        .eq('student_id', STUDENT_ROW_ID)
        .maybeSingle();
    if (error) {
        ({ data, error } = await supabase
            .from('student_preference')
            .select('time_of_day, load')
            .eq('student_id', STUDENT_ROW_ID)
            .maybeSingle());
    }

    if (error) {
        console.warn('preferences: account storage unavailable, using this browser:', error.message);
        PREF_STORAGE = 'browser';
        return;
    }
    PREF_STORAGE = 'account';
    if (data) {
        PREFS = window.CurricuLogicPreferences.clean({ timeOfDay: data.time_of_day, load: data.load, compact: data.compact === true });
        writeLocalPrefs();
    }
}

async function savePreferences() {
    writeLocalPrefs();
    if (PREF_STORAGE !== 'account' || !supabase || !STUDENT_ROW_ID) return;

    const row = {
        student_id:  STUDENT_ROW_ID,
        time_of_day: PREFS.timeOfDay,
        load:        PREFS.load,
        updated_at:  new Date().toISOString(),
    };
    let { error } = await supabase.from('student_preference')
        .upsert({ ...row, compact: PREFS.compact === true }, { onConflict: 'student_id' });
    if (error) {
        // Before db/081 there is no "compact" column: save the two older choices as before.
        ({ error } = await supabase.from('student_preference').upsert(row, { onConflict: 'student_id' }));
    }

    if (error) {
        console.warn('preferences: could not save to the account, kept in this browser:', error.message);
        PREF_STORAGE = 'browser';
    }
}

/* The engine's verdict with the student's preferences applied. Falls back
   to the plain verdict if the preference module is not there. */
function personalised() {
    if (!RESULT) return RESULT;
    return window.CurricuLogicPreferences
        ? window.CurricuLogicPreferences.apply(RESULT, PREFS)
        : RESULT;
}

/* Whether "See details" under the preference summary is open. It survives the
   re-render that every preference pick causes. */
let PREF_DETAILS_OPEN = false;

/* The short version of what the preferences did to the suggested load. The
   engine's own one-line-per-subject notes still go to Cura, unchanged. */
function prefNoteHtml(plan) {
    const P = window.CurricuLogicPreferences;
    const s = P?.summarize ? P.summarize(plan) : null;
    if (!s) return '';
    const hasAny = s.headline || s.leftOut || s.freeTime || s.loadNotes.length;
    if (!hasAny) return '';

    return `
        <div class="pref-note">
            ${s.headline ? `<p><strong>${escapeHtml(s.headline)}</strong>${s.body ? ` ${escapeHtml(s.body)}` : ''}</p>` : ''}
            ${s.leftOut ? `<p>${escapeHtml(s.leftOut)}</p>` : ''}
            ${s.freeTime ? `<p>${escapeHtml(s.freeTime)}</p>` : ''}
            ${s.loadNotes.map(n => `<p>${escapeHtml(n)}</p>`).join('')}
            ${s.details.length ? `
            <button type="button" class="why-toggle ${PREF_DETAILS_OPEN ? 'is-open' : ''}" id="pref-details-toggle"
                    aria-expanded="${PREF_DETAILS_OPEN}" aria-controls="pref-details">
                <i class="fa-solid fa-chevron-right" aria-hidden="true"></i> See details
            </button>
            <ul class="pref-notes" id="pref-details" ${PREF_DETAILS_OPEN ? '' : 'hidden'}>
                ${s.details.map(d => `<li>${escapeHtml(d)}</li>`).join('')}
            </ul>` : ''}
        </div>`;
}

function renderPrefBar(plan) {
    const bar = $('pref-bar');
    if (!bar) return;
    bar.hidden = false;

    const cap = Number(RESULT.maxUnits) || 24;
    const L = window.CurricuLogicPreferences.LOAD_UNITS;
    const pressed = (kind, value) => kind === 'compact'
        ? (PREFS.compact ? 'on' : '') === value
        : (PREFS[kind] ?? (kind === 'load' ? 'full' : '')) === value;
    const choice = (kind, value, label) => `
        <button type="button" class="pref-choice" data-pref="${kind}" data-value="${value}"
                aria-pressed="${pressed(kind, value)}">${label}</button>`;

    bar.innerHTML = `
        <div class="pref-row">
            <span class="pref-label">Class time</span>
            <div class="pref-choices" role="group" aria-label="Preferred class time">
                ${choice('timeOfDay', '', 'Any time')}
                ${choice('timeOfDay', 'morning', 'Morning')}
                ${choice('timeOfDay', 'afternoon', 'Afternoon')}
                ${choice('timeOfDay', 'evening', 'Evening')}
            </div>
        </div>
        <div class="pref-row">
            <span class="pref-label">Load</span>
            <div class="pref-choices" role="group" aria-label="Preferred load">
                ${choice('load', 'full', `Full · up to ${cap} units`)}
                ${choice('load', 'regular', `Regular · up to ${Math.min(cap, L.regular)}`)}
                ${choice('load', 'light', `Light · up to ${Math.min(cap, L.light)}`)}
            </div>
        </div>
        <div class="pref-row">
            <span class="pref-label">Free time</span>
            <div class="pref-choices" role="group" aria-label="Free time between classes">
                ${choice('compact', '', 'Any')}
                ${choice('compact', 'on', 'Fewest gaps')}
            </div>
        </div>
        ${prefNoteHtml(plan)}
        <span class="pref-hint">
            Preferences only choose between sections and how much to take.
            They never unlock a subject you are not eligible for.
            ${PREF_STORAGE === 'account' ? 'Saved to your account.' : 'Saved on this device only.'}
        </span>`;

    $('pref-details-toggle')?.addEventListener('click', (e) => {
        PREF_DETAILS_OPEN = !PREF_DETAILS_OPEN;
        e.currentTarget.classList.toggle('is-open', PREF_DETAILS_OPEN);
        e.currentTarget.setAttribute('aria-expanded', String(PREF_DETAILS_OPEN));
        $('pref-details').hidden = !PREF_DETAILS_OPEN;
    });

    bar.querySelectorAll('[data-pref]').forEach(b => b.addEventListener('click', async () => {
        const kind = b.dataset.pref;
        PREFS = kind === 'compact'
            ? { ...PREFS, compact: b.dataset.value === 'on' }
            : { ...PREFS, [kind]: b.dataset.value === '' ? null : b.dataset.value };
        await savePreferences();
        renderEligibility(STUDENT);

        // If Cura is already open, give it the new picture (keeping the
        // conversation) so its next answer matches what the page now shows.
        if (chatInitialized) {
            const summary = summarizeForExplanation(personalised(), STUDENT?.first_name, { inRequestIds: [...SUBJECT_LOCKS.locked.keys()] });
            window.EligibilityChat?.updateSummary(summary);
            CHAT_SUMMARY = summary;
            renderChatContext(summary);
            showChatFollowUps(null);     // the questions follow the new picture too
        }
    }));
}

function renderEligibility(student) {
    const body = $('elig-body');
    const note = $('elig-note');
    const laterCard = $('elig-later-card');
    const prefBar = $('pref-bar');
    if (!body) return;
    if (laterCard) laterCard.hidden = true;
    if (prefBar) prefBar.hidden = true;

    if (!student || !student.record_verified) {
        if (note) note.textContent = '';
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-hourglass-half" aria-hidden="true"></i>
                <h3>Nothing to show yet</h3>
                <p>
                    Once your grades are on file, this
                    panel will list what you can take and the specific requirement
                    behind anything you cannot.
                </p>
            </div>`;
        return;
    }

    if (!RESULT) {
        if (note) note.textContent = 'Awaiting curriculum data';
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-diagram-project" aria-hidden="true"></i>
                <h3>Curriculum not yet available</h3>
                <p>
                    The prospectus has not been published yet. Subject eligibility
                    will appear here once it is.
                </p>
            </div>`;
        return;
    }

    const plan = personalised();
    const { recommended, recommendedUnits, maxUnits } = plan;
    const { eligible, locked } = RESULT;
    const alsoEligible = eligible.filter(e => !recommended.some(r => r.subject.id === e.subject.id));

    if (note) note.textContent = `${recommendedUnits} of ${maxUnits} units`;

    if (window.CurricuLogicPreferences) renderPrefBar(plan);
    body.innerHTML = renderRecommended(recommended, recommendedUnits, maxUnits);

    // What is not for this term lives in its own card below, folded.
    const later = $('elig-later');
    if (later && laterCard) {
        later.innerHTML = renderAlsoEligible(alsoEligible) + renderLocked(locked);
        laterCard.hidden = !later.innerHTML.trim();
        bindWhyToggles(later);

        later.querySelector('[data-show-all]')?.addEventListener('click', (e) => {
            later.querySelectorAll('.lock-row.is-extra').forEach(r => { r.hidden = false; });
            e.currentTarget.remove();
        });
    }
}

/* Where a subject already sitting in a request stands, in the student's
   words. Null when it is not in a live request. */
function requestChipFor(subjectId) {
    const lock = SUBJECT_LOCKS.locked.get(subjectId);
    if (!lock) return null;

    // The adviser's approval is final (shared/js/enrolment/requeststatus.js).
    if (lock.itemStatus === 'approved') {
        return { chip: 'ok', label: 'Approved for enrollment' };
    }
    return { chip: 'open', label: 'In review with your adviser' };
}

/* One line of schedule for a suggested-load row: the first section, and a
   count if there are others. The plan builder is where a section is chosen. */
function scheduleLine(sections) {
    const groups = groupSections(sections);
    if (!groups.length) return '';
    const more = groups.length > 1
        ? ` · +${groups.length - 1} more section${groups.length > 2 ? 's' : ''}`
        : '';
    return fmtSection(groups[0]) + more;
}

function termRow(e) {
    const inRequest = requestChipFor(e.subject.id);
    const chip = inRequest
        ? `<span class="pg-chip ${inRequest.chip}">${escapeHtml(inRequest.label)}</span>`
        : (e.override ? '<span class="pg-chip open unlock-pill">Unlocked by Dean</span>'
            : e.retake ? '<span class="pg-chip danger">Retake</span>' : '');
    // With a preference applied the section shown is the one it picked, and
    // the reason is stated; otherwise the first section, as before.
    const chosen = e.chosenSection
        ? fmtSection({ section: e.chosenSection.section, meetings: e.chosenSection.meetings })
        : '';
    const extraSections = e.chosenSection
        ? Math.max(0, groupSections(e.sections).length - 1)
        : 0;
    const when = chosen
        ? chosen + (extraSections ? ` · +${extraSections} more section${extraSections > 1 ? 's' : ''}` : '')
        : scheduleLine(e.sections);
    const prefReason = (PREFS.timeOfDay && e.preferenceReason) ? e.preferenceReason : '';
    // An open elective slot lists what it can be filled with.
    const opts = e.slotOptions ?? [];
    const optionsLine = opts.length
        ? `Options: ${opts.slice(0, 4).map(o => o.code).join(', ')}${opts.length > 4 ? ` +${opts.length - 4} more` : ''}`
        : '';
    // Recommended from the curriculum because nothing in this semester has
    // been scheduled yet: say so rather than imply a section exists.
    const pending = e.scheduleState === 'pending' && !when;

    return `
        <article class="term-row">
            <span class="term-code mono">${escapeHtml(e.subject.code)}</span>
            <div class="term-main">
                <span class="term-title">${escapeHtml(e.subject.title)}</span>
                <span class="term-why">${escapeHtml(e.reason)}</span>
                ${when ? `<span class="term-when"><i class="fa-regular fa-clock" aria-hidden="true"></i> ${escapeHtml(when)}</span>` : ''}
                ${pending ? `<span class="term-when"><i class="fa-regular fa-clock" aria-hidden="true"></i> Schedule not published yet</span>` : ''}
                ${prefReason && !pending ? `<span class="term-pref">${escapeHtml(prefReason)}</span>` : ''}
                ${optionsLine ? `<span class="term-pref">${escapeHtml(optionsLine)}</span>` : ''}
            </div>
            <div class="term-side">
                <span class="term-units">${escapeHtml(e.subject.units)} units</span>
                ${chip}
            </div>
        </article>`;
}

function renderRecommended(list, units, maxUnits) {
    if (list.length === 0) {
        return `
            <div class="empty">
                <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
                <h3>Nothing to recommend</h3>
                <p>
                    There is no subject you can take right now. Anything still
                    outstanding is listed under Later in your degree.
                </p>
            </div>`;
    }

    // Subjects already in a request are part of the plan, not something
    // left to decide, so the load is split: units already in the plan, and
    // units still to plan. Counting them all as "suggested" made a plan
    // that was already approved look like unfinished work.
    const inPlan       = list.filter(e => requestChipFor(e.subject.id));
    const plannedUnits = inPlan.reduce((t, e) => t + (Number(e.subject.units) || 0), 0);
    const toPlanUnits  = Math.max(0, units - plannedUnits);
    const pctOf = (n) => maxUnits > 0 ? Math.min(100, Math.round((n / maxUnits) * 100)) : 0;

    const headline = inPlan.length
        ? `<strong>${plannedUnits}</strong> units in your plan${toPlanUnits ? ` · <strong>${toPlanUnits}</strong> still to plan` : ''}
           <span class="dim">(limit ${maxUnits})</span>`
        : `<strong>${units}</strong> of ${maxUnits} units suggested`;

    return `
        <div class="term-load">
            <div class="term-load-head">
                <span>${headline}</span>
                ${inPlan.length ? `<span class="dim">${inPlan.length} of ${list.length} subjects already in your plan</span>` : ''}
            </div>
            <div class="unit-meter is-split" role="img"
                 aria-label="${plannedUnits} units in your plan, ${toPlanUnits} still to plan, of ${maxUnits}">
                <div class="unit-meter-fill is-planned" style="width:${pctOf(plannedUnits)}%"></div>
                <div class="unit-meter-fill" style="width:${pctOf(toPlanUnits)}%"></div>
            </div>
        </div>
        <div class="term-list">${list.map(termRow).join('')}</div>`;
}

function renderAlsoEligible(list) {
    if (list.length === 0) return '';

    return `
        <details class="fold">
            <summary>Also open to you <span class="fold-n">${list.length}</span></summary>
            <p class="prose">
                You meet the requirements for these, but they did not fit within the
                unit limit or your load preference, are not being run this term, or
                have no schedule published yet.
            </p>
            <div class="table-wrap">
                <table class="data-table">
                    <thead><tr><th>Code</th><th>Descriptive title</th>
                               <th class="num">Units</th><th>Scheduled</th></tr></thead>
                    <tbody>${list.map(e => `
                        <tr>
                            <td class="mono">${escapeHtml(e.subject.code)}</td>
                            <td>${escapeHtml(e.subject.title)}</td>
                            <td class="num">${escapeHtml(e.subject.units)}</td>
                            <td>${e.scheduleState === 'offered'
                                ? '<span class="pill ok">Offered</span>'
                                : e.scheduleState === 'not-run'
                                    ? '<span class="pill waiting">Not this term</span>'
                                    : '<span class="pill waiting">Schedule pending</span>'}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>
        </details>`;
}

/* Every locked subject still carries its reasoning. A refusal without a
   reason is the situation this system replaces — a student turned away at
   the counter with no idea what to do about it. What changed is only how
   much of it is on screen at once: nearest first, the rest one click away. */
const LOCKED_VISIBLE = 8;

function renderLocked(list) {
    if (list.length === 0) return '';

    const sorted = [...list].sort((a, b) =>
        (a.termsAway ?? 99) - (b.termsAway ?? 99) ||
        a.subject.year_level - b.subject.year_level);

    const row = (e, i) => `
        <article class="lock-row${i >= LOCKED_VISIBLE ? ' is-extra' : ''}"${i >= LOCKED_VISIBLE ? ' hidden' : ''}>
            <div class="lock-line">
                <span class="term-code mono">${escapeHtml(e.subject.code)}</span>
                <span class="lock-title">${escapeHtml(e.subject.title)}</span>
                ${e.termsAway
                    ? `<span class="pill info">${e.termsAway} term${e.termsAway === 1 ? '' : 's'} away</span>`
                    : ''}
                <button class="why-toggle" data-why="${i}" aria-expanded="false">
                    <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
                    Why?
                </button>
            </div>
            <div class="why-body" id="why-${i}" hidden>
                <ul class="why-list">
                    ${CurricuLogicEngine.explain(e).map(line => {
                        const met = line.startsWith('✓');
                        return `<li class="why-line ${met ? 'is-met' : 'is-unmet'}">
                            ${escapeHtml(line.slice(2))}
                        </li>`;
                    }).join('')}
                </ul>
            </div>
        </article>`;

    const extra = sorted.length - LOCKED_VISIBLE;

    return `
        <details class="fold">
            <summary>Not yet available <span class="fold-n">${sorted.length}</span></summary>
            <p class="prose">Nearest to opening first. Open “Why?” to see exactly what is missing.</p>
            <div class="lock-list">${sorted.map(row).join('')}</div>
            ${extra > 0 ? `<button type="button" class="link-btn" data-show-all>Show all ${sorted.length}</button>` : ''}
        </details>`;
}

function renderSections(sections) {
    if (!sections || sections.length === 0) return '';

    return `
        <div class="subject-sections">
            ${sections.map(o => `
                <span class="section-chip">
                    <strong>${escapeHtml(o.section)}</strong>
                    ${escapeHtml(o.schedule_days || '')}
                    ${o.start_time ? escapeHtml(o.start_time.slice(0, 5)) : ''}
                    ${o.room ? '· ' + escapeHtml(o.room) : ''}
                </span>`).join('')}
        </div>`;
}

/* ---- section choice for the plan builder ----

   subject_offering holds one row per MEETING, so a section with a lecture
   and a lab is two rows sharing a section name. A student chooses a
   section, not a meeting: group by section name, and send the section's
   first meeting (lecture preferred) as the offering, since the request
   carries a single offeringId per subject. */

const { groupSections, parseDays, minutesOf, meetingsClash, formatClock: fmtClock } = window.ScheduleConflicts;

function fmtMeeting(m) {
    const kind = m.meeting_type && m.meeting_type !== 'LEC' ? `${m.meeting_type} ` : '';
    const span = m.start_time ? `${fmtClock(m.start_time)}–${fmtClock(m.end_time)}` : '';
    return [kind + (m.schedule_days || ''), span].filter(Boolean).join(' ');
}

/* " · EDP 4101 + 4102" for the codes the school posted for a section, else nothing. */
function edpSuffix(g) {
    const codes = window.EnrollmentSheet ? window.EnrollmentSheet.edpCodes(g) : [];
    return codes.length ? ` · EDP ${codes.join(' + ')}` : '';
}

function fmtSection(g) {
    return `${g.section} · ${g.meetings.map(fmtMeeting).join(' + ')}${edpSuffix(g)}`;
}

function bindWhyToggles(scope) {
    scope.querySelectorAll('[data-why]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const panel = $(`why-${btn.dataset.why}`);
            const open = btn.getAttribute('aria-expanded') === 'true';
            btn.setAttribute('aria-expanded', String(!open));
            btn.classList.toggle('is-open', !open);
            panel.hidden = open;
        });
    });
}


/* academic record */

let recordsLoaded = false;

async function loadRecords(force = false) {
    if (recordsLoaded && !force) return;

    const body = $('record-body');
    if (!body) return;

    if (PREVIEW) {
        // Was PREVIEW_RECORDS — hand-typed rows keyed on fake subject
        // codes ("IT 111", "MATH 101") that don't exist in the real
        // subject table and carried no subject_id at all, so the engine
        // could never match them against a rule. CL_PREVIEW.RECORDS uses
        // real subject ids on purpose.
        RECORDS = window.CL_PREVIEW ? [...window.CL_PREVIEW.RECORDS] : [];
        recordsLoaded = true;
        renderRecords();
        renderStats();
        return;
    }

    if (!supabase || !STUDENT_ROW_ID) return;

    const { data, error } = await supabase
        .from('academic_record')
        .select('id, subject_id, grade, grade_points, status, taken_term, taken_year, subject:subject_id (code, title, units, year_level, term)')
        .eq('student_id', STUDENT_ROW_ID)
        .order('taken_year', { ascending: true })
        .order('taken_term', { ascending: true });

    if (error) {
        console.warn('record load failed:', error.message);
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load your record</h3>
                <p>${escapeHtml(error.message)}</p>
            </div>`;
        return;
    }

    // academic_record identifies the subject by FK, not by text code. The
    // subject_code / subject_title / units columns added during the
    // self-report experiment are null on seeded and uploaded rows, so read
    // through the join and fall back to the text columns only if the FK is
    // unresolved.
    RECORDS = (data ?? []).map((r) => ({
        ...r,
        subject_code:  r.subject?.code  ?? r.subject_code  ?? '—',
        subject_title: r.subject?.title ?? r.subject_title ?? '—',
        units:         r.subject?.units ?? r.units         ?? 0,
    }));

    recordsLoaded = true;
    renderRecords();
    renderStats();
}

/* Grades are deliberately not shown to the student. CurricuLogic is an
   advising tool, not a records portal — the engine needs the grade to
   decide passed or failed, but a student reading this page needs the
   outcome, not the number. Showing marks would duplicate the university's
   own system and invite the question of which one is authoritative.
   Faculty and Registrar views keep grades: advising and verification are
   the cases where the actual mark matters. */
let RECORD_FILTER = 'all';

const RECORD_FILTERS = [
    ['all',      'All'],
    ['PASSED',   'Passed'],
    ['ENROLLED', 'In progress'],
    ['FAILED',   'Failed'],
    ['DROPPED',  'Dropped'],
];

function renderRecords() {
    const body  = $('record-body');
    const count = $('record-count');
    if (!body) return;

    const earned = RECORDS
        .filter(r => r.status === 'PASSED')
        .reduce((s, r) => s + Number(r.units || 0), 0);

    if (count) {
        count.textContent = RECORDS.length
            ? `${RECORDS.length} subject${RECORDS.length === 1 ? '' : 's'} · ${earned} units earned`
            : '';
    }

    if (RECORDS.length === 0) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-file-circle-plus" aria-hidden="true"></i>
                <h3>Nothing recorded yet</h3>
                <p>
                    Subjects you have taken appear here once Department Staff
                    upload your grades each term. If you are a new student, this
                    is expected: your first term will be listed after it ends.
                </p>
            </div>`;
        return;
    }

    const counts = { all: RECORDS.length };
    for (const r of RECORDS) counts[r.status] = (counts[r.status] || 0) + 1;

    // Only offer a filter that has something behind it, so a student with
    // no failures is not shown a "Failed 0" button.
    const chips = RECORD_FILTERS
        .filter(([key]) => key === 'all' || counts[key])
        .map(([key, label]) => `
            <button type="button" class="rec-chip ${RECORD_FILTER === key ? 'is-active' : ''}"
                    data-rec-filter="${key}" aria-pressed="${RECORD_FILTER === key}">
                ${label} <span class="rec-chip-n">${counts[key] ?? 0}</span>
            </button>`).join('');

    // If the chosen filter no longer matches anything (a reload after the
    // last failure was cleared), fall back to All rather than show nothing.
    if (RECORD_FILTER !== 'all' && !counts[RECORD_FILTER]) RECORD_FILTER = 'all';

    const shown = RECORD_FILTER === 'all'
        ? RECORDS
        : RECORDS.filter(r => r.status === RECORD_FILTER);

    // Laid out like the degree itself: a header for each year, and under it
    // two panels side by side, the 1st semester on the left and the 2nd on the
    // right (a summer, if there is one, below them). Only years the student has
    // records in are shown. A subject the curriculum does not place in a year
    // (an elective, say) goes in a last section.
    const SEMESTER = { 1: '1st Semester', 2: '2nd Semester', 3: 'Summer' };

    const placement = (r) => {
        const year = Number(r.subject?.year_level ?? KB?.subjects?.find(s => s.id === r.subject_id)?.year_level);
        const term = Number(r.subject?.term ?? KB?.subjects?.find(s => s.id === r.subject_id)?.term);
        return { year: Number.isInteger(year) && year > 0 ? year : null, term: [1, 2, 3].includes(term) ? term : null };
    };

    const years = new Map();          // year level -> { 1: [], 2: [], 3: [] }
    const unplaced = [];
    for (const r of shown) {
        const { year, term } = placement(r);
        if (!year || !term) { unplaced.push(r); continue; }
        if (!years.has(year)) years.set(year, { 1: [], 2: [], 3: [] });
        years.get(year)[term].push(r);
    }

    const rowNote = (r) =>
        r.status === 'FAILED'   ? '<span class="rec-note bad">Retake required</span>' :
        r.status === 'ENROLLED' ? '<span class="rec-note">In progress</span>' : '';

    const earnedOf = (rows) => rows
        .filter(r => r.status === 'PASSED')
        .reduce((s, r) => s + Number(r.units || 0), 0);

    const countLine = (rows) => {
        const units = earnedOf(rows);
        return `${rows.length} subject${rows.length === 1 ? '' : 's'}${units ? ` \u00b7 ${units} units earned` : ''}`;
    };

    const panel = (title, rows) => `
        <section class="rec-panel">
            <header class="rec-panel-head">
                <h4>${escapeHtml(title)}</h4>
                <span class="dim">${rows.length ? escapeHtml(countLine(rows)) : ''}</span>
            </header>
            ${rows.length ? `
            <div class="table-wrap">
                <table class="data-table">
                    <thead>
                        <tr><th>Code</th><th>Descriptive title</th><th class="num">Units</th><th>Status</th></tr>
                    </thead>
                    <tbody>
                        ${[...rows].sort((a, b) => String(a.subject_code).localeCompare(String(b.subject_code))).map(r => `
                        <tr class="${r.status === 'FAILED' ? 'rec-row-failed' : ''}">
                            <td class="mono">${escapeHtml(r.subject_code)}</td>
                            <td>
                                ${escapeHtml(r.subject_title || '\u2014')}${rowNote(r)}
                                ${r.taken_year ? `<span class="rec-taken">Taken ${escapeHtml(termLabel(r.taken_term))} \u00b7 ${escapeHtml(r.taken_year)}</span>` : ''}
                            </td>
                            <td class="num">${escapeHtml(r.units)}</td>
                            <td><span class="pill ${statusClass(r.status)}">${statusLabel(r.status)}</span></td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>` : '<p class="rec-empty">Nothing recorded for this semester.</p>'}
        </section>`;

    const yearSection = ([year, terms]) => {
        const all = [...terms[1], ...terms[2], ...terms[3]];
        return `
        <section class="rec-year">
            <header class="rec-year-head">
                <h3>${escapeHtml(ordinal(year) ?? `Year ${year}`)}</h3>
                <span class="dim">${escapeHtml(countLine(all))}</span>
            </header>
            <div class="rec-split">
                ${panel(SEMESTER[1], terms[1])}
                ${panel(SEMESTER[2], terms[2])}
            </div>
            ${terms[3].length ? `<div class="rec-summer">${panel(SEMESTER[3], terms[3])}</div>` : ''}
        </section>`;
    };

    const orderedYears = [...years.entries()].sort((a, b) => a[0] - b[0]);

    body.innerHTML = `
        <div class="rec-filters" role="group" aria-label="Filter subjects by status">${chips}</div>
        ${orderedYears.map(yearSection).join('')}
        ${unplaced.length ? `
        <section class="rec-year">
            <header class="rec-year-head">
                <h3>Other subjects</h3>
                <span class="dim">${escapeHtml(countLine(unplaced))}</span>
            </header>
            <div class="rec-summer">${panel('Not placed in a year', unplaced)}</div>
        </section>` : ''}
        ${shown.length === 0 ? '<p class="rec-empty">No subjects match that filter.</p>' : ''}`;
}

$('record-body')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-rec-filter]');
    if (!chip) return;
    RECORD_FILTER = chip.dataset.recFilter;
    renderRecords();
});


function statusClass(s) {
    return { PASSED: 'ok', FAILED: 'bad', ENROLLED: 'info', DROPPED: 'waiting' }[s] || 'waiting';
}

function statusLabel(s) {
    // An unknown status is shown as it is, but as text: this goes into HTML.
    return { PASSED: 'Passed', FAILED: 'Failed', ENROLLED: 'Enrolled', DROPPED: 'Dropped' }[s] || escapeHtml(s);
}

/* Record entry was removed on 21 Aug to match the ERD: grades reach
   academic_record through the validated GradeFile upload performed by
   Department Staff, not through student self-report. The student view is
   read-only. See db/013_enforce_erd_record_flow.sql. */


/* prospectus */

let prospectusLoaded = false;
let prospectusSig = '';

/* What the grid's request statuses were drawn from. Comparing it lets a
   later visit redraw only when a request actually moved. */
function lockSignature() {
    return JSON.stringify([...SUBJECT_LOCKS.locked].map(([id, l]) =>
        [id, l.itemStatus, l.registrarStatus]));
}

async function loadProspectus() {
    const body = $('prospectus-body');
    const note = $('prospectus-note');
    if (!body) return;

    if (prospectusLoaded) {
        // The grid is built once, but a plan submitted or decided since
        // would leave its statuses stale. Re-check the requests (one
        // small query) and redraw only if something changed.
        if (PREVIEW || !supabase || !STUDENT_ROW_ID) return;
        await fetchMyRequests();
        SUBJECT_LOCKS = computeSubjectLocks(MY_REQUESTS);
        if (lockSignature() === prospectusSig) return;
    }

    prospectusLoaded = true;

    if (typeof window.ProspectusGrid === 'undefined') {
        console.error('prospectusgrid.js not loaded — check the script tag');
        return renderProspectusEmpty();
    }

    if (PREVIEW) {
        // ProspectusGrid normally queries Supabase directly for the
        // subject/rule rows it renders — it has no reason to duplicate the
        // fixture, since Faculty and Department dashboards never run in
        // preview. Pass the CL_PREVIEW knowledge base straight through as
        // `offline` data instead, so the grid renders from memory with no
        // live database involved.
        const kb = await loadKnowledgeBase(STUDENT);
        if (!kb.subjects.length) return renderProspectusEmpty();

        const result = await runAssessment(STUDENT);
        const sm = statusMap(result, RECORDS);

        if (note && result) {
            note.textContent =
                `${result.completed.length} passed · ${result.eligible.length} available`;
        }

        return window.ProspectusGrid.render(null, null, body, sm, kb, {
            program: programName(STUDENT),
            college: window.CurriculogicPrograms?.collegeOf(STUDENT?.program_id, '') ?? '',
            effective: '2023–2024',
        });
    }

    const pid = effectiveProspectusId(STUDENT);
    if (!supabase || !pid) {
        return renderProspectusEmpty();
    }

    await fetchMyRequests();
    SUBJECT_LOCKS = computeSubjectLocks(MY_REQUESTS);
    prospectusSig = lockSignature();

    const result = await runAssessment(STUDENT);
    const sm = statusMap(result, RECORDS);

    if (note && result) {
        note.textContent =
            `${result.completed.length} passed · ${result.eligible.length} available`;
    }

    // The one-page print names the programme and the curriculum year the student is on.
    const { data: ver } = await supabase.from('prospectus')
        .select('academic_year').eq('id', pid).maybeSingle();
    await window.ProspectusGrid.render(supabase, pid, body, sm, null, {
        program: programName(STUDENT),
        college: window.CurriculogicPrograms?.collegeOf(STUDENT?.program_id, '') ?? '',
        effective: ver?.academic_year ? `${ver.academic_year}–${ver.academic_year + 1}` : '',
    });
}

function renderProspectusEmpty() {
    const body = $('prospectus-body');
    if (!body) return;
    body.innerHTML = `
        <div class="empty">
            <i class="fa-solid fa-diagram-project" aria-hidden="true"></i>
            <h3>Curriculum not yet available</h3>
            <p>
                The prospectus has not been published yet, or your account is
                not yet linked to one. Check back once your
                department has published your curriculum.
            </p>
        </div>`;
}


/* Ask AI chat */

let chatInitialized = false;
let CHAT_SUMMARY = null;     // what Cura reads; the follow-up questions are built from it

async function initChatIfNeeded() {
    if (chatInitialized) return;
    if (!RESULT || typeof window.EligibilityChat === 'undefined') return;
    chatInitialized = true;

    // Uses the exact same RESULT the rest of the dashboard already
    // computed -- never a second, separate call to the engine. The
    // chat can only ever discuss what the real assessment already
    // decided.
    const summary = summarizeForExplanation(personalised(), STUDENT?.first_name, { inRequestIds: [...SUBJECT_LOCKS.locked.keys()] });
    CHAT_SUMMARY = summary;
    window.EligibilityChat.initEligibilityChat(summary);

    renderChatContext(summary);

    const priorMessages = (supabase && STUDENT_ROW_ID)
        ? await window.EligibilityChat.loadChatHistory(supabase, STUDENT_ROW_ID)
        : [];

    if (priorMessages.length) {
        // Any table shown is rebuilt from the current summary, same as a
        // live reply -- it reflects what's recommended now, not a snapshot
        // frozen at send time.
        for (const m of priorMessages) {
            appendChatMessage(
                m.role, m.text,
                m.show_recommended_table ? window.EligibilityChat.tableFor(summary) : null,
                m.show_schedule_table ? window.EligibilityChat.scheduleFor(summary, m.schedule_option ?? null) : null,
            );
        }
        // Pick the conversation up where it was left: questions that have not
        // been asked yet, shaped by the last answer.
        const last = priorMessages[priorMessages.length - 1];
        showChatFollowUps({ table: !!(last?.role === 'model' && last.show_recommended_table) });
    } else {
        showChatFollowUps(null);
    }

    refreshChatList();
}

/* A line saying what Cura is looking at. Every number comes from the same
   summary the chat sends, so what the student reads here is exactly the
   ground the answers are built on. */
function renderChatContext(summary) {
    const box = $('chat-context');
    if (!box) return;

    // Subjects already sent to the adviser are kept out of "suggested", so say so instead of showing "0 suggested"
    // beside a Dashboard that still counts them in the term.
    const sent = Array.isArray(summary.inReview) ? summary.inReview : [];
    const suggested = sent.length && !summary.recommended.length
        ? `<strong>${sent.length}</strong> subjects already submitted (${summary.inReviewUnits} units)`
        : `<strong>${summary.recommended.length}</strong> subjects suggested (${summary.recommendedUnits} units)` +
          (sent.length ? ` · <strong>${sent.length}</strong> already submitted` : '');

    box.innerHTML = `
        <i class="fa-solid fa-circle-info" aria-hidden="true"></i>
        <span>Cura is reading your record:
            <strong>${summary.unitsEarned}</strong> units earned ·
            ${suggested} ·
            <strong>${summary.lockedCount}</strong> locked</span>`;
    box.hidden = false;
}

/* The questions offered under the chat: four to start with, then up to three
   after every answer, built from this student's own record by
   cura/chatsuggestions.js. A question already asked is not offered
   again, and what was just answered shapes what comes next (after a plan
   table: "how do I send it to my adviser?"). They go away when none is left.
   `lastReply` is { table } for the answer just shown, null at the start. */
function showChatFollowUps(lastReply) {
    const box = $('chat-suggestions');
    if (!box) return;

    const asked = (window.EligibilityChat?.getChatHistory?.() ?? [])
        .filter(m => m.role === 'user')
        .map(m => m.text);

    const questions = window.CurriculogicChatSuggestions && CHAT_SUMMARY
        ? window.CurriculogicChatSuggestions.followUps({ summary: CHAT_SUMMARY, asked, lastReply, max: asked.length ? 3 : 4 })
        : [];

    box.innerHTML = questions.map(q =>
        `<button type="button" class="chat-chip" data-q="${escapeHtml(q)}">${escapeHtml(q)}</button>`
    ).join('');
    box.hidden = questions.length === 0;
}

function appendChatMessage(role, text, table, schedule, scheduleLayout, wishes = null, wishesIgnored = []) {
    const log = $('chat-log');
    if (!log) return null;

    const bubble = document.createElement('div');
    bubble.className = 'chat-msg chat-msg-' + role;

    if (role === 'pending') {
        // Three dots rather than the word "Thinking", so the wait reads
        // as activity, not as a message the assistant sent.
        bubble.innerHTML = '<span class="typing" aria-label="Cura is typing"><i></i><i></i><i></i></span>';
    } else {
        bubble.innerHTML = `<p>${escapeHtml(text)}</p>` + renderChatTable(table) + renderScheduleTable(schedule && { ...schedule, layout: scheduleLayout });

        // Under a plan or schedule table: send what the table shows. Only this button
        // (never Cura's words) starts a send, and the student confirms first.
        const picks = role === 'model' ? (window.CurriculogicChatPlan?.picksOf({ table, schedule }) ?? []) : [];
        if (picks.length) {
            bubble._chatPicks = picks;
            bubble.insertAdjacentHTML('beforeend', `
                <div class="chat-send">
                    <button type="button" class="chat-send-btn" data-chat-send>Send this plan to my adviser</button>
                    <div class="chat-send-confirm" data-chat-send-box hidden></div>
                </div>`);
        }

        // What the student asked of a plan, as the function checked it. The button only opens
        // Build your plan and fills it by the usual rules; nothing is sent from here.
        const phrases = role === 'model' ? (window.CurriculogicAutoPlan?.describeWishes(wishes) ?? []) : [];
        if (phrases.length) {
            bubble._chatWishes = wishes;
            // Items refused for the same reason are listed once: "MON, TUE, WED: reason".
            const byWhy = new Map();
            for (const i of wishesIgnored ?? []) byWhy.set(i.why, [...(byWhy.get(i.why) ?? []), i.value]);
            const notUsed = [...byWhy].map(([why, values]) => `${values.join(', ')}: ${why}`);
            bubble.insertAdjacentHTML('beforeend', `
                <div class="chat-send">
                    <p class="dim">Noted: ${escapeHtml(phrases.join(' · '))}.${notUsed.length ? ` Not used: ${escapeHtml(notUsed.join(' '))}` : ''}</p>
                    <button type="button" class="chat-send-btn" data-chat-apply>Apply to my plan</button>
                </div>`);
        }
    }

    // The assistant gets its avatar; the student's own messages do not
    // need one. The returned node is the row, so callers can remove the
    // whole thing (avatar included) when a pending bubble is replaced.
    const row = document.createElement('div');
    row.className = 'chat-row chat-row-' + (role === 'user' ? 'user' : 'model');
    if (role !== 'user') {
        row.innerHTML = '<span class="chat-avatar" aria-hidden="true"><img src="../../assets/CurriculogicLogo.png" alt="" width="34" height="34"></span>';
    }
    row.appendChild(bubble);

    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
    return row;
}

/* Subject, section and when it meets, from shared/js/schedule/scheduletable.js. Everything
   shown comes from the student's real plan; text is escaped. */
function renderScheduleTable(schedule) {
    if (!schedule || (!schedule.rows?.length && !schedule.notInPlan?.length)) return '';

    const rows = (schedule.rows ?? []).map(r => `
        <tr>
            <td class="mono">${escapeHtml(r.code)}</td>
            <td>${escapeHtml(r.section ?? '—')}${(r.edp ?? []).length ? `<br><span class="dim">EDP ${escapeHtml(r.edp.join(' + '))}</span>` : ''}</td>
            <td>${r.meetings.length
                ? r.meetings.map(m => `<span class="sched-line${m.kind === 'LAB' ? ' is-lab' : ''}">${escapeHtml(m.text)}</span>`).join('')
                : '<span class="dim">No schedule yet</span>'}</td>
        </tr>`).join('');

    const left = (schedule.notInPlan ?? []).length
        ? `<p class="chat-notinplan"><strong>Not in your plan:</strong> ${schedule.notInPlan.map(n =>
            `${escapeHtml(n.code)} (${escapeHtml(n.reason)})`).join('; ')}.</p>`
        : '';

    const head = schedule.label
        ? `<p class="chat-notinplan"><strong>${escapeHtml(schedule.label)}</strong>${(schedule.changes ?? []).length
            ? ' — ' + (schedule.changes ?? []).map(escapeHtml).join('; ') : ''}.</p>`
        : '';

    // The same plan laid out by day, Monday first (shared/js/schedule/scheduletable.js). Both views are
    // drawn; the toggle only switches which one shows, so nothing is fetched or recomputed.
    const T = window.CurriculogicScheduleTable;
    const grouped = T?.byDay ? T.byDay(schedule.rows ?? []) : null;
    const dayRows = grouped ? grouped.days.map(d => `
        <tr>
            <th scope="row" class="sched-day">${escapeHtml(d.name)}</th>
            <td>${d.items.length
                ? d.items.map(i => `<span class="sched-line${i.kind === 'LAB' ? ' is-lab' : ''}"><span class="mono">${escapeHtml(i.code)}</span>${i.section ? ` <span class="dim">${escapeHtml(i.section)}</span>` : ''} &middot; ${escapeHtml(i.span || 'time not set')}${i.kind === 'LAB' ? ' (lab)' : ''}</span>`).join('')
                : '<span class="dim">No classes</span>'}</td>
        </tr>`).join('') : '';
    const noTime = grouped?.unscheduled.length
        ? `<p class="chat-notinplan"><strong>No meeting time yet:</strong> ${grouped.unscheduled.map(u => escapeHtml(u.code)).join(', ')}.</p>`
        : '';

    const layout = schedule.layout === 'byDay' && grouped ? 'byDay' : 'bySubject';
    const toggle = grouped
        ? `<div class="chat-sched-toggle" role="group" aria-label="Schedule layout">
            <button type="button" data-sched-layout="bySubject" aria-pressed="${layout === 'bySubject'}">By subject</button>
            <button type="button" data-sched-layout="byDay" aria-pressed="${layout === 'byDay'}">By day</button>
        </div>` : '';

    return `${head}${toggle}
        <div class="chat-sched" data-layout="${layout}">
            <table class="chat-table chat-schedule chat-sched-subject">
                <thead><tr><th>Code</th><th>Section</th><th>When</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
            <table class="chat-table chat-schedule chat-sched-day">
                <thead><tr><th>Day</th><th>Classes</th></tr></thead>
                <tbody>${dayRows}</tbody>
            </table>
            <div class="chat-sched-day">${noTime}</div>
        </div>${left}`;
}

/* ---- Apply to my plan (from a Cura answer) ----
   Opens Build your plan and runs Auto-select there with the wishes the student gave Cura. It only
   fills the boxes the student already knows, by the same rules; the student reads it, changes it
   if they like, and presses Submit themselves. */
let PENDING_WISHES = null;

document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-chat-apply]');
    if (!btn) return;
    const wishes = btn.closest('.chat-msg')?._chatWishes;
    if (!wishes) return;
    PENDING_WISHES = wishes;
    if (window.location.hash === '#plan') loadRequestPicker();
    else window.location.hash = '#plan';
});

/* ---- Send this plan to my adviser (from a Cura answer) ----
   The table the student is looking at is loaded into the same selection that
   "Build your plan" uses, and the same submit runs after a confirmation: the server
   checks it exactly as it does from the plan page. Nothing is sent until "Send". */
document.addEventListener('click', async (e) => {
    const start = e.target.closest?.('[data-chat-send]');
    const yes = e.target.closest?.('[data-chat-send-yes]');
    const no = e.target.closest?.('[data-chat-send-no]');
    if (!start && !yes && !no) return;

    const bubble = e.target.closest('.chat-msg');
    const box = bubble?.querySelector('[data-chat-send-box]');
    if (!bubble || !box) return;

    if (no) { box.hidden = true; box.innerHTML = ''; return; }

    if (yes) {
        yes.disabled = true;
        if (PREVIEW) {
            box.innerHTML = '<p class="chat-send-done">Preview only: nothing was sent.</p>';
            return;
        }
        const result = await submitAdvisingRequest();
        box.innerHTML = result?.ok
            ? `<p class="chat-send-done">Done. I sent ${result.total} subject${result.total === 1 ? '' : 's'} to your adviser${result.flagged ? `; ${result.flagged} were flagged for them to look at` : ''}.</p>`
            : `<p class="chat-send-error">${escapeHtml(result?.message || 'Could not send your plan. Open Build your plan to see why.')}</p>`;
        if (result?.ok) bubble.querySelector('[data-chat-send]')?.setAttribute('disabled', '');
        return;
    }

    // start: load the table into the selection, then ask.
    if (!window.CurriculogicChatPlan || (!supabase && !PREVIEW)) return;
    start.disabled = true;
    box.hidden = false;
    box.innerHTML = '<p class="dim">Checking your plan…</p>';
    try {
        // The same lists the plan page uses (locks from earlier requests), fetched fresh.
        await loadRequestPicker();
        const open = pickerCandidates();
        const { chosen, notOpen } = window.CurriculogicChatPlan.pairUp(bubble._chatPicks, open);

        if (!chosen.length) {
            box.innerHTML = '<p class="chat-send-error">None of these subjects can be requested right now. Open Build your plan to see what is open.</p>';
            return;
        }

        SELECTED_SUBJECT_IDS.clear();
        for (const c of chosen) {
            SELECTED_SUBJECT_IDS.add(c.subjectId);
            if (c.section) SELECTED_SECTIONS.set(c.subjectId, c.section);
        }
        await loadRequestPicker();

        const units = chosen.reduce((t, c) => t + (Number(open.find(o => o.subject.id === c.subjectId)?.subject.units) || 0), 0);
        const skipped = notOpen.length
            ? `<p class="dim">Not included, no longer open to request: ${notOpen.map(escapeHtml).join(', ')}.</p>` : '';
        box.innerHTML = `
            <p><strong>${escapeHtml(window.CurriculogicChatPlan.summary(chosen.length, units))}</strong></p>
            ${skipped}
            <p class="dim">Your adviser reviews it; nothing is approved yet.</p>
            <div class="chat-send-actions">
                <button type="button" class="chat-send-btn" data-chat-send-yes>Send</button>
                <button type="button" class="link-btn" data-chat-send-no>Not yet</button>
            </div>`;
        box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (err) {
        console.warn('chat send prepare failed:', err);
        box.innerHTML = '<p class="chat-send-error">Could not check your plan just now. Please try again.</p>';
    } finally {
        start.disabled = false;
    }
});

/* The By subject / By day switch under a schedule table. */
document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-sched-layout]');
    if (!btn) return;
    const wrap = btn.closest('.chat-msg')?.querySelector('.chat-sched');
    if (!wrap) return;
    wrap.dataset.layout = btn.dataset.schedLayout;
    btn.parentElement.querySelectorAll('[data-sched-layout]').forEach(b =>
        b.setAttribute('aria-pressed', String(b === btn)));
});

function renderChatTable(entries) {
    if (!entries || !entries.length) return '';

    const totalUnits = entries.reduce((sum, e) => sum + (Number(e.units) || 0), 0);

    // Once a schedule is published the table also says which section and when each subject
    // meets; until then it stays as it was.
    const withTimes = entries.some(e => e.when);

    const rows = entries.map(e => `
        <tr>
            <td class="mono">${escapeHtml(e.code)}</td>
            <td>${escapeHtml(e.title)}</td>
            ${withTimes ? `<td>${e.when
                ? `${e.section ? `<span class="dim">${escapeHtml(e.section)}${(e.edp ?? []).length ? ` · EDP ${escapeHtml(e.edp.join(' + '))}` : ''}</span> ` : ''}${(e.meetings ?? []).map(m =>
                    `<span class="sched-line${m.kind === 'LAB' ? ' is-lab' : ''}">${escapeHtml(m.text)}</span>`).join('')}`
                : '<span class="dim">No schedule yet</span>'}</td>` : ''}
            <td class="n">${e.units ?? ''}</td>
            <td>${e.retake ? 'Retake' : ''}</td>
        </tr>`).join('');

    return `
        <table class="chat-table">
            <thead>
                <tr><th>Code</th><th>Title</th>${withTimes ? '<th>When</th>' : ''}<th class="n">Units</th><th></th></tr>
            </thead>
            <tbody>${rows}</tbody>
            <tfoot>
                <tr><td colspan="${withTimes ? 3 : 2}">Total</td><td class="n">${totalUnits}</td><td></td></tr>
            </tfoot>
        </table>`;
}

$('chat-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const input = $('chat-input');
    const text = input?.value.trim();
    if (!text || (!supabase && !PREVIEW)) return;

    appendChatMessage('user', text);
    input.value = '';

    // The preview has no assistant: it answers with the real plan table so the
    // buttons under a table can be tried.
    if (PREVIEW) {
        appendChatMessage('model', 'Preview only: no assistant here. This is your suggested plan.',
            window.EligibilityChat.tableFor(CHAT_SUMMARY), null, 'bySubject');
        return;
    }

    // The suggestions step aside while Cura answers; fresh ones follow the reply.
    const suggestions = $('chat-suggestions');
    if (suggestions) suggestions.hidden = true;

    const sendBtn = $('chat-send');
    if (sendBtn) sendBtn.disabled = true;
    input.disabled = true;

    const pending = appendChatMessage('pending', 'Thinking…');

    try {
        const result = await window.EligibilityChat.sendChatMessage(supabase, text);
        pending?.remove();
        appendChatMessage('model', result.text, result.table, result.schedule, result.scheduleLayout, result.wishes, result.wishesIgnored);
        showChatFollowUps({ table: !!result.table?.length });
        refreshChatList();
    } catch (err) {
        console.warn('chat send failed:', err);
        pending?.remove();
        appendChatMessage('model', err?.studentMessage || 'Sorry, I could not reach the assistant just now. Please try again.');
        showChatFollowUps(null);
    } finally {
        if (sendBtn) sendBtn.disabled = false;
        input.disabled = false;
        input.focus();
    }
});

/* The list of chats (db/074): one entry per conversation, grouped by day, newest first.
   Opening one replays it and carries on in it; New chat starts a blank one (saved when
   its first message is sent); the pencil renames. */
let CHAT_LIST = [];

async function refreshChatList() {
    if (!supabase || !window.EligibilityChat) return;
    CHAT_LIST = await window.EligibilityChat.listConversations(supabase);
    renderChatList();
}

function renderChatList() {
    const box = $('chat-list');
    if (!box) return;
    const L = window.CurriculogicChatList;
    const open = window.EligibilityChat?.getConversationId?.() ?? null;

    if (!L || !CHAT_LIST.length) {
        box.innerHTML = '<p class="chat-list-empty">Your chats will show here.</p>';
        return;
    }
    box.innerHTML = L.groupByDay(CHAT_LIST, new Date()).map(g =>
        `<div class="chat-list-day">${escapeHtml(g.label)}</div>` +
        g.items.map(c => `<div class="chat-item${c.id === open ? ' is-open' : ''}" data-id="${escapeHtml(c.id)}">
            <button type="button" class="chat-item-open" title="${escapeHtml(L.titleOf(c))}">${escapeHtml(L.titleOf(c))}</button>
            <button type="button" class="chat-item-more" aria-label="Chat options" aria-haspopup="menu" title="Options"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
        </div>`).join('')
    ).join('');
}

// On a phone the chat list is inside the menu drawer; close it once a choice is made.
function closeMenuDrawer() {
    shell?.classList.remove('nav-open');
}

// The greeting the page ships with, kept so a blank chat can put it back.
const CHAT_GREETING_HTML = $('chat-log')?.innerHTML ?? '';

function showChatMessages(rows) {
    const log = $('chat-log');
    if (!log) return;
    log.innerHTML = CHAT_GREETING_HTML;
    for (const m of rows) {
        appendChatMessage(
            m.role, m.text,
            m.show_recommended_table ? window.EligibilityChat.tableFor(CHAT_SUMMARY) : null,
            m.show_schedule_table ? window.EligibilityChat.scheduleFor(CHAT_SUMMARY, m.schedule_option ?? null) : null,
        );
    }
    const last = rows[rows.length - 1];
    showChatFollowUps(rows.length ? { table: !!(last?.role === 'model' && last.show_recommended_table) } : null);
}

function chatBusy() {
    return !!$('chat-input')?.disabled;     // an answer is on its way
}

document.querySelectorAll('[data-chat-new]').forEach((btn) => btn.addEventListener('click', () => {
    if (!window.EligibilityChat || chatBusy()) return;
    window.EligibilityChat.startNewChat();
    showChatMessages([]);
    renderChatList();
    closeMenuDrawer();
    $('chat-input')?.focus();
}));


$('chat-list')?.addEventListener('click', async (e) => {
    const item = e.target.closest('.chat-item');
    if (!item || !supabase || !window.EligibilityChat) return;

    if (e.target.closest('.chat-item-more')) {
        openChatMenu(item, e.target.closest('.chat-item-more'));
        return;
    }
    if (!e.target.closest('.chat-item-open') || chatBusy()) return;
    if (item.dataset.id === window.EligibilityChat.getConversationId()) { closeMenuDrawer(); return; }

    const rows = await window.EligibilityChat.openConversation(supabase, item.dataset.id);
    showChatMessages(rows);
    renderChatList();
    closeMenuDrawer();
});

/* The "..." menu on a chat (Rename, Delete) and the confirmation before a delete. */
let MENU_CHAT_ID = null;

function closeChatMenu() {
    const menu = $('chat-menu');
    if (menu) menu.hidden = true;
    MENU_CHAT_ID = null;
}

function openChatMenu(item, anchor) {
    const menu = $('chat-menu');
    if (!menu) return;
    if (!menu.hidden && MENU_CHAT_ID === item.dataset.id) { closeChatMenu(); return; }
    MENU_CHAT_ID = item.dataset.id;
    menu.hidden = false;

    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + 'px';
    menu.style.top = (r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
    menu.querySelector('button')?.focus();
}

let chatToastTimer = null;
function chatToast(text) {
    const box = $('chat-toast');
    if (!box) return;
    box.textContent = text;
    box.hidden = false;
    clearTimeout(chatToastTimer);
    chatToastTimer = setTimeout(() => { box.hidden = true; }, 3000);
}

function confirmDeleteChat(chat) {
    const dlg = $('chat-confirm');
    if (!dlg || typeof dlg.showModal !== 'function') return Promise.resolve(false);
    $('chat-confirm-text').textContent =
        `"${window.CurriculogicChatList.titleOf(chat)}" and all its messages will be deleted for good. This can't be undone.`;
    return new Promise(resolve => {
        dlg.addEventListener('close', () => resolve(dlg.returnValue === 'delete'), { once: true });
        dlg.returnValue = 'cancel';
        dlg.showModal();
        dlg.querySelector('.chat-confirm-cancel')?.focus();
    });
}

async function deleteChat(id) {
    const chat = CHAT_LIST.find(c => c.id === id);
    if (!chat || chatBusy()) return;
    if (!await confirmDeleteChat(chat)) return;

    const wasOpen = id === window.EligibilityChat.getConversationId();
    try {
        await window.EligibilityChat.deleteConversation(supabase, id);
    } catch (err) {
        chatToast(err?.message || 'Could not delete this chat. Please try again.');
        return;
    }
    CHAT_LIST = CHAT_LIST.filter(c => c.id !== id);
    if (wasOpen) showChatMessages([]);
    renderChatList();
    chatToast('Chat deleted');
}

$('chat-menu')?.addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    const id = MENU_CHAT_ID;
    closeChatMenu();
    if (!act || !id) return;
    if (act === 'rename') {
        const item = [...document.querySelectorAll('#chat-list .chat-item')].find(el => el.dataset.id === id);
        if (item) startRename(item);
    } else if (act === 'delete') {
        deleteChat(id);
    }
});
document.addEventListener('click', (e) => {
    if (!e.target.closest('#chat-menu') && !e.target.closest('.chat-item-more')) closeChatMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeChatMenu(); });
$('chat-list')?.addEventListener('scroll', closeChatMenu);

function startRename(item) {
    const chat = CHAT_LIST.find(c => c.id === item.dataset.id);
    if (!chat) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'chat-item-input';
    input.maxLength = 60;
    input.value = window.CurriculogicChatList.titleOf(chat);
    input.setAttribute('aria-label', 'Chat name');
    item.replaceChildren(input);
    input.focus();
    input.select();

    let done = false;
    const finish = async (save) => {
        if (done) return;
        done = true;
        if (save && input.value.trim() && input.value.trim() !== window.CurriculogicChatList.titleOf(chat)) {
            try {
                chat.title = await window.EligibilityChat.renameConversation(supabase, chat.id, input.value);
                chatToast('Chat renamed');
            } catch (err) {
                chatToast(err?.message || 'Could not rename this chat. Please try again.');
            }
        }
        renderChatList();
    };
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
}

$('chat-suggestions')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.chat-chip');
    if (!chip) return;

    const input = $('chat-input');
    if (!input || input.disabled) return;

    input.value = chip.dataset.q;
    $('chat-form')?.requestSubmit();
});

/* Advising requests */

let SELECTED_SUBJECT_IDS = new Set();
let SELECTED_SECTIONS = new Map();   // subjectId -> section name, where the student chose
let requestsInitialized = false;

/* The section the student is signed up for on a subject: their choice,
   else the first one offered. Null when nothing is scheduled. */
function chosenSection(entry) {
    const groups = groupSections(entry?.sections);
    if (!groups.length) return null;
    // The student's own pick, else the section the planner chose (so the default
    // selection is already clash-free), else the first one offered.
    return groups.find(g => g.section === SELECTED_SECTIONS.get(entry.subject.id))
        ?? groups.find(g => g.section === entry.chosenSection?.section)
        ?? groups[0];
}

/* All of the student's own requests, fetched once per Build-Your-Plan
   or My-Requests visit and shared by both -- one query, two consumers,
   so the picker's exclusions and the status page's history can never
   disagree about what state a subject is actually in. */
let MY_REQUESTS = [];
let SUBJECT_LOCKS = { locked: new Map(), resubmittable: new Map() };

async function fetchMyRequests() {
    if (PREVIEW) {
        // Sample requests only when the preview is opened with ?requests
        MY_REQUESTS = window.CL_PREVIEW?.REQUESTS ?? [];
        return MY_REQUESTS;
    }
    if (!supabase || !STUDENT_ROW_ID) {
        MY_REQUESTS = [];
        return MY_REQUESTS;
    }

    const select = (itemColumns, headColumns = '') => supabase
        .from('request')
        .select(`
            id, status, registrar_status, registrar_notes, ${headColumns}
            requested_term, requested_year, created_at, updated_at,
            request_item(id, subject_id, status, remarks, offering_id, ${itemColumns}subject:subject_id(code, title, units))
        `)
        .eq('student_id', STUDENT_ROW_ID)
        .order('created_at', { ascending: false });

    // The EDP result columns come from db/077. Until it is applied, ask without them rather than lose the page.
    // overload_units comes from db/147; before it is applied the page asks without it.
    let { data, error } = await select('edp_result, edp_reason, ', 'overload_units, ');
    if (error && /overload_/.test(error.message)) ({ data, error } = await select('edp_result, edp_reason, '));
    if (error && /edp_/.test(error.message)) ({ data, error } = await select(''));

    if (error) {
        console.warn('fetchMyRequests failed:', error.message);
        MY_REQUESTS = [];
        return MY_REQUESTS;
    }

    MY_REQUESTS = data ?? [];
    return MY_REQUESTS;
}

/* The card on Build your plan: ask the Dean for more units than the limit (db/147). When the approval arrives or changes, the
   assessment runs again with the new limit. */
/* What the card's unit bar shows: the base limit (without the approved extra), the extra, the units being taken now, and the units picked. */
function overloadLoad() {
    const base = Math.max(0, unitLimits().maxUnits - OVERLOAD_EXTRA);
    let selected = 0;
    try {
        selected = pickerCandidates().filter(e => SELECTED_SUBJECT_IDS.has(e.subject.id)).reduce((sum, e) => sum + (Number(e.subject.units) || 0), 0);
    } catch { selected = 0; }
    return { limit: base, extra: OVERLOAD_EXTRA, taking: Number(RESULT?.enrolledUnits) || 0, selected };
}
async function loadOverloadExtra() {
    if (PREVIEW || !supabase) return;
    OVERLOAD_EXTRA = await window.Overload?.approvedExtra(supabase, CURRENT_YEAR, CURRENT_TERM) ?? 0;
}
async function initOverloadCard() {
    const box = $('overload-card');
    if (!box || !window.Overload) return;
    if (OVERLOAD_UI) { await OVERLOAD_UI.reload(); return; }
    OVERLOAD_UI = await window.Overload.mountStudent(box, {
        supabase: PREVIEW ? null : supabase, year: CURRENT_YEAR, term: CURRENT_TERM,
        getCandidates: () => (RESULT?.eligible ?? []).map(e => ({ id: e.subject.id, code: e.subject.code, title: e.subject.title, units: Number(e.subject.units) || 0, inPlan: SELECTED_SUBJECT_IDS.has(e.subject.id),
            retake: !!e.retake, elective: e.subject.is_elective === true || e.subject.elective_type != null, yearLevel: e.subject.year_level ?? null, termNo: e.subject.term ?? null })),
        getContext: () => ({ yearLevel: Number(STUDENT?.year_level) || null, term: CURRENT_TERM }),
        getLoad: overloadLoad,
        onChange: async (extra, state) => {
            OVERLOAD_STATE = state
                ? { kind: state.kind, ids: new Set(((state.row && state.row.subject_ids) || []).map(Number)), id: state.row ? state.row.id : null }
                : { kind: 'none', ids: new Set(), id: null };
            if (extra !== OVERLOAD_EXTRA) {
                OVERLOAD_EXTRA = extra;
                RESULT = await runAssessment(STUDENT);
                renderStats();
                renderEligibility(STUDENT);
            }
            tickOverloadSubjects();
            if (currentView() === 'plan') { await loadRequestPicker(); OVERLOAD_UI?.setLoad(); }
        },
    });
}

/* The actual root-cause fix. The old picker only asked the engine "is
   this subject eligible right now" -- it never asked "do I already have
   an outstanding request for it." Since assess() only reads
   academic_record (passed/failed/enrolled), a submitted-but-not-yet-
   graded subject stays "eligible" forever and kept reappearing every
   time the picker re-rendered after a successful submit.

   For each subject, only the MOST RECENT request that touched it
   matters (requests are already sorted newest-first) -- an old
   rejected attempt must not re-unlock a subject that has since been
   resubmitted and is once again mid-flight.

   A subject lands in exactly one of two buckets:
     - locked: still awaiting the adviser, or approved by them (done: the
       adviser's approval is final). Neither is pickable again right now --
       hidden from Build Your Plan entirely.
     - resubmittable: Faculty rejected this specific subject, OR the
       Registrar sent the whole plan back (regardless of what this
       item's own status was) -- shown in the picker again, flagged
       with the reason, since the architecture's only path to "fix and
       resend" is a brand new submission (submit-advising-request only
       ever INSERTs; there is no edit-in-place). */
function computeSubjectLocks(myRequests) {
    const latestBySubject = new Map();

    for (const req of myRequests) {
        // A plan the student took back (db/113) holds nothing: its subjects can be requested again.
        if (req.status === 'withdrawn') continue;
        for (const item of req.request_item ?? []) {
            if (latestBySubject.has(item.subject_id)) continue;
            latestBySubject.set(item.subject_id, { req, item });
        }
    }

    const locked = new Map();
    const resubmittable = new Map();

    for (const [subjectId, { req, item }] of latestBySubject) {
        const wholePlanSentBack = req.registrar_status === 'rejected';
        const facultyRejectedItem = item.status === 'rejected';

        if (wholePlanSentBack) {
            resubmittable.set(subjectId,
                req.registrar_notes || 'Sent back by the Registrar.');
        } else if (facultyRejectedItem) {
            resubmittable.set(subjectId,
                item.remarks || 'Rejected by your adviser.');
        } else {
            locked.set(subjectId, {
                requestStatus: req.status,
                itemStatus: item.status,
                registrarStatus: req.registrar_status,
            });
        }
    }

    return { locked, resubmittable };
}

/* Shared by the picker, the count/unit display, and submission itself
   -- these three used to each recompute recommended+eligible
   separately (three chances to drift out of sync). Now there is one
   source of truth, filtered down to what's actually pickable. */
function pickerCandidates() {
    // The planned suggestion: sections already chosen so that nothing clashes.
    const recommended = personalised()?.recommended ?? [];
    const alsoEligible = (RESULT?.eligible ?? [])
        .filter(e => !recommended.some(r => r.subject.id === e.subject.id));
    const all = [...recommended, ...alsoEligible];

    // Only what can really be enrolled in this semester: eligible alone is not enough
    // (the department may not run it, or it belongs to the other semester).
    return all.filter(entry => entry.availableThisTerm !== false
        && !SUBJECT_LOCKS.locked.has(entry.subject.id));
}

/* Built from the same RESULT the rest of the dashboard already
   computed -- students choose from their real eligible/recommended
   list, never a separate, hand-typed set. The actual valid/flagged
   verdict on submission still comes from the server-side engine run
   in submit-advising-request -- this picker only decides what gets
   sent, not whether it will be accepted. */
async function loadRequestPicker() {
    const picker = $('req-picker');
    if (!picker) return;

    // The Auto-select card is always on this page. A result from an earlier press is cleared here.
    if ($('auto-plan-result')) $('auto-plan-result').hidden = true;
    if ($('swap-result')) $('swap-result').hidden = true;

    // Wishes from Cura are used once, on this load. They are dropped on the early exits below,
    // where the page already says why there is nothing to pick.
    const wishes = PENDING_WISHES;
    PENDING_WISHES = null;

    if (!RESULT) {
        picker.innerHTML = '<p class="dim">Your eligibility has not loaded yet.</p>';
        return;
    }

    await fetchMyRequests();
    SUBJECT_LOCKS = computeSubjectLocks(MY_REQUESTS);

    const candidates = pickerCandidates();

    if (!candidates.length) {
        const hasLocked = SUBJECT_LOCKS.locked.size > 0;
        picker.innerHTML = hasLocked
            ? `<p class="dim">
                 Nothing new to request right now -- everything eligible is
                 already part of a request awaiting a decision. Check
                 <a href="#myrequests">My requests</a> for status.
               </p>`
            : '<p class="dim">Nothing is currently eligible to request.</p>';
        return;
    }

    // SELECTED_SUBJECT_IDS never carries a subject that just became
    // locked (e.g. it was checked, then a page refresh picked up a
    // decision made elsewhere) -- drop anything no longer pickable
    // before rendering, so a stale selection can't be submitted.
    for (const id of [...SELECTED_SUBJECT_IDS]) {
        if (!candidates.some(c => c.subject.id === id)) SELECTED_SUBJECT_IDS.delete(id);
    }

    // The engine's own picks come first, with the reason it gave. The rest
    // of the eligible list is still choosable, just not vouched for.
    const suggestedIds = new Set((personalised()?.recommended ?? []).map(r => r.subject.id));
    const suggested = candidates.filter(c => suggestedIds.has(c.subject.id));
    const others    = candidates.filter(c => !suggestedIds.has(c.subject.id));

    const renderSchedule = (entry) => {
        const groups = groupSections(entry.sections);
        if (!groups.length) {
            return '<span class="req-sched is-none">No schedule posted yet</span>';
        }
        // One section: state it. Several: let the student choose.
        if (groups.length === 1) {
            return `<span class="req-sched">${escapeHtml(fmtSection(groups[0]))}</span>`;
        }
        // The section that will actually be sent: the student's pick, else the
        // planner's, else the first. (It used to show the first section even when
        // the planner had chosen another, so the box and the submission disagreed.)
        const chosen = chosenSection(entry)?.section ?? groups[0].section;
        return `
            <select class="req-section-pick" data-section-for="${entry.subject.id}"
                    aria-label="Section for ${escapeHtml(entry.subject.code)}">
                ${groups.map(g => `
                    <option value="${escapeHtml(g.section)}" ${g.section === chosen ? 'selected' : ''}>
                        ${escapeHtml(fmtSection(g))}
                    </option>`).join('')}
            </select>`;
    };

    const renderRow = (entry) => {
        const s = entry.subject;
        const rejected = SUBJECT_LOCKS.resubmittable.get(s.id);
        const why = suggestedIds.has(s.id) ? entry.reason : '';
        // A subject that must be taken together with another says so, even
        // when it is only "also eligible" and has no reason of its own.
        const pair = (entry.alongside ?? []).map(a => a.code).join(' and ');
        const pairLine = pair && !why.includes(pair) ? `Goes with ${pair}: take them in the same term.` : '';
        return `
            <label class="req-row" data-row-for="${s.id}">
                <input type="checkbox" data-subject-id="${s.id}"
                    ${SELECTED_SUBJECT_IDS.has(s.id) ? 'checked' : ''}>
                <span class="req-code">${escapeHtml(s.code)}</span>
                <span class="req-main">
                    <span class="req-title">${escapeHtml(s.title)}</span>
                    ${why ? `<span class="req-why">${escapeHtml(why)}</span>` : ''}
                    ${pairLine ? `<span class="req-why">${escapeHtml(pairLine)}</span>` : ''}
                    ${rejected ? `<span class="req-reject-reason">Sent back: ${escapeHtml(rejected)}</span>` : ''}
                    ${renderSchedule(entry)}
                    <span class="req-clash" hidden></span>
                </span>
                <span class="req-units">${s.units ?? ''} units</span>
                ${entry.override ? '<span class="pg-chip open unlock-pill">Unlocked by Dean</span>' : ''}
                ${overloadChip(s.id)}
                ${entry.retake ? '<span class="pg-chip danger">Retake</span>' : ''}
                ${rejected ? `<span class="pg-chip danger">Previously rejected</span>` : ''}
            </label>`;
    };

    const suggestedUnits = suggested
        .reduce((t, c) => t + (Number(c.subject.units) || 0), 0);

    picker.innerHTML = [
        suggested.length ? `
            <div class="req-group-head">
                <span><strong>Suggested for you</strong>
                    <span class="dim"> · ${suggested.length} subject${suggested.length === 1 ? '' : 's'}, ${suggestedUnits} units</span></span>
                <button type="button" class="link-btn" data-select-suggested>Select all suggested</button>
            </div>
            ${suggested.map(renderRow).join('')}` : '',
        others.length ? `
            <div class="req-group-head">
                <span><strong>${suggested.length ? 'Also eligible' : 'Eligible'}</strong>
                    <span class="dim"> · you can add these, but they are not part of your suggested load</span></span>
            </div>
            ${others.map(renderRow).join('')}` : '',
    ].join('');

    if (!requestsInitialized) {
        picker.addEventListener('change', (e) => {
            const pick = e.target.closest('select[data-section-for]');
            if (pick) {
                SELECTED_SECTIONS.set(Number(pick.dataset.sectionFor), pick.value);
                updateRequestCount();
                return;
            }

            const box = e.target.closest('input[type="checkbox"]');
            if (!box) return;

            const id = Number(box.dataset.subjectId);
            if (box.checked) SELECTED_SUBJECT_IDS.add(id);
            else SELECTED_SUBJECT_IDS.delete(id);

            updateRequestCount();
        });

        picker.addEventListener('click', (e) => {
            if (!e.target.closest('[data-select-suggested]')) return;

            // Only the rows in the suggested group, not everything on screen.
            const head = e.target.closest('.req-group-head');
            for (let el = head?.nextElementSibling; el && !el.classList.contains('req-group-head'); el = el.nextElementSibling) {
                const box = el.querySelector?.('input[type="checkbox"]');
                if (!box) continue;
                box.checked = true;
                SELECTED_SUBJECT_IDS.add(Number(box.dataset.subjectId));
            }
            updateRequestCount();
        });

        $('req-submit')?.addEventListener('click', onSubmitClick);
        $('auto-plan-btn')?.addEventListener('click', () => runAutoPlan());
        $('swap-suggest-btn')?.addEventListener('click', () => runSwapSuggestion());
        $('swap-result')?.addEventListener('click', (e) => { if (e.target.closest('[data-apply-swap]')) applySwapSuggestion(); });
        // Morning / Afternoon / Evening schedules: the same Auto-select, limited to that part of the day.
        document.querySelectorAll('[data-auto-period]').forEach(b => {
            b.addEventListener('click', () => {
                const period = b.dataset.autoPeriod;
                runAutoPlan(window.CurriculogicAutoPlan?.periodWishes(period) ?? null, period);
            });
        });
        requestsInitialized = true;
    }

    // The card is always shown. Its result box starts empty on each load.
    if ($('auto-plan-result')) $('auto-plan-result').hidden = true;

    updateRequestCount();

    if (wishes) runAutoPlan(wishes);
}

/* ---- Auto-select my plan ----
   shared/js/enrolment/autoplan.js does the choosing and the checking; this only feeds it
   what is on screen and shows the result. The checkboxes and section boxes are
   the same ones the student could have used by hand, so everything stays
   editable, and nothing is sent until Submit for review is pressed. */
let autoPlanBusy = false;

async function runAutoPlan(wishes = null, period = null) {
    if (!window.CurriculogicAutoPlan || !window.ScheduleConflicts) return;
    if (!RESULT) return;                     // nothing is loaded yet, so there is nothing to choose from
    if (autoPlanBusy) return;
    autoPlanBusy = true;

    // A short "scanning" screen so the tap visibly does something; the choosing
    // itself is instant. Skipped down to a blink when motion is reduced.
    const btn = $('auto-plan-btn');
    const box = $('auto-plan-result');
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (btn) btn.disabled = true;
    if (box) {
        box.className = 'auto-plan-result is-scanning';
        box.innerHTML = '<span class="auto-plan-spinner" aria-hidden="true"></span><p>Scanning, please wait…</p>';
        box.hidden = false;
    }
    await new Promise(r => setTimeout(r, reduce ? 250 : 1600));
    if (btn) btn.disabled = false;
    autoPlanBusy = false;

    const suggestedIds = new Set((personalised()?.recommended ?? []).map(r => r.subject.id));
    const cap = RESULT?.availableUnits ?? unitLimits().maxUnits;

    // With wishes, other eligible subjects may fill what is left, but only up to the load size the
    // student saved (light / regular / full); no saved size means the plain limit.
    const ceiling = personalised()?.preference?.ceiling;
    const fillCap = Number.isFinite(Number(ceiling)) && ceiling !== null
        ? Math.max(0, Number(ceiling) - (Number(RESULT?.enrolledUnits) || 0))
        : null;

    const plan = window.CurriculogicAutoPlan.buildAutoPlan({
        entries: pickerCandidates(),
        suggestedIds,
        cap,
        conflicts: window.ScheduleConflicts,
        wishes,
        fillCap,
        bestEffort: !!period,     // the time-of-day buttons give the closest plan, with the misses named
    });

    // The plan replaces whatever was picked before.
    SELECTED_SUBJECT_IDS.clear();
    for (const p of plan.picks) {
        SELECTED_SUBJECT_IDS.add(p.subjectId);
        if (p.section) SELECTED_SECTIONS.set(p.subjectId, p.section);
    }

    // Show it in the boxes the student already knows.
    document.querySelectorAll('#req-picker input[type="checkbox"][data-subject-id]').forEach(box => {
        box.checked = SELECTED_SUBJECT_IDS.has(Number(box.dataset.subjectId));
    });
    document.querySelectorAll('#req-picker select[data-section-for]').forEach(sel => {
        const section = SELECTED_SECTIONS.get(Number(sel.dataset.sectionFor));
        if (section) sel.value = section;
    });
    updateRequestCount();
    renderAutoPlanResult(plan, period);

    // Ready to read and submit.
    if (plan.picks.length) $('req-submit')?.focus({ preventScroll: false });
}

/* ---- Suggest a swap to cut vacant time ----
   shared/js/enrolment/vacanttime.js finds it; this feeds it the subjects the student has ticked and
   the sections they are in, then shows the answer. A swap moves one subject to another section of
   the same subject (lecture and lab together), only when nothing in the plan overlaps. "Apply" sets
   the same section boxes the student could have changed by hand. Nothing is sent. */
const fmtHours = (h) => `${Math.round(h * 10) / 10} h`;

function swapPlanPicks() {
    return pickerCandidates()
        .filter(entry => SELECTED_SUBJECT_IDS.has(entry.subject.id))
        .map(entry => ({
            subjectId: entry.subject.id,
            code: entry.subject.code,
            section: chosenSection(entry)?.section ?? null,
            sections: entry.sections ?? [],
        }));
}

/* The subjects already sent this term, with the meetings of the sections they were sent in. They count toward the
   vacant time and nothing may overlap them, but the swap never moves them. Pending and approved subjects only. */
async function sentMeetingsThisTerm() {
    try { await attachRequestSections(MY_REQUESTS); } catch (e) { console.warn('sections of sent subjects:', e.message); }
    const meetings = [];
    let subjects = 0;
    for (const r of MY_REQUESTS) {
        if (r.requested_term !== CURRENT_TERM || r.requested_year !== CURRENT_YEAR) continue;
        for (const i of r.request_item ?? []) {
            if (i.status === 'rejected' || !i._section || !SUBJECT_LOCKS.locked.has(i.subject_id)) continue;
            meetings.push(...i._section.meetings);
            subjects++;
        }
    }
    return { meetings, subjects };
}

async function runSwapSuggestion(afterApply = false) {
    const box = $('swap-result');
    if (!box || !window.CurriculogicVacantTime || !window.ScheduleConflicts) return;
    const picks = swapPlanPicks();
    if (!picks.length) {
        box.className = 'auto-plan-result';
        box.innerHTML = '<p>Pick your subjects first, or press Auto-select plan, then ask for a swap.</p>';
        box.hidden = false;
        return;
    }
    const sent = await sentMeetingsThisTerm();
    const res = window.CurriculogicVacantTime.suggestSwaps({ picks, fixed: sent.meetings, sc: window.ScheduleConflicts });
    const counted = sent.subjects
        ? `<p class="dim">Counting the ${sent.subjects} subject${sent.subjects === 1 ? '' : 's'} you already sent.</p>` : '';

    if (!res.swaps.length) {
        const nothing = res.status === 'no-gap';
        box.className = 'auto-plan-result' + (nothing ? ' is-ok' : '');
        box.innerHTML = afterApply
            ? `<p>Applied. Your vacant time is now ${escapeHtml(fmtHours(res.before))} a week, and no other swap would reduce it.</p>`
            : `<p>${escapeHtml(res.reason)}</p>`
              + (nothing || res.status === 'none-posted' ? '' : `<p class="dim">Vacant time now: ${escapeHtml(fmtHours(res.before))} a week.</p>`) + counted;
        box.hidden = false;
        return;
    }

    const lines = res.swaps.map(s => `
        <li>Take <strong>${escapeHtml(s.code)}</strong> in section <strong>${escapeHtml(s.to)}</strong>
            instead of ${escapeHtml(s.from)}: ${escapeHtml(s.meetings.map(fmtMeeting).join(' + '))}</li>`).join('');
    box.className = 'auto-plan-result is-ok';
    box.innerHTML = `
        <p>You have <strong>${escapeHtml(fmtHours(res.before))}</strong> of vacant time between classes each week.
           This swap brings it to <strong>${escapeHtml(fmtHours(res.after))}</strong>, saving ${escapeHtml(fmtHours(res.before - res.after))},
           with no overlaps and no subject repeated.</p>
        <ul class="auto-plan-left">${lines}</ul>${counted}
        <button type="button" class="btn-primary" data-apply-swap>Apply this swap</button>`;
    box.hidden = false;
    box._swaps = res.swaps;
}

function applySwapSuggestion() {
    const box = $('swap-result');
    const swaps = box?._swaps;
    if (!swaps?.length) return;
    for (const s of swaps) {
        SELECTED_SECTIONS.set(s.subjectId, s.to);
        const sel = document.querySelector(`#req-picker select[data-section-for="${s.subjectId}"]`);
        if (sel) sel.value = s.to;
    }
    box._swaps = null;
    updateRequestCount();
    runSwapSuggestion(true);
}

function renderAutoPlanResult(plan, period = null) {
    const box = $('auto-plan-result');
    if (!box) return;

    const left = plan.skipped.length ? `
        <p class="auto-plan-left-head">Left out</p>
        <ul class="auto-plan-left">${plan.skipped.map(s =>
            `<li><strong>${escapeHtml(s.code)}</strong> ${escapeHtml(s.reason)}</li>`).join('')}</ul>` : '';

    box.className = 'auto-plan-result ' + (plan.picks.length ? 'is-ok' : 'is-none');
    const asked = window.CurriculogicAutoPlan.describeWishes(plan.wishes);
    // A time-of-day button says so, without any clock time; a plan that came from Cura lists what it understood.
    const using = period
        ? `<p class="dim">Using the ${escapeHtml(period)} schedules you chose.</p>`
        : (asked.length ? `<p class="dim">Using what you asked Cura for: ${escapeHtml(asked.join(' · '))}.</p>` : '');
    box.innerHTML = `${using}<p>${escapeHtml(window.CurriculogicAutoPlan.summarize(plan))}</p>${left}`;
    box.hidden = false;
}

function updateRequestCount() {
    const count = SELECTED_SUBJECT_IDS.size;
    const label = $('req-count');
    const btn = $('req-submit');

    // Same filtered candidate list the picker rendered -- never a
    // separate lookup, so this can never disagree with what's checked.
    const candidates = pickerCandidates();
    const units = candidates
        .filter(entry => SELECTED_SUBJECT_IDS.has(entry.subject.id))
        .reduce((sum, entry) => sum + (Number(entry.subject.units) || 0), 0);

    // The engine works out the cap for this student from their curriculum,
    // net of units already being carried.
    const cap = RESULT?.availableUnits ?? unitLimits().maxUnits;
    const overCap = units > cap;
    OVERLOAD_UI?.setLoad();            // the unit bar in the Unit overload card follows the picked subjects

    if (label) {
        label.textContent = count
            ? `${count} subject${count === 1 ? '' : 's'} selected · ${units} of ${cap} units`
            : `Nothing selected yet · up to ${cap} units this term`;
        label.classList.toggle('over-cap', overCap);
    }

    const clashes = markScheduleClashes(candidates);

    const meter = $('req-meter');
    if (meter) {
        meter.style.width = (cap > 0 ? Math.min(100, (units / cap) * 100) : 0) + '%';
        meter.classList.toggle('over-cap', overCap);
    }
    // One banner for both warnings. A clash warns but does not block:
    // the unit cap is a hard rule, a timetable overlap is the student's
    // call (and Faculty can still see it), so only the cap disables Submit.
    const box = $('req-msg');
    if (overCap) {
        showMsg('req-msg', `That is ${units - cap} unit${units - cap === 1 ? '' : 's'} over your ${cap}-unit limit for this term. Deselect a subject to submit.`);
    } else if (clashes > 0) {
        showMsg('req-msg', `${clashes} schedule clash${clashes === 1 ? '' : 'es'} in your picks. Choose a different section, or check with your adviser.`);
    } else if (box?.dataset.planMsg) {
        showMsg('req-msg', '');
    }
    if (box) box.dataset.planMsg = (overCap || clashes > 0) ? '1' : '';
    if (btn) btn.disabled = count === 0 || overCap;
}

/* Marks each selected subject that overlaps another selected one, and
   returns how many pairs clash. Reads the DOM rows the picker rendered,
   so it needs no state of its own. */
function markScheduleClashes(candidates) {
    const picked = candidates
        .filter(c => SELECTED_SUBJECT_IDS.has(c.subject.id))
        .map(c => ({ entry: c, section: chosenSection(c) }))
        .filter(p => p.section);

    const clashWith = new Map();   // subjectId -> [codes it overlaps]
    let pairs = 0;

    for (let i = 0; i < picked.length; i++) {
        for (let j = i + 1; j < picked.length; j++) {
            const overlap = picked[i].section.meetings.some(a =>
                picked[j].section.meetings.some(b => meetingsClash(a, b)));
            if (!overlap) continue;

            pairs++;
            for (const [x, y] of [[picked[i], picked[j]], [picked[j], picked[i]]]) {
                const id = x.entry.subject.id;
                if (!clashWith.has(id)) clashWith.set(id, []);
                clashWith.get(id).push(y.entry.subject.code);
            }
        }
    }

    document.querySelectorAll('#req-picker [data-row-for]').forEach(row => {
        const id = Number(row.dataset.rowFor);
        const note = row.querySelector('.req-clash');
        const hit = clashWith.get(id);
        row.classList.toggle('has-clash', !!hit);
        if (!note) return;
        note.hidden = !hit;
        note.textContent = hit ? `Overlaps with ${hit.join(', ')}` : '';
    });

    return pairs;
}

/* The Submit button. A student who already has subjects with the adviser this term is making a second request: that is
   allowed, but usually a slip, so ask first (shared/js/enrolment/sentplan.js). Cura's "send this plan" has its own question. */
async function onSubmitClick() {
    const sent = window.CurriculogicSentPlan?.countThisTerm(MY_REQUESTS, CURRENT_TERM, CURRENT_YEAR) ?? { subjects: 0 };
    if (sent.subjects > 0 && !window.confirm(window.CurriculogicSentPlan.secondRequestNote(sent.subjects))) return;
    return submitAdvisingRequest();
}

async function submitAdvisingRequest() {
    if (!SELECTED_SUBJECT_IDS.size || !supabase) return;

    const btn = $('req-submit');
    if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }

    // The live submit-advising-request function reads `items` (objects
    // with subjectId/offeringId) plus `term`/`year` -- it does NOT read
    // a flat `subjectIds` array. Sending the wrong shape doesn't error
    // loudly; the function's own `Array.isArray(selections)` guard just
    // sees undefined and returns "Select at least one subject." for
    // every submission, no matter what was actually checked. Built from
    // the same filtered candidates the picker rendered, so the offering
    // sent always matches what was shown on screen, and a locked
    // subject can never be included even from a stale selection.
    const candidates = pickerCandidates();

    const items = [...SELECTED_SUBJECT_IDS]
        .filter(id => candidates.some(c => c.subject.id === id))
        .map(subjectId => {
            const entry = candidates.find(c => c.subject.id === subjectId);
            // The offering sent is the section the student chose in the
            // picker (the first one if only one exists). A subject with no
            // offering this term goes through with offeringId: null -- the
            // server accepts that; Faculty just sees no schedule attached
            // and would need to follow up.
            return { subjectId, offeringId: chosenSection(entry)?.offeringId ?? null };
        });

    if (!items.length) {
        // Everything checked became locked between render and click --
        // someone else (another tab, a decision made elsewhere) moved
        // faster than this page. Refresh rather than send an empty
        // request the server would just reject anyway.
        showMsg('req-msg', 'Those subjects are no longer available to request. Refreshing…');
        SELECTED_SUBJECT_IDS.clear();
        if (btn) { btn.disabled = true; btn.textContent = 'Submit for review'; }
        await loadRequestPicker();
        return { ok: false, message: 'Those subjects are no longer available to request.' };
    }

    // A subject with no section posted cannot be sent: the enrollment form would have no schedule, EDP code or room.
    // The server refuses it too (so does the app); this says so before anything is sent.
    const noSection = items.filter(i => i.offeringId == null)
        .map(i => candidates.find(c => c.subject.id === i.subjectId)?.subject.code).filter(Boolean);
    if (noSection.length) {
        const msg = `No section is posted yet for: ${noSection.join(', ')}. The schedule for this term is not posted, so these cannot be sent. Try again once the schedule is posted.`;
        showMsg('req-msg', msg);
        if (btn) { btn.disabled = false; btn.textContent = 'Submit for review'; }
        return { ok: false, message: msg };
    }

    try {
        const { data, error } = await supabase.functions.invoke('submit-advising-request', {
            body: { items, term: CURRENT_TERM, year: CURRENT_YEAR },
        });

        if (error) {
            let serverMessage = null;
            try {
                const body = await error.context?.json?.();
                serverMessage = body?.error ?? null;
            } catch (_) {}
            showMsg('req-msg', serverMessage || 'Could not submit your request. Please try again.');
            return { ok: false, message: serverMessage || 'Could not submit your request. Please try again.' };
        }

        const flagged = data.flaggedCount ?? 0;
        const total = data.items?.length ?? 0;

        showMsg(
            'req-msg',
            flagged
                ? `Submitted. ${flagged} of ${total} subject${total === 1 ? '' : 's'} were flagged for your adviser to review.`
                : `Submitted. All ${total} subject${total === 1 ? '' : 's'} checked out cleanly.`,
            'success',
        );

        SELECTED_SUBJECT_IDS.clear();
        await loadRequestPicker();

        // What was just submitted is now with the adviser: Cura's picture of the
        // student follows, so it stops suggesting those subjects.
        if (chatInitialized) {
            const summary = summarizeForExplanation(personalised(), STUDENT?.first_name, { inRequestIds: [...SUBJECT_LOCKS.locked.keys()] });
            window.EligibilityChat?.updateSummary(summary);
            CHAT_SUMMARY = summary;
            renderChatContext(summary);
            showChatFollowUps(null);
        }

        return { ok: true, total, flagged };

    } catch (err) {
        console.warn('submitAdvisingRequest threw:', err);
        showMsg('req-msg', 'Could not reach the server. Please try again.');
        return { ok: false, message: 'Could not reach the server. Please try again.' };
    } finally {
        if (btn) { btn.disabled = SELECTED_SUBJECT_IDS.size === 0; btn.textContent = 'Submit for review'; }
    }
}

/* One-stage status: the adviser reviews per subject, and once every item has a
   decision the whole request is approved, partly approved or rejected. That
   is final: the Registrar is not a second approval (shared/js/enrolment/requeststatus.js).
   An old plan the Registrar once sent back keeps a second, red chip. */
function requestStages(r) {
    return window.CurriculogicRequestStatus.stages(r);
}

/* ---- Withdraw a plan the adviser has not started on (db/113_withdraw_request.sql) ----
   The rule lives in the database (withdraw_my_request): own request, still 'submitted', nothing decided. The button
   only shows when requeststatus.js's canWithdraw agrees, and the database has the last word. */
let WITHDRAW_DIALOG = null;
function askWithdrawConfirm() {
    if (!WITHDRAW_DIALOG) {
        WITHDRAW_DIALOG = document.createElement('dialog');
        WITHDRAW_DIALOG.className = 'rej-dlg';           // the same dialog look as the adviser's reject box
        WITHDRAW_DIALOG.setAttribute('aria-labelledby', 'wd-title');
        document.body.appendChild(WITHDRAW_DIALOG);
    }
    const dlg = WITHDRAW_DIALOG;
    dlg.innerHTML = `
        <form class="rej-form" novalidate>
            <header class="rej-head">
                <div><h2 id="wd-title">Withdraw this request?</h2>
                    <p class="rej-sub">Your adviser will no longer see this plan.</p></div>
                <button type="button" class="rej-x" data-wd-cancel aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </header>
            <div class="rej-body">
                <p class="rej-hint">The subjects in it are free again, so you can build a new plan and send it. The withdrawn request stays in your list as "Withdrawn".</p>
            </div>
            <footer class="rej-foot">
                <button type="button" class="btn-small" data-wd-cancel>Keep it</button>
                <button type="button" class="btn-small rej-ok" data-wd-ok>Withdraw</button>
            </footer>
        </form>`;
    return new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (done) return; done = true; if (dlg.open) dlg.close(); resolve(v); };
        dlg.querySelectorAll('[data-wd-cancel]').forEach(b => b.addEventListener('click', () => finish(false)));
        dlg.querySelector('[data-wd-ok]').addEventListener('click', () => finish(true));
        dlg.querySelector('form').addEventListener('submit', (e) => e.preventDefault());
        dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); }, { once: true });
        dlg.addEventListener('close', () => finish(false), { once: true });
        if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    });
}

const WITHDRAW_WHY = {
    not_found:        'This request could not be found.',
    not_waiting:      'This request is no longer waiting for your adviser, so it cannot be withdrawn.',
    already_reviewed: 'Your adviser has just started on this request, so it can no longer be withdrawn.',
};

async function withdrawRequest(requestId, btn) {
    if (PREVIEW || !supabase || !Number.isInteger(requestId)) return;
    const box = `withdraw-msg-${requestId}`;
    showMsg(box, '');
    if (!(await askWithdrawConfirm())) return;

    if (btn) btn.disabled = true;
    const { data, error } = await supabase.rpc('withdraw_my_request', { p_request_id: requestId });
    if (error || !data?.ok) {
        if (error) console.warn('withdraw failed:', error.message);
        showMsg(box, error ? 'Could not withdraw the request. Please try again.' : (WITHDRAW_WHY[data?.reason] ?? 'Could not withdraw the request.'));
        if (btn) btn.disabled = false;
        // The page was out of date (the adviser has started, or it is already closed): show the real state.
        if (!error) await loadRequestHistory();
        return;
    }
    // Withdrawn: the plan page's locks follow the request list, so refresh what depends on it too.
    SUBJECT_LOCKS = computeSubjectLocks(await fetchMyRequests());
    await loadRequestHistory();
    showMsg(`withdraw-msg-${requestId}`, '');
}

// request_item.status is 'valid'/'flagged' from the engine's own
// verdict at submission, then becomes 'approved'/'rejected' once
// Faculty actually reviews it -- the old check here only recognized
// 'valid', so a Faculty-approved item was rendered in the same red
// "danger" chip as a rejected one.
function itemStatusChip(status) {
    if (status === 'valid' || status === 'approved') return 'ok';
    if (status === 'rejected') return 'danger';
    return 'info';   // 'flagged' -- awaiting Faculty's decision
}

document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-sheet]');
    if (btn) printEnrollmentSheet(btn.dataset.sheet);

    // The university's own UC-Form 1A, so a student who lost the printed one can print it again.
    const formBtn = e.target.closest('[data-uc-form]');
    if (formBtn) printUcForm(formBtn);

    const withdrawBtn = e.target.closest('[data-withdraw]');
    if (withdrawBtn) withdrawRequest(Number(withdrawBtn.dataset.withdraw), withdrawBtn);
});

async function printUcForm(btn) {
    const msg = btn.closest('.req-sheet')?.querySelector('[data-uc-form-msg]');
    const say = (text, cls) => { if (msg) { msg.textContent = text; msg.className = `msg ${cls ?? ''}`; } };
    if (PREVIEW) return say('The form prints from live data, so it is not shown in preview.', '');
    if (!window.EnrollmentForm) return say('Could not open the print view.', 'error');
    say('', '');
    btn.disabled = true;
    try {
        const result = await window.EnrollmentForm.printApprovedRequest(supabase, btn.dataset.ucForm);
        if (!result.ok) say(result.error, 'error');
        else loadUcFormHistory(btn.closest('.req-sheet'));
    } finally {
        btn.disabled = false;
    }
}

/* "Printed 3 times. Last: ..." under the button (db/092). Read when a request card is opened and after each print. */
function loadUcFormHistory(sheet) {
    const el = sheet?.querySelector('[data-uc-form-history]');
    if (el && !PREVIEW) window.EnrollmentForm?.showHistory(supabase, el.dataset.ucFormHistory, el);
}
document.addEventListener('toggle', (e) => {
    const card = e.target;
    if (card?.matches?.('details.req-card') && card.open) loadUcFormHistory(card.querySelector('.req-sheet'));
}, true);

/* EDP office result
   After the student takes the enrolment form to the EDP office, they tell this page which subjects were
   turned down and why (db/077_edp_results.sql, shared/js/enrolment/edpresult.js). It changes only their own plan:
   it never closes a section for other students, and the system cannot see what EDP really decided, so
   everything here is the student's own report. For each subject turned down the page says what to do next
   and lists other sections (or other subjects) that do not clash with the rest of the plan. */

const EDP_RESULT_CHOICES = [['', 'Not reported yet'], ['accepted', 'Accepted'], ['rejected', 'Turned down']];

function edpResultSummary(rows) {
    const rejected = rows.filter(x => x.result === 'rejected').length;
    const accepted = rows.filter(x => x.result === 'accepted').length;
    if (!rejected && !accepted) return 'Nothing reported yet';
    return [accepted ? `${accepted} accepted` : '', rejected ? `${rejected} turned down` : ''].filter(Boolean).join(' · ');
}

/* What to do about the subjects turned down: the reason's next step, and where there is one, other sections. */
function edpNextStepsHtml(request) {
    const ER = window.EdpResult;
    const rows = ER.checklistRows(request).filter(x => x.result === 'rejected');
    if (!rows.length) return '';

    const rejectedIds = new Set(rows.map(x => x.itemId));
    const kept = (request.request_item ?? []).filter(i => i.status === 'approved' && !rejectedIds.has(i.id));
    const keptUnits = kept.reduce((t, i) => t + (Number(i.subject?.units) || 0), 0);
    const limit = Number(RESULT?.maxUnits) || unitLimits().maxUnits;
    const room = Math.max(0, limit - keptUnits - (Number(RESULT?.enrolledUnits) || 0));
    const eligible = (RESULT?.eligible ?? []).filter(e => !SUBJECT_LOCKS.locked.has(e.subject.id));

    const alts = ER.alternatives({
        request, rejected: rejectedIds, eligible, room,
        fullKeys: ER.fullKeys(MY_REQUESTS), timeOfDay: PREFS.timeOfDay ?? null,
    });

    const list = rows.map(x => {
        const alt = alts.get(x.itemId) ?? { sameSubject: [], replacements: [] };
        let more = '';
        if (ER.needsNewSection(x.reason)) {
            if (alt.sameSubject.length) {
                more = `<p class="edp-alt-head">Other sections of ${escapeHtml(x.code)} that fit your plan:</p>
                    <ul>${alt.sameSubject.map(g => `<li>${escapeHtml(fmtSection(g))}</li>`).join('')}</ul>
                    <p class="dim">Use "Switch a section" below, then print the enrollment form again and have it signed again. You do not need your adviser’s approval to change section.</p>`;
            } else if (alt.replacements.length) {
                more = `<p class="edp-alt-head">No other section of ${escapeHtml(x.code)} fits without a clash. These subjects are open to you and fit:</p>
                    <ul>${alt.replacements.map(r => `<li><strong>${escapeHtml(r.code)}</strong> ${escapeHtml(r.title)} (${escapeHtml(r.units)} units): ${escapeHtml(fmtSection(r.group))}</li>`).join('')}</ul>
                    <p class="dim">Taking a different subject is a change to your plan: tell your adviser.</p>`;
            } else {
                more = `<p class="dim">No other section or subject fits without a clash. Ask your adviser, or ask Cura.</p>`;
            }
        }
        return `<li>
            <strong>${escapeHtml(x.code)}</strong> <span class="dim">${escapeHtml(x.title)}</span>
            <div class="edp-reason">${escapeHtml(ER.reasonLabel(x.reason))}</div>
            <p>${escapeHtml(ER.nextStep(x.reason))}</p>
            ${more}
        </li>`;
    }).join('');

    return `<div class="edp-next"><strong>What to do next</strong><ul class="edp-next-list">${list}</ul></div>`;
}

/* Switch a subject to another section without going back to the adviser (db/079_move_item_section.sql). Only
   sections that do not clash with the rest of the plan are listed; the database checks the rest. */
function switchSectionHtml(request) {
    const ER = window.EdpResult;
    const full = ER.fullKeys(MY_REQUESTS);
    const blocks = (request.request_item ?? [])
        .filter(i => i.status === 'approved' && i._section)
        .map(i => ({ i, opts: ER.moveOptions({ request, item: i, fullKeys: full }) }))
        .filter(x => x.opts.length);
    if (!blocks.length) return '';

    const list = blocks.map(({ i, opts }) => `<li>
            <strong>${escapeHtml(i.subject?.code ?? '')}</strong> <span class="dim">now in ${escapeHtml(i._section.section)}</span>
            <ul class="switch-options">${opts.map(o => `<li>
                <span>${escapeHtml(fmtSection(o.group))}</span>
                <button type="button" class="btn-small" data-switch-item="${i.id}" data-switch-offering="${o.offeringId}" data-switch-section="${escapeHtml(o.group.section)}">Switch</button>
            </li>`).join('')}</ul>
        </li>`).join('');

    return `<div class="edp-next switch-box"><strong>Switch a section</strong>
        <p class="dim">Pick another section of the same subject. It does not clash with the rest of your plan. Your adviser is only told, nothing needs their approval. After you switch, print the enrollment form again (above) and have it signed again, because the signed copy shows the old section.</p>
        <ul class="edp-next-list">${list}</ul>
        <span class="msg" data-switch-msg role="status"></span></div>`;
}

async function switchSection(btn) {
    const panel = btn.closest('.edp-panel');
    const msg = panel?.querySelector('[data-switch-msg]');
    const say = (text, cls) => { if (msg) { msg.textContent = text; msg.className = `msg ${cls ?? ''}`; } };

    // two taps: the first asks, the second does it
    if (btn.dataset.armed !== '1') {
        panel.querySelectorAll('[data-switch-item][data-armed]').forEach(b => { b.dataset.armed = ''; b.textContent = 'Switch'; });
        btn.dataset.armed = '1';
        btn.textContent = 'Tap again to switch';
        say('', '');
        return;
    }

    const itemId = Number(btn.dataset.switchItem);
    const offeringId = Number(btn.dataset.switchOffering);
    const requestId = panel.dataset.edpRequest;
    btn.disabled = true;
    say('Switching…', '');

    if (!PREVIEW) {
        const { data, error } = await supabase.rpc('move_request_item_section', { p_item_id: itemId, p_new_offering_id: offeringId });
        if (error) {
            console.warn('move_request_item_section failed:', error.message);
            say('Could not switch: ' + error.message, 'error');
            btn.disabled = false; btn.dataset.armed = ''; btn.textContent = 'Switch';
            return;
        }
        say(`Switched to ${data?.to_section ?? btn.dataset.switchSection}. Print the enrollment form again and have it signed again.`, 'success');
    }

    // keep the page's copy in step, then redraw the panel with the new section
    const request = REQUESTS_ON_PAGE.find(r => String(r.id) === String(requestId));
    const item = (request?.request_item ?? []).find(i => i.id === itemId);
    const group = (item?._allSections ?? []).find(g => g.section === btn.dataset.switchSection);
    if (item && group) {
        item.offering_id = offeringId;
        item._section = group;
        item.edp_result = null; item.edp_reason = null;
    }
    // draw the whole page again so the table above shows the new section too, keeping the same cards open
    const open = new Set([...document.querySelectorAll('details.req-card[open]')].map(d => d.dataset.reqId));
    open.add(String(requestId));
    await loadRequestHistory();
    document.querySelectorAll('details.req-card').forEach(d => { if (open.has(d.dataset.reqId)) d.open = true; });
    const panelNow = document.querySelector(`.edp-panel[data-edp-request="${requestId}"]`);
    if (panelNow) panelNow.open = true;
    const note = panelNow?.querySelector('[data-switch-msg]') ?? panelNow?.querySelector('[data-edp-msg]');
    if (note) { note.textContent = `Switched to ${btn.dataset.switchSection}. Print the enrollment form again and have it signed again: the old signed copy shows the old section.`; note.className = 'msg success'; }
}

function edpResultPanel(request) {
    const ER = window.EdpResult;
    if (!ER) return '';
    const rows = ER.checklistRows(request);
    if (!rows.length) return '';

    const anyRejected = rows.some(x => x.result === 'rejected');
    const body = rows.map(x => `
        <tr data-item="${x.itemId}">
            <td><span class="req-code">${escapeHtml(x.code)}</span><span class="req-item-title">${escapeHtml(x.title)}</span></td>
            <td class="dim">${escapeHtml(x.section ?? '—')}${x.edp.length ? ` · EDP ${escapeHtml(x.edp.join(' + '))}` : ''}</td>
            <td><select data-edp-result aria-label="What happened to ${escapeHtml(x.code)}">
                ${EDP_RESULT_CHOICES.map(([v, l]) => `<option value="${v}" ${(x.result ?? '') === v ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
            </select></td>
            <td><select data-edp-reason aria-label="Why ${escapeHtml(x.code)} was turned down" ${x.result === 'rejected' ? '' : 'hidden'}>
                <option value="">Choose a reason</option>
                ${ER.REASONS.map(r => `<option value="${r.value}" ${escapeHtml(x.reason === r.value ? 'selected' : '')}>${escapeHtml(r.label)}</option>`).join('')}
            </select></td>
        </tr>`).join('');

    return `
        <details class="edp-panel" data-edp-request="${request.id}" ${anyRejected ? 'open' : ''}>
            <summary><strong>EDP office result</strong> <span class="dim">${escapeHtml(edpResultSummary(rows))}</span></summary>
            <p class="dim">Did the EDP office turn a subject down? Tell us which and why, and we will show what to do next.
                This only changes your own plan. It does not close a section for other students.</p>
            <div class="table-wrap">
                <table class="data-table edp-table">
                    <thead><tr><th>Subject</th><th>Section</th><th>What happened</th><th>Why</th></tr></thead>
                    <tbody>${body}</tbody>
                </table>
            </div>
            <div class="edp-actions">
                <button type="button" class="btn-accent" data-edp-save="${request.id}">Save</button>
                <span class="msg" data-edp-msg role="status"></span>
            </div>
            ${edpNextStepsHtml(request)}
            ${switchSectionHtml(request)}
        </details>`;
}

/* Redraws one request's panel after a save, keeping the rest of the page where it is. */
function redrawEdpPanel(requestId) {
    const request = REQUESTS_ON_PAGE.find(r => String(r.id) === String(requestId));
    const old = document.querySelector(`.edp-panel[data-edp-request="${requestId}"]`);
    if (!request || !old) return;
    const holder = document.createElement('div');
    holder.innerHTML = edpResultPanel(request);
    const fresh = holder.firstElementChild;
    fresh.open = true;
    old.replaceWith(fresh);
}

async function saveEdpResults(requestId, btn) {
    const ER = window.EdpResult;
    const panel = btn.closest('.edp-panel');
    const msg = panel?.querySelector('[data-edp-msg]');
    const say = (text, cls) => { if (msg) { msg.textContent = text; msg.className = `msg ${cls ?? ''}`; } };

    const choices = [...panel.querySelectorAll('tr[data-item]')].map(tr => ({
        itemId: Number(tr.dataset.item),
        result: tr.querySelector('[data-edp-result]').value || null,
        reason: tr.querySelector('[data-edp-reason]').value || null,
    }));

    const bad = ER.problems(choices);
    if (bad.length) { say(bad[0].message, 'error'); return; }

    btn.disabled = true;
    say('Saving…', '');

    if (!PREVIEW) {
        const { error } = await supabase.rpc('report_edp_results', { p_results: ER.payload(choices) });
        if (error) {
            console.warn('report_edp_results failed:', error.message);
            say('Could not save: ' + error.message, 'error');
            btn.disabled = false;
            return;
        }
    }

    // Keep the page's copy in step, so nothing has to be fetched again.
    const request = REQUESTS_ON_PAGE.find(r => String(r.id) === String(requestId));
    for (const c of choices) {
        const item = (request?.request_item ?? []).find(i => i.id === c.itemId);
        if (!item) continue;
        item.edp_result = c.result;
        item.edp_reason = c.result === 'rejected' ? c.reason : null;
    }
    redrawEdpPanel(requestId);
    const fresh = document.querySelector(`.edp-panel[data-edp-request="${requestId}"] [data-edp-msg]`);
    if (fresh) { fresh.textContent = 'Saved.'; fresh.className = 'msg success'; }
}

document.addEventListener('click', (e) => {
    const save = e.target.closest('[data-edp-save]');
    if (save) saveEdpResults(save.dataset.edpSave, save);
    const sw = e.target.closest('[data-switch-item]');
    if (sw) switchSection(sw);
});

/* A reason is asked for only when a subject is marked turned down. */
document.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-edp-result]');
    if (!sel) return;
    const reason = sel.closest('tr')?.querySelector('[data-edp-reason]');
    if (reason) reason.hidden = sel.value !== 'rejected';
});

/* The requests drawn on the My requests page, so the Enrolment sheet button can find its request. */
let REQUESTS_ON_PAGE = [];

/* Builds and prints the Enrolment sheet of one approved request: its subjects with EDP codes, and for each a
   couple of backup sections that do not clash with the rest of the plan (shared/js/schedule/backupsections.js). */
function printEnrollmentSheet(requestId) {
    const request = REQUESTS_ON_PAGE.find(r => String(r.id) === String(requestId));
    if (!request || !window.EnrollmentSheet || !window.BackupSections) return;

    const kept = (request.request_item ?? []).filter(i => i.status !== 'rejected' && i._section);
    const plan = kept.map(i => ({ code: i.subject?.code ?? '', chosen: i._section.section, sections: i._allSections ?? [i._section] }));
    const backups = window.BackupSections.backupsFor(plan, { timeOfDay: PREFS.timeOfDay ?? null });

    const sheet = window.EnrollmentSheet.build({
        items: kept.map(i => ({
            code: i.subject?.code ?? '',
            title: i.subject?.title ?? '',
            units: i.subject?.units,
            section: i._section,
            backups: backups.get(i.subject?.code ?? '') ?? [],
        })),
    });

    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) {
        const msg = $('req-msg');
        if (msg) { msg.textContent = 'The print window was blocked. Allow pop-ups for this site.'; msg.className = 'msg error'; }
        return;
    }
    w.document.write(window.EnrollmentSheet.html(sheet, {
        student: { name: [STUDENT?.first_name, STUDENT?.last_name].filter(Boolean).join(' '), id: STUDENT?.student_id },
        program: programName(STUDENT),
        college: window.CurriculogicPrograms?.collegeOf(STUDENT?.program_id, '') ?? '',
        yearLevel: Number(STUDENT?.year_level) || null,
        term: { number: request.requested_term, year: request.requested_year },
        ref: window.CurriculogicRequestRef?.format(request.id, request.created_at) ?? '',
    }));
    w.document.close();
    w.onload = () => { w.focus(); w.print(); };
    setTimeout(() => { try { w.focus(); w.print(); } catch (e) { /* closed */ } }, 400);
}

/* Full-page status view (the "My requests" nav item) -- reuses the
   same fetchMyRequests() query the picker uses, rather than a second,
   separately-limited query that could show a different set of requests
   than what the picker just used to decide locks. Not capped to 5:
   this is now its own page, not a small dashboard card, so the
   student's whole history is the point of visiting it. */
/* How an item reads to the student. The engine's own words (valid, flagged)
   mean "waiting for the adviser", so that is what is said. */
function requestItemChip(status) {
    switch (status) {
        case 'approved': return { cls: 'ok',   label: 'Approved' };
        case 'rejected': return { cls: 'bad',  label: 'Sent back' };
        case 'flagged':  return { cls: 'info', label: 'In review \u00b7 flagged' };
        default:         return { cls: 'info', label: 'In review' };
    }
}

const REQ_PILL = { ok: 'ok', info: 'info', danger: 'bad', muted: 'muted' };   // requeststatus.js chip -> pill

function requestTitle(r) {
    const y = Number(r.requested_year);
    if (!r.requested_term) return 'Advising request';
    return termLabel(r.requested_term) + (y ? ` \u00b7 AY ${y}\u2013${y + 1}` : '');
}

const longDate = (iso) => new Date(iso).toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });

/* The three steps of a request, and where it has got to. */
function requestSteps(r) {
    const RS = window.CurriculogicRequestStatus;
    // A plan the student took back never reached a decision: two steps, ending on "Withdrawn".
    if (RS.withdrawn(r)) return [{ label: 'Submitted', cls: 'is-done' }, { label: 'Withdrawn', cls: 'is-current' }];
    let last = { label: 'Decision', cls: '' };
    if (RS.sentBack(r))                      last = { label: 'Sent back by the Registrar', cls: 'is-bad' };
    else if (r.status === 'rejected')        last = { label: 'Sent back', cls: 'is-bad' };
    else if (r.status === 'partially_approved') last = { label: 'Partly approved', cls: 'is-done' };
    else if (r.status === 'approved')        last = { label: 'Approved', cls: 'is-done' };
    return [
        { label: 'Submitted', cls: 'is-done' },
        { label: 'Adviser review', cls: RS.waiting(r) ? 'is-current' : 'is-done' },
        last,
    ];
}

/* Fills item._section (the section the subject was submitted with, with all of
   its meetings) for every item that has an offering. Two small reads: the
   offering each item points at, then every meeting of that section. */
async function attachRequestSections(requests) {
    const items = requests.flatMap(r => r.request_item ?? []).filter(i => i.offering_id && !i._section);
    if (!items.length || !window.ScheduleConflicts) return;

    let rows = [];
    let picked = [];
    if (PREVIEW) {
        rows = window.CL_PREVIEW?.OFFERINGS ?? [];
        picked = rows;
    } else if (supabase) {
        const ids = [...new Set(items.map(i => i.offering_id))];
        const first = await supabase.from('subject_offering')
            .select('id, subject_id, section, academic_year, term').in('id', ids);
        picked = first.data ?? [];
        const subjectIds = [...new Set(picked.map(o => o.subject_id))];
        if (subjectIds.length) {
            const all = await supabase.from('subject_offering')
                .select('id, subject_id, section, academic_year, term, meeting_type, schedule_days, start_time, end_time, edp_code, is_open')
                .in('subject_id', subjectIds);
            rows = all.data ?? [];
        }
    }

    const byId = new Map(picked.map(o => [o.id, o]));
    for (const item of items) {
        const o = byId.get(item.offering_id);
        if (!o) continue;
        // the same section in the same term: a section name comes back every term
        const meetings = rows.filter(x => x.subject_id === o.subject_id && x.section === o.section
            && x.academic_year === o.academic_year && x.term === o.term);
        item._section = window.ScheduleConflicts.groupSections(meetings)[0] ?? null;
        // the Department closed the section this plan holds: said on the request, never offered as a backup
        item._sectionClosed = meetings.length > 0 && meetings.every(m => m.is_open === false);
        // every OPEN section of that subject in that term (and the one in the plan), for backups and alternatives
        const sameTerm = rows.filter(x => x.subject_id === o.subject_id && x.academic_year === o.academic_year && x.term === o.term);
        item._allSections = window.ScheduleConflicts.groupSections(
            window.EdpResult ? window.EdpResult.openRows(sameTerm, o.section) : sameTerm);
    }
}

/* Full-page status view (the "My requests" nav item) -- reuses the
   same fetchMyRequests() query the picker uses, rather than a second,
   separately-limited query that could show a different set of requests
   than what the picker just used to decide locks. Not capped: this is
   its own page, so the student's whole history is the point of visiting it.
   The newest request is open; older ones are folded away. */
/* The Overview under each request on My requests (shared/js/enrolment/planoverview.js, the student's wording, no
   grades): what the student has passed, mapped to what they asked for, with the status of each and what to do about a
   subject that will be or was sent back. Uses the student's own record and the curriculum already on this page.
   A failed lookup just means no map: the request itself is shown as before. */
async function studentOverviews(requests) {
    const out = new Map();
    const PO = window.CurriculogicPlanOverview;
    if (!PO || !window.CurricuLogicEngine || !STUDENT) return out;
    try {
        await loadRecords();
        const kb = await loadKnowledgeBase(STUDENT);
        if (!kb || !(kb.subjects ?? []).length) return out;
        for (const r of requests) {
            const items = r.request_item ?? [];
            if (!items.length || r.status === 'withdrawn') continue;   // a withdrawn plan has no map to draw
            out.set(r.id, PO.html(PO.build({
                items, records: RECORDS, kb, engine: window.CurricuLogicEngine,
                request: { term: r.requested_term, year: r.requested_year },
                audience: 'student',
                yearLevel: STUDENT.year_level,
                termLabel: (t) => termLabel(t),
            })));
        }
    } catch (e) {
        console.warn('request overview failed:', e?.message ?? e);
    }
    return out;
}

async function loadRequestHistory() {
    const body = $('myrequests-body');
    if (!body || !STUDENT) return;
    if (!PREVIEW && !supabase) return;

    body.innerHTML = `
        <div class="empty">
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
            <h3>Loading</h3>
        </div>`;

    const requests = await fetchMyRequests();
    await attachRequestSections(requests);
    const overviews = await studentOverviews(requests);

    const sum = $('myrequests-summary');
    if (!requests.length) {
        if (sum) sum.hidden = true;
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                <h3>No requests yet</h3>
                <p>Once you submit a plan from <a href="#plan">Build your plan</a>, its
                   status will show up here.</p>
            </div>`;
        return;
    }

    const RS = window.CurriculogicRequestStatus;
    const hasSentBackItems = (r) => (r.request_item ?? []).some(i => i.status === 'rejected');
    const counts = {
        all:      requests.length,
        waiting:  requests.filter(r => RS.waiting(r)).length,
        approved: requests.filter(r => RS.finalApproved(r)).length,
        sentBack: requests.filter(r => r.status === 'rejected' || RS.sentBack(r) || hasSentBackItems(r)).length,
    };
    if (sum) {
        sum.hidden = false;
        sum.innerHTML = [
            ['Requests',                 counts.all,      'Submitted so far'],
            ['Awaiting adviser',         counts.waiting,  'Waiting for a decision'],
            ['Approved for enrollment',  counts.approved, 'Your adviser\u2019s approval is final'],
            ['Sent back',                counts.sentBack, 'Need a change from you'],
        ].map(([label, n, hint]) => `
            <div class="stat">
                <span class="stat-label">${escapeHtml(label)}</span>
                <span class="stat-value">${n}</span>
                <span class="stat-hint">${escapeHtml(hint)}</span>
            </div>`).join('');
    }

    REQUESTS_ON_PAGE = requests;
    body.innerHTML = requests.map((r, index) => {
        const { faculty, registrar } = requestStages(r);
        const items = r.request_item ?? [];
        const kept = items.filter(i => i.status !== 'rejected');
        const units = kept.reduce((t, i) => t + (Number(i.subject?.units) || 0), 0);
        const sentBackItems = items.filter(i => i.status === 'rejected');

        const steps = requestSteps(r).map(st => `
            <li class="${st.cls}"><span class="req-step-dot" aria-hidden="true"></span>${escapeHtml(st.label)}</li>`).join('');

        const rows = items.map(item => {
            const chip = RS.withdrawn(r) ? { cls: 'muted', label: 'Withdrawn' } : requestItemChip(item.status);
            const sectionText = item._section ? fmtSection(item._section) : '';
            return `
                <tr>
                    <td>
                        <span class="req-code">${escapeHtml(item.subject?.code ?? '')}</span>
                        <span class="req-item-title">${escapeHtml(item.subject?.title ?? '')}</span>
                        ${item.remarks ? `<span class="req-item-note ${item.status === 'rejected' ? 'is-bad' : ''}">${escapeHtml(item.remarks)}</span>` : ''}
                        ${item._sectionClosed ? '<span class="req-item-note is-bad">The Department closed this section. Choose another section before you go to the EDP office.</span>' : ''}
                    </td>
                    <td class="dim req-item-section">${sectionText ? escapeHtml(sectionText) : '—'}</td>
                    <td class="num">${escapeHtml(item.subject?.units ?? '')}</td>
                    <td><span class="pill ${chip.cls}">${escapeHtml(chip.label)}</span></td>
                </tr>`;
        }).join('');

        const meta = [
            window.CurriculogicRequestRef?.format(r.id, r.created_at) || null,
            `Submitted ${longDate(r.created_at)}`,
            `${kept.length} subject${kept.length === 1 ? '' : 's'}`,
            `${units} unit${units === 1 ? '' : 's'}`,
        ].filter(Boolean).join(' \u00b7 ');

        return `
        <details class="req-card" data-req-id="${r.id}" ${index === 0 ? 'open' : ''}>
            <summary class="req-card-head">
                <span class="req-card-title">
                    <strong>${escapeHtml(requestTitle(r))}</strong>
                    <span class="dim">${escapeHtml(meta)}</span>
                </span>
                <span class="pill ${REQ_PILL[faculty.chip] ?? 'info'}">${escapeHtml(faculty.label)}</span>${window.Overload?.pill(r) ?? ''}
            </summary>
            <div class="req-card-body">
                <ol class="req-steps" aria-label="Progress of this request">${steps}</ol>

                ${r.registrar_status === 'rejected' && r.registrar_notes ? `
                    <div class="notice pending">
                        <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                        <div>
                            <strong>Sent back by the Registrar</strong>
                            ${escapeHtml(r.registrar_notes)} Submit a new request with the
                            needed changes -- this one is closed.
                        </div>
                    </div>` : ''}

                <div class="table-wrap">
                    <table class="data-table my-req-table">
                        <thead><tr><th>Subject</th><th>Section and time</th><th class="num">Units</th><th>Status</th></tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>

                ${overviews.get(r.id) ?? ''}

                ${RS.finalApproved(r) ? `
                    <div class="req-sheet">
                        <button type="button" class="btn-accent" data-sheet="${r.id}">
                            <i class="fa-solid fa-print" aria-hidden="true"></i> Enrolment sheet
                        </button>
                        <button type="button" class="btn-small" data-uc-form="${r.id}">
                            <i class="fa-solid fa-file-lines" aria-hidden="true"></i> Print enrollment form
                        </button>
                        <span class="dim">The sheet is one page for the EDP office: your EDP codes, plus backup sections in case one is full.
                            The enrollment form is the university's own form, filled in for you; print it again if you lose it,
                            and again after you switch a section. Seats and conflicts are confirmed by the EDP office, not by this system.</span>
                        <span class="msg" data-uc-form-msg role="status"></span>
                        <span class="dim print-history" data-uc-form-history="${r.id}"></span>
                    </div>` : ''}
                ${RS.finalApproved(r) ? edpResultPanel(r) : ''}
                ${RS.finalApproved(r) ? `
                    <p class="req-foot is-ok"><i class="fa-solid fa-circle-check" aria-hidden="true"></i>
                        ${r.status === 'partially_approved'
                            ? 'The approved subjects are approved for enrollment. Your adviser\u2019s decision is final.'
                            : 'Approved for enrollment. Your adviser\u2019s approval is final.'}</p>` : ''}
                ${sentBackItems.length ? `
                    <div class="notice pending">
                        <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                        <div>
                            <strong>${sentBackItems.length} subject${sentBackItems.length === 1 ? ' was' : 's were'} sent back</strong>
                            ${sentBackItems.length === 1 ? 'It appears' : 'They appear'} again in
                            <a href="#plan">Build your plan</a> with the adviser\u2019s reason, so you can fix
                            ${sentBackItems.length === 1 ? 'it' : 'them'} and send ${sentBackItems.length === 1 ? 'it' : 'them'} again.
                        </div>
                    </div>` : ''}
                ${RS.waiting(r) ? `
                    <p class="req-foot"><i class="fa-regular fa-clock" aria-hidden="true"></i>
                        With your adviser. You will be notified when there is a decision.</p>` : ''}
                ${RS.canWithdraw(r) ? `
                    <div class="req-withdraw">
                        <button type="button" class="btn-small btn-withdraw" data-withdraw="${r.id}">
                            <i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Withdraw this request
                        </button>
                        <span class="dim">Sent the wrong plan? You can take it back until your adviser starts on it.</span>
                        <span class="msg" id="withdraw-msg-${r.id}" role="status"></span>
                    </div>` : ''}
                ${RS.withdrawn(r) ? `
                    <p class="req-foot"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                        You withdrew this request${r.updated_at ? ' on ' + longDate(r.updated_at) : ''}. Your adviser will not see it.
                        Its subjects are free to request again in <a href="#plan">Build your plan</a>.</p>` : ''}
            </div>
        </details>`;
    }).join('');
}

/* Dashboard summary cards: a compact request overview and the
   student's own notifications. Nothing in this file previously read
   the `notification` table at all -- every notice Faculty or the
   Registrar wrote all session was invisible to the student it was
   meant for. Both cards reuse fetchMyRequests()/MY_REQUESTS rather
   than issuing their own separate query, same reasoning as the picker
   and the My Requests page: one source of truth for "what state is
   this student's request in". */

async function loadDashboardRequestSummary() {
    const body = $('dash-requests-body');
    if (!body) return;

    if (PREVIEW || !supabase || !STUDENT_ROW_ID) {
        body.innerHTML = '<p class="dim">Not available in preview.</p>';
        return;
    }

    const requests = await fetchMyRequests();

    // The suggested-load cards above were drawn before this fetch finished.
    // Now that the requests are known, redraw them so a subject that is
    // already approved (or in review) says so instead of looking untouched.
    SUBJECT_LOCKS = computeSubjectLocks(requests);
    if (SUBJECT_LOCKS.locked.size && STUDENT) renderEligibility(STUDENT);
    ONBOARDING?.refresh();      // the checklist reads these requests

    if (!requests.length) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                <h3>No requests yet</h3>
                <p>Head to <a href="#plan">Build your plan</a> to submit one.</p>
            </div>`;
        return;
    }

    // Most recent request only -- this is a glance card, not the full
    // history (that's My Requests). Same requestStages() logic as the
    // full page, so the two can never disagree about what a status
    // means.
    const latest = requests[0];
    const { faculty, registrar } = requestStages(latest);
    const pending = requests.filter(r => window.CurriculogicRequestStatus.waiting(r)).length;

    body.innerHTML = `
        <div class="req-history-entry">
            <div class="req-history-head">
                <span>Most recent · ${new Date(latest.created_at).toLocaleDateString()}</span>
                <div class="req-history-stages">
                    <span class="pg-chip ${faculty.chip}">${escapeHtml(faculty.label)}</span>
                    ${registrar ? `
                        <i class="fa-solid fa-chevron-right dim" aria-hidden="true"></i>
                        <span class="pg-chip ${registrar.chip}">${escapeHtml(registrar.label)}</span>
                    ` : ''}
                </div>
            </div>
        </div>
        <p class="dim">${pending} of ${requests.length} request${requests.length === 1 ? '' : 's'} still awaiting a decision.</p>`;
}

let notifsLoaded = false;

async function loadNotifications() {
    const body = $('notif-body');
    const note = $('notif-note');
    if (!body) return;

    if (PREVIEW || !supabase || !AUTH_UID) {
        body.innerHTML = '<p class="dim">Not available in preview.</p>';
        return;
    }

    const { data, error } = await supabase
        .from('notification')
        .select('id, message, is_read, created_at, related_request_id')
        .eq('user_id', AUTH_UID)
        .order('created_at', { ascending: false })
        .limit(10);

    if (error) {
        console.warn('notification load failed:', error.message);
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <h3>Could not load notifications</h3>
            </div>`;
        return;
    }

    const notifs = data ?? [];
    const unread = notifs.filter(n => !n.is_read).length;

    if (note) note.textContent = unread ? `${unread} unread` : '';

    const markBtn = $('notif-mark-read');
    if (markBtn) markBtn.hidden = unread === 0;

    if (!notifs.length) {
        body.innerHTML = `
            <div class="empty">
                <i class="fa-solid fa-bell-slash" aria-hidden="true"></i>
                <h3>No notifications</h3>
                <p>Anything Faculty or the Registrar sends you shows up here.</p>
            </div>`;
        return;
    }

    body.innerHTML = notifs.map(n => `
        <div class="req-history-item ${n.is_read ? '' : 'is-unread'}">
            <span>${escapeHtml(n.message)}</span>
            <span class="dim">${new Date(n.created_at).toLocaleDateString()}</span>
        </div>`).join('');

    notifsLoaded = true;
}

$('notif-mark-read')?.addEventListener('click', async () => {
    if (!supabase || !AUTH_UID) return;
    const { error } = await supabase
        .from('notification')
        .update({ is_read: true })
        .eq('user_id', AUTH_UID)
        .eq('is_read', false);
    if (error) { console.warn('mark-read failed:', error.message); return; }
    loadNotifications();
});

/* Keeps the page current (shared/js/app/autorefresh.js): once a minute, and when the student comes back to the tab, it asks
   whether a decision or a notice has arrived, and redraws only if one has. */

async function probeStudentUpdates() {
    if (PREVIEW || !supabase || !AUTH_UID || !STUDENT_ROW_ID) return null;
    const [notes, reqs] = await Promise.all([
        supabase.from('notification').select('id, is_read').eq('user_id', AUTH_UID).order('created_at', { ascending: false }).limit(10),
        supabase.from('request')
            .select('id, status, registrar_status, updated_at, request_item(id, status, offering_id, updated_at)')
            .eq('student_id', STUDENT_ROW_ID).order('id', { ascending: false }).limit(30),
    ]);
    if (notes.error || reqs.error) return null;
    return JSON.stringify([notes.data, reqs.data]);
}

async function applyStudentUpdates() {
    const view = currentView();
    // Build your plan is left alone: a plan being built must never be redrawn under the student.
    if (view === 'plan') return;
    await loadDashboardRequestSummary();
    await loadNotifications();
    if (view === 'myrequests') await loadRequestHistory();
}

// Not while a dialog is open or a field is being typed in; the redraw happens at the next check.
function studentIsBusy() {
    if (document.querySelector('dialog[open]')) return true;
    const a = document.activeElement;
    return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
}

/* boot */

function render(student, email) {
    renderProfile(student, email);
    loadPhoto();
    renderNotice(student);
    renderStats();
    renderEligibility(student);
    loadDashboardRequestSummary();
    loadNotifications();
}

/* ---------- first-visit guide: the tour and the Getting started checklist (shared/js/app/onboarding.js) ---------- */

const ONBOARDING_STEPS = [
    { view: 'dashboard', target: null, title: 'Welcome to CurricuLogic', text: 'This is where you plan your next semester. This one-minute tour shows where things are. You can take it again any time from the Getting started box.' },
    { view: 'dashboard', target: '#ob-card', title: 'Getting started', text: 'These steps tick themselves as you go. The ones that depend on someone else show who is expected to do them.' },
    { view: 'prospectus', target: '.side-nav a[data-view="prospectus"]', title: 'My prospectus', text: 'Every subject in your programme\'s curriculum, by year and term, with your status against each one.' },
    { view: 'record', target: '.side-nav a[data-view="record"]', title: 'Academic record', text: 'The subjects you have taken and whether you passed them. What you are eligible for is worked out from this list.' },
    { view: 'plan', target: '.side-nav a[data-view="plan"]', title: 'Build your plan', text: 'Pick the subjects you want next term and send them to your adviser. Each one is checked against your record first.' },
    { view: 'myrequests', target: '.side-nav a[data-view="myrequests"]', title: 'My requests', text: 'Every plan you have sent and where it stands: with your adviser, or approved for enrollment.' },
    { view: 'ask-ai', target: '.side-nav a[data-view="ask-ai"]', title: 'Ask AI (Cura)', text: 'Ask Cura about your subjects, their schedules, or why something is locked.' },
    { view: 'profile', target: '.side-nav a[data-view="profile"]', title: 'Profile', text: 'Your account, your progress toward the degree, and your sign-in.' },
    { view: 'dashboard', target: null, final: true, title: 'Congratulations, you\'re set!', text: 'Enjoy planning your semester! You can take the tour again any time from the Getting started box.', button: 'Get started' },
];

let ONBOARDING = null;

/* The checklist reads what this page already loaded: the academic record and the student's own requests. The grades are
   uploaded by the Department, and the adviser approves the plan, so those steps show who is expected. */
function onboardingItems() {
    const RS = window.CurriculogicRequestStatus;
    const mine = MY_REQUESTS ?? [];
    return [
        { id: 'password', label: 'Choose your own password', done: true, go: '#profile' },
        { id: 'grades', label: 'Your grades are on file', done: RECORDS.length > 0, go: '#record', who: 'Department' },
        { id: 'plan', label: 'Send your plan to your adviser', done: mine.some((r) => !RS?.withdrawn(r)), go: '#plan' },
        { id: 'approved', label: 'Your plan is approved', done: mine.some((r) => RS?.finalApproved(r)), go: '#myrequests', who: 'Adviser' },
    ];
}

async function startOnboarding() {
    ONBOARDING = window.Onboarding?.mount({
        role: 'student', userId: PREVIEW ? 'preview' : AUTH_UID, cardEl: document.getElementById('ob-card'),
        steps: ONBOARDING_STEPS, getItems: onboardingItems,
    });
}


/* The richer Profile tab: tasks, your programme, security, preferences, help (shared/js/app/staffprofile.js). It is drawn each
   time the Profile tab opens, from what this page already knows. */
let PROFILE_USER = null;
let PROFILE_EXTRA = null;
function startProfileExtras(user) {
    PROFILE_USER = user ?? { created_at: '2026-10-02T08:00:00Z', last_sign_in_at: new Date().toISOString() };    // the preview has no sign-in
    PROFILE_EXTRA = window.CurriculogicProfile?.mount({
        role: 'student', host: $('prof-extra'),
        getUser: () => PROFILE_USER,
        getStudentProgramme: () => {
            const name = programName(STUDENT);
            return {
                name: name === '—' ? '' : name,
                college: window.CurriculogicPrograms?.collegeOf(STUDENT?.program_id, PREVIEW ? 'College of Computer Studies' : '') ?? '',
                curriculum: CURRICULUM_LABEL && CURRICULUM_LABEL !== '—' ? CURRICULUM_LABEL : '',
                year: ordinal(STUDENT?.year_level) || '',
            };
        },
        tour: () => ONBOARDING?.start(),
        signOutEverywhere: async () => {
            if (supabase) await supabase.auth.signOut({ scope: 'global' });
            sessionStorage.clear();
            window.location.href = LOGIN_PAGE;
        },
    });
}

(async function init() {

    // Load the real current term/year before anything below reads
    // CURRENT_TERM/CURRENT_YEAR (loadKB()'s offering query, and the
    // advising-request submission payload) -- preview mode included,
    // so a preview session's picker reflects the same term a real one
    // would.
    await loadCurrentTermYear();

    const mock = previewStudent();
    if (mock !== undefined) {
        PREVIEW = true;
        STUDENT = mock;
        document.body.classList.add('is-preview');

        render(mock, PREVIEW_EMAIL);
        startProfileExtras(null);

        // The old preview branch stopped here: it drew the profile chrome
        // and returned, so RECORDS stayed [] and RESULT stayed null for
        // the whole session — the eligibility card, the "why is this
        // locked" reasoning, and My Prospectus all sat on their empty
        // state permanently, regardless of what studentpreview.js's
        // fixture contained. Mirror the real boot path instead: load the
        // records, run the actual assessment against CL_PREVIEW's
        // knowledge base, then render again with real data.
        await loadRecords();
        RESULT = await runAssessment(mock);
        renderStats();
        renderEligibility(mock);

        route();
        await startOnboarding();
        return;
    }

    if (!supabase) {
        setText('greeting', 'Cannot reach the service', 'is-error');
        console.error('studentdashboard.js: Supabase client not created. Is config.js loaded?');
        return;
    }

    const { data: { session } } = await supabase.auth.getSession();

    if (!session) {
        window.location.href = LOGIN_PAGE;
        return;
    }

    AUTH_UID = session.user.id;

    const { data: student, error } = await supabase
        .from('university_student')
        .select('id, user_id, student_id, first_name, last_name, email, year_level, is_approved, record_verified, prospectus_id, program_id')
        .eq('user_id', AUTH_UID)
        .maybeSingle();

    if (error) console.warn('student load failed:', error.message);

    if (student && student.is_approved === false) {
        await supabase.auth.signOut();
        window.location.href = LOGIN_PAGE;
        return;
    }

    STUDENT = student;
    STUDENT_ROW_ID = student?.id ?? null;

    // Programme names are looked up, not typed: the page must say the
    // student's own degree, whatever it is.
    await window.CurriculogicPrograms?.load(supabase);
    render(student, session.user.email);
    startProfileExtras(session.user);
    window.CurriculogicForcePassword?.run(supabase, 'student');

        // Resolve the active prospectus once. Used as a fallback for any
    // student whose own prospectus_id is null — which happens when
    // they were registered before the first curriculum was activated.
    if (supabase) {
        // Every active prospectus, not "the" active one: with more than one
        // programme there is one per programme, and asking for a single row
        // errors as soon as a second programme is published. The student
        // falls back to the one for THEIR programme (or the only one, if no
        // programme is set and there is just one).
        const { data: actives, error: activeError } = await supabase
            .from('prospectus')
            .select('id, program_id, academic_year')
            .eq('is_active', true);
        if (activeError) console.warn('active prospectus lookup failed:', activeError.message);

        const fallback = window.CurriculogicPrograms.fallbackProspectus(student?.program_id, actives);
        ACTIVE_PROSPECTUS_ID   = fallback?.id ?? null;
        ACTIVE_PROSPECTUS_YEAR = fallback?.academic_year ?? null;
    }

    // The record loads at boot regardless of the active view — the stat
    // tiles and the assessment both derive from it.
    await loadRecords();

    await loadOverloadExtra();         // the approved extra units raise the limit from the very first assessment
    RESULT = await runAssessment(student);
    await loadPreferences();

    renderStats();
    renderEligibility(student);

    route();
    await startOnboarding();
    window.AutoRefresh?.start({ probe: probeStudentUpdates, onChange: applyStudentUpdates, isBusy: studentIsBusy });
})();

})();