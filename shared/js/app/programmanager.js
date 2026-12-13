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

/* A reason has to be written in words: at least 3 letters (so 123 or !!! is refused). db/145 applies the same rule. */
const reasonOk = (s) => (clean(s).match(/\p{L}/gu) || []).length >= 3 && clean(s).length <= 300;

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
    if (/already (active|inactive)/i.test(text)) return { title: `It is already ${/inactive/i.test(text) ? 'inactive' : 'active'}.`, tip: 'Another person may have just changed it. Reload the page to see how it is now.' };
    if (/college is inactive/i.test(text)) return { title: 'Its college is inactive.', tip: 'Make the college active first. Then a programme can be added to it or made active.' };
    if (/reason/i.test(text)) return { title: 'Please give a reason.', tip: 'Write it in words (at least 3 letters, up to 300 characters), so the history says why it was made inactive.' };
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
/* The four chips above the cards filter them: 'programs' (every active programme), 'dean' (active programmes with no Dean) and
   'inactive' (inactive colleges and programmes). No chip, or 'colleges', is the normal view. */
const CHIPS = ['programs', 'dean', 'inactive'];
const chipFilter = (chip, deans) => {
    if (chip === 'programs') return isActive;
    if (chip === 'dean') return (p) => isActive(p) && !!deans && !(deans.get(p.id) ?? []).length;
    if (chip === 'inactive') return (p) => !isActive(p);
    return null;
};
/* The text the "Copy list" button puts on the clipboard: the programmes that need a Dean, by college. */
function deanListText(programs, colleges, deans) {
    const need = programs.filter(chipFilter('dean', deans))
        .sort((a, b) => String(a.college ?? '').localeCompare(String(b.college ?? '')) || String(a.code).localeCompare(String(b.code)));
    if (!need.length) return 'Every active programme has a Dean.';
    return ['Programmes that need a Dean (' + need.length + '):']
        .concat(need.map((p) => '- ' + p.code + ' - ' + p.name + (p.college ? ' (' + p.college + ')' : '')))
        .concat(['', 'Please create a Department account for each, or add it to a Dean\'s programmes in Staff management.']).join('\n');
}
const orphansOf = (programs, colleges) => programs.filter((p) => !colleges.some((c) => c.name.toLowerCase() === String(p.college ?? '').trim().toLowerCase()));

/* A programme or college row from before db/144 has no flag at all: it counts as active. */
const isActive = (x) => x?.is_active !== false;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
/* A programme whose college is inactive (so it cannot be made active on its own). */
const inactiveCollege = (colleges, p) => (colleges ?? []).some((c) => !isActive(c) && c.name.toLowerCase() === String(p.college ?? '').trim().toLowerCase());
/* "27 students stay as they are." or nothing at all when the number could not be read. */
const studentsLine = (n) => (n === null || n === undefined ? '' : `${plural(n, 'student')} stay as they are.`);

function html(state) {
    const { programs, colleges, editProgram, editCollege } = state;
    const chip = CHIPS.includes(state.chip) ? state.chip : null;       // which chip is pressed (null: the normal view)
    const showOff = !!state.showInactive;                    // inactive programmes and colleges are hidden until the Registrar asks to see them
    const canToggle = state.canToggle !== false;             // false only while the database has no active/inactive flag yet (before db/144)
    const confirming = state.confirming ?? null;             // { kind: 'program' | 'college', id, students } while the reason is being asked
    const deans = state.deans ?? null;     // programme id -> names of its active Deans; null when they could not be read
    const deanCell = (p) => {
        if (!deans) return '<span class="dim" title="The Deans could not be read">—</span>';
        const names = deans.get(p.id) ?? [];
        if (names.length) return names.map((n) => `<span class="pm-dean">${esc(n)}</span>`).join('');
        return isActive(p)
            ? '<span class="pill waiting" title="No Department account covers this programme yet. The Administrator creates or assigns one.">Needs a Dean</span>'
            : '<span class="dim">—</span>';
    };
    const activePrograms = programs.filter(isActive);
    const needDean = deans ? activePrograms.filter((p) => !(deans.get(p.id) ?? []).length).length : 0;
    const needIn = (list) => (deans ? list.filter((p) => isActive(p) && !(deans.get(p.id) ?? []).length).length : 0);

    const offTag = (p) => (isActive(p)
        ? (canToggle ? ' <span class="pill ok" title="New registrations, accounts and sections can be added.">Active</span>' : '')
        : ' <span class="pill off" title="Nothing new can be added to this programme. Its students and staff keep working.">Inactive</span>');
    const programToggle = (p) => {
        if (!canToggle) return '';
        if (isActive(p)) return ' <button type="button" class="btn-link pm-btn-off" data-pm="ask-off-program">Make inactive</button>';
        return inactiveCollege(colleges, p)
            ? ' <button type="button" class="btn-link pm-btn-on" data-pm="activate-program" disabled title="Its college is inactive. Make the college active first.">Make active</button>'
            : ' <button type="button" class="btn-link pm-btn-on" data-pm="activate-program">Make active</button>';
    };

    const programRow = (p) => (editProgram === p.id ? `
        <tr data-program="${esc(p.id)}">
            <td class="mono"><strong>${esc(p.code)}</strong></td>
            <td><input class="pm-edit-name" value="${esc(p.name)}" maxlength="150" aria-label="Name">
                <label class="pm-move">Move to <select class="pm-edit-college" aria-label="College">${options(colleges, collegeIdOf(colleges, p.college))}</select></label></td>
            <td>${deanCell(p)}</td>
            <td class="pm-actions"><button type="button" class="btn-link" data-pm="save-program">Save</button>
                <button type="button" class="btn-link" data-pm="cancel">Cancel</button></td>
        </tr>` : `
        <tr data-program="${esc(p.id)}"${isActive(p) ? '' : ' class="pm-off"'}>
            <td class="mono"><strong class="pm-code">${esc(p.code)}</strong>${offTag(p)}</td>
            <td>${esc(p.name)}</td>
            <td>${deanCell(p)}</td>
            <td class="pm-actions"><button type="button" class="btn-link" data-pm="edit-program">Edit</button>${programToggle(p)}</td>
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

    /* The question that comes before making something inactive: what it means, and the reason (required, kept in the history). */
    const confirmBox = () => {
        if (!confirming) return '';
        const reasonRow = `
            <div class="pm-confirm-row">
                <label for="pm-reason">Reason (required)</label>
                <input type="text" id="pm-reason" class="pm-reason" maxlength="300" placeholder="For example: no longer offered from next year" autocomplete="off">
                <button type="button" class="btn-primary" data-pm="confirm-off">Make inactive</button>
                <button type="button" class="btn-link" data-pm="cancel">Cancel</button>
            </div>`;
        const rule = 'Nothing new can be added to it: no registrations, new accounts, EDP list rows or off-semester sections. Its staff keep their access. You can make it active again at any time.';
        if (confirming.kind === 'program') {
            const p = programs.find((x) => x.id === confirming.id);
            if (!p) return '';
            return `<div class="pm-confirm" role="group" aria-label="Make ${esc(p.code)} inactive">
                <p><strong>Make ${esc(p.code)} inactive?</strong> ${esc(studentsLine(confirming.students))} ${esc(rule)}</p>${reasonRow}</div>`;
        }
        const c = colleges.find((x) => x.id === confirming.id);
        if (!c) return '';
        const k = inCollege(programs, c).filter(isActive).length;
        return `<div class="pm-confirm" role="group" aria-label="Make ${esc(c.name)} inactive">
            <p><strong>Make ${esc(c.name)} inactive?</strong> Its ${esc(plural(k, 'active programme'))} become inactive too. ${esc(studentsLine(confirming.students))} ${esc(rule)} Making the college active again does not bring its programmes back: make each one active by itself.</p>${reasonRow}</div>`;
    };
    const holdsConfirm = (c, all) => !!confirming && ((confirming.kind === 'college' && confirming.id === c?.id) || (confirming.kind === 'program' && all.some((p) => p.id === confirming.id)));

    const collegeCard = (c) => {
        const off = !isActive(c);
        const all = inCollege(programs, c);
        const list = chip ? all.filter(chipFilter(chip, deans)) : (showOff ? all : all.filter(isActive));
        if (chip && !list.length && !(chip === 'inactive' && off)) return '';      // nothing in this college matches the chip
        const hidden = chip ? 0 : all.length - list.length;
        const shownCount = off ? all.length : all.filter(isActive).length;
        const need = needIn(list);
        const note = `${plural(shownCount, 'programme')}${need ? ` · ${need} need${need === 1 ? 's' : ''} a Dean` : ''}${hidden ? ` · ${hidden} inactive hidden` : ''}`;
        const head = editCollege === c.id
            ? `<div class="pm-college-edit" data-college="${esc(c.id)}">
                   <input class="pm-edit-college-name" value="${esc(c.name)}" maxlength="100" aria-label="College name">
                   <button type="button" class="btn-link" data-pm="save-college">Save</button>
                   <button type="button" class="btn-link" data-pm="cancel">Cancel</button>
               </div>`
            : `<span class="card-title"><i class="fa-solid fa-building-columns" aria-hidden="true"></i> ${esc(c.name)}${off ? ' <span class="pill off" title="Nothing new can be added to this college or its programmes. Its students and staff keep working.">Inactive</span>' : (canToggle ? ' <span class="pill ok">Active</span>' : '')}</span>`;
        const toggle = !canToggle ? '' : off
            ? ` <button type="button" class="btn-link pm-btn-on" data-pm="activate-college" data-college="${esc(c.id)}">Make active</button>`
            : ` <button type="button" class="btn-link pm-btn-off" data-pm="ask-off-college" data-college="${esc(c.id)}">Make inactive</button>`;
        const empty = hidden
            ? '<p class="dim pm-none">All its programmes are inactive. Choose "Show inactive" above to see them.</p>'
            : off ? '<p class="dim pm-none">No programme in this college.</p>'
                : '<p class="dim pm-none">No programme in this college yet. Add the first one below.</p>';
        return `
        <section class="card pm-college ${off ? 'pm-off' : canToggle ? 'pm-on' : ''}" data-pm-card="c-${esc(c.id)}" data-college-id="${esc(c.id)}">
            <div class="card-head">${head}
                <span class="card-note">${esc(note)}${editCollege === c.id ? '' : ` <button type="button" class="btn-link" data-pm="edit-college" data-college="${esc(c.id)}">Rename</button>${toggle}`}</span>
            </div>
            <div class="card-body">
                <div class="msg pm-msg" role="status"></div>
                ${holdsConfirm(c, all) ? confirmBox() : ''}
                ${off ? '<p class="term-hint">This college is inactive. Nothing new can be added to it or its programmes until it is made active again.</p>' : ''}
                ${list.length ? table(list) : empty}
                ${off || chip ? '' : addRow(c)}
            </div>
        </section>`;
    };

    const lostAll = orphansOf(programs, colleges);
    const lost = chip ? lostAll.filter(chipFilter(chip, deans)) : (showOff ? lostAll : lostAll.filter(isActive));
    const orphanCard = lost.length ? `
        <section class="card pm-college" data-pm-card="orphans">
            <div class="card-head"><span class="card-title"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Not in a college yet</span>
                <span class="card-note">${lost.length} programme${lost.length === 1 ? '' : 's'}</span></div>
            <div class="card-body">
                <div class="msg pm-msg" role="status"></div>
                ${holdsConfirm(null, lostAll) ? confirmBox() : ''}
                <p class="term-hint">These programmes name a college that is not on the list. Use Edit, then "Move to", to put each one in a college.</p>
                ${table(lost)}
            </div>
        </section>` : '';

    // Inactive things are counted once: an inactive college, plus the inactive programmes that are not simply inside one.
    const inactiveCount = colleges.filter((c) => !isActive(c)).length + programs.filter((p) => !isActive(p) && !inactiveCollege(colleges, p)).length;
    const shownColleges = ((showOff || chip === 'inactive') ? colleges : colleges.filter(isActive)).slice().sort((a, b) => Number(!isActive(a)) - Number(!isActive(b)));
    const activeColleges = colleges.filter(isActive).length;
    const summary = `${plural(activeColleges, 'college')} · ${plural(activePrograms.length, 'programme')}`
        + (needDean ? ` · ${needDean} need${needDean === 1 ? 's' : ''} a Dean` : '')
        + (inactiveCount ? ` · ${inactiveCount} inactive` : '');
    const chipBtn = (kind, cls, text, tip) => '<button type="button" class="pm-chip ' + cls + '" data-pm="chip" data-chip="' + kind + '" aria-pressed="'
        + (kind === 'colleges' ? !chip : chip === kind) + '" title="' + esc(tip) + '">' + esc(text) + '</button>';
    const chips = '<span class="pm-chips">'
        + chipBtn('colleges', 'plain', plural(activeColleges, 'college'), 'Show everything')
        + chipBtn('programs', 'on', plural(activePrograms.length, 'programme'), 'Show only the active programmes')
        + (needDean || chip === 'dean' ? chipBtn('dean', 'warn', needDean + ' need' + (needDean === 1 ? 's' : '') + ' a Dean', 'Show only the programmes that have no Dean yet') : '')
        + (inactiveCount || chip === 'inactive' ? chipBtn('inactive', 'off', inactiveCount + ' inactive', 'Show only what is inactive') : '') + '</span>';
    const showToggle = inactiveCount && canToggle
        ? `<label class="pm-showoff"><input type="checkbox" data-pm="toggle-inactive"${showOff ? ' checked' : ''}> Show inactive (${inactiveCount})</label>` : '';

    const cards = shownColleges.map(collegeCard).join('');
    const filterLine = (() => {
        if (!chip) return '';
        const n = chip === 'programs' ? activePrograms.length
            : chip === 'dean' ? programs.filter(chipFilter('dean', deans)).length
            : inactiveCount;
        const said = chip === 'programs' ? 'Showing ' + plural(n, 'active programme')
            : chip === 'dean' ? 'Showing ' + plural(n, 'programme') + (n === 1 ? ' that needs' : ' that need') + ' a Dean'
            : 'Showing ' + inactiveCount + ' inactive item' + (inactiveCount === 1 ? '' : 's');
        return '<p class="pm-filter-note" role="status">' + esc(said) + ' · <button type="button" class="btn-link" data-pm="clear-chip">Show all</button>'
            + (chip === 'dean' && n ? ' · <button type="button" class="btn-link" data-pm="copy-dean">Copy list</button><span class="pm-copied" aria-live="polite"></span>' : '') + '</p>';
    })();
    const noMatch = chip && !cards && !orphanCard
        ? '<p class="dim pm-none pm-nomatch">' + (chip === 'dean' ? 'Nothing here. Every programme has a Dean.' : chip === 'inactive' ? 'Nothing here. Nothing is inactive.' : 'Nothing here. There is no active programme yet.') + '</p>' : '';
    return `
        <div class="pm-summary" aria-label="${esc(summary)}">${chips}${showToggle}</div>
        ${filterLine}
        ${needDean && !chip ? `<p class="term-hint pm-dean-note"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> A programme without a Dean cannot have a curriculum or a schedule yet. Ask the Administrator to create a Department account for it, or add it to a Dean's programmes in Staff management.</p>` : ''}
        <section class="card" data-pm-card="college"${chip ? ' hidden' : ''}>
            <div class="card-head"><span class="card-title">Add a college</span><span class="card-note">${plural(activeColleges, 'active college')} on the list</span></div>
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
        ${noMatch}${chip ? cards : (shownColleges.length ? cards : '<p class="dim">No college yet. Add the first one above.</p>')}
        ${orphanCard}`;
}

const SAMPLE = {
    colleges: [{ id: 1, name: 'College of Computer Studies', is_active: true }, { id: 2, name: 'College of Nursing', is_active: true }, { id: 3, name: 'College of Criminology', is_active: false }],
    programs: [{ id: 1, code: 'BSIT', name: 'BS Information Technology', college: 'College of Computer Studies', is_active: true },
        { id: 2, code: 'ACT', name: 'Associate in Computer Technology', college: 'College of Computer Studies', is_active: true },
        { id: 3, code: 'BSN', name: 'BS Nursing', college: 'College of Nursing', is_active: true },
        { id: 4, code: 'MIT', name: 'Master in Information Technology', college: 'College of Computer Studies', is_active: false },
        { id: 5, code: 'BSCRIM', name: 'BS Criminology', college: 'College of Criminology', is_active: false }],
    deans: [{ program_id: 1, dean_name: 'Pedro Reyes' }, { program_id: 2, dean_name: 'Pedro Reyes' }],
    students: { 1: 36, 2: 40, 3: 27, 4: 0, 5: 28 },      // how many students each sample programme holds, for the "make inactive" question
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
    const state = { programs: [], colleges: [], editProgram: null, editCollege: null, busy: false, card: 'college', showInactive: false, confirming: null, canToggle: true };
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
        let [p, c, d] = await Promise.all([
            client.from('program').select('id, code, name, college, is_active').order('code'),
            client.from('college').select('id, name, is_active').order('name'),
            // read-only, and only the Dean's name (db/138). If it cannot be read the page still works and the column shows a dash,
            // never "Needs a Dean": not being able to look is not the same as there being nobody.
            client.rpc('program_deans'),
        ]);
        // Before db/144 the database has no active/inactive flag: read the old columns, and leave the buttons out.
        state.canToggle = true;
        if (/is_active/.test(`${p.error?.message ?? ''} ${c.error?.message ?? ''}`)) {
            state.canToggle = false;
            [p, c] = await Promise.all([
                client.from('program').select('id, code, name, college').order('code'),
                client.from('college').select('id, name').order('name'),
            ]);
        }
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
        let data = null;
        try {
            ({ data, error } = await client.rpc(fn, args));
        } catch (err) {
            error = { message: err?.message || 'The connection was lost.' };
        } finally {
            state.busy = false;
        }
        if (error) return message(friendly(error.message));
        state.editProgram = state.editCollege = state.confirming = null;
        if (!(await load())) return;
        draw();
        message(typeof done === 'function' ? done(data) : done, true);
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

    /* How many students a programme (or all the active programmes of a college) holds, for the "make inactive" question.
       null when it could not be read: the question is then asked without a number, never with a wrong one. */
    const countStudents = async (kind, id) => {
        const ids = kind === 'program'
            ? [id]
            : inCollege(state.programs, state.colleges.find((c) => c.id === id) ?? { name: '' }).filter(isActive).map((p) => p.id);
        if (!client) return ids.reduce((sum, i) => sum + (SAMPLE.students[i] ?? 0), 0);
        if (!ids.length) return 0;
        try {
            const { count, error } = await client.from('university_student').select('*', { count: 'exact', head: true }).in('program_id', ids);
            return error ? null : (count ?? 0);
        } catch (err) {
            return null;
        }
    };
    const askOff = async (kind, id) => {
        state.editProgram = state.editCollege = null;
        state.confirming = { kind, id, students: await countStudents(kind, id) };
        draw();
        el.querySelector('.pm-reason')?.focus({ preventScroll: true });
    };
    /* After "Make inactive" the item would vanish from the list: show inactive ones, so the result and its message stay in sight. */
    const confirmOff = (card) => {
        const q = state.confirming;
        if (!q) return;
        const reason = clean(value(card, '.pm-reason'));
        if (!reasonOk(reason)) return message({ title: 'Please give a reason in words.', tip: 'Write at least 3 letters (up to 300 characters), so the history says why it was made inactive. Numbers or symbols alone are not a reason.' });
        state.showInactive = true;
        state.chip = null;
        if (q.kind === 'program') {
            const p = state.programs.find((x) => x.id === q.id);
            return save('registrar_set_program_active', { p_id: q.id, p_active: false, p_reason: reason },
                (r) => ({ title: `${p?.code ?? 'The programme'} is now inactive.`, tip: `${studentsLine(r?.students)} Nothing new can be added to it.`.trim() }));
        }
        const c = state.colleges.find((x) => x.id === q.id);
        return save('registrar_set_college_active', { p_id: q.id, p_active: false, p_reason: reason },
            (r) => ({ title: `${c?.name ?? 'The college'} is now inactive.`, tip: `${plural(r?.programmes_changed ?? 0, 'programme')} became inactive too. ${studentsLine(r?.students)}`.trim() }));
    };

    /* In an edit row (a programme, or a college's name): Enter saves and Escape cancels, like the forms above it. */
    el.onkeydown = (ev) => {
        // In the reason box of the "make inactive" question: Enter confirms and Escape cancels.
        if (ev.target.classList?.contains('pm-reason') && ['Enter', 'Escape'].includes(ev.key)) {
            ev.preventDefault();
            ev.target.closest('.pm-confirm')?.querySelector(ev.key === 'Enter' ? '[data-pm="confirm-off"]' : '[data-pm="cancel"]')?.click();
            return;
        }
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
        if (act === 'chip' || act === 'clear-chip') {
            const kind = act === 'clear-chip' ? 'colleges' : b.dataset.chip;
            state.chip = (kind === 'colleges' || state.chip === kind) ? null : kind;
            state.editProgram = state.editCollege = state.confirming = null;
            draw();
            el.querySelector('[data-chip="' + (state.chip ?? 'colleges') + '"]')?.focus({ preventScroll: true });
            return;
        }
        if (act === 'copy-dean') {
            const text = deanListText(state.programs, state.colleges, state.deans);
            const done = (ok) => { const t = el.querySelector('.pm-copied'); if (t) t.textContent = ok ? ' Copied.' : ' Could not copy. Select the list and copy it by hand.'; };
            // The old way (a hidden box and "copy") is the back-up for a browser that refuses the clipboard.
            const oldWay = () => {
                try {
                    const box = document.createElement('textarea');
                    box.value = text; box.setAttribute('readonly', ''); box.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
                    document.body.appendChild(box); box.select();
                    const ok = document.execCommand('copy');
                    box.remove();
                    return ok;
                } catch (err) { return false; }
            };
            try {
                if (!navigator.clipboard) return done(oldWay());
                return navigator.clipboard.writeText(text).then(() => done(true), () => done(oldWay()));
            } catch (err) { return done(oldWay()); }
        }
        if (act === 'toggle-inactive') { state.showInactive = !!b.checked; return draw(); }
        if (act === 'cancel') { state.editProgram = state.editCollege = state.confirming = null; return draw(); }
        if (act === 'ask-off-program') return askOff('program', Number(row.dataset.program));
        if (act === 'ask-off-college') return askOff('college', Number(b.dataset.college));
        if (act === 'confirm-off') return confirmOff(card);
        if (act === 'activate-program') {
            const p = state.programs.find((x) => x.id === Number(row.dataset.program));
            return save('registrar_set_program_active', { p_id: Number(row.dataset.program), p_active: true, p_reason: null },
                { title: `${p?.code ?? 'The programme'} is active again.`, tip: 'Registrations, new accounts and sections can be added to it again.' });
        }
        if (act === 'activate-college') {
            const c = state.colleges.find((x) => x.id === Number(b.dataset.college));
            return save('registrar_set_college_active', { p_id: Number(b.dataset.college), p_active: true, p_reason: null },
                { title: `${c?.name ?? 'The college'} is active again.`, tip: 'Its programmes stay inactive until you make each one active by itself.' });
        }
        if (act === 'edit-program') { state.editProgram = Number(row.dataset.program); state.editCollege = state.confirming = null; return draw(); }
        if (act === 'edit-college') { state.editCollege = Number(b.dataset.college); state.editProgram = state.confirming = null; return draw(); }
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

return { mount, problem, collegeProblem, say, friendly, html, collegeIdOf, deanMap, inCollege, orphansOf, sameCollege, isActive, inactiveCollege, reasonOk, chipFilter, deanListText, CHIPS };
}));
