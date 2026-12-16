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

async function mount(container, { supabase, role = 'registrar', programId = null } = {}) {
    const turn = (container.scTurn = (container.scTurn ?? 0) + 1);   // a newer choice wins over one still loading
    const need = (res) => { if (res.error) throw new Error(res.error.message); return res.data; };
    const st = { students: [], subjects: [], pairs: [], search: '', kind: '', picked: null, edit: null, sure: null, form: { oldCode: '', oldTitle: '', subjectId: '' }, msg: '', bad: false };

    container.innerHTML = '<p class="dim">Loading</p>';
    const q = (sel) => container.querySelector(sel);

    async function loadPairs() {
        const rows = need(await supabase.from('subject_equivalent').select('id, old_code, old_title, subject_id').order('old_code')) ?? [];
        const mine = new Map(st.subjects.map((s) => [s.id, s]));
        st.pairs = rows.filter((p) => mine.has(p.subject_id)).map((p) => ({ ...p, subject: mine.get(p.subject_id) }));
    }

    try {
        const covered = need(await supabase.rpc(role === 'dept' ? 'my_department_programs' : 'my_registrar_programs')) ?? [];
        const programs = scopePrograms(covered, programId);
        const versions = need(await supabase.from('prospectus').select('id, academic_year, program_id, program:program_id (code)').eq('is_active', true).in('program_id', programs)) ?? [];
        const label = new Map(versions.map((v) => [v.id, `${v.program?.code ?? ''} ${v.academic_year}`]));
        const [students, subjects] = await Promise.all([
            supabase.from('university_student').select('id, student_id, first_name, last_name, student_type').eq('is_approved', true).in('program_id', programs),
            versions.length ? supabase.from('subject').select('id, code, title, prospectus_id').eq('is_active', true).in('prospectus_id', versions.map((v) => v.id)).order('code') : Promise.resolve({ data: [] }),
        ]);
        st.students = need(students) ?? [];
        st.subjects = (need(subjects) ?? []).map((s) => ({ ...s, curriculum: label.get(s.prospectus_id) ?? '' }));
        await loadPairs();
        if (turn !== container.scTurn) return;
    } catch (e) {
        if (turn !== container.scTurn) return;
        container.innerHTML = `<p class="msg bad">Could not load: ${esc(e.message)}</p>`;
        return;
    }

    container.innerHTML = `
        <section class="card">
            <div class="card-head"><span class="card-title">Credit a student</span><span class="card-note">Pick the student, then add what they passed elsewhere</span></div>
            <div class="card-body sc-split">
                <div class="sc-side">
                    <input type="search" class="sc-search" data-sc="search" maxlength="80" placeholder="Search by name or student ID" aria-label="Search students" autocomplete="off">
                    <div class="sc-kinds" data-sc-kinds></div>
                    <div data-sc-list></div>
                </div>
                <div class="sc-main">
                    <div data-sc-who></div>
                    <div data-sc-credits><div class="sc-empty"><i class="fa-solid fa-right-left" aria-hidden="true"></i><p>Pick a student to see and add their credits.</p></div></div>
                </div>
            </div>
        </section>
        <section class="card">
            <div class="card-head"><span class="card-title">Creditable subjects</span><span class="card-note">An old-school subject and the subject it counts for here</span></div>
            <div class="card-body" data-sc-pairs></div>
        </section>`;

    function paintList() {
        const count = (k) => findStudents(st.students, '', k).length;
        q('[data-sc-kinds]').innerHTML = KINDS.map(([k, label]) =>
            `<button type="button" data-sc="kind" data-kind="${k}" class="${st.kind === k ? 'on' : ''}" aria-pressed="${st.kind === k}">${label} <span>${count(k)}</span></button>`).join('');
        const found = findStudents(st.students, st.search, st.kind);
        q('[data-sc-list]').innerHTML = !found.length ? '<p class="dim">No student matches.</p>'
            : `<ul class="sc-students">${found.slice(0, SHOWN).map((s) => `
                <li><button type="button" data-sc="pick" data-id="${esc(s.id)}" class="${st.picked === s.id ? 'on' : ''}">
                    <span class="sc-ini" aria-hidden="true">${esc(initials(s))}</span>
                    <span class="sc-name"><b>${esc(fullName(s))}</b><span class="mono">${esc(s.student_id ?? '')}</span></span>
                    ${s.student_type && s.student_type !== 'regular' ? `<span class="pill info">${esc(typeName(s.student_type))}</span>` : ''}</button></li>`).join('')}</ul>
               ${found.length > SHOWN ? `<p class="dim sc-more">${found.length - SHOWN} more. Search to narrow the list.</p>` : ''}`;
    }

    function paintPairs() {
        const f = st.form;
        q('[data-sc-pairs]').innerHTML = `
            <div class="sc-form">
                <label class="cr-field"><span>Old subject code</span><input type="text" maxlength="30" data-sc="oldCode" value="${esc(f.oldCode)}" placeholder="IT 101"></label>
                <label class="cr-field"><span>Old subject title</span><input type="text" maxlength="150" data-sc="oldTitle" value="${esc(f.oldTitle)}" placeholder="Introduction to Computing"></label>
                <label class="cr-field"><span>Counts for</span><select data-sc="subjectId"><option value="">Choose a subject</option>${st.subjects.map((s) =>
                    `<option value="${s.id}"${String(f.subjectId) === String(s.id) ? ' selected' : ''}>${esc(s.curriculum)} · ${esc(s.code)} ${esc(s.title)}</option>`).join('')}</select></label>
                <div class="sc-buttons"><button type="button" class="btn-accent" data-sc="save">${st.edit ? 'Save changes' : 'Add to the list'}</button>
                    ${st.edit ? '<button type="button" class="btn-small" data-sc="cancel">Cancel</button>' : ''}</div>
            </div>
            ${st.msg ? `<p class="msg ${st.bad ? 'bad' : 'ok'}" role="alert">${esc(st.msg)}</p>` : ''}
            ${st.pairs.length ? `<div class="sc-scroll"><table class="sc-table"><thead><tr><th>Old subject</th><th></th><th>Counts for</th><th></th></tr></thead><tbody>${st.pairs.map((p) => `
                <tr><td><span class="mono">${esc(p.old_code)}</span><br>${esc(p.old_title)}</td>
                    <td class="sc-arrow" aria-hidden="true"><i class="fa-solid fa-arrow-right"></i></td>
                    <td><span class="mono">${esc(p.subject.code)}</span> <span class="pill muted">${esc(p.subject.curriculum)}</span><br>${esc(p.subject.title)}</td>
                    <td class="sc-acts"><button type="button" class="btn-small" data-sc="edit" data-id="${p.id}">Edit</button>
                        <button type="button" class="btn-small${st.sure === p.id ? ' sc-sure' : ''}" data-sc="remove" data-id="${p.id}">${st.sure === p.id ? 'Press again to remove' : 'Remove'}</button></td></tr>`).join('')}</tbody></table></div>`
                : '<p class="dim sc-none">Nothing in the list yet. Subjects the Registrar or the Dean credits are remembered here too.</p>'}`;
    }

    function pick(id) {
        st.picked = id;
        const top = q('.sc-students')?.scrollTop ?? 0;
        paintList();
        if (q('.sc-students')) q('.sc-students').scrollTop = top;   // stay where the click was
        const s = st.students.find((x) => x.id === id);
        q('[data-sc-who]').innerHTML = s ? `<div class="sc-who"><h3>${esc(fullName(s))}</h3><span class="mono">${esc(s.student_id ?? '')}</span></div>` : '';
        const host = q('[data-sc-credits]');
        host.innerHTML = '';
        const box = document.createElement('div');
        host.appendChild(box);   // a new box each time, so an earlier student's listeners are gone
        const C = window.CurriculogicCredits;
        C.mount({ api: C.supabaseApi(supabase), studentId: id, container: box, role: role === 'dept' ? 'dept' : undefined,
            onChange: () => { loadPairs().then(paintPairs).catch(() => {}); } });
        if (window.matchMedia?.('(max-width: 900px)').matches) q('.sc-main').scrollIntoView({ block: 'start' });
    }

    const reset = () => { st.edit = null; st.form = { oldCode: '', oldTitle: '', subjectId: '' }; };

    async function change(fn, done) {
        try { await fn(); await loadPairs(); st.msg = done; st.bad = false; reset(); }
        catch (e) { st.msg = e.message; st.bad = true; }
        st.sure = null;
        paintPairs();
    }

    // assigned, not added: opening the page again must not stack listeners
    container.oninput = container.onchange = (e) => {
        const k = e.target.dataset?.sc;
        if (k === 'search') { st.search = e.target.value; paintList(); }
        else if (k && k in st.form) st.form[k] = e.target.value;
    };
    container.onclick = async (e) => {
        const b = e.target.closest?.('button[data-sc]');
        if (!b) return;
        const k = b.dataset.sc;
        if (k === 'pick') return pick(b.dataset.id);
        if (k === 'kind') { st.kind = b.dataset.kind; return paintList(); }
        if (k === 'cancel') { reset(); st.msg = ''; return paintPairs(); }
        const id = Number(b.dataset.id);
        if (k === 'edit') {
            const p = st.pairs.find((x) => x.id === id);
            if (p) { st.edit = id; st.form = { oldCode: p.old_code, oldTitle: p.old_title, subjectId: String(p.subject_id) }; st.msg = ''; paintPairs(); }
            return;
        }
        if (k === 'remove') {
            if (st.sure !== id) { st.sure = id; return paintPairs(); }
            return change(async () => need(await supabase.rpc('remove_subject_equivalent', { p_id: id })), 'Removed.');
        }
        if (k === 'save') {
            if (!st.form.subjectId) { st.msg = 'Choose the subject it counts for.'; st.bad = true; return paintPairs(); }
            b.disabled = true;
            return change(async () => need(await supabase.rpc('save_subject_equivalent',
                { p_id: st.edit, p_old_code: st.form.oldCode, p_old_title: st.form.oldTitle, p_subject_id: Number(st.form.subjectId) })), st.edit ? 'Saved.' : 'Added.');
        }
    };

    paintList();
    paintPairs();
}

return { mount, findStudents, scopePrograms };
}));
