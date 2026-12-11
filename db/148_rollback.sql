-- 148_rollback.sql
-- Removes label_overload_request (db/148). Plans that were already labelled keep their label.

begin;
drop function if exists public.label_overload_request(integer, integer);
commit;
