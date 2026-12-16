-- 161_rollback.sql -- undoes db/161_prospectus_program_title.sql. The typed programme names are lost.
begin;
alter table public.prospectus drop column if exists program_title;
commit;
