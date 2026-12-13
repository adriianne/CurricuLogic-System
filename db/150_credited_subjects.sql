-- 150_credited_subjects.sql
--
-- STATUS: APPLIED to the live database on 13 Dec 2026 (the owner said yes). Tried first on a laptop (node db/tools/run_local.mjs 150: 31 of 31 ok).
-- After applying: the two table fingerprints in db/backup-before-150.md were unchanged and every grade row reads 'taken'.
--
-- WHY
--   Transferees and shiftees bring subjects passed somewhere else, often under another code. Until now the only way to give such a student
--   credit was to type a normal PASSED grade row by hand, with no mark that it was credited, no reason and no history.
--   Design: docs/DESIGN-CREDITING-AND-STUDENT-TYPES.md (decisions of 13 Dec 2026).
--
-- WHAT
--   1. subject_credit            one row per credit, kept for ever (a revoke fills the revoked_* columns).
--   2. academic_record           two new columns: record_source ('taken' | 'credited') and credit_id. A credit is stored as an ordinary PASSED row
--                                (grade 'CRD', grade_points = the number if there is one, taken_year/taken_term EMPTY), so every check that asks
--                                "has the student passed this subject?" (engine, edge functions, year level, progress) counts it with no change.
--                                Empty year/term also keeps it out of the unique key (student, subject, term, year).
--   3. subject_equivalent        remembered pairings: an old code/title -> a subject of the current curriculum (saved when the Registrar credits).
--   4. university_student        student_type (regular | transferee | returnee | shiftee) and previous_program; student_type_log keeps each change.
--   5. Guards (triggers)         a credited row, and the student type, can only be changed by the functions below, not by a direct write
--                                (the Dean may write grade rows directly, so without a guard a "credited" row could be faked).
--   6. Functions (SECURITY DEFINER)
--        registrar_credit_subject(...)          credit one subject (Registrar of the student's programme)
--        registrar_revoke_credit(id, reason)    take a credit back (Registrar), the row stops counting at once
--        registrar_set_student_type(...)        set the type and the previous programme, logged
--        suggest_credit_matches(student, code, title)   candidates in the student's curriculum, best first (Registrar and Dean)
--        dept_request_credit_revoke(id, note)   the Dean asks the Registrar to revoke
--        curriculum_student_count(prospectus)   how many approved students are on a curriculum version (the returnee rule)
--   There is NO GPA in this system (only progress and units), so nothing needs to leave a GPA.
--
-- Roll back with db/150_rollback.sql.

begin;

-- ---------------------------------------------------------------------------------------------------------------- tables

create table if not exists public.subject_credit (
    id             integer generated always as identity primary key,
    student_id     uuid    not null references public.university_student(id) on delete cascade,
    subject_id     integer not null references public.subject(id),
    origin_kind    text    not null check (origin_kind in ('school', 'programme')),
    origin_name    text    not null check (char_length(origin_name) between 2 and 120),
    old_code       text    not null check (char_length(old_code) between 1 and 30),
    old_title      text    not null check (char_length(old_title) between 2 and 150),
    old_subject_id integer references public.subject(id),
    grade_number   numeric(3,2) check (grade_number is null or (grade_number >= 1 and grade_number <= 5)),
    reason         text    not null check (char_length(reason) between 5 and 300),
    credited_by    uuid    not null,
    credited_at    timestamptz not null default now(),
    record_id      integer,
    revoked_by     uuid,
    revoked_at     timestamptz,
    revoke_reason  text check (revoke_reason is null or char_length(revoke_reason) between 5 and 300)
);
create unique index if not exists subject_credit_live on public.subject_credit (student_id, subject_id) where revoked_at is null;
create index if not exists subject_credit_student on public.subject_credit (student_id);

alter table public.subject_credit enable row level security;
revoke all on public.subject_credit from anon, authenticated;
grant select on public.subject_credit to authenticated;
grant all on public.subject_credit to service_role;
drop policy if exists subject_credit_student_read on public.subject_credit;
create policy subject_credit_student_read on public.subject_credit for select to authenticated using (student_id = public.current_student_id());
drop policy if exists subject_credit_staff_read on public.subject_credit;
create policy subject_credit_staff_read on public.subject_credit for select to authenticated using (public.can_see_student(student_id));

alter table public.academic_record add column if not exists record_source text not null default 'taken';
alter table public.academic_record add column if not exists credit_id integer references public.subject_credit(id);
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'academic_record_source_values') then
        alter table public.academic_record add constraint academic_record_source_values check (record_source in ('taken', 'credited'));
    end if;
end $$;

create table if not exists public.subject_equivalent (
    id         integer generated always as identity primary key,
    old_code   text    not null check (char_length(old_code) between 1 and 30),
    old_title  text    not null check (char_length(old_title) between 2 and 150),
    subject_id integer not null references public.subject(id) on delete cascade,
    created_by uuid    not null,
    created_at timestamptz not null default now()
);
create unique index if not exists subject_equivalent_key on public.subject_equivalent (upper(old_code), lower(old_title), subject_id);
alter table public.subject_equivalent enable row level security;
revoke all on public.subject_equivalent from anon, authenticated;
grant select on public.subject_equivalent to authenticated;
grant all on public.subject_equivalent to service_role;
drop policy if exists subject_equivalent_staff_read on public.subject_equivalent;
create policy subject_equivalent_staff_read on public.subject_equivalent for select to authenticated using (
    exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved)
 or exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved));

alter table public.university_student add column if not exists student_type text not null default 'regular';
alter table public.university_student add column if not exists previous_program text;
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'university_student_type_values') then
        alter table public.university_student add constraint university_student_type_values check (student_type in ('regular', 'transferee', 'returnee', 'shiftee'));
    end if;
    if not exists (select 1 from pg_constraint where conname = 'university_student_previous_program_maxlen') then
        alter table public.university_student add constraint university_student_previous_program_maxlen check (previous_program is null or char_length(previous_program) <= 120);
    end if;
end $$;

create table if not exists public.student_type_log (
    id               integer generated always as identity primary key,
    student_id       uuid not null references public.university_student(id) on delete cascade,
    old_type         text,
    new_type         text not null,
    previous_program text,
    reason           text,
    changed_by       uuid not null,
    changed_at       timestamptz not null default now()
);
alter table public.student_type_log enable row level security;
revoke all on public.student_type_log from anon, authenticated;
grant select on public.student_type_log to authenticated;
grant all on public.student_type_log to service_role;
drop policy if exists student_type_log_staff_read on public.student_type_log;
create policy student_type_log_staff_read on public.student_type_log for select to authenticated using (public.can_see_student(student_id));

-- ---------------------------------------------------------------------------------------------------------------- guards
-- A direct write from a signed-in client runs as 'authenticated'. The functions below are SECURITY DEFINER (they run as the owner), and so do
-- the other definer functions that delete a student's rows (delete account), so those are not blocked.

create or replace function public.academic_record_credit_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_temp'
as $function$
begin
    if current_user in ('authenticated', 'anon') then
        if tg_op = 'INSERT' and (new.record_source <> 'taken' or new.credit_id is not null) then
            raise exception 'A credited subject can only be added by the Registrar''s crediting screen.' using errcode = '42501';
        elsif tg_op = 'UPDATE' and (old.record_source <> 'taken' or new.record_source <> 'taken'
                                    or new.credit_id is distinct from old.credit_id) then
            raise exception 'A credited subject can only be changed by the Registrar''s crediting screen.' using errcode = '42501';
        elsif tg_op = 'DELETE' and old.record_source <> 'taken' then
            raise exception 'A credited subject can only be removed by revoking the credit.' using errcode = '42501';
        end if;
    end if;
    if tg_op = 'DELETE' then return old; end if;
    return new;
end;
$function$;
revoke all on function public.academic_record_credit_guard() from public, anon, authenticated;
drop trigger if exists academic_record_credit_guard on public.academic_record;
create trigger academic_record_credit_guard before insert or update or delete on public.academic_record
    for each row execute function public.academic_record_credit_guard();

create or replace function public.university_student_type_guard()
returns trigger language plpgsql set search_path to 'public', 'pg_temp'
as $function$
begin
    if current_user in ('authenticated', 'anon') then
        if tg_op = 'INSERT' and (new.student_type <> 'regular' or new.previous_program is not null) then
            raise exception 'The student type can only be set by the Registrar.' using errcode = '42501';
        elsif tg_op = 'UPDATE' and (new.student_type is distinct from old.student_type
                                    or new.previous_program is distinct from old.previous_program) then
            raise exception 'The student type can only be set by the Registrar.' using errcode = '42501';
        end if;
    end if;
    return new;
end;
$function$;
revoke all on function public.university_student_type_guard() from public, anon, authenticated;
drop trigger if exists university_student_type_guard on public.university_student;
create trigger university_student_type_guard before insert or update on public.university_student
    for each row execute function public.university_student_type_guard();

-- ---------------------------------------------------------------------------------------------------------------- helpers

create or replace function public._credit_text(p text, p_min integer, p_max integer)
returns text language sql immutable as $$
    select case when p is null then null
                when char_length(btrim(regexp_replace(p, '\s+', ' ', 'g'))) between p_min and p_max then btrim(regexp_replace(p, '\s+', ' ', 'g'))
                else null end;
$$;
revoke all on function public._credit_text(text, integer, integer) from public, anon, authenticated;

-- The people to tell about a student: the Deans of the student's programme, or the Registrars of it.
create or replace function public._credit_tell(p_program integer, p_role text, p_type text, p_title text, p_message text)
returns void language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
begin
    if p_role = 'dept' then
        insert into public.notification (user_id, type, title, message)
        select distinct ds.user_id, p_type, p_title, left(p_message, 1000)
          from public.department_staff ds
         where ds.is_approved and ds.user_id is not null
           and (ds.program_id = p_program
                or exists (select 1 from public.department_program dp where dp.department_id = ds.id and dp.program_id = p_program));
    else
        insert into public.notification (user_id, type, title, message)
        select distinct rs.user_id, p_type, p_title, left(p_message, 1000)
          from public.registrar_staff rs
         where rs.is_approved and rs.user_id is not null
           and (rs.program_id = p_program
                or exists (select 1 from public.registrar_program rp where rp.registrar_id = rs.id and rp.program_id = p_program));
    end if;
end;
$function$;
revoke all on function public._credit_tell(integer, text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------- credit
create or replace function public.registrar_credit_subject(
    p_student uuid, p_subject_id integer, p_origin_kind text, p_origin_name text, p_old_code text, p_old_title text,
    p_number numeric, p_reason text, p_remember boolean default true, p_old_subject_id integer default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud   public.university_student%rowtype;
    v_subj   public.subject%rowtype;
    v_kind   text := lower(btrim(coalesce(p_origin_kind, '')));
    v_origin text := public._credit_text(p_origin_name, 2, 120);
    v_code   text := upper(public._credit_text(p_old_code, 1, 30));
    v_title  text := public._credit_text(p_old_title, 2, 150);
    v_reason text := public._credit_text(p_reason, 5, 300);
    v_id     integer;
    v_rec    integer;
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can credit a subject.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_kind not in ('school', 'programme') then raise exception 'Say whether it comes from another school or another programme.' using errcode = '22023'; end if;
    if v_origin is null then raise exception 'Give the school or programme it comes from (2 to 120 characters).' using errcode = '22023'; end if;
    if v_code is null then raise exception 'Give the old subject code (up to 30 characters).' using errcode = '22023'; end if;
    if v_title is null then raise exception 'Give the old subject title (2 to 150 characters).' using errcode = '22023'; end if;
    if v_reason is null or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Give the reason, in words (5 to 300 characters).' using errcode = '22023';
    end if;
    if p_number is not null and (p_number < 1 or p_number > 5) then raise exception 'The number must be between 1.00 and 5.00.' using errcode = '22023'; end if;

    select * into v_subj from public.subject where id = p_subject_id;
    if not found or v_subj.prospectus_id is distinct from v_stud.prospectus_id or not v_subj.is_active then
        raise exception 'That subject is not in this student''s curriculum.' using errcode = '22023';
    end if;
    if exists (select 1 from public.academic_record where student_id = p_student and subject_id = p_subject_id and status = 'PASSED') then
        raise exception 'The student has already passed this subject.' using errcode = '22023';
    end if;

    insert into public.subject_credit (student_id, subject_id, origin_kind, origin_name, old_code, old_title, old_subject_id,
                                       grade_number, reason, credited_by)
    values (p_student, p_subject_id, v_kind, v_origin, v_code, v_title, p_old_subject_id, p_number, v_reason, auth.uid())
    returning id into v_id;

    insert into public.academic_record (student_id, subject_id, grade, grade_points, status, taken_year, taken_term, record_source, credit_id)
    values (p_student, p_subject_id, 'CRD', p_number, 'PASSED', null, null, 'credited', v_id)
    returning id into v_rec;
    update public.subject_credit set record_id = v_rec where id = v_id;

    if coalesce(p_remember, true) then
        insert into public.subject_equivalent (old_code, old_title, subject_id, created_by)
        values (v_code, v_title, p_subject_id, auth.uid()) on conflict do nothing;
    end if;

    perform public.sync_student_year_level(p_student);

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', 'CREDIT_SUBJECT', 'subject_credit', v_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'subject', v_subj.code, 'from', v_origin, 'old_code', v_code, 'number', p_number, 'reason', v_reason));

    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'credit_added', 'A subject was credited to you',
                left(v_subj.code || ' ' || v_subj.title || ' was credited from ' || v_origin || '. It now counts as passed.', 1000));
    end if;
    perform public._credit_tell(v_stud.program_id, 'dept', 'credit_added', 'A subject was credited',
            v_stud.first_name || ' ' || v_stud.last_name || ' was credited ' || v_subj.code || ' (from ' || v_origin || ').');
    return jsonb_build_object('ok', true, 'credit_id', v_id, 'record_id', v_rec);
end;
$function$;
revoke all on function public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer) from public, anon;
grant execute on function public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------- revoke
create or replace function public.registrar_revoke_credit(p_credit_id integer, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_c      public.subject_credit%rowtype;
    v_stud   public.university_student%rowtype;
    v_subj   public.subject%rowtype;
    v_reason text := public._credit_text(p_reason, 5, 300);
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can revoke a credit.' using errcode = '42501';
    end if;
    select * into v_c from public.subject_credit where id = p_credit_id for update;
    if not found or not public.is_registrar_of_student(v_c.student_id) then
        raise exception 'That credit was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_c.revoked_at is not null then raise exception 'That credit was already revoked.' using errcode = '22023'; end if;
    if v_reason is null or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Give the reason for revoking, in words (5 to 300 characters).' using errcode = '22023';
    end if;

    delete from public.academic_record where credit_id = p_credit_id;
    update public.subject_credit set revoked_by = auth.uid(), revoked_at = now(), revoke_reason = v_reason where id = p_credit_id;

    select * into v_stud from public.university_student where id = v_c.student_id;
    select * into v_subj from public.subject where id = v_c.subject_id;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', 'REVOKE_CREDIT', 'subject_credit', p_credit_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'subject', v_subj.code, 'reason', v_reason));
    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'credit_revoked', 'A credit was taken back',
                left(v_subj.code || ' ' || v_subj.title || ' no longer counts as credited. Reason: ' || v_reason, 1000));
    end if;
    return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.registrar_revoke_credit(integer, text) from public, anon;
grant execute on function public.registrar_revoke_credit(integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------- student type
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

-- ---------------------------------------------------------------------------------------------------------------- suggestions
-- Candidates in the student's own curriculum for an old code/title: a remembered pairing first, then the same title, then the same code,
-- then a title that contains the other. Subjects the student has already passed are left out. A person always confirms.
create or replace function public.suggest_credit_matches(p_student uuid, p_old_code text, p_old_title text)
returns table (subject_id integer, code text, title text, units numeric, why text, score integer)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud  public.university_student%rowtype;
    v_code  text := upper(btrim(coalesce(p_old_code, '')));
    v_title text := lower(btrim(regexp_replace(coalesce(p_old_title, ''), '\s+', ' ', 'g')));
begin
    if auth.uid() is null
       or not (exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved)
            or exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved)) then
        raise exception 'Only staff can ask for suggestions.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.can_see_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    return query
    select s.id, s.code::text, s.title::text, s.units,
           (case when q.paired then 'Paired before' when q.same_title then 'Same title' when q.same_code then 'Same code' else 'Similar title' end)::text,
           q.sc
      from public.subject s
      cross join lateral (
          select (exists (select 1 from public.subject_equivalent e where e.subject_id = s.id and upper(e.old_code) = v_code and lower(e.old_title) = v_title)) as paired,
                 (v_title <> '' and lower(btrim(regexp_replace(s.title, '\s+', ' ', 'g'))) = v_title) as same_title,
                 (v_code <> '' and upper(regexp_replace(s.code, '\s+', '', 'g')) = regexp_replace(v_code, '\s+', '', 'g')) as same_code,
                 (v_title <> '' and char_length(v_title) >= 4
                    and (lower(s.title) like '%' || v_title || '%' or v_title like '%' || lower(btrim(s.title)) || '%')) as similar,
                 0 as sc
      ) f
      cross join lateral (
          select f.paired, f.same_title, f.same_code,
                 (case when f.paired then 100 else 0 end + case when f.same_title then 60 else 0 end
                  + case when f.same_code then 30 else 0 end + case when f.similar then 10 else 0 end) as sc
      ) q
     where s.prospectus_id = v_stud.prospectus_id and s.is_active
       and q.sc > 0
       and not exists (select 1 from public.academic_record r where r.student_id = p_student and r.subject_id = s.id and r.status = 'PASSED')
     order by q.sc desc, s.code
     limit 8;
end;
$function$;
revoke all on function public.suggest_credit_matches(uuid, text, text) from public, anon;
grant execute on function public.suggest_credit_matches(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------- Dean asks
create or replace function public.dept_request_credit_revoke(p_credit_id integer, p_note text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_c    public.subject_credit%rowtype;
    v_stud public.university_student%rowtype;
    v_subj public.subject%rowtype;
    v_note text := public._credit_text(p_note, 5, 300);
begin
    if auth.uid() is null or not exists (select 1 from public.department_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only Department staff can ask for a credit to be revoked.' using errcode = '42501';
    end if;
    select * into v_c from public.subject_credit where id = p_credit_id;
    if not found or not public.is_department_of_student(v_c.student_id) then
        raise exception 'That credit was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_c.revoked_at is not null then raise exception 'That credit was already revoked.' using errcode = '22023'; end if;
    if v_note is null or char_length(regexp_replace(v_note, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Say why, in words (5 to 300 characters).' using errcode = '22023';
    end if;
    select * into v_stud from public.university_student where id = v_c.student_id;
    select * into v_subj from public.subject where id = v_c.subject_id;
    perform public._credit_tell(v_stud.program_id, 'registrar', 'credit_revoke_asked', 'The Dean asks to revoke a credit',
            v_stud.first_name || ' ' || v_stud.last_name || ' (' || v_stud.student_id || '), ' || v_subj.code || ': ' || v_note);
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'department_staff', 'ASK_REVOKE_CREDIT', 'subject_credit', p_credit_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'subject', v_subj.code, 'note', v_note));
    return jsonb_build_object('ok', true);
end;
$function$;
revoke all on function public.dept_request_credit_revoke(integer, text) from public, anon;
grant execute on function public.dept_request_credit_revoke(integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------- returnee rule
create or replace function public.curriculum_student_count(p_prospectus integer)
returns integer
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_prog integer;
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can ask this.' using errcode = '42501';
    end if;
    select program_id into v_prog from public.prospectus where id = p_prospectus;
    if v_prog is null or not (v_prog = any (public.my_registrar_programs())) then
        raise exception 'That curriculum is not in your programme.' using errcode = 'P0002';
    end if;
    return (select count(*) from public.university_student where prospectus_id = p_prospectus and is_approved)::integer;
end;
$function$;
revoke all on function public.curriculum_student_count(integer) from public, anon;
grant execute on function public.curriculum_student_count(integer) to authenticated;

commit;
