-- 138_registrar_sees_deans.sql
--
-- STATUS: APPLIED to the live database on 7 Dec 2026, after the owner said go ahead. Checked with a rolled-back test: a Registrar sees only their own programmes (5 rows), a Dean sees none, the Admin sees all (9), anon is refused.
--
-- WHY
--   The Registrar's Programs page has a read-only Dean column. A Registrar may read department_program (which Dean covers
--   which programme) but NOT department_staff, so the page could not see any name and flagged every programme "Needs a Dean".
--   This function gives the page the one thing it needs, a Dean's NAME next to a programme, and nothing else about the
--   account (no email, no employee ID).
--
-- WHO MAY CALL IT
--   An active Registrar (for the programmes they cover) or the System administrator (all). Stopped Deans are left out.
--
-- TO UNDO: drop function public.program_deans();

create or replace function public.program_deans()
returns table (program_id integer, dean_name text)
language sql
stable
security definer
set search_path to 'public'
as $function$
    select dp.program_id,
           coalesce(nullif(btrim(coalesce(d.first_name, '') || ' ' || coalesce(d.last_name, '')), ''), 'Unnamed')
      from public.department_program dp
      join public.department_staff d on d.id = dp.department_id and d.is_approved
     where public.is_system_admin()
        or (public._is_active_registrar() and dp.program_id = any (public.my_registrar_programs()));
$function$;

revoke all on function public.program_deans() from public, anon;
grant execute on function public.program_deans() to authenticated;
