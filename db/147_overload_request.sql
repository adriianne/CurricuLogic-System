-- 147_overload_request.sql
--
-- STATUS: APPLIED to the live database on 11 Dec 2026 (the owner said "go ahead"). Checked with db/tools/test_147.sql on 11 Dec 2026: 26 of 26 ok (rolled back).
--
-- WHY
--   The team's decision (10 Dec 2026): a student may ask the Dean to let them take MORE units than the limit in a term, for any reason
--   (for example a failed Capstone 2 retaken with the regular load). The student picks the subject(s) that go over and gives a reason,
--   the Dean approves the extra units after a letter, the student is notified (web and phone) and goes straight to Build your plan to
--   submit. The adviser still approves the plan, which carries the label "Approved overload plan". No maximum: the Dean decides.
--
-- WHAT THIS ADDS
--   1. Table overload_request: one row per request (student, term, the subjects that go over, the reason, the outcome, the units approved).
--      One open request (waiting or approved) per student per term.
--   2. student_request_overload(subject ids, reason) and student_cancel_overload(id): the student asks, or cancels a waiting request.
--   3. dept_decide_overload(id, approve, units, reason): the Dean of the student's programme approves (with the extra units) or declines
--      (with a reason the student reads). A request of an earlier term has expired and cannot be decided.
--   4. request.overload_request_id and request.overload_units: set by submit-advising-request when a plan uses the extra units, so the
--      adviser and the Registrar see "Approved overload plan (+N units)".
--   5. The table joins the Administrator's backup (db/127), so _backup_table_list() is patched in place.
--   The unit limit itself is NOT changed here: it still comes from the curriculum. The extra units are added by the page and by the
--   functions that check a plan (submit-advising-request, assess-student), which read the approved row.
--
-- TO UNDO: db/147_rollback.sql.

begin;

-- ── 1. the table ───────────────────────────────────────────────────────────
create table if not exists public.overload_request (
    id              integer generated always as identity primary key,
    student_id      uuid    not null references public.university_student(id) on delete cascade,
    program_id      integer not null references public.program(id),
    academic_year   integer not null,
    term            integer not null,
    subject_ids     integer[] not null check (cardinality(subject_ids) between 1 and 10),
    requested_units integer not null check (requested_units between 1 and 60),
    reason          text    not null check (char_length(btrim(reason)) between 5 and 300),
    status          text    not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
    approved_units  integer check (approved_units is null or approved_units between 1 and 30),
    decided_by      uuid,
    decided_at      timestamptz,
    decision_reason text    check (decision_reason is null or char_length(decision_reason) <= 300),
    created_at      timestamptz not null default now()
);

-- one open request (waiting or approved) per student per term
create unique index if not exists overload_request_open
    on public.overload_request (student_id, academic_year, term) where status in ('pending', 'approved');
create index if not exists overload_request_program on public.overload_request (program_id, status);

alter table public.overload_request enable row level security;

revoke all on public.overload_request from anon, authenticated;
grant select on public.overload_request to authenticated;
grant all on public.overload_request to service_role;

drop policy if exists overload_request_read on public.overload_request;
create policy overload_request_read on public.overload_request for select to authenticated
    using (
        exists (select 1 from public.university_student s where s.id = overload_request.student_id and s.user_id = auth.uid())
        or public.is_department_of_student(overload_request.student_id)
        or public.is_registrar_of_student(overload_request.student_id)
        or public.is_adviser_of_student(overload_request.student_id)
        or public.is_system_admin()
    );

-- ── 4. the plan carries the label ──────────────────────────────────────────
alter table public.request
    add column if not exists overload_request_id integer references public.overload_request(id) on delete set null,
    add column if not exists overload_units integer check (overload_units is null or overload_units > 0);

-- ── 2. the student asks, or cancels ────────────────────────────────────────
create or replace function public.student_request_overload(p_subject_ids integer[], p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason  text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
    v_student public.university_student%rowtype;
    v_ids     integer[];
    v_pros    integer;
    v_year    integer;
    v_term    integer;
    v_units   integer;
    v_found   integer;
    v_code    text;
    v_id      integer;
begin
    select * into v_student from public.university_student where user_id = auth.uid();
    if auth.uid() is null or not found then
        raise exception 'Only a student can ask for an overload.' using errcode = '42501';
    end if;
    if v_student.is_approved is not true then
        raise exception 'Your account is not active yet.' using errcode = '22023';
    end if;
    if char_length(v_reason) < 5 or char_length(v_reason) > 300
       or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Write the reason in words (5 to 300 characters).' using errcode = '22023';
    end if;

    select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(coalesce(p_subject_ids, '{}')) x where x is not null;
    if cardinality(v_ids) < 1 or cardinality(v_ids) > 10 then
        raise exception 'Choose the subject (or up to 10 subjects) that go over your limit.' using errcode = '22023';
    end if;

    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if v_year is null or v_term is null then
        raise exception 'The current term is not set.' using errcode = '22023';
    end if;

    v_pros := coalesce(v_student.prospectus_id,
        (select id from public.prospectus where program_id = v_student.program_id and is_active limit 1));
    select count(*), coalesce(round(sum(units))::integer, 0) into v_found, v_units
      from public.subject where id = any (v_ids) and prospectus_id = v_pros and is_active;
    if v_found <> cardinality(v_ids) then
        raise exception 'One of the subjects is not in your curriculum.' using errcode = '22023';
    end if;
    select s.code into v_code from public.academic_record ar join public.subject s on s.id = ar.subject_id
     where ar.student_id = v_student.id and ar.subject_id = any (v_ids) and ar.status in ('PASSED', 'ENROLLED') limit 1;
    if v_code is not null then
        raise exception 'You have already passed or are taking %.', v_code using errcode = '22023';
    end if;
    if v_units < 1 then
        raise exception 'Those subjects have no units to add.' using errcode = '22023';
    end if;
    if exists (select 1 from public.overload_request o
                where o.student_id = v_student.id and o.academic_year = v_year and o.term = v_term and o.status in ('pending', 'approved')) then
        raise exception 'You already have an overload request this term.' using errcode = '23505';
    end if;

    insert into public.overload_request (student_id, program_id, academic_year, term, subject_ids, requested_units, reason)
    values (v_student.id, v_student.program_id, v_year, v_term, v_ids, v_units, v_reason)
    returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'student', 'REQUEST_OVERLOAD', 'overload_request', v_id::text,
            jsonb_build_object('student_id', v_student.student_id, 'subjects', v_ids, 'units', v_units, 'year', v_year, 'term', v_term, 'reason', v_reason));

    return jsonb_build_object('ok', true, 'id', v_id, 'requested_units', v_units);
end;
$function$;

create or replace function public.student_cancel_overload(p_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row public.overload_request%rowtype;
    v_sid text;
begin
    select o.* into v_row from public.overload_request o
      join public.university_student s on s.id = o.student_id
     where o.id = p_id and s.user_id = auth.uid() for update of o;
    if auth.uid() is null or not found then
        raise exception 'That request was not found.' using errcode = 'P0002';
    end if;
    if v_row.status <> 'pending' then
        raise exception 'Only a request that is still waiting can be cancelled.' using errcode = '22023';
    end if;
    update public.overload_request set status = 'cancelled' where id = p_id;
    select student_id into v_sid from public.university_student where id = v_row.student_id;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'student', 'CANCEL_OVERLOAD', 'overload_request', p_id::text, jsonb_build_object('student_id', v_sid));
    return jsonb_build_object('ok', true);
end;
$function$;

-- ── 3. the Dean decides ────────────────────────────────────────────────────
create or replace function public.dept_decide_overload(p_id integer, p_approve boolean, p_units integer default null, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
    v_row    public.overload_request%rowtype;
    v_stud   public.university_student%rowtype;
    v_year   integer;
    v_term   integer;
    v_units  integer;
begin
    if auth.uid() is null or not exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department staff can decide on an overload request.' using errcode = '42501';
    end if;
    if p_approve is null then
        raise exception 'Choose approve or decline.' using errcode = '22023';
    end if;
    if v_reason is not null and char_length(v_reason) > 300 then
        raise exception 'Keep the reason under 300 characters.' using errcode = '22023';
    end if;

    select * into v_row from public.overload_request where id = p_id for update;
    if not found or not public.is_department_of_student(v_row.student_id) then
        raise exception 'That request was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_row.status <> 'pending' then
        raise exception 'That request was already decided or cancelled.' using errcode = '22023';
    end if;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if v_row.academic_year is distinct from v_year or v_row.term is distinct from v_term then
        raise exception 'This request is from an earlier term and has expired.' using errcode = '22023';
    end if;

    select * into v_stud from public.university_student where id = v_row.student_id;

    if p_approve then
        v_units := coalesce(p_units, v_row.requested_units);
        if v_units < 1 or v_units > 30 then
            raise exception 'Give the extra units as a whole number from 1 to 30.' using errcode = '22023';
        end if;
        update public.overload_request
           set status = 'approved', approved_units = v_units, decided_by = auth.uid(), decided_at = now(), decision_reason = v_reason
         where id = p_id;
        insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
        values (auth.uid(), 'department_staff', 'APPROVE_OVERLOAD', 'overload_request', p_id::text,
                jsonb_build_object('student_id', v_stud.student_id, 'units', v_units, 'year', v_year, 'term', v_term, 'note', v_reason));
        if v_stud.user_id is not null then
            insert into public.notification (user_id, type, title, message)
            values (v_stud.user_id, 'overload_approved', 'Your overload was approved',
                    left('The Dean approved ' || v_units || ' extra unit' || case when v_units = 1 then '' else 's' end
                         || ' for you this term. Open Build your plan and submit your plan.' || coalesce(' Note: ' || v_reason, ''), 1000));
        end if;
        return jsonb_build_object('ok', true, 'approved_units', v_units);
    end if;

    if v_reason is null or char_length(v_reason) < 5 or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Give the reason for declining, in words (5 to 300 characters).' using errcode = '22023';
    end if;
    update public.overload_request
       set status = 'declined', decided_by = auth.uid(), decided_at = now(), decision_reason = v_reason
     where id = p_id;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'DECLINE_OVERLOAD', 'overload_request', p_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'year', v_year, 'term', v_term, 'reason', v_reason));
    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'overload_declined', 'Your overload request was not approved',
                left('The Dean did not approve your overload request. Reason: ' || v_reason, 1000));
    end if;
    return jsonb_build_object('ok', true, 'declined', true);
end;
$function$;

revoke all on function public.student_request_overload(integer[], text) from public, anon;
grant execute on function public.student_request_overload(integer[], text) to authenticated;
revoke all on function public.student_cancel_overload(integer) from public, anon;
grant execute on function public.student_cancel_overload(integer) to authenticated;
revoke all on function public.dept_decide_overload(integer, boolean, integer, text) from public, anon;
grant execute on function public.dept_decide_overload(integer, boolean, integer, text) to authenticated;

-- ── 5. the backup list (db/127), patched in place from the live definition ─
do $mig$
declare
    v_def text;
    v_old constant text := '''student_wish'', ''grade_file''';
    v_new constant text := '''student_wish'', ''overload_request'', ''grade_file''';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then raise exception 'db/147: _backup_table_list not found'; end if;
    if position('''overload_request''' in v_def) > 0 then return; end if;     -- already patched
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
        raise exception 'db/147: the backup list anchor is not found exactly once';
    end if;
    execute replace(v_def, v_old, v_new);
end
$mig$;

revoke all on function public._backup_table_list() from public, anon, authenticated, service_role;

commit;
