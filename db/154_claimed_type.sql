-- 154_claimed_type.sql
--
-- STATUS: APPLIED to the live database on 13 Dec 2026 (the owner said go ahead). Tried on a laptop first (node db/tools/run_local.mjs 154 --with=150,153: 15 of 15 ok), then a live rule check on real
-- accounts, rolled back (all ok; nothing left behind).
--
-- WHY
--   The Registrar could only learn that a student is a transferee, shiftee or returnee from the student's papers. A student who requests an account
--   now says what applies to them, and the Registrar confirms or dismisses it. The answer is only a CLAIM: it changes nothing by itself, never
--   credits a subject and never sets the real type.
--
-- WHAT
--   1. university_student.claimed_type ('returnee' | 'transferee' | 'shiftee' or empty) and claimed_previous_program (for a shiftee), both
--      written by the student's own account request (the registration page).
--   2. registrar_resolve_claim(student, accept, previous_programme, reason): the Registrar of the student's programme
--        * accept: the type becomes the claimed one (a shiftee names the programme; the student's own answer is offered), logged;
--        * dismiss: the claim is cleared with a reason, and the type is left as it was;
--        * either way the claim is cleared, so it shows once, and the action is in the audit log.
--      Setting the type directly (registrar_set_student_type, db/150) still works at any time and also clears a waiting claim.
--
-- Roll back with db/154_rollback.sql.

begin;

alter table public.university_student add column if not exists claimed_type text;
alter table public.university_student add column if not exists claimed_previous_program text;
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'university_student_claimed_type_values') then
        alter table public.university_student add constraint university_student_claimed_type_values
            check (claimed_type is null or claimed_type in ('returnee', 'transferee', 'shiftee'));
    end if;
    if not exists (select 1 from pg_constraint where conname = 'university_student_claimed_previous_maxlen') then
        alter table public.university_student add constraint university_student_claimed_previous_maxlen
            check (claimed_previous_program is null or char_length(claimed_previous_program) <= 120);
    end if;
end $$;

-- setting the real type also settles a waiting claim (a claim never outlives the decision)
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

create or replace function public.registrar_resolve_claim(p_student uuid, p_accept boolean, p_previous_program text default null, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud public.university_student%rowtype;
    v_prev text;
    v_why  text := public._credit_text(p_reason, 5, 300);
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can answer this.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student for update;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_stud.claimed_type is null then
        raise exception 'This student has nothing waiting to be confirmed.' using errcode = '22023';
    end if;
    if p_reason is not null and v_why is null then raise exception 'The reason must be 5 to 300 characters.' using errcode = '22023'; end if;

    if coalesce(p_accept, false) then
        v_prev := case when v_stud.claimed_type = 'shiftee'
                       then coalesce(public._credit_text(p_previous_program, 2, 120), public._credit_text(v_stud.claimed_previous_program, 2, 120)) end;
        if v_stud.claimed_type = 'shiftee' and v_prev is null then
            raise exception 'Name the programme the student shifted from.' using errcode = '22023';
        end if;
        update public.university_student
           set student_type = v_stud.claimed_type, previous_program = v_prev, claimed_type = null, claimed_previous_program = null
         where id = p_student;
        insert into public.student_type_log (student_id, old_type, new_type, previous_program, reason, changed_by)
        values (p_student, v_stud.student_type, v_stud.claimed_type, v_prev, coalesce(v_why, 'Confirmed from the student''s own answer when requesting the account'), auth.uid());
        insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
        values (auth.uid(), 'registrar_staff', 'CONFIRM_STUDENT_CLAIM', 'university_student', p_student::text,
                jsonb_build_object('student_id', v_stud.student_id, 'claimed', v_stud.claimed_type, 'previous_program', v_prev));
        return jsonb_build_object('ok', true, 'accepted', true, 'type', v_stud.claimed_type);
    end if;

    if v_why is null or char_length(regexp_replace(v_why, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Give the reason for dismissing it, in words (5 to 300 characters).' using errcode = '22023';
    end if;
    update public.university_student set claimed_type = null, claimed_previous_program = null where id = p_student;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', 'DISMISS_STUDENT_CLAIM', 'university_student', p_student::text,
            jsonb_build_object('student_id', v_stud.student_id, 'claimed', v_stud.claimed_type, 'reason', v_why));
    return jsonb_build_object('ok', true, 'accepted', false);
end;
$function$;
revoke all on function public.registrar_resolve_claim(uuid, boolean, text, text) from public, anon;
grant execute on function public.registrar_resolve_claim(uuid, boolean, text, text) to authenticated;

commit;
