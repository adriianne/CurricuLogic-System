-- local_fixture.sql  -- a SMALL stand-in for the live schema, so a db/NNN migration and its rule test can be tried on a laptop (PGlite, no server)
-- before anything touches the live database. It has only the tables, helper functions and security rules the db/150 test needs, written to
-- behave like the live ones (see schema-snapshot-2026-11-15.sql). It is NOT the live schema: the live test (test_NNN.sql) stays the final check.
-- Run with db/tools/run_local.mjs.

create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
grant usage on schema public, auth to anon, authenticated, service_role;

create or replace function auth.uid() returns uuid language sql stable as
$$ select (nullif(current_setting('request.jwt.claims', true), '')::json->>'sub')::uuid $$;

create table public.program (id integer generated always as identity primary key, code text, name text);
create table public.prospectus (id integer generated always as identity primary key, program_id integer not null references public.program(id), is_active boolean default false);
create table public.subject (
    id integer generated always as identity primary key, prospectus_id integer not null references public.prospectus(id),
    code varchar(50) not null, title varchar(255) not null, units numeric(4,2), year_level integer, term integer,
    is_elective boolean default false, is_active boolean default true not null);
create table public.university_student (
    id uuid default gen_random_uuid() primary key, user_id uuid not null unique, student_id varchar(20), first_name varchar(100), last_name varchar(100),
    program_id integer, year_level integer, is_approved boolean default false not null, prospectus_id integer references public.prospectus(id),
    created_at timestamp default now());
create table public.academic_record (
    id integer generated always as identity primary key, student_id uuid not null references public.university_student(id) on delete cascade,
    subject_id integer references public.subject(id), grade varchar(5), grade_points numeric(3,2), status varchar(50),
    taken_year integer, taken_term integer, created_at timestamp default now(), updated_at timestamp default now(),
    constraint academic_record_attempt_key unique (student_id, subject_id, taken_term, taken_year),
    constraint academic_record_status_values check (status is null or status in ('PASSED','FAILED','ENROLLED','DROPPED')));
create table public.registrar_staff (id uuid default gen_random_uuid() primary key, user_id uuid not null unique, program_id integer, is_approved boolean default false not null);
create table public.registrar_program (registrar_id uuid not null references public.registrar_staff(id) on delete cascade, program_id integer not null references public.program(id), primary key (registrar_id, program_id));
create table public.department_staff (id uuid default gen_random_uuid() primary key, user_id uuid not null unique, program_id integer, is_approved boolean default false not null, created_at timestamp default now());
create table public.department_program (department_id uuid not null references public.department_staff(id) on delete cascade, program_id integer not null references public.program(id), primary key (department_id, program_id));
create table public.notification (id integer generated always as identity primary key, user_id uuid not null, type text, title text, message text, created_at timestamp default now());
create table public.audit_log (id integer generated always as identity primary key, actor_id uuid, actor_role varchar(50), action varchar(100), table_name varchar(100), record_id text, old_values jsonb, new_values jsonb, created_at timestamp default now());

create function public.current_student_id() returns uuid language sql stable security definer set search_path to 'public' as
$$ select id from university_student where user_id = auth.uid() $$;
create function public.my_registrar_programs() returns integer[] language sql stable security definer set search_path to 'public' as
$$ select coalesce(array_agg(distinct p), '{}') from (
     select rs.program_id p from registrar_staff rs where rs.user_id = auth.uid() and rs.is_approved and rs.program_id is not null
     union select rp.program_id from registrar_program rp join registrar_staff rs on rs.id = rp.registrar_id where rs.user_id = auth.uid() and rs.is_approved) q $$;
create function public.my_department_programs() returns integer[] language sql stable security definer set search_path to 'public' as
$$ select coalesce(array_agg(distinct p), '{}') from (
     select d.program_id p from department_staff d where d.user_id = auth.uid() and d.is_approved and d.program_id is not null
     union select dp.program_id from department_program dp join department_staff d on d.id = dp.department_id where d.user_id = auth.uid() and d.is_approved) q $$;
create function public.department_covers_program(p_program_id integer) returns boolean language sql stable security definer set search_path to 'public' as
$$ select p_program_id is not null and p_program_id = any (public.my_department_programs()) $$;
create function public.is_registrar_of_student(p_student_id uuid) returns boolean language sql stable security definer set search_path to 'public' as
$$ select exists (select 1 from university_student s where s.id = p_student_id and s.program_id = any (public.my_registrar_programs())) $$;
create function public.is_department_of_student(p_student_id uuid) returns boolean language sql stable security definer set search_path to 'public' as
$$ select exists (select 1 from university_student s where s.id = p_student_id and s.program_id = any (public.my_department_programs())) $$;
create function public.can_see_student(p_student_id uuid) returns boolean language sql stable security definer set search_path to 'public' as
$$ select public.is_registrar_of_student(p_student_id) or public.is_department_of_student(p_student_id) $$;
-- the live one raises year_level when grades allow (db/120); not needed to test crediting rules
create function public.sync_student_year_level(p_student uuid) returns void language sql security definer as $$ select 1 $$;

alter table public.university_student enable row level security;
alter table public.academic_record enable row level security;
create policy students_read_own_row on public.university_student for select to authenticated using (user_id = auth.uid());
create policy "staff read own-programme students" on public.university_student for select to authenticated using (public.can_see_student(id));
create policy registrar_approves_students on public.university_student for update to authenticated
    using (public.is_registrar_of_student(id) or public.is_department_of_student(id)) with check (public.is_registrar_of_student(id) or public.is_department_of_student(id));
create policy students_read_own_records on public.academic_record for select to authenticated using (student_id = public.current_student_id());
create policy "staff read own-programme records" on public.academic_record for select to authenticated using (public.can_see_student(student_id));
create policy department_writes_records on public.academic_record for all to authenticated
    using (public.is_department_of_student(student_id)) with check (public.is_department_of_student(student_id));

grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
grant insert on public.university_student to anon;

-- seed: one programme, one curriculum with 3 subjects, a registrar, a Dean, a student of that programme, and a second programme's student
insert into public.program (code, name) values ('TST', 'Test programme'), ('OTH', 'Other programme');
insert into public.prospectus (program_id, is_active) values (1, true), (2, true);
insert into public.subject (prospectus_id, code, title, units, year_level, term) values
    (1, 'CS 101', 'Introduction to Computing', 3, 1, 1),
    (1, 'CS 102', 'Computer Programming 1', 3, 1, 1),
    (1, 'MA 101', 'College Algebra', 3, 1, 1),
    (2, 'XX 101', 'Other Programme Subject', 3, 1, 1);
insert into public.registrar_staff (user_id, program_id, is_approved) values ('00000000-0000-0000-0000-0000000000a1', 1, true);
insert into public.department_staff (user_id, program_id, is_approved) values ('00000000-0000-0000-0000-0000000000b1', 1, true);
insert into public.university_student (user_id, student_id, first_name, last_name, program_id, is_approved, prospectus_id, year_level) values
    ('00000000-0000-0000-0000-0000000000c1', '24000001', 'Test', 'Student', 1, true, 1, 1),
    ('00000000-0000-0000-0000-0000000000c2', '24000002', 'Other', 'Student', 2, true, 2, 1);

-- ---- added for db/151 (shiftee move) ----
create table public.system_config (id smallint primary key default 1, current_term smallint not null, current_academic_year integer not null);
insert into public.system_config values (1, 1, 2026);
alter table public.prospectus add column academic_year integer;
update public.prospectus set academic_year = 2024;
create table public.request (id integer generated always as identity primary key, student_id uuid not null, prospectus_id integer not null,
    status varchar(50) default 'submitted', requested_term integer, requested_year integer, registrar_status text);
create table public.overload_request (id integer generated always as identity primary key, student_id uuid not null, academic_year integer, term integer, status text);
create table public.faculty_staff (id uuid default gen_random_uuid() primary key, user_id uuid not null unique, program_id integer, is_approved boolean default true not null);
create table public.faculty_program (faculty_id uuid not null references public.faculty_staff(id) on delete cascade, program_id integer not null references public.program(id), primary key (faculty_id, program_id));
create table public.advisee_assignment (assignment_id uuid default gen_random_uuid() primary key, faculty_id uuid not null references public.faculty_staff(id),
    student_id uuid not null references public.university_student(id), is_active boolean default true not null, assigned_at timestamptz default now() not null, unique (faculty_id, student_id));
grant select on public.system_config, public.request, public.overload_request, public.advisee_assignment to authenticated;
-- the Registrar also covers the second programme; a Dean for each; an adviser for each; one more programme nobody here covers
insert into public.registrar_program (registrar_id, program_id) select id, 2 from public.registrar_staff;
insert into public.department_staff (user_id, program_id, is_approved) values ('00000000-0000-0000-0000-0000000000b2', 2, true);
insert into public.faculty_staff (user_id, program_id) values ('00000000-0000-0000-0000-0000000000f1', 1), ('00000000-0000-0000-0000-0000000000f2', 2);
insert into public.advisee_assignment (faculty_id, student_id)
    select f.id, s.id from public.faculty_staff f, public.university_student s where f.user_id = '00000000-0000-0000-0000-0000000000f1' and s.student_id = '24000001';
insert into public.program (code, name) values ('NOC', 'Programme nobody covers');
insert into public.prospectus (program_id, is_active, academic_year) values (3, true, 2024);
insert into public.subject (prospectus_id, code, title, units, year_level, term) values (2, 'IC 101', 'Introduction to Computing', 3, 1, 1);

-- ---- added for db/153 (Admin sets the type when creating an account) ----
create table public.system_administrator (id uuid default gen_random_uuid() primary key, user_id uuid not null unique, is_approved boolean default true not null);
insert into public.system_administrator (user_id) values ('00000000-0000-0000-0000-0000000000d1');
create function public.is_system_admin() returns boolean language sql stable security definer set search_path to 'public' as
$$ select exists (select 1 from system_administrator where user_id = auth.uid() and is_approved) $$;
insert into public.university_student (user_id, student_id, first_name, last_name, program_id, is_approved, prospectus_id, year_level) values
    ('00000000-0000-0000-0000-0000000000c3', '24000003', 'Fresh', 'Account', 1, true, 1, 2),
    ('00000000-0000-0000-0000-0000000000c4', '24000004', 'Fresh', 'Second', 1, true, 1, 2);

-- ---- added for db/156 (clash override) ----
create table public.subject_offering (id integer generated always as identity primary key, subject_id integer not null references public.subject(id),
    academic_year integer not null, term integer not null, section text not null, schedule_days text, start_time time, end_time time, is_open boolean default true);
create table public.request_item (id integer generated always as identity primary key, request_id integer not null references public.request(id),
    subject_id integer not null, offering_id integer references public.subject_offering(id), status text);
create function public.is_adviser_of_student(p_student_id uuid) returns boolean language sql stable security definer set search_path to 'public' as
$$ select exists (select 1 from advisee_assignment a join faculty_staff f on f.id = a.faculty_id where f.user_id = auth.uid() and a.student_id = p_student_id and a.is_active) $$;
insert into public.subject_offering (subject_id, academic_year, term, section, schedule_days, start_time, end_time) values
    (1, 2026, 1, 'A', 'MW', '09:00', '10:30'), (2, 2026, 1, 'B', 'MW', '09:30', '11:00');

-- db/137: needed by db/159
create or replace function public._is_active_registrar() returns boolean language sql stable security definer set search_path to 'public' as
$$ select exists (select 1 from public.registrar_staff r where r.user_id = auth.uid() and r.is_approved) $$;

-- ---- added for db/167 (year level lock): the grades "say" 2nd year here ----
create function public.year_level_for(p_student uuid) returns integer language sql stable security definer set search_path to 'public' as $$ select 2 $$;
