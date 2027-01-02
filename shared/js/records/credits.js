// credits.js
// The Registrar's "Student type and credits" card (db/150): set a student's type (regular, transferee, returnee, shiftee), credit a subject the
// student passed somewhere else, and take a credit back. A credited subject counts as passed ("CRD" in the grade lists).
//
//   const ui = CurriculogicCredits.mount({ api: CurriculogicCredits.supabaseApi(supabase), studentId, container, onChange });
//   ui.reload();
//   Add  role: 'dept'  for the Dean: the same crediting controls (db/163). Moving a student to another programme and confirming
//   what they claimed at registration stay with the Registrar.
//   Only the Registrar adds or takes back a credit.
//   Transferee transcript (db/152): "Upload a transcript" reads a CSV or Excel file of old subjects and credits the ones the Registrar confirms.
//   Dean only: the same button also takes photos or a PDF, read with AI (torscan.js). config.js, TOR_SCAN, turns this on or off.
//   Shiftees (db/151): "Move to another programme" and the old programme's passed subjects, each with "Carry over" that fills the credit form.
//
// The screen only talks to an `api` object, so the same screen runs on the live database (supabaseApi), in a preview and in tests (memoryApi).
// The rules below mirror the database functions, which are the real guard; this just saves a round trip and gives clear messages.
//
// Pure helpers (validateCredit, validateType, creditLine, typeLabel) are unit-tested.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.CurriculogicCredits = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const TYPES = [
    ['regular', 'Regular'],
    ['transferee', 'Transferee'],
    ['returnee', 'Returnee'],
    ['shiftee', 'Shiftee'],
];
const typeLabel = (t) => (TYPES.find(x => x[0] === t) ?? [null, 'Regular'])[1];

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const letters = (s) => (String(s ?? '').match(/[A-Za-zÀ-ɏ]/g) ?? []).length;
const between = (s, lo, hi) => s.length >= lo && s.length <= hi;
const inWords = (s) => between(s, 5, 300) && letters(s) >= 3;

/* The form for crediting one subject. Returns '' when it is fine, otherwise the message to show. */
function validateCredit(f) {
    const kind = String(f.kind ?? '');
    if (kind !== 'school' && kind !== 'programme') return 'Say whether it comes from another school or another programme.';
    if (!originOk(f.origin)) return 'The school is optional. Leave it empty, or type 2 to 120 characters.';
    if (!between(squash(f.oldCode), 1, 30)) return 'Give the old subject code (up to 30 characters).';
    if (!between(squash(f.oldTitle), 2, 150)) return 'Give the old subject title (2 to 150 characters).';
    const num = String(f.number ?? '').trim();
    if (num !== '') {
        const n = Number(num);
        if (!Number.isFinite(n) || n < 1 || n > 5) return 'The number must be between 1.00 and 3.00, or left empty.';
        if (n > PASS_MAX) return `${n.toFixed(2)} is not a passing grade, so the subject cannot be credited. A credit needs 1.00 to 3.00, or an empty grade.`;
    }
    if (!f.subjectId) return 'Choose the subject of this curriculum that it counts for.';
    if (!reasonOk(f.reason)) return BAD_REASON;
    return '';
}

/* The type form. A shiftee must name the programme they came from. */
function validateType(type, previous, reason, reasonRequired) {
    if (!TYPES.some(t => t[0] === type)) return 'Choose a student type.';
    if (reasonRequired && !reasonOk(reason)) return BAD_REASON;
    const prev = squash(previous);
    if (type === 'shiftee' && !between(prev, 2, 120)) return 'Name the programme the student shifted from (2 to 120 characters).';
    if (type === 'shiftee' && prev === '') return 'Name the programme the student shifted from.';
    if (reason != null && !reasonOk(reason)) return BAD_REASON;
    return '';
}

/* The move form: a curriculum to move to and a reason in words. */
function validateMove(prospectusId, reason) {
    if (!prospectusId) return 'Choose the programme the student moves to.';
    if (!reasonOk(reason)) return BAD_REASON;
    return '';
}

/* "CRD 1.75" or "CRD". */
const gradeOf = (c) => (c.grade_number != null && c.grade_number !== '' ? `CRD ${Number(c.grade_number).toFixed(2)}` : 'CRD');

/* One line for a credit: "CS 101 Intro to Computing, from Test College (ZZ 101)". */
function creditLine(c) {
    const s = c.subject ?? {};
    return `${s.code ?? ''} ${s.title ?? ''}, from ${c.origin_name} (${c.old_code})`.trim();
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const when = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
};


/* ---------------------------------------------------------------------------------------------- a transcript file (db/152)

   A transferee's grades are not uploaded as grades: each line becomes a CREDIT (CRD) for a subject of this curriculum. The file lists the old
   subjects: a code, a descriptive title, a grade (optional) and, if the Registrar already knows it, the code it counts for here. */

const MAX_BULK = 80;

/* The reason and the school are optional (17 Dec 2026). The database still wants some text, so an empty box, "none" or "n/a" is saved as
   these words. Anything else that is typed must still be real words, so a half-typed reason is pointed out instead of thrown away. */
const NO_REASON = 'No reason given';
const NO_ORIGIN = 'Not stated';
const blank = (v) => /^(none|n\/?a|-+)?$/i.test(squash(v));
const reasonOr = (v) => (blank(v) ? NO_REASON : squash(v));
const originOr = (v) => (blank(v) ? NO_ORIGIN : squash(v));
const reasonOk = (v) => inWords(reasonOr(v));
const originOk = (v) => between(originOr(v), 2, 120);
const BAD_REASON = 'The reason is optional. Leave it empty, or type at least 5 characters in words.';

/* What the person still has to do on the transcript upload form, in the same order "Check the file" checks it. */
function nextStep(B) {
    if (!originOk(B.origin)) return 'Next: empty the school box, or type at least 2 characters.';
    if (!reasonOk(B.reason)) return 'Next: empty the reason box, or type at least 5 characters in words.';
    if (!B.table) return 'Next: choose the file.';
    return 'Next: press Check the file. Nothing is credited until you confirm.';
}

/* The sample Excel file offered next to "Upload a transcript". Units and Counts For are left empty on purpose: the page then takes the units of
   the matched subject and suggests the subject. */
const SAMPLE_ROWS = [
    ['Code', 'Descriptive Title', 'Units', 'Grade', 'Counts For'],
    ['IT 101', 'Introduction to Computing', '3', '1.75', ''],
    ['ENG 101', 'Communication Skills', '', '2.00', ''],
    ['PE 1', 'Physical Fitness', '2', 'P', ''],
];

/* What each column of the file is for: shown under the file box, so nobody has to guess. */
const FILE_HELP = `<details class="cr-help"><summary>What should the file look like?</summary>
    <p class="cr-note">One line per subject, with a heading line on top. The page finds the columns by their headings and shows what it understood before anything is read.</p>
    <ul class="cr-note">
        <li><b>Code</b> (needed): the subject code at the other school.</li>
        <li><b>Descriptive Title</b>: helps to find the matching subject. Without it, a code that is the same as ours is used.</li>
        <li><b>Units</b>: optional. Left empty, the units of the matched subject are used.</li>
        <li><b>Grade</b>: 1.00 to 3.00 passes; P, CRD or empty is credited without a number; 3.01 or more, F, INC, DRP and W are not credited.</li>
        <li><b>Counts For</b>: optional. The code of our subject, when you already know it.</li>
    </ul>
    <p class="cr-note">A heading line such as "First Semester 2017-2018" is skipped. A code written twice is read once. The first sheet is read; choose another if the file has several.</p></details>`;

function downloadSample() {
    const X = (typeof XLSX !== 'undefined' ? XLSX : null) ?? globalThis.XLSX;
    if (!X) return 'This page cannot make Excel files. Reload the page and try again.';
    const sheet = X.utils.aoa_to_sheet(SAMPLE_ROWS);
    sheet['!cols'] = [{ wch: 14 }, { wch: 40 }, { wch: 8 }, { wch: 8 }, { wch: 14 }];
    const book = X.utils.book_new();
    X.utils.book_append_sheet(book, sheet, 'Transcript');
    X.writeFile(book, 'transcript-sample.xlsx');
    return '';
}
const PASS_MAX = 3;   // the school's pass mark: 1.00 to 3.00

/* One grade cell. 'pass' with a number (1.00 to 3.00), 'pass' with no number (blank, P, Passed, CRD), 'fail' (above 3.00 up to 5.00, F, INC, DRP, W),
   or 'bad' (a number outside the 1.00 to 5.00 scale, such as a percentage, or text it does not know). */
function parseGrade(raw) {
    const t = squash(raw);
    if (t === '') return { state: 'pass', number: null, note: '' };
    const n = Number(t.replace(',', '.'));
    if (Number.isFinite(n)) {
        if (n >= 1 && n <= PASS_MAX) return { state: 'pass', number: Math.round(n * 100) / 100, note: '' };
        if (n > PASS_MAX && n <= 5) return { state: 'fail', number: null, note: 'Not a passing grade (' + t + ')' };
        return { state: 'bad', number: null, note: 'The grade ' + t + ' is not on the 1.00 to 5.00 scale. Leave it empty to credit it as CRD.' };
    }
    if (/^(p|pass|passed|crd|cr|credited|s|satisfactory)$/i.test(t)) return { state: 'pass', number: null, note: '' };
    if (/^(f|failed|fail|inc|incomplete|drp|dropped|w|withdrawn|ng|nc)$/i.test(t)) return { state: 'fail', number: null, note: 'Not a passing grade (' + t + ')' };
    return { state: 'bad', number: null, note: 'The grade "' + t + '" is not understood.' };
}

/* Comma, semicolon or tab separated text, with "quoted, values". */
function parseCsv(text) {
    const src = String(text ?? '').replace(/^\uFEFF/, '');
    const head = src.split(/\r?\n/, 1)[0] ?? '';
    const delim = [',', ';', '\t'].map(d => [d, head.split(d).length - 1]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = []; let row = []; let cell = ''; let q = false;
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (q) {
            if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
            else if (ch === '"') q = false;
            else cell += ch;
        } else if (ch === '"') q = true;
        else if (ch === delim) { row.push(cell); cell = ''; }
        else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && src[i + 1] === '\n') i++;
            row.push(cell); cell = ''; rows.push(row); row = [];
        } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
}

/* A table of cells (first row may be a header) into credit lines. Each line: { line, code, title, ucCode, gradeText, number, state, note }. */
/* Which column is which. `map` is what the person chose by hand (a column number, or -1 for none); it wins over the guess. */
const SCHOOL_HEADING = /^(first|second|third|summer|mid|1st|2nd|3rd)\b.*\b(sem|semester|term|year)|^(sem|semester|term|school year|academic year|year)\b|^\d{4}\s*[-\/]\s*\d{2,4}/i;
function columnMap(table, map = {}) {
    const rows = (table ?? []).map(r => (r ?? []).map(c => String(c ?? '')));
    const norm = (v) => squash(v).toLowerCase();
    const first = rows[0] ?? [];
    const looksHeader = first.some(c => /title|descriptive|description|grade|rating/.test(norm(c)))
        || (first.filter(c => /code|subject|course/.test(norm(c))).length >= 1 && !first.some(c => /^\d+([.,]\d+)?$/.test(squash(c))));
    let col = { code: 0, title: 1, grade: 2, units: -1, uc: -1 };
    if (looksHeader) {
        const find = (re, skip) => first.findIndex((c, i) => !skip.includes(i) && !/student|person|learner/.test(norm(c)) && re.test(norm(c)));
        const uc = find(/equivalent|counts?\s*for|credited as|uc code|our code|new code|curriculum code/, []);
        const units = find(/^(units?|credits?|credit units?|no\.? of units|unit load|cr\.?)$/, [uc]);
        const title = find(/title|descriptive|description|course name|subject name|^subject$|^course$/, [uc, units]);
        const code = find(/code|number|course no|subject no|^no\.?$/, [uc, title, units]);
        const grade = find(/grade|rating|final|mark|rate/, [uc, title, code, units]);
        col = { code: code >= 0 ? code : 0, title, grade, units, uc };     // no title column: the title stays empty (column 2 of a grade file is the student's name)
    }
    for (const k of ['code', 'title', 'grade', 'units', 'uc']) if (Number.isInteger(map[k])) col[k] = map[k];
    const width = Math.max(0, ...rows.map(r => r.length));
    const names = Array.from({ length: width }, (_, i) => (looksHeader && squash(first[i]) ? squash(first[i]) : 'Column ' + (i + 1)));
    return { rows, col, start: looksHeader ? 1 : 0, header: looksHeader, names };
}

function readCreditTable(table, map = {}) {
    const { rows, col, start } = columnMap(table, map);
    const out = [], seen = new Map();
    rows.slice(start).forEach((r, i) => {
        if (r.every(c => squash(c) === '')) return;
        const filled = r.filter(c => squash(c) !== '');
        if (filled.length === 1 && SCHOOL_HEADING.test(squash(filled[0]))) return;        // "First Semester 2017-2018": a heading, not a subject
        const code = squash(r[col.code]); const fileTitle = col.title >= 0 ? squash(r[col.title]) : '';
        const noTitle = fileTitle === '' && col.title < 0;
        const title = noTitle ? code : fileTitle;         // the code stands in, so a credit still has a title to keep
        const gradeText = col.grade >= 0 ? squash(r[col.grade]) : '';
        const g = parseGrade(gradeText);
        const unitsNum = col.units >= 0 ? Number(squash(r[col.units]).replace(',', '.')) : NaN;
        let state = g.state; let note = g.note;
        if (!between(code, 1, 30)) { state = 'bad'; note = 'The code must be 1 to 30 characters.'; }
        else if (!between(title, 2, 150)) { state = 'bad'; note = 'The title must be 2 to 150 characters.'; }
        const key = code.toLowerCase();
        const dup = key !== '' && seen.has(key); const dupOf = dup ? seen.get(key) : 0; if (!dup) seen.set(key, i + 1 + start);
        if (dup && state === 'pass') { state = 'bad'; note = `Already listed on line ${dupOf} of the file. Credit it once.`; }
        out.push({ line: i + 1 + start, code, title, noTitle, units: Number.isFinite(unitsNum) && unitsNum > 0 ? unitsNum : null, dup, dupOf, ucCode: col.uc >= 0 ? squash(r[col.uc]) : '', gradeText, number: g.number, state, note });
    });
    return out;
}
/* F2: is the file a grade file for our own subjects (the Grade upload layout) and not a transcript from another school? */
function gradeFileNote(table) {
    const first = (table?.[0] ?? []).map(c => squash(c).toLowerCase());
    const has = (re) => first.some(c => re.test(c));
    const student = has(/^student[ _-]?(id|no|number|name)$/), code = has(/^(subject|course)[ _-]?code$/), when = has(/^(term|semester|academic[ _-]?year|school[ _-]?year)$/) || has(/^status$/);
    return student && code && when ? 'This looks like a grade file for our own subjects: it has a student ID, a subject code, a term and a year, and no title. It is meant for Grade upload. This page is for a transcript from another school.' : '';
}

/* B: for a line nobody could pair for sure: a subject it is probably meant for (same code, or alike title), or the subject the student already has.
   Returns { kind: 'suggest', subject, why } or { kind: 'have', subject } or null. Only suggests: a person ticks every credit. */
function suggestLine(line, subjects, passed, taken, like = () => 0) {
    const key = (c) => squash(c).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const plain = (x) => squash(x).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
    const code = key(line.code), free = (subjects ?? []).filter(s => !taken.has(String(s.id)));
    const byCode = code ? free.find(s => key(s.code) === code) : null;
    if (byCode) {
        const alike = line.noTitle || plain(line.title) === plain(byCode.title) || like(line.title, byCode.title) >= 0.34;
        return { kind: 'suggest', subject: byCode, why: alike ? 'Suggested: same code' : 'Suggested: same code, but the titles differ' };
    }
    const had = (passed ?? []).find(p => (code && key(p.code) === code) || (!line.noTitle && plain(line.title) !== '' && plain(line.title) === plain(p.title)));
    if (had) return { kind: 'have', subject: had };
    if (!line.noTitle) {
        const best = free.map(s => ({ s, sc: like(line.title, s.title) })).filter(x => x.sc >= 0.5).sort((a, b) => b.sc - a.sc)[0];
        if (best) return { kind: 'suggest', subject: best.s, why: 'Suggested: similar title' };
    }
    return null;
}

/* Which subject of the curriculum a line should count for, or null when a person has to choose.
   The code written in the file wins; otherwise a remembered pairing or the same title, but only when it is clearly the best. */
function autoPick(matches, ucCode, subjects) {
    const code = squash(ucCode).toUpperCase().replace(/\s+/g, '');
    if (code) {
        const hit = (subjects ?? []).find(s => String(s.code).toUpperCase().replace(/\s+/g, '') === code);
        if (hit) return { id: hit.id, why: 'From the file' };
    }
    const m = [...(matches ?? [])].sort((a, b) => b.score - a.score);
    if (m.length && m[0].score >= 60 && (m.length === 1 || m[0].score > m[1].score)) return { id: m[0].subject_id, why: m[0].why };
    return null;
}

/* What a chosen file is, from its first bytes and not its name: 'excel', 'text', 'photo', 'pdf' or 'other'.
   Phones often give a photo an empty type or a wrong extension. */
/* A spreadsheet as the same kind of answer the AI gives for a photo, so one review serves every file type. No AI is used. */
function sheetToAnalysis(table, map = {}) {
    const leftOut = [];
    const lines = [];
    for (const l of readCreditTable(table, map)) {
        if (l.dup) { leftOut.push(`${l.code} (line ${l.line}: already listed on line ${l.dupOf})`); continue; }
        if (l.state === 'bad' && (!between(l.code, 1, 30) || !between(l.title, 2, 150))) { leftOut.push(`line ${l.line}: ${l.note}`); continue; }
        lines.push({ page: null, file: null, code: l.code, title: l.title, noTitle: l.noTitle, grade: l.gradeText, units: l.units, fromSheet: true, remark: '', taken: '', clear: true, alreadyHas: '',
            box: null, countsFor: l.ucCode, coverage: 'unknown', about: '', ourAbout: '', both: [], missing: [] });
    }
    return { school: '', studentName: '', scale: 'one_is_highest', lines, leftOut: leftOut.slice(0, 10) };
}

function fileKind(name, buf) {
    const b = new Uint8Array(buf);
    const at = (from, to) => String.fromCharCode(...b.subarray(from, to));
    const ext = (/\.([a-z0-9]+)$/i.exec(String(name ?? ''))?.[1] ?? '').toLowerCase();
    if (at(0, 1024).includes('%PDF-')) return 'pdf';
    const binary = b.subarray(0, 4096).includes(0);
    if ((b[0] === 0xFF && b[1] === 0xD8) || at(1, 4) === 'PNG' || /^GIF8/.test(at(0, 4)) || (at(0, 4) === 'RIFF' && at(8, 12) === 'WEBP')
        || (binary && (at(0, 2) === 'BM' || at(4, 8) === 'ftyp' || at(0, 3) === 'II*' || at(0, 3) === 'MM\0'))) return 'photo';
    if (/^(docx?|pptx?|odt|pages|zip|rtf)$/.test(ext)) return 'other';
    if (at(0, 2) === 'PK' || (b[0] === 0xD0 && b[1] === 0xCF) || /^xls[xmb]?$/.test(ext)) return 'excel';
    return binary ? 'other' : 'text';
}

async function readFileTable(file, sheet) {
    const buf = await file.arrayBuffer();
    const kind = fileKind(file?.name, buf);
    if (kind === 'photo' || kind === 'pdf') {
        throw Object.assign(new Error(`This is a ${kind === 'pdf' ? 'PDF' : 'photo'}. Reading photos and PDFs is not turned on here. Use an Excel or CSV file, or "Credit a subject".`), { scan: true });
    }
    if (kind === 'other') throw new Error('This kind of file cannot be read. Use a photo, a PDF, or an Excel or CSV file. A Word file can be saved as PDF first.');
    if (kind === 'excel') {
        const X = (typeof XLSX !== 'undefined' ? XLSX : null) ?? (typeof globalThis !== 'undefined' ? globalThis.XLSX : null);
        if (!X) throw new Error('This page cannot read Excel files. Save the file as CSV and try again.');
        const wb = X.read(buf, { type: 'array' });
        const name = wb.SheetNames.includes(sheet) ? sheet : (wb.SheetNames.find(n => (X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }).length)) ?? wb.SheetNames[0]);
        const table = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
        table.sheets = wb.SheetNames; table.sheet = name;        // a workbook can hold several sheets: the page offers the others
        return table;
    }
    return parseCsv(new TextDecoder('utf-8').decode(buf));
}

/* ---------------------------------------------------------------------------------------------- the database

   Each method resolves with plain data or throws an Error whose message is fit to show. */
function supabaseApi(sb) {
    const need = ({ data, error }) => { if (error) throw new Error(error.message || 'Something went wrong.'); return data; };
    return {
        async getStudent(id) {
            return need(await sb.from('university_student')
                .select('id, first_name, last_name, student_type, previous_program, claimed_type, claimed_previous_program, declared_path, prospectus_id, program_id, year_level').eq('id', id).maybeSingle());
        },
        async listCredits(id) {
            return need(await sb.from('subject_credit')
                .select('id, subject_id, origin_kind, origin_name, old_code, old_title, grade_number, reason, credited_at, revoked_at, revoke_reason, subject:subject_id (code, title, units)')
                .eq('student_id', id).order('credited_at', { ascending: false })) ?? [];
        },
        /* Active subjects of the student's curriculum that the student has not passed yet. */
        async listSubjects(id, prospectusId) {
            if (!prospectusId) return [];
            const [subs, passed] = await Promise.all([
                sb.from('subject').select('id, code, title, units, lec_units, lab_units, year_level, term').eq('prospectus_id', prospectusId).eq('is_active', true)
                    .order('year_level').order('term').order('code'),
                sb.from('academic_record').select('subject_id').eq('student_id', id).eq('status', 'PASSED'),
            ]);
            const done = new Set((need(passed) ?? []).map(r => r.subject_id));
            return (need(subs) ?? []).filter(s => !done.has(s.id));
        },
        /* The subjects of the curriculum the student has already passed or had credited (a credit is stored as a PASSED row). Read-only. */
        async listPassed(id, prospectusId) {
            if (!prospectusId) return [];
            const [subs, rec] = await Promise.all([
                sb.from('subject').select('id, code, title, units').eq('prospectus_id', prospectusId).eq('is_active', true),
                sb.from('academic_record').select('subject_id, record_source').eq('student_id', id).eq('status', 'PASSED'),
            ]);
            const how = new Map((need(rec) ?? []).map(r => [r.subject_id, r.record_source]));
            return (need(subs) ?? []).filter(s => how.has(s.id)).map(s => ({ ...s, source: how.get(s.id) === 'credited' ? 'credited' : 'taken' }));
        },
        async suggest(id, code, title) {
            return need(await sb.rpc('suggest_credit_matches', { p_student: id, p_old_code: code, p_old_title: title })) ?? [];
        },
        async credit(a) {
            return need(await sb.rpc('registrar_credit_subject', {
                p_student: a.studentId, p_subject_id: a.subjectId, p_origin_kind: a.kind, p_origin_name: a.origin,
                p_old_code: a.oldCode, p_old_title: a.oldTitle, p_number: a.number === '' || a.number == null ? null : Number(a.number),
                p_reason: a.reason, p_remember: a.remember !== false, p_old_subject_id: a.oldSubjectId ?? null,
            }));
        },
        async revoke(creditId, reason) { return need(await sb.rpc('registrar_revoke_credit', { p_credit_id: creditId, p_reason: reason })); },
        /* The remembered pair behind a credit (subject_equivalent), and forgetting it (db/163). */
        async findMatch(c) {
            const rows = need(await sb.from('subject_equivalent').select('id, old_title').eq('old_code', c.old_code).eq('subject_id', c.subject_id)) ?? [];
            return rows.find(r => squash(r.old_title).toLowerCase() === squash(c.old_title).toLowerCase())?.id ?? null;
        },
        async forgetMatch(id) { return need(await sb.rpc('remove_subject_equivalent', { p_id: id })); },
        async askRevoke(creditId, note) { return need(await sb.rpc('dept_request_credit_revoke', { p_credit_id: creditId, p_note: note })); },
        async setType(id, type, previous, reason) {
            return need(await sb.rpc('registrar_set_student_type', {
                p_student: id, p_type: type, p_previous_program: previous || null, p_reason: reason || null }));
        },
        async countOnCurriculum(prospectusId) {
            if (!prospectusId) return null;
            return need(await sb.rpc('curriculum_student_count', { p_prospectus: prospectusId }));
        },
        /* db/154: the student's own answer when requesting the account */
        async resolveClaim(id, accept, previous, reason) {
            return need(await sb.rpc('registrar_resolve_claim', { p_student: id, p_accept: accept, p_previous_program: previous || null, p_reason: reason || null }));
        },
        /* db/152 */
        async creditMany(a) {
            return need(await sb.rpc('registrar_credit_many', { p_student: a.studentId, p_origin_kind: a.kind, p_origin_name: a.origin, p_reason: a.reason, p_items: a.items }));
        },
        /* the AI reader (supabase/functions/analyze-tor): it only reads and suggests */
        canReadTor: globalThis.CURRICULOGIC?.TOR_SCAN === true,
        async readTor(body) {
            // Only scripts/local-app.mjs sets this address: the same reader, running on the developer's own computer.
            const local = globalThis.CURRICULOGIC?.TOR_SCAN_URL;
            if (local) {
                const res = await fetch(local, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
                const answer = await res.json().catch(() => null);
                if (!res.ok || !answer) throw new Error(answer?.error || 'The transcript could not be read. Try again.');
                return answer;
            }
            const { data, error } = await sb.functions.invoke('analyze-tor', { body });
            if (error) {
                const said = await error.context?.json?.().catch(() => null);
                throw new Error(said?.error || 'The transcript could not be read. Try again.');
            }
            return data;
        },
        /* db/151 */
        async listMoveTargets(id) { return need(await sb.rpc('registrar_shift_targets', { p_student: id })) ?? []; },
        async shift(id, prospectusId, reason) { return need(await sb.rpc('registrar_shift_student', { p_student: id, p_prospectus: prospectusId, p_reason: reason })); },
        async oldRecords(id) { return need(await sb.rpc('shiftee_old_records', { p_student: id })) ?? []; },
    };
}

/* A stand-in that keeps everything in memory, for the preview page and for tests. `seed` may give { type, previous, subjects, credits, count }. */
function memoryApi(seed = {}) {
    const st = {
        type: seed.type ?? 'regular', previous: seed.previous ?? null, path: seed.path ?? 'existing', claimed: seed.claimed ?? null, claimedPrevious: seed.claimedPrevious ?? null,
        subjects: seed.subjects ?? [
            { id: 1, code: 'CS 101', title: 'Introduction to Computing', units: 3 },
            { id: 2, code: 'CS 102', title: 'Computer Programming 1', units: 3 },
            { id: 3, code: 'MA 101', title: 'College Algebra', units: 3 },
        ],
        credits: seed.credits ?? [], nextId: 100, count: seed.count ?? 34, log: [], asks: [],
        targets: seed.targets ?? [{ prospectus_id: 2, program_id: 2, program_name: 'BS Information Systems', curriculum: '2024-2025' }],
        old: seed.old ?? [], moved: false, program: seed.program ?? 'BS Information Technology',
    };
    const fail = (m) => { throw new Error(m); };
    return {
        state: st,
        async getStudent() { return { id: 's1', student_type: st.type, previous_program: st.previous, claimed_type: st.claimed, claimed_previous_program: st.claimedPrevious, declared_path: st.path, prospectus_id: 1, program_id: 1, year_level: seed.year ?? 1 }; },
        async findMatch(c) { return (seed.pairs ?? []).find(p => p.old_code === c.old_code && p.subject_id === c.subject_id)?.id ?? null; },
        async forgetMatch(id) { seed.pairs = (seed.pairs ?? []).filter(p => p.id !== id); st.log.push('forget'); },
        async resolveClaim(id, accept, previous, reason) {
            if (!st.claimed) throw new Error('This student has nothing waiting to be confirmed.');
            if (accept) { st.type = st.claimed; st.previous = st.claimed === 'shiftee' ? (previous || st.claimedPrevious || null) : null; if (st.claimed === 'shiftee' && !st.previous) throw new Error('Name the programme the student shifted from.'); }
            else if (!reason) throw new Error('Give the reason for dismissing it, in words (5 to 300 characters).');
            st.claimed = null; st.claimedPrevious = null; st.log.push(accept ? 'confirm' : 'dismiss'); return { ok: true, accepted: !!accept };
        },
        async listCredits() { return st.credits.map(c => ({ ...c, subject: st.subjects.find(s => s.id === c.subject_id) })); },
        async listSubjects() { return st.subjects.filter(s => !st.credits.some(c => !c.revoked_at && c.subject_id === s.id)); },
        async listPassed() { return st.subjects.filter(s => st.credits.some(c => !c.revoked_at && c.subject_id === s.id)).map(s => ({ ...s, source: 'credited' })); },
        async suggest(id, code, title) {
            const t = squash(title).toLowerCase(); const c = squash(code).toUpperCase().replace(/\s+/g, '');
            return st.subjects.filter(s => !st.credits.some(x => !x.revoked_at && x.subject_id === s.id)).map(s => {
                const sameTitle = t && s.title.toLowerCase() === t; const sameCode = c && s.code.toUpperCase().replace(/\s+/g, '') === c;
                const similar = t.length >= 4 && (s.title.toLowerCase().includes(t) || t.includes(s.title.toLowerCase()));
                const score = (sameTitle ? 60 : 0) + (sameCode ? 30 : 0) + (similar ? 10 : 0);
                return { subject_id: s.id, code: s.code, title: s.title, units: s.units, score, why: sameTitle ? 'Same title' : sameCode ? 'Same code' : 'Similar title' };
            }).filter(m => m.score > 0).sort((a, b) => b.score - a.score);
        },
        async credit(a) {
            if (st.credits.some(c => !c.revoked_at && c.subject_id === a.subjectId)) fail('The student has already passed this subject.');
            const from = st.old.find(o => o.subject_id === a.oldSubjectId); if (from) from.carried = true;
            st.credits.push({ id: st.nextId++, subject_id: a.subjectId, origin_kind: a.kind, origin_name: squash(a.origin), old_code: squash(a.oldCode).toUpperCase(),
                old_title: squash(a.oldTitle), grade_number: a.number === '' || a.number == null ? null : Number(a.number), reason: squash(a.reason),
                credited_at: new Date().toISOString(), revoked_at: null, revoke_reason: null });
            st.log.push('credit'); return { ok: true };
        },
        async revoke(id, reason) {
            const c = st.credits.find(x => x.id === id); if (!c || c.revoked_at) fail('That credit was already revoked.');
            c.revoked_at = new Date().toISOString(); c.revoke_reason = squash(reason); st.log.push('revoke'); return { ok: true };
        },
        async askRevoke(id, note) {
            const c = st.credits.find(x => x.id === id); if (!c || c.revoked_at) fail('That credit was already revoked.');
            st.asks.push({ id, note: squash(note) }); return { ok: true };
        },
        async setType(id, type, previous, reason) {
            if (type === 'shiftee' && !squash(previous)) fail('Name the programme the student shifted from.');
            const prev = type === 'shiftee' ? squash(previous) : null;
            if (st.type !== 'regular' && (type !== st.type || prev !== (st.previous ?? null)) && !inWords(squash(reason))) fail('Give the reason for changing the type, in words (5 to 300 characters).');
            st.type = type; st.previous = prev; st.log.push('type'); st.claimed = null; return { ok: true, changed: true };
        },
        async countOnCurriculum() { return st.count; },
        async creditMany(a) {
            let credited = 0; const failed = [];
            for (const it of a.items) {
                try {
                    await this.credit({ studentId: a.studentId, subjectId: it.subject_id, kind: a.kind, origin: a.origin, oldCode: it.old_code, oldTitle: it.old_title, number: it.number ?? '', reason: a.reason, oldSubjectId: it.old_subject_id });
                    credited++;
                } catch (e) { failed.push({ old_code: it.old_code, message: e.message }); }
            }
            st.log.push('many'); return { ok: true, credited, failed };
        },
        canReadTor: !!seed.tor,
        async readTor() { return seed.tor; },
        async listMoveTargets() { return st.moved ? [] : st.targets; },
        async shift(id, prospectusId, reason) {
            const t = st.targets.find(x => x.prospectus_id === Number(prospectusId)); if (!t) fail('Choose the active curriculum of the programme the student moves to.');
            st.type = 'shiftee'; st.previous = st.program; st.program = t.program_name; st.moved = true; st.log.push('shift');
            if (!st.old.length) st.old = [{ record_id: 1, subject_id: 501, code: 'IT 101', title: 'Introduction to Computing', units: 3, grade: '1.75', grade_points: 1.75, taken_year: 2025, taken_term: 1, carried: false },
                { record_id: 2, subject_id: 502, code: 'IT 102', title: 'Discrete Mathematics', units: 3, grade: '2.00', grade_points: 2, taken_year: 2025, taken_term: 1, carried: false }];
            return { ok: true, advisers_removed: 1, from: st.previous, to: t.program_name };
        },
        async oldRecords() { return st.old; },
    };
}

/* ---------------------------------------------------------------------------------------------- the screen */
function mount(opts) {
    const { api, studentId, container, onChange } = opts;
    const dept = opts.role === 'dept';
    const canScan = dept && !!api.canReadTor && !!globalThis.CurriculogicTorScan;
    const S = {
        bulk: { open: false, stage: 'form', origin: '', reason: '', fileName: '', table: null, rows: [], error: '' },
        typeReason: '', dismissing: false, claimReason: '', claimPrev: '', oldOpen: null, asking: null, askNote: '', targets: [], old: [], moving: false, moveConfirm: false, move: { prospectusId: '', reason: '' },
        student: null, credits: [], subjects: [], matches: null, busy: false,
        form: { kind: 'school', origin: '', oldCode: '', oldTitle: '', number: '', subjectId: '', reason: '', oldSubjectId: '' },
        open: false, confirming: false, forget: null, revoking: null, revokeReason: '',
        type: 'regular', previous: '', count: null, msg: '', msgBad: false, loaded: false, loadError: '',
    };

    const say = (text, bad = false) => { S.msg = text; S.msgBad = bad; };
    const subjectById = (id) => S.subjects.find(s => String(s.id) === String(id));

    const liveCredits = () => S.credits.filter(c => !c.revoked_at);
    const creditedUnits = () => liveCredits().reduce((t, c) => t + (Number(c.subject?.units) || 0), 0);

    /* Everything open at a glance: the type, what is credited, and where the student comes from. */
    function summaryBlock() {
        const st = S.student ?? {};
        const type = st.student_type ?? 'regular';
        const path = st.declared_path === 'new' ? 'Registered as a new student' : st.declared_path === 'existing' ? 'Registered with an existing record' : '';
        const n = liveCredits().length;
        const u = Math.round(creditedUnits() * 100) / 100;
        return `
        <div class="cr-summary">
            <span class="pill ${type === 'regular' ? 'muted' : 'info'}">${esc(typeLabel(type))}</span>
            ${type === 'shiftee' && st.previous_program ? `<span class="cr-stat">from <b>${esc(st.previous_program)}</b></span>` : ''}
            <span class="cr-stat"><b>${n}</b> credited subject${n === 1 ? '' : 's'}${n ? ` · <b>${esc(u)}</b> units` : ''}</span>
            ${path ? `<span class="cr-stat dim">${esc(path)}</span>` : ''}
        </div>`;
    }

    /* What the student said about themselves when requesting the account. Only a claim: the Registrar confirms it or dismisses it. */
    function claimBlock() {
        const st = S.student ?? {};
        if (!st.claimed_type) return '';
        const label = typeLabel(st.claimed_type);
        const lower = label.toLowerCase();
        const from = st.claimed_type === 'shiftee' && st.claimed_previous_program ? ` (from <b>${esc(st.claimed_previous_program)}</b>)` : '';
        if (dept) return `<div class="cr-claim"><i class="fa-solid fa-circle-question" aria-hidden="true"></i> <span><b>The student says they are a ${esc(lower)}</b>${from}. The Registrar confirms it.</span></div>`;
        const needPrev = st.claimed_type === 'shiftee' && !squash(st.claimed_previous_program);
        return `
        <div class="cr-claim" role="group" aria-label="The student's own answer">
            <div><i class="fa-solid fa-circle-question" aria-hidden="true"></i> <span><b>The student says they are a ${esc(lower)}</b>${from} when they requested the account. Check their papers, then confirm it or dismiss it.</span></div>
            ${S.dismissing
                ? `<div class="cr-revoke"><input type="text" maxlength="300" data-cr="claim-reason" value="${esc(S.claimReason)}" placeholder="Why is it dismissed? (optional)">
                    <button type="button" class="btn-small" data-cr="claim-dismiss-yes"${S.busy ? ' disabled' : ''}>Dismiss it</button>
                    <button type="button" class="btn-small" data-cr="claim-dismiss-no">Back</button></div>`
                : `${needPrev ? `<label class="cr-field"><span>Programme they shifted from</span><input type="text" maxlength="120" data-cr="claim-prev" value="${esc(S.claimPrev)}" placeholder="For example, BS Information Systems"></label>` : ''}
                    <div class="cr-actions"><button type="button" class="btn-accent" data-cr="claim-yes"${S.busy ? ' disabled' : ''}>Confirm as ${esc(lower)}</button>
                        <button type="button" class="btn-small" data-cr="claim-dismiss">Not a ${esc(lower)}</button></div>`}
        </div>`;
    }

    function typeBlock() {
        const st = S.student ?? {};
        const changed = S.type !== (st.student_type ?? 'regular') || (S.type === 'shiftee' && squash(S.previous) !== squash(st.previous_program));
        const needsReason = changed && (st.student_type ?? 'regular') !== 'regular';   // changing a tag that is already set
        return `
        <div class="cr-typebar">
            <label class="cr-field"><span>Student type</span>
                <select data-cr="type">${TYPES.map(([v, l]) => `<option value="${v}"${S.type === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
            ${S.type === 'shiftee' ? `<label class="cr-field cr-grow"><span>Shifted from (programme)</span>
                <input type="text" maxlength="120" data-cr="prev" value="${esc(S.previous)}" placeholder="For example, BS Information Systems"></label>` : ''}
            ${needsReason ? `<label class="cr-field cr-grow"><span>Why is the type changing? (optional)</span>
                <input type="text" maxlength="300" data-cr="type-reason" value="${esc(S.typeReason)}" placeholder="For example, The papers show a regular student"></label>` : ''}
            <button type="button" class="btn-small" data-cr="save-type"${changed && !S.busy ? '' : ' disabled'}>Save type</button>
        </div>
        ${S.type === 'regular' && liveCredits().length && !st.claimed_type
            ? `<p class="cr-hint"><i class="fa-solid fa-lightbulb" aria-hidden="true"></i> This student has credited subjects but is marked Regular. If they came from another school or programme, set the type so the Students list can find them.</p>` : ''}
        ${S.type === 'returnee' && S.count != null
            ? `<p class="cr-note">A returnee stays on the curriculum they followed if other students still follow it: ${esc(S.count)} approved student${S.count === 1 ? ' is' : 's are'} on this curriculum now.</p>`
            : ''}`;
    }

    const panelHead = (title, closeKey, sub) => `
        <div class="cr-panel-head"><div><h4>${title}</h4>${sub ? `<p class="cr-note">${sub}</p>` : ''}</div>
            <button type="button" class="cr-x" data-cr="${closeKey}" aria-label="Close">&times;</button></div>`;

    const steps = (active) => `<ol class="cr-steps" aria-label="Steps">${['File', 'Check', 'Confirm'].map((s, i) =>
        `<li class="${i + 1 === active ? 'on' : i + 1 < active ? 'done' : ''}"><b>${i + 1}</b> ${s}</li>`).join('')}</ol>`;

    /* The ways to add to a student's credits, in one row. Pressing one again closes it. With the scan on, one button takes every kind of file:
       photos and PDFs are read there, and a spreadsheet goes on to the upload form. */
    function toolbar() {
        const b = (key, icon, label, on, cls) => `<button type="button" class="${cls}${on ? ' on' : ''}" data-cr="${key}" aria-pressed="${on ? 'true' : 'false'}"><i class="fa-solid ${icon}" aria-hidden="true"></i> ${label}</button>`;
        return `<div class="cr-toolbar">
            ${b('open', 'fa-plus', 'Credit a subject', S.open, 'btn-small')}
            ${b(canScan ? 'scan-open' : 'bulk-open', 'fa-file-arrow-up', 'Upload a transcript', !!S.scan || S.bulk.open, 'btn-small')}
            ${S.targets.length ? b('move-open', 'fa-right-left', 'Move to another programme', S.moving, 'btn-small') : ''}
        </div>`;
    }

    function moveBlock() {
        if (dept || !S.targets.length || !S.moving) return '';
        const m = S.move; const t = S.targets.find(x => String(x.prospectus_id) === String(m.prospectusId));
        return `
        <div class="cr-form cr-panel">
            ${panelHead('Move to another programme (shiftee)', 'move-close', 'The student keeps their ID and old grades, and becomes a shiftee on the new curriculum.')}
            <div class="cr-grid">
                <label class="cr-field cr-grow"><span>Moves to</span>
                    <select data-cr="m-target"><option value="">Choose…</option>${S.targets.map(x => `
                        <option value="${esc(x.prospectus_id)}"${String(m.prospectusId) === String(x.prospectus_id) ? ' selected' : ''}>${esc(x.program_name)} · curriculum ${esc(x.curriculum)}</option>`).join('')}</select></label>
                <label class="cr-field cr-grow"><span>Reason (optional)</span>
                    <input type="text" maxlength="300" data-cr="m-reason" value="${esc(m.reason)}" placeholder="For example, Approved shift request, 1st semester"></label>
            </div>
            ${S.moveConfirm && t ? `
            <div class="cr-confirm" role="alertdialog" aria-label="Confirm the move">
                <p><b>Move this student to ${esc(t.program_name)}</b> (curriculum ${esc(t.curriculum)})? The student becomes a shiftee on the new curriculum and starts at year 1 again.
                    Old grades stay on the record. Advisers who do not cover the new programme are taken off. The old and new Dean and the student are told.
                    A plan or an overload request waiting this term must be settled first.</p>
                <div class="cr-actions"><button type="button" class="btn-accent" data-cr="move-yes"${S.busy ? ' disabled' : ''}>Yes, move the student</button>
                    <button type="button" class="btn-small" data-cr="move-no">Go back</button></div>
            </div>`
            : `<div class="cr-actions"><button type="button" class="btn-accent" data-cr="move-continue">Continue</button>
                <button type="button" class="btn-small" data-cr="move-close">Cancel</button></div>`}
        </div>`;
    }

    const templateButton = '<button type="button" class="btn-small" data-cr="bulk-template"><i class="fa-solid fa-file-arrow-down" aria-hidden="true"></i> Download sample template</button>';

    /* F2: the note above the table or the file choice, when the file is a grade file. */
    function gradeNote(B) {
        const note = gradeFileNote(B.table);
        if (!note) return '';
        const link = typeof document !== 'undefined' && document.querySelector?.('[data-view="grades"]') ? ' <a href="#grades" data-view="grades"><b>Open Grade upload</b></a>' : '';
        return `<p class="cr-alert" role="alert"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> <span><b>Is this the right file?</b> ${esc(note)}${link}</span></p>`;
    }

    /* A: one subject per line, found by typing a code or a word. The closest subjects come first. */
    function bulkList(r) {
        const qs = squash(r.pickQ).toLowerCase().split(' ').filter(Boolean), flat = (x) => x.replace(/[^a-z0-9]/g, '');
        const like = globalThis.CurriculogicTorScan?.likeness ?? (() => 0);
        const near = new Set((r.matches ?? []).map(m => String(m.subject_id)));
        const hit = (s) => { const h = `${s.code} ${s.title}`.toLowerCase(), hf = flat(h); return qs.every(w => h.includes(w) || hf.includes(flat(w))); };
        const list = S.subjects.filter(s => !qs.length || hit(s)).map(s => ({ s, sc: (near.has(String(s.id)) ? 1 : 0) + (r.noTitle ? 0 : like(r.title, s.title)) }))
            .sort((a, b) => b.sc - a.sc || String(a.s.code).localeCompare(String(b.s.code)));
        return { total: list.length, shown: list.slice(0, qs.length ? 12 : 8), all: S.subjects.length };
    }
    function bulkOptions(r, i) {
        const { total, shown, all } = bulkList(r);
        const items = shown.map(({ s, sc }) => `<li><button type="button" data-cr="b-opt" data-i="${i}" data-id="${esc(s.id)}"><span class="mono">${esc(s.code)}</span> ${esc(s.title)} <span class="dim">(${esc(s.units)} units)</span>${sc >= 0.5 ? ' <em class="cr-near">Close to the line</em>' : ''}</button></li>`).join('');
        const more = total > shown.length ? `<li class="dim cr-more">${total - shown.length} more of ${all}. Type a code or a word to narrow the list.</li>` : '';
        const empty = !total ? '<li class="dim cr-more">No subject matches. Try a code such as IT-SAD, or a word of the title.</li>' : '';
        const has = (S.passed ?? []).length;
        const hid = has ? `<li class="dim cr-more"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> ${has === 1 ? '1 subject is' : has + ' subjects are'} not listed: the student already has a grade for ${has === 1 ? 'it' : 'them'}.</li>` : '';
        return items + more + empty + hid;
    }
    function bulkCell(r, i) {
        if (r.state !== 'pass') return '<span class="dim">Skipped</span>';
        const sub = r.subjectId ? S.subjects.find(s => String(s.id) === String(r.subjectId)) : null;
        const pill = r.why ? ` <span class="pill info">${esc(r.why)}</span>` : '';
        if (sub && !r.pickOpen) return `<div class="cr-picked"><span><b class="mono">${esc(sub.code)}</b> ${esc(sub.title)}</span>${pill}<button type="button" class="btn-small" data-cr="b-change" data-i="${i}">Change</button></div>`;
        if (r.have && !r.pickOpen) return `<div class="cr-picked cr-have"><span><i class="fa-solid fa-clipboard-check" aria-hidden="true"></i> ${(r.have.source === 'credited') ? 'Already credited' : 'Already passed'} here: <b class="mono">${esc(r.have.code)}</b> ${esc(r.have.title)}. It cannot be credited twice.</span><button type="button" class="btn-small" data-cr="b-change" data-i="${i}">Pick another</button></div>`;
        if (!r.pickOpen) return `<button type="button" class="btn-small" data-cr="b-change" data-i="${i}"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Choose a subject</button>`;
        return `<div class="cr-combo"><input type="search" data-cr="b-q" data-i="${i}" value="${esc(r.pickQ ?? '')}" placeholder="Search: a code or a word" autocomplete="off" aria-label="Search the subject for line ${esc(r.line)}">
            <ul class="cr-opts" data-cr-opts="${i}">${bulkOptions(r, i)}</ul>
            <button type="button" class="btn-small cr-keep" data-cr="b-keep" data-i="${i}">${sub || r.have ? 'Keep it as it is' : 'Close'}</button></div>`;
    }
    const chooseBulk = (r, id) => { r.subjectId = String(id); r.include = true; r.why = ''; r.suggested = false; r.have = null; r.pickOpen = false; r.pickQ = ''; S.bulk.stage = 'preview'; paint(); };

    function bulkBlock() {
        if (!S.bulk.open) return '';
        const B = S.bulk;
        const ready = B.rows.filter(r => r.include && r.subjectId);
        const skipped = B.rows.filter(r => r.state === 'fail').length;
        const need = B.rows.filter(r => r.state === 'pass' && !r.subjectId && !r.have).length;
        const sugg = B.rows.filter(r => r.state === 'pass' && r.subjectId && r.suggested && !r.include).length;
        const haveN = B.rows.filter(r => r.state === 'pass' && r.have && !r.subjectId).length;
        const bad = B.rows.filter(r => r.state === 'bad').length;
        if (B.stage === 'form') return `
        <div class="cr-form cr-panel">
            ${panelHead('Upload a transcript', 'bulk-close')}
            ${steps(1)}
            ${gradeNote(B)}
            <p class="cr-note">One line per subject the student passed at the other school: the code, the descriptive title, the units and the grade. A column with the code it counts for here is used when you have it.
                Grades from 1.00 to 3.00 are kept as CRD 1.75; a blank grade or P becomes CRD; anything above 3.00, F, INC, DRP or W is skipped. CSV or Excel, at most ${MAX_BULK} subjects.</p>
            <div class="cr-grid">
                <label class="cr-field cr-grow"><span>School (optional)</span><input type="text" maxlength="120" data-cr="b-origin" value="${esc(B.origin)}" placeholder="For example, Cebu Institute of Technology"></label>
                <label class="cr-field cr-grow"><span>Reason (optional)</span><input type="text" maxlength="300" data-cr="b-reason" value="${esc(B.reason)}" placeholder="For example, Transcript of records checked"></label>
            </div>
            ${B.fileName ? `<p class="cr-note cr-picked"><i class="fa-solid fa-file-circle-check" aria-hidden="true"></i> <b>${esc(B.fileName)}</b> · ${readCreditTable(B.table, B.map).length} subject${readCreditTable(B.table, B.map).length === 1 ? '' : 's'} read. Choose another file below to replace it.</p>` : ''}
            ${B.table ? columnsBlock(B) : ''}
            <label class="cr-field"><span>${B.fileName ? 'Replace the file' : canScan ? 'File (photo, PDF, Excel or CSV)' : 'File (.csv, .xlsx, .xls)'}</span><input type="file"${canScan ? ' multiple' : ''} accept="${canScan ? 'image/*,.heic,.heif,.avif,.pdf,application/pdf,' : ''}.csv,.xlsx,.xls" data-cr="b-file"></label>
            ${canScan ? '' : `<p class="cr-note">${templateButton} Replace the example lines with the student's subjects.</p>`}
            ${FILE_HELP}
            ${B.reading ? `<p class="cr-note" role="status"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Reading ${esc(B.reading)}…</p>` : ''}
            ${B.error ? `<p class="msg bad">${esc(B.error)}</p>` : ''}
            <p class="cr-note" data-cr="b-next" role="status"><b>${esc(nextStep(B))}</b></p>
            <div class="cr-actions"><button type="button" class="btn-accent" data-cr="bulk-check"${S.busy ? ' disabled' : ''}>Check the file</button>
                <button type="button" class="btn-small" data-cr="bulk-close">Cancel</button></div>
        </div>`;
        return `
        <div class="cr-form cr-panel">
            ${panelHead('Check the transcript', 'bulk-close')}
            ${steps(B.stage === 'confirm' ? 3 : 2)}
            <p class="cr-note">${squash(B.origin) ? esc(B.origin) + ' · ' : ''}${B.rows.length} line${B.rows.length === 1 ? '' : 's'}: <b>${ready.length} ready</b>${sugg ? `, ${sugg} suggested (tick to credit)` : ''}${haveN ? `, ${haveN} already on the student's record` : ''}${need ? `, ${need} need a subject` : ''}${skipped ? `, ${skipped} not passing (skipped)` : ''}${bad ? `, ${bad} to fix in the file` : ''}.
                Choose the subject for each line, or untick a line to leave it out.</p>
            ${gradeNote(B)}
            ${sugg ? `<p class="cr-note"><button type="button" class="btn-small" data-cr="b-tick"><i class="fa-solid fa-check-double" aria-hidden="true"></i> Tick the ${sugg} suggested ${sugg === 1 ? 'line' : 'lines'}</button> Check each suggestion first.</p>` : ''}
            <div class="table-wrap"><table class="data-table">
                <thead><tr><th></th><th>Old code</th><th>Old title</th><th class="num">Grade</th><th>Counts for here</th></tr></thead>
                <tbody>${B.rows.map((r, i) => `
                    <tr class="${r.state === 'pass' ? '' : 'cr-revoked'}">
                        <td>${r.state === 'pass' ? `<input type="checkbox" data-cr="b-inc" data-i="${i}"${r.include ? ' checked' : ''}${r.subjectId ? '' : ' disabled'} aria-label="Credit line ${esc(r.line)}">` : ''}</td>
                        <td class="mono">${esc(r.code)}</td><td>${r.noTitle ? '<span class="dim">Not in the file</span>' : esc(r.title)}${r.note ? `<span class="row-sub">${esc(r.note)}</span>` : ''}</td>
                        <td class="num">${esc(r.number != null ? 'CRD ' + Number(r.number).toFixed(2) : (r.state === 'pass' ? 'CRD' : r.gradeText || '—'))}</td>
                        <td>${bulkCell(r, i)}</td>
                    </tr>`).join('')}</tbody></table></div>
            ${B.stage === 'confirm' ? `
            <div class="cr-confirm" role="alertdialog" aria-label="Confirm the credits">
                <p><b>Credit ${ready.length} subject${ready.length === 1 ? '' : 's'}</b> ${squash(B.origin) ? 'from ' + esc(squash(B.origin)) : 'from the transcript'}? They count as passed at once, the student and the Dean get one notice, and prerequisites that need them are open.
                    You can take any credit back later with a reason.</p>
                <div class="cr-actions"><button type="button" class="btn-accent" data-cr="bulk-yes"${S.busy ? ' disabled' : ''}>Yes, credit them</button>
                    <button type="button" class="btn-small" data-cr="bulk-no">Go back</button></div>
            </div>`
            : `<div class="cr-actions"><button type="button" class="btn-accent" data-cr="bulk-credit"${ready.length && !S.busy ? '' : ' disabled'}>Credit ${ready.length} subject${ready.length === 1 ? '' : 's'}</button>
                <button type="button" class="btn-small" data-cr="bulk-back">Choose another file</button>
                <button type="button" class="btn-small" data-cr="bulk-close">Cancel</button></div>`}
        </div>`;
    }

    /* The old programme's passed subjects: a section of its own, folded away once everything has been carried over. */
    function oldBlock() {
        if (dept || !S.old.length) return '';
        const left = S.old.filter(o => !o.carried).length;
        const open = S.oldOpen == null ? left > 0 : S.oldOpen;
        return `
        <section class="cr-section">
            <div class="cr-head"><h4>Passed in the old programme</h4><span class="cr-count">${S.old.length}</span>
                <span class="cr-stat dim">${left ? `${left} left to carry over` : 'All carried over'}</span>
                <div class="cr-toolbar inline"><button type="button" class="btn-small" data-cr="old-toggle" aria-expanded="${open ? 'true' : 'false'}">${open ? 'Hide' : 'Show'}</button></div></div>
            ${open ? `
            <p class="cr-note">Read-only history. Carry a subject over to credit it in the new curriculum.</p>
            <ul class="cr-list">${S.old.map(o => `
                <li class="cr-item cr-item-old">
                    <div class="cr-main"><div class="cr-title"><span class="mono">${esc(o.code)}</span> <span>${esc(o.title)}</span></div>
                        <div class="cr-meta">${esc(o.units ?? '—')} units · grade ${esc(o.grade_points != null ? Number(o.grade_points).toFixed(2) : (o.grade ?? '—'))}</div></div>
                    <div class="cr-act">${o.carried ? '<span class="pill ok">Carried over</span>'
                        : `<button type="button" class="btn-small" data-cr="carry" data-id="${esc(o.subject_id)}">Carry over</button>`}</div>
                </li>`).join('')}</ul>` : ''}
        </section>`;
    }

    function creditItem(c) {
        const revoked = !!c.revoked_at;
        const action = revoked ? '<span class="pill muted">Revoked</span>'
            : S.revoking === c.id
                ? `<div class="cr-revoke"><input type="text" maxlength="300" data-cr="revoke-reason" value="${esc(S.revokeReason)}" placeholder="Why is it taken back? (optional)">
                    <button type="button" class="btn-small" data-cr="revoke-yes">Take it back</button>
                    <button type="button" class="btn-small" data-cr="revoke-no">Keep it</button></div>`
                : `<button type="button" class="btn-small" data-cr="revoke" data-id="${c.id}">Revoke</button>`;
        return `
        <li class="cr-item${revoked ? ' cr-revoked' : ''}">
            <div class="cr-main">
                <div class="cr-title"><span class="mono">${esc(c.subject?.code ?? '')}</span> <span>${esc(c.subject?.title ?? '')}</span></div>
                <div class="cr-meta">${c.origin_name === NO_ORIGIN && squash(c.old_code).toUpperCase() === squash(c.subject?.code).toUpperCase()
                    ? 'Credited from another school or programme' : `From <b>${esc(c.origin_name)}</b> · ${esc(c.old_code)} ${esc(c.old_title)}`}</div>
                <div class="cr-why">${c.reason && c.reason !== NO_REASON ? esc(c.reason) + ' · ' : ''}${esc(when(c.credited_at))}${revoked ? ` · <b>Revoked ${esc(when(c.revoked_at))}</b>: ${esc(c.revoke_reason ?? '')}` : ''}</div>
            </div>
            <div class="cr-grade"><span class="pill ${revoked ? 'muted' : 'ok'}">${esc(gradeOf(c))}</span></div>
            <div class="cr-act">${action}</div>
        </li>`;
    }

    function creditRows() {
        // A credit that was taken back is not listed: it stays recorded in the database, but the list shows what counts now.
        if (!liveCredits().length) return '<div class="cr-empty">No subject has been credited to this student.</div>';
        return `<ul class="cr-list">${liveCredits().map(creditItem).join('')}</ul>`;
    }

    /* The subjects to choose from: the search box narrows them; suggested ones come first. */
    function pickList() {
        const f = S.form;
        const words = squash(f.q ?? '').toLowerCase().split(' ').filter(Boolean);
        const why = new Map((S.matches ?? []).map(m => [String(m.subject_id), m.why]));
        const found = S.subjects.filter(s => words.every(w => `${s.code} ${s.title}`.toLowerCase().includes(w)))
            .sort((a, b) => (why.has(String(b.id)) ? 1 : 0) - (why.has(String(a.id)) ? 1 : 0));
        if (!found.length) return '<p class="cr-note">No subject matches that search.</p>';
        return found.map(s => `
            <label class="cr-match"><input type="radio" name="cr-pick" data-cr="pick" value="${esc(s.id)}"${String(f.subjectId) === String(s.id) ? ' checked' : ''}>
                <span><b class="mono">${esc(s.code)}</b> ${esc(s.title)} <span class="dim">${esc(s.units)} units</span></span>
                ${why.has(String(s.id)) ? `<span class="pill info">${esc(why.get(String(s.id)))}</span>` : ''}</label>`).join('');
    }

    /* The old school's details are no longer asked for: what was not typed is taken from the chosen subject. */
    function filled() {
        const f = S.form; const sub = subjectById(f.subjectId);
        // cut to what a credit can hold (one subject title is longer than 150)
        return { ...f, oldCode: squash(f.oldCode) || squash(sub?.code ?? '').slice(0, 30), oldTitle: squash(f.oldTitle) || squash(sub?.title ?? '').slice(0, 150).trim() };
    }

    function formBlock() {
        if (!S.open) return '';
        const f = S.form;
        const sub = subjectById(f.subjectId);
        return `
        <div class="cr-form cr-panel">
            ${panelHead('Credit a subject', 'close')}
            ${f.oldSubjectId ? `<p class="cr-note">Carrying over <b class="mono">${esc(f.oldCode)}</b> ${esc(f.oldTitle)}.</p>` : ''}
            <div class="cr-pickrow">
            <label class="cr-field cr-grade-in"><span>Grade (optional)</span><input type="text" inputmode="decimal" maxlength="4" data-cr="f-number" value="${esc(f.number)}" placeholder="1.75"></label>
            <label class="cr-field"><span>Subject it counts for</span>
                <input type="search" maxlength="80" data-cr="f-q" value="${esc(f.q ?? '')}" placeholder="Search by code or title" autocomplete="off" aria-label="Search subjects"></label>
            </div>
            <div class="cr-matches cr-picklist" role="radiogroup" aria-label="Subjects of this curriculum" data-cr="picklist">${pickList()}</div>
            <p class="cr-note" role="status">${sub ? `Chosen: <b>${esc(sub.code)}</b> ${esc(sub.title)}` : '<b>Next: pick the subject.</b>'}</p>
            ${S.confirming && sub ? `
            <div class="cr-confirm" role="alertdialog" aria-label="Confirm the credit">
                <p><b>Credit ${esc(sub.code)} ${esc(sub.title)}</b>${
                    String(f.number).trim() !== '' ? ` as <b>CRD ${esc(Number(f.number).toFixed(2))}</b>` : ' as <b>CRD</b>'}?
                    It counts as passed at once, the student and the Dean are told, and prerequisites that need it are open. You can take it back later with a reason.</p>
                <div class="cr-actions"><button type="button" class="btn-accent" data-cr="credit-yes"${S.busy ? ' disabled' : ''}>Yes, credit it</button>
                    <button type="button" class="btn-small" data-cr="credit-no">Go back</button></div>
            </div>`
            : `<div class="cr-actions"><button type="button" class="btn-accent" data-cr="credit"${S.busy ? ' disabled' : ''}>Credit this subject</button>
                <button type="button" class="btn-small" data-cr="close">Cancel</button></div>`}
            ${canScan ? `<p class="cr-note">${templateButton} Many subjects to type? Fill this in, then choose it in Upload a transcript.</p>` : ''}
        </div>`;
    }

    function paint() {
        if (S.loadError) { container.innerHTML = `<div class="empty"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><h3>Could not load</h3><p>${esc(S.loadError)}</p></div>`; return; }
        if (!S.loaded) { container.innerHTML = '<div class="empty"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><h3>Loading</h3></div>'; return; }
        container.innerHTML = `
        <div class="cr">
            ${summaryBlock()}
            ${claimBlock()}
            ${typeBlock()}
            <p class="msg ${S.msgBad ? 'bad' : 'ok'}" data-cr="msg" role="status">${esc(S.msg)}</p>
            ${S.forget ? `<div class="cr-confirm" role="group" aria-label="The remembered match">
                <p>The system still remembers that <b>${esc(S.forget.old_code)} ${esc(S.forget.old_title)}</b> counts for <b>${esc(S.forget.code)}</b>, and suggests it for other students. Was the match wrong?</p>
                <div class="cr-actions"><button type="button" class="btn-small" data-cr="forget-yes"${S.busy ? ' disabled' : ''}>Forget this match</button>
                    <button type="button" class="btn-small" data-cr="forget-no">Keep it</button></div></div>` : ''}
            <section class="cr-section">
                <div class="cr-head"><h4>Credited subjects</h4><span class="cr-count">${liveCredits().length}</span>${toolbar()}</div>
                ${formBlock()}
                ${bulkBlock()}
                ${S.scan ? '<div data-cr-scan></div>' : ''}
                ${moveBlock()}
                ${creditRows()}
            </section>
            ${oldBlock()}
        </div>`;
        // The scan panel keeps its own element, so a redraw of this card does not lose what was scanned or decided.
        if (S.scan) container.querySelector('[data-cr-scan]')?.appendChild(S.scan);
        if (S.focusBulk != null) { container.querySelector?.('[data-cr="b-q"]')?.focus?.(); S.focusBulk = null; }      // the search box that was just opened
    }

    /* "Scan a transcript": the panel of torscan.js, saving through the same function as the spreadsheet. */
    function openScan(start = {}) {
        S.scan = document.createElement('div');
        const box = S.scan;
        S.passed = [];
        // the subjects already passed are only read to explain a "no match"; the scan works without them if this fails
        Promise.resolve(api.listPassed?.(studentId, S.student?.prospectus_id)).then((p) => { if (S.scan === box) S.passed = p ?? []; }).catch(() => {});
        const close = () => { if (S.scan === box) { S.scan = null; paint(); } };
        S.scanUi = globalThis.CurriculogicTorScan.mount({
            host: box, subjects: () => S.subjects, passed: () => S.passed ?? [], student: () => S.student, onClose: close, sheetInline: true, onTemplate: () => { const no = downloadSample(); if (no) say(no, true); }, ...start,
            onSheet: async (file, carry = {}) => { closePanels(); S.bulk.open = true; S.bulk.origin = carry.school ?? ''; S.bulk.reason = carry.reason ?? ''; await takeSheet(file); },
            readTor: (body) => api.readTor(body), suggest: (code, title) => api.suggest(studentId, code, title),
            save: async ({ origin, reason, items, syllabus }) => {
                const res = await api.creditMany({ studentId, kind: 'school', origin: originOr(origin), reason: reasonOr(reason), items });
                const bad = res?.failed ?? [];
                say(`Credited ${res?.credited ?? 0} of ${items.length}.`
                    + (bad.length ? ' Not credited: ' + bad.map(f => `${f.old_code} (${String(f.message).replace(/\.+$/, '')})`).join('; ') + '.' : '')
                    + (syllabus.length ? ` Ask the student for the syllabus of: ${syllabus.join('; ')}.` : ''), bad.length > 0);
                // The credits are saved: a failed reload must not look like a failed save, or they would be sent twice.
                try { [S.credits, S.subjects] = await Promise.all([api.listCredits(studentId), api.listSubjects(studentId, S.student?.prospectus_id)]); }
                catch { say(S.msg + ' Reload the page to see the new list.', bad.length > 0); }
                changed();
            },
        });
    }

    /* What the page understood of the file, with a way to correct it: a small choice for each part, and the sheet when there are several. */
    function columnsBlock(B) {
        const m = columnMap(B.table, B.map), names = m.names;
        const part = (key, label) => {
            const cur = m.col[key] ?? -1;
            return `<label class="cr-field cr-col"><span>${label}</span><select data-cr="b-col" data-part="${key}"><option value="-1"${cur < 0 ? ' selected' : ''}>None</option>${names.map((n, i) => `<option value="${i}"${cur === i ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
        };
        const sheets = B.table?.sheets ?? [];
        return `<div class="cr-cols" role="group" aria-label="Which column is which">
            <p class="cr-note"><b>What the page understood.</b> ${m.header ? 'The first line is a heading.' : 'There is no heading line, so the first three columns are taken as code, title and grade.'} Change a part if it is wrong.</p>
            ${sheets.length > 1 ? `<label class="cr-field cr-col"><span>Sheet</span><select data-cr="b-sheet">${sheets.map(s => `<option value="${esc(s)}"${s === B.table.sheet ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></label>` : ''}
            <div class="cr-grid">${part('code', 'Subject code')}${part('title', 'Title')}${part('grade', 'Grade')}${part('units', 'Units')}</div>
        </div>`;
    }

    /* A spreadsheet for the upload form. A photo or a PDF chosen there goes to the scan instead, when it is on. */
    async function takeSheet(file, all = [file]) {
        const B = S.bulk;
        B.file = file; B.map = {};
        B.reading = file.name; B.error = ''; paint();   // at once: the page must not look frozen while the file is read
        try {
            if (all.length > 1) { const kinds = await Promise.all(all.map(async f => fileKind(f.name, await f.arrayBuffer()))); if (kinds.some(k => k === 'excel' || k === 'text')) throw new Error('A spreadsheet has to be uploaded by itself, without photos or other files.'); }
            const table = await readFileTable(file); if (S.bulk !== B) return; B.table = table; B.fileName = file.name; B.error = '';
        }
        catch (err) {
            if (S.bulk !== B) return;
            if (err.scan && canScan) { closePanels(); openScan({ files: all, school: B.origin, reason: B.reason }); }
            else { B.table = null; B.fileName = ''; B.error = err.message || 'The file could not be read.'; }
        }
        if (S.bulk === B) B.reading = '';
        paint();
    }

    /* A transcript somebody is working on: chosen, read or partly decided. */
    const uploadStarted = () => (S.scan ? !!S.scanUi?.started?.() : S.bulk.open && !!(S.bulk.table || S.bulk.rows.length || squash(S.bulk.origin) || squash(S.bulk.reason)));

    /* Before another panel opens. A started transcript stays below it: only its own Cancel or X removes it. */
    function makeRoom() {
        const kept = uploadStarted() ? { scan: S.scan, scanUi: S.scanUi, bulk: S.bulk } : null;
        closePanels();
        if (kept) Object.assign(S, kept);
    }

    /* A subject was credited by hand, or taken back: the started transcript must not offer or approve one that is gone. */
    function refreshUpload() {
        S.scanUi?.refresh?.();
        for (const r of S.bulk.rows) {
            r.matches = (r.matches ?? []).filter(m => subjectById(m.subject_id));
            if (r.subjectId && !subjectById(r.subjectId)) { r.subjectId = ''; r.include = false; r.why = ''; r.note = 'The subject it matched is already credited.'; }
        }
        if (S.bulk.stage === 'confirm') S.bulk.stage = 'preview';
    }

    function closePanels() {
        S.scan = null; S.scanUi = null; S.open = false; S.confirming = false; S.matches = null;
        S.bulk = { open: false, stage: 'form', origin: '', reason: '', fileName: '', table: null, rows: [], error: '' };
        S.moving = false; S.moveConfirm = false; S.move = { prospectusId: '', reason: '' };
    }

    const showUpload = () => (S.scan ?? container.querySelector?.('.cr-steps'))?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });

    async function load() {
        S.loaded = false; S.loadError = ''; paint();
        try {
            const st = await api.getStudent(studentId);
            if (!st) throw new Error('The student could not be found.');
            S.student = st; S.type = st.student_type ?? 'regular'; S.previous = st.previous_program ?? '';
            [S.credits, S.subjects] = await Promise.all([api.listCredits(studentId), api.listSubjects(studentId, st.prospectus_id)]);
            S.count = S.type === 'returnee' ? await api.countOnCurriculum(st.prospectus_id).catch(() => null) : null;
            if (!dept && api.listMoveTargets) {
                [S.targets, S.old] = await Promise.all([api.listMoveTargets(studentId).catch(() => []), api.oldRecords(studentId).catch(() => [])]);
            }
            S.loaded = true;
        } catch (e) { S.loadError = e.message; }
        paint();
        // The page decides what to show around the card (a tab, a dot) from the type, the claim and the credits.
        if (S.loaded && typeof opts.onReady === 'function') opts.onReady({ student: S.student, credits: S.credits });
    }

    const changed = () => {
        if (typeof onChange === 'function') onChange();
        if (typeof opts.onReady === 'function') opts.onReady({ student: S.student, credits: S.credits });   // the tab's dot follows the change
    };

    async function run(fn) {
        if (S.busy) return;
        S.busy = true; paint();
        try { await fn(); } catch (e) { say(e.message || 'Something went wrong.', true); }
        S.busy = false; paint();
    }

    container.addEventListener('input', (e) => {
        const k = e.target?.dataset?.cr; if (!k) return;
        if (k === 'prev') { S.previous = e.target.value; const b = container.querySelector('[data-cr="save-type"]'); if (b) b.disabled = false; }
        else if (k === 'revoke-reason') S.revokeReason = e.target.value;
        else if (k === 'ask-note') S.askNote = e.target.value;
        else if (k === 'claim-reason') S.claimReason = e.target.value;
        else if (k === 'type-reason') S.typeReason = e.target.value;
        else if (k === 'claim-prev') S.claimPrev = e.target.value;
        else if (k === 'b-origin') { S.bulk.origin = e.target.value; S.bulk.error = ''; const n = container.querySelector?.('[data-cr="b-next"]'); if (n) n.textContent = nextStep(S.bulk); }
        else if (k === 'b-reason') { S.bulk.reason = e.target.value; S.bulk.error = ''; const n = container.querySelector?.('[data-cr="b-next"]'); if (n) n.textContent = nextStep(S.bulk); }
        else if (k === 'm-reason') { S.move.reason = e.target.value; S.moveConfirm = false; }
        else if (k === 'b-q') { const n = Number(e.target.dataset.i), r = S.bulk.rows[n]; if (r) { r.pickQ = e.target.value; const ul = container.querySelector?.(`[data-cr-opts="${n}"]`); if (ul) ul.innerHTML = bulkOptions(r, n); } }
        else if (k === 'f-q') { S.form.q = e.target.value; const list = container.querySelector?.('[data-cr="picklist"]'); if (list) list.innerHTML = pickList(); }
        else if (k.startsWith('f-')) { S.form[k.slice(2)] = e.target.value; S.confirming = false; if (k === 'f-oldCode' || k === 'f-oldTitle') S.matches = null; }
    });
    container.addEventListener('keydown', (e) => {
        if (e.target?.dataset?.cr !== 'b-q') return;
        const n = Number(e.target.dataset.i), r = S.bulk.rows[n]; if (!r) return;
        if (e.key === 'Enter') { e.preventDefault(); const first = bulkList(r).shown[0]; if (first) chooseBulk(r, first.s.id); }
        else if (e.key === 'Escape') { r.pickOpen = false; r.pickQ = ''; paint(); }
    });
    container.addEventListener('change', async (e) => {
        const k = e.target?.dataset?.cr; if (!k) return;
        if (k === 'type') {
            S.type = e.target.value; S.msg = '';
            S.count = S.type === 'returnee' ? await api.countOnCurriculum(S.student?.prospectus_id).catch(() => null) : null;
            paint();
        } else if (k === 'f-kind') { S.form.kind = e.target.value; S.confirming = false; paint(); }
        else if (k === 'f-subject') { S.form.subjectId = e.target.value; S.confirming = false; paint(); }
        else if (k === 'pick') { S.form.subjectId = e.target.value; S.confirming = false; paint(); }
        else if (k === 'm-target') { S.move.prospectusId = e.target.value; S.moveConfirm = false; paint(); }
        else if (k === 'b-file') {
            const file = e.target.files && e.target.files[0]; if (!file) return;
            await takeSheet(file, [...e.target.files]);
        }
        else if (k === 'b-col') { const B = S.bulk, v = Number(e.target.value); B.map = { ...(B.map ?? {}), [e.target.dataset.part]: v }; B.error = ''; paint(); }
        else if (k === 'b-sheet') {
            const B = S.bulk; B.reading = B.fileName; B.map = {}; paint();
            try { const table = await readFileTable(B.file, e.target.value); if (S.bulk === B) { B.table = table; B.error = ''; } } catch (err) { if (S.bulk === B) B.error = err.message || 'The sheet could not be read.'; }
            if (S.bulk === B) { B.reading = ''; paint(); }
        }
        else if (k === 'b-pick') { const r = S.bulk.rows[Number(e.target.dataset.i)]; if (r) { r.subjectId = e.target.value; r.include = !!e.target.value; r.why = ''; } S.bulk.stage = 'preview'; paint(); }
        else if (k === 'b-inc') { const r = S.bulk.rows[Number(e.target.dataset.i)]; if (r) r.include = !!e.target.checked; S.bulk.stage = 'preview'; paint(); }
    });
    container.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-cr]'); if (!btn || btn.tagName === 'SELECT' || btn.tagName === 'INPUT') return;
        const k = btn.dataset.cr;
        if (k === 'save-type') {
            const was = S.student?.student_type ?? 'regular';
            const changing = was !== 'regular';   // a tag that is already set needs a reason
            const bad = validateType(S.type, S.previous, S.typeReason, changing);
            if (bad) { say(bad, true); paint(); return; }
            await run(async () => {
                const r = await api.setType(studentId, S.type, S.type === 'shiftee' ? squash(S.previous) : null, changing ? reasonOr(S.typeReason) : null);
                S.typeReason = '';
                S.student = { ...S.student, student_type: S.type, previous_program: S.type === 'shiftee' ? squash(S.previous) : null, claimed_type: null, claimed_previous_program: null };
                say(r && r.changed === false ? 'The type was already set.'
                    : `Saved: ${typeLabel(S.type)}.${S.type === 'regular' && liveCredits().length ? ' The credited subjects stay: only the label changed.' : ''}`);
                changed();
            });
        } else if (k === 'open') { const was = S.open; makeRoom(); S.open = !was; say(''); paint(); }
        else if (k === 'close') { S.open = false; S.confirming = false; S.matches = null; paint(); }
        else if (k === 'find') {
            const code = squash(S.form.oldCode), title = squash(S.form.oldTitle);
            if (!code && !title) { say('Type the old subject code or title first.', true); paint(); return; }
            await run(async () => { S.matches = await api.suggest(studentId, code, title); say(''); });
        } else if (k === 'credit') {
            if (!S.form.subjectId) { say('Choose the subject it counts for.', true); paint(); return; }
            const bad = validateCredit(filled());
            if (bad) { say(bad, true); paint(); return; }
            say(''); S.confirming = true; paint();
        } else if (k === 'credit-no') { S.confirming = false; paint(); }
        else if (k === 'credit-yes') {
            const bad = validateCredit(filled());
            if (bad) { S.confirming = false; say(bad, true); paint(); return; }
            await run(async () => {
                const f = filled();
                await api.credit({ remember: !!squash(S.form.oldCode), studentId, subjectId: Number(f.subjectId), kind: f.kind, origin: originOr(f.origin), oldCode: squash(f.oldCode),
                    oldTitle: squash(f.oldTitle), number: String(f.number).trim(), reason: reasonOr(f.reason), oldSubjectId: f.oldSubjectId ? Number(f.oldSubjectId) : null });
                const name = subjectById(f.subjectId);
                S.form = { kind: f.kind, origin: f.origin, oldCode: '', oldTitle: '', number: '', subjectId: '', reason: '', oldSubjectId: '' };
                if (api.oldRecords && !dept) S.old = await api.oldRecords(studentId).catch(() => S.old);
                S.open = false; S.confirming = false; S.matches = null;
                [S.credits, S.subjects] = await Promise.all([api.listCredits(studentId), api.listSubjects(studentId, S.student?.prospectus_id)]);
                refreshUpload();
                say(`${name ? name.code + ' was' : 'The subject was'} credited. It now counts as passed.`);
                changed();
            });
        } else if (k === 'forget-no') { S.forget = null; paint(); }
        else if (k === 'forget-yes') {
            await run(async () => { const f = S.forget; await api.forgetMatch(f.id); S.forget = null; say(`Forgotten: ${f.old_code} is no longer suggested for ${f.code}.`); });
        } else if (k === 'revoke') { S.forget = null; S.revoking = Number(btn.dataset.id); S.revokeReason = ''; say(''); paint(); }
        else if (k === 'revoke-no') { S.revoking = null; paint(); }
        else if (k === 'carry') {
            const o = S.old.find(x => String(x.subject_id) === String(btn.dataset.id)); if (!o) return;
            makeRoom(); S.open = true;
            S.form = { kind: 'programme', origin: S.student?.previous_program ?? S.form.origin, oldCode: o.code, oldTitle: o.title,
                number: o.grade_points != null ? Number(o.grade_points).toFixed(2) : '', subjectId: '', reason: '', oldSubjectId: String(o.subject_id) };
            say(''); paint();
            await run(async () => { S.matches = await api.suggest(studentId, o.code, o.title); });
        }
        else if (k === 'scan-open') { const was = !!S.scan || S.bulk.open, keep = uploadStarted(); makeRoom(); say(''); if (!was) openScan(); paint(); if (keep) showUpload(); }
        else if (k === 'bulk-open') { const was = S.bulk.open, keep = uploadStarted(); makeRoom(); if (!was) S.bulk.open = true; say(''); paint(); if (keep) showUpload(); }
        else if (k === 'claim-dismiss') { S.dismissing = true; S.claimReason = ''; say(''); paint(); }
        else if (k === 'claim-dismiss-no') { S.dismissing = false; paint(); }
        else if (k === 'claim-yes') {
            const st = S.student ?? {};
            const prev = squash(S.claimPrev);
            if (st.claimed_type === 'shiftee' && !squash(st.claimed_previous_program) && !between(prev, 2, 120)) { say('Name the programme the student shifted from (2 to 120 characters).', true); paint(); return; }
            await run(async () => {
                const label = typeLabel(st.claimed_type);
                await api.resolveClaim(studentId, true, prev || null, null);
                S.claimPrev = '';
                await load();
                say(`Confirmed: ${label}. The type is saved.`);
                changed();
            });
        }
        else if (k === 'claim-dismiss-yes') {
            const why = squash(S.claimReason);
            if (!reasonOk(why)) { say(BAD_REASON, true); paint(); return; }
            await run(async () => {
                await api.resolveClaim(studentId, false, null, reasonOr(why));
                S.dismissing = false; S.claimReason = '';
                await load();
                say('Dismissed. The type stays as it was.');
                changed();
            });
        }
        else if (k === 'old-toggle') { const left = S.old.some(o => !o.carried); S.oldOpen = !(S.oldOpen == null ? left : S.oldOpen); paint(); }
        else if (k === 'b-change') { const n = Number(btn.dataset.i), r = S.bulk.rows[n]; if (r) { r.pickOpen = true; r.pickQ = ''; S.focusBulk = n; paint(); } }
        else if (k === 'b-keep') { const r = S.bulk.rows[Number(btn.dataset.i)]; if (r) { r.pickOpen = false; r.pickQ = ''; paint(); } }
        else if (k === 'b-opt') { const r = S.bulk.rows[Number(btn.dataset.i)]; if (r) chooseBulk(r, btn.dataset.id); }
        else if (k === 'b-tick') { S.bulk.rows.forEach(r => { if (r.state === 'pass' && r.subjectId && r.suggested) r.include = true; }); S.bulk.stage = 'preview'; paint(); }
        else if (k === 'bulk-template') { const no = downloadSample(); if (no) { if (S.bulk.open) S.bulk.error = no; else say(no, true); paint(); } }
        else if (k === 'bulk-close') { S.bulk = { open: false, stage: 'form', origin: '', reason: '', fileName: '', table: null, rows: [], error: '' }; paint(); }
        else if (k === 'bulk-back') { S.bulk.stage = 'form'; S.bulk.rows = []; paint(); }
        else if (k === 'bulk-no') { S.bulk.stage = 'preview'; paint(); }
        else if (k === 'bulk-check') {
            const B = S.bulk;
            if (!originOk(B.origin)) { B.error = 'The school is optional. Leave it empty, or type 2 to 120 characters.'; paint(); return; }
            if (!reasonOk(B.reason)) { B.error = BAD_REASON; paint(); return; }
            if (!B.table) { B.error = 'Choose a file first.'; paint(); return; }
            const lines = readCreditTable(B.table, B.map);
            if (!lines.length) { B.error = 'No subject lines were found in the file.'; paint(); return; }
            if (lines.filter(l => l.state === 'pass').length > MAX_BULK) { B.error = 'Credit at most ' + MAX_BULK + ' subjects at a time. Split the file.'; paint(); return; }
            B.error = '';
            await run(async () => {
                const taken = new Set();
                // the subjects the student already has: only read, to say "already passed" instead of leaving a line empty
                const passed = await Promise.resolve(api.listPassed?.(studentId, S.student?.prospectus_id)).catch(() => []) ?? [];
                S.passed = passed;
                for (const l of lines) {
                    if (l.state !== 'pass') continue;
                    l.matches = await api.suggest(studentId, l.code, l.noTitle ? '' : l.title).catch(() => []);
                    const pick = autoPick(l.matches, l.ucCode, S.subjects);
                    if (pick && !taken.has(String(pick.id))) { l.subjectId = String(pick.id); l.why = pick.why; l.include = true; taken.add(String(pick.id)); }
                    else { l.subjectId = ''; l.why = ''; l.include = false; if (pick) l.note = 'The same subject as an earlier line: choose another or untick one.'; }
                }
                // then the lines still without a subject: a suggestion (left unticked) or "already passed here"
                const like = globalThis.CurriculogicTorScan?.likeness ?? (() => 0);
                for (const l of lines) {
                    if (l.state !== 'pass' || l.subjectId || l.note) continue;
                    const s = suggestLine(l, S.subjects, passed, taken, like);
                    if (s?.kind === 'suggest') { l.subjectId = String(s.subject.id); l.include = false; l.suggested = true; l.why = s.why; taken.add(String(s.subject.id)); }
                    else if (s?.kind === 'have') l.have = s.subject;
                }
                B.rows = lines; B.stage = 'preview';
            });
        }
        else if (k === 'bulk-credit') {
            const dup = new Set(); let clash = false;
            for (const r of S.bulk.rows.filter(x => x.include && x.subjectId)) { if (dup.has(String(r.subjectId))) clash = true; dup.add(String(r.subjectId)); }
            if (clash) { say('Two lines count for the same subject. Untick one or choose another subject.', true); paint(); return; }
            say(''); S.bulk.stage = 'confirm'; paint();
        }
        else if (k === 'bulk-yes') {
            const B = S.bulk; const chosen = B.rows.filter(x => x.include && x.subjectId);
            if (!chosen.length) { B.stage = 'preview'; paint(); return; }
            await run(async () => {
                const res = await api.creditMany({ studentId, kind: 'school', origin: originOr(B.origin), reason: reasonOr(B.reason),
                    items: chosen.map(x => ({ subject_id: Number(x.subjectId), old_code: x.code, old_title: x.title, number: x.number, old_subject_id: null })) });
                const bad = (res && res.failed) || [];
                S.bulk = { open: false, stage: 'form', origin: '', reason: '', fileName: '', table: null, rows: [], error: '' };
                [S.credits, S.subjects] = await Promise.all([api.listCredits(studentId), api.listSubjects(studentId, S.student?.prospectus_id)]);
                say('Credited ' + ((res && res.credited) || 0) + ' of ' + chosen.length + '.' + (bad.length ? ' Not credited: ' + bad.map(f => f.old_code + ' (' + String(f.message).replace(/\.+$/, '') + ')').join('; ') + '.' : ''), bad.length > 0);
                changed();
            });
        }
        else if (k === 'move-open') { const was = S.moving; makeRoom(); S.moving = !was; say(''); paint(); }
        else if (k === 'move-close') { S.moving = false; S.moveConfirm = false; S.move = { prospectusId: '', reason: '' }; paint(); }
        else if (k === 'move-continue') {
            const bad = validateMove(S.move.prospectusId, S.move.reason);
            if (bad) { say(bad, true); paint(); return; }
            say(''); S.moveConfirm = true; paint();
        }
        else if (k === 'move-no') { S.moveConfirm = false; paint(); }
        else if (k === 'move-yes') {
            const bad = validateMove(S.move.prospectusId, S.move.reason);
            if (bad) { S.moveConfirm = false; say(bad, true); paint(); return; }
            await run(async () => {
                const to = S.targets.find(x => String(x.prospectus_id) === String(S.move.prospectusId));
                await api.shift(studentId, Number(S.move.prospectusId), reasonOr(S.move.reason));
                closePanels();      // a started transcript was matched to the old curriculum
                await load();
                say(`The student was moved${to ? ' to ' + to.program_name : ''} as a shiftee. The old grades are listed below; carry over the subjects that count.`);
                if (typeof opts.onMoved === 'function') opts.onMoved(); else changed();
            });
        }
        else if (k === 'revoke-yes') {
            const why = squash(S.revokeReason);
            if (!reasonOk(why)) { say(BAD_REASON, true); paint(); return; }
            await run(async () => {
                const gone = S.credits.find(c => c.id === S.revoking);
                await api.revoke(S.revoking, reasonOr(why));
                S.revoking = null; S.revokeReason = '';
                [S.credits, S.subjects] = await Promise.all([api.listCredits(studentId), api.listSubjects(studentId, S.student?.prospectus_id)]);
                refreshUpload();
                // The credit is already taken back: a failed look-up here only leaves out the reminder.
                const [now, pair] = await Promise.all([api.getStudent(studentId).catch(() => null), gone && api.findMatch ? api.findMatch(gone).catch(() => null) : null]);
                S.forget = pair ? { id: pair, old_code: gone.old_code, old_title: gone.old_title, code: gone.subject?.code ?? 'the subject' } : null;
                say('The credit was taken back. The subject no longer counts as passed.'
                    + (Number(now?.year_level) > 1 ? ` The year level stays at ${Number(now.year_level)}: it goes up by itself but never down. Check that it is still right.` : ''));
                changed();
            });
        }
    });

    load();
    return { reload: load };
}

return { FILE_HELP, sheetToAnalysis, readFileTable, columnMap, gradeFileNote, suggestLine, fileKind, originOk, reasonOk, BAD_REASON, mount, supabaseApi, memoryApi, parseGrade, parseCsv, readCreditTable, autoPick, MAX_BULK, SAMPLE_ROWS, validateCredit, validateType, validateMove, creditLine, typeLabel, gradeOf, TYPES };
}));
