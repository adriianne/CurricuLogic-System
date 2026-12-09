-- 144_programme_college_active.sql
--
-- STATUS: APPLIED to the live database on 10 Dec 2026 (the owner said "go ahead and apply db/144"). Checked live with two rolled-back tests: db/tools/test_144.sql (29 checks, all ok) and db/tools/test_144_real_students.sql (11 checks with real students, all ok).
--
-- WHY
--   The adviser suggested that the Registrar's Office can set a programme or a college as active or inactive. Today a programme or
--   college can only be added, never switched off. "Inactive" here means: nothing NEW can be added to it. Students and staff who are
--   already in it keep working and keep their records (nobody is locked out).
--
-- WHAT THIS DOES
--   1. college and program get is_active (default true, so nothing changes today) and inactive_at.
--   2. registrar_set_program_active(id, active, reason) and registrar_set_college_active(id, active, reason): Registrar's Office only.
--        - Switching OFF needs a reason (3 to 300 characters). Switching ON does not.
--        - Switching a college OFF switches all its programmes off too. Switching a college ON does not bring them back: each
--          programme is switched on by itself.
--        - A programme cannot be switched on while its college is inactive.
--        - Each change writes an audit row with the reason (DEACTIVATE_PROGRAM, REACTIVATE_PROGRAM, DEACTIVATE_COLLEGE,
--          REACTIVATE_COLLEGE).
--   3. registrar_save_program refuses to add a programme to, or move one into, an inactive college.
--   4. _provision_account (accounts made by hand and in bulk, every role) refuses an inactive programme.
--   5. student_register_guard (self-registration) refuses an inactive programme.
--   6. add_offsem_section refuses an inactive programme.
--   7. expected_student (the EDP list): a new row for an inactive programme is refused.
--
-- NOT CHANGED ON PURPOSE
--   Staff programme assignments (set_*_programs): staff of an inactive programme keep their access. Schedules and curricula are
--   hidden for an inactive programme on the pages only; the database does not refuse them.
--
-- TO UNDO: db/144_rollback.sql

begin;

alter table public.college add column if not exists is_active boolean not null default true;
alter table public.college add column if not exists inactive_at timestamptz;
alter table public.program add column if not exists is_active boolean not null default true;
alter table public.program add column if not exists inactive_at timestamptz;

-- ---- switching a programme on or off ----
create or replace function public.registrar_set_program_active(p_id integer, p_active boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
    v_reason   text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
    v_prog     public.program%rowtype;
    v_students integer;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can make a programme active or inactive.' using errcode = '42501';
    end if;
    if p_active is null then
        raise exception 'Choose whether the programme is active or inactive.' using errcode = '22023';
    end if;
    select * into v_prog from public.program where id = p_id for update;
    if not found then
        raise exception 'That programme was not found.' using errcode = 'P0002';
    end if;
    if v_prog.is_active = p_active then
        raise exception 'That programme is already %.', case when p_active then 'active' else 'inactive' end using errcode = '22023';
    end if;
    if p_active then
        if exists (select 1 from public.college c where lower(btrim(c.name)) = lower(btrim(v_prog.college)) and not c.is_active) then
            raise exception 'Its college is inactive. Make the college active first.' using errcode = '22023';
        end if;
    else
        if char_length(v_reason) < 3 then
            raise exception 'Give a reason (at least 3 characters).' using errcode = '22023';
        end if;
        if char_length(v_reason) > 300 then
            raise exception 'The reason is too long (300 characters at most).' using errcode = '22023';
        end if;
    end if;

    update public.program
       set is_active = p_active, inactive_at = case when p_active then null else now() end, updated_at = now()
     where id = p_id;
    select count(*) into v_students from public.university_student where program_id = p_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'registrar_staff', case when p_active then 'REACTIVATE_PROGRAM' else 'DEACTIVATE_PROGRAM' end,
            'program', p_id::text, jsonb_build_object('is_active', v_prog.is_active),
            jsonb_build_object('code', v_prog.code, 'college', v_prog.college, 'is_active', p_active, 'students', v_students,
                               'reason', case when p_active then null else v_reason end));
    return jsonb_build_object('programmes_changed', 1, 'students', v_students);
end;
$fn$;

-- ---- switching a college on or off ----
create or replace function public.registrar_set_college_active(p_id integer, p_active boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
declare
    v_reason   text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
    v_col      public.college%rowtype;
    v_changed  integer := 0;
    v_students integer := 0;
begin
    if auth.uid() is null or not public._is_active_registrar() then
        raise exception 'Only the Registrar''s Office can make a college active or inactive.' using errcode = '42501';
    end if;
    if p_active is null then
        raise exception 'Choose whether the college is active or inactive.' using errcode = '22023';
    end if;
    select * into v_col from public.college where id = p_id for update;
    if not found then
        raise exception 'That college was not found.' using errcode = 'P0002';
    end if;
    if v_col.is_active = p_active then
        raise exception 'That college is already %.', case when p_active then 'active' else 'inactive' end using errcode = '22023';
    end if;
    if not p_active then
        if char_length(v_reason) < 3 then
            raise exception 'Give a reason (at least 3 characters).' using errcode = '22023';
        end if;
        if char_length(v_reason) > 300 then
            raise exception 'The reason is too long (300 characters at most).' using errcode = '22023';
        end if;
    end if;

    update public.college
       set is_active = p_active, inactive_at = case when p_active then null else now() end
     where id = p_id;

    if not p_active then
        select count(*) into v_students from public.university_student u
         where u.program_id in (select p.id from public.program p where lower(btrim(p.college)) = lower(btrim(v_col.name)) and p.is_active);
        with off as (
            update public.program
               set is_active = false, inactive_at = now(), updated_at = now()
             where lower(btrim(college)) = lower(btrim(v_col.name)) and is_active
            returning id
        )
        select count(*) into v_changed from off;
    end if;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'registrar_staff', case when p_active then 'REACTIVATE_COLLEGE' else 'DEACTIVATE_COLLEGE' end,
            'college', p_id::text, jsonb_build_object('is_active', v_col.is_active),
            jsonb_build_object('name', v_col.name, 'is_active', p_active, 'programmes_switched_off', v_changed, 'students', v_students,
                               'reason', case when p_active then null else v_reason end));
    return jsonb_build_object('programmes_changed', v_changed, 'students', v_students);
end;
$fn$;

revoke all on function public.registrar_set_program_active(integer, boolean, text) from public, anon;
revoke all on function public.registrar_set_college_active(integer, boolean, text) from public, anon;
grant execute on function public.registrar_set_program_active(integer, boolean, text) to authenticated;
grant execute on function public.registrar_set_college_active(integer, boolean, text) to authenticated;

-- ---- the EDP list: no new row for an inactive programme ----
create or replace function public.expected_student_active_programme()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $fn$
begin
    if new.program_id is not null and exists (select 1 from public.program p where p.id = new.program_id and not p.is_active) then
        raise exception 'That programme is inactive, so no new student can be added to its EDP list.' using errcode = '23514';
    end if;
    return new;
end;
$fn$;
revoke all on function public.expected_student_active_programme() from public, anon, authenticated;

drop trigger if exists expected_student_active_programme on public.expected_student;
create trigger expected_student_active_programme before insert on public.expected_student
    for each row execute function public.expected_student_active_programme();

-- ---- patch four existing functions in place, from their live definitions. Each patch is checked and safe to run twice. ----
do $mig$
declare
    d text;
    patched integer := 0;
begin
    -- 1. registrar_save_program: not into an inactive college
    d := pg_get_functiondef('public.registrar_save_program'::regproc);
    if d not like '%-- db/144: nothing is added to an inactive college.%' then
        if (length(d) - length(replace(d, '-- db/143: a programme name is used once.', ''))) / length('-- db/143: a programme name is used once.') <> 1 then
            raise exception 'db/144: the place to patch in registrar_save_program was not found exactly once, nothing was changed.';
        end if;
        d := replace(d, '-- db/143: a programme name is used once.', $r$-- db/144: nothing is added to an inactive college.
    if exists (select 1 from public.college c where c.id = p_college_id and not c.is_active)
       and (p_id is null or not exists (select 1 from public.program pr where pr.id = p_id and lower(btrim(pr.college)) = lower(btrim(v_college)))) then
        raise exception 'That college is inactive, so no programme can be added to it. Make the college active first.' using errcode = '22023';
    end if;

    -- db/143: a programme name is used once.$r$);
        execute d;
        patched := patched + 1;
    end if;

    -- 2. _provision_account: not into an inactive programme (every role)
    d := pg_get_functiondef('public._provision_account'::regproc);
    if d not like '%-- db/144: nothing new is added to an inactive programme.%' then
        if (length(d) - length(replace(d, 'select id into v_program from program where code = v_prog_code;', ''))) / length('select id into v_program from program where code = v_prog_code;') <> 1 then
            raise exception 'db/144: the place to patch in _provision_account was not found exactly once, nothing was changed.';
        end if;
        d := replace(d, 'select id into v_program from program where code = v_prog_code;', $r$select id into v_program from program where code = v_prog_code;
        -- db/144: nothing new is added to an inactive programme.
        if v_program is not null and not exists (select 1 from program pr where pr.id = v_program and pr.is_active) then
            raise exception 'The programme % is inactive, so no new account can be added to it. The Registrar''s Office can make it active again.', v_prog_code
                using errcode = '23514';
        end if;$r$);
        execute d;
        patched := patched + 1;
    end if;

    -- 3. student_register_guard: self-registration into an active programme only
    d := pg_get_functiondef('public.student_register_guard'::regproc);
    if d not like '%where p.id = new.program_id and p.is_active)%' then
        if (length(d) - length(replace(d, 'where p.id = new.program_id)', ''))) / length('where p.id = new.program_id)') <> 1 then
            raise exception 'db/144: the place to patch in student_register_guard was not found exactly once, nothing was changed.';
        end if;
        d := replace(d, 'where p.id = new.program_id)', 'where p.id = new.program_id and p.is_active)');
        execute d;
        patched := patched + 1;
    end if;

    -- 4. add_offsem_section: not for an inactive programme
    d := pg_get_functiondef('public.add_offsem_section'::regproc);
    if d not like '%-- db/144: no new section for an inactive programme.%' then
        if (length(d) - length(replace(d, 'select code into v_code from program where id = p_program_id;', ''))) / length('select code into v_code from program where id = p_program_id;') <> 1 then
            raise exception 'db/144: the place to patch in add_offsem_section was not found exactly once, nothing was changed.';
        end if;
        d := replace(d, 'select code into v_code from program where id = p_program_id;', $r$select code into v_code from program where id = p_program_id;
    -- db/144: no new section for an inactive programme.
    if exists (select 1 from program pr where pr.id = p_program_id and not pr.is_active) then
        raise exception 'This programme is inactive, so no new section can be added to it.' using errcode = '23514';
    end if;$r$);
        execute d;
        patched := patched + 1;
    end if;

    raise notice 'db/144: % function(s) patched', patched;
end
$mig$;

commit;
