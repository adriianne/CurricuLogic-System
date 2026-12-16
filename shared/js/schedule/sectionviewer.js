// sectionviewer.js
// The Faculty "Schedules" page: every section the Department published for the current term, view only.
//
//   await SectionViewer.mount(el, { client, term: { term, year }, programIds, codeOf })
//
// The database rules already limit a faculty member to the programmes they cover; programIds narrows it to the header switch.

(function (factory) {
    const api = factory(typeof require === 'function' && typeof window === 'undefined' ? require('./scheduleconflicts.js') : null);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.SectionViewer = api;
}(function (conflicts) {
'use strict';

const C = () => conflicts ?? window.ScheduleConflicts;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ORDER = { LEC: 0, LAB: 1, REC: 2 };

/* offerings + subjects (Map id -> { code, title, units, program_id }) -> [{ programId, section, rows: [...] }] */
function group(offerings, subjects, programIds) {
    const want = new Set((programIds ?? []).map(Number));
    const sections = new Map();
    for (const o of offerings ?? []) {
        const s = subjects.get(o.subject_id);
        if (!s || (want.size && !want.has(Number(s.program_id)))) continue;
        const key = s.program_id + '|' + o.section;
        if (!sections.has(key)) sections.set(key, { programId: s.program_id, section: o.section, rows: new Map() });
        const rows = sections.get(key).rows;
        if (!rows.has(o.subject_id)) rows.set(o.subject_id, { code: s.code, title: s.title, units: s.units, meetings: [] });
        rows.get(o.subject_id).meetings.push(o);
    }
    return [...sections.values()]
        .map((g) => ({
            programId: g.programId,
            section: g.section,
            rows: [...g.rows.values()]
                .map((r) => ({ ...r, meetings: r.meetings.sort((a, b) => (ORDER[a.meeting_type] ?? 9) - (ORDER[b.meeting_type] ?? 9)) }))
                .sort((a, b) => a.code.localeCompare(b.code)),
        }))
        .sort((a, b) => String(a.section).localeCompare(String(b.section), undefined, { numeric: true }));
}

/* The search box: subject code, title, EDP code or room. A section stays when any of its subjects match. */
function filter(groups, section, text) {
    const q = String(text ?? '').trim().toLowerCase();
    return groups
        .filter((g) => !section || g.section === section)
        .map((g) => (!q ? g : {
            ...g,
            rows: g.rows.filter((r) => [r.code, r.title, ...r.meetings.flatMap((m) => [m.edp_code, m.room])]
                .some((v) => String(v ?? '').toLowerCase().includes(q))),
        }))
        .filter((g) => g.rows.length);
}

function meetingText(m) {
    const time = m.start_time && m.end_time ? `${C().formatClock(m.start_time)}–${C().formatClock(m.end_time)}` : '';
    return [m.meeting_type === 'LAB' ? 'LAB' : '', m.schedule_days, time].filter(Boolean).join(' ') || 'No time set';
}

function cardsHtml(groups, codeOf) {
    if (!groups.length) return '<div class="empty"><h3>No sections found</h3><p>Try another section or search.</p></div>';
    return groups.map((g) => `
        <section class="card">
            <div class="card-head">
                <span class="card-title">${esc(g.section)}</span>
                <span class="card-note">${esc([codeOf?.(g.programId), `${g.rows.length} subject${g.rows.length === 1 ? '' : 's'}`].filter(Boolean).join(' · '))}</span>
            </div>
            <div class="card-body"><div class="table-wrap"><table class="data-table">
                <thead><tr><th>Subject</th><th>EDP code</th><th>Schedule</th><th>Room</th><th class="num">Units</th><th>Status</th></tr></thead>
                <tbody>${g.rows.map((r) => `
                    <tr>
                        <td><strong class="mono">${esc(r.code)}</strong><span class="row-sub">${esc(r.title)}</span></td>
                        <td class="mono">${r.meetings.map((m) => esc(m.edp_code ?? '—')).join('<br>')}</td>
                        <td>${r.meetings.map((m) => esc(meetingText(m))).join('<br>')}</td>
                        <td>${r.meetings.map((m) => esc(m.room ?? '—')).join('<br>')}</td>
                        <td class="num">${esc(r.units ?? '')}</td>
                        <td>${r.meetings.some((m) => m.is_open === false) ? '<span class="pill bad">Full</span>' : '<span class="pill ok">Open</span>'}</td>
                    </tr>`).join('')}
                </tbody>
            </table></div></div>
        </section>`).join('');
}

/* every row, 1,000 at a time */
async function all(query) {
    const out = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await query().range(from, from + 999);
        if (error) throw error;
        out.push(...data);
        if (data.length < 1000) return out;
    }
}

async function load(client, term) {
    const offerings = await all(() => client.from('subject_offering')
        .select('id, subject_id, section, edp_code, meeting_type, schedule_days, start_time, end_time, room, is_open')
        .eq('academic_year', term.year).eq('term', term.term).order('id'));
    const ids = [...new Set(offerings.map((o) => o.subject_id))];
    const subjects = new Map();
    for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await client.from('subject')
            .select('id, code, title, units, prospectus:prospectus_id (program_id)').in('id', ids.slice(i, i + 200));
        if (error) throw error;
        for (const s of data) subjects.set(s.id, { code: s.code, title: s.title, units: s.units, program_id: s.prospectus?.program_id });
    }
    return { offerings, subjects };
}

let SEQ = 0;
async function mount(el, { client, term, programIds, codeOf }) {
    const seq = ++SEQ;
    if (!term) { el.innerHTML = '<div class="empty"><h3>The current term is not set</h3></div>'; return; }
    el.innerHTML = '<div class="empty"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><h3>Loading</h3></div>';
    let data;
    try {
        data = await load(client, term);
    } catch (e) {
        console.warn('schedules could not be read:', e.message);
        if (seq === SEQ) el.innerHTML = '<div class="empty"><h3>Could not load the schedules</h3><p>Check the connection and open this page again.</p></div>';
        return;
    }
    if (seq !== SEQ) return;
    const groups = group(data.offerings, data.subjects, programIds);
    if (!groups.length) { el.innerHTML = '<div class="empty"><h3>No schedule published yet</h3><p>Sections appear here once the Department uploads them for this term.</p></div>'; return; }

    const names = [...new Set(groups.map((g) => g.section))];
    el.innerHTML = `
        <div class="toolbar">
            <select data-sl-section aria-label="Section"><option value="">All sections (${names.length})</option>${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select>
            <div class="search-wrap">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <input type="search" data-sl-search placeholder="Search subject, EDP code or room" aria-label="Search the schedules" maxlength="100" autocomplete="off">
            </div>
        </div>
        <div data-sl-cards></div>`;
    const draw = () => {
        el.querySelector('[data-sl-cards]').innerHTML = cardsHtml(filter(groups,
            el.querySelector('[data-sl-section]').value, el.querySelector('[data-sl-search]').value), codeOf);
    };
    el.querySelector('[data-sl-section]').onchange = draw;
    el.querySelector('[data-sl-search]').oninput = draw;
    draw();
}

return { group, filter, meetingText, cardsHtml, load, mount };
}));
