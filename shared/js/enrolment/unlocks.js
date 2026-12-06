// unlocks.js
// Force unlock (db/135): the Department lets one student take one subject this term without its prerequisite or
// year-level requirement. This module reads those rows and draws the small label the other pages show.
//
//   await Unlocks.load(client, studentRowId, { term, year })  -> [{ id, student_id, subject_id, reason, granted_at }]
//   Unlocks.subjectIds(rows)                                  -> [subject ids]   for engine.assess({ unlocked })
//   Unlocks.pill(rows, subjectId)                             -> '' or the "Unlocked by Dean" label (HTML, escaped)
//
// A failed read (the table is not there yet, or no permission) gives [], so nothing is ever unlocked by accident.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.Unlocks = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function load(client, studentRowId, term) {
    if (!client || !studentRowId || !term?.term || !term?.year) return [];
    try {
        const { data, error } = await client.from('prerequisite_override')
            .select('id, student_id, subject_id, reason, granted_at')
            .eq('student_id', studentRowId)
            .eq('academic_year', term.year)
            .eq('term', term.term)
            .is('revoked_at', null);
        if (error) { console.warn('unlocks: could not be read.', error.message); return []; }
        return data ?? [];
    } catch (e) {
        console.warn('unlocks: could not be read.', e.message);
        return [];
    }
}

const subjectIds = (rows) => (rows ?? []).map((r) => r.subject_id);

function pill(rows, subjectId) {
    const row = (rows ?? []).find((r) => r.subject_id === subjectId);
    if (!row) return '';
    return `<span class="pg-chip open unlock-pill" title="${esc('Reason: ' + row.reason)}">Unlocked by Dean</span>`;
}

/* The Department's panel on a student's page.
     result  engine.assess() run WITH the active unlocks
     rows    the active unlock rows
   Returns { active, locked }: active = unlocked subjects (with what each skips), locked = subjects the Dean may unlock.
   A subject whose only unmet conditions are co-requisites, or an elective slot with nothing to fill it, is listed
   without a button: unlocking it would change nothing. */
function panelData(result, rows) {
    const live = new Map((rows ?? []).map((r) => [r.subject_id, r]));
    const entries = [...(result?.eligible ?? []), ...(result?.locked ?? [])];
    const byId = new Map(entries.map((e) => [e.subject.id, e]));
    const active = [...live.values()].map((r) => {
        const e = byId.get(r.subject_id);
        return {
            id: r.id, subjectId: r.subject_id, reason: r.reason,
            code: e?.subject.code ?? '', title: e?.subject.title ?? '',
            skipped: (e?.override?.waived ?? []).map((c) => c.detail),
            stillLocked: (result?.locked ?? []).some((l) => l.subject.id === r.subject_id) ? (e.unmet ?? []).map((c) => c.detail) : [],
        };
    });
    const locked = (result?.locked ?? [])
        .filter((e) => !live.has(e.subject.id))
        .map((e) => ({
            subjectId: e.subject.id, code: e.subject.code, title: e.subject.title,
            unmet: (e.unmet ?? []).map((c) => c.detail),
            canUnlock: (e.unmet ?? []).some((c) => c.type !== 'co_requisite' && !c.noElectives),
        }));
    return { active, locked };
}

function panelHtml(data, { openId = null, search = '' } = {}) {
    const term = search.trim().toLowerCase();
    const shown = data.locked.filter((s) => !term || (s.code + ' ' + s.title).toLowerCase().includes(term));
    const active = data.active.map((a) => `
        <li class="unlock-row is-on">
            <div><strong class="mono">${esc(a.code)}</strong> ${esc(a.title)}
                <span class="row-sub">Reason: ${esc(a.reason)}</span>
                ${a.skipped.length ? `<span class="row-sub">Skips: ${esc(a.skipped.join(' '))}</span>` : ''}
                ${a.stillLocked.length ? `<span class="row-sub">Still locked: ${esc(a.stillLocked.join(' '))}</span>` : ''}</div>
            <button type="button" class="btn-link" data-unlock-cancel="${esc(a.id)}">Cancel unlock</button>
        </li>`).join('');
    const locked = shown.map((s) => `
        <li class="unlock-row">
            <div><strong class="mono">${esc(s.code)}</strong> ${esc(s.title)}
                <span class="row-sub">${esc(s.unmet.join(' '))}</span>
                ${openId === s.subjectId ? `
                <span class="unlock-form">
                    <label>Reason (required)<input type="text" data-unlock-reason maxlength="300" placeholder="Why is this subject being unlocked?"></label>
                    <button type="button" class="btn-small" data-unlock-save="${esc(s.subjectId)}">Confirm unlock</button>
                    <button type="button" class="btn-link" data-unlock-close>Close</button>
                </span>` : ''}</div>
            ${s.canUnlock && openId !== s.subjectId ? `<button type="button" class="btn-link" data-unlock-open="${esc(s.subjectId)}">Unlock</button>` : ''}
        </li>`).join('');
    return `
        ${active ? `<h4 class="unlock-head">Unlocked this term</h4><ul class="unlock-list">${active}</ul>` : ''}
        <h4 class="unlock-head">Locked subjects (${data.locked.length})</h4>
        ${data.locked.length > 8 ? `<input type="search" class="unlock-search" data-unlock-search value="${esc(search)}" placeholder="Search code or title" aria-label="Search locked subjects">` : ''}
        <ul class="unlock-list">${locked || '<li class="dim">No locked subject to show.</li>'}</ul>
        <p class="form-msg unlock-msg" role="alert" hidden></p>`;
}

/* Draws the panel in el and keeps it working.
     assess(rows)  -> Promise of the engine result for this student with these unlock rows
     client        Supabase client; null shows the panel without saving (preview) */
async function mount(el, { client, studentRowId, term, assess, isCurrent = () => true }) {
    const state = { openId: null, search: '', rows: [], data: { active: [], locked: [] }, busy: false };
    const message = (text) => {
        const p = el.querySelector('.unlock-msg');
        if (p) { p.textContent = text; p.hidden = !text; }
    };
    const draw = () => { el.innerHTML = panelHtml(state.data, state); };
    const refresh = async () => {
        state.rows = client ? await load(client, studentRowId, term) : state.rows;
        const result = await assess(state.rows);
        if (!isCurrent()) return;
        state.data = panelData(result, state.rows);
        draw();
    };
    const call = async (name, args) => {
        if (state.busy) return;
        if (!client) return message('Preview only: nothing is saved.');
        state.busy = true;
        const { error } = await client.rpc(name, args);
        state.busy = false;
        if (!isCurrent()) return;
        if (error) return message(error.message);
        state.openId = null;
        await refresh();
    };

    el.onclick = (ev) => {
        const hit = (attr) => ev.target.closest('[' + attr + ']');
        let b;
        if ((b = hit('data-unlock-open'))) { state.openId = Number(b.dataset.unlockOpen); draw(); el.querySelector('[data-unlock-reason]')?.focus(); }
        else if (hit('data-unlock-close')) { state.openId = null; draw(); }
        else if ((b = hit('data-unlock-save'))) {
            const reason = el.querySelector('[data-unlock-reason]')?.value.trim() ?? '';
            if (reason.length < 5) return message('Give a reason of at least 5 characters.');
            call('grant_prerequisite_override', { p_student_id: studentRowId, p_subject_id: Number(b.dataset.unlockSave), p_reason: reason });
        } else if ((b = hit('data-unlock-cancel'))) {
            // first press asks, second press cancels
            if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Press again to cancel the unlock'; return; }
            call('revoke_prerequisite_override', { p_id: Number(b.dataset.unlockCancel), p_reason: null });
        }
    };
    el.oninput = (ev) => {
        if (!ev.target.matches('[data-unlock-search]')) return;
        state.search = ev.target.value;
        draw();
        const box = el.querySelector('[data-unlock-search]');
        box?.focus();
        box?.setSelectionRange(box.value.length, box.value.length);
    };

    el.innerHTML = '<p class="dim">Loading</p>';
    try { await refresh(); }
    catch (e) { console.warn('unlock panel failed:', e.message); el.innerHTML = '<p class="dim">Could not load the locked subjects.</p>'; }
}

return { load, subjectIds, pill, panelData, panelHtml, mount };
}));
