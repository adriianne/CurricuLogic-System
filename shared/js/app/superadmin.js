// superadmin.js
// The Super Admin page (db/139): create the University Administrator, stop or restore one, and read the account activity.
//
//   await SuperAdmin.mount(el, { client, onChange })     client = null shows sample data and saves nothing
//
// Everything goes through four functions that check the caller is the Super Admin: super_list_admins, super_create_admin,
// super_set_admin_stopped and super_admin_activity. The Super Admin is not an Administrator and cannot read students, grades,
// requests, schedules or backups.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.SuperAdmin = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

const EMP_RE  = /^SYS-[A-Z0-9]{3,12}$/;
const USER_RE = /^[A-Za-z0-9._-]{3,50}$/;
const REASON_MAX = 300;
const FIELD_IDS = { first_name: 'sa-first', last_name: 'sa-last', email: 'sa-email', employee_id: 'sa-emp', username: 'sa-user', password: 'sa-pass' };

const nameRules  = () => (typeof window !== 'undefined' ? window.CurriculogicNameRules : null) ?? require('../accounts/namerules.js');
const emailRules = () => (typeof window !== 'undefined' ? window.CurriculogicEmailRules : null) ?? require('../accounts/emailrules.js');
const pwRules    = () => (typeof window !== 'undefined' ? window.CurriculogicPasswordRules : null) ?? require('../accounts/passwordrules.js');

/* Every thing that is wrong with the form, in the order the fields appear: [{ field, title, tip }]. */
function fieldProblems(v) {
    const out = [];
    const add = (field, title, tip) => out.push({ field, title, tip });
    const first = nameRules().problem(v.first_name, 'first name');
    if (first) add('first_name', first, 'Type the Administrator\'s real first name.');
    const last = nameRules().problem(v.last_name, 'last name');
    if (last) add('last_name', last, 'Type the Administrator\'s real last name.');
    const mail = emailRules().problem(v.email);
    if (mail) add('email', mail, 'Use the school e-mail address the Administrator will sign in with.');
    if (!EMP_RE.test(clean(v.employee_id).toUpperCase())) {
        add('employee_id', 'The employee ID is not valid.', 'It starts with SYS- and then 3 to 12 letters or digits. Example: SYS-ADMIN02.');
    }
    if (!USER_RE.test(clean(v.username))) {
        add('username', 'The username is not valid.', 'Use 3 to 50 letters, digits, dots, hyphens or underscores, with no spaces. Example: uc.admin.');
    }
    const pw = pwRules().problem(v.password, 'admin');
    if (pw) add('password', pw, 'Choose a temporary password that meets the checks below. The Administrator must change it at the first sign-in.');
    return out;
}

/* The first problem, or null when the form can be sent. */
function problem(v) {
    const all = fieldProblems(v);
    return all.length ? { title: all[0].title, tip: all[0].tip } : null;
}

/* What is wrong with a stop reason, or null. */
function reasonProblem(raw) {
    const r = clean(raw);
    if (!r) return { title: 'Please give a reason.', tip: 'Say why the Administrator is being stopped. It is saved in the activity list.' };
    if (r.length > REASON_MAX) return { title: `The reason is too long (${r.length} characters).`, tip: `Keep it under ${REASON_MAX} characters.` };
    return null;
}

/* The four password checks shown live under the password box. */
function passwordChecks(pw) {
    const s = String(pw ?? '');
    return [
        { key: 'len',    label: '12 or more characters', ok: s.replace(/\s/g, '').length >= 12 },
        { key: 'letter', label: 'A letter',              ok: /\p{L}/u.test(s) },
        { key: 'digit',  label: 'A number',              ok: /\p{N}/u.test(s) },
        { key: 'symbol', label: 'A symbol (! @ # $ %)',  ok: /[^\p{L}\p{N}\s]/u.test(s) },
    ];
}

/* The next free SYS- number: SYS-ADMIN02 after SYS-ADMIN01. */
function nextEmployeeId(admins) {
    let max = 0;
    for (const a of admins ?? []) {
        const m = /^SYS-ADMIN(\d{1,6})$/i.exec(String(a.employee_id ?? ''));
        if (m) max = Math.max(max, Number(m[1]));
    }
    if (!max) max = (admins ?? []).length;
    return `SYS-ADMIN${String(max + 1).padStart(2, '0')}`;
}

/* A username to suggest from an e-mail address: "ana.cruz@uc.edu.ph" -> "ana.cruz". */
function usernameFrom(email) {
    const local = String(email ?? '').split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 50);
    return local.length >= 3 ? local : '';
}

/* A database or connection error -> { title, tip }. */
function friendly(err) {
    const text = String(err?.message ?? err ?? '');
    if (/already exists for|already in use|duplicate key|23505/i.test(text)) {
        return { title: 'That e-mail, employee ID or username is already used.', tip: 'Check the Administrators list below. Each Administrator needs their own.' };
    }
    if (/Only the Super Admin|42501|permission denied|row-level security/i.test(text)) {
        return { title: 'This account is not allowed to do that.', tip: 'Only the Super Admin can create or stop an Administrator. Sign in again with that account.' };
    }
    if (/at least \d+ characters|special character|include a (letter|number)/i.test(text)) {
        return { title: text.replace(/\s*\.$/, '') + '.', tip: 'Choose a temporary password that meets the checks below the box.' };
    }
    if (/reason is required|reason/i.test(text)) {
        return { title: 'A reason is needed to stop an Administrator.', tip: 'Write it in the box, then press Stop again.' };
    }
    if (/Failed to fetch|NetworkError|network|timeout/i.test(text)) {
        return { title: 'The connection was lost.', tip: 'Nothing was changed. Check the internet and try again.' };
    }
    return { title: 'That could not be saved.', tip: text ? `The system said: ${text}` : 'Please try again.' };
}

/* A database timestamp -> "6 Dec 2026, 3:12 PM" (Manila time). A value with no zone is UTC. */
function when(value) {
    if (!value) return '';
    const s = String(value);
    const d = new Date(/[zZ]|[+-]\d\d(:?\d\d)?$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-GB', { timeZone: 'Asia/Manila', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
}

/* A database timestamp -> { date: "7 Dec 2026", weekday: "Mon", time: "5:22 PM", ago: "2 days ago" } (Manila time). null when it cannot be read. */
function parts(value, now = Date.now()) {
    if (!value) return null;
    const str = String(value);
    const d = new Date(/[zZ]|[+-]\d\d(:?\d\d)?$/.test(str) ? str : str.replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return null;
    const tz = { timeZone: 'Asia/Manila' };
    const minutes = Math.round((now - d.getTime()) / 60000);
    const days = Math.floor(minutes / 1440);
    const ago = minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago`
        : days === 1 ? 'yesterday' : days < 60 ? `${days} days ago` : days < 730 ? `${Math.floor(days / 30)} months ago` : `${Math.floor(days / 365)} years ago`;
    return {
        date: d.toLocaleDateString('en-GB', { ...tz, day: 'numeric', month: 'short', year: 'numeric' }),
        weekday: d.toLocaleDateString('en-GB', { ...tz, weekday: 'short' }),
        time: d.toLocaleTimeString('en-US', { ...tz, hour: 'numeric', minute: '2-digit', hour12: true }),
        ago: minutes < 0 ? '' : ago,
    };
}

const fullName = (a) => [a.first_name, a.last_name].filter(Boolean).join(' ').trim() || 'Unnamed';
const initialsOf = (a) => (((a.first_name || '')[0] || '') + ((a.last_name || '')[0] || '')).toUpperCase() || '?';

/* The three tiles at the top. */
function summary(admins, activity) {
    const list = admins ?? [];
    const active = list.filter((a) => a.is_approved).length;
    return { total: list.length, active, stopped: list.length - active, last: (activity ?? [])[0]?.created_at ?? null };
}

/* One sentence for an activity row. */
function activityText(row) {
    const d = row.details ?? {};
    const who = `${d.name || 'An administrator'}${d.employee_id ? ` (${d.employee_id})` : ''}`;
    if (row.action === 'ADMIN_CREATED') return `Created the administrator ${who}.`;
    if (row.action === 'ADMIN_STOPPED') return `Stopped ${who}.${d.reason ? ` Reason: ${d.reason}` : ''}`;
    if (row.action === 'ADMIN_RESTORED') return `Restored ${who}.`;
    return String(row.action ?? '');
}

const ACTIVITY_LOOK = {
    ADMIN_CREATED:  { icon: 'fa-user-plus',  tone: 'ok',   label: 'Created' },
    ADMIN_STOPPED:  { icon: 'fa-user-slash', tone: 'bad',  label: 'Stopped' },
    ADMIN_RESTORED: { icon: 'fa-user-check', tone: 'info', label: 'Restored' },
};

const STEPS = [
    ['fa-user-plus', 'Create the account', 'Fill in the form below. Pick a temporary password.'],
    ['fa-paper-plane', 'Hand over the details', 'Give the e-mail and temporary password to the Administrator, privately.'],
    ['fa-key', 'They take over', 'They sign in on the Administrator page and must choose their own password.'],
];

function field(id, name, label, input, hint) {
    return `<div class="sa-field" data-field="${name}">
        <label for="${id}">${label}</label>
        ${input}
        <span class="sa-err" data-for="${name}" role="alert"></span>
        ${hint ? `<span class="sa-hint">${hint}</span>` : ''}
    </div>`;
}

function html(state) {
    const admins = state.admins ?? [];
    const activity = state.activity ?? [];
    const sum = summary(admins, activity);
    const rows = admins.map((a) => {
        const stopping = state.stopping === a.id;
        const onlyActive = a.is_approved && sum.active === 1;
        return `<tr data-id="${esc(a.id)}" class="${a.is_approved ? '' : 'sa-row-stopped'}">
            <td data-label="Administrator"><span class="sa-who"><span class="sa-av" aria-hidden="true">${esc(initialsOf(a))}</span>
                <span><strong>${esc(fullName(a))}</strong><span class="sa-sub">${esc(a.email)}</span></span></span></td>
            <td data-label="ID"><span class="mono">${esc(a.employee_id)}</span>${a.username ? `<span class="sa-sub">${esc(a.username)}</span>` : ''}</td>
            <td data-label="Status">${a.is_approved ? '<span class="pill ok">Active</span>' : '<span class="pill bad">Stopped</span>'}</td>
            <td data-label="Created">${esc(when(a.created_at))}</td>
            <td class="sa-act">${a.is_approved
                ? `<button type="button" class="btn-small" data-sa="ask-stop">Stop</button>`
                : `<button type="button" class="btn-small" data-sa="restore">Restore</button>`}</td>
        </tr>${stopping ? `<tr class="sa-stop-row" data-id="${esc(a.id)}"><td colspan="5">
            ${onlyActive ? `<p class="sa-warn"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> This is the only active Administrator. If you stop them, nobody can manage the school until you restore them or create another.</p>` : ''}
            <div class="sa-inline">
                <input type="text" class="sa-reason" maxlength="${REASON_MAX}" placeholder="Reason for stopping ${esc(fullName(a))}" aria-label="Reason for stopping" autocomplete="off">
                <button type="button" class="btn-danger" data-sa="confirm-stop">Stop administrator</button>
                <button type="button" class="btn-small" data-sa="cancel-stop">Cancel</button>
            </div></td></tr>` : ''}`;
    }).join('');
    const stepHtml = STEPS.map((s, i) => `<li class="sa-step"><span class="sa-step-n">${i + 1}</span>
        <span><strong>${esc(s[1])}</strong><span class="sa-sub">${esc(s[2])}</span></span></li>`).join('');
    const checks = passwordChecks('').map((c) => `<li class="sa-chip" data-check="${c.key}"><i class="fa-solid fa-circle-check" aria-hidden="true"></i> ${esc(c.label)}</li>`).join('');

    return `
        <div class="sa-tiles">
            <div class="sa-tile"><span class="sa-tile-label">Active administrators</span><span class="sa-tile-value">${sum.active}</span><span class="sa-sub">${sum.total} in all</span></div>
            <div class="sa-tile${sum.stopped ? ' warn' : ''}"><span class="sa-tile-label">Stopped</span><span class="sa-tile-value">${sum.stopped}</span><span class="sa-sub">${sum.stopped ? 'Can be restored' : 'None'}</span></div>
            <div class="sa-tile"><span class="sa-tile-label">Last change</span><span class="sa-tile-value sa-tile-date">${sum.last ? esc(when(sum.last).split(',')[0]) : '—'}</span><span class="sa-sub">${sum.last ? esc(when(sum.last).split(',').slice(1).join(',').trim()) : 'Nothing yet'}</span></div>
        </div>

        <ol class="sa-steps" aria-label="How it works">${stepHtml}</ol>

        <section class="card" data-sa-card="create">
            <div class="card-head"><span class="card-title">Create the University Administrator</span><span class="card-note">${sum.active} active</span></div>
            <div class="card-body">
                <div class="msg sa-msg" role="status"></div>
                <form class="sa-form" autocomplete="off" novalidate>
                    <fieldset class="sa-group"><legend>Who is the Administrator?</legend>
                        <div class="sa-grid">
                            ${field('sa-first', 'first_name', 'First name', '<input type="text" id="sa-first" maxlength="60" autocomplete="off">')}
                            ${field('sa-last', 'last_name', 'Last name', '<input type="text" id="sa-last" maxlength="60" autocomplete="off">')}
                            <div class="sa-span">${field('sa-email', 'email', 'School e-mail', '<input type="email" id="sa-email" maxlength="254" placeholder="admin@uc.edu.ph" autocomplete="off" spellcheck="false">', 'They sign in with this address.')}</div>
                        </div>
                    </fieldset>
                    <fieldset class="sa-group"><legend>Account</legend>
                        <div class="sa-grid">
                            ${field('sa-emp', 'employee_id', 'Employee ID', `<input type="text" id="sa-emp" maxlength="16" value="${esc(nextEmployeeId(admins))}" autocomplete="off" spellcheck="false">`, 'The next free number is filled in. Starts with SYS-.')}
                            ${field('sa-user', 'username', 'Username', '<input type="text" id="sa-user" maxlength="50" placeholder="uc.admin" autocomplete="off" spellcheck="false">', 'Filled in from the e-mail. You can change it.')}
                        </div>
                    </fieldset>
                    <fieldset class="sa-group"><legend>First sign-in</legend>
                        ${field('sa-pass', 'password', 'Temporary password',
                            `<div class="sa-pass"><input type="password" id="sa-pass" maxlength="72" autocomplete="new-password" spellcheck="false">
                                <button type="button" class="btn-small" data-sa="toggle-pass" aria-label="Show password"><i class="fa-solid fa-eye" aria-hidden="true"></i></button></div>`,
                            'You choose it and hand it over. The Administrator must change it at the first sign-in.')}
                        <ul class="sa-chips" aria-label="Password checks">${checks}</ul>
                    </fieldset>
                    <div class="sa-actions"><button type="submit" class="btn-primary" data-sa="create"><i class="fa-solid fa-user-shield" aria-hidden="true"></i> Create administrator</button></div>
                </form>
                <div class="sa-handover" hidden></div>
            </div>
        </section>

        <section class="card" data-sa-card="list">
            <div class="card-head"><span class="card-title">Administrators</span><span class="card-note">${admins.length}</span></div>
            <div class="card-body">
                <div class="msg sa-msg" role="status"></div>
                ${admins.length ? `<div class="table-wrap"><table class="data-table sa-table">
                    <thead><tr><th>Administrator</th><th>ID</th><th>Status</th><th>Created</th><th></th></tr></thead>
                    <tbody>${rows}</tbody></table></div>` : '<div class="sa-empty"><i class="fa-solid fa-user-shield" aria-hidden="true"></i><p>No administrator yet.</p><span class="sa-sub">Create the first one with the form above.</span></div>'}
            </div>
        </section>`;
}

/* The Activity log page: every time an Administrator was created, stopped or restored, newest first, one row each. */
function activityHtml(state, now = Date.now()) {
    const activity = state.activity ?? [];
    const rows = activity.map((r) => {
        const look = ACTIVITY_LOOK[r.action] ?? { icon: 'fa-circle', tone: 'info', label: String(r.action ?? '') };
        const d = r.details ?? {};
        const t = parts(r.created_at, now);
        const note = r.action === 'ADMIN_STOPPED' ? (d.reason ? esc(d.reason) : '<span class="dim">No reason</span>')
            : r.action === 'ADMIN_CREATED' ? 'Account created with a temporary password' : r.action === 'ADMIN_RESTORED' ? 'Access given back' : '';
        return `<tr>
            <td data-label="When">${t ? `<strong>${esc(t.date)}</strong><span class="sa-sub">${esc(t.weekday)} · ${esc(t.time)}${t.ago ? ` · ${esc(t.ago)}` : ''}</span>` : '<span class="dim">Unknown</span>'}</td>
            <td data-label="Action"><span class="sa-badge ${look.tone}"><i class="fa-solid ${look.icon}" aria-hidden="true"></i> ${esc(look.label)}</span></td>
            <td data-label="Administrator"><strong>${esc(d.name || 'Unknown')}</strong>${d.employee_id ? `<span class="sa-sub mono">${esc(d.employee_id)}</span>` : ''}</td>
            <td data-label="Done by">${esc(r.actor_name || 'Super Admin')}</td>
            <td data-label="Details">${note}</td>
            <td data-label="Log no." class="sa-no">${r.id != null ? '#' + esc(r.id) : ''}</td>
        </tr>`;
    }).join('');
    return `
        <section class="card" data-sa-card="activity">
            <div class="card-head"><span class="card-title">Activity log</span><span class="card-note">${activity.length} · newest first</span></div>
            <div class="card-body">
                ${state.activityUnreadable ? '<p class="dim">The activity could not be read.</p>'
                    : activity.length ? `<div class="table-wrap"><table class="data-table sa-table sa-log">
                        <thead><tr><th>When</th><th>Action</th><th>Administrator</th><th>Done by</th><th>Details</th><th>Log no.</th></tr></thead>
                        <tbody>${rows}</tbody></table></div>`
                    : '<div class="sa-empty"><i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i><p>Nothing yet.</p><span class="sa-sub">Creating, stopping or restoring an Administrator shows up here.</span></div>'}
            </div>
        </section>`;
}

/* The hand-over card shown once, right after an Administrator is created. The password is blurred until "Show". */
function handoverHtml(v) {
    return `<div class="sa-handover-head"><span class="sa-handover-badge"><i class="fa-solid fa-circle-check" aria-hidden="true"></i> Account created</span>
            <h3>Give these to the Administrator</h3>
            <p class="sa-sub">This is shown only now. Send it privately, not in a group chat. They must change the password when they first sign in.</p></div>
        <dl class="sa-handover-list">
            <dt>Sign-in page</dt><dd>Administrator access</dd>
            <dt>E-mail</dt><dd>${esc(v.email)}</dd>
            <dt>Temporary password</dt><dd><span class="mono sa-secret" data-secret>${esc(v.password)}</span>
                <button type="button" class="btn-small" data-sa="reveal">Show</button></dd>
        </dl>
        <div class="sa-handover-actions">
            <button type="button" class="btn-small" data-sa="copy-handover"><i class="fa-solid fa-copy" aria-hidden="true"></i> Copy details</button>
            <button type="button" class="btn-small" data-sa="print-handover"><i class="fa-solid fa-print" aria-hidden="true"></i> Print</button>
            <button type="button" class="btn-small" data-sa="hide-handover">Done, hide this</button>
            <span class="sa-copied" role="status"></span>
        </div>`;
}

/* The text that is copied for the hand-over. */
function handoverText(v, loginUrl) {
    return ['CurricuLogic - Administrator account', loginUrl ? `Sign in at: ${loginUrl}` : 'Sign in on the Administrator access page',
        `E-mail: ${v.email}`, `Temporary password: ${v.password}`, 'You must choose a new password the first time you sign in.'].join('\n');
}

const SAMPLE = {
    admins: [{ id: 'a1', employee_id: 'SYS-ADMIN01', first_name: 'System', last_name: 'Admin', email: 'admin@uc.edu.ph', username: 'uc.admin', is_approved: true, created_at: '2026-09-23 09:11:42' }],
    activity: [{ id: 1, created_at: '2026-09-23 09:11:42', action: 'ADMIN_CREATED', actor_name: 'Researcher One', details: { name: 'System Admin', employee_id: 'SYS-ADMIN01' } }],
};

async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
    try {
        const t = document.createElement('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok;
    } catch { return false; }
}

async function mount(el, { client, activityEl = null, onChange = () => {} } = {}) {
    const state = { admins: [], activity: [], activityUnreadable: false, stopping: null };
    let handover = null;     // { html, text } of the card shown after a create

    const clearMsg = () => el.querySelectorAll('.sa-msg').forEach((b) => { b.textContent = ''; b.className = 'msg sa-msg'; });
    const show = (box, m, ok = false) => {
        if (!box) return;
        box.innerHTML = `<strong>${esc(m.title)}</strong><span>${esc(m.tip ?? '')}</span>`;
        box.className = 'msg sa-msg pm-msg ' + (ok ? 'success' : 'error');
    };
    const $f = (name) => el.querySelector('#' + FIELD_IDS[name]);

    function setError(name, text) {
        const input = $f(name), out = el.querySelector(`.sa-err[data-for="${name}"]`);
        if (out) out.textContent = text || '';
        if (input) { if (text) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
    }
    function values() {
        return Object.fromEntries(Object.keys(FIELD_IDS).map((k) => [k, $f(k)?.value ?? '']));
    }
    function paintChecks() {
        const checks = passwordChecks($f('password')?.value);
        for (const c of checks) el.querySelector(`[data-check="${c.key}"]`)?.classList.toggle('ok', c.ok);
    }

    async function load() {
        if (!client) { state.admins = SAMPLE.admins.map((a) => ({ ...a })); state.activity = SAMPLE.activity.slice(); return; }
        const [a, l] = await Promise.all([client.rpc('super_list_admins'), client.rpc('super_admin_activity')]);
        if (a.error) throw a.error;
        state.admins = a.data ?? [];
        state.activityUnreadable = !!l.error;
        state.activity = l.error ? [] : (l.data ?? []);
    }

    /* keep = keep what is typed in the form (an action on the lists below must not wipe it). */
    function draw(keep) {
        const saved = keep ? { ...values(), shown: $f('password')?.type === 'text' } : null;
        el.innerHTML = html(state);
        if (activityEl) activityEl.innerHTML = activityHtml(state);
        if (saved) {
            for (const k of Object.keys(FIELD_IDS)) if ($f(k)) $f(k).value = saved[k];
            if (saved.shown && $f('password')) $f('password').type = 'text';
        }
        paintChecks();
        const box = el.querySelector('.sa-handover');
        if (box && handover) { box.innerHTML = handover.html; box.hidden = false; }
    }

    try { await load(); } catch (e) { const f = friendly(e); el.innerHTML = `<div class="msg sa-msg pm-msg error"><strong>${esc(f.title)}</strong><span>${esc(f.tip)}</span></div>`; return; }
    draw(false);

    el.addEventListener('input', (ev) => {
        const id = ev.target.id;
        const name = Object.keys(FIELD_IDS).find((k) => FIELD_IDS[k] === id);
        if (name) setError(name, '');
        if (id === FIELD_IDS.password) paintChecks();
    });

    el.addEventListener('focusout', (ev) => {
        const id = ev.target.id;
        const name = Object.keys(FIELD_IDS).find((k) => FIELD_IDS[k] === id);
        if (!name) return;
        if (name === 'email' && !$f('username').value.trim()) $f('username').value = usernameFrom($f('email').value);
        if (!ev.target.value.trim()) return;                    // an untouched field is not an error yet
        const p = fieldProblems(values()).find((x) => x.field === name);
        setError(name, p ? p.title : '');
    });

    el.addEventListener('click', async (ev) => {
        const btn = ev.target.closest('[data-sa]');
        if (!btn) return;
        const act = btn.dataset.sa;
        const listBox = el.querySelector('[data-sa-card="list"] .sa-msg');

        if (act === 'toggle-pass') {
            const pass = $f('password'); const hide = pass.type === 'text';
            pass.type = hide ? 'password' : 'text';
            btn.setAttribute('aria-label', hide ? 'Show password' : 'Hide password');
            btn.firstElementChild.className = hide ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash';
            return;
        }
        if (act === 'reveal') {
            const secret = btn.parentElement.querySelector('[data-secret]');
            const on = secret.classList.toggle('shown'); btn.textContent = on ? 'Hide' : 'Show';
            return;
        }
        if (act === 'copy-handover') {
            const ok = handover ? await copyText(handover.text) : false;
            const note = btn.parentElement.querySelector('.sa-copied');
            if (note) { note.textContent = ok ? 'Copied.' : 'Could not copy. Select the text and copy it yourself.'; setTimeout(() => { note.textContent = ''; }, 2500); }
            return;
        }
        if (act === 'print-handover') { window.print(); return; }
        if (act === 'hide-handover') { handover = null; const box = el.querySelector('.sa-handover'); box.hidden = true; box.innerHTML = ''; return; }
        if (act === 'ask-stop') { state.stopping = btn.closest('tr').dataset.id; draw(true); el.querySelector('.sa-reason')?.focus(); return; }
        if (act === 'cancel-stop') { state.stopping = null; draw(true); return; }

        if (act === 'confirm-stop' || act === 'restore') {
            const id = btn.closest('tr').dataset.id;
            const stop = act === 'confirm-stop';
            const reason = stop ? el.querySelector('.sa-reason')?.value : null;
            clearMsg();
            if (stop) { const p = reasonProblem(reason); if (p) { show(listBox, p); el.querySelector('.sa-reason')?.focus(); return; } }
            btn.disabled = true;
            try {
                if (client) {
                    const { error } = await client.rpc('super_set_admin_stopped', { p_target: id, p_stop: stop, p_reason: stop ? clean(reason) : null });
                    if (error) throw error;
                    await load();
                } else {
                    const a = state.admins.find((x) => x.id === id); if (a) a.is_approved = !stop;
                    state.activity.unshift({ id: (state.activity[0]?.id ?? 0) + 1, actor_name: 'Researcher One', created_at: new Date().toISOString(), action: stop ? 'ADMIN_STOPPED' : 'ADMIN_RESTORED', details: { name: fullName(a), employee_id: a.employee_id, reason: stop ? clean(reason) : undefined } });
                }
                state.stopping = null; draw(true);
                show(el.querySelector('[data-sa-card="list"] .sa-msg'), { title: stop ? 'The administrator was stopped.' : 'The administrator was restored.', tip: stop ? 'They can no longer sign in. You can restore them at any time.' : 'They can sign in again.' }, true);
                onChange();
            } catch (e) { btn.disabled = false; show(listBox, friendly(e)); }
        }
    });

    el.addEventListener('submit', async (ev) => {
        if (!ev.target.closest('.sa-form')) return;
        ev.preventDefault();
        const box = el.querySelector('[data-sa-card="create"] .sa-msg');
        clearMsg();
        const v = values();
        const problems = fieldProblems(v);
        for (const k of Object.keys(FIELD_IDS)) setError(k, problems.find((p) => p.field === k)?.title ?? '');
        if (problems.length) { show(box, problems[0]); $f(problems[0].field)?.focus(); return; }
        const button = el.querySelector('[data-sa="create"]');
        button.disabled = true;
        const sent = { first_name: nameRules().clean(v.first_name), last_name: nameRules().clean(v.last_name), email: emailRules().clean(v.email),
            employee_id: clean(v.employee_id).toUpperCase(), username: clean(v.username), password: v.password };
        try {
            if (client) {
                const { error } = await client.rpc('super_create_admin', { p_first_name: sent.first_name, p_last_name: sent.last_name, p_email: sent.email,
                    p_password: sent.password, p_employee_id: sent.employee_id, p_username: sent.username });
                if (error) throw error;
                await load();
            } else {
                state.admins.push({ id: 'a' + (state.admins.length + 1), employee_id: sent.employee_id, first_name: sent.first_name, last_name: sent.last_name, email: sent.email, username: sent.username, is_approved: true, created_at: new Date().toISOString() });
                state.activity.unshift({ id: (state.activity[0]?.id ?? 0) + 1, actor_name: 'Researcher One', created_at: new Date().toISOString(), action: 'ADMIN_CREATED', details: { name: `${sent.first_name} ${sent.last_name}`, employee_id: sent.employee_id } });
            }
            let loginUrl = '';
            try { loginUrl = new URL('../auth/html/adminloginpage.html', window.location.href).href; } catch { /* no address in a test */ }
            handover = { html: handoverHtml(sent), text: handoverText(sent, loginUrl) };
            draw(false);
            show(el.querySelector('[data-sa-card="create"] .sa-msg'), { title: `${sent.first_name} ${sent.last_name} can now sign in as an Administrator.`, tip: 'Hand over the details below. The temporary password is not shown again once you leave this page.' }, true);
            el.querySelector('.sa-handover')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
            onChange();
        } catch (e) { button.disabled = false; show(box, friendly(e)); }
    });
}

return { problem, fieldProblems, activityHtml, parts, reasonProblem, passwordChecks, nextEmployeeId, usernameFrom, summary, friendly, when, activityText, html, handoverHtml, handoverText, mount, fullName };
}));
