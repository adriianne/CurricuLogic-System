// The "Year level" card on a student's page, for the Dean and the Registrar (db/167, db/168).
//   CurriculogicYearLevel.mount({ supabase, studentId, container, onChanged })
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.CurriculogicYearLevel = api;
})(typeof self !== 'undefined' ? self : this, function () {

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMES = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const yearText = (n) => (n ? `${NAMES[n] ?? n + 'th'} Year` : 'Not set');

/* The sentence under the card. */
function note(d) {
    if (d.locked) return `Set by hand. Passed subjects give ${yearText(d.computed)}; choose Automatic to follow them again.`;
    if (d.computed !== d.level) return `On this prospectus the passed subjects give ${yearText(d.computed)}. Choose Automatic to use that, or set a level yourself.`;
    return 'Following the passed subjects. A level you choose here stays until it is switched back to Automatic.';
}

function markup(d) {
    const years = Array.from({ length: d.last }, (_, i) => i + 1);
    const differs = d.locked || d.computed !== d.level;
    return `
        <div class="cc-row">
            <div class="cc-box"><span class="cc-label">Now</span><b class="cc-now">${yearText(d.level)}</b></div>
            <span class="cc-arrow" aria-hidden="true"><i class="fa-solid fa-arrow-right"></i></span>
            <label class="cc-box cc-grow"><span class="cc-label">Change to</span><select data-yl="pick">
                <option value="">Choose a year level</option>
                ${years.map((n) => `<option value="${n}">${yearText(n)}</option>`).join('')}
                ${differs ? `<option value="auto">Automatic (${yearText(d.computed)} from passed subjects)</option>` : ''}
            </select></label>
            <button type="button" class="btn-accent" data-yl="save" disabled>Change year level</button>
        </div>
        <p class="cc-hint${differs ? ' warn' : ''}" role="status">${esc(note(d))}</p>`;
}

async function mount({ supabase, studentId, container, onChanged }) {
    const { data, error } = await supabase.rpc('dean_year_level', { p_student: studentId });
    if (error) { container.innerHTML = `<p class="msg error" role="alert">${esc(error.message)}</p>`; return; }
    container.innerHTML = markup(data);
    const pick = container.querySelector('select');
    const save = container.querySelector('button');
    pick.addEventListener('change', () => { save.disabled = !pick.value; });
    save.addEventListener('click', async () => {
        save.disabled = true;
        const { error: bad } = await supabase.rpc('dean_set_year_level', { p_student: studentId, p_level: pick.value === 'auto' ? null : Number(pick.value) });
        if (bad) {
            const line = container.querySelector('[role="status"]');
            line.textContent = bad.message;
            line.classList.add('warn');
            save.disabled = false;
            return;
        }
        onChanged?.();
    });
}

return { mount, markup, note, yearText };
});
