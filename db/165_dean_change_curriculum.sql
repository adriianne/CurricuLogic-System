-- 165_dean_change_curriculum.sql
--
-- STATUS: APPLIED to the live database on 17 Dec 2026 (the owner said yes). Tried on a laptop first (run_local 165 --with=150,151,163: 10 of 10 ok).
--
-- WHY
--   The Dean may place a student of their programme on another curriculum year (asked 17 Dec 2026). Until now only the System Administrator
--   could (set_student_curriculum, db/106). A passed subject counts only against the subjects of the student's OWN curriculum, so a plain
--   change would drop the student's progress to zero. These functions move the grade rows to the subject with the same code.
--
-- WHAT
--   dean_curriculum_targets(student)            the curricula the Dean may choose, with how many graded subjects carry over and how many do not
--   dean_change_curriculum(student, prospectus) the change, in one step:
--        * the Dean of the student's programme only; the same programme; published or active, not retired, with subjects
--        * refused while the student has a plan this term (waiting or approved) or an open overload request
--        * grade rows move to the same code in the new curriculum (credits too); a code the new one does not have stays where it is,
--          so moving back brings it back; a subject that already has a grade in the new curriculum is left alone
--        * audit log and a notice to the student
--
-- Roll back with db/165_rollback.sql (it does not move a student back: use the change again for that).

begin;

create or replace function public._curriculum_code(p_code text)
returns text language sql immutable set search_path to 'public', 'pg_temp'
as $$ select upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) $$;
revoke all on function public._curriculum_code(text) from public, anon, authenticated;

create or replace function public._dean_student(p_student uuid)
returns public.university_student
language plpgsql stable security definer set search_path to 'public', 'pg_temp'
as $function$
declare v public.university_student%rowtype;
begin
    if auth.uid() is null or public.credit_role() is distinct from 'department_staff' then
        raise exception 'Only the Dean can change a student''s curriculum here.' using errcode = '42501';
    end if;
    select * into v from public.university_student where id = p_student;
    if not found or not public.department_covers_program(v.program_id) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    return v;
end;
$function$;
revoke all on function public._dean_student(uuid) from public, anon, authenticated;

-- the curriculum the student is really on: their own, or the programme's active one when they have none
create or replace function public._effective_prospectus(p_own integer, p_program integer)
returns integer language sql stable security definer set search_path to 'public', 'pg_temp'
as $$ select coalesce(p_own, (select id from public.prospectus where program_id = p_program and is_active limit 1)) $$;
revoke all on function public._effective_prospectus(integer, integer) from public, anon, authenticated;

create or replace function public.dean_curriculum_targets(p_student uuid)
returns table (prospectus_id integer, academic_year integer, is_active boolean, is_current boolean, carried integer, left_behind integer)
language plpgsql stable security definer set search_path to 'public', 'pg_temp'
as $function$
declare v public.university_student; v_now integer;
begin
    v := public._dean_student(p_student);
    v_now := public._effective_prospectus(v.prospectus_id, v.program_id);
    return query
    with mine as (     -- the codes this student has a grade for, in the curriculum they are on now
        select distinct public._curriculum_code(s.code) as code
          from public.academic_record r join public.subject s on s.id = r.subject_id
         where r.student_id = p_student and s.prospectus_id is not distinct from v_now)
    select p.id, p.academic_year, p.is_active, p.id is not distinct from v_now,
           (select count(*)::integer from mine m where exists
                (select 1 from public.subject s where s.prospectus_id = p.id and s.is_active and public._curriculum_code(s.code) = m.code)),
           (select count(*)::integer from mine m where not exists
                (select 1 from public.subject s where s.prospectus_id = p.id and s.is_active and public._curriculum_code(s.code) = m.code))
      from public.prospectus p
     where p.program_id = v.program_id
       and (p.id is not distinct from v_now
            or (p.retired_at is null and (p.is_active or p.published_at is not null)
                and exists (select 1 from public.subject s where s.prospectus_id = p.id and s.is_active)))
     order by p.academic_year desc;
end;
$function$;
revoke all on function public.dean_curriculum_targets(uuid) from public, anon;
grant execute on function public.dean_curriculum_targets(uuid) to authenticated;

create or replace function public.dean_change_curriculum(p_student uuid, p_prospectus integer)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare
    v        public.university_student;
    v_new    public.prospectus%rowtype;
    v_from   integer;
    v_now    integer;
    v_year   integer;
    v_term   integer;
    v_moved  integer := 0;
    v_left   integer := 0;
    pair     record;
begin
    v := public._dean_student(p_student);
    perform 1 from public.university_student where id = p_student for update;

    v_now := public._effective_prospectus(v.prospectus_id, v.program_id);
    select * into v_new from public.prospectus where id = p_prospectus;
    if not found or v_new.program_id is distinct from v.program_id then
        raise exception 'Choose a curriculum of the student''s own programme.' using errcode = '22023';
    end if;
    if v_now is not distinct from p_prospectus then
        raise exception 'The student is already on that curriculum.' using errcode = '22023';
    end if;
    if v_new.retired_at is not null or not (v_new.is_active or v_new.published_at is not null) then
        raise exception 'Publish that curriculum first. A draft or a retired curriculum cannot take students.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.subject s where s.prospectus_id = p_prospectus and s.is_active) then
        raise exception 'That curriculum has no subjects.' using errcode = '22023';
    end if;

    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if exists (select 1 from public.request r
                where r.student_id = p_student and r.requested_year = v_year and r.requested_term = v_term
                  and r.status in ('submitted', 'approved', 'partially_approved') and coalesce(r.registrar_status, '') <> 'rejected') then
        raise exception 'The student has a plan this term (waiting or approved). Settle it before changing the curriculum.' using errcode = '22023';
    end if;
    if exists (select 1 from public.overload_request o
                where o.student_id = p_student and o.academic_year = v_year and o.term = v_term and o.status in ('pending', 'approved')) then
        raise exception 'The student has an open overload request this term. Settle it before changing the curriculum.' using errcode = '22023';
    end if;

    select p.academic_year into v_from from public.prospectus p where p.id = v_now;

    for pair in
        select distinct o.id as old_id,
               (select n.id from public.subject n
                 where n.prospectus_id = p_prospectus and n.is_active and public._curriculum_code(n.code) = public._curriculum_code(o.code)
                 order by n.id limit 1) as new_id
          from public.academic_record r join public.subject o on o.id = r.subject_id
         where r.student_id = p_student and o.prospectus_id is not distinct from v_now
    loop
        if pair.new_id is null or exists (select 1 from public.academic_record x where x.student_id = p_student and x.subject_id = pair.new_id) then
            v_left := v_left + 1;
        else
            update public.academic_record set subject_id = pair.new_id where student_id = p_student and subject_id = pair.old_id;
            update public.subject_credit set subject_id = pair.new_id where student_id = p_student and subject_id = pair.old_id;
            v_moved := v_moved + 1;
        end if;
    end loop;

    update public.university_student set prospectus_id = p_prospectus where id = p_student;
    perform public.sync_student_year_level(p_student);

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'department_staff', 'UPDATE_CURRICULUM', 'university_student', p_student::text,
            jsonb_build_object('student_id', v.student_id, 'curriculum_year', v_from),
            jsonb_build_object('student_id', v.student_id, 'curriculum_year', v_new.academic_year, 'carried', v_moved, 'left', v_left));
    if v.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v.user_id, 'curriculum_changed', 'Your curriculum was changed',
                left('The Dean placed you on the ' || v_new.academic_year || ' curriculum. ' || v_moved || ' graded subject(s) carried over'
                     || case when v_left > 0 then ' and ' || v_left || ' are not part of it.' else '.' end, 1000));
    end if;
    return jsonb_build_object('ok', true, 'year', v_new.academic_year, 'carried', v_moved, 'left', v_left);
end;
$function$;
revoke all on function public.dean_change_curriculum(uuid, integer) from public, anon;
grant execute on function public.dean_change_curriculum(uuid, integer) to authenticated;

commit;
