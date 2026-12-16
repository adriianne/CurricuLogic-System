-- 159_late_enrolment.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026.
--
-- WHY
--   Panel revision: late enrolment. Once the semester has started, enrolment is closed and a student may only send a plan
--   when the Dean allows that one student.
--
-- WHAT THIS ADDS
--   1. Table enrolment_status: whether enrolment is open for a term. No row means open, so nothing changes until a Registrar
--      closes it.
--   2. Table late_enrolment: one row per allowance, kept for ever (a cancel fills the revoked_* columns).
--   3. registrar_set_enrolment (Registrar only), grant_late_enrolment / revoke_late_enrolment (the student's Dean only).
--      Each writes the audit log; the Dean's two also notify the student.
--   4. Both tables join the Administrator's backup (db/127).
--   The refusal itself is in the submit-advising-request function.
--
-- TO UNDO: db/159_rollback.sql.

begin;

create table if not exists public.enrolment_status (
    academic_year integer not null,
    term          integer not null,
    is_open       boolean not null,
    changed_by    uuid,
    changed_at    timestamptz not null default now(),
    primary key (academic_year, term)
);

create table if not exists public.late_enrolment (
    id            integer generated always as identity primary key,
    student_id    uuid not null references public.university_student(id) on delete cascade,
    academic_year integer not null,
    term          integer not null,
    reason        text not null check (char_length(btrim(reason)) between 5 and 300),
    granted_by    uuid,
    granted_at    timestamptz not null default now(),
    revoked_at    timestamptz,
    revoked_by    uuid
);

create unique index if not exists late_enrolment_live
    on public.late_enrolment (student_id, academic_year, term) where revoked_at is null;

alter table public.enrolment_status enable row level security;
revoke all on public.enrolment_status from anon, authenticated;
grant select on public.enrolment_status to authenticated;
grant all on public.enrolment_status to service_role;

-- open or closed is no secret from anyone signed in
drop policy if exists enrolment_status_read on public.enrolment_status;
create policy enrolment_status_read on public.enrolment_status for select to authenticated using (true);

alter table public.late_enrolment enable row level security;
revoke all on public.late_enrolment from anon, authenticated;
grant select on public.late_enrolment to authenticated;
grant all on public.late_enrolment to service_role;

drop policy if exists late_enrolment_read on public.late_enrolment;
create policy late_enrolment_read on public.late_enrolment for select to authenticated
    using (
        exists (select 1 from public.university_student s where s.id = late_enrolment.student_id and s.user_id = auth.uid())
        or public.is_department_of_student(late_enrolment.student_id)
        or public.is_registrar_of_student(late_enrolment.student_id)
        or public.is_adviser_of_student(late_enrolment.student_id)
        or public.is_system_admin()
    );

create or replace function public.registrar_set_enrolment(p_open boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_year integer;
    v_term integer;
    v_was  boolean;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can open or close enrolment.' using errcode = '42501';
    end if;
    if p_open is null then
        raise exception 'Say whether enrolment is open or closed.' using errcode = '22023';
    end if;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if v_year is null or v_term is null then
        raise exception 'The current term is not set.' using errcode = '22023';
    end if;

    select is_open into v_was from public.enrolment_status where academic_year = v_year and term = v_term;
    if coalesce(v_was, true) = p_open then
        raise exception 'Enrolment is already %.', case when p_open then 'open' else 'closed' end using errcode = '22023';
    end if;

    insert into public.enrolment_status (academic_year, term, is_open, changed_by)
    values (v_year, v_term, p_open, auth.uid())
    on conflict (academic_year, term) do update set is_open = excluded.is_open, changed_by = excluded.changed_by, changed_at = now();

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', case when p_open then 'OPEN_ENROLMENT' else 'CLOSE_ENROLMENT' end,
            'enrolment_status', v_year || '-' || v_term, jsonb_build_object('year', v_year, 'term', v_term, 'is_open', p_open));

    return jsonb_build_object('ok', true, 'is_open', p_open);
end;
$function$;

create or replace function public.grant_late_enrolment(p_student_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason  text := btrim(coalesce(p_reason, ''));
    v_student public.university_student%rowtype;
    v_year    integer;
    v_term    integer;
    v_id      integer;
begin
    if auth.uid() is null or not public.is_department_of_student(p_student_id) then
        raise exception 'Only the Department of this student''s programme can allow this.' using errcode = '42501';
    end if;
    if char_length(v_reason) < 5 or char_length(v_reason) > 300 then
        raise exception 'Give a reason of 5 to 300 characters.' using errcode = '22023';
    end if;

    select * into v_student from public.university_student where id = p_student_id for update;
    if not found or v_student.is_approved is not true then
        raise exception 'That student account is not active.' using errcode = '22023';
    end if;

    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if v_year is null or v_term is null then
        raise exception 'The current term is not set.' using errcode = '22023';
    end if;

    if not exists (select 1 from public.enrolment_status where academic_year = v_year and term = v_term and is_open = false) then
        raise exception 'Enrolment is still open, so no allowance is needed.' using errcode = '22023';
    end if;

    if exists (select 1 from public.late_enrolment where student_id = p_student_id
                  and academic_year = v_year and term = v_term and revoked_at is null) then
        raise exception 'This student is already allowed to enrol late.' using errcode = '23505';
    end if;

    insert into public.late_enrolment (student_id, academic_year, term, reason, granted_by)
    values (p_student_id, v_year, v_term, v_reason, auth.uid())
    returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'GRANT_LATE_ENROLMENT', 'late_enrolment', v_id::text,
            jsonb_build_object('student_id', v_student.student_id, 'year', v_year, 'term', v_term, 'reason', v_reason));

    if v_student.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_student.user_id, 'late_enrolment_allowed', 'You may enrol late',
                left('The Department allowed you to send a plan although enrolment is closed. Reason: ' || v_reason, 1000));
    end if;

    return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

create or replace function public.revoke_late_enrolment(p_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row  public.late_enrolment%rowtype;
    v_sid  text;
    v_user uuid;
begin
    select * into v_row from public.late_enrolment where id = p_id for update;
    if auth.uid() is null or v_row.id is null or not public.is_department_of_student(v_row.student_id) then
        raise exception 'Only the Department of this student''s programme can cancel this.' using errcode = '42501';
    end if;
    if v_row.revoked_at is not null then
        raise exception 'This was already cancelled.' using errcode = '22023';
    end if;

    update public.late_enrolment set revoked_at = now(), revoked_by = auth.uid() where id = p_id;

    select student_id, user_id into v_sid, v_user from public.university_student where id = v_row.student_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values)
    values (auth.uid(), 'department_staff', 'REVOKE_LATE_ENROLMENT', 'late_enrolment', p_id::text,
            jsonb_build_object('student_id', v_sid, 'year', v_row.academic_year, 'term', v_row.term));

    if v_user is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_user, 'late_enrolment_cancelled', 'Late enrolment was cancelled',
                'The Department no longer allows you to send a plan this term. A plan you already sent stays as it is.');
    end if;

    return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.registrar_set_enrolment(boolean) from public, anon;
grant execute on function public.registrar_set_enrolment(boolean) to authenticated;
revoke all on function public.grant_late_enrolment(uuid, text) from public, anon;
grant execute on function public.grant_late_enrolment(uuid, text) to authenticated;
revoke all on function public.revoke_late_enrolment(integer) from public, anon;
grant execute on function public.revoke_late_enrolment(integer) to authenticated;

-- the backup list (db/127): patched in place, after section_override
do $mig$
declare
    v_def text;
    v_old text := '''section_override'',';
    v_new text := '''section_override'', ''enrolment_status'', ''late_enrolment'',';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then return; end if;                               -- only the local stand-in has no backup
    if position('''late_enrolment''' in v_def) > 0 then return; end if;
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
        raise exception 'db/159: the backup list anchor is not found exactly once';
    end if;
    execute replace(v_def, v_old, v_new);
end
$mig$;

commit;
