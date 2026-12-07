-- 139_super_admin.sql
--
-- STATUS: APPLIED to the live database on 7 Dec 2026 (the owner said "lets add it"). Checked afterwards with rolled-back tests as an
-- Administrator, a Super Admin and anon: nothing left behind. No Super Admin account exists yet (db/tools/create_super_admin.sql).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026): onboarding of the university Administrator. The researchers hold a "Super Admin"
--   account that is used only to create (and, if needed, stop) the University Admin. Until now any Admin could create another
--   Admin through the Account form.
--
-- WHAT THIS ADDS
--   1. Table super_administrator (its own table, so a Super Admin is NOT an Admin: is_system_admin() stays false for it and
--      every Admin-only rule on students, grades, requests, schedules and backups keeps refusing it).
--   2. is_super_admin().
--   3. super_list_admins()                  the Admin list (no student data).
--   4. super_create_admin(...)              creates a University Admin with a temporary password (must change it at first sign-in).
--   5. super_set_admin_stopped(id, stop, reason)   stop or restore an Admin. A reason is required to stop.
--   6. super_admin_activity()               the account events (ADMIN_CREATED / ADMIN_STOPPED / ADMIN_RESTORED), newest first.
--   7. _provision_account refuses role 'admin' now: only the Super Admin creates an Administrator.
--   8. my_must_change_password / clear_must_change_password know the new table.
--
--   Never stored or shown to the Super Admin: any student, grade, request, schedule or backup content.
--
-- THE SUPER ADMIN ACCOUNT ITSELF is created by the owner, once, with db/tools/create_super_admin.sql (the owner types the
-- password there; nobody else sees it).
--
-- TO UNDO: db/139_rollback.sql

begin;

-- 1. the table -------------------------------------------------------------------------------------------------------
create table if not exists public.super_administrator (
    id                   uuid primary key default gen_random_uuid(),
    user_id              uuid not null unique references auth.users (id) on delete cascade,
    employee_id          text not null unique check (employee_id ~ '^SUP-[A-Z0-9]{3,12}$'),
    first_name           text not null check (btrim(first_name) <> ''),
    last_name            text not null check (btrim(last_name) <> ''),
    email                text not null,
    is_approved          boolean not null default true,
    must_change_password boolean not null default false,
    created_at           timestamptz not null default now(),
    created_via          text not null default 'OWNER_SQL'
);

alter table public.super_administrator enable row level security;

drop policy if exists "super administrator reads own row" on public.super_administrator;
create policy "super administrator reads own row" on public.super_administrator
    for select to authenticated using (user_id = auth.uid());

revoke all on public.super_administrator from anon, authenticated;
grant select on public.super_administrator to authenticated;

-- 2. who is a Super Admin --------------------------------------------------------------------------------------------
create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
    select exists (
        select 1 from public.super_administrator
         where user_id = auth.uid() and is_approved
    );
$function$;

revoke all on function public.is_super_admin() from public, anon;
grant execute on function public.is_super_admin() to authenticated;

-- 3. the Admin list --------------------------------------------------------------------------------------------------
create or replace function public.super_list_admins()
returns table (id uuid, employee_id text, first_name text, last_name text, email text, username text,
               is_approved boolean, created_at timestamp without time zone, created_via text)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
    if not public.is_super_admin() then
        raise exception 'Only the Super Admin can list the administrators.' using errcode = '42501';
    end if;
    return query
        select a.id, a.employee_id::text, a.first_name::text, a.last_name::text, a.email::text, a.username,
               a.is_approved, a.created_at, a.created_via
          from public.system_administrator a
         order by a.created_at, a.employee_id;
end;
$function$;

revoke all on function public.super_list_admins() from public, anon;
grant execute on function public.super_list_admins() to authenticated;

-- 4. create a University Admin ---------------------------------------------------------------------------------------
create or replace function public.super_create_admin(
    p_first_name text, p_last_name text, p_email text, p_password text, p_employee_id text, p_username text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'auth', 'extensions'
as $function$
declare
    v_uid     uuid := gen_random_uuid();
    v_email   text := lower(btrim(coalesce(p_email, '')));
    v_emp     text := upper(btrim(coalesce(p_employee_id, '')));
    v_user    text := btrim(coalesce(p_username, ''));
    v_problem text;
    v_id      uuid;
begin
    if auth.uid() is null or not public.is_super_admin() then
        raise exception 'Only the Super Admin can create an administrator.' using errcode = '42501';
    end if;
    if btrim(coalesce(p_first_name, '')) = '' then
        raise exception 'First name is required.' using errcode = '22023';
    end if;
    if btrim(coalesce(p_last_name, '')) = '' then
        raise exception 'Last name is required.' using errcode = '22023';
    end if;
    if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        raise exception 'Enter a valid email address.' using errcode = '22023';
    end if;
    if v_emp !~ '^SYS-[A-Z0-9]{3,12}$' then
        raise exception 'The employee ID must start with SYS- (for example SYS-ADMIN02).' using errcode = '22023';
    end if;
    if v_user = '' then
        raise exception 'A username is required.' using errcode = '22023';
    end if;
    v_problem := public._password_problem(p_password, 'admin');
    if v_problem is not null then
        raise exception '%', v_problem using errcode = '22023';
    end if;
    if exists (select 1 from auth.users where lower(email) = v_email) then
        raise exception 'An account already exists for %', v_email using errcode = '23505';
    end if;
    if exists (select 1 from public.system_administrator where employee_id = v_emp) then
        raise exception 'The employee ID % is already in use.', v_emp using errcode = '23505';
    end if;
    if exists (select 1 from public.system_administrator where lower(username) = lower(v_user)) then
        raise exception 'The username % is already in use.', v_user using errcode = '23505';
    end if;

    insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change, email_change_token_new
    ) values (
        '00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', v_email,
        extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb,
        jsonb_build_object('first_name', btrim(p_first_name), 'last_name', btrim(p_last_name)),
        now(), now(), '', '', '', ''
    );

    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_uid, v_uid::text,
            jsonb_build_object('sub', v_uid::text, 'email', v_email), 'email', now(), now(), now());

    insert into public.system_administrator (
        user_id, employee_id, first_name, last_name, email, username,
        is_approved, created_by, created_via, must_change_password
    ) values (
        v_uid, v_emp, btrim(p_first_name), btrim(p_last_name), v_email, v_user,
        true, auth.uid(), 'SUPER_ADMIN', true
    ) returning id into v_id;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'super_administrator', 'ADMIN_CREATED', 'system_administrator', null,
            jsonb_build_object('admin_id', v_id, 'employee_id', v_emp, 'name', btrim(p_first_name) || ' ' || btrim(p_last_name)));

    return jsonb_build_object('ok', true, 'id', v_id, 'employee_id', v_emp);
end;
$function$;

revoke all on function public.super_create_admin(text, text, text, text, text, text) from public, anon;
grant execute on function public.super_create_admin(text, text, text, text, text, text) to authenticated;

-- 5. stop or restore an Admin ----------------------------------------------------------------------------------------
create or replace function public.super_set_admin_stopped(p_target uuid, p_stop boolean, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_row    public.system_administrator%rowtype;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
    if auth.uid() is null or not public.is_super_admin() then
        raise exception 'Only the Super Admin can stop or restore an administrator.' using errcode = '42501';
    end if;

    select * into v_row from public.system_administrator where id = p_target for update;
    if not found then
        raise exception 'Administrator not found.' using errcode = 'P0002';
    end if;

    if p_stop then
        if v_row.is_approved is not true then
            raise exception 'This administrator is already stopped.' using errcode = '22023';
        end if;
        if v_reason is null then
            raise exception 'A reason is required to stop an administrator.' using errcode = '22023';
        end if;
        if char_length(v_reason) > 300 then
            raise exception 'Keep the reason under 300 characters.' using errcode = '22023';
        end if;
    elsif v_row.is_approved is true then
        raise exception 'This administrator is already active.' using errcode = '22023';
    end if;

    update public.system_administrator set is_approved = not p_stop where id = p_target;

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'super_administrator', case when p_stop then 'ADMIN_STOPPED' else 'ADMIN_RESTORED' end,
            'system_administrator', null,
            jsonb_strip_nulls(jsonb_build_object('admin_id', v_row.id, 'employee_id', v_row.employee_id,
                'name', coalesce(v_row.first_name, '') || ' ' || coalesce(v_row.last_name, ''),
                'reason', case when p_stop then v_reason end)));

    return jsonb_build_object('ok', true, 'action', case when p_stop then 'stop' else 'restore' end);
end;
$function$;

revoke all on function public.super_set_admin_stopped(uuid, boolean, text) from public, anon;
grant execute on function public.super_set_admin_stopped(uuid, boolean, text) to authenticated;

-- 6. the account activity list ---------------------------------------------------------------------------------------
create or replace function public.super_admin_activity()
returns table (id integer, created_at timestamp with time zone, action text, actor_name text, details jsonb)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
    if not public.is_super_admin() then
        raise exception 'Only the Super Admin can read the account activity.' using errcode = '42501';
    end if;
    return query
        select l.id, l.created_at::timestamptz, l.action::text,
               nullif(btrim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), ''),
               l.new_values
          from public.audit_log l
          left join public.super_administrator s on s.user_id = l.actor_id
         where l.action in ('ADMIN_CREATED', 'ADMIN_STOPPED', 'ADMIN_RESTORED')
         order by l.id desc
         limit 200;
end;
$function$;

revoke all on function public.super_admin_activity() from public, anon;
grant execute on function public.super_admin_activity() to authenticated;

-- 7. only the Super Admin creates an Administrator -------------------------------------------------------------------
do $mig$
declare
    d text;
    marker constant text := 'db/139: only the Super Admin';
    old_line constant text := 'if v_role not in (''student'', ''faculty'', ''registrar'', ''department'', ''admin'') then';
begin
    d := pg_get_functiondef('public._provision_account'::regproc);
    if d like '%' || marker || '%' then
        return;
    end if;
    if position(old_line in d) = 0 then
        raise exception 'db/139: the role check in _provision_account was not found, nothing was changed.';
    end if;
    d := replace(d, old_line,
        'if v_role = ''admin'' then
        -- ' || marker || ' creates an Administrator (super_create_admin).
        raise exception ''An administrator account can only be created by the Super Admin.'' using errcode = ''42501'';
    end if;
    ' || old_line);
    execute d;
end
$mig$;

-- 8. first-sign-in password change knows the new table ---------------------------------------------------------------
create or replace function public.my_must_change_password()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select exists (select 1 from university_student   where user_id = auth.uid() and must_change_password)
      or exists (select 1 from faculty_staff        where user_id = auth.uid() and must_change_password)
      or exists (select 1 from registrar_staff      where user_id = auth.uid() and must_change_password)
      or exists (select 1 from department_staff     where user_id = auth.uid() and must_change_password)
      or exists (select 1 from system_administrator where user_id = auth.uid() and must_change_password)
      or exists (select 1 from super_administrator  where user_id = auth.uid() and must_change_password);
$function$;

create or replace function public.clear_must_change_password()
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  update university_student   set must_change_password = false where user_id = auth.uid() and must_change_password;
  update faculty_staff        set must_change_password = false where user_id = auth.uid() and must_change_password;
  update registrar_staff      set must_change_password = false where user_id = auth.uid() and must_change_password;
  update department_staff     set must_change_password = false where user_id = auth.uid() and must_change_password;
  update system_administrator set must_change_password = false where user_id = auth.uid() and must_change_password;
  update super_administrator  set must_change_password = false where user_id = auth.uid() and must_change_password;
end;
$function$;

commit;

-- CHECK AFTERWARDS (as the Super Admin): select * from public.super_list_admins();
-- CHECK AS A NORMAL ADMIN: select public.super_list_admins();  -> must raise 42501.
