-- 135_prerequisite_override.sql
--
-- STATUS: APPLIED to the live database on 6 Dec 2026 (after a backup).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026): "force unlock". The Dean (a Department account) may let ONE student take
--   ONE subject in the current term without its prerequisite or year-level requirement.
--
-- WHAT THIS ADDS
--   1. Table prerequisite_override: one row per unlock, kept for ever (a revoke fills the revoked_* columns).
--   2. grant_prerequisite_override / revoke_prerequisite_override: the only way to write it. Each checks the caller,
--      writes the audit log and notifies the student.
--   3. Read rules: the student, the Department and Registrar covering the student, the adviser, the Administrator.
--   4. The table joins the Administrator's backup (db/127).
--
--   An unlock counts only for the term and year it was made in. Co-requisites, the unit limit, sections and schedule
--   clashes are not affected: the advising engine decides what it skips.
--
-- TO UNDO: db/135_rollback.sql.

begin;

create table if not exists public.prerequisite_override (
    id            integer generated always as identity primary key,
    student_id    uuid not null references public.university_student(id) on delete cascade,
    subject_id    integer not null references public.subject(id) on delete cascade,
    academic_year integer not null,
    term          integer not null,
    reason        text not null check (char_length(btrim(reason)) between 5 and 300),
    granted_by    uuid,
    granted_at    timestamptz not null default now(),
    revoked_at    timestamptz,
    revoked_by    uuid,
    revoke_reason text check (revoke_reason is null or char_length(revoke_reason) <= 300)
);

-- one live unlock per student, subject and term
create unique index if not exists prerequisite_override_live
    on public.prerequisite_override (student_id, subject_id, academic_year, term) where revoked_at is null;

alter table public.prerequisite_override enable row level security;

revoke all on public.prerequisite_override from anon, authenticated;
grant select on public.prerequisite_override to authenticated;
grant all on public.prerequisite_override to service_role;

drop policy if exists prerequisite_override_read on public.prerequisite_override;
create policy prerequisite_override_read on public.prerequisite_override for select to authenticated
    using (
        exists (select 1 from public.university_student s where s.id = prerequisite_override.student_id and s.user_id = auth.uid())
        or public.is_department_of_student(prerequisite_override.student_id)
        or public.is_registrar_of_student(prerequisite_override.student_id)
        or public.is_adviser_of_student(prerequisite_override.student_id)
        or public.is_system_admin()
    );

create or replace function public.grant_prerequisite_override(p_student_id uuid, p_subject_id integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason  text := btrim(coalesce(p_reason, ''));
    v_student public.university_student%rowtype;
    v_sub     public.subject%rowtype;
    v_pros    integer;
    v_year    integer;
    v_term    integer;
    v_id      integer;
begin
    if auth.uid() is null or not public.is_department_of_student(p_student_id) then
        raise exception 'Only the Department of this student''s programme can unlock a subject.' using errcode = '42501';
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

    -- the student's own curriculum, else the active one of their programme
    v_pros := coalesce(v_student.prospectus_id,
        (select id from public.prospectus where program_id = v_student.program_id and is_active limit 1));
    select * into v_sub from public.subject where id = p_subject_id;
    if not found or v_sub.prospectus_id is distinct from v_pros or v_sub.is_active is not true then
        raise exception 'That subject is not in this student''s curriculum.' using errcode = '22023';
    end if;

    if exists (select 1 from public.academic_record
               where student_id = p_student_id and subject_id = p_subject_id and status in ('PASSED', 'ENROLLED')) then
        raise exception 'The student has already passed this subject or is taking it.' using errcode = '22023';
    end if;
    if exists (select 1 from public.prerequisite_override o
               where o.student_id = p_student_id and o.subject_id = p_subject_id
                 and o.academic_year = v_year and o.term = v_term and o.revoked_at is null) then
        raise exception 'This subject is already unlocked for this student this term.' using errcode = '23505';
    end if;

    insert into public.prerequisite_override (student_id, subject_id, academic_year, term, reason, granted_by)
    values (p_student_id, p_subject_id, v_year, v_term, v_reason, auth.uid())
    returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'GRANT_PREREQUISITE_OVERRIDE', 'prerequisite_override', v_id::text,
            jsonb_build_object('student_id', v_student.student_id, 'subject', v_sub.code, 'year', v_year, 'term', v_term, 'reason', v_reason));

    if v_student.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_student.user_id, 'prerequisite_unlocked', 'A subject was unlocked for you',
                left('The Department unlocked ' || v_sub.code || ' for you this term. You can add it in Build your plan. Reason: ' || v_reason, 1000));
    end if;

    return jsonb_build_object('ok', true, 'id', v_id, 'subject', v_sub.code);
end;
$function$;

create or replace function public.revoke_prerequisite_override(p_id integer, p_reason text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row    public.prerequisite_override%rowtype;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
    v_code   text;
    v_sid    text;
    v_user   uuid;
begin
    select * into v_row from public.prerequisite_override where id = p_id for update;
    if auth.uid() is null or v_row.id is null or not public.is_department_of_student(v_row.student_id) then
        raise exception 'Only the Department of this student''s programme can cancel an unlock.' using errcode = '42501';
    end if;
    if v_row.revoked_at is not null then
        raise exception 'This unlock was already cancelled.' using errcode = '22023';
    end if;
    if v_reason is not null and char_length(v_reason) > 300 then
        raise exception 'Keep the reason under 300 characters.' using errcode = '22023';
    end if;

    -- once the subject is in a plan that is still alive, cancelling would leave that plan inconsistent
    if exists (
        select 1 from public.request r join public.request_item i on i.request_id = r.id
         where r.student_id = v_row.student_id and i.subject_id = v_row.subject_id
           and r.requested_term = v_row.term and r.requested_year = v_row.academic_year
           and coalesce(r.status, 'submitted') not in ('rejected', 'withdrawn')
           and r.registrar_status is distinct from 'rejected'
           and coalesce(i.status, 'pending') <> 'rejected'
    ) then
        raise exception 'The student has already sent a plan with this subject, so the unlock cannot be cancelled. The adviser can reject the subject instead.'
            using errcode = '23503';
    end if;

    update public.prerequisite_override
       set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = v_reason
     where id = p_id;

    select code into v_code from public.subject where id = v_row.subject_id;
    select s.student_id, s.user_id into v_sid, v_user from public.university_student s where s.id = v_row.student_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values)
    values (auth.uid(), 'department_staff', 'REVOKE_PREREQUISITE_OVERRIDE', 'prerequisite_override', p_id::text,
            jsonb_build_object('student_id', v_sid, 'subject', v_code, 'year', v_row.academic_year, 'term', v_row.term, 'reason', v_reason));

    if v_user is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_user, 'prerequisite_unlock_cancelled', 'An unlocked subject was cancelled',
                left('The Department cancelled the unlock of ' || v_code || coalesce('. Reason: ' || v_reason, '.'), 1000));
    end if;

    return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.grant_prerequisite_override(uuid, integer, text) from public, anon;
grant execute on function public.grant_prerequisite_override(uuid, integer, text) to authenticated;
revoke all on function public.revoke_prerequisite_override(integer, text) from public, anon;
grant execute on function public.revoke_prerequisite_override(integer, text) to authenticated;

-- the backup list (db/127), with the new table after the tables it points at
create or replace function public._backup_table_list()
returns text[]
language sql
immutable
as $$
    -- in restore order: a table comes after every table it points at (see docs/BACKUP-RESTORE.md)
    select array[
        'program', 'department_staff', 'faculty_staff', 'registrar_staff', 'system_administrator',
        'prospectus', 'subject', 'prerequisite', 'elective_group', 'elective_group_member',
        'university_student', 'subject_offering', 'academic_record', 'prerequisite_override', 'grade_file', 'grade_file_row',
        'request', 'request_item', 'request_review', 'form_print', 'notification',
        'student_preference', 'advisee_assignment', 'department_program', 'faculty_program', 'registrar_program',
        'expected_student', 'bulk_upload_history', 'system_config', 'student_id_counter',
        'audit_log', 'account_stop_log', 'maintenance_log'
    ]::text[];
$$;

revoke all on function public._backup_table_list() from public, anon, authenticated, service_role;

commit;
