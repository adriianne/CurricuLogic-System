-- 154_rollback.sql
-- Removes the claim columns and function (db/154) and puts registrar_set_student_type back to its db/150 form. Types already set stay.

begin;
drop function if exists public.registrar_resolve_claim(uuid, boolean, text, text);
alter table public.university_student drop constraint if exists university_student_claimed_type_values;
alter table public.university_student drop constraint if exists university_student_claimed_previous_maxlen;
alter table public.university_student drop column if exists claimed_type;
alter table public.university_student drop column if exists claimed_previous_program;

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
        return jsonb_build_object('ok', true, 'changed', false);
    end if;

    update public.university_student set student_type = v_type, previous_program = v_prev where id = p_student;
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
