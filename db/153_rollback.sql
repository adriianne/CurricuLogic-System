-- 153_rollback.sql
-- Removes set_student_background (db/153). Accounts already typed keep their type.

begin;
drop function if exists public.set_student_background(text, text, text);
commit;
