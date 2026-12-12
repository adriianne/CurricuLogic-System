-- 149_overload_undo.sql
--
-- STATUS: APPLIED to the live database on 12 Dec 2026 (the owner said yes). Checked with db/tools/test_149.sql: 10 of 10 ok (rolled back).
--
-- WHY
--   db/147 made a Dean's decision final: dept_decide_overload refuses a request that is not waiting. A wrong click on Approve or Decline
--   could only be fixed by the student sending a new request with a new letter. The owner asked for a way to undo a decision.
--
-- WHAT
--   dept_undo_overload(p_id): puts an approved or declined request back to waiting, for 10 minutes after the decision.
--     * only approved Department staff of the student's programme;
--     * only a request that was approved or declined, decided at most 10 minutes ago, in the current term;
--     * an approval cannot be undone once a plan was saved with it (the plan carries its label, request.overload_request_id);
--     * a decline cannot be undone if the student already sent a new request this term (one open request per term);
--     * the decision fields are cleared, the action is written to the audit log, and the student is told the request is waiting again.
--   Nothing else changes. The student's earlier notice stays in their list.
--
-- Roll back with db/149_rollback.sql.

begin;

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

commit;
