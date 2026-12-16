-- 167_dean_year_level.sql
--
-- STATUS: APPLIED to the live database on 17 Dec 2026 (the owner said yes). Tried on a laptop first (run_local 167 --with=150,151,163,165: 9 of 9 ok).
--
-- WHY
--   The Dean can change a student's year level (asked 17 Dec 2026). The year level follows the passed subjects (db/120) and only goes up, so a
--   lower level set by hand would be pushed back up at the next grade change. A lock keeps the Dean's choice until it is switched to automatic.
--
-- WHAT
--   university_student.year_level_locked      the Dean chose the level: the grade triggers leave it alone
--   dean_year_level(student)                  what is on file, what the grades say, whether it is locked, and the programme's last year
--   dean_set_year_level(student, level)       set and lock a level; level null = back to automatic. Audit log and a notice to the student.
--
-- Roll back with db/167_rollback.sql.

begin;

alter table public.university_student add column if not exists year_level_locked boolean not null default false;

create or replace function public.sync_student_year_level(p_student uuid)
returns void language sql security definer set search_path to 'public'
as $function$
    update university_student u set year_level = public.year_level_for(u.id)
     where u.id = p_student and not u.year_level_locked and public.year_level_for(u.id) > coalesce(u.year_level, 0);
$function$;

create or replace function public.sync_year_levels_new()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
    update university_student u set year_level = y.lvl
      from (select s.id, public.year_level_for(s.id) as lvl from university_student s where s.id in (select distinct student_id from new_rows)) y
     where u.id = y.id and not u.year_level_locked and y.lvl > coalesce(u.year_level, 0);
    return null;
end;
$function$;

create or replace function public.sync_year_levels_old()
returns trigger language plpgsql security definer set search_path to 'public'
as $function$
begin
    update university_student u set year_level = y.lvl
      from (select s.id, public.year_level_for(s.id) as lvl from university_student s where s.id in (select distinct student_id from old_rows)) y
     where u.id = y.id and not u.year_level_locked and y.lvl > coalesce(u.year_level, 0);
    return null;
end;
$function$;

-- a move to another programme starts again at year 1 (db/151): a level locked for the old programme must not follow the student
create or replace function public._unlock_year_on_move()
returns trigger language plpgsql set search_path to 'public', 'pg_temp'
as $function$
begin
    if new.program_id is distinct from old.program_id then new.year_level_locked := false; end if;
    return new;
end;
$function$;
revoke all on function public._unlock_year_on_move() from public, anon, authenticated;
drop trigger if exists university_student_year_unlock on public.university_student;
create trigger university_student_year_unlock before update of program_id on public.university_student
    for each row execute function public._unlock_year_on_move();

create or replace function public.dean_year_level(p_student uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_temp'
as $function$
declare v public.university_student; v_max integer;
begin
    v := public._dean_student(p_student);
    select max(s.year_level) into v_max from public.subject s
     where s.prospectus_id = public._effective_prospectus(v.prospectus_id, v.program_id) and s.is_active;
    return jsonb_build_object('level', v.year_level, 'computed', public.year_level_for(p_student), 'locked', v.year_level_locked,
                              'last', coalesce(v_max, 4));
end;
$function$;
revoke all on function public.dean_year_level(uuid) from public, anon;
grant execute on function public.dean_year_level(uuid) to authenticated;

create or replace function public.dean_set_year_level(p_student uuid, p_level integer)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare v public.university_student; v_max integer; v_new integer;
begin
    v := public._dean_student(p_student);
    perform 1 from public.university_student where id = p_student for update;
    select max(s.year_level) into v_max from public.subject s
     where s.prospectus_id = public._effective_prospectus(v.prospectus_id, v.program_id) and s.is_active;
    if p_level is not null and (p_level < 1 or p_level > coalesce(v_max, 4)) then
        raise exception 'Choose a year level from 1 to %.', coalesce(v_max, 4) using errcode = '22023';
    end if;
    v_new := coalesce(p_level, public.year_level_for(p_student));
    update public.university_student set year_level = v_new, year_level_locked = (p_level is not null) where id = p_student;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'department_staff', 'SET_YEAR_LEVEL', 'university_student', p_student::text,
            jsonb_build_object('student_id', v.student_id, 'year_level', v.year_level, 'locked', v.year_level_locked),
            jsonb_build_object('student_id', v.student_id, 'year_level', v_new, 'locked', p_level is not null));
    if v.user_id is not null and v_new is distinct from v.year_level then
        insert into public.notification (user_id, type, title, message)
        values (v.user_id, 'year_level_changed', 'Your year level was changed', 'The Dean set your year level to ' || v_new || '.');
    end if;
    return jsonb_build_object('ok', true, 'level', v_new, 'locked', p_level is not null);
end;
$function$;
revoke all on function public.dean_set_year_level(uuid, integer) from public, anon;
grant execute on function public.dean_set_year_level(uuid, integer) to authenticated;

commit;
