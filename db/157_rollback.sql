-- Undoes 157_prospectus_label.sql. The labels typed so far are lost.
begin;
alter table public.prospectus drop constraint if exists prospectus_label_length;
alter table public.prospectus drop column if exists label;
commit;
