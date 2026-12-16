// sectionallow.js
// Full section (db/158): the Department closes a section when it is full. The Dean may still let ONE student into it, this
// term only. For that student the section counts as open.
//
//   SectionAllow.load(client, studentRowId, { term, year })  -> rows { id, subject_id, section, reason }
//   SectionAllow.open(offerings, rows)     the offering rows, with the allowed sections marked is_open = true
//   SectionAllow.mount(el, {...})          the Department's panel
//
// A failed read (the table is not there yet, or no permission) gives [], so nothing is ever allowed by accident.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.SectionAllow = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function load(client, studentRowId, term) {
    if (!client || !studentRowId || !term?.term || !term?.year) return [];
    try {
        const { data, error } = await client.from('section_override')
            .select('id, subject_id, section, reason, granted_at')
            .eq('student_id', studentRowId)
            .eq('academic_year', term.year)
            .eq('term', term.term)
            .is('revoked_at', null);
        if (error) { console.warn('section allowances: could not be read.', error.message); return []; }
        return data ?? [];
    } catch (e) {
        console.warn('section allowances: could not be read.', e.message);
        return [];
    }
}

const allows = (rows, subjectId, section) => (rows ?? []).some((r) => r.subject_id === subjectId && r.section === section);

/* Copies only the rows it changes; the rest are passed through. */
function open(offerings, rows) {
    return (offerings ?? []).map((o) => (o.is_open === false && allows(rows, o.subject_id, o.section) ? { ...o, is_open: true } : o));
}

/* ---- the Department's panel ---------------------------------------------- */

/* state.sections: [{ key, subjectId, code, section, when }] — the CLOSED sections of the subjects the student has not passed. */
function panelHtml(state) {
    const name = (r) => `${state.codes.get(r.subject_id) ?? 'Subject'} ${r.section}`;
    const active = state.rows.map((r) => `
        <li class="unlock-row">
            <div><strong class="mono">${esc(name(r))}</strong><span class="row-sub">Reason: ${esc(r.reason)}</span></div>
            <button type="button" class="btn-link" data-sec-cancel="${esc(r.id)}">Cancel</button>
        </li>`).join('');
    const free = state.sections.filter((s) => !allows(state.rows, s.subjectId, s.section));
    return `
        ${active ? `<h4 class="unlock-head">Allowed this term</h4><ul class="unlock-list">${active}</ul>` : ''}
        ${free.length ? `
        <div class="unlock-form">
            <label>Full section<select data-sec-pick><option value="">Choose a section</option>${free.map((s) =>
                `<option value="${esc(s.key)}"${s.key === state.pick ? ' selected' : ''}>${esc(`${s.code} ${s.section} · ${s.when}`)}</option>`).join('')}</select></label>
            <label>Reason (required)<input type="text" data-sec-reason maxlength="300" value="${esc(state.reason)}" placeholder="Why may this student still enrol?"></label>
            <button type="button" class="btn-small" data-sec-save${state.pick ? '' : ' disabled'}>Allow this student</button>
        </div>` : '<p class="dim">No section is closed as full for a subject this student still needs. Close one under Section demand on the Dashboard.</p>'}
        <p class="form-msg unlock-msg" role="alert" hidden></p>`;
}

async function mount(el, { client, studentRowId, term, sections, codes, isCurrent = () => true }) {
    const state = { sections, codes, rows: [], pick: '', reason: '', busy: false };
    const message = (text) => {
        const p = el.querySelector('.unlock-msg');
        if (p) { p.textContent = text; p.hidden = !text; }
    };
    const draw = () => { el.innerHTML = panelHtml(state); };
    const refresh = async () => {
        state.rows = await load(client, studentRowId, term);
        if (isCurrent()) draw();
    };
    const call = async (name, args) => {
        if (state.busy) return;
        state.busy = true;
        // the answer can take a few seconds: say so, and stop a second press
        el.querySelectorAll('button').forEach((x) => { x.disabled = true; });
        message('Saving…');
        const { error } = await client.rpc(name, args);
        state.busy = false;
        if (!isCurrent()) return;
        if (error) {
            draw();
            return message(error.message);
        }
        state.pick = state.reason = '';
        await refresh();
    };

    el.onchange = (ev) => { if (ev.target.matches('[data-sec-pick]')) { state.pick = ev.target.value; draw(); } };
    el.oninput = (ev) => { if (ev.target.matches('[data-sec-reason]')) state.reason = ev.target.value; };
    el.onclick = (ev) => {
        let b;
        if (ev.target.closest('[data-sec-save]')) {
            const s = state.sections.find((x) => x.key === state.pick);
            if (!s) return;
            const reason = state.reason.trim();
            if (reason.length < 5) return message('Give a reason of at least 5 characters.');
            call('grant_section_override', { p_student_id: studentRowId, p_subject_id: s.subjectId, p_section: s.section, p_reason: reason });
        } else if ((b = ev.target.closest('[data-sec-cancel]'))) {
            // first press asks, second press cancels
            if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Press again to cancel'; return; }
            call('revoke_section_override', { p_id: Number(b.dataset.secCancel) });
        }
    };

    el.innerHTML = '<p class="dim">Loading</p>';
    await refresh();
}

return { load, allows, open, panelHtml, mount };
}));
