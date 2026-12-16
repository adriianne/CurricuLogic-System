// The Dean's "Curriculum" card on a student's page (db/165): choose another curriculum year, see what carries over, confirm, change.
//   CurriculogicCurriculumChange.mount({ supabase, studentId, container, onChanged })
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CurriculogicCurriculumChange = api;
})(typeof self !== 'undefined' ? self : this, function () {

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const years = (y) => `${y}–${Number(y) + 1}`;
// the database still says "curriculum"; this page calls it a prospectus
const plain = (t) => String(t ?? '').replace(/curriculum/g, 'prospectus').replace(/Curriculum/g, 'Prospectus');
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* What the change does to the student's grades, in one sentence. */
function summary(t) {
    if (!t) return 'Next: choose the prospectus year.';
    const moved = `${many(t.carried, 'graded subject')} will carry over`;
    const left = t.left_behind ? `; ${many(t.left_behind, 'graded subject')} ${t.left_behind === 1 ? 'is' : 'are'} not in that prospectus and will not count while the student is on it` : '';
    return `${moved}${left}.`;
}

async function mount({ supabase, studentId, container, onChanged }) {
    const st = { rows: [], pick: null, sure: false, msg: '', bad: false, busy: false };
    const load = async () => {
        const { data, error } = await supabase.rpc('dean_curriculum_targets', { p_student: studentId });
        if (error) throw new Error(error.message);
        st.rows = data ?? [];
    };

    function paint() {
        const now = st.rows.find((r) => r.is_current);
        const others = st.rows.filter((r) => !r.is_current);
        const t = others.find((r) => String(r.prospectus_id) === String(st.pick));
        container.innerHTML = `
            <div class="cc-row">
                <div class="cc-box"><span class="cc-label">Now on</span><b class="cc-now">${now ? years(now.academic_year) : 'No prospectus of their own'}</b></div>
                ${others.length ? `
                <span class="cc-arrow" aria-hidden="true"><i class="fa-solid fa-arrow-right"></i></span>
                <label class="cc-box cc-grow"><span class="cc-label">Move to</span><select data-cc="pick"${st.busy ? ' disabled' : ''}><option value="">Choose a prospectus year</option>${others.map((r) =>
                    `<option value="${r.prospectus_id}"${String(r.prospectus_id) === String(st.pick) ? ' selected' : ''}>${years(r.academic_year)}${r.is_active ? ' (default)' : ''}</option>`).join('')}</select></label>
                <button type="button" class="btn-accent" data-cc="go"${t && !st.busy ? '' : ' disabled'}>${st.sure ? 'Press again to change' : 'Change prospectus'}</button>` : ''}
            </div>
            ${others.length
                ? `<p class="cc-hint${t && t.left_behind ? ' warn' : ''}" role="status"><i class="fa-solid ${t && t.left_behind ? 'fa-triangle-exclamation' : 'fa-circle-info'}" aria-hidden="true"></i> ${esc(summary(t))}</p>`
                : '<p class="cc-hint"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> There is no other published prospectus to move to. Publish one under Prospectus first.</p>'}
            ${st.msg ? `<p class="msg ${st.bad ? 'error' : 'success'}" role="alert">${esc(st.msg)}</p>` : ''}`;
    }

    // assigned, not added: opening another student must not stack listeners
    container.onchange = (e) => {
        if (e.target.dataset?.cc !== 'pick') return;
        st.pick = e.target.value || null; st.sure = false; st.msg = ''; paint();
    };
    container.onclick = async (e) => {
        if (!e.target.closest?.('[data-cc="go"]') || !st.pick || st.busy) return;
        if (!st.sure) { st.sure = true; return paint(); }
        st.busy = true; st.sure = false; paint();
        try {
            const { data, error } = await supabase.rpc('dean_change_curriculum', { p_student: studentId, p_prospectus: Number(st.pick) });
            if (error) throw new Error(error.message);
            st.msg = `Changed to ${years(data.year)}. ${many(data.carried, 'graded subject')} carried over. Next: check the student's progress and this term's classes for that prospectus.`;
            st.bad = false; st.pick = null;
            await load();
            st.busy = false; paint();
            onChanged?.();
        } catch (err) {
            st.busy = false; st.msg = plain(err.message); st.bad = true; paint();
        }
    };

    container.innerHTML = '<p class="cc-hint">Loading…</p>';
    try { await load(); paint(); }
    catch (err) { container.innerHTML = `<p class="msg error" role="alert">${esc(plain(err.message))}</p>`; }
}

return { mount, summary };
});
