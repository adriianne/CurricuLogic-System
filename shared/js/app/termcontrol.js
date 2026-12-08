// termcontrol.js
// The Academic term card (db/141): the Registrar's Office changes the term, in two steps (choose, then confirm), and the
// Administrator sees it read-only.
//
//   await TermControl.mount(el, { client, canChange: true, onChange })      client = null shows a sample and saves nothing
//
// Writing goes only through registrar_set_term (checks the caller, the year and the term; the audit trigger on system_config records
// who changed what). The confirmation says how many offerings are scheduled for the new term (term_offering_count).

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.TermControl = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = { 1: '1st Sem', 2: '2nd Sem', 3: 'Summer' };

const label = (term, year) => `${NAMES[term] ?? 'Term ' + term} · AY ${year}–${Number(year) + 1}`;
const yearHint = (year) => (Number.isInteger(year) && year >= 2000 && year <= 2100 ? `AY ${year}–${year + 1}` : '');

/* What is wrong with the choice, or null when it can be asked about. current = { term, year } or null. */
function problem(year, term, current) {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
        return { title: 'The academic year is not valid.', tip: 'Enter the four-digit year the school year starts in, such as 2026.' };
    }
    if (![1, 2, 3].includes(term)) return { title: 'Please choose a term.', tip: '1st Sem, 2nd Sem or Summer.' };
    if (current && year === current.year && term === current.term) {
        return { title: `${label(term, year)} is already the current term.`, tip: 'Choose a different term or year to change it.' };
    }
    return null;
}

/* The sentence the Registrar confirms. scheduled = how many offerings exist for that term, or null when it could not be checked. */
function confirmHtml(term, year, scheduled) {
    const tail = scheduled === null
        ? 'I could not check whether a schedule exists for it.'
        : scheduled === 0
            ? '<span class="term-warn">No schedule exists for that term yet, so students will see no offered subjects until the Department publishes one.</span>'
            : `${scheduled} offering${scheduled === 1 ? ' is' : 's are'} scheduled for it.`;
    return `Change the term to <strong>${esc(label(term, year))}</strong>? Every student, faculty member and the Department will switch to it right away. ${tail}`;
}

function friendly(err) {
    const text = String(err?.message ?? err ?? '');
    if (/Only the Registrar|42501|permission denied|row-level security/i.test(text)) {
        return { title: 'This account cannot change the term.', tip: 'Only the Registrar\'s Office changes the academic term. Sign in again with a Registrar account.' };
    }
    if (/already the current term/i.test(text)) return { title: 'That is already the current term.', tip: 'Choose a different term or year.' };
    if (/Failed to fetch|NetworkError|network|timeout/i.test(text)) return { title: 'The connection was lost.', tip: 'The term was not changed. Check the internet and try again.' };
    return { title: 'The term could not be changed.', tip: text ? `The system said: ${text}` : 'Please try again.' };
}

function changedOn(value) {
    const d = value ? new Date(value) : null;
    return d && !Number.isNaN(d.getTime()) ? `changed ${d.toLocaleDateString('en-GB', { timeZone: 'Asia/Manila', day: 'numeric', month: 'short', year: 'numeric' })}` : '';
}

function html(state) {
    const t = state.term;
    const current = t ? `<strong id="term-current">${esc(label(t.term, t.year))}</strong>` : '<strong id="term-current">not available</strong>';
    if (!state.canChange) {
        return `<section class="card" id="term-card">
            <div class="card-head"><span class="card-title">Academic term</span><span class="card-note" id="term-updated">${esc(changedOn(t?.updated_at))}</span></div>
            <div class="card-body">
                <p class="term-lead">The term every student, faculty member and the Department's schedule work in. Currently ${current}.</p>
                <p class="term-hint">The Registrar's Office changes the term. You can see it here but not change it.</p>
            </div></section>`;
    }
    return `<section class="card" id="term-card">
        <div class="card-head"><span class="card-title">Academic term</span><span class="card-note" id="term-updated">${esc(changedOn(t?.updated_at))}</span></div>
        <div class="card-body">
            <p class="term-lead">The term every student, faculty member and the Department's schedule work in. Currently ${current}.</p>
            <div id="term-msg" class="msg pm-msg" role="status"></div>
            <form id="term-form" class="term-form" novalidate>
                <div class="term-field"><label for="term-year">Academic year (start)</label>
                    <input type="number" id="term-year" min="2000" max="2100" step="1" inputmode="numeric" value="${esc(t?.year ?? '')}">
                    <span class="term-hint" id="term-year-hint">${esc(yearHint(t?.year))}</span></div>
                <div class="term-field"><label for="term-term">Term</label>
                    <select id="term-term">${[1, 2, 3].map((n) => `<option value="${n}"${t?.term === n ? ' selected' : ''}>${NAMES[n]}</option>`).join('')}</select></div>
                <button type="submit" class="btn-primary" id="term-change">Change term</button>
            </form>
            <div id="term-confirm" class="term-confirm" hidden>
                <p id="term-confirm-text"></p>
                <div class="term-confirm-actions">
                    <button type="button" class="btn-primary" id="term-confirm-yes">Yes, change the term</button>
                    <button type="button" class="btn-link" id="term-confirm-no">Cancel</button>
                </div>
            </div>
        </div></section>`;
}

async function readTerm(client) {
    if (!client) return { term: 1, year: 2023, updated_at: null };
    const { data, error } = await client.from('system_config').select('current_term, current_academic_year, updated_at').eq('id', 1).maybeSingle();
    if (error || !data) return null;
    return { term: data.current_term, year: data.current_academic_year, updated_at: data.updated_at };
}

async function mount(el, { client, canChange = true, onChange = () => {} } = {}) {
    const state = { term: await readTerm(client), canChange };
    let pending = null;
    const $ = (id) => el.querySelector('#' + id);
    const say = (m, ok = false) => {
        const box = $('term-msg'); if (!box) return;
        box.innerHTML = m ? `<strong>${esc(m.title)}</strong><span>${esc(m.tip ?? '')}</span>` : '';
        box.className = 'msg pm-msg' + (m ? (ok ? ' success' : ' error') : '');
    };
    const draw = () => { el.innerHTML = html(state); };
    const hideConfirm = () => { pending = null; const b = $('term-confirm'); if (b) b.hidden = true; const c = $('term-change'); if (c) c.disabled = false; };
    draw();
    if (!canChange) return state;

    el.addEventListener('input', (ev) => {
        if (ev.target.id === 'term-year') { hideConfirm(); const h = $('term-year-hint'); if (h) h.textContent = yearHint(Number(ev.target.value)); }
    });
    el.addEventListener('change', (ev) => { if (ev.target.id === 'term-term') hideConfirm(); });

    el.addEventListener('submit', async (ev) => {
        if (ev.target.id !== 'term-form') return;
        ev.preventDefault();
        say(null);
        const year = Number($('term-year').value), term = Number($('term-term').value);
        const p = problem(year, term, state.term);
        if (p) return say(p);
        let scheduled = null;
        if (!client) scheduled = 11;
        else {
            const { data, error } = await client.rpc('term_offering_count', { p_term: term, p_year: year });
            if (!error && typeof data === 'number') scheduled = data;
        }
        pending = { term, year };
        $('term-confirm-text').innerHTML = confirmHtml(term, year, scheduled);
        $('term-confirm').hidden = false;
        $('term-change').disabled = true;
    });

    el.addEventListener('click', async (ev) => {
        if (ev.target.closest('#term-confirm-no')) return hideConfirm();
        const yes = ev.target.closest('#term-confirm-yes');
        if (!yes || !pending) return;
        const { term, year } = pending;
        yes.disabled = true;
        try {
            if (client) {
                const { error } = await client.rpc('registrar_set_term', { p_term: term, p_year: year });
                if (error) throw error;
                state.term = await readTerm(client) ?? { term, year, updated_at: new Date().toISOString() };
            } else {
                state.term = { term, year, updated_at: new Date().toISOString() };
            }
            draw();
            say({ title: `The term is now ${label(term, year)}.`, tip: client ? 'Everyone switches to it right away.' : 'Preview only: nothing was saved.' }, true);
            onChange(state.term);
        } catch (e) { yes.disabled = false; say(friendly(e)); }
    });
    return state;
}

return { label, yearHint, problem, confirmHtml, friendly, changedOn, html, mount, NAMES };
}));
