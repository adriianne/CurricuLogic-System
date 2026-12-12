// overload.js
//
// Unit overload (db/147). A student who needs MORE units than the limit asks the Dean: they pick the subject(s) that go over and give
// a reason, and submit a letter to the Dean's office. The Dean approves the extra units (or declines with a reason), the student is
// notified, and the plan page then allows that many extra units for that term only. The plan carries the label "Approved overload plan".
// The adviser still approves the plan.
//
//   Overload.pill(request)                     -> '' or the label "Approved overload plan (+N units)" (HTML)
//   Overload.currentState(rows, year, term)    -> { kind: 'none' | 'pending' | 'approved' | 'declined', row }
//   Overload.requestProblem({ subjectIds, reason }) -> '' or the sentence to show
//   Overload.describeError(error)              -> the sentence to show
//   Overload.approvedExtra(supabase, year, term) -> the extra units approved for this term (0 when none)
//   Overload.stepStates(kind) / tagFor(state) / loadBar(load)   the tracker, the header tag and the unit bar of the card
//   Overload.mountStudent(container, { supabase, year, term, getCandidates, getLoad, onChange })   the card on Build your plan; getLoad() gives
//                                              { limit, extra, taking, selected }; the handle has reload(), setLoad() and extra()
//
// Pure apart from the two functions that talk to the database. Tested in tests/overload.test.mjs.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Overload = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = one + 's') => `${n} ${Number(n) === 1 ? one : many}`;

const LETTER_NOTE = 'Subjects over the limit need the Dean\'s approval. Submit a letter to the Dean\'s office.';

/* ---------- pure helpers ---------- */

/* The label on a plan that uses the approved extra units. */
function pill(request) {
    const n = Math.floor(Number(request?.overload_units) || 0);
    if (n < 1) return '';
    return `<span class="pill ok ov-pill" title="The Dean approved extra units for this plan">Approved overload plan (+${esc(plural(n, 'unit'))})</span>`;
}

/* Why a subject could be the one that goes over the limit, or '' when it is just a regular subject of this semester. A student's own year and
   semester are never over the limit by themselves (the limit is the heaviest regular semester), so these are the ones the form lists:
   a retake, a subject from another year level, a subject of the other semester, an elective beyond its slots.
   A subject with no such details (the preview samples) is always listed. */
function reasonFor(c, ctx) {
    if (!c || c.retake === undefined) return 'Open subject';
    if (c.retake) return 'Retake';
    if (c.elective && c.yearLevel == null) return 'Extra elective';
    const mine = Number(ctx && ctx.yearLevel) || null;
    const year = Number(c.yearLevel) || null;
    if (mine && year && year !== mine) return year < mine ? 'From year ' + year : 'Ahead: year ' + year;
    const term = Number(ctx && ctx.term) || null, sem = Number(c.termNo) || null;
    if (term && sem && sem !== term) return 'Other semester';
    return '';
}

/* What this student's request for THIS term looks like: an open one first, else the latest declined one (so the reason is read). */
function currentState(rows, year, term) {
    const mine = (rows ?? []).filter((r) => Number(r.academic_year) === Number(year) && Number(r.term) === Number(term));
    const open = mine.find((r) => r.status === 'approved') || mine.find((r) => r.status === 'pending');
    if (open) return { kind: open.status, row: open };
    const declined = mine.filter((r) => r.status === 'declined').sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))[0];
    return declined ? { kind: 'declined', row: declined } : { kind: 'none', row: null };
}

function requestProblem({ subjectIds, reason } = {}) {
    const ids = [...new Set((subjectIds ?? []).filter(Boolean))];
    if (!ids.length) return 'Choose the subject (or subjects) that go over your limit.';
    if (ids.length > 10) return 'Choose at most 10 subjects.';
    const text = String(reason ?? '').replace(/\s+/g, ' ').trim();
    const letters = (text.match(/\p{L}/gu) || []).length;
    if (text.length < 5 || text.length > 300 || letters < 3) return 'Write the reason in words (5 to 300 characters).';
    return '';
}

function describeError(error) {
    const text = String(error?.message ?? error ?? '');
    if (/failed to fetch|network|connection|timed? ?out|load failed/i.test(text)) return 'The connection was lost. Nothing was saved. Check your internet and try again.';
    if (/already have an overload request/i.test(text)) return 'You already have an overload request this term.';
    if (/not in your curriculum/i.test(text)) return 'One of those subjects is not in your curriculum.';
    if (/already passed or are taking/i.test(text)) return text.replace(/^.*?(You have already passed or are taking [^.]+\.).*$/i, '$1');
    if (/only a student/i.test(text)) return 'Only a student can ask for an overload.';
    if (/only a request that is still waiting/i.test(text)) return 'Only a request that is still waiting can be cancelled.';
    if (/reason/i.test(text)) return 'Write the reason in words (5 to 300 characters).';
    return text ? `Could not save: ${text}` : 'Could not save. Please try again.';
}

/* The note a student reads when the Dean did not approve: what was asked, the Dean's reason in their own words, and what to do next. */
function declinedNote(row) {
    const why = String((row && row.decision_reason) || '').trim();
    const when = row && row.decided_at ? new Date(row.decided_at) : null;
    const date = when && !Number.isNaN(when.getTime()) ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][when.getMonth()] + ' ' + when.getDate() + ', ' + when.getFullYear() : '';
    return '<div class="ov-declined" role="status">'
        + '<div class="ov-declined-head"><i class="fa-solid fa-circle-xmark" aria-hidden="true"></i><strong>Your overload request was not approved</strong>' + (date ? '<span class="dim">' + esc(date) + '</span>' : '') + '</div>'
        + (row && row.requested_units ? '<p class="ov-declined-asked">You asked for +' + esc(plural(row.requested_units, 'unit')) + '.</p>' : '')
        + '<p class="ov-declined-label">Reason from the Dean</p>'
        + '<blockquote class="ov-declined-why">' + (why ? esc(why) : 'No reason was written. Ask the Dean\'s office.') + '</blockquote>'
        + '<p class="ov-declined-next"><strong>What you can do:</strong> fix what the reason says, for example submit the letter to the Dean\'s office, then send a new request below. Your plan stays within your normal limit until a request is approved.</p></div>';
}

/* The pop-up shown in the middle of the screen after a request is sent: the request is not final until the letter reaches the office. */
function letterDialogHtml() {
    return '<div class="ov-dialog" role="alertdialog" aria-modal="true" aria-labelledby="ov-dlg-title" aria-describedby="ov-dlg-text">'
        + '<div class="ov-dlg-icon" aria-hidden="true"><i class="fa-solid fa-envelope-open-text"></i></div>'
        + '<h3 id="ov-dlg-title">Request sent to the Dean</h3>'
        + '<p id="ov-dlg-text">Your request is not final yet. <strong>Submit a letter to the Dean\'s office</strong> so your overload request can be noticed and approved. '
        + 'You will be notified here and on your phone once the Dean decides.</p>'
        + '<button type="button" class="btn-primary" data-ov-dlg="ok">OK, I understand</button></div>';
}

/* Shows the pop-up over the page. It closes with the button, the Escape key, or a click outside it; focus goes to the button and comes back after. */
function showLetterDialog(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || d.querySelector('.ov-modal')) return null;
    const back = d.activeElement;
    const modal = d.createElement('div');
    modal.className = 'ov-modal';
    modal.innerHTML = letterDialogHtml();
    d.body.appendChild(modal);
    const close = () => { modal.remove(); d.removeEventListener('keydown', onKey, true); if (back && back.focus) back.focus(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Tab') { e.preventDefault(); modal.querySelector('[data-ov-dlg="ok"]').focus(); } };
    modal.addEventListener('click', (e) => { if (e.target === modal || e.target.closest('[data-ov-dlg="ok"]')) close(); });
    d.addEventListener('keydown', onKey, true);
    modal.querySelector('[data-ov-dlg="ok"]').focus();
    return { close };
}

/* ---------- the database ---------- */

/* Runs a request query that may ask for the label column. build(label) returns the query: label is 'overload_units,' first; if the
   database does not have the column yet (before db/147 is applied) the same query is run again without it, so no page is lost. */
async function withLabel(build) {
    let r = await build('overload_units,');
    if (r && r.error && /overload_/.test(String(r.error.message))) r = await build('');
    return r;
}

async function approvedExtra(supabase, year, term) {
    if (!supabase || year == null || term == null) return 0;
    try {
        const { data, error } = await supabase.from('overload_request').select('approved_units')
            .eq('academic_year', year).eq('term', term).eq('status', 'approved').maybeSingle();
        return error ? 0 : Math.max(0, Math.floor(Number(data?.approved_units) || 0));
    } catch (e) { return 0; }
}

const SAMPLE_CANDIDATES = [
    { id: 901, code: 'CAP-102', title: 'Capstone Project 2', units: 3 },
    { id: 902, code: 'IT-ELEC2', title: 'IT Elective 2', units: 3 },
];

/* ---------- the card on Build your plan ---------- */

/* The three steps shown in the card. Each is 'done', 'current', 'failed' or 'todo'. */
const STEP_LABELS = ['Request sent', 'Dean decides', 'Submit your plan'];
function stepStates(kind) {
    if (kind === 'pending') return ['done', 'current', 'todo'];
    if (kind === 'approved') return ['done', 'done', 'current'];
    if (kind === 'declined') return ['done', 'failed', 'todo'];
    return ['todo', 'todo', 'todo'];
}

/* The tag in the card header. */
function tagFor(state) {
    if (state.kind === 'approved') return { cls: 'ok', text: 'Approved +' + plural(state.row.approved_units, 'unit') };
    if (state.kind === 'pending') return { cls: 'wait', text: 'Waiting for the Dean' };
    if (state.kind === 'declined') return { cls: 'off', text: 'Not approved' };
    return { cls: 'none', text: 'No request' };
}

/* The line under the bar when the plan is over the limit. It depends on where the request stands: ask, wait, or remove what is still over. */
function overText(kind, over, extra) {
    const left = Math.max(0, over - extra);
    if (left < 1) return '';
    const n = plural(left, 'unit');
    if (kind === 'pending') return 'Your plan is ' + n + ' over the limit. You can submit it once the Dean approves.';
    if (kind === 'approved') return 'Your plan is still ' + n + ' over, even with the approval. Remove ' + (left === 1 ? 'it' : 'them') + ', or ask the Dean for more.';
    return 'Your plan is ' + n + ' over the limit. Request an overload below, or remove a subject.';
}

/* The unit bar: used = units being taken now + units picked in the plan; the bar runs to the limit plus any approved extra. */
function loadBar(load) {
    const limit = Math.max(0, Math.floor(Number(load?.limit) || 0));
    if (!limit) return null;
    const extra = Math.max(0, Math.floor(Number(load?.extra) || 0));
    const used = Math.max(0, Math.floor((Number(load?.taking) || 0) + (Number(load?.selected) || 0)));
    const total = limit + extra;
    const pct = Math.min(100, Math.round((used / total) * 100));
    const over = Math.max(0, used - limit);
    return { limit, extra, used, total, pct, over, text: used + ' of ' + limit + ' units' + (extra ? ' (+' + extra + ' approved)' : ''), tone: over > extra ? 'bad' : over > 0 ? 'extra' : 'ok' };
}

async function mountStudent(container, { supabase = null, year = null, term = null, getCandidates, getContext, getLoad, onChange } = {}) {
    if (!container) return null;
    const preview = !supabase;
    const MIN_KEY = 'curriculogic.student.overload.min';
    const readMin = () => { try { return container.ownerDocument.defaultView.localStorage.getItem(MIN_KEY) === '1'; } catch (_) { return false; } };
    const saveMin = (v) => { try { container.ownerDocument.defaultView.localStorage.setItem(MIN_KEY, v ? '1' : '0'); } catch (_) { /* private window */ } };
    const st = { all: false, key: null, min: readMin(), rows: [], open: false, picked: new Set(), msg: null, busy: false, extra: 0, kind: 'none' };
    const candidates = () => (typeof getCandidates === 'function' ? getCandidates() : []) || [];
    const context = () => (typeof getContext === 'function' ? getContext() : {}) || {};
    const loadNow = () => (typeof getLoad === 'function' ? getLoad() : (preview ? { limit: 20, extra: 0, taking: 0, selected: 14 } : null));

    function say(text, kind) { st.msg = text ? { text, kind: kind || '' } : null; const el = container.querySelector('[data-ov="msg"]'); if (el) { el.textContent = text || ''; el.className = 'msg' + (kind ? ' is-' + kind : ''); } }

    async function load() {
        if (!preview) {
            const { data } = await supabase.from('overload_request')
                .select('id, academic_year, term, subject_ids, requested_units, reason, status, approved_units, decision_reason, decided_at, created_at')
                .order('created_at', { ascending: false }).limit(10);
            st.rows = data ?? [];
        }
        const s = currentState(st.rows, year, term);
        const extra = s.kind === 'approved' ? Math.max(0, Math.floor(Number(s.row.approved_units) || 0)) : 0;
        // the page hears about a new approval, a new request or a new decision, so it can tick and label the requested subjects
        const key = s.kind + ':' + (s.row ? s.row.id : '');
        const changed = extra !== st.extra || key !== st.key;
        st.extra = extra; st.key = key;
        draw();
        if (changed && typeof onChange === 'function') await onChange(extra, s);
    }

    function barHtml(kind) {
        const bar = loadBar(loadNow());
        if (!bar) return '';
        return '<div class="ov-limit"><div class="ov-limit-top"><span>Your limit this term: <strong>' + esc(plural(bar.limit, 'unit')) + '</strong></span>'
            + '<span class="dim" data-ov="bar-text">' + esc(bar.text) + '</span></div>'
            + '<div class="ov-bar ov-bar-' + bar.tone + '" aria-hidden="true"><i data-ov="bar-fill" style="width:' + bar.pct + '%"></i></div>'
            + '<p class="ov-over" data-ov="bar-over"' + (bar.over > bar.extra ? '' : ' hidden') + '>' + esc(overText(kind, bar.over, bar.extra)) + '</p></div>';
    }

    function stepsHtml(kind) {
        const states = stepStates(kind);
        return '<ol class="ov-steps" aria-label="Where your overload request stands">' + STEP_LABELS.map((label, i) =>
            '<li class="ov-step ov-step-' + states[i] + '"><span class="ov-dot">' + (states[i] === 'done' ? '<i class="fa-solid fa-check" aria-hidden="true"></i>' : states[i] === 'failed' ? '<i class="fa-solid fa-xmark" aria-hidden="true"></i>' : i + 1) + '</span><span>' + esc(label) + '</span></li>').join('') + '</ol>';
    }

    function formHtml() {
        if (!st.open) return '';
        const all = (preview ? SAMPLE_CANDIDATES : candidates()).map((c) => ({ ...c, why: reasonFor(c, context()) }));
        // only the subjects that can go over the limit, unless the student asks for every open subject
        const list = st.all ? all : all.filter((c) => c.why);
        const hidden = all.length - list.length;
        const units = all.filter((c) => st.picked.has(c.id)).reduce((t, c) => t + (Number(c.units) || 0), 0);
        const card = (c) => '<label class="ov-opt' + (st.picked.has(c.id) ? ' is-on' : '') + '"><input type="checkbox" data-ov="pick" value="' + esc(c.id) + '"' + (st.picked.has(c.id) ? ' checked' : '') + '>'
                + '<span class="ov-opt-main"><strong>' + esc(c.code) + '</strong><span>' + esc(c.title) + '</span></span>'
                + (c.why ? '<span class="ov-why">' + esc(c.why) + '</span>' : '') + '<span class="ov-opt-units">' + esc(plural(c.units, 'unit')) + '</span></label>';
        const mine = list.filter((c) => c.inPlan), others = list.filter((c) => !c.inPlan);
        const more = hidden > 0 ? '<p class="ov-more"><button type="button" class="btn-link" data-ov="all">Show all open subjects (' + hidden + ' more)</button></p>' : '';
        const cards = !all.length ? '<p class="dim">No subject is open to you this term.</p>'
            : !list.length ? '<p class="dim">None of your open subjects is normally over the limit: a regular subject of your year and semester fits within it. If yours is, show every open subject.</p>' + more
            : (mine.length ? '<p class="ov-group">From your plan</p>' + mine.map(card).join('') : '')
                + (others.length ? (mine.length ? '<p class="ov-group">Other subjects</p>' : '') + others.map(card).join('') : '') + more;
        return '<div class="ov-form">'
            + '<div class="ov-part"><div class="ov-part-head"><span class="ov-num">1</span><span class="ov-label">Which subject(s) from your plan go over your limit?</span><span class="ov-total" data-ov="sum">' + (units ? esc(plural(units, 'unit')) + ' selected' : 'Nothing selected yet') + '</span></div>'
            + '<div class="ov-list">' + cards + '</div></div>'
            + '<div class="ov-part"><div class="ov-part-head"><span class="ov-num">2</span><label class="ov-label" for="ov-reason">Why do you need the extra units?</label><span class="ov-total" data-ov="count">0 / 300</span></div>'
            + '<textarea id="ov-reason" data-ov="reason" rows="3" maxlength="300" placeholder="For example: I failed Capstone 2 and must retake it with my regular load"></textarea></div>'
            + '<div class="ov-callout"><i class="fa-solid fa-envelope-open-text" aria-hidden="true"></i><p>' + esc(LETTER_NOTE) + ' You will be notified here and on your phone.</p></div>'
            + '<div class="ov-actions"><button type="button" class="btn-link" data-ov="close">Cancel</button><button type="button" class="btn-primary" data-ov="send">Send to the Dean</button></div></div>';
    }

    function draw() {
        const s = currentState(st.rows, year, term);
        st.kind = s.kind;
        const tag = tagFor(s);
        let body;
        if (s.kind === 'approved') {
            body = '<p class="ov-status ok"><span class="ov-big">+' + esc(s.row.approved_units) + '</span><span><strong>Approved: +' + esc(plural(s.row.approved_units, 'unit')) + ' this term.</strong> You can now build and submit a plan over your limit. Your adviser still approves the plan, and it is labelled "Approved overload plan".</span></p>';
        } else if (s.kind === 'pending') {
            body = '<p class="ov-status wait"><span><strong>Waiting for the Dean</strong> (' + esc(plural(s.row.requested_units, 'unit')) + ' asked). ' + esc(LETTER_NOTE) + '</span></p>'
                + '<button type="button" class="btn-link" data-ov="cancel" data-id="' + esc(s.row.id) + '">Cancel this request</button>';
        } else {
            body = (s.kind === 'declined' ? declinedNote(s.row) : '')
                + '<p class="dim ov-ask">Need more units than your limit this term? Ask the Dean. ' + esc(LETTER_NOTE) + '</p>'
                + (st.open ? '' : '<button type="button" class="btn-small" data-ov="open"><i class="fa-solid fa-hand" aria-hidden="true"></i> Request overload</button>');
        }
        container.innerHTML = '<section class="card ov-card ov-' + s.kind + (st.min ? ' is-min' : '') + '"><div class="ov-head"><span class="ov-icon" aria-hidden="true"><i class="fa-solid fa-weight-hanging"></i></span>'
            + '<div class="ov-title"><strong>Unit overload</strong><span class="dim">Take more units than your limit, with the Dean\'s approval' + (preview ? ' · preview, nothing is saved' : '') + '</span></div>'
            + '<span class="ov-tag ov-tag-' + tag.cls + '">' + esc(tag.text) + '</span>'
            + '<button type="button" class="ov-min" data-ov="min" aria-expanded="' + (st.min ? 'false' : 'true') + '" title="' + (st.min ? 'Show' : 'Minimize') + '"><i class="fa-solid ' + (st.min ? 'fa-chevron-down' : 'fa-minus') + '" aria-hidden="true"></i><span>' + (st.min ? 'Show' : 'Minimize') + '</span></button></div>'
            + '<div class="ov-body">' + barHtml(s.kind) + stepsHtml(s.kind) + body + (s.kind === 'approved' || s.kind === 'pending' ? '' : formHtml()) + '<div class="msg" role="status" data-ov="msg"></div></div></section>';
        if (st.msg) say(st.msg.text, st.msg.kind);
    }

    /* Redraws only the bar (the page calls it whenever the picked subjects change), so a form being typed in is left alone. */
    function setLoad() {
        const bar = loadBar(loadNow());
        const fill = container.querySelector('[data-ov="bar-fill"]');
        if (!bar || !fill) return;
        fill.style.width = bar.pct + '%';
        fill.parentElement.className = 'ov-bar ov-bar-' + bar.tone;
        const text = container.querySelector('[data-ov="bar-text"]'); if (text) text.textContent = bar.text;
        const over = container.querySelector('[data-ov="bar-over"]');
        if (over) { over.hidden = !(bar.over > bar.extra); over.textContent = overText(st.kind, bar.over, bar.extra); }
    }

    container.addEventListener('input', (e) => {
        if (e.target.matches('[data-ov="reason"]')) { const c = container.querySelector('[data-ov="count"]'); if (c) c.textContent = e.target.value.length + ' / 300'; }
    });
    container.addEventListener('change', (e) => {
        if (!e.target.matches('[data-ov="pick"]')) return;
        const id = Number(e.target.value);
        if (e.target.checked) st.picked.add(id); else st.picked.delete(id);
        e.target.closest('.ov-opt')?.classList.toggle('is-on', e.target.checked);
        const list = preview ? SAMPLE_CANDIDATES : candidates();
        const units = list.filter((c) => st.picked.has(c.id)).reduce((t, c) => t + (Number(c.units) || 0), 0);
        const sum = container.querySelector('[data-ov="sum"]');
        if (sum) sum.textContent = units ? plural(units, 'unit') + ' selected' : 'Nothing selected yet';
    });

    container.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-ov]');
        if (!b || b.matches('input, textarea')) return;
        const act = b.dataset.ov;
        if (act === 'open') { st.open = true; st.all = false; st.picked = new Set(candidates().filter((c) => c.inPlan && reasonFor(c, context())).map((c) => c.id)); say(''); draw(); return; }
        if (act === 'all') { st.all = true; draw(); return; }
        if (act === 'min') { st.min = !st.min; saveMin(st.min); draw(); return; }
        if (act === 'close') { st.open = false; say(''); draw(); return; }
        if (preview && (act === 'send' || act === 'cancel')) return say('Preview: nothing is saved here.', 'error');
        if (st.busy) return;
        if (act === 'send') {
            const ids = [...st.picked];
            const reason = container.querySelector('[data-ov="reason"]')?.value ?? '';
            const problem = requestProblem({ subjectIds: ids, reason });
            if (problem) return say(problem, 'error');
            st.busy = true; b.disabled = true;
            const { error } = await supabase.rpc('student_request_overload', { p_subject_ids: ids, p_reason: reason });
            st.busy = false; b.disabled = false;
            if (error) return say(describeError(error), 'error');
            st.open = false; st.picked = new Set();
            await load();
            say('Sent to the Dean.', 'success');
            showLetterDialog(container.ownerDocument);        // the note in the middle of the screen: submit a letter to the Dean's office
            return;
        }
        if (act === 'cancel') {
            st.busy = true; b.disabled = true;
            const { error } = await supabase.rpc('student_cancel_overload', { p_id: Number(b.dataset.id) });
            st.busy = false; b.disabled = false;
            if (error) return say(describeError(error), 'error');
            await load();
            return say('The request was cancelled.', 'success');
        }
    });

    await load();
    return { reload: load, setLoad, extra: () => st.extra };
}

return { LETTER_NOTE, pill, reasonFor, currentState, requestProblem, describeError, approvedExtra, withLabel, stepStates, tagFor, loadBar, overText, declinedNote, letterDialogHtml, showLetterDialog, mountStudent };

}));
