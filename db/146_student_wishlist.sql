-- 146_student_wishlist.sql
--
-- STATUS: APPLIED to the live database on 11 Dec 2026 (the owner said "apply db/146"). Checked with db/tools/test_146.sql on 10 Dec 2026: 25 of 25 ok (rolled back).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026) and the owner's decisions of 10 Dec 2026: a student who is not a regular block student
--   (a returnee, a transferee, or one with failed subjects) writes a letter to the Department office asking for a subject. The
--   Department decides (accept or reject) and, when it accepts, opens a section of that subject (the existing off-semester section
--   form or the schedule file upload) and the students are told. The Department does NOT open students one by one.
--
-- WHAT THIS ADDS
--   1. Table student_wish: one row per request (who asked, which subject, from a letter or online, the reason, the outcome).
--   2. dept_record_wish(student id, subject, reason, date received): the Department records a letter.
--   3. dept_decide_wishes(ids, accept, reason): accept or reject one or many pending requests; the students are notified
--      (a rejection carries the reason).
--   4. dept_notify_wish_section(subject): after a section of the subject exists this term, tells every student whose request was
--      accepted (once) which section, EDP code, days and time.
--   5. The table joins the Administrator's backup (db/127), so _backup_table_list() is patched in place.
--   It follows the unit limit and every other check, because the student still adds the subject to their plan the normal way.
--   Nothing is unlocked by this file: the existing force unlock (db/135) stays the way to waive a prerequisite.
--
-- TO UNDO: db/146_rollback.sql.

begin;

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

commit;
