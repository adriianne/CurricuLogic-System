-- 157_prospectus_label.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026.
--
-- WHY
--   16 Dec 2026: when the Dean creates a curriculum version they can give it a short label of their own, for example
--   "CHED CMO revision", shown beside the year in the Versions list. The "Starts" semester stays as it is.
--
-- WHAT THIS ADDS
--   prospectus.label: optional text, 1 to 80 characters. No new rules: the Department already writes its own
--   programme's versions (policy department_manage_prospectus).
--
-- TO UNDO: db/157_rollback.sql.

begin;

alter table public.prospectus add column if not exists label text;

alter table public.prospectus drop constraint if exists prospectus_label_length;
alter table public.prospectus add constraint prospectus_label_length
    check (label is null or char_length(btrim(label)) between 1 and 80);

commit;
