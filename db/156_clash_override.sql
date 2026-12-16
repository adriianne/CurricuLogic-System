-- 156_clash_override.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026 (after a backup and a rolled-back dry run).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026): the off-semester "clash schedule" override. A student who is behind may have to
--   take two sections that overlap. The Dean (a Department account) may allow that for ONE student and TWO exact sections
--   in the current term.
--
-- WHAT THIS ADDS
--   1. Table clash_override: one row per allowance, kept for ever (a revoke fills the revoked_* columns).
--   2. grant_clash_override / revoke_clash_override: the only way to write it. Each checks the caller, writes the audit
--      log and notifies the student.
--   3. Read rules: the student, the Department and Registrar covering the student, the adviser, the Administrator.
--   4. The table joins the Administrator's backup (db/127).
--
--   Room and instructor clashes are not affected. The student still sends the plan and the adviser still approves it.
--
-- TO UNDO: db/156_rollback.sql.

begin;

create table if not exists public.clash_override (
    id            integer generated always as identity primary key,
    student_id    uuid not null references public.university_student(id) on delete cascade,
    -- the pair is stored with the smaller subject id first, so it cannot be recorded twice the other way round
    subject_a     integer not null references public.subject(id) on delete cascade,
    section_a     text not null,
    subject_b     integer not null references public.subject(id) on delete cascade,
    section_b     text not null,
    academic_year integer not null,
    term          integer not null,
    reason        text not null check (char_length(btrim(reason)) between 5 and 300),
    granted_by    uuid,
    granted_at    timestamptz not null default now(),
    revoked_at    timestamptz,
    revoked_by    uuid,
    revoke_reason text check (revoke_reason is null or char_length(revoke_reason) <= 300),
    constraint clash_override_order check (subject_a < subject_b)
);

create unique index if not exists clash_override_live
    on public.clash_override (student_id, subject_a, section_a, subject_b, section_b, academic_year, term) where revoked_at is null;

alter table public.clash_override enable row level security;

revoke all on public.clash_override from anon, authenticated;
grant select on public.clash_override to authenticated;
grant all on public.clash_override to service_role;

drop policy if exists clash_override_read on public.clash_override;
create policy clash_override_read on public.clash_override for select to authenticated
    using (
        exists (select 1 from public.university_student s where s.id = clash_override.student_id and s.user_id = auth.uid())
        or public.is_department_of_student(clash_override.student_id)
        or public.is_registrar_of_student(clash_override.student_id)
        or public.is_adviser_of_student(clash_override.student_id)
        or public.is_system_admin()
    );

create or replace function public.grant_clash_override(
    p_student_id uuid, p_subject_a integer, p_section_a text, p_subject_b integer, p_section_b text, p_reason text)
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
    v_id      integer;
    v_a       integer := p_subject_a;
    v_b       integer := p_subject_b;
    v_sa      text := p_section_a;
    v_sb      text := p_section_b;
    v_code_a  text;
    v_code_b  text;
begin
    if auth.uid() is null or not public.is_department_of_student(p_student_id) then
        raise exception 'Only the Department of this student''s programme can allow a clash.' using errcode = '42501';
    end if;
    if char_length(v_reason) < 5 or char_length(v_reason) > 300 then
        raise exception 'Give a reason of 5 to 300 characters.' using errcode = '22023';
    end if;
    if v_a is null or v_b is null or v_a = v_b then
        raise exception 'Choose two different subjects.' using errcode = '22023';
    end if;
    if v_a > v_b then
        v_a := p_subject_b; v_sa := p_section_b;
        v_b := p_subject_a; v_sb := p_section_a;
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
    select code into v_code_a from public.subject where id = v_a and prospectus_id = v_pros and is_active;
    select code into v_code_b from public.subject where id = v_b and prospectus_id = v_pros and is_active;
    if v_code_a is null or v_code_b is null then
        raise exception 'Both subjects must be in this student''s curriculum.' using errcode = '22023';
    end if;

    if not exists (select 1 from public.subject_offering where subject_id = v_a and section = v_sa and academic_year = v_year and term = v_term)
       or not exists (select 1 from public.subject_offering where subject_id = v_b and section = v_sb and academic_year = v_year and term = v_term) then
        raise exception 'One of those sections is not posted this term.' using errcode = '22023';
    end if;

    if exists (select 1 from public.clash_override o
               where o.student_id = p_student_id and o.subject_a = v_a and o.section_a = v_sa and o.subject_b = v_b and o.section_b = v_sb
                 and o.academic_year = v_year and o.term = v_term and o.revoked_at is null) then
        raise exception 'This clash is already allowed for this student this term.' using errcode = '23505';
    end if;

    insert into public.clash_override (student_id, subject_a, section_a, subject_b, section_b, academic_year, term, reason, granted_by)
    values (p_student_id, v_a, v_sa, v_b, v_sb, v_year, v_term, v_reason, auth.uid())
    returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'GRANT_CLASH_OVERRIDE', 'clash_override', v_id::text,
            jsonb_build_object('student_id', v_student.student_id, 'subjects', v_code_a || ' ' || v_sa || ' / ' || v_code_b || ' ' || v_sb,
                               'year', v_year, 'term', v_term, 'reason', v_reason));

    if v_student.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_student.user_id, 'clash_allowed', 'A schedule clash was allowed for you',
                left('The Department allowed ' || v_code_a || ' (' || v_sa || ') and ' || v_code_b || ' (' || v_sb
                     || ') to overlap this term. Choose those sections in Build your plan. Reason: ' || v_reason, 1000));
    end if;

    return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

create or replace function public.revoke_clash_override(p_id integer, p_reason text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row    public.clash_override%rowtype;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
    v_label  text;
    v_sid    text;
    v_user   uuid;
begin
    select * into v_row from public.clash_override where id = p_id for update;
    if auth.uid() is null or v_row.id is null or not public.is_department_of_student(v_row.student_id) then
        raise exception 'Only the Department of this student''s programme can cancel this.' using errcode = '42501';
    end if;
    if v_row.revoked_at is not null then
        raise exception 'This was already cancelled.' using errcode = '22023';
    end if;
    if v_reason is not null and char_length(v_reason) > 300 then
        raise exception 'Keep the reason under 300 characters.' using errcode = '22023';
    end if;

    -- once a live plan holds both sections, cancelling would leave that plan inconsistent
    if exists (
        select 1 from public.request r
         where r.student_id = v_row.student_id
           and r.requested_term = v_row.term and r.requested_year = v_row.academic_year
           and coalesce(r.status, 'submitted') not in ('rejected', 'withdrawn')
           and r.registrar_status is distinct from 'rejected'
           and exists (select 1 from public.request_item i join public.subject_offering o on o.id = i.offering_id
                       where i.request_id = r.id and coalesce(i.status, 'pending') <> 'rejected'
                         and i.subject_id = v_row.subject_a and o.section = v_row.section_a)
           and exists (select 1 from public.request_item i join public.subject_offering o on o.id = i.offering_id
                       where i.request_id = r.id and coalesce(i.status, 'pending') <> 'rejected'
                         and i.subject_id = v_row.subject_b and o.section = v_row.section_b)
    ) then
        raise exception 'The student has already sent a plan with these two sections, so this cannot be cancelled. The adviser can reject one subject instead.'
            using errcode = '23503';
    end if;

    update public.clash_override
       set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = v_reason
     where id = p_id;

    select (select code from public.subject where id = v_row.subject_a) || ' and ' || (select code from public.subject where id = v_row.subject_b)
      into v_label;
    select s.student_id, s.user_id into v_sid, v_user from public.university_student s where s.id = v_row.student_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values)
    values (auth.uid(), 'department_staff', 'REVOKE_CLASH_OVERRIDE', 'clash_override', p_id::text,
            jsonb_build_object('student_id', v_sid, 'subjects', v_label, 'year', v_row.academic_year, 'term', v_row.term, 'reason', v_reason));

    if v_user is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_user, 'clash_allowance_cancelled', 'An allowed schedule clash was cancelled',
                left('The Department no longer allows ' || v_label || ' to overlap' || coalesce('. Reason: ' || v_reason, '.'), 1000));
    end if;

    return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.grant_clash_override(uuid, integer, text, integer, text, text) from public, anon;
grant execute on function public.grant_clash_override(uuid, integer, text, integer, text, text) to authenticated;
revoke all on function public.revoke_clash_override(integer, text) from public, anon;
grant execute on function public.revoke_clash_override(integer, text) to authenticated;

-- the backup list (db/127): patched in place, after prerequisite_override
do $mig$
declare
    v_def text;
    v_old text := '''prerequisite_override'',';
    v_new text := '''prerequisite_override'', ''clash_override'',';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then return; end if;                               -- only the local stand-in has no backup
    if position('''clash_override''' in v_def) > 0 then return; end if;
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
        raise exception 'db/156: the backup list anchor is not found exactly once';
    end if;
    execute replace(v_def, v_old, v_new);
end
$mig$;

commit;
