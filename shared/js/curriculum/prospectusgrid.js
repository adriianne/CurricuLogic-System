// prospectusgrid.js — renders a prospectus as the printed curriculum grid.
// Load after config.js and before departmentdashboard.js.
//
// Exposes window.ProspectusGrid.render(supabase, prospectusId, mountEl, statuses, offline)
// and window.ProspectusGrid.mountVersions(supabase, { select, body, title }).
// No Supabase writes. Read-only, so every actor can reuse it — Faculty
// and Student get the same grid with a status map layered on later.
//
// `offline` is optional: { subjects, rules } already in memory (e.g. the
// student dashboard's ?preview fixture). When supplied, render() skips the
// Supabase query entirely and builds the grid from that data instead. Every
// existing caller (Faculty, Department, and the Student dashboard outside
// preview) passes a real supabase client and no `offline` argument, so
// their behaviour is unchanged.

(function () {
'use strict';

const TERMS = { 1: '1st Semester', 2: '2nd Semester', 3: 'Summer' };
const YEARS = { 1: 'I — First Year', 2: 'II — Second Year',
                3: 'III — Third Year', 4: 'IV — Fourth Year' };

const CATEGORIES = [
    ['GE',               'General Education Courses'],
    ['COMMON_COMPUTING', 'Common Computing Courses'],
    ['PROFESSIONAL_IT',  'Professional IT Courses'],
    ['ELECTIVE',         'Programme Electives / Free Electives'],
    ['OTHER',            'Other Courses (PE & NSTP)'],
];

const esc = (s) => String(s ?? '').replace(/[&<>"']/g,
    c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

const slug = (code) => 'pg-' + String(code).replace(/[^A-Za-z0-9]/g, '');

let CUR = 0;
let MOUNT = null;
let STATUS = null;   // Map subject_id -> { state, detail }
let FILTER = 'all';  // the chosen filter chip; only a page that passes statuses.page has chips

/* Status vocabulary, matching what assess() returns. */
const CHIP = {
    passed:   ['ok',      'Passed'],
    enrolled: ['info',    'Taking'],
    eligible: ['open',    'Can take'],
    retake:   ['danger',  'Retake'],
    blocked:  ['locked',  'Locked'],
    /* Student view only: the subject is already part of a request. */
    pending:  ['info',    'In your plan'],
    approved: ['ok',      'Approved'],
    /* Read straight from the record, when the student could not be assessed. */
    failed:   ['locked',  'Failed'],
    dropped:  ['',        'Dropped'],
};

/* The student's own page (statuses.page = { year, notes }): filter chips, a count on each year tab, the year to open on, and
   lines under a subject's title (notes: Map subject_id -> [{ text, bad }]). The staff pages pass none, so theirs do not change. */
const GROUPS = [
    ['passed',   'Passed',       ['passed']],
    ['taking',   'Taking',       ['enrolled']],
    ['plan',     'In your plan', ['pending', 'approved']],
    ['open',     'Can take',     ['eligible']],
    ['retake',   'Retake',       ['retake']],
    ['failed',   'Failed',       ['failed']],
    ['dropped',  'Dropped',      ['dropped']],
    ['locked',   'Locked',       ['blocked']],
];
const groupOf = (id) => GROUPS.find(([, , states]) => states.includes(STATUS?.get(id)?.state))?.[0] ?? '';
const groupAttr = (s) => (STATUS?.page ? ` data-group="${groupOf(s.id)}"` : '');

function noteLines(id) {
    return (STATUS?.page?.notes?.get(id) ?? [])
        .map(n => `<span class="pg-when${n.bad ? ' bad' : ''}">${esc(n.text)}</span>`).join('');
}

/* Counts are of the subjects that sit in a year; the elective lists below only offer choices for those. */
function filterChips(subjects) {
    if (!STATUS?.page) return '';
    const placed = subjects.filter(s => s.year_level != null);
    const chips = GROUPS.map(([key, label]) => [key, label, placed.filter(s => groupOf(s.id) === key).length]).filter(([, , n]) => n > 0);
    if (!chips.some(([key]) => key === FILTER)) FILTER = 'all';
    if (!chips.length) return '';
    return `<div class="rec-filters" role="group" aria-label="Highlight subjects by status">${
        [['all', 'All', placed.length], ...chips].map(([key, label, n]) =>
            `<button type="button" class="rec-chip" data-pg-filter="${key}">${label} <span class="rec-chip-n">${n}</span></button>`).join('')}</div>`;
}

/* Fades the subjects outside the filter, so the curriculum keeps its shape. The tabs then count the matches in each year. */
function applyFilter(key) {
    if (!STATUS?.page) return;
    FILTER = key;
    MOUNT.querySelectorAll('[data-pg-filter]').forEach(b => {
        const on = b.dataset.pgFilter === key;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', String(on));
    });
    MOUNT.querySelectorAll('tr[data-group]').forEach(tr => tr.classList.toggle('pg-dim', key !== 'all' && tr.dataset.group !== key));
    MOUNT.querySelectorAll('.pg-yr').forEach((yr, i) => {
        const rows = [...yr.querySelectorAll('tr[data-group]')];
        const count = (g) => rows.filter(tr => tr.dataset.group === g).length;
        const badge = MOUNT.querySelector(`.pg-tab[data-year="${i}"] .pg-tab-n`);
        if (!badge) return;
        badge.textContent = key === 'all' ? `${count('passed')}/${rows.length}` : String(count(key));
        badge.title = key === 'all' ? 'Subjects passed in this year' : 'Subjects in this year that match the filter';
    });
}


/*  data  */

/* Standing-condition label, shared by the live query branch and the
   offline branch below — hoisted out of load() so both can call it. */
function describeStanding(pos) {
    const y = Math.floor(pos / 10);
    const t = pos % 10;
    const ord = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th' }[y] || `${y}th`;
    const term = { 1: '1st Sem', 2: '2nd Sem', 3: 'Summer' }[t] || '';

    // 41 is "all academic courses" on a 4th-year 2nd-semester subject: printed as ****
    if (t === 2 || (y === 4 && t === 1)) {
        // Year-level — printed notation matches the Remarks legend exactly:
        // y=2 (finish through Year 2) -> **, y=3 (finish through Year 3) -> ***.
        // Previously used y+1, which shifted every tier up by one asterisk
        // (y=2 rendered as ***, y=3 as ****) and produced a mark the legend
        // never defined. See learnings.md for the migration that introduced
        // the Y*10+T position encoding this now matches correctly.
        return { mark: '*'.repeat(y) };
    }
    return { label: `Through ${ord} Yr, ${term}` };
}

/* Builds the { subjects, rules } shape render() expects from a flat
   subjects array and a flat prerequisite-rows array already in memory —
   the same shape the live query branch below produces after its own
   join. Used by the offline (preview) path. */
function buildFromOffline(offline) {
    // An elective type marks a slot even when is_elective was saved false
    // (see shared/js/curriculum/electives.js), so the grid and the engine agree.
    const subjects = (offline.subjects ?? []).map(s =>
        ({ ...s, is_elective: s.is_elective === true || s.elective_type != null }));
    const byId = new Map(subjects.map(s => [s.id, s]));

    const rules = new Map();
    for (const p of (offline.rules ?? [])) {
        const subject = byId.get(p.subject_id);
        if (!subject) continue;   // rule for another version
        if (!rules.has(p.subject_id)) rules.set(p.subject_id, []);

        if (p.requirement_type === 'standing') {
            // Every subject from 2nd year onward carries a "standing" row
            // as its normal sequencing gate (e.g. every 2nd-year-1st-sem
            // subject requires "finished Year 1") -- that is inference-engine
            // bookkeeping, not something the printed prospectus ever footnotes:
            // it's obviously true for anyone who reached that year, so the
            // official document leaves 1st- and 2nd-year subjects unmarked
            // and only starts printing the **/*** standing footnote at 3rd
            // year, where a student could plausibly be behind. Confirmed with
            // Kin 2026-09-28 against the real prospectus (see learnings.md).
            // An elective-list course (no year) is not part of the normal sequence, so its mark is printed too.
            // A 2nd-year rule that asks for MORE than "finished Year 1" is printed too: a 2-year programme's Internship and
            // Capstone need the 1st semester of 2nd year, which the document writes as "finish 1st year to 2nd year" (**).
            const pos = Number(p.threshold_value) || 0;
            const beyondGate = Number(subject.year_level) === 2 && pos > 12;
            if (subject.year_level == null || Number(subject.year_level) >= 3 || beyondGate) {
                rules.get(p.subject_id).push(
                    beyondGate && pos === 21 && Number(subject.term) === 2 ? { mark: '**' } : describeStanding(pos)
                );
            }
        } else {
            rules.get(p.subject_id).push({
                code: byId.get(p.prerequisite_subject_id)?.code ?? null,
                title: byId.get(p.prerequisite_subject_id)?.title ?? ''
            });
        }
    }

    return { subjects, rules };
}

async function load(supabase, prospectusId) {
    const [subs, pres] = await Promise.all([
        supabase.from('subject')
            .select('id, code, title, units, lec_units, lab_units, year_level, term, is_elective, elective_type, category')
            .eq('prospectus_id', prospectusId)
            /* Retired subjects keep their row so existing academic records
               still resolve, but they are no longer part of the curriculum
               and must not appear in it. */
            .eq('is_active', true)
            .order('year_level').order('term').order('code'),
        supabase.from('prerequisite')
            .select('subject_id, prerequisite_subject_id, requirement_type, rule_type, rule_group, threshold_value'),
    ]);

    if (subs.error) throw new Error(subs.error.message);
    if (pres.error) throw new Error(pres.error.message);

    return buildFromOffline({ subjects: subs.data, rules: pres.data });
}


/*  rendering  */

function statusCell(subject) {
    const st = STATUS?.get(subject.id);
    if (!st) return '<td class="pg-st"></td>';

    // A credited subject counts as passed everywhere; only its label says where it came from.
    const [cls, label] = st.credited && st.state === 'passed' ? ['ok', 'Credited'] : (CHIP[st.state] ?? ['', st.state]);
    const why = st.detail ? ` title="${esc(st.detail)}"` : '';

    // Not taken yet (can take, locked, retake): said in words too, so taken and not taken are told apart without the colour.
    const notTaken = ['eligible', 'blocked', 'retake'].includes(st.state) ? '<small class="pg-nt">Not taken yet</small>' : '';
    return `<td class="pg-st"><span class="pg-chip ${cls}"${why}>${label}</span>${notTaken}</td>`;
}

/* The Grade column. Present only when the page supplies grades (statuses.showGrade),
   so the Student and Department views are unchanged. */
function gradeCell(subject) {
    const st = STATUS?.get(subject.id);
    if (!st || !st.grade) return '<td class="pg-gr"></td>';
    const tone = st.gradeTone ? ` ${esc(st.gradeTone)}` : '';
    const why = st.gradeTitle ? ` title="${esc(st.gradeTitle)}"` : '';
    return `<td class="pg-gr${tone}"${why}>${esc(st.grade)}</td>`;
}

/* Units passed out of the curriculum's units, above the year tabs: in the Grade view, and on the student's own page, which passes
   its own totals (statuses.progress = { earned, total, credited }) so the bar agrees with the student's Profile. */
function progressLine(subjects) {
    const own = STATUS?.progress;
    if (!STATUS?.showGrade && !own) return '';
    const placed = subjects.filter(s => s.term != null);
    const total  = own ? own.total : placed.reduce((a, s) => a + Number(s.units || 0), 0);
    const earned = own ? own.earned : placed.filter(s => STATUS.get(s.id)?.state === 'passed')
                         .reduce((a, s) => a + Number(s.units || 0), 0);
    const pct = total > 0 ? Math.min(100, Math.round((earned / total) * 100)) : 0;
    return `<div class="pg-progress">
        <div class="pg-progress-text"><span><strong>${earned}</strong> of ${total} units passed${own?.credited ? ` · ${own.credited} credited` : ''}</span>
            <span class="pg-progress-pct">${pct}%</span></div>
        <div class="unit-meter" role="img" aria-label="${earned} of ${total} units passed">
            <div class="unit-meter-fill is-planned" style="width:${pct}%"></div>
        </div>
    </div>`;
}

function preCell(subject, rules) {
    /* The bullet belongs to the eight placeholder slots that sit in a
       semester and mean "choose one from the catalogue". Catalogue courses
       themselves have real prerequisite chains — ELPHP2 requires ELPHP1 —
       and testing is_elective alone painted the marker over all of them. */
    if (subject.is_elective && subject.year_level != null) {
        const m = subject.elective_type === 'FREE' ? '●●' : '●';
        return `<span class="pg-mark">${m}</span>`;
    }

    const list = rules.get(subject.id) || [];
    if (!list.length) return '<span class="no">—</span>';

    return list.map(r => {
        if (r.mark)  return `<span class="pg-mark">${r.mark}</span>`;
        if (r.label) return `<span class="pg-standing">${esc(r.label)}</span>`;
        if (!r.code) return '<span class="no">?</span>';   // dangling rule
        // Hover or focus shows the subject's name; on a phone the first tap shows it and the second tap goes to the subject.
        return r.title
            ? `<span class="lk" tabindex="0" role="link" data-jump="${esc(r.code)}" data-name="${esc(r.title)}" aria-label="${esc(r.code)}, ${esc(r.title)}">${esc(r.code)}</span>`
            : `<span class="lk" tabindex="0" role="link" data-jump="${esc(r.code)}">${esc(r.code)}</span>`;
    }).join(', ');
}

function panel(label, rows, rules, showSplit) {
    const total = rows.reduce((a, s) => a + Number(s.units || 0), 0);

    const body = rows.map(s => {
        const lec = Number(s.lec_units ?? 0);
        const lab = Number(s.lab_units ?? 0);
        const st = STATUS?.get(s.id);
        const cls = [s.is_elective ? 'pg-slot' : '', st ? 'is-' + st.state : '', st?.credited && st.state === 'passed' ? 'is-credited' : ''].join(' ').trim();

        // A placeholder elective slot (a real subject has not been chosen
        // yet) gets a clear instruction instead of a blank or generic
        // title, and a link scrolling to the actual catalogue the student
        // picks from. This does not enforce the choice -- the engine has
        // no concept of "this slot is filled" -- it only tells the
        // student honestly that a choice exists and where to make it.
        const isFreeSlot = s.is_elective && s.elective_type === 'FREE';
        const catalogueId = 'pg-catalogue-' + (isFreeSlot ? 'freeelectivecourses' : 'itelectivecourses');
        // A slot the student has already filled names the subject that filled it.
        const filledBy = s.is_elective ? STATUS?.get(s.id)?.filledBy : null;
        const titleCell = filledBy
            ? `${esc(filledBy.code)} — ${esc(filledBy.title)}`
            : s.is_elective
                ? `<span class="pg-slot-hint" data-jump-catalogue="${catalogueId}">`
                  + `Choose 1 — see ${isFreeSlot ? 'Free' : 'IT'} Elective Courses</span>`
                : esc(s.title);

        return `<tr class="${cls}" id="${slug(s.code)}"${groupAttr(s)}>
            <td class="pg-code">${esc(s.code)}</td>
            <td>${titleCell}${noteLines(s.id)}</td>
            ${showSplit ? `<td class="n pg-u">${lec || ''}</td>
                           <td class="n pg-u">${lab || ''}</td>` : ''}
            <td class="n pg-u t">${Number(s.units)}</td>
            <td class="pg-pre">${preCell(s, rules)}</td>
            ${STATUS ? statusCell(s) : ''}${STATUS?.showGrade ? gradeCell(s) : ''}
        </tr>`;
    }).join('');

    return `<div class="pg-panel">
        <div class="pg-panel-head">
            <h3>${esc(label)}</h3>
            <span class="pg-note">${rows.length} subject${rows.length === 1 ? '' : 's'}${
                STATUS?.showGrade
                    ? ` · ${rows.filter(r => STATUS.get(r.id)?.state === 'passed').length} passed`
                    : ''}</span>
        </div>
        <table>
            <thead><tr>
                <th>Code</th><th>Descriptive Title</th>
                ${showSplit ? '<th class="n">Lec</th><th class="n">Lab</th>' : ''}
                <th class="n">${showSplit ? 'Tot' : 'Units'}</th>
                <th>Prerequisite</th>
                ${STATUS ? '<th>Status</th>' : ''}${STATUS?.showGrade ? '<th class="pg-gr-h">Grade</th>' : ''}</tr></thead>
            <tbody>${body}</tbody>
        </table>
        <div class="pg-foot"><span class="k">Total</span><span class="v">${total} units</span></div>
    </div>`;
}

function summary(all) {
    /* Only scheduled subjects count toward the programme total. Catalogue
       electives have no term — a student picks four to fill the eight
       elective slots, and those slots already carry the 24 units. Summing
       the catalogue as well would report 257 instead of 176. */
    const subjects = all.filter(s => s.term != null);

    const totals = new Map();
    let uncategorised = 0;

    for (const s of subjects) {
        if (!s.category) { uncategorised++; continue; }
        totals.set(s.category, (totals.get(s.category) || 0) + Number(s.units || 0));
    }

    if (uncategorised === subjects.length) {
        return `<div class="pg-empty">
            Subjects are not yet grouped into categories, so the summary
            cannot be totalled. Set <code>subject.category</code> to see it.
        </div>`;
    }

    const grand = subjects.reduce((a, s) => a + Number(s.units || 0), 0);

    return CATEGORIES.map(([key, label]) =>
        `<div class="pg-row"><span>${label}</span>
         <span class="v">${totals.get(key) ?? 0} units</span></div>`).join('')
        + `<div class="pg-row tot"><span>TOTAL</span>
           <span class="v">${grand} units</span></div>`
        + (uncategorised ? `<div class="pg-empty">${uncategorised} subject${
            uncategorised === 1 ? '' : 's'} not yet categorised.</div>` : '');
}

function electivePanel(label, note, rows, rules) {
    if (!rows.length) {
        const emptyId = 'pg-catalogue-' + label.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
        return `<div class="pg-panel" id="${emptyId}">
            <div class="pg-panel-head"><h3>${esc(label)}</h3></div>
            <div class="pg-empty">
                The elective catalogue has not been encoded yet.
            </div>
        </div>`;
    }

    const body = rows.map(s => `<tr id="${slug(s.code)}"${groupAttr(s)}>
        <td class="pg-code">${esc(s.code)}</td>
        <td>${esc(s.title)}${noteLines(s.id)}</td>
        <td class="n pg-u t">${Number(s.units)}</td>
        <td class="pg-pre">${preCell(s, rules)}</td>
        ${STATUS ? statusCell(s) : ''}${STATUS?.showGrade ? gradeCell(s) : ''}
    </tr>`).join('');

    const panelId = 'pg-catalogue-' + label.replace(/[^A-Za-z0-9]/g, '').toLowerCase();

    return `<div class="pg-panel" id="${panelId}">
        <div class="pg-panel-head">
            <h3>${esc(label)}</h3><span class="pg-note">${esc(note)}</span>
        </div>
        <table>
            <thead><tr><th>Code</th><th>Descriptive Title</th>
            <th class="n">Units</th><th>Prerequisite</th>
            ${STATUS ? '<th>Status</th>' : ''}${STATUS?.showGrade ? '<th class="pg-gr-h">Grade</th>' : ''}</tr></thead>
            <tbody>${body}</tbody>
        </table>
    </div>`;
}


/*  stage  */

function sizeStage() {
    const stage = MOUNT?.querySelector('.pg-stage');
    const cur   = MOUNT?.querySelector('#pg-y' + CUR);
    if (stage && cur) stage.style.height = cur.offsetHeight + 'px';
}

function show(i) {
    if (i === CUR) return;
    const back = i < CUR;
    CUR = i;

    MOUNT.querySelectorAll('.pg-tab').forEach((t, j) => t.classList.toggle('on', j === i));
    MOUNT.querySelectorAll('.pg-yr').forEach((y, j) => {
        y.className = 'pg-yr ' + (j === i ? 'on' : 'off ' + (j < i ? 'l' : 'r'));
    });

    sizeStage();
}

function jump(code) {
    const el = MOUNT.querySelector('#' + slug(code));
    if (!el) return;

    const yr = el.closest('.pg-yr');
    if (yr) {
        const idx = [...MOUNT.querySelectorAll('.pg-yr')].indexOf(yr);
        if (idx >= 0) show(idx);
    }

    setTimeout(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.style.transition = 'background .3s';
        el.style.background = 'var(--accent-soft, #EEF2FF)';
        setTimeout(() => { el.style.background = ''; }, 1600);
    }, 60);
}


/*  entry point  */

/* Opens the one-page printable curriculum (shared/js/curriculum/curriculumprint.js) in a new window.
   `info` is { program, college, effective }; only the pages that pass it get the Print button. */
/* A degree audit passes the student too: their Grade column is filled from the same statuses the grid shows
   (the grade where there is one, otherwise "Passed" or "Taking"). Without a student, the Grade column stays blank. */
function withGrades(info, subjects, status) {
    if (!info?.student || !status) return info;
    const grades = {};
    for (const s of subjects) {
        const st = status.get(s.id);
        if (!st) continue;
        const text = st.grade ?? ({ passed: 'Passed', enrolled: 'Taking' })[st.state];
        if (text) grades[s.id] = text;
    }
    return { ...info, grades };
}

function printCurriculum(data, info) {
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) {
        alert('The print window was blocked. Allow pop-ups for this site.');
        return;
    }
    w.document.write(window.CurriculumPrint.html(data, info));
    w.document.close();
    w.onload = () => { window.CurriculumPrint.fitPaper(w); w.focus(); w.print(); };
}

async function render(supabase, prospectusId, mountEl, statuses = null, offline = null, print = null) {
    MOUNT = mountEl;
    CUR = 0;
    STATUS = statuses;
    MOUNT.className = 'pros-grid';
    MOUNT.innerHTML = '<div class="pg-empty">Loading curriculum…</div>';

    let data;
    try {
        data = offline ? buildFromOffline(offline) : await load(supabase, prospectusId);
    } catch (err) {
        console.error('[prospectus grid]', err.message);
        MOUNT.innerHTML = `<div class="pg-empty">Could not load the curriculum.</div>`;
        return;
    }

    const { subjects, rules } = data;

    if (!subjects.length) {
        MOUNT.innerHTML = '<div class="pg-empty">This version has no subjects yet.</div>';
        return;
    }

    // Only show the lec/lab split once it means something. Seeded values
    // put every subject at lab 0, and wrong numbers shown confidently are
    // worse than a column that is not there.
    const showSplit = subjects.some(s => Number(s.lab_units) > 0);

    /* Catalogue electives have no year — a student chooses when to take
       them. Without this filter they produce a phantom "Year null" tab
       alongside the four real ones, on every dashboard. They belong in
       the elective panels below the stage. */
    const years = [...new Set(subjects.map(s => s.year_level))]
        .filter(y => y != null)
        .sort((a, b) => a - b);
    CUR = Math.max(0, years.indexOf(Number(STATUS?.page?.year)));

    const tabs = years.map((y, i) =>
        `<button class="pg-tab${i === CUR ? ' on' : ''}" data-year="${i}">
            ${YEARS[y] || 'Year ' + y}${STATUS?.page ? ' <span class="pg-tab-n"></span>' : ''}
         </button>`).join('');

    const stage = years.map((y, i) => {
        const inYear = subjects.filter(s => s.year_level === y);
        const main   = [1, 2].map(t => [t, inYear.filter(s => s.term === t)])
                             .filter(([, rows]) => rows.length);
        const summer = inYear.filter(s => s.term === 3);

        return `<div class="pg-yr ${i === CUR ? 'on' : 'off ' + (i < CUR ? 'l' : 'r')}" id="pg-y${i}">
            <div class="pg-sems">
                ${main.map(([t, rows]) => panel(TERMS[t], rows, rules, showSplit)).join('')}
            </div>
            ${summer.length
                ? `<div class="pg-summer">${panel(TERMS[3], summer, rules, showSplit)}</div>`
                : ''}
        </div>`;
    }).join('');

    // The catalogue lives in elective_group_member once encoded. Until
    // then these render an empty state rather than a blank table.
    /* Catalogue entries are the ones with no year — options a student
       picks, as against the placeholder slots that sit in a semester and
       carry the 24 elective units.

       Split on elective_type rather than the code prefix. The convention
       was wrong on this very curriculum: the free elective slots are coded
       IT-FRE_____, which starts with IT-, so prefix matching filed all
       four of them as IT electives with nothing to flag it. */
    const cat   = subjects.filter(s => s.year_level == null);
    const frEl  = cat.filter(s => s.elective_type === 'FREE');
    const itEl  = cat.filter(s => s.elective_type !== 'FREE');

    /* Elective boxes are shown only for programmes that have them: either
       catalogue entries, or placeholder slots sitting in a semester. A
       programme with neither (e.g. Criminology) gets no box and no legend
       line. The "Choose N · U units" note is read from the slots rather
       than fixed at the BSIT figure. */
    const slots   = subjects.filter(s => s.year_level != null && s.is_elective);
    const frSlots = slots.filter(s => s.elective_type === 'FREE');
    const itSlots = slots.filter(s => s.elective_type !== 'FREE');
    const hasIt   = itEl.length > 0 || itSlots.length > 0;
    const hasFree = frEl.length > 0 || frSlots.length > 0;

    const WORDS = ['none', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
    const slotNote = (list) => {
        if (!list.length) return '';
        const units = list.reduce((sum, s) => sum + Number(s.units || 0), 0);
        return `Choose ${WORDS[list.length] ?? list.length} · ${units} units`;
    };

    const panels = [
        hasIt   ? electivePanel('Programme Elective Courses', slotNote(itSlots), itEl, rules) : '',
        hasFree ? electivePanel('Free Elective Courses', slotNote(frSlots), frEl, rules) : '',
    ].join('');

    // Only the remarks some subject actually carries.
    const used = new Set([...rules.values()].flat().map(r => r.mark).filter(Boolean));
    const legendRows = [
        ...[['**', 'Must finish all 1st year to 2nd year courses'], ['***', 'Must finish all 1st year to 3rd year courses'],
            ['****', 'Must finish all academic courses']].filter(([m]) => used.has(m)),
        ...(hasIt ? [['●', 'Choose from the programme elective courses']] : []),
        ...(hasFree ? [['●●', 'Choose from the free elective courses']] : []),
    ].map(([m, t]) => `<div><span class="m">${m}</span><span class="t">${t}</span></div>`).join('');

    const canPrint = !!print && !!window.CurriculumPrint;

    MOUNT.innerHTML = `
        ${canPrint ? `<div class="pg-printbar" style="display:flex;justify-content:flex-end;margin-bottom:8px;">
            <button type="button" class="btn-small" data-print-curriculum>${esc(print.label ?? 'Print curriculum (1 page)')}</button>
        </div>` : ''}
        ${progressLine(subjects)}${filterChips(subjects)}
        <div class="pg-tabs">${tabs}</div>
        <div class="pg-stage">${stage}</div>

        ${panels ? `<div class="pg-pair">${panels}</div>` : ''}

        <div class="pg-pair">
            ${STATUS?.page && !subjects.some(s => s.term != null && s.category) ? '' : `<div class="pg-panel">
                <div class="pg-panel-head"><h3>Summary of Courses</h3></div>
                ${summary(subjects)}
            </div>`}
            ${legendRows ? `<div class="pg-panel">
                <div class="pg-panel-head"><h3>Remarks</h3></div>
                <div class="pg-legend">${legendRows}</div>
            </div>` : ''}
        </div>`;

    // Bound to the button itself, not the mount: the mount's own listener below is added on every render.
    MOUNT.querySelector('[data-print-curriculum]')
        ?.addEventListener('click', () => printCurriculum({ subjects, rules }, withGrades(print, subjects, statuses)));

    /* The name of a prerequisite floats above the page, so the table's own scrolling cannot cut it off. */
    let TIP = null;
    const hideTip = () => { TIP?.remove(); TIP = null; MOUNT.querySelectorAll('.lk.tip').forEach((x) => x.classList.remove('tip')); };
    const showTip = (lk) => {
        hideTip();
        TIP = document.createElement('div'); TIP.className = 'pg-tip'; TIP.setAttribute('role', 'tooltip'); TIP.textContent = lk.dataset.name;
        document.body.appendChild(TIP);
        const r = lk.getBoundingClientRect(), w = TIP.offsetWidth, h = TIP.offsetHeight;
        TIP.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
        TIP.style.top = (r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8) + 'px';
    };
    MOUNT.addEventListener('mouseover', (e) => { const lk = e.target.closest?.('.lk[data-name]'); if (lk) showTip(lk); });
    MOUNT.addEventListener('mouseout', (e) => { if (e.target.closest?.('.lk[data-name]') && !MOUNT.querySelector('.lk.tip')) hideTip(); });
    MOUNT.addEventListener('focusin', (e) => { const lk = e.target.closest?.('.lk[data-name]'); if (lk) showTip(lk); });
    MOUNT.addEventListener('focusout', () => { if (!MOUNT.querySelector('.lk.tip')) hideTip(); });
    window.addEventListener('scroll', hideTip, { passive: true, capture: true });

    MOUNT.addEventListener('keydown', (e) => {
        const lk = e.target.closest?.('.lk[data-jump]');
        if (lk && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); lk.click(); }
    });

    MOUNT.addEventListener('click', (e) => {
        const tab = e.target.closest('.pg-tab');
        if (tab) return show(Number(tab.dataset.year));

        const chip = e.target.closest('[data-pg-filter]');
        if (chip) {
            applyFilter(chip.dataset.pgFilter);
            // Nothing to see in the open year: go to the first year that has a match.
            const has = [...MOUNT.querySelectorAll('.pg-yr')].map(y => !!y.querySelector('tr[data-group]:not(.pg-dim)'));
            if (!has[CUR] && has.includes(true)) show(has.indexOf(true));
            return;
        }

        const lk = e.target.closest('[data-jump]');
        if (!lk) hideTip();
        if (lk) {
            if (lk.dataset.name && !lk.classList.contains('tip') && window.matchMedia?.('(hover: none)').matches) { showTip(lk); lk.classList.add('tip'); return; }
            hideTip();
            return jump(lk.dataset.jump);
        }

        const catLink = e.target.closest('[data-jump-catalogue]');
        if (catLink) {
            const target = document.getElementById(catLink.dataset.jumpCatalogue);
            if (target) {
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                target.style.transition = 'background .3s';
                target.style.background = 'var(--accent-soft, #EEF2FF)';
                setTimeout(() => { target.style.background = ''; }, 1600);
            }
        }
    });

    applyFilter(FILTER);
    sizeStage();
    window.addEventListener('resize', sizeStage);
    return subjects;      // what was drawn, so the page can tell which records have no row here
}

/* ---- the curriculum-year picker (chips) ---- */

const MAX_CHIPS = 5;   // more versions than this fall back to the dropdown

/* Versions of ONE programme (programId a number), or every version the person can read (null). A Faculty member or
   Registrar who covers several programmes picks one in the header; this is how the Prospectus tab follows. */
function versionsForScope(versions, programId) {
    if (programId == null) return versions;
    return versions.filter(v => Number(v.program_id) === Number(programId));
}

/* More than one programme in the list: each version then needs its programme code, or two "2023 · Active" look alike. */
function spansProgrammes(versions) {
    return new Set(versions.map(v => v.program_id)).size > 1;
}

const programmeCode = (v) => window.CurriculogicPrograms?.codeOf?.(v.program_id, '') || '';

const yearText = (v) => `${v.academic_year}\u2013${v.academic_year + 1}`;

/* "Active curriculum · published 12 Aug 2024 · 54 subjects · 176 units" */
function versionMeta(v, stats) {
    const parts = [v.is_active ? 'Active curriculum' : 'Older version'];
    if (v.published_at) {
        const d = new Date(v.published_at);
        if (!Number.isNaN(d.getTime())) {
            parts.push('published ' + d.toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric' }));
        }
    }
    if (stats) {
        parts.push(`${stats.subjects} subject${stats.subjects === 1 ? '' : 's'}`);
        parts.push(`${stats.units} units`);
    }
    if (v.cmo) parts.push(`Based on ${v.cmo}`);
    return parts.join(' \u00b7 ');
}

/* Subjects and units per version, from flat subject rows. Counts what the
   printed curriculum counts: active subjects placed in a semester. */
function versionStats(rows) {
    const out = new Map();
    for (const s of rows ?? []) {
        if (s.is_active === false || s.term == null) continue;
        const e = out.get(s.prospectus_id) ?? { subjects: 0, units: 0 };
        e.subjects += 1;
        e.units += Number(s.units || 0);
        out.set(s.prospectus_id, e);
    }
    return out;
}

function chipsHtml(versions, selectedId, showCode) {
    return versions.map(v => {
        const on = v.id === selectedId;
        const code = showCode ? programmeCode(v) : '';
        return `<button type="button" class="pv-chip${on ? ' on' : ''}" role="radio"
                aria-checked="${on}" tabindex="${on ? 0 : -1}" data-version="${v.id}">
            ${code ? `<span class="pv-prog">${esc(code)}</span>` : ''}
            <span class="pv-year">${esc(yearText(v))}</span>
            ${v.is_active ? '<span class="pv-tag"><span class="pv-dot" aria-hidden="true"></span>Active</span>' : ''}
        </button>`;
    }).join('');
}

/* A read-only browser of a programme's curriculum versions, for the roles that
   guide students but do not author the curriculum (faculty, Registrar).

   It lists every PUBLISHED version the signed-in role may read: the active one
   and the older ones that were published before it. Students are often still on
   an older curriculum, so an adviser needs those to advise them. A draft (never
   published) is the department's work in progress and is not even requested.

     await ProspectusGrid.mountVersions(supabase, {
         select,   // <select> for the curriculum year
         body,     // where the grid is drawn
         title,    // optional: an element that names the programme
     });

   Safe to call every time the page is opened: the list is built once, and the
   grid is drawn again. */
const mounted = new Map();   // select element -> { programId, cleanup }

async function mountVersions(supabase, { select, body, title, programId = null }) {
    if (!select || !body) return;
    const empty = (heading, text = '') => {
        body.innerHTML = `<div class="empty"><h3>${heading}</h3>${text ? `<p>${text}</p>` : ''}</div>`;
    };

    if (!supabase) return empty('Preview mode', 'The curriculum is not loaded in preview.');

    // A new programme choice rebuilds the picker from scratch; the same choice leaves it as it is.
    const scope = programId == null ? null : Number(programId);
    const already = mounted.get(select);
    if (already && already.programId !== scope) { already.cleanup(); mounted.delete(select); }

    if (!mounted.has(select)) {
        const { data, error } = await supabase
            .from('prospectus')
            .select('id, academic_year, is_active, published_at, program_id')
            .or('is_active.eq.true,published_at.not.is.null')
            .order('academic_year', { ascending: false });

        if (error) {
            console.warn('prospectus versions failed:', error.message);
            return empty('Could not load the curriculum versions');
        }

        const everything = data ?? [];
        const versions = versionsForScope(everything, scope);
        if (!versions.length) {
            if (scope != null && everything.length) {
                if (title) title.textContent = window.CurriculogicPrograms?.nameOf(scope, 'Prospectus') ?? 'Prospectus';
                return empty('No curriculum published for this programme', 'The department has not published a prospectus for it yet.');
            }
            return empty('No curriculum published', 'The department has not published a prospectus yet.');
        }
        const showCode = scope == null && spansProgrammes(versions);

        const label = (v) => `${showCode && programmeCode(v) ? programmeCode(v) + ' \u00b7 ' : ''}${yearText(v)} \u00b7 ${v.is_active ? 'Active' : 'Older version'}`;
        select.innerHTML = versions.map(v => `<option value="${v.id}">${label(v)}</option>`).join('');
        select.value = String((versions.find(v => v.is_active) ?? versions[0]).id);

        // How big each version is, for the line under the picker. Best effort:
        // without it the line simply leaves the counts out.
        let stats = new Map();
        const sub = await supabase.from('subject')
            .select('prospectus_id, units, term, is_active')
            .in('prospectus_id', versions.map(v => v.id));
        if (!sub.error) stats = versionStats(sub.data);

        // The CMO each version is based on (db/160). Read on its own, so the page still works where the column is not there.
        const orders = await supabase.from('prospectus').select('id, cmo').in('id', versions.map(v => v.id));
        if (!orders.error) for (const o of orders.data ?? []) { const v = versions.find(x => x.id === o.id); if (v) v.cmo = o.cmo; }

        // The programme name as each curriculum prints it (db/161), read on its own for the same reason.
        const names = await supabase.from('prospectus').select('id, program_title').in('id', versions.map(v => v.id));
        if (!names.error) for (const o of names.data ?? []) { const v = versions.find(x => x.id === o.id); if (v) v.program_title = o.program_title; }
        const ownTitle = title?.textContent;

        const meta = document.createElement('p');
        meta.className = 'pv-meta';
        body.insertAdjacentElement('beforebegin', meta);
        const paintMeta = () => {
            const v = versions.find(x => x.id === Number(select.value));
            meta.textContent = v ? versionMeta(v, stats.get(v.id)) : '';
            if (title) title.textContent = v?.program_title || ownTitle;
        };

        // Chips for a handful of versions, one click each; the dropdown stays
        // (and is shown) when there are too many to lay out.
        let chips = null;
        if (versions.length <= MAX_CHIPS) {
            chips = document.createElement('div');
            chips.className = 'pv-chips';
            chips.setAttribute('role', 'radiogroup');
            chips.setAttribute('aria-label', 'Curriculum year');
            select.insertAdjacentElement('afterend', chips);
            select.hidden = true;
            for (const l of select.labels ?? []) l.hidden = true;
        }
        const paintChips = () => {
            if (chips) chips.innerHTML = chipsHtml(versions, Number(select.value), showCode);
        };

        const paintTitle = () => {
            if (!title) return;
            const v = versions.find(x => x.id === Number(select.value));
            title.textContent = v
                ? (window.CurriculogicPrograms?.nameOf(v.program_id, 'Prospectus') ?? 'Prospectus')
                : 'Prospectus';
        };

        // onchange, not addEventListener: nothing stacks if this is ever re-run.
        select.onchange = () => {
            paintTitle();
            paintMeta();
            paintChips();
            return render(supabase, Number(select.value), body);
        };
        if (chips) {
            const choose = (id) => {
                if (String(id) === select.value) return;
                select.value = String(id);
                select.onchange();
            };
            chips.addEventListener('click', (e) => {
                const b = e.target.closest('[data-version]');
                if (b) choose(b.dataset.version);
            });
            // Arrow keys move through the years, like a radio group.
            chips.addEventListener('keydown', (e) => {
                if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
                const ids = versions.map(v => String(v.id));
                const at = ids.indexOf(select.value);
                const step = (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1;
                const next = ids[(at + step + ids.length) % ids.length];
                e.preventDefault();
                choose(next);
                chips.querySelector('[aria-checked="true"]')?.focus();
            });
        }
        paintTitle();
        paintMeta();
        paintChips();
        mounted.set(select, {
            programId: scope,
            cleanup() {
                meta.remove();
                if (chips) chips.remove();
                select.hidden = false;
                for (const l of select.labels ?? []) l.hidden = false;
                select.onchange = null;
                select.innerHTML = '';   // never leave the previous programme's versions behind
            },
        });
    }

    await render(supabase, Number(select.value), body);
}

window.ProspectusGrid = { render, mountVersions, versionsForScope, spansProgrammes, versionMeta, versionStats, chipsHtml, panelHtml: (label, rows, rules, showSplit, statuses) => { STATUS = statuses; return panel(label, rows, rules, showSplit); }, progressHtml: (subjects, statuses) => { STATUS = statuses; return progressLine(subjects); } };

})();