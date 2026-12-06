-- 137_registrar_programs.sql
--
-- STATUS: APPLIED to the live database on 6 Dec 2026 (after a backup).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026): the Registrar's Office creates colleges and programmes, not the
--   Administrator; off-semester sections belong to the Department, not the Administrator.
--
-- WHAT THIS CHANGES
--   1. Table college: the Registrar's list of colleges, filled from the college names already on the programmes.
--      program.college stays as text (faculty and Department rules compare it), and always holds a name from the list.
--   2. registrar_save_college and registrar_save_program: the only way to add or change a college or programme. The
--      Administrator's insert and update rules on program are removed.
--   3. A new programme is assigned to every active Registrar, and to the active Department account(s) (Deans) that already
--      cover another programme of the same college, so it follows its college. A new college has no Dean until the
--      Administrator creates one. A Registrar account made without a programme is assigned to every programme, so the
--      first programme of an empty system can be created.
--   4. Off-semester sections: only a Department account of the programme may add or remove them.
--   Long functions are patched in place from their live definitions, and each patch is checked.
--
-- TO UNDO: db/137_rollback.sql.

begin;

-- ── 1. colleges ─────────────────────────────────────────────────────────────
create table if not exists public.college (
    id         integer generated always as identity primary key,
    name       text not null check (char_length(btrim(name)) between 3 and 100 and name = btrim(name) and name !~ '[<>]'),
    created_at timestamptz not null default now()
);
create unique index if not exists college_name_once on public.college (lower(name));

alter table public.college enable row level security;
revoke all on public.college from anon, authenticated;
grant select on public.college to authenticated;
grant all on public.college to service_role;
drop policy if exists "read colleges" on public.college;
create policy "read colleges" on public.college for select to authenticated using (true);

insert into public.college (name)
select distinct on (lower(btrim(p.college))) btrim(p.college)
  from public.program p
 where char_length(btrim(coalesce(p.college, ''))) between 3 and 100 and p.college !~ '[<>]'
 order by lower(btrim(p.college)), btrim(p.college)
on conflict do nothing;

-- one spelling per college on the programmes too
update public.program p set college = c.name
  from public.college c
 where lower(btrim(p.college)) = lower(c.name) and p.college is distinct from c.name;

create or replace function public._is_active_registrar()
returns boolean
language sql
stable security definer
set search_path to 'public'
as $$ select exists (select 1 from public.registrar_staff r where r.user_id = auth.uid() and r.is_approved) $$;
revoke all on function public._is_active_registrar() from public, anon, authenticated;

create or replace function public.registrar_save_college(p_name text, p_id integer default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    v_old  text;
    v_id   integer := p_id;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can manage colleges.' using errcode = '42501';
    end if;
    if v_name !~ '^[A-Za-z&, -]+$' then
        raise exception 'That name has characters a college name cannot have. Use letters only (you may also use & , and -).' using errcode = '22023';
    end if;
    if v_name !~* '^((College|School|Institute|Faculty) of +[A-Za-z]{2})|^Graduate School( |$)' then
        raise exception 'That does not look like a college name. It begins with "College of", "School of", "Institute of" or "Faculty of" (or is "Graduate School"), for example "College of Nursing". A programme code such as BSIT is not a college.' using errcode = '22023';
    end if;
    -- capitals the usual way: "COLLEGE OF nursing" becomes "College of Nursing"
    v_name := initcap(lower(v_name));
    v_name := replace(replace(replace(replace(replace(v_name, ' Of ', ' of '), ' And ', ' and '), ' The ', ' the '), ' In ', ' in '), ' For ', ' for ');
    if char_length(v_name) < 8 or char_length(v_name) > 100 then
        raise exception 'A college name is 8 to 100 characters.' using errcode = '22023';
    end if;
    if exists (select 1 from public.college where lower(name) = lower(v_name) and id is distinct from p_id) then
        raise exception 'That college is already on the list. Choose it from the dropdown, or rename it in the Colleges table.' using errcode = '23505';
    end if;

    if p_id is null then
        insert into public.college (name) values (v_name) returning id into v_id;
    else
        select name into v_old from public.college where id = p_id for update;
        if v_old is null then
            raise exception 'That college was not found.' using errcode = 'P0002';
        end if;
        update public.college set name = v_name where id = p_id;
        update public.program set college = v_name, updated_at = now() where lower(btrim(college)) = lower(v_old);
    end if;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'registrar_staff', case when p_id is null then 'INSERT_COLLEGE' else 'UPDATE_COLLEGE' end,
            'college', v_id::text,
            case when p_id is null then null else jsonb_build_object('name', v_old) end,
            jsonb_build_object('name', v_name));
    return v_id;
end;
$function$;

-- ── 2 and 3. programmes ─────────────────────────────────────────────────────
create or replace function public.registrar_save_program(p_code text, p_name text, p_college_id integer, p_id integer default null)
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_code    text := btrim(coalesce(p_code, ''));
    v_name    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    v_college text;
    v_id      integer := p_id;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can add or change programmes.' using errcode = '42501';
    end if;
    if char_length(v_name) < 3 or char_length(v_name) > 150 or v_name ~ '[<>]' then
        raise exception 'Enter the programme name (3 to 150 characters).' using errcode = '22023';
    end if;
    select name into v_college from public.college where id = p_college_id;
    if v_college is null then
        raise exception 'Please choose a college from the list. If it is not there, add it first.' using errcode = '22023';
    end if;

    if p_id is not null then
        -- the code is part of section names, so it never changes
        update public.program set name = v_name, college = v_college, updated_at = now() where id = p_id;
        if not found then
            raise exception 'That programme was not found.' using errcode = 'P0002';
        end if;
        return p_id;
    end if;

    if v_code !~ '^[A-Za-z]{2,10}$' then
        raise exception 'The code must be 2 to 10 letters.' using errcode = '22023';
    end if;
    if v_code = lower(v_code) then v_code := upper(v_code); end if;
    if exists (select 1 from public.program where lower(code) = lower(v_code)) then
        raise exception 'A programme with the code % already exists.', v_code using errcode = '23505';
    end if;

    insert into public.program (code, name, college) values (v_code, v_name, v_college) returning id into v_id;

    insert into public.registrar_program (registrar_id, program_id)
    select r.id, v_id from public.registrar_staff r where r.is_approved
    on conflict do nothing;
    update public.registrar_staff set program_id = v_id where is_approved and program_id is null;

    -- the programme follows its college: every active Dean who covers another programme of it covers this one too
    with deans as (
        insert into public.department_program (department_id, program_id)
        select distinct dp.department_id, v_id
          from public.department_program dp
          join public.department_staff d on d.id = dp.department_id and d.is_approved
          join public.program p on p.id = dp.program_id
         where p.id <> v_id and lower(btrim(p.college)) = lower(v_college)
        on conflict do nothing
        returning department_id
    )
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    select auth.uid(), 'registrar_staff', 'AUTO_ASSIGN_DEAN', 'department_program', v_id::text,
           jsonb_build_object('programme', v_code, 'college', v_college, 'deans', count(*))
      from deans
    having count(*) > 0;

    return v_id;
end;
$function$;

revoke all on function public.registrar_save_college(text, integer) from public, anon;
grant execute on function public.registrar_save_college(text, integer) to authenticated;
revoke all on function public.registrar_save_program(text, text, integer, integer) from public, anon;
grant execute on function public.registrar_save_program(text, text, integer, integer) to authenticated;

drop policy if exists "admin creates programs" on public.program;
drop policy if exists "admin updates programs" on public.program;

-- a Registrar made without a programme covers all of them
create or replace function public.registrar_office_link()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
    if new.program_id is null then
        insert into public.registrar_program (registrar_id, program_id)
        select new.id, p.id from public.program p
        on conflict do nothing;
        update public.registrar_staff set program_id = (select min(id) from public.program) where id = new.id;
    end if;
    return new;
end;
$function$;
revoke all on function public.registrar_office_link() from public, anon, authenticated;
drop trigger if exists registrar_office_link on public.registrar_staff;
create trigger registrar_office_link after insert on public.registrar_staff
    for each row execute function public.registrar_office_link();

do $mig$
declare
    d text;
begin
    d := pg_get_functiondef('public._provision_account'::regproc);
    d := replace(d, 'if v_role in (''student'', ''faculty'', ''registrar'', ''department'') then',
                    'if v_role in (''student'', ''faculty'', ''department'') or (v_role = ''registrar'' and v_prog_code <> '''') then');
    if d not like '%(v_role = ''registrar'' and v_prog_code <> '''')%' then
        raise exception 'db/137: the programme check in _provision_account was not found, nothing was changed.';
    end if;
    execute d;
end
$mig$;

-- ── 4. off-semester sections: the Department only ───────────────────────────
do $mig$
declare
    fn text;
    d  text;
begin
    foreach fn in array array['public.add_offsem_section', 'public.remove_offsem_section'] loop
        d := pg_get_functiondef(fn::regproc);
        d := replace(d, 'v_admin := public.is_system_admin();', 'v_admin := false; /* db/137: Department only */');
        d := replace(d, 'Only the System administrator or a Department Staff of this programme', 'Only a Department Staff of this programme');
        if d like '%is_system_admin()%' or d not like '%db/137: Department only%' then
            raise exception 'db/137: the administrator check in % was not found, nothing was changed.', fn;
        end if;
        execute d;
    end loop;
end
$mig$;

-- the backup list (db/127, db/135), with college first
create or replace function public._backup_table_list()
returns text[]
language sql
immutable
as $$
    -- in restore order: a table comes after every table it points at (see docs/BACKUP-RESTORE.md)
    select array[
        'college', 'program', 'department_staff', 'faculty_staff', 'registrar_staff', 'system_administrator',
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
