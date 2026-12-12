// requesthistory.js
//
// The "History" tab of the Department's Student requests page: every overload request that is no longer
// waiting (approved, declined, cancelled by the student, or expired because the term ended), newest first.
// One compact line per request; click a line to read the reasons. 20 rows at a time, a search by name or student ID, and filters.
// Read-only: nothing here changes a request.
//
//   RequestHistory.fromOverload(row, subjects, year, term)  -> a history row, or null while the request is still waiting
//   RequestHistory.counts(rows)                             -> { all, approved, declined, cancelled, expired }
//   RequestHistory.filterRows(rows, { filter, search })
//   RequestHistory.mount(container, { supabase, program })  -> { reload }
//
// Pure apart from mount(). Tested in tests/requesthistory.test.mjs.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.RequestHistory = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const PAGE = 20;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = one + 's') => `${n} ${Number(n) === 1 ? one : many}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TERM_NAME = { 1: '1st semester', 2: '2nd semester', 3: 'Summer' };
const personName = (s) => [s?.first_name, s?.last_name].filter(Boolean).join(' ').trim() || 'Student';
const initialsOf = (s) => (((s?.first_name || '').trim()[0] || '') + ((s?.last_name || '').trim()[0] || '')).toUpperCase() || '?';
function dateText(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/* ---------- pure helpers ---------- */

const OUTCOME = {
    approved: ['ok', 'Approved'], declined: ['off', 'Declined'], cancelled: ['none', 'Cancelled'], expired: ['none', 'Expired'],
};

function fromOverload(r, subjects, year, term) {
    let outcome = r.status;
    if (r.status === 'pending') {
        const current = Number(r.academic_year) === Number(year) && Number(r.term) === Number(term);
        if (current) return null;                 // still waiting: it is on the Overload requests tab
        outcome = 'expired';
    }
    if (!OUTCOME[outcome]) return null;
    const subs = (r.subject_ids ?? []).map((id) => (subjects ?? {})[id]).filter(Boolean);
    return {
        key: `o${r.id}`, id: r.id, decidedAt: r.decided_at ?? null, kind: 'overload', student: r.student ?? null, outcome,
        outcomeText: outcome === 'approved' ? `Approved +${r.approved_units ?? r.requested_units}` : OUTCOME[outcome][1],
        what: subs.length ? subs.map((x) => x.code).join(', ') : 'Overload',
        subjects: subs, units: Number(r.requested_units) || 0,
        when: r.decided_at || r.created_at, sent: r.created_at,
        term: r.term, studentReason: r.reason || '', deanReason: r.decision_reason || '',
    };
}

/* A decision can be taken back for ten minutes (db/149 checks it again). Only an approved or declined overload request. */
const UNDO_MS = 10 * 60 * 1000;
function canUndo(r, now = Date.now()) {
    if (!r || r.kind !== 'overload' || (r.outcome !== 'approved' && r.outcome !== 'declined') || r.id == null || !r.decidedAt) return false;
    const at = Date.parse(r.decidedAt);
    return Number.isFinite(at) && now - at >= 0 && now - at < UNDO_MS;
}

function counts(rows) {
    const c = { all: 0, approved: 0, declined: 0, cancelled: 0, expired: 0 };
    for (const r of rows ?? []) { if (c[r.outcome] !== undefined) c[r.outcome]++; c.all++; }
    return c;
}

function filterRows(rows, { filter = 'all', search = '' } = {}) {
    const q = String(search ?? '').trim().toLowerCase();
    return (rows ?? []).filter((r) => {
        if (filter !== 'all' && r.outcome !== filter) return false;
        if (!q) return true;
        return `${personName(r.student)} ${r.student?.student_id ?? ''}`.toLowerCase().includes(q);
    });
}

const byNewest = (a, b) => String(b.when ?? '').localeCompare(String(a.when ?? ''));

/* ---------- sample data for the preview ---------- */

const SAMPLE_ROWS = [
    { key: 'o1', kind: 'overload', student: { first_name: 'Patricia', last_name: 'Arellano', student_id: '24001197', year_level: 3 }, outcome: 'approved', outcomeText: 'Approved +3',
      what: 'IT-SAD21', subjects: [{ code: 'IT-SAD21', title: 'Systems Analysis and Design', units: 3 }], units: 3, when: '2026-12-09T03:00:00Z', sent: '2026-12-05T03:00:00Z', term: 2,
      studentReason: 'Returning student, needs the extra subject to graduate on time.', deanReason: '' },
    { key: 'o2', kind: 'overload', student: { first_name: 'Paulo', last_name: 'Cabahug', student_id: '24001210', year_level: 2 }, outcome: 'declined', outcomeText: 'Declined',
      what: 'IT-ELEC2', subjects: [{ code: 'IT-ELEC2', title: 'IT Elective 2', units: 3 }], units: 6, when: '2026-12-04T03:00:00Z', sent: '2026-12-02T03:00:00Z', term: 2,
      studentReason: 'Wants two electives in one term.', deanReason: 'No letter was received by the office.' },
];

/* ---------- the list ---------- */

async function mount(container, { supabase = null, program = null, onUndo } = {}) {
    if (!container) return null;
    const preview = !supabase;
    const st = { rows: preview ? SAMPLE_ROWS.map((r) => ({ ...r })) : [], filter: 'all', search: '', open: null, limit: PAGE, failed: '', notice: '', busy: false };

    async function load() {
        if (!preview) {
            st.failed = '';
            if (program?.id == null) { st.rows = []; draw(); return; }
            const cfg = await supabase.from('system_config').select('current_academic_year, current_term').eq('id', 1).maybeSingle();
            const year = cfg.data?.current_academic_year ?? null, term = cfg.data?.current_term ?? null;
            const rows = [];
            const o = await supabase.from('overload_request')
                .select('id, academic_year, term, subject_ids, requested_units, reason, status, approved_units, decision_reason, decided_at, created_at, student:student_id(first_name, last_name, student_id, year_level)')
                .eq('program_id', program.id).order('created_at', { ascending: false }).limit(300);
            if (o.error) st.failed = 'Could not load the overload history.';
            const subjectIds = [...new Set((o.data ?? []).flatMap((r) => r.subject_ids ?? []))];
            const subjects = {};
            if (subjectIds.length) {
                const { data: subs } = await supabase.from('subject').select('id, code, title, units').in('id', subjectIds);
                for (const s of subs ?? []) subjects[s.id] = s;
            }
            for (const r of o.data ?? []) { const h = fromOverload(r, subjects, year, term); if (h) rows.push(h); }
            st.rows = rows.sort(byNewest);
        }
        draw();
    }

    function rowHtml(r) {
        const [tone] = OUTCOME[r.outcome] ?? ['none'];
        const open = st.open === r.key;
        const detail = open ? `<div class="rq-row-detail">
                ${r.subjects.length ? `<div class="rq-subjects">${r.subjects.map((x) => `<span class="rq-chip"><b>${esc(x.code)}</b> ${esc(x.title)} · ${esc(plural(x.units, 'unit'))}</span>`).join('')}</div>` : ''}
                <p class="rq-h-label">${esc(personName(r.student))} wrote</p>
                <blockquote class="rq-quote">${esc(r.studentReason || 'No reason written.')}</blockquote>
                ${r.deanReason ? `<p class="rq-h-label">Department's reason</p><blockquote class="rq-quote rq-quote-dean">${esc(r.deanReason)}</blockquote>` : ''}
                <div class="rq-stats"><div><span>Sent</span><b>${esc(dateText(r.sent))}${r.term ? ' · ' + esc(TERM_NAME[r.term] ?? '') : ''}</b></div><div><span>${r.outcome === 'cancelled' ? 'Cancelled' : r.outcome === 'expired' ? 'Expired' : 'Decided'}</span><b>${esc(dateText(r.when))}</b></div></div>
                ${canUndo(r) ? `<div class="rq-undo"><span class="dim">Made a mistake? You can take this decision back for a few minutes after it was made.</span> <button type="button" class="btn-small" data-rh="undo" data-id="${esc(r.id)}"><i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Undo this decision</button></div>` : ''}
            </div>` : '';
        return `<article class="rq-row rq-${esc(r.outcome)}${open ? ' is-open' : ''}">
            <div class="rq-row-main rq-hrow" data-rh="toggle" data-key="${esc(r.key)}" role="button" tabindex="0" aria-expanded="${open}">
                <span class="rq-avatar" aria-hidden="true">${esc(initialsOf(r.student))}</span>
                <div class="rq-who"><strong>${esc(personName(r.student))}</strong><span class="dim">${esc(r.student?.student_id ?? '')}${r.student?.year_level ? ' · Yr ' + esc(r.student.year_level) : ''}</span></div>
                <div class="rq-codes"><span class="rq-kind">Overload</span><span class="rq-chip"><b>${esc(r.what)}</b></span></div>
                <div class="rq-short">${esc(r.deanReason || r.studentReason)}</div>
                <div class="rq-state"><span class="ov-tag ov-tag-${tone}">${esc(r.outcomeText)}</span></div>
                <div class="rq-when dim">${esc(dateText(r.when))}</div>
                <i class="fa-solid fa-chevron-down rq-caret" aria-hidden="true"></i>
            </div>${detail}</article>`;
    }

    function draw() {
        const c = counts(st.rows);
        const tile = (key, label, n, tone) => `<button type="button" class="rq-tile rq-tile-${tone}" data-rh="filter" data-filter="${key}" aria-pressed="${st.filter === key}"><b>${n}</b><span>${esc(label)}</span></button>`;
        const list = filterRows(st.rows, { filter: st.filter, search: st.search });
        const emptyTitle = st.search ? 'No request matches that search' : st.rows.length ? 'Nothing here' : 'No history yet';
        const emptyText = st.search ? 'Try another name or student ID.' : st.rows.length ? 'Choose another filter above.' : 'Requests you approve or decline appear here.';
        container.innerHTML = `<div class="rq">
            ${preview ? '<p class="term-hint">Preview: this is sample data.</p>' : ''}
            <p class="rq-hint">Requests that are done: approved, declined, cancelled by the student, or expired when the term ended. Click a line to read the reasons.</p>
            <div class="rq-tiles rq-tiles-5" role="group" aria-label="Filter history">${tile('all', 'All', c.all, 'all')}${tile('approved', 'Approved', c.approved, 'ok')}${tile('declined', 'Declined', c.declined, 'off')}${tile('cancelled', 'Cancelled', c.cancelled, 'none')}${tile('expired', 'Expired', c.expired, 'none')}</div>
            <div class="rq-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <input type="search" data-rh="search" placeholder="Search by name or student ID" autocomplete="off" aria-label="Search history" maxlength="100" value="${esc(st.search)}"></div>
            ${st.failed ? `<div class="msg is-error" role="status">${esc(st.failed)}</div>` : ''}
            ${st.notice ? `<div class="msg is-success" role="status">${esc(st.notice)}</div>` : ''}
            ${list.length ? `<div class="rq-list">${list.slice(0, st.limit).map(rowHtml).join('')}</div>${list.length > st.limit
                ? `<div class="rq-more"><span class="dim">Showing ${st.limit} of ${list.length}</span> <button type="button" class="btn-small" data-rh="more">Show ${Math.min(PAGE, list.length - st.limit)} more</button></div>`
                : list.length > PAGE ? `<p class="rq-more dim">Showing all ${list.length}</p>` : ''}`
                : `<div class="rq-empty"><span class="rq-empty-icon" aria-hidden="true"><i class="fa-solid fa-clock-rotate-left"></i></span><h3>${emptyTitle}</h3><p>${emptyText}</p></div>`}
        </div>`;
    }

    container.addEventListener('input', (e) => {
        if (!e.target.matches('[data-rh="search"]')) return;
        st.search = e.target.value; st.limit = PAGE;
        const pos = e.target.selectionStart;
        draw();
        const box = container.querySelector('[data-rh="search"]');
        box?.focus(); box?.setSelectionRange(pos, pos);
    });
    container.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-rh]');
        if (!b || b.matches('input')) return;
        const act = b.dataset.rh;
        if (act === 'undo') {
            if (preview) { st.failed = 'Preview: nothing is saved here.'; st.notice = ''; draw(); return; }
            if (st.busy) return;
            st.busy = true; b.disabled = true;
            const { error } = await supabase.rpc('dept_undo_overload', { p_id: Number(b.dataset.id) });
            st.busy = false;
            if (error) { st.failed = String(error.message || 'Could not undo the decision.'); st.notice = ''; st.open = null; draw(); return; }
            st.failed = ''; st.notice = 'The decision was undone. The request is waiting again on the Overload requests tab, and the student was told.'; st.open = null;
            await load();
            if (typeof onUndo === 'function') onUndo();
            return;
        }
        if (act === 'filter') { st.filter = b.dataset.filter; st.open = null; st.limit = PAGE; draw(); }
        else if (act === 'more') { st.limit += PAGE; draw(); }
        else if (act === 'toggle') { st.open = st.open === b.dataset.key ? null : b.dataset.key; draw(); }
    });
    container.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-rh="toggle"]')) { e.preventDefault(); e.target.click(); }
    });

    await load();
    return { reload: load };
}

return { PAGE, UNDO_MS, canUndo, fromOverload, counts, filterRows, byNewest, initialsOf, dateText, mount, SAMPLE_ROWS };

}));
