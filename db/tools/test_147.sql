-- test_147.sql  -- the live check for db/147 (the unit overload request). Run as ONE batch: it applies the db/147 body INSIDE the batch (so it works
-- before db/147 is applied), acts as the real student, Dean and anonymous roles, and ends by raising an exception with the
-- results, so NOTHING is saved. Expected: every line says "ok".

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



do $t$
declare
    r text := '';
    v_dean uuid; v_stud public.university_student%rowtype; v_stud2 public.university_student%rowtype;
    v_pros integer; v_subs integer[]; v_foreign integer; v_passed integer;
    v_year integer; v_term integer; v_j jsonb;
    v_id1 integer; v_id2 integer; v_id3 integer; v_n integer; v_txt text; v_st text;
begin
    select user_id into v_dean from public.department_staff where is_approved order by created_at limit 1;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;

    select s.* into v_stud from public.university_student s
     where s.is_approved and s.user_id is not null and s.student_id is not null
       and s.program_id in (select program_id from public.department_staff where user_id = v_dean and program_id is not null
                            union select dp.program_id from public.department_program dp join public.department_staff d on d.id = dp.department_id where d.user_id = v_dean)
       and exists (select 1 from public.academic_record ar where ar.student_id = s.id and ar.status = 'PASSED')
     order by s.created_at limit 1;
    select s.* into v_stud2 from public.university_student s
     where s.id <> v_stud.id and s.is_approved and s.user_id is not null and s.program_id = v_stud.program_id
     order by s.created_at desc limit 1;
    v_pros := coalesce(v_stud.prospectus_id, (select id from public.prospectus where program_id = v_stud.program_id and is_active limit 1));
    select array_agg(id) into v_subs from (
        select sub.id from public.subject sub
         where sub.prospectus_id = v_pros and sub.is_active and coalesce(sub.units, 0) > 0
           and not exists (select 1 from public.academic_record ar where ar.student_id = v_stud.id and ar.subject_id = sub.id and ar.status in ('PASSED', 'ENROLLED'))
         order by sub.id limit 3) q;
    select id into v_foreign from public.subject where prospectus_id is distinct from v_pros and is_active limit 1;
    select ar.subject_id into v_passed from public.academic_record ar where ar.student_id = v_stud.id and ar.status = 'PASSED' limit 1;
    r := r || E'0 info: student ' || v_stud.student_id || ' and ' || v_stud2.student_id || ', subjects ' || coalesce(v_subs::text, 'none') || E'\n';
    if coalesce(array_length(v_subs, 1), 0) < 3 or v_stud2.id is null then raise exception 'test setup is not complete'; end if;

    -- ---- the student asks ----
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    v_j := public.student_request_overload(array[v_subs[1], v_subs[2]], 'I failed Capstone 2 and must retake it with my regular load');
    v_id1 := (v_j->>'id')::int;
    r := r || case when v_id1 is not null and (v_j->>'requested_units')::int > 0 then E'1 ok: the student asks for an overload (' || (v_j->>'requested_units') || E' units)\n' else E'1 FAILED\n' end;
    begin perform public.student_request_overload(array[v_subs[3]], 'A second request in the same term'); r := r || E'2 second request: ALLOWED (BAD)\n';
    exception when others then r := r || E'2 ok: a second open request in the same term is refused\n'; end;
    begin perform public.student_request_overload(array[v_foreign], 'A subject of another curriculum'); r := r || E'3 foreign subject: ALLOWED (BAD)\n';
    exception when others then r := r || E'3 ok: a subject outside the curriculum is refused\n'; end;
    begin perform public.student_request_overload(array[v_passed], 'A subject I already passed'); r := r || E'4 passed subject: ALLOWED (BAD)\n';
    exception when others then r := r || E'4 ok: a subject already passed is refused\n'; end;
    begin perform public.student_request_overload(array[]::integer[], 'No subject chosen at all'); r := r || E'5 no subject: ALLOWED (BAD)\n';
    exception when others then r := r || E'5 ok: asking with no subject is refused\n'; end;
    begin perform public.student_request_overload(array[v_subs[3]], '12345'); r := r || E'6 digits reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: a reason with no words is refused\n'; end;

    -- ---- the Dean decides ----
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.overload_request where student_id = v_stud.id;
    r := r || case when v_n = 1 then E'7 ok: the Dean sees the request\n' else E'7 FAILED: ' || v_n || E'\n' end;
    begin perform public.dept_decide_overload(v_id1, false, null, null); r := r || E'8 decline without reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: declining without a reason is refused\n'; end;
    begin perform public.dept_decide_overload(v_id1, true, 31, null); r := r || E'9 31 units: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: more than 30 extra units is refused\n'; end;
    begin perform public.dept_decide_overload(v_id1, true, 0, null); r := r || E'10 0 units: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: 0 extra units is refused\n'; end;
    v_j := public.dept_decide_overload(v_id1, true, 3, 'Letter received');
    select status || ':' || approved_units into v_st from public.overload_request where id = v_id1;
    r := r || case when v_st = 'approved:3' then E'11 ok: approved with 3 extra units\n' else E'11 FAILED: ' || coalesce(v_st, 'none') || E'\n' end;
    begin perform public.dept_decide_overload(v_id1, true, 3, null); r := r || E'12 decide twice: ALLOWED (BAD)\n';
    exception when others then r := r || E'12 ok: an already decided request cannot be decided again\n'; end;

    -- ---- the student after approval ----
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    begin perform public.student_cancel_overload(v_id1); r := r || E'13 cancel approved: ALLOWED (BAD)\n';
    exception when others then r := r || E'13 ok: an approved request cannot be cancelled\n'; end;
    begin perform public.dept_decide_overload(v_id1, true, 3, null); r := r || E'14 student decides: ALLOWED (BAD)\n';
    exception when others then r := r || E'14 ok: a student cannot decide a request\n'; end;

    -- ---- the second student: cancel, ask again, decline ----
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud2.user_id, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.overload_request where student_id = v_stud.id;
    r := r || case when v_n = 0 then E'15 ok: another student cannot see the request\n' else E'15 FAILED: sees ' || v_n || E'\n' end;
    v_j := public.student_request_overload(array[(select id from public.subject where prospectus_id = coalesce(v_stud2.prospectus_id, (select id from public.prospectus where program_id = v_stud2.program_id and is_active limit 1)) and is_active and coalesce(units, 0) > 0
                                                   and not exists (select 1 from public.academic_record ar where ar.student_id = v_stud2.id and ar.subject_id = subject.id and ar.status in ('PASSED', 'ENROLLED')) order by id limit 1)],
                                          'Extra load needed this term');
    v_id2 := (v_j->>'id')::int;
    perform public.student_cancel_overload(v_id2);
    select status into v_st from public.overload_request where id = v_id2;
    r := r || case when v_st = 'cancelled' then E'16 ok: a waiting request can be cancelled\n' else E'16 FAILED: ' || coalesce(v_st, 'none') || E'\n' end;
    v_j := public.student_request_overload(array[(select id from public.subject where prospectus_id = coalesce(v_stud2.prospectus_id, (select id from public.prospectus where program_id = v_stud2.program_id and is_active limit 1)) and is_active and coalesce(units, 0) > 0
                                                   and not exists (select 1 from public.academic_record ar where ar.student_id = v_stud2.id and ar.subject_id = subject.id and ar.status in ('PASSED', 'ENROLLED')) order by id limit 1)],
                                          'Asking again after cancelling');
    v_id3 := (v_j->>'id')::int;
    r := r || case when v_id3 is not null and v_id3 <> v_id2 then E'17 ok: after cancelling, the student can ask again\n' else E'17 FAILED\n' end;
    begin perform public.dept_decide_overload(v_id3, false, null, 'Student tries to decline their own'); r := r || E'18 student declines: ALLOWED (BAD)\n';
    exception when others then r := r || E'18 ok: a student cannot decline either\n'; end;
    reset role;
    set local role anon;
    begin perform public.dept_decide_overload(v_id3, false, null, 'Anonymous tries'); r := r || E'19 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'19 ok: someone not signed in is refused\n'; end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.dept_decide_overload(v_id3, false, null, 'No letter was received by the office');
    select status into v_st from public.overload_request where id = v_id3;
    r := r || case when v_st = 'declined' then E'20 ok: declined with a reason\n' else E'20 FAILED: ' || coalesce(v_st, 'none') || E'\n' end;
    reset role;

    -- ---- a request of an earlier term has expired ----
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud2.user_id, 'role', 'authenticated')::text, true);
    v_j := public.student_request_overload(array[(select id from public.subject where prospectus_id = coalesce(v_stud2.prospectus_id, (select id from public.prospectus where program_id = v_stud2.program_id and is_active limit 1)) and is_active and coalesce(units, 0) > 0
                                                   and not exists (select 1 from public.academic_record ar where ar.student_id = v_stud2.id and ar.subject_id = subject.id and ar.status in ('PASSED', 'ENROLLED')) order by id limit 1)],
                                          'A request that will go out of date');
    reset role;
    update public.overload_request set academic_year = v_year - 1 where id = (v_j->>'id')::int;
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    begin perform public.dept_decide_overload((v_j->>'id')::int, true, 3, null); r := r || E'21 expired: ALLOWED (BAD)\n';
    exception when others then r := r || case when sqlerrm like '%earlier term%' then E'21 ok: a request from an earlier term has expired and cannot be decided\n' else E'21 refused for another reason: ' || sqlerrm || E'\n' end; end;
    reset role;

    -- ---- what was written ----
    select message into v_txt from public.notification where user_id = v_stud.user_id and type = 'overload_approved';
    r := r || case when v_txt like '%3 extra units%' and v_txt like '%Build your plan%' then E'22 ok: the student is told, with the units and where to go\n' else E'22 FAILED: ' || coalesce(v_txt, 'none') || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud2.user_id and type = 'overload_declined' and message like '%No letter was received%';
    r := r || case when v_n = 1 then E'23 ok: the decline reached the student with its reason\n' else E'23 FAILED: ' || v_n || E'\n' end;
    select count(distinct action) into v_n from public.audit_log where table_name = 'overload_request'
        and action in ('REQUEST_OVERLOAD', 'APPROVE_OVERLOAD', 'DECLINE_OVERLOAD', 'CANCEL_OVERLOAD') and created_at > now() - interval '5 minutes';
    r := r || case when v_n = 4 then E'24 ok: every step is in the audit log\n' else E'24 FAILED: ' || v_n || E'\n' end;
    r := r || case when 'overload_request' = any (public._backup_table_list()) then E'25 ok: the table is in the Administrator backup\n' else E'25 FAILED\n' end;
    select count(*) into v_n from information_schema.columns where table_schema = 'public' and table_name = 'request' and column_name in ('overload_request_id', 'overload_units');
    r := r || case when v_n = 2 then E'26 ok: a plan can carry the overload label (2 new columns on request)\n' else E'26 FAILED: ' || v_n || E'\n' end;

    raise exception E'\nTEST 147 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
