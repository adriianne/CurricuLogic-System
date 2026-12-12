// overloadlist.js
//
// The Department's "Overload requests" list (db/147), shown on the Student requests page. A student asks to take more units than the
// limit; the Dean sees the requests (search by name or ID, tiles for Waiting, Approved, Declined), checks the letter the student
// submitted to the office, and approves what the student asked or declines with a reason. Next to each waiting request the Dean sees the
// student's current load and the subjects they failed, to help decide. A request from an earlier term has expired and cannot be decided.
// There is no box for the number of units: the Dean approves the units the student asked for (the units of the subjects they chose).
//
//   OverloadList.stateOf(row, year, term)        -> 'waiting' | 'expired' | 'approved' | 'declined' | 'cancelled'
//   OverloadList.counts(rows, year, term)        -> { waiting, approved, declined, all }
//   OverloadList.filterRows(rows, { filter, search, year, term })
//   OverloadList.loadSummary(records, studentId) -> { enrolledUnits, failed: [codes] }
//   OverloadList.initialsOf(student)             -> 'JB'
//   OverloadList.describeError(error)            -> the sentence to show
//   OverloadList.mount(container, { supabase, program, onChange })   draws the list and wires it
//
// Writes only through db/147's dept_decide_overload. Pure apart from mount(). Tested in tests/overload.test.mjs.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.OverloadList = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const TAB_LABEL = 'Overload requests';
const PAGE = 20;        // rows shown at first; "Show more" adds the same again, so a long list is never one endless scroll

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = one + 's') => `${n} ${Number(n) === 1 ? one : many}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TERM_NAME = { 1: '1st semester', 2: '2nd semester', 3: 'Summer' };
const personName = (s) => [s?.first_name, s?.last_name].filter(Boolean).join(' ').trim() || 'Student';
function dateText(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/* ---------- pure helpers ---------- */

function stateOf(row, year, term) {
    if (row.status !== 'pending') return row.status;
    const current = Number(row.academic_year) === Number(year) && Number(row.term) === Number(term);
    return current ? 'waiting' : 'expired';
}

function counts(rows, year, term) {
    const c = { waiting: 0, approved: 0, declined: 0, all: 0 };
    for (const r of rows ?? []) {
        const s = stateOf(r, year, term);
        if (c[s] !== undefined) c[s]++;
        c.all++;
    }
    return c;
}

function filterRows(rows, { filter = 'waiting', search = '', year = null, term = null } = {}) {
    const q = String(search ?? '').trim().toLowerCase();
    return (rows ?? []).filter((r) => {
        if (filter !== 'all' && stateOf(r, year, term) !== filter) return false;
        if (!q) return true;
        const hay = `${personName(r.student)} ${r.student?.student_id ?? ''}`.toLowerCase();
        return hay.includes(q);
    });
}

/* From the student's FAILED and ENROLLED records: the units being taken now, and the codes failed (each once). */
function loadSummary(records, studentId) {
    const mine = (records ?? []).filter((x) => x.student_id === studentId);
    const enrolledUnits = mine.filter((x) => x.status === 'ENROLLED').reduce((t, x) => t + (Number(x.subject?.units) || 0), 0);
    const failed = [...new Set(mine.filter((x) => x.status === 'FAILED').map((x) => x.subject?.code).filter(Boolean))].sort();
    return { enrolledUnits, failed };
}

const initialsOf = (s) => (((s?.first_name || '').trim()[0] || '') + ((s?.last_name || '').trim()[0] || '')).toUpperCase() || '?';

/* The most the database accepts as one approval (db/147). The Dean approves what the student asked, so a request above it cannot be approved. */
const MAX_APPROVE = 30;

function describeError(error) {
    const text = String(error?.message ?? error ?? '');
    if (/failed to fetch|network|connection|timed? ?out|load failed/i.test(text)) return 'The connection was lost. Nothing was saved. Check your internet and try again.';
    if (/earlier term/i.test(text)) return 'This request is from an earlier term and has expired.';
    if (/already decided or cancelled/i.test(text)) return 'That request was already decided or cancelled. Refresh the page to see how it is now.';
    if (/not found in your programme/i.test(text)) return 'That request was not found in your programme.';
    if (/only department staff|permission denied|42501/i.test(text)) return 'Only the Department of this programme can do this.';
    if (/extra units/i.test(text)) return 'The units asked are not between 1 and 30. Decline it and ask the student to choose fewer subjects.';
    if (/reason/i.test(text)) return 'Give the reason for declining, in words (5 to 300 characters).';
    return text ? `Could not save: ${text}` : 'Could not save. Please try again.';
}

/* ---------- sample data for the preview ---------- */

const SAMPLE = {
    year: 2026, term: 1,
    rows: [
        { id: 1, student_id: 's1', academic_year: 2026, term: 1, subject_ids: [901], requested_units: 3, reason: 'I failed Capstone 2 and must retake it with my regular load.', status: 'pending', created_at: '2026-12-09T03:00:00Z',
          student: { first_name: 'Jessa Mae', last_name: 'Bonifacio', student_id: '24001189', year_level: 4 } },
        { id: 2, student_id: 's2', academic_year: 2026, term: 1, subject_ids: [902], requested_units: 3, reason: 'Returning student, needs the extra subject to graduate on time.', status: 'approved', approved_units: 3, created_at: '2026-12-05T03:00:00Z',
          student: { first_name: 'Patricia', last_name: 'Arellano', student_id: '24001197', year_level: 3 } },
        { id: 3, student_id: 's3', academic_year: 2026, term: 1, subject_ids: [902], requested_units: 6, reason: 'Wants two electives in one term.', status: 'declined', decision_reason: 'No letter was received by the office.', created_at: '2026-12-02T03:00:00Z',
          student: { first_name: 'Paulo', last_name: 'Cabahug', student_id: '24001210', year_level: 2 } },
    ],
    subjects: { 901: { code: 'CAP-102', title: 'Capstone Project 2', units: 3 }, 902: { code: 'IT-ELEC2', title: 'IT Elective 2', units: 3 } },
    records: [
        { student_id: 's1', status: 'FAILED', subject: { code: 'CAP-102', units: 3 } },
        { student_id: 's1', status: 'ENROLLED', subject: { code: 'IT-401', units: 9 } },
    ],
};

/* Select all: a waiting request the Dean can approve in one go (not one above the 30-unit limit), and the totals of the ones picked. */
function approvable(row, year, term) { return stateOf(row, year, term) === 'waiting' && Number(row.requested_units) <= MAX_APPROVE; }
function bulkTotals(rows, ids) {
    const set = ids instanceof Set ? ids : new Set(ids ?? []);
    const picked = (rows ?? []).filter((r) => set.has(r.id));
    return { count: picked.length, units: picked.reduce((t, r) => t + (Number(r.requested_units) || 0), 0) };
}

/* ---------- the list ---------- */

async function mount(container, { supabase = null, program = null, onChange, onHistory } = {}) {
    if (!container) return null;
    const preview = !supabase;
    const st = {
        rows: preview ? SAMPLE.rows.map((r) => ({ ...r })) : [], subjects: preview ? SAMPLE.subjects : {}, records: preview ? SAMPLE.records : [],
        year: preview ? SAMPLE.year : null, term: preview ? SAMPLE.term : null, filter: 'waiting', search: '', deciding: null, open: null, limit: PAGE, msg: null, busy: false, picked: new Set(), confirmBulk: false, confirmOne: null,
    };

    function say(text, kind) { st.msg = text ? { text, kind: kind || '' } : null; const el = container.querySelector('[data-ol="msg"]'); if (el) { el.textContent = text || ''; el.className = 'msg' + (kind ? ` is-${kind}` : ''); } }

    async function load() {
        if (!preview) {
            const cfg = await supabase.from('system_config').select('current_academic_year, current_term').eq('id', 1).maybeSingle();
            st.year = cfg.data?.current_academic_year ?? null; st.term = cfg.data?.current_term ?? null;
            if (program?.id == null) { st.rows = []; draw(); return; }
            const { data, error } = await supabase.from('overload_request')
                .select('id, student_id, program_id, academic_year, term, subject_ids, requested_units, reason, status, approved_units, decision_reason, decided_at, created_at, '
                    + 'student:student_id(first_name, last_name, student_id, year_level)')
                .eq('program_id', program.id).order('created_at', { ascending: false }).limit(300);
            if (error) { st.rows = []; draw(); say(describeError(error), 'error'); return; }
            st.rows = data ?? [];
            const subjectIds = [...new Set(st.rows.flatMap((r) => r.subject_ids ?? []))];
            st.subjects = {};
            if (subjectIds.length) {
                const { data: subs } = await supabase.from('subject').select('id, code, title, units').in('id', subjectIds);
                for (const s of subs ?? []) st.subjects[s.id] = s;
            }
            // the load of the students whose request is still waiting: what they take now, and what they failed
            const ids = [...new Set(st.rows.filter((r) => stateOf(r, st.year, st.term) === 'waiting').map((r) => r.student_id))];
            st.records = [];
            if (ids.length) {
                const { data: recs } = await supabase.from('academic_record').select('student_id, status, subject:subject_id(code, units)')
                    .in('student_id', ids).in('status', ['FAILED', 'ENROLLED']);
                st.records = recs ?? [];
            }
        }
        const stillOpen = new Set(st.rows.filter((r) => approvable(r, st.year, st.term)).map((r) => r.id));
        st.picked = new Set([...st.picked].filter((id) => stillOpen.has(id)));
        if (!st.picked.size) st.confirmBulk = false;
        draw();
        if (typeof onChange === 'function') onChange(counts(st.rows, st.year, st.term).waiting);
    }

    function cardHtml(r) {
        const s = stateOf(r, st.year, st.term);
        const subs = (r.subject_ids ?? []).map((id) => st.subjects[id]).filter(Boolean);
        const codes = subs.map((x) => `<span class="rq-chip" title="${esc(x.title)}"><b>${esc(x.code)}</b></span>`).join('') || '<span class="dim">?</span>';
        const sum = loadSummary(st.records, r.student_id);
        const tag = s === 'waiting' ? ['wait', 'Waiting']
            : s === 'approved' ? ['ok', `Approved +${r.approved_units}`]
            : s === 'declined' ? ['off', 'Declined']
            : s === 'expired' ? ['none', 'Expired']
            : ['none', 'Cancelled'];
        const tooMany = Number(r.requested_units) > MAX_APPROVE;
        const open = st.open === r.id || st.deciding === r.id || st.confirmOne === r.id;
        const acts = s === 'waiting' ? `<button type="button" class="rq-approve rq-sm" data-ol="approve" data-id="${r.id}"${tooMany ? ' disabled title="More than 30 units: decline it and ask the student to choose fewer subjects"' : ''}><i class="fa-solid fa-check" aria-hidden="true"></i> Approve +${esc(r.requested_units)}</button>
                <button type="button" class="rq-decline rq-sm" data-ol="ask-decline" data-id="${r.id}" aria-label="Decline"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>` : '';
        const detail = open ? `<div class="rq-row-detail">
                <div class="rq-subjects">${subs.map((x) => `<span class="rq-chip"><b>${esc(x.code)}</b> ${esc(x.title)} · ${esc(plural(x.units, 'unit'))}</span>`).join('')}</div>
                <blockquote class="rq-quote">${esc(r.reason)}</blockquote>
                ${r.decision_reason ? `<p class="rq-note"><i class="fa-solid fa-comment" aria-hidden="true"></i> Department: ${esc(r.decision_reason)}</p>` : ''}
                <div class="rq-stats"><div><span>Units asked</span><b>${esc(r.requested_units)}</b></div>${s === 'waiting' ? `<div><span>Taking now</span><b>${esc(plural(sum.enrolledUnits, 'unit'))}</b></div><div><span>Failed before</span><b>${sum.failed.length ? esc(sum.failed.join(', ')) : 'none'}</b></div>` : ''}
                    <div><span>Sent</span><b>${esc(dateText(r.created_at))}${r.term ? ' · ' + esc(TERM_NAME[r.term] ?? '') : ''}</b></div></div>
                ${st.confirmOne === r.id ? `<div class="sw-decide"><p><strong>Approve +${esc(plural(r.requested_units, 'unit'))} for ${esc(personName(r.student))}?</strong> They are told and can submit a plan over the limit. Check that their letter reached the office. You can undo it from History for 10 minutes.</p>
                    <button type="button" class="rq-approve rq-sm" data-ol="approve-yes" data-id="${r.id}">Yes, approve +${esc(r.requested_units)}</button> <button type="button" class="btn-link" data-ol="approve-no">Cancel</button></div>` : ''}
                ${st.deciding === r.id ? `<div class="sw-decide"><p><strong>Decline this request?</strong> ${esc(personName(r.student))} reads your reason.</p>
                    <label for="ol-why">Reason</label><input type="text" id="ol-why" data-ol="why" maxlength="300" placeholder="For example: no letter was received by the office" autocomplete="off">
                    <button type="button" class="btn-primary" data-ol="decline" data-id="${r.id}">Decline</button> <button type="button" class="btn-link" data-ol="cancel">Cancel</button></div>` : ''}
            </div>` : '';
        const pick = approvable(r, st.year, st.term)
            ? `<label class="rq-pick"><input type="checkbox" data-ol="pick" value="${r.id}"${st.picked.has(r.id) ? ' checked' : ''} aria-label="Select ${esc(personName(r.student))}"></label>` : '';
        return `<article class="rq-row rq-${esc(s)}${open ? ' is-open' : ''}${pick ? ' has-pick' : ''}" data-row="${r.id}">
            ${pick}<div class="rq-row-main" data-ol="toggle" data-id="${r.id}" role="button" tabindex="0" aria-expanded="${open}">
                <span class="rq-avatar" aria-hidden="true">${esc(initialsOf(r.student))}</span>
                <div class="rq-who"><strong>${esc(personName(r.student))}</strong><span class="dim">${esc(r.student?.student_id ?? '')}${r.student?.year_level ? ' · Yr ' + esc(r.student.year_level) : ''}</span></div>
                <div class="rq-codes">${codes}</div>
                <div class="rq-short">${esc(r.reason)}</div>
                <div class="rq-units"><b>+${esc(r.requested_units)}</b><span class="dim">units</span></div>
                <div class="rq-state"><span class="ov-tag ov-tag-${tag[0]}">${esc(tag[1])}</span></div>
                <div class="rq-row-acts">${acts}</div>
                <i class="fa-solid fa-chevron-down rq-caret" aria-hidden="true"></i>
            </div>${detail}</article>`;
    }

    function draw() {
        const c = counts(st.rows, st.year, st.term);
        const tile = (key, label, n, tone) => `<button type="button" class="rq-tile rq-tile-${tone}" data-ol="filter" data-filter="${key}" aria-pressed="${st.filter === key}"><b>${n}</b><span>${esc(label)}</span></button>`;
        const list = filterRows(st.rows, { filter: 'waiting', search: st.search, year: st.year, term: st.term });
        const can = list.filter((r) => approvable(r, st.year, st.term));
        const tot = bulkTotals(st.rows, st.picked);
        const allOn = can.length > 0 && can.every((r) => st.picked.has(r.id));
        const bulk = can.length ? `<div class="rq-bulk"><label class="rq-bulk-all"><input type="checkbox" data-ol="pick-all"${allOn ? ' checked' : ''}> Select all (${can.length})</label>
                <span class="dim">${tot.count ? `${tot.count} selected · +${esc(plural(tot.units, 'unit'))}` : 'Tick the requests to approve together'}</span>
                <button type="button" class="rq-approve rq-sm" data-ol="bulk"${tot.count ? '' : ' disabled'}><i class="fa-solid fa-check-double" aria-hidden="true"></i> Approve selected${tot.count ? ` (${tot.count})` : ''}</button></div>
            ${st.confirmBulk && tot.count ? `<div class="sw-decide"><p><strong>Approve ${esc(plural(tot.count, 'request'))} (+${esc(plural(tot.units, 'unit'))} in total)?</strong> Each student is told and can submit a plan over the limit. Check that their letters reached the office.</p>
                <button type="button" class="rq-approve rq-sm" data-ol="bulk-yes">Yes, approve ${tot.count}</button> <button type="button" class="btn-link" data-ol="bulk-no">Cancel</button></div>` : ''}` : '';
        const emptyTitle = st.search ? 'No request matches that search' : 'Nothing is waiting';
        const emptyText = st.search ? 'Try another name or student ID.' : 'When a student asks for an overload, it appears here. Decided requests are in History.';
        container.innerHTML = `<div class="rq">
            ${preview ? '<p class="term-hint">Preview: this is sample data and nothing is saved.</p>' : ''}
            <p class="rq-hint">Check the letter the student submitted to the office, then approve what they asked or decline with a reason.</p>
            <div class="rq-tiles rq-tiles-2"><div class="rq-tile rq-tile-wait"><b>${c.waiting}</b><span>Waiting for your decision</span></div>
                <button type="button" class="rq-tile rq-tile-all" data-ol="history"><b>${c.approved + c.declined}</b><span>Decided: see History <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></span></button></div>
            <div class="rq-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <input type="search" data-ol="search" placeholder="Search by name or student ID" autocomplete="off" aria-label="Search overload requests" maxlength="100" value="${esc(st.search)}"></div>
            <div class="msg" role="status" data-ol="msg"></div>
            ${bulk}
            ${list.length ? `<div class="rq-list">${list.slice(0, st.limit).map(cardHtml).join('')}</div>${list.length > st.limit ? `<div class="rq-more"><span class="dim">Showing ${st.limit} of ${list.length}</span> <button type="button" class="btn-small" data-ol="more">Show ${Math.min(PAGE, list.length - st.limit)} more</button></div>` : list.length > PAGE ? `<p class="rq-more dim">Showing all ${list.length}</p>` : ''}` : `<div class="rq-empty"><span class="rq-empty-icon" aria-hidden="true"><i class="fa-solid fa-inbox"></i></span><h3>${emptyTitle}</h3><p>${emptyText}</p></div>`}
        </div>`;
        if (st.msg) say(st.msg.text, st.msg.kind);
    }

    container.addEventListener('input', (e) => {
        if (!e.target.matches('[data-ol="search"]')) return;
        st.search = e.target.value; st.limit = PAGE;
        const pos = e.target.selectionStart;
        draw();
        const box = container.querySelector('[data-ol="search"]');
        box?.focus(); box?.setSelectionRange(pos, pos);
    });

    container.addEventListener('change', (e) => {
        const t = e.target;
        if (t.matches('[data-ol="pick"]')) {
            const id = Number(t.value);
            if (t.checked) st.picked.add(id); else st.picked.delete(id);
            st.confirmBulk = false; draw(); return;
        }
        if (t.matches('[data-ol="pick-all"]')) {
            const ids = filterRows(st.rows, { filter: 'waiting', search: st.search, year: st.year, term: st.term }).filter((r) => approvable(r, st.year, st.term)).map((r) => r.id);
            if (t.checked) ids.forEach((id) => st.picked.add(id)); else ids.forEach((id) => st.picked.delete(id));
            st.confirmBulk = false; draw();
        }
    });

    container.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-ol]');
        if (!b || b.matches('input')) return;
        const act = b.dataset.ol;
        if (act === 'history') { if (typeof onHistory === 'function') onHistory(); return; }
        if (act === 'filter') { st.filter = b.dataset.filter; st.deciding = null; st.open = null; st.limit = PAGE; draw(); return; }
        if (act === 'more') { st.limit += PAGE; draw(); return; }
        if (act === 'toggle') { const id = Number(b.dataset.id); if (st.deciding === id) return; st.open = st.open === id ? null : id; draw(); return; }
        if (act === 'cancel') { st.deciding = null; say(''); draw(); return; }
        if (act === 'approve') { st.confirmOne = Number(b.dataset.id); st.deciding = null; st.open = st.confirmOne; say(''); draw(); return; }
        if (act === 'approve-no') { st.confirmOne = null; draw(); return; }
        if (act === 'ask-decline') { st.deciding = Number(b.dataset.id); st.confirmOne = null; say(''); draw(); container.querySelector('[data-ol="why"]')?.focus(); return; }
        if (act === 'bulk') { if (st.picked.size) { st.confirmBulk = true; say(''); draw(); } return; }
        if (act === 'bulk-no') { st.confirmBulk = false; draw(); return; }
        if (preview) return say('Preview: nothing is saved here.', 'error');
        if (st.busy) return;
        if (act === 'bulk-yes') {
            const todo = st.rows.filter((r) => st.picked.has(r.id) && approvable(r, st.year, st.term));
            if (!todo.length) return;
            st.busy = true; b.disabled = true;
            let ok = 0; const failed = [];
            // one decision at a time, the same call as the single Approve: the database approves the units each student asked for
            for (const r of todo) {
                const { error } = await supabase.rpc('dept_decide_overload', { p_id: r.id, p_approve: true, p_units: null, p_reason: null });
                if (error) failed.push(`${personName(r.student)}: ${describeError(error)}`); else ok++;
            }
            st.busy = false; st.confirmBulk = false; st.picked = new Set();
            await load();
            if (failed.length) return say(`Approved ${ok} of ${todo.length}. Not approved: ${failed.slice(0, 3).map((f) => f.replace(/\.+$/, '')).join(' · ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}.`, 'error');
            return say(`Approved ${plural(ok, 'request')}. The students are told and can submit their plans. They are now in History.`, 'success');
        }
        const id = Number(b.dataset.id);
        if (act === 'approve-yes') {
            const row = st.rows.find((r) => r.id === id);
            st.busy = true; b.disabled = true;
            // no units are sent: the database approves the units the student asked for
            const { error } = await supabase.rpc('dept_decide_overload', { p_id: id, p_approve: true, p_units: null, p_reason: null });
            st.busy = false; b.disabled = false;
            if (error) return say(describeError(error), 'error');
            st.confirmOne = null;
            await load();
            return say(`Approved +${plural(row?.requested_units ?? 0, 'unit')} for ${personName(row?.student)}. They are told and can submit the plan. It is now in History, where you can undo it for 10 minutes.`, 'success');
        }
        if (act === 'decline') {
            const why = container.querySelector('[data-ol="why"]')?.value ?? '';
            const letters = (why.match(/\p{L}/gu) || []).length;
            if (why.trim().length < 5 || letters < 3) return say('Give the reason for declining, in words (5 to 300 characters).', 'error');
            st.busy = true; b.disabled = true;
            const { error } = await supabase.rpc('dept_decide_overload', { p_id: id, p_approve: false, p_units: null, p_reason: why.trim() });
            st.busy = false; b.disabled = false;
            if (error) return say(describeError(error), 'error');
            st.deciding = null;
            await load();
            return say('Declined. The student was told why. It is now in History, where you can undo it for 10 minutes.', 'success');
        }
    });

    container.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-ol="toggle"]')) { e.preventDefault(); e.target.click(); }
    });

    await load();
    return { reload: load };
}

return { TAB_LABEL, MAX_APPROVE, approvable, bulkTotals, stateOf, counts, filterRows, loadSummary, initialsOf, describeError, dateText, mount, SAMPLE };

}));
