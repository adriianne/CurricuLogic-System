// clashallow.js
// Clash override (db/156): the Department lets one student take two sections that overlap, this term only. This module
// reads those rows, marks the plan items they cover, draws the small label and draws the Department's panel.
//
//   await ClashAllow.load(client, studentRowId, { term, year })  -> rows
//   ClashAllow.allows(rows, subjectA, sectionA, subjectB, sectionB)  -> the row, or null
//   ClashAllow.mark(items, rows)          sets item.clashOk = [ids of the items it may overlap]
//   await ClashAllow.apply(client, requestId, items)   load + mark for one plan
//
// A failed read (the table is not there yet, or no permission) gives [], so nothing is ever allowed by accident.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.ClashAllow = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function load(client, studentRowId, term) {
    if (!client || !studentRowId || !term?.term || !term?.year) return [];
    try {
        const { data, error } = await client.from('clash_override')
            .select('id, student_id, subject_a, section_a, subject_b, section_b, reason, granted_at')
            .eq('student_id', studentRowId)
            .eq('academic_year', term.year)
            .eq('term', term.term)
            .is('revoked_at', null);
        if (error) { console.warn('clash allowances: could not be read.', error.message); return []; }
        return data ?? [];
    } catch (e) {
        console.warn('clash allowances: could not be read.', e.message);
        return [];
    }
}

/* Either way round: the row stores the smaller subject id first, the caller does not have to. */
function allows(rows, subjectA, sectionA, subjectB, sectionB) {
    const is = (r, s1, c1, s2, c2) => r.subject_a === s1 && r.section_a === c1 && r.subject_b === s2 && r.section_b === c2;
    return (rows ?? []).find((r) => is(r, subjectA, sectionA, subjectB, sectionB) || is(r, subjectB, sectionB, subjectA, sectionA)) ?? null;
}

const subjectOf = (item) => item?.subject_id ?? item?.subject?.id;

function mark(items, rows) {
    for (const a of items ?? []) {
        const covered = (items ?? [])
            .map((b) => ({ b, row: b === a ? null : allows(rows, subjectOf(a), a.offering?.section, subjectOf(b), b.offering?.section) }))
            .filter((x) => x.row);
        a.clashOk = covered.map((x) => x.b.id);
        a.clashReason = covered[0]?.row.reason ?? null;
    }
    return items;
}

async function apply(client, requestId, items) {
    if (!client || !requestId || !items?.length) return items;
    try {
        const { data: req } = await client.from('request').select('student_id, requested_term, requested_year').eq('id', requestId).maybeSingle();
        if (req) mark(items, await load(client, req.student_id, { term: req.requested_term, year: req.requested_year }));
    } catch (e) {
        console.warn('clash allowances: could not be applied.', e.message);
    }
    return items;
}

/* The label beside a subject in a marked plan, or '' when it has no allowance. */
function pill(item) {
    return item?.clashOk?.length
        ? `<span class="pg-chip open unlock-pill" title="${esc('Reason: ' + item.clashReason)}">Clash allowed by Dean</span>` : '';
}

/* ---- the Department's panel ---------------------------------------------- */

/* sections: [{ key, subjectId, code, section, meetings }] — every section posted this term of the subjects the student
   has not passed. codeOf / when are worked out from it, so the panel needs no other data. */
function panelHtml(state, sc) {
    const byKey = new Map(state.sections.map((s) => [s.key, s]));
    const find = (subjectId, section) => state.sections.find((s) => s.subjectId === subjectId && s.section === section);
    const when = (s) => (s?.meetings ?? []).map((m) => sc.describeMeetings('', [m])).join(' + ');
    const name = (subjectId, section) => `${find(subjectId, section)?.code ?? 'Subject'} ${section}`;

    const active = state.rows.map((r) => `
        <li class="unlock-row">
            <div><strong class="mono">${esc(name(r.subject_a, r.section_a))}</strong> with <strong class="mono">${esc(name(r.subject_b, r.section_b))}</strong>
                <span class="row-sub">Reason: ${esc(r.reason)}</span></div>
            <button type="button" class="btn-link" data-clash-cancel="${esc(r.id)}">Cancel</button>
        </li>`).join('');

    const options = (chosen) => '<option value="">Choose a section</option>' + state.sections.map((s) =>
        `<option value="${esc(s.key)}"${s.key === chosen ? ' selected' : ''}>${esc(`${s.code} ${s.section} · ${when(s)}`)}</option>`).join('');

    const verdict = check(byKey.get(state.first), byKey.get(state.second), state.rows, sc);

    return `
        ${active ? `<h4 class="unlock-head">Allowed this term</h4><ul class="unlock-list">${active}</ul>` : ''}
        ${state.sections.length ? `
        <div class="unlock-form">
            <label>First section<select data-clash-pick="first">${options(state.first)}</select></label>
            <label>Second section<select data-clash-pick="second">${options(state.second)}</select></label>
        </div>
        <p class="dim" data-clash-verdict>${esc(verdict.text)}</p>
        <div class="unlock-form">
            <label>Reason (required)<input type="text" data-clash-reason maxlength="300" value="${esc(state.reason)}" placeholder="Why may these two overlap?"></label>
            <button type="button" class="btn-small" data-clash-save${verdict.ok ? '' : ' disabled'}>Allow this clash</button>
        </div>` : '<p class="dim">No section is posted this term for a subject this student still needs.</p>'}
        <p class="form-msg unlock-msg" role="alert" hidden></p>`;
}

/* Whether the two chosen sections can be allowed, with the sentence to show. */
function check(a, b, rows, sc) {
    if (!a || !b) return { ok: false, text: 'Pick the two sections that overlap.' };
    if (a.subjectId === b.subjectId) return { ok: false, text: 'Pick two different subjects.' };
    if (allows(rows, a.subjectId, a.section, b.subjectId, b.section)) return { ok: false, text: 'These two are already allowed.' };
    const clash = a.meetings.some((m1) => b.meetings.some((m2) => sc.meetingsClash(m1, m2)));
    return clash ? { ok: true, text: 'These two sections overlap.' } : { ok: false, text: 'These two do not overlap, so nothing needs to be allowed.' };
}

/* Draws the panel in el and keeps it working.
     sections  see panelHtml
     sc        ScheduleConflicts
     client    Supabase client; null shows the panel without saving (preview) */
async function mount(el, { client, studentRowId, term, sections, sc, isCurrent = () => true }) {
    const state = { sections, rows: [], first: '', second: '', reason: '', busy: false };
    const message = (text) => {
        const p = el.querySelector('.unlock-msg');
        if (p) { p.textContent = text; p.hidden = !text; }
    };
    const draw = () => { el.innerHTML = panelHtml(state, sc); };
    const refresh = async () => {
        state.rows = client ? await load(client, studentRowId, term) : state.rows;
        if (isCurrent()) draw();
    };
    const call = async (name, args) => {
        if (state.busy) return;
        if (!client) return message('Preview only: nothing is saved.');
        state.busy = true;
        const { error } = await client.rpc(name, args);
        state.busy = false;
        if (!isCurrent()) return;
        if (error) return message(error.message);
        state.first = state.second = state.reason = '';
        await refresh();
    };

    el.onchange = (ev) => {
        const which = ev.target.dataset?.clashPick;
        if (!which) return;
        state[which] = ev.target.value;
        draw();
        el.querySelector(`[data-clash-pick="${which}"]`)?.focus();
    };
    el.oninput = (ev) => { if (ev.target.matches('[data-clash-reason]')) state.reason = ev.target.value; };
    el.onclick = (ev) => {
        const hit = (attr) => ev.target.closest('[' + attr + ']');
        let b;
        if (hit('data-clash-save')) {
            const a = state.sections.find((s) => s.key === state.first);
            const z = state.sections.find((s) => s.key === state.second);
            if (!check(a, z, state.rows, sc).ok) return;
            const reason = state.reason.trim();
            if (reason.length < 5) return message('Give a reason of at least 5 characters.');
            call('grant_clash_override', {
                p_student_id: studentRowId, p_subject_a: a.subjectId, p_section_a: a.section,
                p_subject_b: z.subjectId, p_section_b: z.section, p_reason: reason,
            });
        } else if ((b = hit('data-clash-cancel'))) {
            // first press asks, second press cancels
            if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Press again to cancel'; return; }
            call('revoke_clash_override', { p_id: Number(b.dataset.clashCancel), p_reason: null });
        }
    };

    el.innerHTML = '<p class="dim">Loading</p>';
    try { await refresh(); }
    catch (e) { console.warn('clash panel failed:', e.message); el.innerHTML = '<p class="dim">Could not load the clash allowances.</p>'; }
}

return { load, allows, mark, apply, pill, check, panelHtml, mount };
}));
