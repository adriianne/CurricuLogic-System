-- test_146.sql  -- the live check for db/146 (the student wishlist). Run as ONE batch: it applies the db/146 body INSIDE the batch (so it works
-- before db/146 is applied), acts as the real Department, student and anonymous roles, and ends by raising an exception with the
-- results, so NOTHING is saved. Expected: every line says "ok".

-- ── 1. the table ───────────────────────────────────────────────────────────
create table if not exists public.student_wish (
    id                  integer generated always as identity primary key,
    student_id          uuid    not null references public.university_student(id) on delete cascade,
    subject_id          integer not null references public.subject(id) on delete cascade,
    program_id          integer not null references public.program(id),
    academic_year       integer not null,
    term                integer not null,
    source              text    not null default 'letter' check (source in ('letter', 'online')),
    received_on         date    not null default current_date,
    reason              text    not null check (char_length(btrim(reason)) between 5 and 300),
    status              text    not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
    decided_by          uuid,
    decided_at          timestamptz,
    decision_reason     text    check (decision_reason is null or char_length(decision_reason) <= 300),
    section_notified_at timestamptz,
    created_by          uuid,
    created_at          timestamptz not null default now()
);

-- one open request per student, subject and term
create unique index if not exists student_wish_open
    on public.student_wish (student_id, subject_id, academic_year, term) where status in ('pending', 'accepted');
create index if not exists student_wish_program on public.student_wish (program_id, status);

alter table public.student_wish enable row level security;

revoke all on public.student_wish from anon, authenticated;
grant select on public.student_wish to authenticated;
grant all on public.student_wish to service_role;

drop policy if exists student_wish_read on public.student_wish;
create policy student_wish_read on public.student_wish for select to authenticated
    using (
        exists (select 1 from public.university_student s where s.id = student_wish.student_id and s.user_id = auth.uid())
        or public.is_department_of_student(student_wish.student_id)
        or public.is_registrar_of_student(student_wish.student_id)
        or public.is_system_admin()
    );

-- ── 2. the Department records a letter ─────────────────────────────────────
create or replace function public.dept_record_wish(p_student_number text, p_subject_id integer, p_reason text, p_received_on date default current_date)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason  text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
    v_number  text := btrim(coalesce(p_student_number, ''));
    v_student public.university_student%rowtype;
    v_sub     public.subject%rowtype;
    v_pros    integer;
    v_year    integer;
    v_term    integer;
    v_id      integer;
begin
    if auth.uid() is null or not exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department staff can record a student''s request.' using errcode = '42501';
    end if;
    if char_length(v_reason) < 5 or char_length(v_reason) > 300
       or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Write the reason in words (5 to 300 characters).' using errcode = '22023';
    end if;
    if p_received_on is null or p_received_on > current_date or p_received_on < current_date - 365 then
        raise exception 'The date the letter was received must be within the last year, and not in the future.' using errcode = '22023';
    end if;

    select * into v_student from public.university_student where student_id = v_number;
    if not found or not public.is_department_of_student(v_student.id) then
        raise exception 'No student with that ID in your programme.' using errcode = '22023';
    end if;
    if v_student.is_approved is not true then
        raise exception 'That student account is not active.' using errcode = '22023';
    end if;

    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if v_year is null or v_term is null then
        raise exception 'The current term is not set.' using errcode = '22023';
    end if;

    -- the student's own curriculum, else the active one of their programme (the same rule as the force unlock)
    v_pros := coalesce(v_student.prospectus_id,
        (select id from public.prospectus where program_id = v_student.program_id and is_active limit 1));
    select * into v_sub from public.subject where id = p_subject_id;
    if not found or v_sub.prospectus_id is distinct from v_pros or v_sub.is_active is not true then
        raise exception 'That subject is not in this student''s curriculum.' using errcode = '22023';
    end if;
    if exists (select 1 from public.academic_record
               where student_id = v_student.id and subject_id = p_subject_id and status in ('PASSED', 'ENROLLED')) then
        raise exception 'The student has already passed this subject or is taking it.' using errcode = '22023';
    end if;
    if exists (select 1 from public.student_wish w
               where w.student_id = v_student.id and w.subject_id = p_subject_id and w.academic_year = v_year and w.term = v_term
                 and w.status in ('pending', 'accepted')) then
        raise exception 'This student already has a request for this subject this term.' using errcode = '23505';
    end if;

    insert into public.student_wish (student_id, subject_id, program_id, academic_year, term, source, received_on, reason, created_by)
    values (v_student.id, p_subject_id, v_student.program_id, v_year, v_term, 'letter', p_received_on, v_reason, auth.uid())
    returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'RECORD_WISH', 'student_wish', v_id::text,
            jsonb_build_object('student_id', v_student.student_id, 'subject', v_sub.code, 'year', v_year, 'term', v_term,
                               'source', 'letter', 'received_on', p_received_on, 'reason', v_reason));

    return jsonb_build_object('ok', true, 'id', v_id, 'subject', v_sub.code);
end;
$function$;

-- ── 3. accept or reject ────────────────────────────────────────────────────
create or replace function public.dept_decide_wishes(p_ids integer[], p_accept boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_reason  text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g')), '');
    v_row     record;
    v_done    integer := 0;
begin
    if auth.uid() is null or not exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department staff can decide on a student''s request.' using errcode = '42501';
    end if;
    if p_accept is null then
        raise exception 'Choose accept or reject.' using errcode = '22023';
    end if;
    if p_ids is null or coalesce(array_length(p_ids, 1), 0) = 0 then
        raise exception 'Choose at least one request.' using errcode = '22023';
    end if;
    if v_reason is not null and char_length(v_reason) > 300 then
        raise exception 'Keep the reason under 300 characters.' using errcode = '22023';
    end if;
    if not p_accept and (v_reason is null or char_length(v_reason) < 5
                         or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3) then
        raise exception 'Give the reason for rejecting, in words (5 to 300 characters).' using errcode = '22023';
    end if;

    for v_row in
        select w.id, w.student_id, w.subject_id, sub.code, s.user_id, s.student_id as student_number
          from public.student_wish w
          join public.subject sub on sub.id = w.subject_id
          join public.university_student s on s.id = w.student_id
         where w.id = any (p_ids) and w.status = 'pending' and public.is_department_of_student(w.student_id)
         order by w.id
           for update of w
    loop
        update public.student_wish
           set status = case when p_accept then 'accepted' else 'declined' end,
               decided_by = auth.uid(), decided_at = now(), decision_reason = v_reason
         where id = v_row.id;

        insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
        values (auth.uid(), 'department_staff', case when p_accept then 'ACCEPT_WISH' else 'DECLINE_WISH' end, 'student_wish', v_row.id::text,
                jsonb_build_object('student_id', v_row.student_number, 'subject', v_row.code, 'reason', v_reason));

        if v_row.user_id is not null then
            if p_accept then
                insert into public.notification (user_id, type, title, message)
                values (v_row.user_id, 'wish_accepted', 'The Department accepted your request',
                        left('The Department accepted your request for ' || v_row.code || '. It will open a section and tell you here.'
                             || coalesce(' Note: ' || v_reason, ''), 1000));
            else
                insert into public.notification (user_id, type, title, message)
                values (v_row.user_id, 'wish_declined', 'The Department could not accept your request',
                        left('Your request for ' || v_row.code || ' was not accepted. Reason: ' || v_reason, 1000));
            end if;
        end if;
        v_done := v_done + 1;
    end loop;

    if v_done = 0 then
        raise exception 'There is no pending request to decide (it may already be decided, or not in your programme).' using errcode = '22023';
    end if;
    return jsonb_build_object('ok', true, 'decided', v_done, 'skipped', coalesce(array_length(p_ids, 1), 0) - v_done);
end;
$function$;

-- ── 4. tell the students about the new section ─────────────────────────────
create or replace function public.dept_notify_wish_section(p_subject_id integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_sub      public.subject%rowtype;
    v_program  integer;
    v_year     integer;
    v_term     integer;
    v_text     text;
    v_sections integer;
    v_row      record;
    v_n        integer := 0;
begin
    if auth.uid() is null or not exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department staff can tell students about a new section.' using errcode = '42501';
    end if;
    select * into v_sub from public.subject where id = p_subject_id;
    if not found then
        raise exception 'That subject was not found.' using errcode = 'P0002';
    end if;
    select program_id into v_program from public.prospectus where id = v_sub.prospectus_id;
    if v_program is null or not public.department_covers_program(v_program) then
        raise exception 'You can only do this for a subject of your own programme.' using errcode = '42501';
    end if;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;

    select count(distinct o.section),
           string_agg(distinct (o.section || ' (EDP ' || coalesce(o.edp_code, '?') || ', ' || coalesce(o.schedule_days, '?') || ' '
                      || to_char(o.start_time, 'HH24:MI') || '-' || to_char(o.end_time, 'HH24:MI') || ')'), '; ')
      into v_sections, v_text
      from public.subject_offering o
     where o.subject_id = p_subject_id and o.academic_year = v_year and o.term = v_term;
    if coalesce(v_sections, 0) = 0 then
        raise exception 'Open a section of this subject this term first, then tell the students.' using errcode = '22023';
    end if;

    for v_row in
        select w.id, s.user_id, s.student_id as student_number
          from public.student_wish w
          join public.university_student s on s.id = w.student_id
         where w.subject_id = p_subject_id and w.academic_year = v_year and w.term = v_term
           and w.status = 'accepted' and w.section_notified_at is null
         order by w.id
           for update of w
    loop
        update public.student_wish set section_notified_at = now() where id = v_row.id;
        if v_row.user_id is not null then
            insert into public.notification (user_id, type, title, message)
            values (v_row.user_id, 'wish_section_opened', 'A section you asked for is open',
                    left('The Department opened ' || v_sub.code || ' this term: ' || coalesce(v_text, '') || '. Add it in Build your plan.', 1000));
        end if;
        v_n := v_n + 1;
    end loop;

    if v_n > 0 then
        insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
        values (auth.uid(), 'department_staff', 'NOTIFY_WISH_SECTION', 'subject', p_subject_id::text,
                jsonb_build_object('subject', v_sub.code, 'students', v_n, 'year', v_year, 'term', v_term));
    end if;
    return jsonb_build_object('ok', true, 'notified', v_n, 'sections', v_sections);
end;
$function$;

revoke all on function public.dept_record_wish(text, integer, text, date) from public, anon;
grant execute on function public.dept_record_wish(text, integer, text, date) to authenticated;
revoke all on function public.dept_decide_wishes(integer[], boolean, text) from public, anon;
grant execute on function public.dept_decide_wishes(integer[], boolean, text) to authenticated;
revoke all on function public.dept_notify_wish_section(integer) from public, anon;
grant execute on function public.dept_notify_wish_section(integer) to authenticated;

-- ── 5. the backup list (db/127), patched in place from the live definition ─
do $mig$
declare
    v_def text;
    v_old constant text := '''prerequisite_override'', ''grade_file''';
    v_new constant text := '''prerequisite_override'', ''student_wish'', ''grade_file''';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then raise exception 'db/146: _backup_table_list not found'; end if;
    if position('''student_wish''' in v_def) > 0 then return; end if;     -- already patched
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
        raise exception 'db/146: the backup list anchor is not found exactly once';
    end if;
    execute replace(v_def, v_old, v_new);
end
$mig$;

revoke all on function public._backup_table_list() from public, anon, authenticated, service_role;



do $t$
declare
    r text := '';
    v_dean uuid; v_stud public.university_student%rowtype; v_other uuid; v_stud_user uuid;
    v_pros integer; v_subs integer[]; v_foreign integer;
    v_year integer; v_term integer;
    v_j jsonb; v_id1 integer; v_id2 integer; v_id3 integer; v_n integer; v_txt text;
    ok boolean;
begin
    select user_id into v_dean from public.department_staff where is_approved order by created_at limit 1;
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;

    -- a student of a programme this Dean covers, and three subjects of that student's curriculum they have not passed
    select s.* into v_stud from public.university_student s
     where s.is_approved and s.user_id is not null and s.student_id is not null
       and s.program_id in (select program_id from public.department_staff where user_id = v_dean and program_id is not null
                            union select dp.program_id from public.department_program dp join public.department_staff d on d.id = dp.department_id where d.user_id = v_dean)
     order by s.created_at limit 1;
    v_pros := coalesce(v_stud.prospectus_id, (select id from public.prospectus where program_id = v_stud.program_id and is_active limit 1));
    select array_agg(id) into v_subs from (
        select sub.id from public.subject sub
         where sub.prospectus_id = v_pros and sub.is_active
           and not exists (select 1 from public.academic_record ar where ar.student_id = v_stud.id and ar.subject_id = sub.id and ar.status in ('PASSED', 'ENROLLED'))
         order by sub.id limit 3) q;
    select id into v_foreign from public.subject where prospectus_id is distinct from v_pros limit 1;
    select s.user_id into v_other from public.university_student s where s.id <> v_stud.id and s.user_id is not null limit 1;
    v_stud_user := v_stud.user_id;
    r := r || E'0 info: student ' || v_stud.student_id || ', subjects ' || coalesce(v_subs::text, 'none') || E'\n';
    if coalesce(array_length(v_subs, 1), 0) < 3 then raise exception 'test setup: need 3 open subjects, found %', coalesce(array_length(v_subs, 1), 0); end if;

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;

    -- ---- recording a letter ----
    v_j := public.dept_record_wish(v_stud.student_id, v_subs[1], 'Letter: needs to retake it this term', current_date);
    v_id1 := (v_j->>'id')::int;
    r := r || case when v_id1 is not null then E'1 ok: a letter is recorded\n' else E'1 FAILED\n' end;
    begin perform public.dept_record_wish(v_stud.student_id, v_subs[1], 'Letter again for the same subject', current_date); r := r || E'2 duplicate: ALLOWED (BAD)\n';
    exception when others then r := r || E'2 ok: a second open request for the same subject is refused\n'; end;
    begin perform public.dept_record_wish(v_stud.student_id, v_subs[2], '12345', current_date); r := r || E'3 digits reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'3 ok: a reason with no words is refused\n'; end;
    begin perform public.dept_record_wish(v_stud.student_id, v_subs[2], 'Letter about it', current_date + 1); r := r || E'4 future date: ALLOWED (BAD)\n';
    exception when others then r := r || E'4 ok: a letter dated in the future is refused\n'; end;
    begin perform public.dept_record_wish(v_stud.student_id, v_subs[2], 'Letter about it', current_date - 400); r := r || E'5 old date: ALLOWED (BAD)\n';
    exception when others then r := r || E'5 ok: a letter older than a year is refused\n'; end;
    begin perform public.dept_record_wish('00000000', v_subs[2], 'Letter about it', current_date); r := r || E'6 unknown student: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: an unknown student ID is refused\n'; end;
    begin perform public.dept_record_wish(v_stud.student_id, v_foreign, 'Letter about it', current_date); r := r || E'7 other curriculum: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: a subject outside the student''s curriculum is refused\n'; end;

    -- ---- rejecting ----
    v_j := public.dept_record_wish(v_stud.student_id, v_subs[2], 'Letter about the second subject', current_date);
    v_id2 := (v_j->>'id')::int;
    begin perform public.dept_decide_wishes(array[v_id2], false, null); r := r || E'8 reject without a reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: rejecting without a reason is refused\n'; end;
    begin perform public.dept_decide_wishes(array[v_id2], false, 'no'); r := r || E'9 short reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: a one-word reason is refused\n'; end;
    v_j := public.dept_decide_wishes(array[v_id2], false, 'The subject is not offered this year');
    r := r || case when (v_j->>'decided')::int = 1 then E'10 ok: a request is rejected with its reason\n' else E'10 FAILED\n' end;
    begin perform public.dept_decide_wishes(array[v_id2], true, null); r := r || E'11 decide twice: ALLOWED (BAD)\n';
    exception when others then r := r || E'11 ok: an already decided request cannot be decided again\n'; end;

    -- ---- accepting ----
    v_j := public.dept_record_wish(v_stud.student_id, v_subs[3], 'Letter about the third subject', current_date);
    v_id3 := (v_j->>'id')::int;
    v_j := public.dept_decide_wishes(array[v_id1, v_id3], true, null);
    r := r || case when (v_j->>'decided')::int = 2 then E'12 ok: two requests are accepted in one go\n' else E'12 FAILED: ' || v_j::text || E'\n' end;

    -- ---- the students are told about the section only once a section exists ----
    begin perform public.dept_notify_wish_section(v_subs[3]); r := r || E'13 notify with no section: ALLOWED (BAD)\n';
    exception when others then r := r || E'13 ok: telling students before a section exists is refused\n'; end;

    reset role;
    insert into public.subject_offering (subject_id, academic_year, term, section, edp_code, schedule_days, start_time, end_time, room, meeting_type)
    values (v_subs[3], v_year, v_term, 'ZZ-TEST', '99999', 'MW', '08:00', '09:30', 'R-TEST', 'LEC');
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);

    v_j := public.dept_notify_wish_section(v_subs[3]);
    r := r || case when (v_j->>'notified')::int = 1 then E'14 ok: the student whose request was accepted is told about the new section\n' else E'14 FAILED: ' || v_j::text || E'\n' end;
    v_j := public.dept_notify_wish_section(v_subs[3]);
    r := r || case when (v_j->>'notified')::int = 0 then E'15 ok: telling them again notifies nobody twice\n' else E'15 FAILED: ' || v_j::text || E'\n' end;

    -- ---- who can do what ----
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud_user, 'role', 'authenticated')::text, true);
    begin perform public.dept_record_wish(v_stud.student_id, v_subs[1], 'Student tries to record it', current_date); r := r || E'16 student records: ALLOWED (BAD)\n';
    exception when others then r := r || E'16 ok: a student cannot record a letter\n'; end;
    begin perform public.dept_decide_wishes(array[v_id1], false, 'Student tries to decide'); r := r || E'17 student decides: ALLOWED (BAD)\n';
    exception when others then r := r || E'17 ok: a student cannot decide a request\n'; end;
    select count(*) into v_n from public.student_wish;
    r := r || case when v_n = 3 then E'18 ok: the student sees their own 3 requests\n' else E'18 FAILED: sees ' || v_n || E'\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.student_wish;
    r := r || case when v_n = 0 then E'19 ok: another student sees none of them\n' else E'19 FAILED: sees ' || v_n || E'\n' end;
    reset role;
    set local role anon;
    begin perform public.dept_decide_wishes(array[v_id1], false, 'Anonymous tries'); r := r || E'20 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'20 ok: someone not signed in is refused\n'; end;
    reset role;

    -- ---- what was written ----
    select count(*) into v_n from public.notification where user_id = v_stud_user and type = 'wish_declined' and message like '%not offered this year%';
    r := r || case when v_n = 1 then E'21 ok: the rejection reached the student, with its reason\n' else E'21 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud_user and type = 'wish_accepted';
    r := r || case when v_n = 2 then E'22 ok: both acceptances reached the student\n' else E'22 FAILED: ' || v_n || E'\n' end;
    select message into v_txt from public.notification where user_id = v_stud_user and type = 'wish_section_opened';
    r := r || case when v_txt like '%ZZ-TEST%' and v_txt like '%99999%' and v_txt like '%MW%' then E'23 ok: the section message names the section, EDP code and days\n' else E'23 FAILED: ' || coalesce(v_txt, 'none') || E'\n' end;
    select count(distinct action) into v_n from public.audit_log where table_name in ('student_wish', 'subject')
        and action in ('RECORD_WISH', 'DECLINE_WISH', 'ACCEPT_WISH', 'NOTIFY_WISH_SECTION') and created_at > now() - interval '5 minutes';
    r := r || case when v_n = 4 then E'24 ok: every step is in the audit log\n' else E'24 FAILED: ' || v_n || E'\n' end;
    r := r || case when 'student_wish' = any (public._backup_table_list()) then E'25 ok: the table is in the Administrator backup\n' else E'25 FAILED\n' end;

    raise exception E'\nTEST 146 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
