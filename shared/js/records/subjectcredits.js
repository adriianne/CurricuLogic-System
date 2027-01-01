    // subjectcredits.js
//
// The "Subject Credits" page of the Registrar and the Dean (db/163): pick a student and credit their subjects
// (the same panel as on a student's page, shared/js/records/credits.js), and keep the list of old-school subjects that
// count for one of ours (subject_equivalent). The database decides who may change what; this page only asks.
//
//   SubjectCredits.mount(container, { supabase, role: 'registrar' | 'dept', programId })
//   programId is the programme chosen in the dropdown; null shows every programme the person covers.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SubjectCredits = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SHOWN = 60;   // the list scrolls; past this, the search narrows it
const KINDS = [['', 'All'], ['transferee', 'Transferee'], ['shiftee', 'Shiftee'], ['returnee', 'Returnee'], ['regular', 'Regular']];
const initials = (s) => `${(s.first_name ?? '')[0] ?? ''}${(s.last_name ?? '')[0] ?? ''}`.toUpperCase();
const fullName = (s) => `${s.last_name ?? ''}, ${s.first_name ?? ''}`;
const typeName = (t) => ({ transferee: 'Transferee', shiftee: 'Shiftee', returnee: 'Returnee' }[t] ?? 'Regular');

/* The programmes the page shows: the one chosen in the dropdown, or all that are covered. */
function scopePrograms(covered, programId) {
    const one = Number(programId);
    return covered.includes(one) ? [one] : covered;
}

/* Students matching the search. With nothing typed, the ones who came from somewhere else are listed first. */
function findStudents(students, search, kind = '') {
    const q = String(search ?? '').trim().toLowerCase();
    const came = (s) => (s.student_type && s.student_type !== 'regular' ? 0 : 1);
    return students
        .filter((s) => !kind || (s.student_type || 'regular') === kind)
        .filter((s) => !q || `${s.student_id ?? ''} ${s.first_name ?? ''} ${s.last_name ?? ''} ${fullName(s)}`.toLowerCase().includes(q))
        .sort((a, b) => came(a) - came(b) || fullName(a).localeCompare(fullName(b)));
}

/* The code with case and spaces ignored, so "IT 101" and "it101" are the same old code. */
const normCode = (c) => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/* Subjects matching the words typed (code or title), at most `max`, those that start with the words first. */
function findSubjects(subjects, query, max = 8) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const rank = (s) => (words.length && `${s.code} ${s.title}`.toLowerCase().startsWith(words[0]) ? 0 : 1);
    return subjects.filter((s) => words.every((w) => `${s.code} ${s.title} ${s.curriculum ?? ''}`.toLowerCase().includes(w)))
        .sort((a, b) => rank(a) - rank(b) || String(a.code).localeCompare(String(b.code))).slice(0, max);
}

/* Is the pair being typed already in the list (blocked), or does the old code already count for something else (said)? */
function checkPair(pairs, { oldCode, subjectId }, editing = null) {
    const code = normCode(oldCode);
    if (!code || !subjectId) return { same: null, other: [] };
    const others = pairs.filter((p) => p.id !== editing && normCode(p.old_code) === code);
    return { same: others.find((p) => String(p.subject_id) === String(subjectId)) ?? null, other: others.filter((p) => String(p.subject_id) !== String(subjectId)) };
}

/* The list as shown: narrowed by the words typed, then sorted by old subject, by the subject it counts for, or by use. */
function shownPairs(pairs, used, query, sort = { key: 'old', dir: 1 }) {
    const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const count = (p) => used?.get(`${normCode(p.old_code)}|${p.subject_id}`) ?? 0;
    const text = (p) => `${p.old_code} ${p.old_title} ${p.subject.code} ${p.subject.title}`.toLowerCase();
    const key = { old: (p) => normCode(p.old_code), for: (p) => String(p.subject.code), used: (p) => count(p) }[sort.key] ?? ((p) => normCode(p.old_code));
    return pairs.filter((p) => words.every((w) => text(p).includes(w)))
        .sort((a, b) => { const x = key(a), y = key(b); return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir || normCode(a.old_code).localeCompare(normCode(b.old_code)); });
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function mount(container, { supabase, role = 'registrar', programId = null } = {}) {
    const turn = (container.scTurn = (container.scTurn ?? 0) + 1);   // a newer choice wins over one still loading
    const need = (res) => { if (res.error) throw new Error(res.error.message); return res.data; };
    const st = { students: [], subjects: [], pairs: [], search: '', kind: '', picked: null, edit: null, sure: null, form: { oldCode: '', oldTitle: '', subjectId: '' }, msg: '', bad: false,
        use: null, subjectQ: '', pairQ: '', sort: { key: 'old', dir: 1 }, hint: false };

    container.innerHTML = '<p class="dim">Loading</p>';
    const q = (sel) => container.querySelector(sel);

    async function loadPairs() {
        const rows = need(await supabase.from('subject_equivalent').select('id, old_code, old_title, subject_id').order('old_code')) ?? [];
        const mine = new Map(st.subjects.map((s) => [s.id, s]));
        st.pairs = rows.filter((p) => mine.has(p.subject_id)).map((p) => ({ ...p, subject: mine.get(p.subject_id) }));
    }

    /* Who has credits, and how many students each pair was used for (subject_credit). If the page may not read it, the columns are left out. */
    async function loadUse() {
        try {
            const ids = st.students.map((s) => s.id), per = new Map(), pairs = new Map(), units = new Map(st.subjects.map((s) => [s.id, Number(s.units) || 0]));
            for (let i = 0; i < ids.length; i += 150) {
                const rows = need(await supabase.from('subject_credit').select('student_id, subject_id, old_code').is('revoked_at', null).in('student_id', ids.slice(i, i + 150))) ?? [];
                for (const r of rows) {
                    const a = per.get(r.student_id) ?? { n: 0, units: 0 }; a.n++; a.units += units.get(r.subject_id) ?? 0; per.set(r.student_id, a);
                    const k = `${normCode(r.old_code)}|${r.subject_id}`; pairs.set(k, (pairs.get(k) ?? 0) + 1);
                }
            }
            st.use = { per, pairs };
        } catch { st.use = null; }
    }

    try {
        const covered = need(await supabase.rpc(role === 'dept' ? 'my_department_programs' : 'my_registrar_programs')) ?? [];
        const programs = scopePrograms(covered, programId);
        const versions = need(await supabase.from('prospectus').select('id, academic_year, program_id, program:program_id (code)').eq('is_active', true).in('program_id', programs)) ?? [];
        const label = new Map(versions.map((v) => [v.id, `${v.program?.code ?? ''} ${v.academic_year}`]));
        const [students, subjects] = await Promise.all([
            supabase.from('university_student').select('id, student_id, first_name, last_name, student_type').eq('is_approved', true).in('program_id', programs),
            versions.length ? supabase.from('subject').select('id, code, title, units, prospectus_id').eq('is_active', true).in('prospectus_id', versions.map((v) => v.id)).order('code') : Promise.resolve({ data: [] }),
        ]);
        st.students = need(students) ?? [];
        st.subjects = (need(subjects) ?? []).map((s) => ({ ...s, curriculum: label.get(s.prospectus_id) ?? '' }));
        await Promise.all([loadPairs(), loadUse()]);
        if (turn !== container.scTurn) return;
    } catch (e) {
        if (turn !== container.scTurn) return;
        container.innerHTML = `<p class="msg bad">Could not load: ${esc(e.message)}</p>`;
        return;
    }

    container.innerHTML = `
        <section class="card">
            <div class="card-head"><span class="card-title">Credit a student</span><span class="card-note">Pick the student, then upload their transcript or add what they passed elsewhere</span></div>
            <div class="card-body sc-split">
                <div class="sc-side">
                    <input type="search" class="sc-search" data-sc="search" maxlength="80" placeholder="Search by name or student ID" aria-label="Search students" autocomplete="off">
                    <div class="sc-kinds" data-sc-kinds></div>
                    <div data-sc-list></div>
                </div>
                <div class="sc-main">
                    <div data-sc-who></div>
                    <div data-sc-credits></div>
                </div>
            </div>
        </section>
        <section class="card">
            <div class="card-head"><span class="card-title">Creditable subjects</span><span class="card-note">An old-school subject and the subject it counts for here</span></div>
            <div class="card-body">
                <details class="sc-help"><summary><i class="fa-solid fa-circle-info" aria-hidden="true"></i> How this list is used</summary>
                    <p>When a transcript is scanned, each line is compared with this list first. A line that matches an old subject here is treated as a pair known before, which counts as a strong match. Subjects the Registrar or the Dean credits are added to the list by themselves. Add a pair here when you already know that an old subject counts, before any student asks.</p></details>
                <div data-sc-pairs></div>
            </div>
        </section>`;

    const creditLine = (s) => { const u = st.use?.per.get(s.id); return st.use ? `<span class="sc-credit${u ? ' has' : ''}">${u ? `${plural(u.n, 'credited subject')} · ${plural(u.units, 'unit')}` : 'No credits yet'}</span>` : ''; };

    function paintList() {
        const count = (k) => findStudents(st.students, '', k).length;
        q('[data-sc-kinds]').innerHTML = KINDS.map(([k, label]) =>
            `<button type="button" data-sc="kind" data-kind="${k}" class="${st.kind === k ? 'on' : ''}" aria-pressed="${st.kind === k}">${label} <span>${count(k)}</span></button>`).join('');
        const found = findStudents(st.students, st.search, st.kind);
        q('[data-sc-list]').innerHTML = !found.length ? '<p class="dim">No student matches.</p>'
            : `<ul class="sc-students">${found.slice(0, SHOWN).map((s) => `
                <li><button type="button" data-sc="pick" data-id="${esc(s.id)}" class="${st.picked === s.id ? 'on' : ''}">
                    <span class="sc-ini" aria-hidden="true">${esc(initials(s))}</span>
                    <span class="sc-name"><b>${esc(fullName(s))}</b><span class="mono">${esc(s.student_id ?? '')}</span>${creditLine(s)}</span>
                    ${s.student_type && s.student_type !== 'regular' ? `<span class="pill info">${esc(typeName(s.student_type))}</span>` : ''}</button></li>`).join('')}</ul>
               ${found.length > SHOWN ? `<p class="dim sc-more">${found.length - SHOWN} more. Search to narrow the list.</p>` : ''}`;
    }

    const chosen = () => st.subjects.find((s) => String(s.id) === String(st.form.subjectId));
    const subjLabel = (s) => `<span class="mono">${esc(s.code)}</span> <span class="pill muted">${esc(s.curriculum)}</span> ${esc(s.title)}`;

    /* "Counts for": a search box and a short list instead of a 79-line menu. */
    function paintOptions() {
        const box = q('[data-sc-opts]'); if (!box) return;
        const s = chosen();
        if (s) { box.innerHTML = `<div class="sc-picked">${subjLabel(s)} <button type="button" class="btn-small" data-sc="unchoose">Change</button></div>`; return; }
        const found = findSubjects(st.subjects, st.subjectQ);
        box.innerHTML = found.length ? `<ul class="sc-opts" role="listbox" aria-label="Subjects">${found.map((x) => `<li><button type="button" role="option" data-sc="choose" data-id="${x.id}">${subjLabel(x)}</button></li>`).join('')}</ul>`
            : `<p class="dim sc-noopt">No subject matches.</p>`;
    }

    /* Said before saving: the pair is already in the list (saving is blocked), or the old code already counts for another subject. */
    function paintWarn() {
        const el = q('[data-sc-warn]'); if (!el) return;
        const c = checkPair(st.pairs, st.form, st.edit);
        const bits = [];
        if (c.same) bits.push(`<span class="bad"><i class="fa-solid fa-ban" aria-hidden="true"></i> This pair is already in the list.</span>`);
        else if (c.other.length) bits.push(`<span><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(st.form.oldCode)} already counts for ${c.other.map((p) => esc(p.subject.code)).join(', ')}. Saving adds a second choice.</span>`);
        el.innerHTML = bits.join('');
        const save = q('[data-sc="save"]'); if (save) save.disabled = !!c.same;
    }

    const arrow = (k) => (st.sort.key === k ? (st.sort.dir > 0 ? ' ▲' : ' ▼') : '');
    function paintTable() {
        const box = q('[data-sc-table]'); if (!box) return;
        if (!st.pairs.length) { box.innerHTML = '<p class="dim sc-none">Nothing in the list yet. Subjects the Registrar or the Dean credits are remembered here too.</p>'; return; }
        const list = shownPairs(st.pairs, st.use?.pairs, st.pairQ, st.sort);
        const used = (p) => st.use?.pairs.get(`${normCode(p.old_code)}|${p.subject_id}`) ?? 0;
        const th = (k, label) => `<th scope="col" aria-sort="${st.sort.key === k ? (st.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="sc-sort" data-sc="sort" data-key="${k}">${label}${arrow(k)}</button></th>`;
        box.innerHTML = `<p class="dim sc-count" role="status">${list.length === st.pairs.length ? plural(list.length, 'pair') : `${list.length} of ${plural(st.pairs.length, 'pair')}`}</p>
            ${list.length ? `<div class="sc-scroll"><table class="sc-table"><thead><tr>${th('old', 'Old subject')}<th aria-hidden="true"></th>${th('for', 'Counts for')}${st.use ? th('used', 'Used for') : ''}<th><span class="sr-only">Actions</span></th></tr></thead><tbody>${list.map((p) => `
                <tr><td data-label="Old subject"><span class="mono">${esc(p.old_code)}</span><br>${esc(p.old_title)}</td>
                    <td class="sc-arrow" aria-hidden="true"><i class="fa-solid fa-arrow-right"></i></td>
                    <td data-label="Counts for"><span class="mono">${esc(p.subject.code)}</span> <span class="pill muted">${esc(p.subject.curriculum)}</span><br>${esc(p.subject.title)}</td>
                    ${st.use ? `<td class="sc-used" data-label="Used for">${used(p) ? plural(used(p), 'student') : '<span class="dim">Not yet</span>'}</td>` : ''}
                    <td class="sc-acts"><button type="button" class="btn-small" data-sc="edit" data-id="${p.id}">Edit</button>
                        <button type="button" class="btn-small${st.sure === p.id ? ' sc-sure' : ''}" data-sc="remove" data-id="${p.id}">${st.sure === p.id ? 'Press again to remove' : 'Remove'}</button></td></tr>`).join('')}</tbody></table></div>`
            : '<p class="dim sc-none">No pair matches the words typed.</p>'}`;
    }

    function paintPairs() {
        const f = st.form;
        q('[data-sc-pairs]').innerHTML = `
            <div class="sc-form">
                <label class="cr-field"><span>Old subject code</span><input type="text" maxlength="30" data-sc="oldCode" value="${esc(f.oldCode)}" placeholder="IT 101"></label>
                <label class="cr-field"><span>Old subject title</span><input type="text" maxlength="150" data-sc="oldTitle" value="${esc(f.oldTitle)}" placeholder="Introduction to Computing"></label>
                <div class="cr-field sc-combo"><span>Counts for</span>
                    <input type="search" data-sc="subjectQ" value="${esc(st.subjectQ)}" placeholder="Search a subject by code or title" autocomplete="off" aria-label="Search the subject it counts for"${chosen() ? ' hidden' : ''}>
                    <div data-sc-opts></div></div>
                <div class="sc-buttons"><button type="button" class="btn-accent" data-sc="save">${st.edit ? 'Save changes' : 'Add to the list'}</button>
                    ${st.edit ? '<button type="button" class="btn-small" data-sc="cancel">Cancel</button>' : ''}</div>
            </div>
            <p class="sc-warn" data-sc-warn role="status"></p>
            ${st.msg ? `<p class="msg ${st.bad ? 'bad' : 'ok'}" role="alert">${esc(st.msg)}</p>` : ''}
            <div class="sc-tools"><input type="search" class="sc-search sc-pairsearch" data-sc="pairQ" value="${esc(st.pairQ)}" maxlength="80" placeholder="Search the list: old subject or subject it counts for" aria-label="Search the creditable subjects" autocomplete="off"></div>
            <div data-sc-table></div>`;
        paintOptions(); paintWarn(); paintTable();
    }

    const openScan = (tries = 0) => {
        const btn = [...(q('[data-sc-credits]')?.querySelectorAll('button') ?? [])].find((b) => /Upload a transcript/.test(b.textContent));
        if (btn) { btn.click(); btn.scrollIntoView?.({ block: 'center' }); return; }
        if (tries < 20) setTimeout(() => openScan(tries + 1), 150);
    };

    /* The student on top of the right side: name, type, credits so far, and the upload button. */
    function paintWho(s) {
        const el = q('[data-sc-who]'); if (!el) return;
        if (!s) { el.innerHTML = ''; return; }
        const u = st.use?.per.get(s.id);
        el.innerHTML = `<div class="sc-who"><div><h3>${esc(fullName(s))}</h3><span class="mono">${esc(s.student_id ?? '')}</span>
            <span class="pill info">${esc(typeName(s.student_type))}</span>${st.use ? `<span class="sc-credit has">${u ? `${plural(u.n, 'credited subject')} · ${plural(u.units, 'unit')}` : 'No credits yet'}</span>` : ''}</div>
            <button type="button" class="btn-accent sc-scan" data-sc="scan"><i class="fa-solid fa-file-arrow-up" aria-hidden="true"></i> Upload a transcript</button></div>`;
    }

    function paintEmpty() {
        q('[data-sc-who]').innerHTML = '';
        q('[data-sc-credits]').innerHTML = `<div class="sc-empty"><i class="fa-solid fa-right-left" aria-hidden="true"></i>
            <h3>Credit a student</h3>
            <ol class="sc-steps"><li><b>1</b> Pick the student on the left.</li><li><b>2</b> Upload their transcript (photo, PDF or Excel), or add a subject by hand.</li><li><b>3</b> Check each line, then credit the ones that count.</li></ol>
            <button type="button" class="btn-accent sc-scan" data-sc="scan"><i class="fa-solid fa-file-arrow-up" aria-hidden="true"></i> Upload a transcript</button>
            <p class="sc-hint${st.hint ? ' on' : ''}" role="status">${st.hint ? 'Pick a student first. The upload belongs to one student.' : ''}</p></div>`;
    }

    function pick(id) {
        st.picked = id;
        const top = q('.sc-students')?.scrollTop ?? 0;
        paintList();
        if (q('.sc-students')) q('.sc-students').scrollTop = top;   // stay where the click was
        const s = st.students.find((x) => x.id === id);
        paintWho(s);
        const host = q('[data-sc-credits]');
        host.innerHTML = '';
        const box = document.createElement('div');
        host.appendChild(box);   // a new box each time, so an earlier student's listeners are gone
        const C = window.CurriculogicCredits;
        C.mount({ api: C.supabaseApi(supabase), studentId: id, container: box, role: role === 'dept' ? 'dept' : undefined,
            onChange: () => { Promise.all([loadPairs(), loadUse()]).then(() => { paintPairs(); paintList(); paintWho(st.students.find((x) => x.id === st.picked)); }).catch(() => {}); } });
        if (window.matchMedia?.('(max-width: 900px)').matches) q('.sc-main').scrollIntoView({ block: 'start' });
    }

    const reset = () => { st.edit = null; st.form = { oldCode: '', oldTitle: '', subjectId: '' }; st.subjectQ = ''; };

    async function change(fn, done) {
        try { await fn(); await loadPairs(); st.msg = done; st.bad = false; reset(); }
        catch (e) { st.msg = e.message; st.bad = true; }
        st.sure = null;
        paintPairs();
    }
    // a pair being added that is already there is refused here too, not only greyed out
    const blocked = () => checkPair(st.pairs, st.form, st.edit).same;

    // assigned, not added: opening the page again must not stack listeners
    container.oninput = container.onchange = (e) => {
        const k = e.target.dataset?.sc;
        if (k === 'search') { st.search = e.target.value; paintList(); }
        else if (k === 'pairQ') { st.pairQ = e.target.value; paintTable(); }
        else if (k === 'subjectQ') { st.subjectQ = e.target.value; paintOptions(); }
        else if (k && k in st.form) { st.form[k] = e.target.value; paintWarn(); }
    };
    container.onclick = async (e) => {
        const b = e.target.closest?.('button[data-sc]');
        if (!b) return;
        const k = b.dataset.sc;
        if (k === 'pick') return pick(b.dataset.id);
        if (k === 'scan') { if (!st.picked) { st.hint = true; paintEmpty(); q('[data-sc="search"]')?.focus(); return; } return openScan(); }
        if (k === 'choose') { st.form.subjectId = b.dataset.id; st.msg = ''; paintPairs(); return; }
        if (k === 'unchoose') { st.form.subjectId = ''; st.subjectQ = ''; paintPairs(); q('[data-sc="subjectQ"]')?.focus(); return; }
        if (k === 'sort') { const key = b.dataset.key; st.sort = st.sort.key === key ? { key, dir: -st.sort.dir } : { key, dir: key === 'used' ? -1 : 1 }; return paintTable(); }
        if (k === 'kind') { st.kind = b.dataset.kind; return paintList(); }
        if (k === 'cancel') { reset(); st.msg = ''; return paintPairs(); }
        const id = Number(b.dataset.id);
        if (k === 'edit') {
            const p = st.pairs.find((x) => x.id === id);
            if (p) { st.edit = id; st.form = { oldCode: p.old_code, oldTitle: p.old_title, subjectId: String(p.subject_id) }; st.subjectQ = ''; st.msg = ''; paintPairs(); q('[data-sc-pairs]')?.scrollIntoView?.({ block: 'start' }); }
            return;
        }
        if (k === 'remove') {
            if (st.sure !== id) { st.sure = id; return paintPairs(); }
            return change(async () => need(await supabase.rpc('remove_subject_equivalent', { p_id: id })), 'Removed.');
        }
        if (k === 'save') {
            if (!st.form.subjectId) { st.msg = 'Choose the subject it counts for.'; st.bad = true; return paintPairs(); }
            if (blocked()) { st.msg = 'That pair is already in the list.'; st.bad = true; return paintPairs(); }
            b.disabled = true;
            return change(async () => need(await supabase.rpc('save_subject_equivalent',
                { p_id: st.edit, p_old_code: st.form.oldCode, p_old_title: st.form.oldTitle, p_subject_id: Number(st.form.subjectId) })), st.edit ? 'Saved.' : 'Added.');
        }
    };

    paintList();
    paintEmpty();
    paintPairs();
}

return { mount, findStudents, scopePrograms, normCode, findSubjects, checkPair, shownPairs };
}));
