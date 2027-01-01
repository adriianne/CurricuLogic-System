// torscan.js
//
// "Scan a transcript" on the Dean's crediting panel: photos or a PDF of a Transcript of Records are read by AI (the server
// function analyze-tor), sorted into what can be credited, what needs a look and what cannot, and the Dean approves or
// rejects each subject. Nothing is saved until the Dean confirms.
//
//   const ui = CurriculogicTorScan.mount({ host, subjects, student, readTor, suggest, save, onClose });
//     subjects()  -> [{ id, code, title, units, lec_units, lab_units }]   what is left in the student's curriculum
//     student()   -> { first_name, last_name }                           to notice another person's transcript
//     readTor({ files: [{ data, mimeType }], subjects }) -> { school, studentName, scale, lines, leftOut }
//     suggest(code, title) -> matches of suggest_credit_matches (db/150)
//     files, school, reason                                               optional: what was already chosen or typed
//     onSheet(file)                                                       a spreadsheet was chosen here: the upload form takes it
//   ui.started() is true when closing would lose something; ui.refresh() after a subject was credited or taken back outside this panel
//     save({ origin, reason, items }) -> { credited, failed: [{ old_code, message }] }
//
// WHO DECIDES WHAT: the AI reads the page and says what two subjects usually cover. The pass mark, the units, the match strength
// and the sorting are the rules below (assessAll), and a person approves. The strength is words, not a percentage: a number
// would look measured, and it is not. A transcript never says what was taught, so what a subject "covers" is always marked
// as the AI's general description.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./credits.js'), require('../curriculum/subjectgroups.js'));
    else root.CurriculogicTorScan = factory(null, null);
}(typeof self !== 'undefined' ? self : this, function (credits, subjectGroups) {
'use strict';

const C = () => credits ?? globalThis.CurriculogicCredits;
const SG = () => subjectGroups ?? globalThis.CurriculogicSubjectGroups;
const squash = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const unitsText = (n) => (n == null ? 'units not read' : `${n} unit${n === 1 ? '' : 's'}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------------------------------------------------------------------------------------------- the files */

const MAX_FILES = 8;
const MAX_TOTAL_BYTES = 9_500_000;    // the server's own limit is on the same amount (torjudge.mjs)
const LONGEST_SIDE = 2400;            // enough for small print, and a phone photo becomes well under 1 MB
const ACCEPT = 'image/*,.heic,.heif,.avif,.pdf,application/pdf,.csv,.xlsx,.xls';

/* What a file really is, from its first bytes: phones and Windows often leave the type of a HEIC photo empty. */
function sniff(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const text = (from, to) => String.fromCharCode(...b.subarray(from, to));
    if (text(0, 1024).includes('%PDF-')) return 'application/pdf';
    if (b[0] === 0xFF && b[1] === 0xD8) return 'image/jpeg';
    if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png';
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
    if (text(0, 3) === 'GIF') return 'image/gif';
    if (text(0, 2) === 'BM') return 'image/bmp';
    if (text(0, 3) === 'II*' || text(0, 4) === 'MM\0*') return 'image/tiff';     // also the RAW photos of a phone (DNG)
    if (text(4, 8) === 'ftyp') {
        const brands = text(8, 40);
        if (/avif|avis/.test(brands)) return 'image/avif';
        if (/hei[cxms]|hev[cxms]/.test(brands)) return 'image/heic';
        if (/mif1|msf1/.test(brands)) return 'image/heif';
    }
    return '';
}

function toBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(out);
}

/* One chosen file, ready to send: { name, mimeType, bytes, url }. Photos are turned upright, made smaller and saved as JPEG,
   whatever they were; a HEIC photo the browser cannot open is sent as it is, because the AI service reads HEIC itself. */
async function prepare(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniff(bytes);
    const name = squash(file.name) || 'photo';
    const ready = (mimeType, data) => ({ name, mimeType, bytes: data,
        // a browser that cannot open the photo cannot show it either
        url: mimeType === 'image/heic' || mimeType === 'image/heif' ? '' : URL.createObjectURL(new Blob([data], { type: mimeType })) });
    if (type === 'application/pdf') return ready(type, bytes);
    let picture = null;
    try { picture = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* the browser cannot open it */ }
    if (!picture) {
        if (type === 'image/heic' || type === 'image/heif') return ready(type, bytes);
        if (type === 'image/tiff') throw new Error(`${name} is a TIFF or RAW photo, which browsers cannot open. Save it as JPEG or PDF, or take a screenshot of it.`);
        throw new Error(`${name} could not be opened. Use a photo (JPEG, PNG, HEIC, WebP) or a PDF.`);
    }
    const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);      // a see-through PNG would turn black
    g.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    if (!blob) throw new Error(`${name} could not be opened. Try another photo.`);
    return ready('image/jpeg', new Uint8Array(await blob.arrayBuffer()));
}

/* ---------------------------------------------------------------------------------------------- the rules */

const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6' };
const words = (t) => squash(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').split(' ')
    .filter((w) => w && !['and', 'of', 'the', 'in', 'to', 'for', 'with', 'a', 'an'].includes(w)).map((w) => ROMAN[w] ?? w);
const sameTitle = (a, b) => { const x = words(a).join(' '); return x !== '' && x === words(b).join(' '); };
/* The level of "Programming 2" or "Programming II"; null when there is none. */
const levelOf = (t) => { const w = words(t).filter((x) => /^\d$/.test(x)); return w.length ? w[w.length - 1] : null; };

const SCALE_NOTE = {
    four_is_highest: 'the transcript uses a scale where 4.00 is the highest',
    percentage: 'the transcript uses percentages',
    letter: 'the transcript uses letter grades',
};
const FAILED = /^(f|failed|fail|inc|incomplete|drp|dropped|drop|w|wd|withdrawn|ng|nc|na|ua)$/i;

/* The grade of a line: 'pass' (number is what will be saved, or null for CRD alone), 'fail', or 'ask' when a person has to say. */
function readGrade(row, scale) {
    const text = squash(row.gradeText);
    if (FAILED.test(text) || /fail|incomplete|dropped|withdr/i.test(row.remark ?? '')) return { state: 'fail', number: null, note: `Not a passing grade (${text || row.remark})` };
    const other = SCALE_NOTE[scale];
    const own = other && !row.gradeEdited ? null : C().parseGrade(text);
    if (own && text !== '' && own.state === 'fail') return { state: 'fail', number: null, note: own.note };
    if (own && text !== '' && own.state === 'pass') return { state: 'pass', number: own.number, note: '' };
    if (row.gradeOk) return { state: 'pass', number: null, note: '' };
    return { state: 'ask', number: null, note: text === '' ? 'No grade could be read.'
        : other && !row.gradeEdited ? `Is ${text} a passing grade? It is not on our scale: ${other}.` : `Is ${text} a passing grade? It is not on our 1.00 to 5.00 scale.` };
}

/* Item 8: the units a line would give, if approved: the units of OUR subject for a pass; 0 for a fail, no subject, or a rejection. */
const creditUnits = (r) => (r.ours && r.group !== 'cannot' && r.grade?.state === 'pass' && r.decision !== 'rejected' ? num(r.ours.units) ?? 0 : 0);
const creditNote = (r) => { const n = creditUnits(r); return `<span class="ts-cu${n ? ' on' : ''}" title="${n ? 'Units this line gives once approved' : 'This line gives no credit'}">Credit ${n}</span>`; };

const LEVELS = { strong: ['Strong match', 3], possible: ['Possible match', 2], weak: ['Weak match', 1] };

/* Everything known about one line, as checks a person can read, and the strength that follows from them.
   mark: 'ok' speaks for the credit, 'warn' has to be looked at, 'info' is only said. */
function assess(row, { subjects, scale }) {
    const ours = subjects.find((s) => String(s.id) === String(row.subjectId)) ?? null;
    const grade = readGrade(row, scale);
    const out = { ...row, grade, ours, checks: [], level: null, group: 'cannot', why: '' };
    if (grade.state === 'fail') return { ...out, why: grade.note };
    if (!ours) return { ...out, why: row.subjectId ? 'The subject it matched is already credited.' : 'No subject left in this curriculum seems to match.' };

    const add = (mark, text) => out.checks.push({ mark, text });
    const paired = (row.matches ?? []).some((m) => String(m.subject_id) === String(ours.id) && m.why === 'Paired before');
    const title = sameTitle(row.title, ours.title);
    const compared = String(row.aiSubjectId) === String(ours.id);      // the AI's comparison is about this pair
    const coverage = compared ? row.coverage : 'unknown';
    const levels = [levelOf(row.title), levelOf(ours.title)];

    if (paired) add('ok', 'This pair was credited or listed before.');
    if (levels[0] && levels[1] && levels[0] !== levels[1]) add('warn', `Different levels: ${row.title} and ${ours.title}.`);
    else add(title ? 'ok' : 'info', title ? 'The titles are the same.' : 'The titles are different.');

    const old = num(row.units), need = num(ours.units);
    if (old == null) add('warn', 'The units could not be read.');
    else if (need != null && old < need) add('warn', `Fewer units: ${old} there, ${need} here.`);
    else add('ok', need == null ? `${unitsText(old)} there.` : `Enough units: ${old} there, ${need} here.`);
    if (num(ours.lab_units) > 0) add('info', `Ours includes a laboratory (${unitsText(num(ours.lab_units))}). Check that theirs had one.`);

    if (coverage === 'same') add('ok', 'AI: they usually teach the same.');
    else if (coverage === 'mostly') add('ok', 'AI: they usually teach mostly the same.');
    else if (coverage === 'partly') add('warn', 'AI: they usually share only a part.');
    else if (coverage === 'different') add('warn', 'AI: they usually teach different things.');
    else add('warn', compared ? 'AI: the title is too general to compare.' : 'You chose this subject: the AI has not compared the two.');

    if (row.clear === false) add('warn', 'This line was hard to read. Compare it with the page.');
    if (grade.state === 'ask') add('warn', grade.note);
    if (row.disagree) add('warn', `The AI suggested another subject: ${row.disagree}.`);
    if (row.twice) add('warn', `Also matched by ${row.twice}. A subject can be credited once.`);

    if (row.suggested) out.checks.unshift({ mark: 'warn', text: `Only a suggestion: the title looks a little like ${ours.title}. Nothing else says they are the same.` });
    const doubts = out.checks.filter((c) => c.mark === 'warn').length;
    const alike = coverage === 'same' || coverage === 'mostly';
    out.level = (paired || title) && !doubts ? 'strong'
        : coverage === 'different' || (levels[0] && levels[1] && levels[0] !== levels[1]) || (!paired && !title && !alike) || doubts > 2 ? 'weak' : 'possible';
    if (row.suggested) out.level = 'weak';          // a suggestion is never sure, whatever else fits
    out.group = out.level === 'strong' ? 'can' : 'check';
    out.why = out.group === 'can' ? '' : (out.checks.find((c) => c.mark === 'warn')?.text ?? 'The titles are different. Check that they teach the same.');
    return out;
}

/* All lines. The better of two lines for the same subject keeps it; the other is marked. */
function assessAll(rows, ctx) {
    const rank = (r) => (r.group === 'cannot' ? 0 : LEVELS[r.level]?.[1] ?? 0) + (r.decision === 'approved' ? 10 : 0);
    const first = rows.map((r) => assess({ ...r, twice: '' }, ctx));
    const owner = new Map();
    first.forEach((r, i) => {
        if (r.group === 'cannot') return;
        const key = String(r.subjectId); const now = owner.get(key);
        if (now === undefined || rank(r) > rank(first[now])) owner.set(key, i);
    });
    return first.map((r, i) => {
        const mine = r.group === 'cannot' ? i : owner.get(String(r.subjectId));
        return mine === i ? r : assess({ ...rows[i], twice: rows[mine].title }, ctx);
    });
}

/* The lines the server sent, with the subject each starts on: one that was paired before or has the same title wins over the AI. */
function startRows(lines, matches, subjects) {
    const byCode = new Map(subjects.map((s) => [String(s.code).toUpperCase(), s]));
    const rows = lines.map((l, i) => {
        const ai = byCode.get(String(l.countsFor ?? '').toUpperCase()) ?? null;
        const found = [...(matches[i] ?? [])].sort((a, b) => b.score - a.score);
        const sure = found[0]?.score >= 60 && (found.length === 1 || found[0].score > found[1].score) ? found[0] : null;
        const pick = sure ? subjects.find((s) => String(s.id) === String(sure.subject_id)) ?? ai : ai;
        return { ...l, matches: found, gradeText: squash(l.grade), aiSubjectId: ai?.id ?? null, subjectId: pick ? String(pick.id) : '',
            disagree: pick && ai && pick !== ai ? `${ai.code} ${ai.title}` : '', decision: null, open: false, suggested: false };
    });
    // Item 10: a line with no subject gets the most alike subject nobody else has, as a weak suggestion to look at.
    const taken = new Set(rows.filter((r) => r.subjectId).map((r) => r.subjectId));
    rows.forEach((r) => {
        if (r.subjectId) return;
        const near = r.matches.find((m) => m.score > 0 && !taken.has(String(m.subject_id)) && subjects.some((s) => String(s.id) === String(m.subject_id)));
        if (near) { r.subjectId = String(near.subject_id); r.suggested = true; taken.add(r.subjectId); }
    });
    return rows;
}

/* Is the name on the transcript somebody else's? Only when neither the first nor the last name is in it. */
function otherPerson(printed, student) {
    const p = words(printed);
    const has = (n) => words(n).some((w) => w.length > 1 && p.includes(w));
    if (!p.length || !student?.last_name) return false;
    return !has(student.last_name) || (!!student.first_name && !has(student.first_name));
}

/* Ask a few at a time, keeping the order. A failed lookup is null, so it is not mistaken for "nothing found". */
async function askAll(list, ask, atOnce = 6) {
    const out = new Array(list.length); let next = 0;
    await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, async () => {
        while (next < list.length) { const i = next++; out[i] = await ask(list[i]).catch(() => null); }
    }));
    return out;
}

const lookupUrl = (title, code, school) => 'https://www.google.com/search?q=' + encodeURIComponent(squash(`${school} ${code} ${title} course description syllabus`));

/* ---------------------------------------------------------------------------------------------- the screen */

const GROUPS = [
    ['can', 'Can be credited', 'fa-circle-check', 'Same or known subject, passed, with enough units.'],
    ['check', 'Please check', 'fa-circle-question', 'Open each one, compare the two subjects, then decide.'],
    ['cannot', 'Cannot be credited', 'fa-circle-xmark', 'Not passed, or no matching subject. Open one to correct a misread line.'],
];
const MARKS = { ok: 'fa-check', warn: 'fa-triangle-exclamation', info: 'fa-circle-info' };

/* ---------------------------------------------------------------------------------------------- the prospectus view */

/* What a curriculum subject shows in the "By prospectus" view, from the line that owns it (or none). */
const PLACE_LABEL = { approved: 'Approved', can: 'Can be credited', check: 'Please check', syllabus: 'Waiting for the syllabus', rejected: 'Rejected', none: 'Not covered' };
const placeState = (r) => (!r ? 'none' : r.decision === 'approved' ? 'approved' : r.decision === 'rejected' ? 'rejected' : r.decision === 'syllabus' ? 'syllabus' : r.group === 'can' ? 'can' : 'check');

/* The curriculum laid out by year and semester, each subject with the transcript line that would count for it.
   subjects: what is left of the curriculum (year_level and term come with it). all: the assessed lines (assessAll).
   assessAll leaves one line per subject, so a subject has at most one line. Pure, so it is tested without a screen. */
function prospectusPlan(subjects, all) {
    const owner = new Map();
    all.forEach((r, i) => { if (r.group !== 'cannot' && r.ours && r.subjectId) owner.set(String(r.subjectId), [r, i]); });
    const item = (s) => { const [row = null, index = -1] = owner.get(String(s.id)) ?? []; return { subject: s, row, index, state: placeState(row) }; };
    const tidy = (p) => { const items = p.rows.map(item); return { key: p.key, label: p.label, units: p.units, items, matched: items.filter((x) => x.state !== 'none').length }; };
    const grouped = SG().group(subjects ?? []);
    const years = grouped.years.map((y) => {
        const semesters = y.semesters.map(tidy).filter((p) => p.items.length);
        return { year: y.year, label: y.label, semesters, subjects: y.subjects, matched: semesters.reduce((n, p) => n + p.matched, 0) };
    });
    const electives = grouped.electives.groups.map(tidy).filter((p) => p.items.length);
    const placed = [...years.flatMap((y) => y.semesters), ...electives].flatMap((p) => p.items);
    const approved = placed.filter((x) => x.state === 'approved');
    return {
        years, electives,
        total: placed.length,
        matched: placed.filter((x) => x.state !== 'none').length,
        approved: approved.length,
        approvedUnits: approved.reduce((n, x) => n + (num(x.subject.units) ?? 0), 0),
        // lines that belong to no curriculum subject: they are only on the "By decision" list
        elsewhere: all.filter((r) => r.group === 'cannot' || !r.ours).length,
    };
}

function mount(opts) {
    const { host, subjects, student, readTor, suggest, save, onClose, onSheet } = opts;
    const S = { stage: 'files', files: [], busy: '', error: '', rows: [], school: squash(opts.school), reason: squash(opts.reason), scale: 'unknown', printedName: '', leftOut: [], unchecked: 0, dead: false, view: 'decision', yearOpen: {}, scrollTo: null };

    const rows = () => assessAll(S.rows, { subjects: subjects(), scale: S.scale });
    const total = () => S.files.reduce((n, f) => n + f.bytes.length, 0);

    const sizeText = (n) => (n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
    /* The same upload pieces as Grade upload: "Choose file" block, file cards, status bar (dashboard.css, prospectus.css). */
    function filesView() {
        return `
        <div class="upload-source ts-source">
            <div class="upload-source-head"><span class="card-step">1</span><span>File</span></div>
            <p class="upload-source-hint">Photos of the pages, a PDF, or an Excel or CSV file. Add every page of the transcript, then read it. Every line is checked before anything is saved.</p>
            <label class="upload-pick upload-pick-block ts-pick${S.busy ? ' is-busy' : ''}"><i class="fa-solid fa-folder-open" aria-hidden="true"></i>
                <span>${S.files.length ? 'Add another page' : 'Choose file'}</span>
                <span class="upload-pick-hint">JPG, PNG, HEIC, WebP, PDF, .xlsx, .xls, .csv</span>
                <input type="file" multiple accept="${ACCEPT}" data-ts="files" aria-label="Choose photos, a PDF, or an Excel or CSV file"${S.busy ? ' disabled' : ''}></label>
            ${S.files.map((f, i) => `
            <div class="gu-file">${f.url && f.mimeType !== 'application/pdf' ? `<img class="ts-thumb" src="${esc(f.url)}" alt="">` : `<i class="fa-solid ${f.mimeType === 'application/pdf' ? 'fa-file-pdf' : 'fa-image'}" aria-hidden="true"></i>`}
                <div class="gu-file-meta"><p class="gu-file-name">${esc(f.name)}</p><p class="gu-file-size">${sizeText(f.bytes.length)}${S.files.length > 1 ? ` · page ${i + 1}` : ''}</p></div>
                <button class="gu-icon-btn" type="button" data-ts="drop" data-i="${i}" aria-label="Remove ${esc(f.name)}"${S.busy ? ' disabled' : ''}><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button></div>`).join('')}
            <div class="ts-actions"><button type="button" class="btn-accent gu-check" data-ts="read"${S.files.length && !S.busy ? '' : ' disabled'}><i class="fa-solid fa-magnifying-glass-chart" aria-hidden="true"></i> <span>Read the transcript</span></button>
            <button type="button" class="btn-small ts-cancel" data-ts="close">Cancel</button></div>
        </div>
        <p class="cr-note"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> Photos and PDFs are sent to Google Gemini to be read. Cover the address, birth date and ID number first.</p>`;
    }

    const meter = (level) => `<span class="ts-level ${level}"><i></i><i></i><i></i> ${LEVELS[level][0]}</span>`;
    const pageLink = (r) => { const f = S.files[(r.file ?? (S.files.length === 1 ? 1 : 0)) - 1];
        return f?.url ? `<a class="btn-small" href="${esc(f.url)}${f.mimeType === 'application/pdf' && r.page ? '#page=' + r.page : ''}" target="_blank" rel="noopener"><i class="fa-regular fa-file-lines" aria-hidden="true"></i> See the page</a>` : ''; };

    function side(heading, code, title, units, about, compared) {
        return `<div class="ts-side"><span class="cr-step-title">${heading}</span><b>${code ? `<span class="mono">${esc(code)}</span> ` : ''}${esc(title)}</b><span class="dim">${esc(units)}</span>
            <p>${about ? esc(about) : `<span class="dim">${compared ? 'The AI could not say what this covers.' : 'Not compared by the AI.'}</span>`}</p></div>`;
    }

    function details(r, i) {
        const compared = !!r.ours && String(r.aiSubjectId) === String(r.ours.id);
        const topics = (label, list, cls) => (compared && list?.length ? `<div class="ts-topics ${cls}"><span>${label}</span>${list.map((t) => `<em>${esc(t)}</em>`).join('')}</div>` : '');
        const own = subjects();
        const near = (r.matches ?? []).map((m) => String(m.subject_id));
        const sorted = [...own].sort((a, b) => Number(near.includes(String(b.id))) - Number(near.includes(String(a.id))));
        return `<div class="ts-more">
            ${r.ours ? `<div class="ts-compare">
                ${side('Their subject', r.code, r.title, unitsText(num(r.units)), r.about, !!r.about || compared)}
                ${side('Our subject', r.ours.code, r.ours.title, unitsText(num(r.ours.units)), compared ? r.ourAbout : '', compared)}
            </div>
            ${topics('Usually in both', r.both, 'both')}${topics('Usually only in ours', r.missing, 'missing')}
            <p class="cr-note"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Descriptions are the AI's general knowledge. The transcript does not say what was taught, so ask for the syllabus when it matters.</p>
            <ul class="ts-checks">${r.checks.map((c) => `<li class="${c.mark}"><i class="fa-solid ${MARKS[c.mark]}" aria-hidden="true"></i> ${esc(c.text)}</li>`).join('')}</ul>`
            : r.about ? `<p class="cr-note"><b>What it usually covers (AI):</b> ${esc(r.about)}</p>` : ''}
            <div class="ts-edit">
                <label class="cr-field cr-grow"><span>Counts for</span><select data-ts="subject" data-i="${i}"><option value="">No subject</option>${sorted.map((s) =>
                    `<option value="${esc(s.id)}"${String(s.id) === String(r.subjectId) ? ' selected' : ''}>${esc(s.code)} · ${esc(s.title)} (${esc(unitsText(num(s.units)))})</option>`).join('')}</select></label>
                <label class="cr-field ts-short"><span>Grade</span><input type="text" maxlength="12" data-ts="grade" data-i="${i}" value="${esc(r.gradeText)}"></label>
                <label class="cr-field ts-short"><span>Units</span><input type="text" inputmode="decimal" maxlength="5" data-ts="units" data-i="${i}" value="${esc(r.units ?? '')}"></label>
            </div>
            ${r.ours && (r.grade.state === 'ask' || r.gradeOk) ? `<label class="ts-ok"><input type="checkbox" data-ts="gradeok" data-i="${i}"${r.gradeOk ? ' checked' : ''}> I checked: this is a passing grade. It is saved as CRD, without a number.</label>` : ''}
            <div class="cr-actions">${pageLink(r)}
                <a class="btn-small" href="${esc(lookupUrl(r.title, r.code, S.school))}" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Look up this subject</a>
                ${r.ours ? `<button type="button" class="btn-small${r.decision === 'syllabus' ? ' on' : ''}" data-ts="syllabus" data-i="${i}" aria-pressed="${r.decision === 'syllabus'}"><i class="fa-solid fa-hourglass-half" aria-hidden="true"></i> Ask for the syllabus</button>` : ''}</div>
        </div>`;
    }

    function card(r, i) {
        const saved = r.grade.number != null ? `CRD ${r.grade.number.toFixed(2)}` : 'CRD';
        const mayApprove = r.ours && r.grade.state === 'pass';
        // A doubtful line is approved from its open card, so the comparison has been on the screen.
        const showApprove = r.group === 'can' || (r.group === 'check' && (r.open || r.decision === 'approved'));
        return `<li class="ts-card ${r.decision ?? ''}" data-ts-card="${i}">
            <div class="ts-row">
                <div class="ts-old"><b>${esc(r.title)}</b><span class="dim">${r.code ? `<span class="mono">${esc(r.code)}</span>` : ''}${r.code && r.taken ? ' · ' : ''}${r.taken ? esc(r.taken) : ''}</span></div>
                <div class="ts-cell" data-label="Grade"><b>${esc(r.gradeText || '?')}</b></div>
                <div class="ts-cell" data-label="Units">${esc(num(r.units) ?? '?')}</div>
                <div class="ts-new">${r.ours && r.group !== 'cannot' ? `<b><span class="mono">${esc(r.ours.code)}</span> ${esc(r.ours.title)}</b><span class="dim">${esc(unitsText(num(r.ours.units)))}${r.grade.state === 'pass' ? ` · saved as ${saved}` : ''}</span>` : `<span class="dim">${esc(r.why)}</span>`}</div>
                <div class="ts-cell ts-cm" data-label="Credit and match">${creditNote(r)}${r.level ? meter(r.level) : '<span class="dim">No match</span>'}</div>
                <div class="ts-act">
                    <div class="ts-buttons">
                    ${showApprove ? `<button type="button" class="ts-yes${r.decision === 'approved' ? ' on' : ''}" data-ts="approve" data-i="${i}" aria-pressed="${r.decision === 'approved'}"${mayApprove ? '' : ' disabled title="Say first whether the grade is a pass"'}><i class="fa-solid fa-check" aria-hidden="true"></i> ${r.decision === 'approved' ? 'Approved' : 'Approve'}</button>` : ''}
                    ${r.group !== 'cannot' ? `<button type="button" class="ts-no${r.decision === 'rejected' ? ' on' : ''}" data-ts="reject" data-i="${i}" aria-pressed="${r.decision === 'rejected'}"><i class="fa-solid fa-xmark" aria-hidden="true"></i> ${r.decision === 'rejected' ? 'Rejected' : 'Reject'}</button>` : ''}
                    <button type="button" class="btn-small" data-ts="open" data-i="${i}" aria-expanded="${!!r.open}">${r.open ? 'Close' : r.group === 'can' ? 'Compare' : r.group === 'check' ? 'Review' : 'Open'}</button></div></div>
            </div>
            ${r.group === 'check' && !r.open ? `<p class="ts-why"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(r.why)}${r.decision === 'syllabus' ? ' <b>Waiting for the syllabus.</b>' : ''}</p>` : ''}
            ${sureNote(r, i)}
            ${r.open ? details(r, i) : ''}</li>`;
    }

    /* Item 9: asked after Approve on a line that was not sure. Yes approves, Not yet leaves it waiting. */
    const sureNote = (r, i) => (r.asking ? `<p class="ts-sure" role="alert"><i class="fa-solid fa-circle-question" aria-hidden="true"></i> <span><b>Are you sure?</b> This is only a ${esc((LEVELS[r.level]?.[0] ?? 'match').toLowerCase())}. Approve it only if you have compared the two subjects.</span> <span class="ts-buttons"><button type="button" class="ts-yes" data-ts="approve" data-i="${i}">Yes, approve</button><button type="button" class="btn-small" data-ts="unsure" data-i="${i}">Not yet</button></span></p>` : '');

    /* One curriculum subject of the "By prospectus" view: the subject, the transcript line counting for it, and what can be done. */
    function placeRow(it) {
        const { subject: s, row: r, index: i, state } = it;
        const line = r
            ? `<b>${esc(r.title)}</b>${r.code ? `<span class="dim mono">${esc(r.code)}</span>` : ''}`
            : '<span class="dim">Nothing on this transcript counts for it.</span>';
        const mayApprove = r && r.ours && r.grade.state === 'pass';
        const buttons = !r ? '' : `
            ${r.group === 'can' || r.decision === 'approved' ? `<button type="button" class="ts-yes${r.decision === 'approved' ? ' on' : ''}" data-ts="approve" data-i="${i}" aria-pressed="${r.decision === 'approved'}"${mayApprove ? '' : ' disabled title="Say first whether the grade is a pass"'}><i class="fa-solid fa-check" aria-hidden="true"></i> ${r.decision === 'approved' ? 'Approved' : 'Approve'}</button>` : ''}
            ${r.group === 'check' && r.decision !== 'approved' ? `<button type="button" class="btn-small" data-ts="review" data-i="${i}">Review</button>` : ''}
            <button type="button" class="ts-no${r.decision === 'rejected' ? ' on' : ''}" data-ts="reject" data-i="${i}" aria-pressed="${r.decision === 'rejected'}"><i class="fa-solid fa-xmark" aria-hidden="true"></i> ${r.decision === 'rejected' ? 'Rejected' : 'Reject'}</button>`;
        return `<li class="ts-pr ${state}">
            <div class="ts-pr-subject"><b><span class="mono">${esc(s.code)}</span> ${esc(s.title)}</b><span class="dim">${esc(unitsText(num(s.units)))}</span></div>
            <div class="ts-pr-line">${line}</div>
            <div class="ts-cell" data-label="Grade">${r ? `<b>${esc(r.gradeText || '?')}</b>` : ''}</div>
            <div class="ts-cell" data-label="Units">${r ? esc(num(r.units) ?? '?') : ''}</div>
            <div class="ts-cell" data-label="Credit">${r ? creditNote(r) : ''}</div>
            <div class="ts-pr-act"><span class="ts-chip ${state}">${PLACE_LABEL[state]}</span>${buttons ? `<div class="ts-buttons">${buttons}</div>` : ''}</div>${r ? sureNote(r, it.index) : ''}</li>`;
    }

    /* The curriculum by year and semester, the way the student's prospectus reads. */
    function prospectusView(all) {
        const plan = prospectusPlan(subjects(), all);
        const semester = (p) => `<section class="ts-sem"><h5>${esc(p.label)} <span class="dim">${plural(p.items.length, 'subject')} · ${plural(p.units, 'unit')}</span></h5>
            <ul class="ts-list ts-plist">${p.items.map(placeRow).join('')}</ul></section>`;
        const block = (key, label, matched, total, inner) => `<details class="ts-group ts-year"${S.yearOpen[key] ?? matched > 0 ? ' open' : ''}>
            <summary data-ts="year" data-i="${esc(key)}"><b>${esc(label)}</b> <span class="cr-count">${matched}/${total}</span> <span class="dim ts-hint">${matched ? `${matched} of ${plural(total, 'subject')} matched` : 'Nothing matched here'}</span></summary>${inner}</details>`;
        if (!plan.total) return '<p class="cr-note">Every subject of the curriculum has already been passed or credited, so there is nothing left to line up.</p>';
        return `
        <p class="ts-pr-sum"><b>${plan.matched}</b> of <b>${plural(plan.total, 'subject')}</b> still to take match a line of this transcript · <b>${plan.approved}</b> approved (${plural(plan.approvedUnits, 'unit')})</p>
        ${plan.elsewhere ? `<p class="cr-note"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> ${plural(plan.elsewhere, 'line')} of the transcript ${plan.elsewhere === 1 ? 'belongs' : 'belong'} to no subject of this curriculum.
            <button type="button" class="btn-small" data-ts="view-decision">See ${plan.elsewhere === 1 ? 'it' : 'them'} by decision</button></p>` : ''}
        <div class="ts-xscroll"><div class="ts-xin">
        <div class="ts-pr-cols" aria-hidden="true"><span>Subject of the curriculum</span><span>Line of the transcript</span><span>Grade</span><span>Units</span><span>Credit</span><span>Status</span></div>
        ${plan.years.map((y) => block(y.year, y.label, y.matched, y.subjects, y.semesters.map(semester).join(''))).join('')}
        ${plan.electives.length ? block('electives', 'Elective courses', plan.electives.reduce((n, p) => n + p.matched, 0), plan.electives.reduce((n, p) => n + p.items.length, 0), plan.electives.map(semester).join('')) : ''}
        </div></div>
        <p class="cr-note">Only the subjects the student still has to take are listed. Subjects already passed or credited are left out.</p>`;
    }

    const viewSwitch = () => `<div class="ts-views" role="group" aria-label="How to show the lines of the transcript">
        <button type="button" data-ts="view-decision" aria-pressed="${S.view === 'decision'}"><i class="fa-solid fa-list-check" aria-hidden="true"></i> By decision</button>
        <button type="button" data-ts="view-prospectus" aria-pressed="${S.view === 'prospectus'}"><i class="fa-solid fa-table-list" aria-hidden="true"></i> By prospectus</button></div>`;

    function reviewView() {
        const all = rows();
        const of = (d) => all.filter((r) => r.group !== 'cannot' && r.decision === d);
        const yes = of('approved'), units = yes.reduce((n, r) => n + (num(r.ours?.units) ?? 0), 0);
        const waiting = of(null).length, syllabus = of('syllabus');
        const clear = all.filter((r) => r.group === 'can' && r.decision === null).length;
        const st = student?.() ?? {};
        return `
        ${otherPerson(S.printedName, st) ? `<p class="ts-alert" role="alert"><i class="fa-solid fa-user-xmark" aria-hidden="true"></i> <span><b>Is this the right student?</b> The transcript says ${esc(S.printedName)}; this page is for ${esc(squash(`${st.first_name ?? ''} ${st.last_name ?? ''}`))}.</span></p>` : ''}
        ${SCALE_NOTE[S.scale] ? `<p class="ts-alert"><i class="fa-solid fa-scale-balanced" aria-hidden="true"></i> <span><b>Another grading scale:</b> ${esc(SCALE_NOTE[S.scale])}. Confirm each passing grade.</span></p>` : ''}
        ${S.scale === 'unknown' ? `<p class="ts-alert"><i class="fa-solid fa-scale-balanced" aria-hidden="true"></i> <span><b>Check the grading scale:</b> none could be read. The grades below are taken as 1.00 highest and 5.00 failed.</span></p>` : ''}
        ${S.unchecked ? `<p class="ts-alert"><i class="fa-solid fa-plug-circle-xmark" aria-hidden="true"></i> <span>Earlier credits could not be looked up for ${plural(S.unchecked, 'subject')}.</span></p>` : ''}
        <div class="cr-grid"><label class="cr-field cr-grow"><span>School</span><input type="text" maxlength="120" data-ts="school" value="${esc(S.school)}" placeholder="Not read: type it if you know it"></label>
            <label class="cr-field cr-grow"><span>Note (optional)</span><input type="text" maxlength="300" data-ts="reason" value="${esc(S.reason)}" placeholder="For example, Compared with the original TOR"></label></div>
        ${viewSwitch()}
        ${S.view === 'prospectus' ? prospectusView(all) : GROUPS.map(([key, label, icon, hint]) => {
            const list = all.map((r, i) => [r, i]).filter(([r]) => r.group === key);
            if (!list.length) return '';
            const body = `<div class="ts-thead" aria-hidden="true"><span>Transcript subject</span><span>Grade</span><span>Units</span><span>Counts for here</span><span>Credit · Match</span><span></span></div><ul class="ts-list">${list.map(([r, i]) => card(r, i)).join('')}</ul>`;
            const head = `<i class="fa-solid ${icon}" aria-hidden="true"></i> <b>${label}</b> <span class="cr-count">${list.length}</span> <span class="dim ts-hint">${hint}</span>`;
            return key === 'cannot' ? `<details class="ts-group cannot"${S.showCannot ? ' open' : ''}><summary data-ts="cannot">${head}</summary>${body}</details>`
                : `<section class="ts-group ${key}"><div class="ts-group-head">${head}${key === 'can' && clear > 1 ? `<button type="button" class="btn-small" data-ts="approve-all"><i class="fa-solid fa-check-double" aria-hidden="true"></i> Approve all ${clear}</button>` : ''}</div>${body}</section>`;
        }).join('')}
        ${S.leftOut.length ? `<p class="cr-note">Left out because they do not look like subjects: ${S.leftOut.map(esc).join('; ')}.</p>` : ''}
        ${S.stage === 'confirm' ? `<div class="cr-confirm" role="alertdialog" aria-label="Confirm the credits">
            <p><b>Credit ${plural(yes.length, 'subject')} (${plural(units, 'unit')})</b>${squash(S.school) ? ` from ${esc(S.school)}` : ''}? They count as passed at once and the student is told. You can take any credit back later.
                ${waiting ? `<br>${plural(waiting, 'undecided subject')} will not be credited.` : ''}${syllabus.length ? `<br>Ask the student for the syllabus of: ${syllabus.map((r) => esc(r.title)).join('; ')}.` : ''}</p>
            <div class="cr-actions"><button type="button" class="btn-accent" data-ts="yes"${S.busy ? ' disabled' : ''}>Yes, credit them</button><button type="button" class="btn-small" data-ts="no"${S.busy ? ' disabled' : ''}>Go back</button></div></div>`
        : `<div class="ts-bar"><span role="status"><b>${yes.length}</b> approved (${plural(units, 'unit')}) · <b>${of('rejected').length}</b> rejected · <b>${waiting + syllabus.length}</b> waiting</span>
            <div class="cr-actions"><button type="button" class="btn-accent" data-ts="confirm"${yes.length ? '' : ' disabled'}>Credit ${plural(yes.length, 'subject')}</button>
            <button type="button" class="btn-small" data-ts="again">Scan again</button><button type="button" class="btn-small" data-ts="close">Cancel</button></div></div>`}`;
    }

    /* The upload bar: each step moves it, and while the AI reads it creeps forward (the service reports no progress), never past 88%. */
    const progressBar = () => { const p = Math.round(S.prog.pct); return `<div class="gu-status-row"><span class="gu-status-text" data-prog="label">${esc(S.prog.label)}</span><span class="gu-status-pct" data-prog="pct">${p}%</span></div><div class="gu-status-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="Progress"><div class="gu-status-fill" style="width:${p}%"></div></div>`; };
    function setProg(pct, label) {
        S.prog = { pct: Math.max(S.prog?.pct ?? 0, Math.min(100, pct)), label: label ?? S.prog?.label ?? '' };
        const bar = host.querySelector?.('.gu-status-track');
        if (!bar) { paint(); return; }
        const p = Math.round(S.prog.pct);
        bar.setAttribute('aria-valuenow', String(p)); bar.firstElementChild.style.width = `${p}%`;
        host.querySelector('[data-prog="label"]').textContent = S.prog.label; host.querySelector('[data-prog="pct"]').textContent = `${p}%`;
    }

    function paint() {
        if (S.dead) return;
        const at = globalThis.document?.activeElement;
        const back = at && host.contains?.(at) && at.dataset?.ts ? `[data-ts="${at.dataset.ts}"]${at.dataset.i != null ? `[data-i="${at.dataset.i}"]` : ''}` : '';
        const step = S.stage === 'files' ? 1 : S.stage === 'review' ? 2 : 3;
        host.innerHTML = `<div class="cr-form cr-panel ts">
            <div class="cr-panel-head"><div><h4>${S.stage === 'files' ? 'Upload a transcript' : 'Review the transcript'}</h4></div><button type="button" class="cr-x" data-ts="close" aria-label="Close">&times;</button></div>
            <ol class="cr-steps" aria-label="Steps">${['File', 'Review', 'Confirm'].map((s, i) => `<li class="${i + 1 === step ? 'on' : i + 1 < step ? 'done' : ''}"${i + 1 === step ? ' aria-current="step"' : ''}><b>${i + 1}</b>${s}</li>`).join('')}</ol>
            ${S.error ? `<p class="msg bad" role="alert">${esc(S.error)}</p>` : ''}
            ${S.busy ? `<div class="gu-status ts-busy" role="status" aria-live="polite">${S.prog ? progressBar() : `<div class="gu-status-row"><span class="gu-status-text"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${esc(S.busy)}</span></div>`}</div>` : ''}
            ${S.stage === 'files' ? filesView() : reviewView()}</div>`;
        if (S.scrollTo != null) {       // "Review" on the prospectus view: the line is opened in the list, so show it
            const card = host.querySelector?.(`[data-ts-card="${S.scrollTo}"]`); S.scrollTo = null;
            card?.scrollIntoView?.({ block: 'center' });
        } else if (back) (host.querySelector(back) ?? null)?.focus?.({ preventScroll: true });
    }

    const forget = () => { for (const f of S.files) if (f.url) URL.revokeObjectURL(f.url); S.files = []; };
    const work = async (label, fn) => {
        if (S.busy) return;
        S.busy = label; S.error = ''; S.prog = null; paint();
        try { await fn(); } catch (e) { S.error = e?.message || 'Something went wrong. Try again.'; }
        S.busy = ''; S.prog = null; paint();
    };

    async function addFiles(list) {
        await work('Preparing the photos…', async () => {
            let done = 0;
            for (const file of list) {
                setProg((done / list.length) * 100, `Preparing ${squash(file.name)} (${done + 1} of ${list.length})`); done++;
                if (onSheet && ['excel', 'text'].includes(C()?.fileKind?.(file.name, await file.arrayBuffer()))) {
                    if (S.files.length || list.length > 1) throw new Error(`${squash(file.name)} is a spreadsheet. Upload it by itself.`);
                    S.dead = true; await onSheet(file); return;
                }
                if (S.files.length >= MAX_FILES) throw new Error(`Add at most ${MAX_FILES} files at a time.`);
                const f = await prepare(file);
                if (S.dead) { if (f.url) URL.revokeObjectURL(f.url); return; }
                if (total() + f.bytes.length > MAX_TOTAL_BYTES) { if (f.url) URL.revokeObjectURL(f.url); throw new Error(`${f.name} makes the files too large together (9 MB maximum).`); }
                S.files.push(f);
            }
        });
    }

    async function read() {
        await work('Reading the transcript. This can take a minute…', async () => {
            const own = subjects();
            setProg(4, `Sending ${plural(S.files.length, 'page')}`);
            const payload = { files: S.files.map((f) => ({ mimeType: f.mimeType, data: toBase64(f.bytes) })),
                subjects: own.map((s) => ({ code: s.code, title: s.title, units: s.units, lab: s.lab_units })) };
            const began = Date.now();
            const tick = setInterval(() => { const p = S.prog?.pct ?? 0; if (p < 88) setProg(p + (88 - p) * 0.045, `Reading the transcript: ${Math.round((Date.now() - began) / 1000)} s (usually 20 to 60 s)`); }, 500);
            let a;
            try { setProg(8, 'Reading the transcript'); a = await readTor(payload); } finally { clearInterval(tick); }
            setProg(90, 'Checking earlier credits');
            const lines = a?.lines ?? [];
            if (!lines.length) throw new Error('No subjects were found. Use a clear, straight photo of the page with the grades.');
            let looked = 0;
            const matches = await askAll(lines, async (l) => { try { return await suggest(l.code, l.title); } finally { setProg(90 + (++looked / lines.length) * 9, `Checking earlier credits (${looked} of ${lines.length})`); } });
            S.unchecked = matches.filter((m) => m === null).length;
            S.rows = startRows(lines, matches, own);
            S.school = squash(a.school) || S.school; S.scale = a.scale ?? 'unknown'; S.printedName = squash(a.studentName); S.leftOut = a.leftOut ?? [];
            S.stage = 'review';
        });
    }

    async function credit() {
        const chosen = rows().map((r, i) => [r, i]).filter(([r]) => r.decision === 'approved' && r.ours && r.grade.state === 'pass');
        await work('Saving the credits…', async () => {
            const items = chosen.map(([r]) => ({ subject_id: Number(r.subjectId), old_code: r.code || '-', old_title: r.title, number: r.grade.number, old_subject_id: null }));
            const syllabus = rows().filter((r) => r.decision === 'syllabus').map((r) => r.title);
            const res = await save({ origin: S.school, reason: S.reason, items, syllabus });
            if (res !== false) { forget(); S.dead = true; onClose?.(); }
        });
    }

    host.addEventListener('change', (e) => {
        const k = e.target.dataset?.ts; if (!k || S.busy) return;
        if (k === 'files') { addFiles([...(e.target.files ?? [])]); return; }
        const row = S.rows[Number(e.target.dataset.i)];
        if (!row) return;
        if (k === 'subject') { row.subjectId = e.target.value; row.suggested = false; }
        else if (k === 'grade') { row.gradeText = squash(e.target.value); row.gradeEdited = true; row.gradeOk = false; row.remark = ''; }
        else if (k === 'units') row.units = num(String(e.target.value).replace(',', '.'));
        else if (k === 'gradeok') row.gradeOk = !!e.target.checked;
        else return;
        row.decision = null; row.asking = false;         // what was decided on is not what is there now
        S.stage = 'review'; paint();
    });
    host.addEventListener('input', (e) => {
        const k = e.target.dataset?.ts;
        if (k === 'school') S.school = e.target.value; else if (k === 'reason') S.reason = e.target.value;
    });
    host.addEventListener('click', (e) => {
        const b = e.target.closest?.('[data-ts]'); if (!b || S.busy) return;
        const k = b.dataset.ts, i = Number(b.dataset.i), row = S.rows[i];
        if (k === 'close') { forget(); S.dead = true; onClose?.(); return; }
        if (k === 'drop') { const [f] = S.files.splice(i, 1); if (f?.url) URL.revokeObjectURL(f.url); }
        else if (k === 'read') { read(); return; }
        else if (k === 'cannot') { S.showCannot = !S.showCannot; e.preventDefault?.(); }
        else if (k === 'view-decision' || k === 'view-prospectus') S.view = k === 'view-prospectus' ? 'prospectus' : 'decision';
        else if (k === 'year') {
            const was = b.closest?.('details')?.open ?? false;
            S.yearOpen[b.dataset.i] = !was; e.preventDefault?.();
        }
        else if (k === 'review') { if (!row) return; row.open = true; S.view = 'decision'; S.scrollTo = i; }
        else if (k === 'open') { row.open = !row.open; }
        else if (k === 'approve') {
            const now = rows(); const me = now[i];
            if (!me.ours || me.grade.state !== 'pass') return;
            const other = now.find((r, j) => j !== i && r.decision === 'approved' && String(r.subjectId) === String(me.subjectId));
            S.error = other ? `${me.ours.code} is already approved for ${other.title}. A subject can be credited once.` : '';
            // Item 9: a line the rules were not sure about is approved only after a second, explicit yes.
            if (!other && row.decision !== 'approved' && me.group === 'check' && !row.asking) { row.asking = true; S.scrollTo = i; }
            else if (!other) { row.asking = false; row.decision = row.decision === 'approved' ? null : 'approved'; if (row.decision) row.open = false; }
        }
        else if (k === 'unsure') { row.asking = false; }
        else if (k === 'reject' || k === 'syllabus') { row.asking = false; const d = k === 'reject' ? 'rejected' : 'syllabus'; row.decision = row.decision === d ? null : d; if (row.decision) row.open = false; }
        else if (k === 'approve-all') rows().forEach((r, j) => { if (r.group === 'can' && r.decision === null) S.rows[j].decision = 'approved'; });
        else if (k === 'confirm') {
            const O = C(); S.error = O.originOk(S.school) ? O.reasonOk(S.reason) ? '' : O.BAD_REASON : 'The school is optional. Leave it empty, or type 2 to 120 characters.';
            if (!S.error && rows().filter((r) => r.decision === 'approved').length > O.MAX_BULK) S.error = `Credit at most ${O.MAX_BULK} subjects at a time.`;
            if (!S.error) S.stage = 'confirm';
        }
        else if (k === 'no') S.stage = 'review';
        else if (k === 'again') { S.stage = 'files'; S.rows = []; S.error = ''; }
        else if (k === 'yes') { credit(); return; }
        else return;
        if (!['approve', 'confirm'].includes(k)) S.error = '';
        paint();
    });

    const started = () => !S.dead && !!(S.busy || S.files.length || S.rows.length || squash(S.school) || squash(S.reason));
    /* The subjects left have changed: a line whose subject is gone loses its approval, so it cannot come back unseen. */
    function refresh() {
        const left = new Set(subjects().map((s) => String(s.id)));
        for (const r of S.rows) if (r.subjectId && !left.has(String(r.subjectId))) r.decision = null;
        if (S.stage === 'confirm' && !S.busy) S.stage = 'review';
        paint();
    }

    paint();
    if (opts.files?.length) addFiles([...opts.files]);
    return { state: S, rows, started, refresh };
}

/* What the preview page shows instead of a real answer (no file leaves the computer there). Ids are the preview's own subjects. */
const SAMPLE_SUBJECTS = [
    ['CC-INTCOM11', 'Introduction to Computing', 3, 1, 1, 1], ['CC-COMPROG11', 'Computer Programming 1', 3, 1, 1, 1], ['CC-COMPROG12', 'Computer Programming 2', 3, 1, 1, 2], ['CC-DISCRET12', 'Discrete Structures', 3, 0, 1, 2],
    ['ENGL 101', 'Purposive Communication', 3, 0, 1, 2], ['MATH 100', 'Mathematics in the Modern World', 3, 0, 1, 1], ['CC-QUAMETH22', 'Quantitative Methods with Statistics', 3, 0, 2, 2], ['PE 101', 'Physical Fitness', 2, 0, 1, 1], ['RIZAL 101', 'Life and Works of Rizal', 3, 0, 2, 1],
    ['IT-EL1', 'IT Elective 1', 3, 0, null, null],
].map(([code, title, units, lab, year, term], i) => ({ id: i + 1, code, title, units, lab_units: lab, year_level: year, term }));
const SAMPLE = {
    school: 'Sample State College', studentName: '', scale: 'one_is_highest', leftOut: ['College of Information Technology', 'First Semester 2024-2025'],
    lines: [
        ['IT 101', 'Introduction to Computing', '1.75', 3, 'CC-INTCOM11', 'same', 'Basic computer concepts, hardware and software, history of computing and simple office tools.', 'Computing fundamentals, hardware, software, number systems and the computing professions.', ['Hardware and software', 'History of computing', 'Number systems'], []],
        ['GE 4', 'Mathematics in the Modern World', '2.00', 3, 'MATH 100', 'same', 'Patterns in nature, mathematical language, problem solving, statistics and applications of mathematics.', 'Patterns, mathematical language, reasoning, data management and applied mathematics.', ['Patterns', 'Problem solving', 'Data management'], []],
        ['GE 9', 'Life and Works of Rizal', '1.50', 3, 'RIZAL 101', 'same', 'The life, writings and influence of Jose Rizal, including his novels.', 'The life, works and writings of Jose Rizal in their historical setting.', ['Biography', 'Noli and El Fili'], []],
        ['STAT 1', 'Elementary Statistics', '2.25', 3, 'CC-QUAMETH22', 'partly', 'Describing data, probability, sampling and simple hypothesis tests.', 'Statistics together with quantitative methods for decisions, such as linear programming.', ['Describing data', 'Hypothesis tests'], ['Linear programming', 'Decision models']],
        ['CS 121', 'Logic Formulation', '2.00', 2, 'CC-COMPROG11', 'mostly', 'Algorithms, flowcharts, pseudocode and basic program logic.', 'Program logic, variables, conditions, loops and writing first programs.', ['Algorithms', 'Conditions and loops'], ['Writing programs']],
        ['ENG 1', 'Communication Arts', '85', 3, 'ENGL 101', 'mostly', 'Grammar, reading and writing skills in English.', 'Speaking, writing and presenting for different audiences and purposes.', ['Writing'], ['Multimodal presentation']],
        ['PE 1', 'Physical Fitness', '5.00', 2, 'PE 101', 'same', 'Fitness tests, exercise and healthy habits.', 'Fitness concepts, exercise programmes and wellness.', [], []],
        ['AGRI 1', 'Basic Agriculture', '1.75', 3, '', 'unknown', 'Crop production, soils and farm practices.', '', [], []],
    ].map(([code, title, grade, units, countsFor, coverage, about, ourAbout, both, missing]) => ({ page: 1, file: 1, code, title, grade, units, remark: '', taken: '1st Sem 2024-2025', clear: true, countsFor, coverage, about, ourAbout, both, missing })),
};

return { mount, sniff, prepare, readGrade, assessAll, startRows, otherPerson, askAll, sameTitle, lookupUrl, prospectusPlan, creditUnits, MAX_FILES, SAMPLE, SAMPLE_SUBJECTS };
}));
