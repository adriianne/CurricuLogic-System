-- 139_rollback.sql  -- undoes db/139_super_admin.sql
--
-- WARNING: this drops the Super Admin account record. The Administrators it created stay (they are normal accounts) and the
-- audit rows ADMIN_CREATED / ADMIN_STOPPED / ADMIN_RESTORED stay (they are history). After this, any Administrator can create
-- another Administrator again.
--
-- The Super Admin's sign-in (auth.users) is NOT removed here; delete it from Authentication > Users if you want it gone.

begin;

-- _provision_account: put the old role check back (remove the db/139 block)
do $mig$
declare
    d text;
    s int;
    e int;
begin
    d := pg_get_functiondef('public._provision_account'::regproc);
    s := position('if v_role = ''admin'' then' || chr(10) || '        -- db/139: only the Super Admin' in d);
    if s > 0 then
        e := position('end if;' in substr(d, s)) + s - 1 + length('end if;');
        d := substr(d, 1, s - 1) || ltrim(substr(d, e + 1), E' \n\r\t');
        execute d;
    end if;
end
$mig$;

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
      or exists (select 1 from system_administrator where user_id = auth.uid() and must_change_password);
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
end;
$function$;

drop function if exists public.super_admin_activity();
drop function if exists public.super_set_admin_stopped(uuid, boolean, text);
drop function if exists public.super_create_admin(text, text, text, text, text, text);
drop function if exists public.super_list_admins();
drop function if exists public.is_super_admin();
drop table if exists public.super_administrator;

commit;
