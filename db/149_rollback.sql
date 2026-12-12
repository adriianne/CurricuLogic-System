-- 149_rollback.sql
-- Removes dept_undo_overload (db/149). Requests that were already put back to waiting stay waiting.

begin;
drop function if exists public.dept_undo_overload(integer);
commit;
