-- 153_admin_student_type.sql
--
-- STATUS: APPLIED to the live database on 13 Dec 2026 (the owner said yes). Tried on a laptop first (node db/tools/run_local.mjs 153 --with=150: 14 of 14 ok), then a live rule check on a real
-- System Administrator and two real fresh accounts, rolled back (12 of 12 ok; nothing left behind).
--
-- WHY
--   The Admin's Create Accounts form offered only "New student" or "Existing student". A transferee or a shiftee had to be created as "Existing"
--   and the Registrar had to set the type afterwards. The account's declared_path can only be new or existing (a database rule), and
--   _provision_account (the big account creator) is left alone on purpose.
--
-- WHAT
--   set_student_background(student_id, type, previous_programme): the Admin sets the type of an account that was JUST created, the same way the form
--   already calls set_student_middle_name and set_student_curriculum right after create_user_account.
--     * only the System Administrator (is_system_admin());
--     * only transferee or shiftee (a shiftee must name the programme they came from);
--     * only on a fresh account: the type is still regular and the student has no grade rows at all, so it cannot be used to relabel a student
--       who already has a history (the Registrar does that, with a reason, in db/150);
--     * the change goes in the type log and the audit log.
--
-- Roll back with db/153_rollback.sql.

begin;

create or replace function public.set_student_background(p_student_id text, p_type text, p_previous_program text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    s      public.university_student%rowtype;
    v_type text := lower(btrim(coalesce(p_type, '')));
    v_prev text := public._credit_text(p_previous_program, 2, 120);
begin
    if not public.is_system_admin() then
        raise exception 'Only the System Administrator can set this when creating an account.' using errcode = '42501';
    end if;
    select * into s from public.university_student where student_id = p_student_id;
    if not found then
        raise exception 'No student with ID %.', p_student_id using errcode = 'P0002';
    end if;
    if v_type not in ('transferee', 'shiftee') then
        raise exception 'The type must be transferee or shiftee.' using errcode = '22023';
    end if;
    if p_previous_program is not null and v_prev is null then
        raise exception 'The previous programme must be 2 to 120 characters.' using errcode = '22023';
    end if;
    if v_type = 'shiftee' and v_prev is null then
        raise exception 'Name the programme the student shifted from.' using errcode = '22023';
    end if;
    if v_type <> 'shiftee' then v_prev := null; end if;
    if s.student_type is distinct from 'regular' or exists (select 1 from public.academic_record where student_id = s.id) then
        raise exception 'This account already has a type or a record. The Registrar changes the type from the student''s page.' using errcode = '22023';
    end if;

    update public.university_student set student_type = v_type, previous_program = v_prev where id = s.id;
    insert into public.student_type_log (student_id, old_type, new_type, previous_program, reason, changed_by)
    values (s.id, 'regular', v_type, v_prev, 'Set by the System Administrator when the account was created', auth.uid());
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'system_administrator', 'SET_STUDENT_TYPE', 'university_student', s.id::text,
            jsonb_build_object('student_id', s.student_id, 'from', 'regular', 'to', v_type, 'previous_program', v_prev, 'at', 'account creation'));
    return jsonb_build_object('ok', true, 'type', v_type);
end;
$function$;
revoke all on function public.set_student_background(text, text, text) from public, anon;
grant execute on function public.set_student_background(text, text, text) to authenticated;

commit;
