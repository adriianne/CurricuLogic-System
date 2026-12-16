// lateenrol.js
// Late enrolment (db/159): the Registrar closes enrolment for the term. After that a student may send a plan only when
// the Dean allows that one student. The server (submit-advising-request) does the refusing; the pages only explain.
//
//   LateEnrol.load(client, studentRowId, { term, year })  -> { open, allowance }   allowance = { id, reason } or null
//   LateEnrol.blocked(state)
//   LateEnrol.mountRegistrar(el, { client, term })        the open / close card
//   LateEnrol.mountDean(el, { client, studentRowId, term, isCurrent })
//
// No row means enrolment is open. A failed read also counts as open here, because the server checks again.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.LateEnrol = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CLOSED_TEXT = 'Enrolment is closed for this term. To send a plan now, ask the Dean to allow you to enrol late.';

async function load(client, studentRowId, term) {
    const state = { open: true, allowance: null, readable: false };
    if (!client || !term?.term || !term?.year) return state;
    try {
        const status = await client.from('enrolment_status').select('is_open')
            .eq('academic_year', term.year).eq('term', term.term).maybeSingle();
        if (status.error) { console.warn('enrolment status: could not be read.', status.error.message); return state; }
        state.readable = true;
        state.open = status.data?.is_open !== false;
        if (!studentRowId) return state;
        const late = await client.from('late_enrolment').select('id, reason')
            .eq('student_id', studentRowId).eq('academic_year', term.year).eq('term', term.term).is('revoked_at', null);
        if (late.error) console.warn('late enrolment: could not be read.', late.error.message);
        else state.allowance = late.data?.[0] ?? null;
    } catch (e) {
        console.warn('enrolment status: could not be read.', e.message);
    }
    return state;
}

const blocked = (state) => state?.open === false && !state.allowance;

/* What the student reads above the plan, or '' when there is nothing to say. */
function studentNote(state) {
    if (state?.open !== false) return '';
    return state.allowance ? 'Enrolment is closed, but the Dean allowed you to enrol late. You may send your plan.' : CLOSED_TEXT;
}

/* ---- the Registrar's card ------------------------------------------------ */

function registrarHtml(state) {
    const now = !state.readable ? 'not available' : state.open ? 'open' : 'closed';
    return `<section class="card" id="enrol-card">
        <div class="card-head"><span class="card-title">Enrolment</span><span class="card-note">this term</span></div>
        <div class="card-body">
            <p class="term-lead">Enrolment is <strong>${now}</strong>. ${state.open
                ? 'Students can send their plans.'
                : 'A student can send a plan only if the Dean allows that student to enrol late.'}</p>
            ${state.readable ? `<button type="button" class="btn-primary" data-enrol-toggle>${state.open ? 'Close enrolment' : 'Open enrolment'}</button>` : ''}
            <p class="form-msg enrol-msg" role="alert" hidden></p>
        </div></section>`;
}

/* One press asks, the second one acts; the button is off while the answer is coming. */
function twice(button, label) {
    if (button.dataset.sure) return true;
    button.dataset.sure = '1';
    button.textContent = label;
    return false;
}

async function mountRegistrar(el, { client, term }) {
    let state = await load(client, null, term);
    const draw = () => { el.innerHTML = registrarHtml(state); };
    const message = (text) => {
        const p = el.querySelector('.enrol-msg');
        if (p) { p.textContent = text; p.hidden = !text; }
    };
    draw();
    el.onclick = async (ev) => {
        const b = ev.target.closest('[data-enrol-toggle]');
        if (!b || b.disabled) return;
        if (!twice(b, state.open ? 'Press again to close enrolment' : 'Press again to open enrolment')) return;
        b.disabled = true;
        message('Saving…');
        const { error } = await client.rpc('registrar_set_enrolment', { p_open: !state.open });
        if (error) { draw(); return message(error.message); }
        state = await load(client, null, term);
        draw();
    };
}

/* ---- the Dean's panel ---------------------------------------------------- */

function deanHtml(state) {
    if (!state.readable) return '<p class="dim">Could not read the enrolment status.</p>';
    if (state.allowance) {
        return `<h4 class="unlock-head">Allowed to enrol late</h4><ul class="unlock-list">
            <li class="unlock-row">
                <div><span class="row-sub">Reason: ${esc(state.allowance.reason)}</span></div>
                <button type="button" class="btn-link" data-late-cancel="${esc(state.allowance.id)}">Cancel</button>
            </li></ul>
            <p class="form-msg unlock-msg" role="alert" hidden></p>`;
    }
    if (state.open) return '<p class="dim">Enrolment is open, so no allowance is needed. The Registrar\'s Office closes it.</p>';
    return `<div class="unlock-form">
            <label>Reason (required)<input type="text" data-late-reason maxlength="300" placeholder="Why may this student still enrol?"></label>
            <button type="button" class="btn-small" data-late-save>Allow late enrolment</button>
        </div>
        <p class="form-msg unlock-msg" role="alert" hidden></p>`;
}

async function mountDean(el, { client, studentRowId, term, isCurrent = () => true }) {
    let state = { open: true, allowance: null, readable: false };
    let busy = false;
    const draw = () => { el.innerHTML = deanHtml(state); };
    const message = (text) => {
        const p = el.querySelector('.unlock-msg');
        if (p) { p.textContent = text; p.hidden = !text; }
    };
    const refresh = async () => {
        state = await load(client, studentRowId, term);
        if (isCurrent()) draw();
    };
    const call = async (name, args) => {
        busy = true;
        el.querySelectorAll('button').forEach((x) => { x.disabled = true; });
        message('Saving…');
        const { error } = await client.rpc(name, args);
        busy = false;
        if (!isCurrent()) return;
        if (error) {
            el.querySelectorAll('button').forEach((x) => { x.disabled = false; });
            return message(error.message);
        }
        await refresh();
    };

    el.onclick = (ev) => {
        if (busy) return;
        let b;
        if (ev.target.closest('[data-late-save]')) {
            const reason = el.querySelector('[data-late-reason]').value.trim();
            if (reason.length < 5) return message('Give a reason of at least 5 characters.');
            call('grant_late_enrolment', { p_student_id: studentRowId, p_reason: reason });
        } else if ((b = ev.target.closest('[data-late-cancel]'))) {
            if (twice(b, 'Press again to cancel')) call('revoke_late_enrolment', { p_id: Number(b.dataset.lateCancel) });
        }
    };

    el.innerHTML = '<p class="dim">Loading</p>';
    await refresh();
}

return { CLOSED_TEXT, load, blocked, studentNote, registrarHtml, deanHtml, mountRegistrar, mountDean };
}));
