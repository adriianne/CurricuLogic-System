-- 142_registrar_college_with_program.sql
--
-- STATUS: DRAFTED. Applied after the owner's go-ahead for the college cards ("go ahead", 8 Dec 2026), once the page is built.
--
-- WHY
--   The Registrar's Programs page is becoming one card per college, and a new college can be created together with its first
--   programme. Two separate calls could leave a college with no programme if the second one failed (a code already used, a bad
--   name). This function does both in one step: either both exist afterwards, or neither does.
--
-- WHAT IT DOES
--   registrar_add_college_with_program(college name, code, programme name) calls the two existing functions in order:
--   registrar_save_college (the strict college-name rules, the audit row) then registrar_save_program (the code rules, assignment
--   to every active Registrar and to the Deans of the college, the audit row). A failure in either undoes both. Only an active
--   Registrar may call it, the same as the two it uses.
--
-- TO UNDO: drop function public.registrar_add_college_with_program(text, text, text);

create or replace function public.registrar_add_college_with_program(p_college text, p_code text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_college integer;
    v_program integer;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can manage colleges.' using errcode = '42501';
    end if;
    v_college := public.registrar_save_college(p_college, null);
    v_program := public.registrar_save_program(p_code, p_name, v_college, null);
    return jsonb_build_object('college_id', v_college, 'program_id', v_program);
end;
$function$;

revoke all on function public.registrar_add_college_with_program(text, text, text) from public, anon;
grant execute on function public.registrar_add_college_with_program(text, text, text) to authenticated;
