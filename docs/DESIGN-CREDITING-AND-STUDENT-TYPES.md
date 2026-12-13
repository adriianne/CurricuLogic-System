# Design note: crediting subjects and student types

Status: DRAFT for your adviser, 13 Dec 2026. Nothing is built. The rules in section 7 are decided; one point (the INC time) is still open.

## 1. The problem

Four kinds of student reach the Registrar with grades from somewhere else:

| Student | What they bring | What goes wrong today |
|---|---|---|
| Transferee | Subjects passed at another school | Their subject has another code, or only the same title, so the system sees it as not taken. |
| Shiftee | Subjects passed in another programme of this school | Same as above, plus no record that they changed programme. |
| Returnee | Old grades, sometimes an INC, from an older curriculum | Works if the Dean places them on the old curriculum. Nothing marks them as a returnee. |
| Continuing | Grades from this system | Works. |

Today every passed subject is a row in `academic_record` (student, subject id, grade, status, year, term). A prerequisite is satisfied only when the student has a passed row for that exact subject id. The registration page offers "Continuing, returnee, transferee, or shiftee", but the database stores only `new` or `existing` (`declared_path`).

## 2. What is proposed

Three small parts. Each can be built and checked on its own.

### 2.1 Credited subjects

- A passed row gets a **source**: `taken` (default, the current behaviour) or `credited`.
- A credited row also records where it came from: the old school or programme, the old subject code and title, and who credited it and when.
- A credited subject satisfies every prerequisite that the new subject would satisfy, exactly as a passed one does.
- The grade is "CRD" with the number when the old school gave one (shown as CRD 1.75), or "CRD" alone when it did not. The number is optional; the credited tag is always set.
- Credited rows show a "Credited" tag wherever grades are listed: student page, Registrar detail, Dean view, enrollment form.

### 2.2 Equivalent subjects (the "different code, same title" case)

- A Registrar screen to pair an **old subject** (a code and title typed in, or an existing subject of another curriculum) with a **subject of the current curriculum**.
- The pairing is a table (`subject_equivalent`): old code, old title, new subject id, who made it, when. It is reusable, so the second student with the same old subject needs no new pairing.
- When the Registrar credits a student, the form suggests pairings by title, but a person always confirms. The system never credits by matching titles on its own (titles can differ in small ways and still be different courses).
- Crediting one old subject creates one credited row on the new subject. An old subject that counts for two new ones is two separate crediting actions.

### 2.3 Student type

- One field on the student, set by the Registrar when the account is verified: `regular`, `transferee`, `returnee`, `shiftee`.
- It changes labels and reports only. It does not change any rule by itself.
- Shiftee also records the previous programme (text), so there is a trace. There is still no shift-approval workflow (see section 6).

## 3. Who does what

| Step | Who |
|---|---|
| Sets the student type, enters credited subjects, makes pairings | Registrar |
| Sees credited subjects, can ask for a correction | Dean (Department) |
| Sees "Credited" on their own record | Student |
| Sees "Credited" and source in reports | Faculty, Registrar |

Every crediting action is written to the activity log (who, student, subject, source, grade).

## 4. Audited overrides

Already built: prerequisite unlock by the Dean (db/135) and unit overload approval (db/147-149). Both keep who, when and why, and both can be reversed.

Proposed to follow the same pattern for crediting:

- A credited row is never edited in place. A correction is a revoke (who, when, reason) and a new row.
- Crediting needs a reason (5 to 300 characters, same rule as overload decline).
- The Dean can see the list of credited subjects per student and the audit trail.

Not proposed here: overriding a full section or a schedule clash. You deferred that rule.

## 5. What it does to other features

- **Recommendations and Cura:** credited subjects count as passed, so the prerequisite checks and the "eligible" list update by themselves.
- **Progress and year level:** year level already rises with grades (db/120). Credited rows count toward it. A transferee's starting year level can still be set by the EDP list.
- **GPA:** credited rows are left out of the GPA (decided, see section 7).
- **Unit overload limit:** unchanged. Credited units are not taken this term.
- **Enrollment form:** gets the "Credited" tag where grades are shown, and the "last attended" line already exists for transferees.
- **Android app:** shows the tag; no new screens.
- **Other colleges:** nothing in this design is specific to one college. Equivalents are by subject, so a shiftee moving between colleges works the same way.

## 6. Out of scope (stated as limitations)

- A shift-approval workflow (request, approve, effective date).
- Matching old and new curricula automatically.
- Free electives: the Registrar decides each one by hand (you said the rule is not known).
- Residency rules (minimum units taken at the school) and INC expiry.

## 7. Decisions (13 Dec 2026) and what is still open

| # | Question | Decision |
|---|---|---|
| 1 | Who credits, and does the Dean have to agree? | The Registrar enters credited subjects. The Dean sees them at once and can ask for a revoke; no Dean approval first. |
| 2 | How is a credited grade recorded? | "CRD" with the number when there is one, or "CRD" alone. The number is optional. |
| 3 | Do credited units count in the GPA? | No. |
| 4 | Returnee after a curriculum change | Stay on the old curriculum if other students are still on it (active accounts only). If none are, move to the current active curriculum. The Registrar sees the count before confirming. |
| 5 | INC (Incomplete) not completed | It becomes a fail and the subject must be retaken. OPEN: how long the student has to complete it (see below). |
| 6 | Limit on credited units | None. |
| 7 | Suggest pairings by title or by code? | Both. A person always confirms. |
| 8 | Registrar can change the student type later | Yes, and each change is logged. |
| 9 | Prefill the type from the student's registration choice | Yes; the Registrar confirms it. |
| 10 | Source of the old subject | Both: typed (code and title) for another school, or picked from another curriculum on the system for a shiftee. |
| 11 | Who revokes a credit | Only the Registrar, always with a reason. The Dean sends a request. |
| 12 | Notices | The student is told when a credit is added or revoked. The Dean is told when one is added. |
| 13 | Printed enrollment form | Shows "CRD 1.75" (or "CRD"). Change it if the university form needs another mark. |
| 14 | Existing hand-entered passed subjects | Left as they are (taken). The Registrar can convert them one by one. |
| 15 | Progress and year level | Credited subjects count toward both, not toward the GPA. |

Open point: INC means an Incomplete grade. You decided that an INC that is not completed becomes a fail and must be retaken. The length of time the student has to complete it is not set. Until you give one, an INC stays as it is until the Registrar or the Dean changes it by hand.

## 8. Build order and size

1. Database: `academic_record` source columns, `subject_equivalent`, student type field, crediting function with audit. Rule test, rolled back.
2. Registrar screen: set type, credit a subject, pair equivalents.
3. Tags on student, Dean, Faculty, forms and the Android app.
4. Tests: prerequisite satisfied by credited row, revoke removes it, GPA left out, audit written, only the Registrar can credit.

Check with the real data before building: whether any existing student already has hand-entered passed rows that stand in for credited ones. Those would be tagged `taken` and could be converted by the Registrar later.
