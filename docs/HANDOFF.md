# Handoff: changes made on the Row-Zee fork

For the owner of `adriianne/CurricuLogic-System`, and for the Claude Code session helping with a merge.

| | |
|---|---|
| Fork and branch | `Row-Zee/CurricuLogic-System`, `dev-modifications` |
| Started from | `adriianne/CurricuLogic-System` `main` at `b1920c7` (18 Dec 2026) |
| Database scripts waiting | **2**, optional: `db/pending/fork_credit_pass_mark.sql`, `db/pending/fork_dean_student_report.sql` |
| Edge functions waiting | None. `analyze-tor` (entry 3) is deployed, version 2 since 1 Jan 2027 (see the correction in entry 12) |
| Changes to how the app works | Subject credits (entry 2); transcript scan (entry 3), **switched on in entry 12**; upload tells file types apart (entry 4). Entry 5 is a developer tool only; one upload button (entry 6); parts that did not connect (entry 7); one student page for the curriculum and the record, with grades (entry 9) |

Nothing here has been applied to the live database. Taking any of it is optional.

## What will change in the database

Everything the live database would gain, change or lose if the waiting work here is applied. The fork never applies
any of it. Merging or pushing the code does not apply it either: the repository owner runs each script by hand.

| Script or edge function | What will be modified | Effect on existing data | Can it be undone? | Status |
|---|---|---|---|---|
| `db/pending/fork_credit_pass_mark.sql` | One check inside the function `_credit_subject_core`: a credit's grade may be 1.00 to 3.00, no longer up to 5.00 | None. Credits already saved with a failing grade stay; the script only counts them | Yes, `fork_credit_pass_mark_rollback.sql`, nothing is lost | Waiting, not applied |
| `db/pending/fork_dean_student_report.sql` | One condition inside the function `log_report_export`: the Dean may log a student report | None | Yes, `fork_dean_student_report_rollback.sql`, nothing is lost | Waiting, not applied (entry 7) |
| `supabase/functions/analyze-tor` (new edge function) | No table, column, function or policy. It writes nothing; it only reads `department_staff` to check the caller | None by itself. When the Dean confirms, credits are saved by the existing `registrar_credit_many`, exactly as the spreadsheet upload does: rows in the credits table, the pairs in `subject_equivalent`, and a notice to the student | Delete the function. Credits are taken back with Revoke; the pairs stay remembered | Deployed (seen 28 Dec 2026) |

## Changes

Newest first. Each entry is marked **CODE ONLY** or **DATABASE**.

### 13. Subject Credits page and transcript review, improved (1 Jan 2027): CODE ONLY
- **What:** (a) "Upload a transcript" is now a button on the Subject Credits page for the picked student, with a three-step help text when nobody is picked. (b) A progress bar with a percentage and steps (preparing, sending, reading, checking earlier credits) while the transcript is read. (c) The review lines are a table: transcript subject, grade, units, counts for, credit, match, buttons, with a header, and larger text. (d) Student rows show credited subjects and units. (e) The "Counts for" picker is a search box; a pair already in the list is refused, and a second choice for an old code is flagged. (f) The creditable list has a search box, sortable columns and a "Used for N students" column. (g) A "How this list is used" help line. (i) Lines the database found no subject for are compared with the curriculum by the words of their titles (short forms such as "DB Sys." are spelled out), and show as a weak suggestion under "Please check"; a subject is suggested once. (j) "Counts for" in the review is a search box (type a code or title) with a short list, closest subjects first, instead of a dropdown of every subject. (k) A line for a subject the student has already passed or had credited says "Already passed here: CODE Title" (or "Probably already ..." for a look-alike) instead of "No match"; the panel reads the student's PASSED records for this (no write). This also catches a line the reader paired with the wrong level (Programming 2 on the transcript, paired with the Programming 1 still to take) when the student already passed the exact title: it says "Already passed here" instead; a subject chosen by hand is left alone. Those lines sit in their own group, "Already on the student's record" (blue, with an icon badge, a pill and a soft entrance that stops under reduced motion; fine in dark mode; with a note that nothing is missing), and the Counts-for search says how many subjects it leaves out because the student already has a grade for them. (l) The AI reader now also receives the subjects the student already has a grade for and answers `already_has` for a line that is one of them (so Programming 2 is no longer paired with the Programming 1 still to take), and `box`, where the printed row sits on its page. The review shows that row cut out of the photo ("As printed", under lines to check and in every open card; photos only) and a totals line at the top (lines read, to check, already on record, cannot). analyze-tor was redeployed to the live project on 2 Jan 2027 (now version 3; files index.ts + _shared/torjudge.mjs + _shared/geminicall.mjs, JWT check on). The page still works with an older function (no already_has, no box), and the safety net from (k) still catches those lines. Tried locally with the real reader; the live function has not been tried from a signed-in session yet. (m) Excel/CSV check step (Upload a transcript, file step 2): the long "Counts for here" list is now a search box (same look as the scan; Enter picks the first, Esc closes; it says how many subjects it leaves out because the student already has a grade); a file with no title column no longer takes the student name as the title (the code stands in, shown as "Not in the file"); a file in the Grade upload layout (student_id, subject_code, term/year) shows a notice pointing to Grade upload; lines get a suggested subject (same code, or alike title) that is left unticked, with a "Tick the N suggested lines" button, and a subject the student already has reads "Already passed here". Read-only extra lookup (the passed subjects); no database change. (p) One review for every file type: on the Department Subject Credits page an Excel or CSV chosen in Upload a transcript now stays in the scan panel (it no longer moves to the old upload table). It shows the file card and the column choices, then "Read the file" runs the same review as a photo (groups, totals, compact approved rows, search box, already on the record) without the AI; nothing is sent anywhere. A line with no titles whose code is our own subject code counts as a strong match. The sample Excel file now has a Units column (one line left empty to show it is optional), and a "What should the file look like?" help (each column, and what an empty one does) sits under the file box in the scan panel, with a sample-file button, and in the old upload form. A spreadsheet line with no units takes the units of the curriculum subject it is matched to (the review says so); units written in the file are kept and still compared. The old upload table stays for the Registrar and Admin pages. No database change. (o) Excel/CSV step: choosing a spreadsheet inside the scan panel now shows "Reading…" at once, keeps the School and Note typed there, shows the file name once ("Replace the file"), and refuses a spreadsheet mixed with other files. The upload form shows what the page understood (code, title, grade, units columns) with a choice to correct each, a sheet choice for workbooks with several sheets, reads a units column, skips term heading rows ("First Semester 2017-2018"), and marks a repeated code as "Already listed on line N". A student-name column is never taken as the title. No database change. (n) Approve in the scan review: an approved or rejected line is now view-only: a green Approved (or Rejected) tag replaces the toggle button, Review opens it, and Undo approval is inside; clicking the tag does nothing; a decided line that is closed is one compact row with aligned columns (tag | transcript subject over its code | arrow | our subject with its code above | units and CRD chips | Review; long titles are cut with an ellipsis and shown in full on hover; a rejected line says Not credited), so a long list does not fill the screen; the bar says nothing is saved until Credit is pressed. Also: a click that cannot approve (no subject, grade not confirmed, subject already approved for another line) now says why next to the line, and the button is no longer a dead disabled button. (h) The file step of "Upload a transcript" uses the same pieces as Grade upload: numbered File step, "Choose file" block, file cards with size and a trash button, and the same status bar with a percentage (this replaces the bar in (b)).
- **Files:** shared/js/records/subjectcredits.js, shared/js/records/torscan.js, shared/css/torscan.css, shared/css/dashboard.css, tests/subjectcredits.test.mjs, tests/torscan.test.mjs.
- **Database:** none. It only READS subject_credit (the "Used for" and credit counts). If the page may not read it, those parts are left out.
- **Undo:** revert those files.

### 12. The transcript scan is switched on (28 Dec 2026): CODE ONLY, needs the EDGE FUNCTION `analyze-tor` (deployed on 1 Jan 2027, see the correction)

- **Correction (1 Jan 2027):** this entry first said `analyze-tor` was already deployed. It was not the current one. The live function was
  version 1 (a single file, `{fileBase64, mimeType}`), and the page sends `{files: [...]}`, so every photo was refused with "Use a PDF, JPEG or
  PNG file." On 1 Jan 2027 the current `analyze-tor` (`index.ts`, `geminicall.mjs`, `torjudge.mjs`) was deployed to the live project as
  **version 2**, JWT check on. Tested live as the Dean on the Subject Credits tab with a made-up transcript: it read the lines and showed the
  review step. Nothing was credited. **To undo:** deploy the version 1 files from git history (commit `8911e0c`); the page then only works with
  CSV and Excel again.
- **What:** `TOR_SCAN` is now `true`, so the Dean's upload button also takes photos and PDFs, read by Gemini. Replaces "switched off" in
  entries 3, 4 and 5.
- **Why it was hidden:** only the switch. On 28 Dec 2026 the live `analyze-tor` answered, and refused a caller who was not signed in. That proved the function existed, not that it was the current version.
- **Privacy:** section 3 of the privacy notice now has a draft about transcripts. **The school still has to approve it**, and agree that
  transcripts may go to Google.
- **Files:** `shared/js/app/config.js`, `features/auth/html/privacynotice.html`, `tests/torscan.test.mjs`; comments in `credits.js` and
  `analyze-tor/index.ts` (no need to deploy it again); `supabase/functions/README.md`.
- **Database:** nothing to run. Credits are saved only when the Dean confirms, as before.
- **Tested:** the test suite. **Not tested:** a real transcript through the live function. Try a made-up one first.
- **To bring in:** merge normally. If `main` publishes to Vercel, the scan is live as soon as it is pushed.
- **To undo:** set `TOR_SCAN` to `false` and change its test back, or revert the commit.

### 11. The first-visit tour no longer comes back (26 Dec 2026): CODE ONLY, but it SAVES A MARK ON LIVE ACCOUNTS

- **Why:** the tour was marked as seen only when it was skipped or finished, and only in that browser. Leaving halfway, or signing in
  from another browser, device or address, showed it again on every portal.
- **What:** it is marked as soon as it opens, and the mark is also saved on the person's own account. "Take the tour" still replays it.
- **Database:** no table, column, function or policy. When somebody signs in and the tour opens, or was already seen in that browser,
  `auth.updateUser` adds `tour_seen_<role>: true` to their own `user_metadata` (`auth.users.raw_user_meta_data`), once. Nothing reads it for
  permissions. The fork's user approved this on 26 Dec 2026.
- **Files:** `shared/js/app/onboarding.js`, the five dashboards that show the tour, `tests/onboarding-account.test.mjs` (new).
- **Tested:** the test suite with a stand-in account, and the preview in a browser. **Not tested:** signed in to the live system.
- **To bring in:** merge normally. **To undo:** revert the commit; marks already saved do no harm.

### 10. Student portal: shorter texts, dark mode fixes, larger buttons (26 Dec 2026): CODE ONLY

- **Status:** kept for now. It is one commit of its own, so it can be undone without touching entry 9.
- **Fixed:** an empty outlined bar on Build your plan; a message for developers about `subject.category` shown to students; an unreadable
  "Privacy notice" button and white overview cards in dark mode; request titles squeezed on a phone.
- **Texts:** shorter page introductions. "On track for this year level." is no longer repeated on each suggestion; the engine still returns it.
  The submit bar counts against the whole limit, units being taken included ("6 of 26 units used, 20 left"), like the Unit overload card.
- **Buttons:** at least 34px tall with a mouse, 44px on a phone.
- **Files:** `shared/css/student.css` (new, loaded only by the student page), `features/student/studentdashboard.html` and `.js`,
  `shared/js/curriculum/prospectusgrid.js`, `shared/js/enrolment/overload.js`, `tests/studentpolish.test.mjs` (new).
- **Database:** nothing. **Tested:** the test suite, and the preview student at computer and phone width in dark mode.
- **Not tested:** signed in to the live system.
- **To undo:** `git log --oneline -- shared/css/student.css` gives the commit; then `git revert <commit>`.

### 9. Student portal: one "Prospectus & Progress" page (26 Dec 2026): CODE ONLY

- **What:** "My prospectus" and "Academic record" are now one page. The curriculum grid also shows the grade, when each attempt was
  taken (failed ones too), filters by status, and passed / total on each year tab. It opens on the student's own year. Subjects on the
  record that are not in the curriculum are listed under it. `#record` still opens the page.
- **Changes an earlier decision:** the student page used to hide grades on purpose, although pointing at "Passed" showed them. The fork's
  user asked for a Grade column. To hide them again, remove the `attach(map, records)` line in `withRecord` (`studentdashboard.js`).
- **Database:** nothing to run. The once-a-minute check reads four more columns of the student's own `academic_record` rows.
- **Staff pages:** they share the grid but do not pass the new options, so they look the same.
- **Files:** `features/student/studentdashboard.html` and `.js`, `shared/js/curriculum/prospectusgrid.js`, `shared/css/prospectus.css`,
  `shared/css/dashboard.css`, `shared/js/app/staffprofile.js`, `docs/DEMO-PLAN.md`, `tests/prospectusprogress.test.mjs` (new) and three older tests.
- **Tested:** the test suite, and the preview student in a browser at computer and phone width. **Not tested:** signed in to the live
  system, or the staff pages in a browser.
- **To bring in:** merge normally. **To undo:** revert the commit.

### 8. The local app no longer checks the account before a scan (26 Dec 2026): CODE ONLY, a tool for developers

- **What:** `scripts/local-app.mjs` reads a transcript without first asking the database for an approved Department account. It still
  answers this computer only. This replaces what entry 4 says about checking the Dean's account.
- **Not changed:** the `analyze-tor` edge function keeps its check, and the database still decides who may save credits.
- **Files:** `scripts/local-app.mjs`, `shared/js/records/credits.js` (no longer sends the sign-in token to the local program).
- **Tested:** the test suite, and the sample picture sent to the running local app without signing in.
- **To bring in:** merge normally. **To undo:** revert the commit.

### 7. Parts that did not connect (26 Dec 2026): CODE ONLY

- **What:**
  1. **Notices for the Dean and the Registrar.** The database already wrote them (`_credit_tell`, db/150 and 151), but only the student page showed
     any. Both dashboards now have a "Notices" card with the latest 10 and "Mark all read", checked once a minute.
  2. **After a credit is revoked** the page says that the year level does not go down by itself, when it is above 1. The rule of db/120 is not changed.
  3. **Forget a wrong match.** After a revoke, the remembered pair can be removed there. It uses `remove_subject_equivalent` (db/163), which exists.
  4. **Grade upload:** a grade for a credited subject said "Already passed null". It now says "Already credited".
  5. The Dean's credits card says "added by the Dean or the Registrar".
  6. **The scan** no longer says "Try a clearer photo" when the Gemini credit is used up or the key is refused (401, 402, 403).
- **Left out, needs a decision:** the student report on the Dean's student page. `log_report_export` (db/122) refuses it from the Dean, so an export
  would leave no log line. If the Dean may export it: run `db/pending/fork_dean_student_report.sql` first, then add `<div class="report-bar" id="detail-report"></div>`
  under `detail-pills` and mount `StudentReport` as `registrardashboard.js` does.
- **Database:** nothing to run for the parts above. The card uses the existing rules on `notification`: they are named for students, but let every signed-in person read
  and update their own rows. If they are ever limited to students, the card stops working.
- **Files:** `shared/js/app/staffnotices.js`, `tests/staffnotices.test.mjs` (new); the Department and Registrar dashboards, `shared/js/records/credits.js`,
  `supabase/functions/_shared/torjudge.mjs`, `supabase/functions/analyze-tor/index.ts`, `scripts/local-app.mjs`.
- **Tested:** the test suite, and both dashboards in the preview in a browser. **Not tested:** signed in to the live system.
- **To bring in:** merge normally. **To undo:** revert the commit.

### 6. One "Upload a transcript" button for every kind of file (25 Dec 2026): CODE ONLY

- **What:** with the scan on, "Scan a transcript" and "Upload a spreadsheet" are now one button, "Upload a transcript". Photos and PDFs are read
  there; one Excel or CSV file goes on to the spreadsheet form. The accepted files are listed in entry 5. The sample template is now in
  "Credit a subject", which is the way to type subjects by hand.
- **Nothing is lost:** "Credit a subject" opens above a transcript that was started, and the transcript stays with its decisions when that form is
  closed or "Upload a transcript" is pressed again. Only its own Cancel or X removes it. A subject credited by hand leaves the transcript's list.
  This also holds for the Registrar's spreadsheet form.
- **With the scan off** (`TOR_SCAN: false`, as delivered) **and for the Registrar:** the button takes only Excel and CSV.
- **Files:** `shared/js/records/credits.js`, `shared/js/records/torscan.js`, `scripts/localreader/windowsreader.mjs`, `tests/transcriptupload.test.mjs`.
- **Tested:** the test suite, and the preview page in a browser with a photo and a CSV.
- **To bring in:** merge normally. **To undo:** revert the commit.

### 5. The local app reads transcripts without a Gemini key (25 Dec 2026): CODE ONLY, a tool for developers

- **What:** `node scripts/local-app.mjs` (entry 4) now reads photos and PDFs with the text recognition built into Windows, so nothing is
  uploaded and no key is needed. `--gemini` uses Gemini as before.
- **It uses the live database:** sign in with a real account. Reading a transcript saves nothing, but confirming credits saves real rows
  through `registrar_credit_many`. No table, column, function or policy is changed.
- **Files it accepts** (known by their content, not their name):

  | File | What happens |
  |---|---|
  | JPEG, PNG, WebP, GIF, BMP, AVIF | Read as a photo |
  | HEIC, HEIF (iPhone) | Read as a photo. The computer needs Microsoft's HEIF and HEVC extensions when the browser cannot open them |
  | PDF, also a scanned one | Each page is read, the first 20 pages of a file only |
  | Excel (.xlsx, .xls), CSV | Not scanned: opens the spreadsheet upload form |
  | TIFF, RAW (DNG), Word, PowerPoint, ZIP | Refused, with a message |

  At most 8 files and about 9 MB together. A picture should be at least about 1200 pixels wide: a 407 x 627 one could not be read.
- **Limits:** Windows only. It compares subject names, not what they teach, and needs a sharp picture. It does not show how well Gemini reads.
- **Files:** `scripts/local-app.mjs`; new: `scripts/localreader/` (with a made-up sample picture), `tests/localreader.test.mjs`.
- **Tested:** the test suite, the reader with the sample picture (PNG) and a PDF, and a photo uploaded
  by the user in the running app. **Not tested:** a HEIC, WebP, GIF, BMP or AVIF transcript, or a password-protected PDF.
- **Effect on the app:** none. The Vercel build does not publish these files.
- **To bring in:** merge normally. **To undo:** revert the commit.

### 4. One upload box for photos, PDFs and spreadsheets, and a way to try the scan locally (25 Dec 2026): CODE ONLY

- **What:** the transcript upload looks at what is in the file, not its name. With the scan on (entry 3), a photo or PDF chosen under
  "Upload a spreadsheet" opens the scan, and a spreadsheet chosen in the scan opens the upload form. With it off, and always
  for the Registrar, a photo or PDF gets a clear message. Before, it was read as text and gave nonsense lines.
- **Photo types:** JPEG, PNG, WebP, GIF, BMP, AVIF and HEIC/HEIF. TIFF, RAW (DNG) and Word files are refused, with what to do instead.
- **Local reader:** `node scripts/local-app.mjs` serves the pages at http://localhost:8123 and does the work of `analyze-tor` there,
  with a Gemini key from `.env.local` (ignored by Git). It only reads the database, to check the Dean's account.
  **The pages still save to the live database.** It is not published by the Vercel build.
- **Files:** `shared/js/records/credits.js`, `shared/js/records/torscan.js`, `scripts/local-app.mjs` (new), `tests/transcriptupload.test.mjs` (new).
- **Tested:** the test suite. One older test needs the Android project on the D: drive and fails without it.
  **Not tested:** a real Gemini answer, or real iPhone and Android photos.
- **To bring in:** merge normally. `TOR_SCAN` stays false in `config.js`; only the local program turns it on, for itself.
- **To undo:** revert the commit.

### 3. Scan a transcript, then approve or reject each subject (25 Dec 2026): CODE ONLY, needs a new EDGE FUNCTION, switched off

- **What:** the Dean's Credits tab gets "Scan a transcript". It takes up to 8 phone photos (JPEG, PNG, HEIC/HEIF, WebP, AVIF)
  or PDFs. Gemini lists the subjects with grade and units, leaving out school names, headings and totals, and suggests which
  of our subjects each could count for. The page sorts them into Can be credited, Please check and Cannot be credited.
  The Dean approves or rejects each one and confirms once. "Upload a transcript" is called "Upload a spreadsheet" when the scan is on.
- **Who decides:** the AI only reads and describes. Fixed rules in `torscan.js` decide the pass mark, units, duplicates and
  match strength (Strong, Possible, Weak, with the reasons listed). Strong needs the same title or a pair credited before,
  and no doubt on any check. A doubtful line must be opened before it can be approved.
- **What a subject is about:** each line opens a side-by-side comparison: what each subject usually covers, topics in
  both, topics only in ours. This is the AI's general knowledge and is labelled so, because a transcript does not say what was
  taught. "Ask for the syllabus" sets a line aside, and "Look up this subject" searches the web with the school, code and title only.
- **Files:** `supabase/functions/analyze-tor/index.ts`, `supabase/functions/_shared/torjudge.mjs`,
  `shared/js/records/torscan.js`, `shared/css/torscan.css`, `tests/torscan.test.mjs` (new); `credits.js`, `config.js`,
  `departmentdashboard.html` and `.js`, `supabase/functions/README.md`.
- **Try it without deploying:** open `features/department/departmentdashboard.html?preview`, a student, then Credits. The
  results there are made up and no file is sent.
- **Tested:** the test suite; the server function with a pretend Gemini; the preview page in a browser, computer and phone width.
  **Not tested:** a real Gemini answer, so how well it reads real transcripts is unknown; a real HEIC photo; a real Supabase project.
- **To switch it on, in this order:**
  1. Agree with the school that transcripts may be sent to Google. On the free Gemini plan Google may keep and review them;
     a paid plan has different terms. `features/auth/html/privacynotice.html` section 3 covers only Cura and needs a line about this.
  2. Deploy `analyze-tor` with its three files (`supabase/functions/README.md`), JWT check on. It uses the existing `GEMINI_API_KEY`.
  3. Set `TOR_SCAN: true` in `shared/js/app/config.js`.
  4. Try several real transcripts from different schools and compare every line before relying on it.
- **If the code is merged but the function is not deployed:** nothing changes while `TOR_SCAN` is false. If it is true, the scan shows an error.
- **Limits:** rejected lines, the match strength and the scanned pages are not saved. No fixed limit on scans per day.
- **To undo:** set `TOR_SCAN` to false, or revert the commit.

### 2. Subject credits: four fixes (25 Dec 2026): CODE ONLY, with one optional DATABASE script

- **What:**
  1. An open student page picks up a new, changed or revoked credit or grade by itself, within about a minute or on
     returning to the tab. Before, it needed a page reload. The year level is read again too, because a credit can raise it.
     An update that arrives during "Build your plan" is applied on leaving that page; before, it was dropped.
  2. A credited subject says "Credited" on the student's prospectus and academic record, and the prospectus has a
     progress bar with the same totals as the Profile page. No grade is shown to the student, as before.
  3. "Credit a subject" refuses a failing grade (3.01 to 5.00). The file upload already did.
  4. On the Dean's student page, the grades, progress, year level and locked subjects refresh after a credit or a revoke.
- **Files:** `features/student/studentdashboard.js`, `features/department/departmentdashboard.js`,
  `shared/js/curriculum/prospectusgrid.js`, `shared/js/records/credits.js`, `shared/css/dashboard.css`,
  `tests/creditrefresh.test.mjs` (new), `tests/credits.test.mjs`.
- **Tested:** the test suite; the real student page in a browser with a made-up sign-in and data; the script on a local
  PGlite database (refuses 3.01 to 5.00, accepts 1.00 to 3.00 and an empty grade, rollback restores the function exactly).
  **Not tested:** on a real Supabase project, or the Dean's page in a browser (its refresh has an automated test only).
- **Cost:** the student page's once-a-minute check makes two more small reads.
- **To bring in:** merge normally. The code works without the script.
- **To undo:** revert the commit.
- **Script:** `db/pending/fork_credit_pass_mark.sql`
- **What changes in the database:** see the table above.
- **If the code is merged but the script is not run:** the page refuses failing grades, but the database would still accept
  one sent to it directly.
- **If the script is run but the code is not merged:** the single-subject form shows the database's message instead of its own.
- **Switch:** none needed.

### 1. Handoff notes and a place for waiting database scripts (25 Dec 2026): CODE ONLY

- **What:** added `CLAUDE.md`, `docs/HANDOFF.md`, `db/pending/README.md` and `db/pending/TEMPLATE.sql`.
- **Why:** the two versions are developed separately, and Git does not warn about database effects.
- **Effect on the app:** none. The Vercel build does not publish these files.
- **To bring in:** merge normally. If you already have your own `CLAUDE.md`, keep yours and copy over the section
  "Before merging work from the Row-Zee fork".
- **To undo:** delete the four files.

## Recommendations

Not built. From a review of `b1920c7` on 25 Dec 2026.

### Subject credits

- **Our own subject descriptions.** `subject` has no description column, so the scan (entry 3) shows the AI's general one. An optional
  description per subject, filled in by the Department, would make the comparison more reliable. It needs a database change.
- **Keep the reason for a decision.** Saving rejected lines and the match strength would give an audit trail. It also needs a database change.
- **Other grading scales** (85, B+) are refused in a transcript file. They need a conversion rule from the school.
- **Checking a file** asks about one line at a time, and a failed lookup looks like "no match" (`credits.js`, `bulk-check`).

### UI and UX, for later

- Dean's student page: the credits sit below three large cards, and the heading "Credited subjects" appears twice.
- Registrar's student list: the Transferee, Returnee and "Says: ..." tags stretch across the row.
- Names differ between roles: "Curriculum" (Registrar) and "Prospectus" (others); "Unit Load Request" could be clearer.
- Grade upload: long instructions; short steps with a "Learn more" would read faster.
- About 10 actions use the browser's own confirm and prompt boxes instead of the app's dialogs.
- Many buttons are under 32px tall, which is small for a phone.

## How to look at this version and bring it in

Your `main` is not changed by the first two steps.

1. Get a copy of the branch:
   ```
   git remote add rowzee https://github.com/Row-Zee/CurricuLogic-System
   git fetch rowzee
   git diff main...rowzee/dev-modifications
   ```
2. Try the merge on a separate branch and run the tests:
   ```
   git switch -c try-rowzee main
   git merge rowzee/dev-modifications
   node --test tests/*.test.mjs
   ```
3. For each **DATABASE** entry you want, follow `db/pending/README.md`. Run the script first, then switch the feature on.
4. When you are satisfied, merge `try-rowzee` into `main`. To take only some changes, use `git cherry-pick <commit>`.

If `main` is connected to Vercel, pushing it may publish the site straight away, so finish step 3 before pushing.

## Template for a new entry

```
### N. Title (date): CODE ONLY or DATABASE

- **What:**
- **Why:**
- **Files:**
- **Tested:** what was checked, and what was not
- **To bring in:**
- **To undo:**

DATABASE entries also need a row in "What will change in the database", and:
- **Script:** db/pending/fork_<name>.sql
- **What changes in the database:** tables, columns, functions, policies
- **Effect on existing data:** what is changed or could be lost
- **If the code is merged but the script is not run:**
- **If the script is run but the code is not merged:**
- **Switch:** where the feature is turned on (off by default)
```
