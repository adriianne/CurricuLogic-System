-- 151_rollback.sql
-- Removes the three functions db/151 added. A student who was already moved stays moved (undo that with the move itself, in the other direction).

begin;
drop function if exists public.shiftee_old_records(uuid);
drop function if exists public.registrar_shift_student(uuid, integer, text);
drop function if exists public.registrar_shift_targets(uuid);
commit;
