-- Removes what db/165 added. Students already moved stay where they are.
begin;
drop function if exists public.dean_change_curriculum(uuid, integer);
drop function if exists public.dean_curriculum_targets(uuid);
drop function if exists public._effective_prospectus(integer, integer);
drop function if exists public._dean_student(uuid);
drop function if exists public._curriculum_code(text);
commit;
