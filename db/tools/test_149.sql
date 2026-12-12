-- test_149.sql  -- the live check for db/149 (undo a Dean's decision). Run as ONE batch: it applies the db/149 body INSIDE the batch, acts as the
-- real Department staff, a student and anonymous, and ends by raising an exception with the results, so NOTHING is saved.
-- Expected: every line says "ok".

create or replace function public.dept_undo_overload(p_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row  public.overload_request%rowtype;
    v_stud public.university_student%rowtype;
    v_year integer;
    v_term integer;
    v_was  text;
begin
    if auth.uid() is null or not exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department staff can undo a decision.' using errcode = '42501';
    end if;

    select * into v_row from public.overload_request where id = p_id for update;
    if not found or not public.is_department_of_student(v_row.student_id) then
        raise exception 'That request was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_row.status not in ('approved', 'declined') then
        raise exception 'Only a request that was approved or declined can be undone.' using errcode = '22023';
    end if;
    if v_row.decided_at is null or v_row.decided_at < now() - interval '10 minutes' then
        raise exception 'It was decided more than 10 minutes ago, so it can no longer be undone.' using errcode = '22023';
    end if;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if v_row.academic_year is distinct from v_year or v_row.term is distinct from v_term then
        raise exception 'This request is from an earlier term.' using errcode = '22023';
    end if;
    if v_row.status = 'approved' and exists (select 1 from public.request where overload_request_id = p_id) then
        raise exception 'The student already used this approval in a plan.' using errcode = '22023';
    end if;
    if v_row.status = 'declined' and exists (
        select 1 from public.overload_request o
         where o.student_id = v_row.student_id and o.academic_year = v_row.academic_year and o.term = v_row.term
           and o.id <> p_id and o.status in ('pending', 'approved')) then
        raise exception 'The student already sent a new request this term.' using errcode = '22023';
    end if;

    select * into v_stud from public.university_student where id = v_row.student_id;
    v_was := v_row.status;

    update public.overload_request
       set status = 'pending', approved_units = null, decided_by = null, decided_at = null, decision_reason = null
     where id = p_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'UNDO_OVERLOAD', 'overload_request', p_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'was', v_was, 'year', v_year, 'term', v_term));

    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'overload_undone', 'The Dean took back a decision',
                'Your overload request is waiting for the Dean again. You will be told once it is decided.');
    end if;
    return jsonb_build_object('ok', true, 'was', v_was);
end;
$function$;

revoke all on function public.dept_undo_overload(integer) from public, anon;
grant execute on function public.dept_undo_overload(integer) to authenticated;

do $t$
declare
    r text := '';
    v_dean uuid; v_stud public.university_student%rowtype;
    v_year integer; v_term integer; v_id integer; v_sub integer; v_n integer; v_st text; v_au integer;
begin
    select user_id into v_dean from public.department_staff where is_approved order by created_at limit 1;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    -- a student of the Dean's programme who has no overload request at all, so no real request is touched
    select s.* into v_stud from public.university_student s
     where s.is_approved and s.user_id is not null and s.prospectus_id is not null
       and s.program_id in (select program_id from public.department_staff where user_id = v_dean and program_id is not null
                            union select dp.program_id from public.department_program dp join public.department_staff d on d.id = dp.department_id where d.user_id = v_dean)
       and not exists (select 1 from public.overload_request o where o.student_id = s.id)
     order by s.created_at limit 1;
    select id into v_sub from public.subject where prospectus_id = v_stud.prospectus_id and is_active limit 1;
    r := r || E'0 info: dean ' || coalesce(v_dean::text, 'none') || ', student ' || coalesce(v_stud.student_id, 'none') || E'\n';
    if v_dean is null or v_stud.id is null then raise exception 'test setup is not complete'; end if;

    -- 1. an approval just made can be undone
    insert into public.overload_request (student_id, program_id, academic_year, term, subject_ids, requested_units, reason, status, approved_units, decided_by, decided_at)
    values (v_stud.id, v_stud.program_id, v_year, v_term, array[v_sub], 3, 'Test overload to undo', 'approved', 3, v_dean, now()) returning id into v_id;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.dept_undo_overload(v_id);
    reset role;
    select status, approved_units into v_st, v_n from public.overload_request where id = v_id;
    r := r || case when v_st = 'pending' and v_n is null then E'1 ok: an approval just made goes back to waiting, with no approved units\n' else E'1 FAILED: ' || v_st || E'\n' end;
    select count(*) into v_au from public.audit_log where action = 'UNDO_OVERLOAD' and record_id = v_id::text;
    r := r || case when v_au = 1 then E'2 ok: the undo is written to the audit log\n' else E'2 FAILED: audit rows ' || v_au || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'overload_undone';
    r := r || case when v_n = 1 then E'3 ok: the student is told it is waiting again\n' else E'3 FAILED: notices ' || v_n || E'\n' end;

    -- 2. a waiting request cannot be undone
    set local role authenticated;
    begin perform public.dept_undo_overload(v_id); r := r || E'4 waiting: ALLOWED (BAD)\n';
    exception when others then r := r || E'4 ok: a request that is only waiting cannot be undone\n'; end;
    reset role;

    -- 3. a decline just made can be undone
    update public.overload_request set status = 'declined', approved_units = null, decided_by = v_dean, decided_at = now(), decision_reason = 'Test decline' where id = v_id;
    set local role authenticated;
    perform public.dept_undo_overload(v_id);
    reset role;
    select status into v_st from public.overload_request where id = v_id;
    r := r || case when v_st = 'pending' then E'5 ok: a decline just made goes back to waiting\n' else E'5 FAILED: ' || v_st || E'\n' end;

    -- 4. a decision older than 10 minutes cannot be undone
    update public.overload_request set status = 'approved', approved_units = 3, decided_by = v_dean, decided_at = now() - interval '11 minutes' where id = v_id;
    set local role authenticated;
    begin perform public.dept_undo_overload(v_id); r := r || E'6 old decision: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: a decision older than 10 minutes cannot be undone\n'; end;
    reset role;

    -- 5. an approval already used in a plan cannot be undone
    update public.overload_request set decided_at = now() where id = v_id;
    insert into public.request (student_id, prospectus_id, requested_term, requested_year, status, overload_request_id, overload_units)
    values (v_stud.id, v_stud.prospectus_id, v_term, v_year, 'submitted', v_id, 2);
    set local role authenticated;
    begin perform public.dept_undo_overload(v_id); r := r || E'7 used approval: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: an approval already used in a plan cannot be undone\n'; end;
    reset role;
    delete from public.request where overload_request_id = v_id;

    -- 6. a decline cannot be undone when the student already sent a new request
    update public.overload_request set status = 'declined', approved_units = null, decision_reason = 'Test decline', decided_at = now() where id = v_id;
    insert into public.overload_request (student_id, program_id, academic_year, term, subject_ids, requested_units, reason, status)
    values (v_stud.id, v_stud.program_id, v_year, v_term, array[v_sub], 3, 'A new request after the decline', 'pending');
    set local role authenticated;
    begin perform public.dept_undo_overload(v_id); r := r || E'8 after a new request: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: a decline cannot be undone once the student sent a new request\n'; end;
    reset role;

    -- 7. the student and anonymous cannot undo
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.dept_undo_overload(v_id); r := r || E'9 student: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: a student cannot undo a decision\n'; end;
    reset role;
    set local role anon;
    begin perform public.dept_undo_overload(v_id); r := r || E'10 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: someone not signed in is refused\n'; end;
    reset role;

    raise exception E'\nTEST 149 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
