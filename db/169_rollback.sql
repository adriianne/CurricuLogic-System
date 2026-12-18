-- 164_activate_any_year.sql
--
-- STATUS: APPLIED to the live database 17 Dec 2026 (checked there with a rolled-back activation of an older year).
--
-- WHY
--   17 Dec 2026: the Dean may make any curriculum with subjects the active one, whatever its year. db/117 let the
--   default move forward only; that one check is removed. Still refused: a retired version, a version with no
--   subjects, a version whose year has not started, and anybody but the Department of that programme.
--
-- TO UNDO: db/164_rollback.sql.

begin;

create or replace function public.activate_prospectus(target_id integer)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_program integer; v_year integer; v_current integer; v_retired timestamptz;
begin
    if not exists (select 1 from department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department Staff can activate a curriculum version.' using errcode = '42501';
    end if;
    select program_id, academic_year, retired_at into v_program, v_year, v_retired from prospectus where id = target_id;
    if v_program is null then raise exception 'No such prospectus version.' using errcode = '22023'; end if;
    if not public.department_covers_program(v_program) then
        raise exception 'You can only activate a curriculum version of your own programme.' using errcode = '42501';
    end if;
    if v_retired is not null then raise exception 'That version is retired. Restore it first.' using errcode = '22023'; end if;
    if not exists (select 1 from subject where prospectus_id = target_id) then
        raise exception 'That version has no subjects. A student placed on it would have no curriculum to be assessed against.' using errcode = '22023';
    end if;
    select current_academic_year into v_current from system_config where id = 1;
    if v_current is not null and v_year > v_current then
        raise exception 'That version takes effect in % (the system is on %). A student placed on it would have a curriculum that has not started. Activate it when its year begins.', v_year, v_current using errcode = '22023';
    end if;
    update prospectus set is_active = false, updated_at = now() where program_id = v_program and is_active and id <> target_id;
    update prospectus set is_active = true, published_at = coalesce(published_at, now()), updated_at = now() where id = target_id;
end;
$function$;
revoke execute on function public.activate_prospectus(integer) from public, anon;
grant execute on function public.activate_prospectus(integer) to authenticated;

commit;
