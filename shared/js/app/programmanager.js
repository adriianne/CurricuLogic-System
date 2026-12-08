// programmanager.js
// The Registrar's Programmes page (db/137, db/142): one card for each college, with its programmes, and an "Add programme" row inside
// the card. A new college can be created together with its first programme, in one step.
//
//   await ProgramManager.mount(el, { client, onChange })     client = null shows sample data and saves nothing
//
// Writing goes only through registrar_save_college, registrar_save_program and registrar_add_college_with_program, which check the
// caller, assign a new programme to every active Registrar and keep the audit log.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.ProgramManager = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CODE_RE = /^[A-Za-z]{2,10}$/;
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/* Every message is { title, tip }: what is wrong, then what to do about it. say() joins them into one sentence. */
const say = (m) => (m ? `${m.title} ${m.tip}` : '');

/* What is wrong with a programme form, or null when it can be sent. editing = the code is not asked for. */
function problem({ code, name, collegeId }, programs, editing = false, selfId = null) {
    if (!editing) {
        if (!CODE_RE.test(clean(code))) {
            return { title: 'The programme code is not valid.', tip: 'Use 2 to 10 letters only, with no digits, spaces or hyphens. Example: BSN.' };
        }
        if ((programs ?? []).some((p) => String(p.code).toLowerCase() === clean(code).toLowerCase())) {
            return { title: `The code ${clean(code).toUpperCase()} is already used.`, tip: 'Choose a different code, or change the existing programme in its college card.' };
        }
    }
    if (clean(name).length < 3) {
        return { title: 'Please enter the programme name.', tip: 'Write the full name. Example: Bachelor of Science in Nursing.' };
    }
    // The same name twice (any capitals) is refused, in any college. A programme keeps its own name when it is edited.
    const taken = (programs ?? []).find((p) => clean(p.name).toLowerCase() === clean(name).toLowerCase() && p.id !== selfId);
    if (taken) {
        return { title: `A programme called "${clean(name)}" already exists (${taken.code}).`, tip: 'Use a different name, or change that programme in its college card.' };
    }
    if (!collegeId) {
        return { title: 'Please choose a college.', tip: 'Pick one from the list. If it is not there, add it first in the "Add a college" card above.' };
    }
    return null;
}

/* What the database says, in plain words, with what to do. Anything it does not know is shown as it is. */
function friendly(raw) {
    const text = String(raw ?? '');
    if (/programme name .*already in use/i.test(text)) return { title: 'That programme name is already used.', tip: 'Use a different name, or change the programme that has it.' };
    if (/already on the list/i.test(text)) return { title: 'That college is already on the list.', tip: 'Find its card below and add the programme there, or rename it in its card.' };
    if (/already exists/i.test(text)) return { title: 'That programme code is already used.', tip: 'Choose a different code, or change the existing programme in its college card.' };
    if (/only the registrar/i.test(text)) return { title: 'You are not allowed to do this.', tip: "Only the Registrar's Office can add or change colleges and programmes. Sign in with a Registrar account." };
    if (/choose a college/i.test(text)) return { title: 'Please choose a college.', tip: 'Pick one from the list, or add it first in the "Add a college" card.' };
    if (/failed to fetch|network|connection|timed? ?out|load failed/i.test(text)) return { title: 'The connection was lost.', tip: 'Nothing was saved. Check your internet connection, then press the button again. What you typed is still there.' };
    if (/not found/i.test(text)) return { title: 'That item no longer exists.', tip: 'Another person may have changed it. Reload the page and try again.' };
    return { title: 'The change could not be saved.', tip: text || 'Please try again, or reload the page.' };
}

/* A college name has to look like one: it begins "College of", "School of", "Institute of" or "Faculty of" (or is
   "Graduate School ..."), uses letters only (and & , -), and is written in capitals the usual way. A programme code such
   as BSIT is not a college. Returns { name } (tidied) or { error }. db/137 applies the same rules. */
const COLLEGE_START = /^((College|School|Institute|Faculty) of\s+[A-Za-z]{2})|^Graduate School\b/i;
const SMALL_WORDS = new Set(['of', 'and', 'the', 'in', 'for']);
const COLLEGE_START_TIP = 'A college name begins with "College of", "School of", "Institute of" or "Faculty of" (or is "Graduate School"). Example: College of Nursing. Programme codes such as BSIT or BSN go in the "Add programme" row of a college card, not here.';

function collegeProblem(raw) {
    const text = clean(raw);
    if (!text) return { error: { title: 'Please enter the college name.', tip: 'Type the full name of the college. Example: College of Nursing.' } };
    if (/[^A-Za-z&, -]/.test(text)) {
        return { error: { title: 'That name has characters a college name cannot have.', tip: 'Use letters only (you may also use & , and -). Remove digits and symbols such as 2, \' or <. Example: College of Arts & Sciences.' } };
    }
    if (!COLLEGE_START.test(text)) return { error: { title: 'That does not look like a college name.', tip: COLLEGE_START_TIP } };
    const name = text.split(' ').map((w, i) => {
        const lower = w.toLowerCase();
        if (i > 0 && SMALL_WORDS.has(lower)) return lower;
        return lower.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-');
    }).join(' ');
    if (name.length < 8 || name.length > 100) return { error: { title: 'That college name is the wrong length.', tip: 'Use 8 to 100 characters. Example: College of Nursing.' } };
    return { name };
}

/* A college already on the list with this name (any capitals), other than the one being renamed. */
const sameCollege = (colleges, name, selfId = null) => (colleges ?? []).find((c) => c.name.toLowerCase() === clean(name).toLowerCase() && c.id !== selfId);
const collegeTaken = (found) => ({ title: `${found.name} is already on the list.`, tip: 'Its card is below. Add the programme there, or rename it.' });

const collegeIdOf = (colleges, name) => colleges.find((c) => c.name.toLowerCase() === clean(name).toLowerCase())?.id ?? '';

const options = (colleges, chosen) => '<option value="">Select college…</option>'
    + colleges.map((c) => `<option value="${esc(c.id)}"${String(c.id) === String(chosen) ? ' selected' : ''}>${esc(c.name)}</option>`).join('');

/* The programmes that belong to a college, and the ones whose college is not on the list (an old or mistyped name). */
const inCollege = (programs, c) => programs.filter((p) => String(p.college ?? '').trim().toLowerCase() === c.name.toLowerCase());
const orphansOf = (programs, colleges) => programs.filter((p) => !colleges.some((c) => c.name.toLowerCase() === String(p.college ?? '').trim().toLowerCase()));

function html(state) {
    const { programs, colleges, editProgram, editCollege } = state;
    const deans = state.deans ?? null;     // programme id -> names of its active Deans; null when they could not be read
    const deanCell = (p) => {
        if (!deans) return '<span class="dim" title="The Deans could not be read">—</span>';
        const names = deans.get(p.id) ?? [];
        return names.length
            ? names.map((n) => `<span class="pm-dean">${esc(n)}</span>`).join('')
            : '<span class="pill waiting" title="No Department account covers this programme yet. The Administrator creates or assigns one.">Needs a Dean</span>';
    };
    const needDean = deans ? programs.filter((p) => !(deans.get(p.id) ?? []).length).length : 0;
    const needIn = (list) => (deans ? list.filter((p) => !(deans.get(p.id) ?? []).length).length : 0);

    const programRow = (p) => (editProgram === p.id ? `
        <tr data-program="${esc(p.id)}">
            <td class="mono"><strong>${esc(p.code)}</strong></td>
            <td><input class="pm-edit-name" value="${esc(p.name)}" maxlength="150" aria-label="Name">
                <label class="pm-move">Move to <select class="pm-edit-college" aria-label="College">${options(colleges, collegeIdOf(colleges, p.college))}</select></label></td>
            <td>${deanCell(p)}</td>
            <td class="pm-actions"><button type="button" class="btn-link" data-pm="save-program">Save</button>
                <button type="button" class="btn-link" data-pm="cancel">Cancel</button></td>
        </tr>` : `
        <tr data-program="${esc(p.id)}">
            <td class="mono"><strong>${esc(p.code)}</strong></td>
            <td>${esc(p.name)}</td>
            <td>${deanCell(p)}</td>
            <td class="pm-actions"><button type="button" class="btn-link" data-pm="edit-program">Edit</button></td>
        </tr>`);

    const table = (list) => `<div class="table-wrap"><table class="data-table pm-table">
        <thead><tr><th>Code</th><th>Name</th><th>Dean</th><th></th></tr></thead>
        <tbody>${list.map(programRow).join('')}</tbody></table></div>`;

    const addRow = (c) => `
        <form class="pm-add-row" data-pm-form="program">
            <div class="term-field"><label for="pm-code-${esc(c.id)}">Code</label>
                <input type="text" id="pm-code-${esc(c.id)}" class="pm-code" maxlength="10" placeholder="BSN" autocomplete="off" spellcheck="false"></div>
            <div class="term-field pm-grow"><label for="pm-name-${esc(c.id)}">Programme name</label>
                <input type="text" id="pm-name-${esc(c.id)}" class="pm-name" maxlength="150" placeholder="Bachelor of Science in Nursing" autocomplete="off"></div>
            <button type="submit" class="btn-primary" data-pm="add-program"><i class="fa-solid fa-plus" aria-hidden="true"></i> Add programme</button>
        </form>`;

    const collegeCard = (c) => {
        const list = inCollege(programs, c);
        const need = needIn(list);
        const note = `${list.length} programme${list.length === 1 ? '' : 's'}${need ? ` · ${need} need${need === 1 ? 's' : ''} a Dean` : ''}`;
        const head = editCollege === c.id
            ? `<div class="pm-college-edit" data-college="${esc(c.id)}">
                   <input class="pm-edit-college-name" value="${esc(c.name)}" maxlength="100" aria-label="College name">
                   <button type="button" class="btn-link" data-pm="save-college">Save</button>
                   <button type="button" class="btn-link" data-pm="cancel">Cancel</button>
               </div>`
            : `<span class="card-title"><i class="fa-solid fa-building-columns" aria-hidden="true"></i> ${esc(c.name)}</span>`;
        return `
        <section class="card pm-college" data-pm-card="c-${esc(c.id)}" data-college-id="${esc(c.id)}">
            <div class="card-head">${head}
                <span class="card-note">${esc(note)}${editCollege === c.id ? '' : ` <button type="button" class="btn-link" data-pm="edit-college" data-college="${esc(c.id)}">Rename</button>`}</span>
            </div>
            <div class="card-body">
                <div class="msg pm-msg" role="status"></div>
                ${list.length ? table(list) : '<p class="dim pm-none">No programme in this college yet. Add the first one below.</p>'}
                ${addRow(c)}
            </div>
        </section>`;
    };

    const lost = orphansOf(programs, colleges);
    const orphanCard = lost.length ? `
        <section class="card pm-college" data-pm-card="orphans">
            <div class="card-head"><span class="card-title"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Not in a college yet</span>
                <span class="card-note">${lost.length} programme${lost.length === 1 ? '' : 's'}</span></div>
            <div class="card-body">
                <div class="msg pm-msg" role="status"></div>
                <p class="term-hint">These programmes name a college that is not on the list. Use Edit, then "Move to", to put each one in a college.</p>
                ${table(lost)}
            </div>
        </section>` : '';

    const summary = `${colleges.length} college${colleges.length === 1 ? '' : 's'} · ${programs.length} programme${programs.length === 1 ? '' : 's'}`
        + (needDean ? ` · ${needDean} need${needDean === 1 ? 's' : ''} a Dean` : '');

    return `
        <div class="pm-summary"><strong>${esc(summary)}</strong></div>
        ${needDean ? `<p class="term-hint pm-dean-note"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> A programme without a Dean cannot have a curriculum or a schedule yet. Ask the Administrator to create a Department account for it, or add it to a Dean's programmes in Staff management.</p>` : ''}
        <section class="card" data-pm-card="college">
            <div class="card-head"><span class="card-title">Add a college</span><span class="card-note">${colleges.length} on the list</span></div>
            <div class="card-body">
                <div class="msg pm-msg" role="status"></div>
                <form class="pm-add-college" data-pm-form="college">
                    <div class="term-field">
                        <label for="pm-new-college">New college</label>
                        <input type="text" id="pm-new-college" class="pm-new-college" maxlength="100" placeholder="College of Engineering" autocomplete="off">
                    </div>
                    <fieldset class="pm-first">
                        <legend>Its first programme <span class="dim">(optional: both are created in one step)</span></legend>
                        <div class="pm-add-row">
                            <div class="term-field"><label for="pm-first-code">Code</label>
                                <input type="text" id="pm-first-code" class="pm-first-code" maxlength="10" placeholder="BSCE" autocomplete="off" spellcheck="false"></div>
                            <div class="term-field pm-grow"><label for="pm-first-name">Programme name</label>
                                <input type="text" id="pm-first-name" class="pm-first-name" maxlength="150" placeholder="Bachelor of Science in Civil Engineering" autocomplete="off"></div>
                        </div>
                    </fieldset>
                    <button type="submit" class="btn-primary" data-pm="add-college"><i class="fa-solid fa-plus" aria-hidden="true"></i> Add college</button>
                </form>
                <p class="term-hint">A new college gets its own card below, where more programmes can be added.</p>
            </div>
        </section>
        ${colleges.length ? colleges.map(collegeCard).join('') : '<p class="dim">No college yet. Add the first one above.</p>'}
        ${orphanCard}`;
}

const SAMPLE = {
    colleges: [{ id: 1, name: 'College of Computer Studies' }, { id: 2, name: 'College of Nursing' }, { id: 3, name: 'College of Criminology' }],
    programs: [{ id: 1, code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies' },
        { id: 2, code: 'ACT', name: 'Associate in Computer Technology', college: 'College of Computer Studies' },
        { id: 3, code: 'BSN', name: 'BS Nursing', college: 'College of Nursing' }],
    deans: [{ program_id: 1, dean_name: 'Pedro Reyes' }, { program_id: 2, dean_name: 'Pedro Reyes' }],
};

/* program_deans() rows (db/138: a programme and the NAME of an active Dean, nothing else) -> Map(programme id -> ['Pedro Reyes', ...]).
   A Registrar cannot read the Department accounts themselves, so this function is the only source. */
function deanMap(rows) {
    const map = new Map();
    for (const r of rows ?? []) {
        const name = String(r.dean_name ?? '').trim() || 'Unnamed';
        map.set(r.program_id, [...(map.get(r.program_id) ?? []), name]);
    }
    for (const [id, names] of map) map.set(id, [...new Set(names)].sort((a, b) => a.localeCompare(b)));
    return map;
}

/* Where the cursor goes after an add: the first box of the form that was just used. */
const NEXT_FOCUS = { college: '.pm-new-college', card: '.pm-code' };

async function mount(el, { client, onChange = () => {} }) {
    const state = { programs: [], colleges: [], editProgram: null, editCollege: null, busy: false, card: 'college' };
    /* text: a sentence, or { title, tip }. Built with textContent, so nothing typed can become markup. */
    const message = (text, ok = false) => {
        el.querySelectorAll('.pm-msg').forEach((box) => { box.textContent = ''; box.className = 'msg pm-msg'; });
        const box = el.querySelector('[data-pm-card="' + state.card + '"] .pm-msg');
        if (!box || !text) return;
        const m = typeof text === 'string' ? { title: text, tip: '' } : text;
        const head = document.createElement('strong');
        head.textContent = m.title;
        box.appendChild(head);
        if (m.tip) {
            const tip = document.createElement('span');
            tip.textContent = m.tip;
            box.appendChild(tip);
        }
        box.className = 'msg pm-msg ' + (m.warn ? 'warning' : ok ? 'success' : 'error');   // warn: saved, but something is left to do
    };
    const draw = () => { el.innerHTML = html(state); };
    const load = async () => {
        if (!client) { state.programs = [...SAMPLE.programs]; state.colleges = [...SAMPLE.colleges]; state.deans = deanMap(SAMPLE.deans); return true; }
        const [p, c, d] = await Promise.all([
            client.from('program').select('id, code, name, college').order('code'),
            client.from('college').select('id, name').order('name'),
            // read-only, and only the Dean's name (db/138). If it cannot be read the page still works and the column shows a dash,
            // never "Needs a Dean": not being able to look is not the same as there being nobody.
            client.rpc('program_deans'),
        ]);
        if (p.error || c.error) {
            console.warn('programmes page:', (p.error ?? c.error).message);
            el.innerHTML = '<p class="dim">Could not load the programmes and colleges.</p>';
            return false;
        }
        state.programs = p.data ?? [];
        state.colleges = c.data ?? [];
        state.deans = d?.error ? null : deanMap(d?.data);
        return true;
    };
    const save = async (fn, args, done) => {
        if (state.busy) return;
        if (!client) return message({ title: 'Preview only.', tip: 'Nothing is saved on this page.' });
        state.busy = true;
        let error = null;
        try {
            ({ error } = await client.rpc(fn, args));
        } catch (err) {
            error = { message: err?.message || 'The connection was lost.' };
        } finally {
            state.busy = false;
        }
        if (error) return message(friendly(error.message));
        state.editProgram = state.editCollege = null;
        if (!(await load())) return;
        draw();
        message(typeof done === 'function' ? done() : done, true);
        // after an add, the cursor goes back to the first box of the form that was used, ready for the next one
        const sel = state.card === 'college' ? NEXT_FOCUS.college : state.card.startsWith('c-') ? NEXT_FOCUS.card : null;
        if (sel) el.querySelector(`[data-pm-card="${state.card}"] ${sel}`)?.focus({ preventScroll: true });
        try { await onChange(); } catch (err) { console.warn('programmes page: refresh after saving failed:', err.message); }
    };
    /* After a new programme is saved and the lists are read again: who got it, from the Deans the page just read. */
    const addedMessage = (code) => {
        const added = state.programs.find((p) => String(p.code).toLowerCase() === clean(code).toLowerCase());
        const names = added && state.deans ? (state.deans.get(added.id) ?? []) : null;
        const upper = clean(code).toUpperCase();
        if (names === null) return { title: `${upper} was added.`, tip: "It is assigned to all active registrars. Ask the Administrator to check that it has a Dean." };
        if (names.length) {
            return { title: `${upper} was added.`, tip: `It is assigned to all active registrars and to the Dean of its college: ${names.join(', ')}.` };
        }
        return { title: `${upper} was added, but it has no Dean yet.`, tip: 'No Dean covers this college. It is assigned to all active registrars. Ask the Administrator to create a Department account for it.', warn: true };
    };
    const value = (root, selector) => root.querySelector(selector)?.value ?? '';

    /* In an edit row (a programme, or a college's name): Enter saves and Escape cancels, like the forms above it. */
    el.onkeydown = (ev) => {
        const row = ev.target.closest?.('tr[data-program], div[data-college]');
        if (!row || !['Enter', 'Escape'].includes(ev.key)) return;
        const button = row.querySelector(ev.key === 'Enter' ? '[data-pm^="save-"]' : '[data-pm="cancel"]');
        if (!button) return;
        ev.preventDefault();
        button.click();
    };
    el.onsubmit = (ev) => ev.preventDefault();       // Enter presses the form's own button, handled below
    el.onclick = (ev) => {
        const b = ev.target.closest('[data-pm]');
        if (!b) return;
        const act = b.dataset.pm;
        const card = b.closest('[data-pm-card]');
        const row = b.closest('tr[data-program], div[data-college]');
        state.card = card?.dataset.pmCard ?? state.card;
        if (act === 'cancel') { state.editProgram = state.editCollege = null; return draw(); }
        if (act === 'edit-program') { state.editProgram = Number(row.dataset.program); state.editCollege = null; return draw(); }
        if (act === 'edit-college') { state.editCollege = Number(b.dataset.college); state.editProgram = null; return draw(); }
        if (act === 'save-college') {
            const checked = collegeProblem(value(row, '.pm-edit-college-name'));
            if (checked.error) return message(checked.error);
            const dupRename = sameCollege(state.colleges, checked.name, Number(row.dataset.college));
            if (dupRename) return message(collegeTaken(dupRename));
            return save('registrar_save_college', { p_name: checked.name, p_id: Number(row.dataset.college) }, { title: `The college is now called ${checked.name}.`, tip: 'Its programmes show the new name.' });
        }
        if (act === 'add-college') {
            const checked = collegeProblem(value(el, '.pm-new-college'));
            if (checked.error) return message(checked.error);
            const dupAdd = sameCollege(state.colleges, checked.name);
            if (dupAdd) return message(collegeTaken(dupAdd));
            const code = clean(value(el, '.pm-first-code'));
            const name = clean(value(el, '.pm-first-name'));
            if (!code && !name) {
                return save('registrar_save_college', { p_name: checked.name, p_id: null }, { title: `${checked.name} was added.`, tip: 'It has its own card below, where you can add its programmes.' });
            }
            // A first programme was started, so it has to be complete: the college and the programme are created together or not at all.
            const wrong = problem({ code, name, collegeId: 'new' }, state.programs, false);
            if (wrong) return message({ title: wrong.title, tip: `${wrong.tip} Or leave the first programme empty to add only the college.` });
            return save('registrar_add_college_with_program', { p_college: checked.name, p_code: code, p_name: name }, () => ({
                title: `${checked.name} was added with ${code.toUpperCase()}.`,
                tip: 'A new college has no Dean yet. Ask the Administrator to create a Department account for it.',
                warn: true,
            }));
        }
        const id = act === 'save-program' ? Number(row.dataset.program) : null;
        const before = state.programs.find((p) => p.id === id);
        const form = id === null
            ? { code: clean(value(card, '.pm-code')), name: clean(value(card, '.pm-name')), collegeId: card?.dataset.collegeId ?? '' }
            : { code: before.code, name: clean(value(row, '.pm-edit-name')), collegeId: value(row, '.pm-edit-college') };
        const wrong = problem(form, state.programs, id !== null, id);
        if (wrong) return message(wrong);
        save('registrar_save_program', { p_code: form.code, p_name: form.name, p_college_id: Number(form.collegeId), p_id: id },
            id === null ? () => addedMessage(form.code) : { title: 'The programme was updated.', tip: '' });
    };

    el.innerHTML = '<p class="dim">Loading</p>';
    if (await load()) draw();
}

return { mount, problem, collegeProblem, say, friendly, html, collegeIdOf, deanMap, inCollege, orphansOf, sameCollege };
}));
