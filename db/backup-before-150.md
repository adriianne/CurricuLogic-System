# Before db/150 (13 Dec 2026)

db/150 only ADDS (columns with safe defaults, new tables, new functions, two guard triggers). It changes no existing row. This note records
what the live database held just before it, so the result can be compared after. No private data is kept here, only counts and fingerprints.

| Table | Rows | Fingerprint (md5 of id + status/grade/subject, or id + student id/curriculum/year) |
|---|---|---|
| academic_record | 5599 | 164779cc9f6c01685ff7af02f5c760f8 |
| university_student | 277 | b1241653dec113b3c67c4c922fb14002 |

Nothing named in db/150 existed yet (no new columns, tables or functions).

After applying, the same two fingerprints must be unchanged (the new columns are not part of them), and every old row must read `record_source = 'taken'`.
To undo: run `db/150_rollback.sql` (it also deletes any credited rows).
For a full copy of the data, use Admin > Backup in the system before applying.
