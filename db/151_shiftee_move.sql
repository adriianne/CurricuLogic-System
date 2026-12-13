-- 151_shiftee_move.sql
--
-- STATUS: APPLIED to the live database on 13 Dec 2026 (the owner said "proceed"). Tried on a laptop first (node db/tools/run_local.mjs 151 --with=150: 24 of 24 ok),
-- then a live rule check on a real Registrar, student and Dean, rolled back (all ok; no grade, student or log row changed afterwards).
--
-- WHY
--   A shiftee leaves one programme of the school for another. Until now nothing moved the student: the account stayed on the old programme and
--   curriculum, so the new curriculum's prerequisites, plans and limits could never apply, and credits had no curriculum to land in.
--   Design: docs/DESIGN-CREDITING-AND-STUDENT-TYPES.md (Part B).
--
-- WHAT
--   1. registrar_shift_targets(student)        the curricula the Registrar may move this student to (active curriculum of each programme
--                                              the Registrar covers, except the one the student is on).
--   2. registrar_shift_student(student, prospectus, reason)
--                                              moves the student to that curriculum, as a shiftee, in ONE step, and keeps the old record:
--        * only the Registrar, and only when the Registrar covers BOTH the old and the new programme;
--        * refused while the student has a plan this term (waiting or approved) or an open overload request: those belong to the old curriculum;
--        * program_id and prospectus_id change; type becomes 'shiftee' and previous_program is the old programme's name (logged);
--        * year level starts again at 1 and rises with what is passed (credited or taken), as it does for everyone;
--        * advisers who do not cover the new programme are taken off the student (the row is kept, marked not active);
--        * old grades are NOT touched: they stay as PASSED rows of the old curriculum's subjects;
--        * audit log, a notice to the student and to the Deans of the old and the new programme.
--   3. shiftee_old_records(student)            the old programme's passed subjects (read-only history), each marked when already carried over.
--   Carrying a subject over is the existing registrar_credit_subject (db/150): the old subject is passed in as old_subject_id.
--   Nothing is decided by the system: the Registrar picks what carries over, and a credit can be taken back.
--
-- Roll back with db/151_rollback.sql (it does NOT move a student back; use the move again for that).

begin;

create or replace function public.registrar_shift_targets(p_student uuid)
returns table (prospectus_id integer, program_id integer, program_name text, curriculum text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_stud public.university_student%rowtype;
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can ask this.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    return query
    select pr.id, pg.id, pg.name::text,
           (pr.academic_year::text || '-' || (pr.academic_year + 1)::text)
      from public.prospectus pr
      join public.program pg on pg.id = pr.program_id
     where pr.is_active
       and pr.program_id = any (public.my_registrar_programs())
       and pr.program_id is distinct from v_stud.program_id
     order by pg.name;
end;
$function$;
revoke all on function public.registrar_shift_targets(uuid) from public, anon;
grant execute on function public.registrar_shift_targets(uuid) to authenticated;

create or replace function public.registrar_shift_student(p_student uuid, p_prospectus integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud   public.university_student%rowtype;
    v_pros   public.prospectus%rowtype;
    v_old    text;
    v_new    text;
    v_why    text := public._credit_text(p_reason, 5, 300);
    v_year   integer;
    v_term   integer;
    v_cut    integer;
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can move a student to another programme.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student for update;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    select * into v_pros from public.prospectus where id = p_prospectus;
    if not found or not v_pros.is_active then
        raise exception 'Choose the active curriculum of the programme the student moves to.' using errcode = '22023';
    end if;
    if not (v_pros.program_id = any (public.my_registrar_programs())) then
        raise exception 'You do not cover that programme, so you cannot move a student into it.' using errcode = '42501';
    end if;
    if v_pros.program_id is not distinct from v_stud.program_id then
        raise exception 'The student is already in that programme.' using errcode = '22023';
    end if;
    if v_why is null or char_length(regexp_replace(v_why, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Give the reason, in words (5 to 300 characters).' using errcode = '22023';
    end if;

    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if exists (select 1 from public.request r
                where r.student_id = p_student and r.requested_year = v_year and r.requested_term = v_term
                  and r.status in ('submitted', 'approved', 'partially_approved') and coalesce(r.registrar_status, '') <> 'rejected') then
        raise exception 'The student has a plan this term (waiting or approved). It belongs to the old curriculum: settle it first.' using errcode = '22023';
    end if;
    if exists (select 1 from public.overload_request o
                where o.student_id = p_student and o.academic_year = v_year and o.term = v_term and o.status in ('pending', 'approved')) then
        raise exception 'The student has an open overload request this term. The Dean must settle it first.' using errcode = '22023';
    end if;

    select name::text into v_old from public.program where id = v_stud.program_id;
    select name::text into v_new from public.program where id = v_pros.program_id;

    update public.university_student
       set program_id = v_pros.program_id, prospectus_id = v_pros.id, year_level = 1,
           student_type = 'shiftee', previous_program = left(coalesce(v_old, 'Previous programme'), 120)
     where id = p_student;
    insert into public.student_type_log (student_id, old_type, new_type, previous_program, reason, changed_by)
    values (p_student, v_stud.student_type, 'shiftee', left(coalesce(v_old, 'Previous programme'), 120),
            left('Moved from ' || coalesce(v_old, '?') || ' to ' || coalesce(v_new, '?') || '. ' || v_why, 300), auth.uid());

    -- advisers of the old programme who do not cover the new one lose the student (the row is kept)
    update public.advisee_assignment a set is_active = false
     where a.student_id = p_student and a.is_active
       and not exists (select 1 from public.faculty_staff f
                        where f.id = a.faculty_id
                          and (f.program_id = v_pros.program_id
                               or exists (select 1 from public.faculty_program fp where fp.faculty_id = f.id and fp.program_id = v_pros.program_id)));
    get diagnostics v_cut = row_count;

    perform public.sync_student_year_level(p_student);

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', 'SHIFT_STUDENT', 'university_student', p_student::text,
            jsonb_build_object('student_id', v_stud.student_id, 'from_program', v_old, 'to_program', v_new, 'from_prospectus', v_stud.prospectus_id,
                               'to_prospectus', v_pros.id, 'advisers_removed', v_cut, 'reason', v_why));
    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'student_shifted', 'You were moved to another programme',
                left('The Registrar moved you from ' || coalesce(v_old, 'your old programme') || ' to ' || coalesce(v_new, 'your new programme')
                     || '. Your old grades stay on your record, and the Registrar can credit the subjects that carry over.', 1000));
    end if;
    perform public._credit_tell(v_stud.program_id, 'dept', 'student_shifted', 'A student moved out of your programme',
            v_stud.first_name || ' ' || v_stud.last_name || ' (' || v_stud.student_id || ') moved to ' || coalesce(v_new, 'another programme') || '.');
    perform public._credit_tell(v_pros.program_id, 'dept', 'student_shifted', 'A student moved into your programme',
            v_stud.first_name || ' ' || v_stud.last_name || ' (' || v_stud.student_id || ') moved from ' || coalesce(v_old, 'another programme')
            || '. Credited subjects will appear once the Registrar enters them.');
    return jsonb_build_object('ok', true, 'advisers_removed', v_cut, 'from', v_old, 'to', v_new);
end;
$function$;
revoke all on function public.registrar_shift_student(uuid, integer, text) from public, anon;
grant execute on function public.registrar_shift_student(uuid, integer, text) to authenticated;

create or replace function public.shiftee_old_records(p_student uuid)
returns table (record_id integer, subject_id integer, code text, title text, units numeric, grade text, grade_points numeric,
               taken_year integer, taken_term integer, carried boolean)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_stud public.university_student%rowtype;
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can ask this.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    return query
    select r.id, s.id, s.code::text, s.title::text, s.units, r.grade::text, r.grade_points, r.taken_year, r.taken_term,
           exists (select 1 from public.subject_credit c where c.student_id = p_student and c.old_subject_id = s.id and c.revoked_at is null)
      from public.academic_record r
      join public.subject s on s.id = r.subject_id
     where r.student_id = p_student and r.status = 'PASSED' and r.record_source = 'taken'
       and s.prospectus_id is distinct from v_stud.prospectus_id
     order by s.code;
end;
$function$;
revoke all on function public.shiftee_old_records(uuid) from public, anon;
grant execute on function public.shiftee_old_records(uuid) to authenticated;

commit;
