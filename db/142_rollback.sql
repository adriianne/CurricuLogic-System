-- 142_rollback.sql  -- undoes db/142_registrar_college_with_program.sql
-- The page then has to add a college and its programmes in separate steps again (put the old Programs page back from git).

drop function if exists public.registrar_add_college_with_program(text, text, text);
