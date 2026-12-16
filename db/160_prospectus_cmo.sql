-- 160_prospectus_cmo.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026.
--
-- WHY
--   Panel revision: the curriculum should show the CHED Memorandum Order it is based on. The prospectus prints it
--   ("Based on CMO No. 25 series of 2015"); the curriculum reader picks it up and the Department can correct it.
--
-- TO UNDO: db/160_rollback.sql.

begin;
alter table public.prospectus add column if not exists cmo text
    constraint prospectus_cmo_length check (cmo is null or char_length(btrim(cmo)) between 1 and 120);
commit;
