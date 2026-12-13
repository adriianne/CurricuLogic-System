-- 155_type_change_reason.sql
--
-- STATUS: APPLIED LIVE 13 Dec 2026 (tried on a laptop first: node db/tools/run_local.mjs 155 --with=150,153,154; rolled-back live test passed 7 of 7).
--
-- WHY
--   The Registrar can change the type of a student who is already a transferee, a shiftee or a returnee (including back to Regular). The change was logged
--   with who and when, but not why. Now a reason is required for that kind of change. Setting the FIRST tag (from Regular) still needs none.
--
-- WHAT
--   registrar_set_student_type (db/154) is replaced by the same function with one more rule: when the student's type is not Regular and it (or the
--   programme a shiftee came from) really changes, a reason of 5 to 300 characters, in words, is required. Saving the same type again needs nothing.
--   Everything else in it is unchanged. The reason goes in the type log, as before.
--
-- Roll back with db/155_rollback.sql.

begin;

create or replace function public.registrar_set_student_type(p_student uuid, p_type text, p_previous_program text default null, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud public.university_student%rowtype;
    v_type text := lower(btrim(coalesce(p_type, '')));
    v_prev text := public._credit_text(p_previous_program, 2, 120);
    v_why  text := public._credit_text(p_reason, 5, 300);
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can set the student type.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_type not in ('regular', 'transferee', 'returnee', 'shiftee') then
        raise exception 'The type must be regular, transferee, returnee or shiftee.' using errcode = '22023';
    end if;
    if p_previous_program is not null and v_prev is null then raise exception 'The previous programme must be 2 to 120 characters.' using errcode = '22023'; end if;
    if p_reason is not null and v_why is null then raise exception 'The reason must be 5 to 300 characters.' using errcode = '22023'; end if;
    if v_type = 'shiftee' and v_prev is null then raise exception 'Name the programme the student shifted from.' using errcode = '22023'; end if;
    if v_type <> 'shiftee' then v_prev := null; end if;

    -- Changing a tag that is already set (a transferee, a shiftee or a returnee) needs a reason; the first tag, set from Regular, does not.
    if v_stud.student_type <> 'regular' and not (v_type = v_stud.student_type and v_prev is not distinct from v_stud.previous_program)
       and (v_why is null or char_length(regexp_replace(v_why, '[^[:alpha:]]', '', 'g')) < 3) then
        raise exception 'Give the reason for changing the type, in words (5 to 300 characters).' using errcode = '22023';
    end if;
    if v_type = v_stud.student_type and v_prev is not distinct from v_stud.previous_program then
        update public.university_student set claimed_type = null, claimed_previous_program = null where id = p_student and claimed_type is not null;
        return jsonb_build_object('ok', true, 'changed', false);
    end if;

    update public.university_student set student_type = v_type, previous_program = v_prev, claimed_type = null, claimed_previous_program = null where id = p_student;
    insert into public.student_type_log (student_id, old_type, new_type, previous_program, reason, changed_by)
    values (p_student, v_stud.student_type, v_type, v_prev, v_why, auth.uid());
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', 'SET_STUDENT_TYPE', 'university_student', p_student::text,
            jsonb_build_object('student_id', v_stud.student_id, 'from', v_stud.student_type, 'to', v_type, 'previous_program', v_prev));
    return jsonb_build_object('ok', true, 'changed', true);
end;
$function$;
revoke all on function public.registrar_set_student_type(uuid, text, text, text) from public, anon;
grant execute on function public.registrar_set_student_type(uuid, text, text, text) to authenticated;

commit;
