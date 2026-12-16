-- 158_section_override.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026.
--
-- WHY
--   Panel revision: the Dean may force the enrolment of a student into a FULL section. In this system a section is full when
--   the Department has closed it (subject_offering.is_open = false). The Dean may let ONE student into ONE closed section,
--   this term only.
--
-- WHAT THIS ADDS
--   1. Table section_override: one row per allowance, kept for ever (a cancel fills the revoked_* columns).
--   2. grant_section_override / revoke_section_override: the only way to write it. Each checks the caller, writes the audit
--      log and notifies the student.
--   3. Read rules: the student, the Department and Registrar covering the student, the adviser, the Administrator.
--   4. The table joins the Administrator's backup (db/127).
--
-- TO UNDO: db/158_rollback.sql.

begin;

create table if not exists public.section_override (
    id            integer generated always as identity primary key,
    student_id    uuid not null references public.university_student(id) on delete cascade,
    subject_id    integer not null references public.subject(id) on delete cascade,
    section       text not null,
    academic_year integer not null,
    term          integer not null,
    reason        text not null check (char_length(btrim(reason)) between 5 and 300),
    granted_by    uuid,
    granted_at    timestamptz not null default now(),
    revoked_at    timestamptz,
    revoked_by    uuid
);

create unique index if not exists section_override_live
    on public.section_override (student_id, subject_id, section, academic_year, term) where revoked_at is null;

alter table public.section_override enable row level security;
revoke all on public.section_override from anon, authenticated;
grant select on public.section_override to authenticated;
grant all on public.section_override to service_role;

drop policy if exists section_override_read on public.section_override;
create policy section_override_read on public.section_override for select to authenticated
    using (
        exists (select 1 from public.university_student s where s.id = section_override.student_id and s.user_id = auth.uid())
        or public.is_department_of_student(section_override.student_id)
        or public.is_registrar_of_student(section_override.student_id)
        or public.is_adviser_of_student(section_override.student_id)
        or public.is_system_admin()
    );

create or replace function public.grant_section_override(p_student_id uuid, p_subject_id integer, p_section text, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason  text := btrim(coalesce(p_reason, ''));
    v_student public.university_student%rowtype;
    v_pros    integer;
    v_year    integer;
    v_term    integer;
    v_code    text;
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

    v_pros := coalesce(v_student.prospectus_id,
        (select id from public.prospectus where program_id = v_student.program_id and is_active limit 1));
    select code into v_code from public.subject where id = p_subject_id and prospectus_id = v_pros and is_active;
    if v_code is null then
        raise exception 'That subject is not in this student''s curriculum.' using errcode = '22023';
    end if;

    if not exists (select 1 from public.subject_offering
                    where subject_id = p_subject_id and section = p_section and academic_year = v_year and term = v_term and is_open = false) then
        raise exception 'That section is not closed as full this term.' using errcode = '22023';
    end if;

    if exists (select 1 from public.section_override where student_id = p_student_id and subject_id = p_subject_id and section = p_section
                  and academic_year = v_year and term = v_term and revoked_at is null) then
        raise exception 'This student is already allowed into that section.' using errcode = '23505';
    end if;

    insert into public.section_override (student_id, subject_id, section, academic_year, term, reason, granted_by)
    values (p_student_id, p_subject_id, p_section, v_year, v_term, v_reason, auth.uid())
    returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'GRANT_SECTION_OVERRIDE', 'section_override', v_id::text,
            jsonb_build_object('student_id', v_student.student_id, 'subject', v_code || ' ' || p_section,
                               'year', v_year, 'term', v_term, 'reason', v_reason));

    if v_student.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_student.user_id, 'section_allowed', 'You may enrol in a full section',
                left('The Department allowed you into ' || v_code || ' (' || p_section || ') this term. Choose it in Build your plan. Reason: ' || v_reason, 1000));
    end if;

    return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

create or replace function public.revoke_section_override(p_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row  public.section_override%rowtype;
    v_code text;
    v_sid  text;
    v_user uuid;
begin
    select * into v_row from public.section_override where id = p_id for update;
    if auth.uid() is null or v_row.id is null or not public.is_department_of_student(v_row.student_id) then
        raise exception 'Only the Department of this student''s programme can cancel this.' using errcode = '42501';
    end if;
    if v_row.revoked_at is not null then
        raise exception 'This was already cancelled.' using errcode = '22023';
    end if;

    -- once a live plan holds the section, cancelling would leave that plan inconsistent
    if exists (
        select 1 from public.request r
          join public.request_item i on i.request_id = r.id and coalesce(i.status, 'pending') <> 'rejected'
          join public.subject_offering o on o.id = i.offering_id
         where r.student_id = v_row.student_id and r.requested_term = v_row.term and r.requested_year = v_row.academic_year
           and coalesce(r.status, 'submitted') not in ('rejected', 'withdrawn') and r.registrar_status is distinct from 'rejected'
           and i.subject_id = v_row.subject_id and o.section = v_row.section
    ) then
        raise exception 'The student has already sent a plan with this section, so this cannot be cancelled. The adviser can reject the subject instead.'
            using errcode = '23503';
    end if;

    update public.section_override set revoked_at = now(), revoked_by = auth.uid() where id = p_id;

    select code into v_code from public.subject where id = v_row.subject_id;
    select student_id, user_id into v_sid, v_user from public.university_student where id = v_row.student_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values)
    values (auth.uid(), 'department_staff', 'REVOKE_SECTION_OVERRIDE', 'section_override', p_id::text,
            jsonb_build_object('student_id', v_sid, 'subject', v_code || ' ' || v_row.section, 'year', v_row.academic_year, 'term', v_row.term));

    if v_user is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_user, 'section_allowance_cancelled', 'A full-section allowance was cancelled',
                'The Department no longer allows you into ' || v_code || ' (' || v_row.section || ').');
    end if;

    return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.grant_section_override(uuid, integer, text, text) from public, anon;
grant execute on function public.grant_section_override(uuid, integer, text, text) to authenticated;
revoke all on function public.revoke_section_override(integer) from public, anon;
grant execute on function public.revoke_section_override(integer) to authenticated;

-- the backup list (db/127): patched in place, after clash_override
do $mig$
declare
    v_def text;
    v_old text := '''clash_override'',';
    v_new text := '''clash_override'', ''section_override'',';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then return; end if;                               -- only the local stand-in has no backup
    if position('''section_override''' in v_def) > 0 then return; end if;
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
        raise exception 'db/158: the backup list anchor is not found exactly once';
    end if;
    execute replace(v_def, v_old, v_new);
end
$mig$;

commit;
