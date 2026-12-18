-- 169_activate_forward_only.sql
--
-- STATUS: APPLIED to the live database 18 Dec 2026 (an older year is refused, checked with a rolled-back call).
--
-- WHY
--   18 Dec 2026: making an older curriculum active would put new students on it. The default moves forward only again
--   (db/117). An older version can still be published so that chosen students are placed on it.
--
-- TO UNDO: run db/164_activate_any_year.sql.

begin;

create or replace function public.activate_prospectus(target_id integer)
returns void language plpgsql security definer set search_path to 'public'
as $function$
declare v_program integer; v_year integer; v_current integer; v_active integer; v_retired timestamptz;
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
    select max(academic_year) into v_active from prospectus where program_id = v_program and is_active and id <> target_id;
    if v_active is not null and v_year < v_active then
        raise exception 'The % curriculum is older than the active % curriculum. The default can only move forward, so new students are never placed on an older curriculum by mistake. To let students be placed on the older one, use Publish instead.', v_year, v_active using errcode = '22023';
    end if;
    update prospectus set is_active = false, updated_at = now() where program_id = v_program and is_active and id <> target_id;
    update prospectus set is_active = true, published_at = coalesce(published_at, now()), updated_at = now() where id = target_id;
end;
$function$;
revoke execute on function public.activate_prospectus(integer) from public, anon;
grant execute on function public.activate_prospectus(integer) to authenticated;

commit;
