-- 163_dean_subject_credits.sql
--
-- STATUS: APPLIED to the live database 16 Dec 2026 (checked there with a rolled-back Dean credit and list change).
--
-- WHY
--   16 Dec 2026: the Dean gets the same crediting access as the Registrar (credit a subject, many at once, take a
--   credit back, set the student type), for students of the Dean's own programmes, and both can manage the list of
--   old-school subjects that count for one of ours.
--
-- WHAT CHANGES
--   credit_role(student)          who is asking: 'registrar_staff', 'department_staff' or nobody. With no student, the role alone.
--   the credit functions          accept either role; the audit log records which one. When the Dean credits, the Registrar is told.
--   save_subject_equivalent       add or edit a creditable subject (subject_equivalent)
--   remove_subject_equivalent     remove one
--   Unchanged: moving a student to another programme and confirming a claim made at registration stay with the Registrar.
--
-- The credit functions are edited in place from their live text; the script stops if a line it expects is not there.
-- TO UNDO: db/163_rollback.sql.

begin;

create or replace function public.credit_role(p_student uuid default null)
returns text language sql stable security definer set search_path to 'public', 'pg_temp'
as $$
    select case
        when exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved)
             and (p_student is null or public.is_registrar_of_student(p_student)) then 'registrar_staff'
        when exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved)
             and (p_student is null or public.is_department_of_student(p_student)) then 'department_staff'
    end
$$;
revoke all on function public.credit_role(uuid) from public, anon;
grant execute on function public.credit_role(uuid) to authenticated;

do $patch$
declare
    fn record; d text; before text;
begin
    for fn in select p.oid, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('_credit_subject_core', 'registrar_credit_many', 'registrar_revoke_credit', 'registrar_set_student_type', 'curriculum_student_count') loop
        d := pg_get_functiondef(fn.oid);
        before := d;
        if fn.proname = 'curriculum_student_count' then
            d := replace(d, 'not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved)', 'public.credit_role() is null');
            d := replace(d, 'v_prog = any (public.my_registrar_programs())', 'v_prog = any (public.my_registrar_programs() || public.my_department_programs())');
        else
            d := replace(d, 'not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved)', 'public.credit_role() is null');
            d := replace(d, 'not public.is_registrar_of_student(p_student)', 'public.credit_role(p_student) is null');
            d := replace(d, 'not public.is_registrar_of_student(v_c.student_id)', 'public.credit_role(v_c.student_id) is null');
            d := replace(d, 'auth.uid(), ''registrar_staff'',', 'auth.uid(), public.credit_role(),');
            d := replace(d, 'v_stud.program_id, ''dept'',', 'v_stud.program_id, case when public.credit_role() = ''department_staff'' then ''registrar'' else ''dept'' end,');
            d := replace(d, 'Only the Registrar can', 'Only the Registrar or the Dean can');
        end if;
        if d = before or position('public.credit_role' in d) = 0 then
            raise exception 'db/163: % does not look as expected; nothing changed', fn.proname;
        end if;
        execute d;
    end loop;
end
$patch$;

-- may the caller manage a creditable subject that points at this subject of ours?
create or replace function public._equivalent_allowed(p_subject_id integer)
returns boolean language sql stable security definer set search_path to 'public', 'pg_temp'
as $$
    select exists (
        select 1 from public.subject s join public.prospectus pr on pr.id = s.prospectus_id
         where s.id = p_subject_id
           and ((public.credit_role() = 'registrar_staff' and pr.program_id = any (public.my_registrar_programs()))
             or (public.credit_role() = 'department_staff' and public.department_covers_program(pr.program_id))))
$$;
revoke all on function public._equivalent_allowed(integer) from public, anon, authenticated;

create or replace function public.save_subject_equivalent(p_id integer, p_old_code text, p_old_title text, p_subject_id integer)
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
declare
    v_code  text := upper(public._credit_text(p_old_code, 1, 30));
    v_title text := public._credit_text(p_old_title, 2, 150);
    v_old   public.subject_equivalent%rowtype;
    v_id    integer;
begin
    if public.credit_role() is null then raise exception 'Only the Registrar or the Dean can manage creditable subjects.' using errcode = '42501'; end if;
    if v_code is null then raise exception 'Give the old subject code (up to 30 characters).' using errcode = '22023'; end if;
    if v_title is null then raise exception 'Give the old subject title (2 to 150 characters).' using errcode = '22023'; end if;
    if not exists (select 1 from public.subject where id = p_subject_id and is_active) or not public._equivalent_allowed(p_subject_id) then
        raise exception 'Choose a subject from a curriculum of your programme.' using errcode = '22023';
    end if;
    if exists (select 1 from public.subject_equivalent where upper(old_code) = v_code and lower(old_title) = lower(v_title)
               and subject_id = p_subject_id and id is distinct from p_id) then
        raise exception 'That pair is already in the list.' using errcode = '23505';
    end if;
    if p_id is null then
        insert into public.subject_equivalent (old_code, old_title, subject_id, created_by) values (v_code, v_title, p_subject_id, auth.uid()) returning id into v_id;
    else
        select * into v_old from public.subject_equivalent where id = p_id;
        if not found or not public._equivalent_allowed(v_old.subject_id) then raise exception 'That entry was not found.' using errcode = 'P0002'; end if;
        update public.subject_equivalent set old_code = v_code, old_title = v_title, subject_id = p_subject_id where id = p_id;
        v_id := p_id;
    end if;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), public.credit_role(), 'CREDIT_MATCH_SAVED', 'subject_equivalent', v_id::text,
            jsonb_build_object('old_code', v_code, 'old_title', v_title, 'subject_id', p_subject_id));
    return v_id;
end
$$;
revoke all on function public.save_subject_equivalent(integer, text, text, integer) from public, anon;
grant execute on function public.save_subject_equivalent(integer, text, text, integer) to authenticated;

create or replace function public.remove_subject_equivalent(p_id integer)
returns void language plpgsql security definer set search_path to 'public', 'pg_temp'
as $$
declare v_old public.subject_equivalent%rowtype;
begin
    if public.credit_role() is null then raise exception 'Only the Registrar or the Dean can manage creditable subjects.' using errcode = '42501'; end if;
    select * into v_old from public.subject_equivalent where id = p_id;
    if not found or not public._equivalent_allowed(v_old.subject_id) then raise exception 'That entry was not found.' using errcode = 'P0002'; end if;
    delete from public.subject_equivalent where id = p_id;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), public.credit_role(), 'CREDIT_MATCH_REMOVED', 'subject_equivalent', p_id::text,
            jsonb_build_object('old_code', v_old.old_code, 'old_title', v_old.old_title, 'subject_id', v_old.subject_id));
end
$$;
revoke all on function public.remove_subject_equivalent(integer) from public, anon;
grant execute on function public.remove_subject_equivalent(integer) to authenticated;

commit;
