-- 141_registrar_sets_term.sql
--
-- STATUS: APPLIED to the live database on 8 Dec 2026 (the owner said "go ahead, admin view-only"). Checked with a rolled-back test as a Registrar (changes it, audited as registrar_staff), a Dean, the Administrator (read only), a student and anon (all refused).
--
-- WHY
--   The academic term (which semester everyone works in) was changed by the Administrator on the Admin dashboard. Under the
--   panel's direction (the Registrar's Office is the process owner; the Administrator does less) it moves to the Registrar's
--   Office. The Administrator keeps a read-only view of it.
--
-- WHAT THIS DOES
--   1. registrar_set_term(term, year): an ACTIVE Registrar changes the one system_config row. The year and term are checked, "no
--      change" is refused, and updated_by is the Registrar. The existing audit trigger on system_config records every change
--      (UPDATE_SYSTEM_CONFIG, old and new value, who).
--   2. term_offering_count(term, year): how many offerings are scheduled for a term, only a number. The Registrar page uses it to
--      warn "no schedule exists for that term yet" (a Registrar cannot read every offering row, so it cannot count them itself).
--   3. The Administrator's direct UPDATE rule on system_config is dropped, so the function above is the only way to change the
--      term. Everyone signed in can still READ it (unchanged).
--
-- TO UNDO: db/141_rollback.sql

create or replace function public.registrar_set_term(p_term integer, p_year integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_term integer;
    v_year integer;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can change the academic term.' using errcode = '42501';
    end if;
    if p_term is null or p_term not between 1 and 3 then
        raise exception 'Choose a term: 1st Sem, 2nd Sem or Summer.' using errcode = '22023';
    end if;
    if p_year is null or p_year not between 2000 and 2100 then
        raise exception 'Enter the academic year as a four-digit year, such as 2026.' using errcode = '22023';
    end if;

    select current_term, current_academic_year into v_term, v_year from public.system_config where id = 1 for update;
    if not found then
        raise exception 'The term setting is missing.' using errcode = 'P0002';
    end if;
    if v_term = p_term and v_year = p_year then
        raise exception 'That is already the current term.' using errcode = '22023';
    end if;

    update public.system_config
       set current_term = p_term, current_academic_year = p_year, updated_by = auth.uid(), updated_at = now()
     where id = 1;

    return jsonb_build_object('ok', true, 'term', p_term, 'year', p_year);
end;
$function$;

revoke all on function public.registrar_set_term(integer, integer) from public, anon;
grant execute on function public.registrar_set_term(integer, integer) to authenticated;

create or replace function public.term_offering_count(p_term integer, p_year integer)
returns integer
language sql
stable
security definer
set search_path to 'public'
as $function$
    select case when public._is_active_registrar() or public.is_system_admin()
                then (select count(*)::integer from public.subject_offering where academic_year = p_year and term = p_term)
           end;
$function$;

revoke all on function public.term_offering_count(integer, integer) from public, anon;
grant execute on function public.term_offering_count(integer, integer) to authenticated;

-- the function is now the only way in
drop policy if exists "only system admin can update system_config" on public.system_config;
