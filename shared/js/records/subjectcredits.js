// subjectcredits.js
//
// The "Subject Credits" page of the Registrar and the Dean (db/163): pick a student and credit their subjects
// (the same panel as on a student's page, shared/js/records/credits.js), and keep the list of old-school subjects that
// count for one of ours (subject_equivalent). The database decides who may change what; this page only asks.
//
//   SubjectCredits.mount(container, { supabase, role: 'registrar' | 'dept' })

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SubjectCredits = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SHOWN = 8;
const fullName = (s) => `${s.last_name ?? ''}, ${s.first_name ?? ''}`;
const typeName = (t) => ({ transferee: 'Transferee', shiftee: 'Shiftee', returnee: 'Returnee' }[t] ?? 'Regular');

/* Students matching the search. With nothing typed, the ones who came from somewhere else are listed first. */
function findStudents(students, search) {
    const q = String(search ?? '').trim().toLowerCase();
    const came = (s) => (s.student_type && s.student_type !== 'regular' ? 0 : 1);
    return students
        .filter((s) => !q || `${s.student_id ?? ''} ${s.first_name ?? ''} ${s.last_name ?? ''} ${fullName(s)}`.toLowerCase().includes(q))
        .sort((a, b) => came(a) - came(b) || fullName(a).localeCompare(fullName(b)));
}

async function mount(container, { supabase, role = 'registrar' } = {}) {
    const need = (res) => { if (res.error) throw new Error(res.error.message); return res.data; };
    const st = { students: [], subjects: [], pairs: [], search: '', picked: null, edit: null, sure: null, form: { oldCode: '', oldTitle: '', subjectId: '' }, msg: '', bad: false };

    container.innerHTML = '<p class="dim">Loading</p>';
    const q = (sel) => container.querySelector(sel);

    async function loadPairs() {
        const rows = need(await supabase.from('subject_equivalent').select('id, old_code, old_title, subject_id').order('old_code')) ?? [];
        const mine = new Map(st.subjects.map((s) => [s.id, s]));
        st.pairs = rows.filter((p) => mine.has(p.subject_id)).map((p) => ({ ...p, subject: mine.get(p.subject_id) }));
    }

    try {
        const programs = need(await supabase.rpc(role === 'dept' ? 'my_department_programs' : 'my_registrar_programs')) ?? [];
        const versions = need(await supabase.from('prospectus').select('id, academic_year, program_id, program:program_id (code)').eq('is_active', true).in('program_id', programs)) ?? [];
        const label = new Map(versions.map((v) => [v.id, `${v.program?.code ?? ''} ${v.academic_year}`]));
        const [students, subjects] = await Promise.all([
            supabase.from('university_student').select('id, student_id, first_name, last_name, student_type').eq('is_approved', true).in('program_id', programs),
            versions.length ? supabase.from('subject').select('id, code, title, prospectus_id').eq('is_active', true).in('prospectus_id', versions.map((v) => v.id)).order('code') : Promise.resolve({ data: [] }),
        ]);
        st.students = need(students) ?? [];
        st.subjects = (need(subjects) ?? []).map((s) => ({ ...s, curriculum: label.get(s.prospectus_id) ?? '' }));
        await loadPairs();
    } catch (e) {
        container.innerHTML = `<p class="msg bad">Could not load: ${esc(e.message)}</p>`;
        return;
    }

    container.innerHTML = `
        <section class="card">
            <div class="card-head"><span class="card-title">Credit a student</span><span class="card-note">Pick the student, then add what they passed elsewhere</span></div>
            <div class="card-body">
                <input type="search" class="sc-search" data-sc="search" maxlength="80" placeholder="Search by name or student ID" aria-label="Search students" autocomplete="off">
                <div data-sc-list></div>
                <div data-sc-credits></div>
            </div>
        </section>
        <section class="card">
            <div class="card-head"><span class="card-title">Creditable subjects</span><span class="card-note">An old-school subject and the subject it counts for here</span></div>
            <div class="card-body" data-sc-pairs></div>
        </section>`;

    function paintList() {
        const found = findStudents(st.students, st.search);
        q('[data-sc-list]').innerHTML = !found.length ? '<p class="dim">No student matches.</p>'
            : `<ul class="sc-students">${found.slice(0, SHOWN).map((s) => `
                <li><button type="button" data-sc="pick" data-id="${esc(s.id)}" class="${st.picked === s.id ? 'on' : ''}">
                    <b>${esc(fullName(s))}</b> <span class="mono">${esc(s.student_id ?? '')}</span>
                    <span class="pill ${s.student_type && s.student_type !== 'regular' ? 'info' : 'muted'}">${esc(typeName(s.student_type))}</span></button></li>`).join('')}</ul>
               ${found.length > SHOWN ? `<p class="dim">${found.length - SHOWN} more. Type a name or ID to narrow the list.</p>` : ''}`;
    }

    function paintPairs() {
        const f = st.form;
        q('[data-sc-pairs]').innerHTML = `
            <div class="cr-grid">
                <label class="cr-field"><span>Old subject code</span><input type="text" maxlength="30" data-sc="oldCode" value="${esc(f.oldCode)}" placeholder="For example, IT 101"></label>
                <label class="cr-field cr-grow"><span>Old subject title</span><input type="text" maxlength="150" data-sc="oldTitle" value="${esc(f.oldTitle)}" placeholder="For example, Introduction to Computing"></label>
                <label class="cr-field cr-grow"><span>Counts for</span><select data-sc="subjectId"><option value="">Choose a subject</option>${st.subjects.map((s) =>
                    `<option value="${s.id}"${String(f.subjectId) === String(s.id) ? ' selected' : ''}>${esc(s.curriculum)} · ${esc(s.code)} ${esc(s.title)}</option>`).join('')}</select></label>
            </div>
            <div class="cr-actions"><button type="button" class="btn-accent" data-sc="save">${st.edit ? 'Save changes' : 'Add to the list'}</button>
                ${st.edit ? '<button type="button" class="btn-small" data-sc="cancel">Cancel</button>' : ''}</div>
            ${st.msg ? `<p class="msg ${st.bad ? 'bad' : 'ok'}" role="alert">${esc(st.msg)}</p>` : ''}
            ${st.pairs.length ? `<div class="table-wrap"><table class="sc-table"><thead><tr><th>Old code</th><th>Old title</th><th>Counts for</th><th></th></tr></thead><tbody>${st.pairs.map((p) => `
                <tr><td class="mono">${esc(p.old_code)}</td><td>${esc(p.old_title)}</td>
                    <td><span class="mono">${esc(p.subject.code)}</span> ${esc(p.subject.title)} <span class="dim">${esc(p.subject.curriculum)}</span></td>
                    <td class="sc-acts"><button type="button" class="btn-link" data-sc="edit" data-id="${p.id}">Edit</button>
                        <button type="button" class="btn-link" data-sc="remove" data-id="${p.id}">${st.sure === p.id ? 'Press again to remove' : 'Remove'}</button></td></tr>`).join('')}</tbody></table></div>`
                : '<p class="dim">Nothing in the list yet. Subjects the Registrar or the Dean credits are remembered here too.</p>'}`;
    }

    function pick(id) {
        st.picked = id;
        paintList();
        const host = q('[data-sc-credits]');
        host.innerHTML = '';
        const box = document.createElement('div');
        host.appendChild(box);   // a new box each time, so an earlier student's listeners are gone
        const C = window.CurriculogicCredits;
        C.mount({ api: C.supabaseApi(supabase), studentId: id, container: box, role: role === 'dept' ? 'dept' : undefined,
            onChange: () => { loadPairs().then(paintPairs).catch(() => {}); } });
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

return { mount, findStudents };
}));
