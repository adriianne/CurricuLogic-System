-- 160_rollback.sql -- undoes db/160_prospectus_cmo.sql. The saved CMO references are lost.
begin;
alter table public.prospectus drop column if exists cmo;
commit;
