-- 161_prospectus_program_title.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026.
--
-- WHY
--   16 Dec 2026: the curriculum builder shows the programme's full name, for example "Bachelor of Science in
--   Information Technology (BSIT)", read from the uploaded file and editable. It is kept per curriculum year, so
--   changing it never renames the programme itself.
--
-- WHAT THIS ADDS
--   prospectus.program_title: optional text, 1 to 160 characters. Empty means "use the programme's own name".
--   No new rules: the Department already writes its own programme's versions (policy department_manage_prospectus).
--
-- TO UNDO: db/161_rollback.sql.

alter table public.prospectus add column if not exists program_title text
    constraint prospectus_program_title_length check (program_title is null or char_length(btrim(program_title)) between 1 and 160);
