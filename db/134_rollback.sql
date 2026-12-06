-- 134_rollback.sql
--
-- Puts the staff account capacity back (10 faculty, 2 registrar, 1 Department account per programme), as it was
-- after db/130. Accounts made above those numbers in the meantime are NOT removed: they stay, and only new ones
-- are refused.

begin;

-- ── 1. the caps count active accounts ───────────────────────────────────────

create or replace function public.faculty_program_cap()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_count integer;
    v_code  text;
begin
    -- A stopped account holds no seat, so linking one cannot fill a programme.
    if not exists (select 1 from public.faculty_staff f where f.id = new.faculty_id and f.is_approved is true) then
        return new;
    end if;

    select count(*) into v_count
    from public.faculty_program fp
    join public.faculty_staff f on f.id = fp.faculty_id
    where fp.program_id = new.program_id
      and fp.faculty_id <> new.faculty_id
      and f.is_approved is true;

    if v_count >= 10 then
        select code into v_code from public.program where id = new.program_id;
        raise exception '% already has the maximum of 10 faculty accounts.', coalesce(v_code, 'This programme')
            using errcode = '23505';
    end if;
    return new;
end;
$function$;

create or replace function public.registrar_program_cap()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_count integer;
    v_code  text;
begin
    if not exists (select 1 from public.registrar_staff r where r.id = new.registrar_id and r.is_approved is true) then
        return new;
    end if;

    select count(*) into v_count
    from public.registrar_program rp
    join public.registrar_staff r on r.id = rp.registrar_id
    where rp.program_id = new.program_id
      and rp.registrar_id <> new.registrar_id
      and r.is_approved is true;

    if v_count >= 2 then
        select code into v_code from public.program where id = new.program_id;
        raise exception '% already has the maximum of 2 registrar accounts.', coalesce(v_code, 'This programme')
            using errcode = '23505';
    end if;
    return new;
end;
$function$;

create or replace function public.department_program_cap()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    v_code text;
begin
    -- A row that is already there is not a new claim on the programme: "insert ... on conflict do nothing" fires this
    -- trigger first, and BSIT already has two Department accounts (made before the cap existed). Neither may be locked
    -- out of editing because of the other.
    if exists (
        select 1 from public.department_program
        where program_id = new.program_id and department_id = new.department_id
    ) then
        return new;
    end if;

    -- A stopped account holds no seat.
    if not exists (select 1 from public.department_staff d where d.id = new.department_id and d.is_approved is true) then
        return new;
    end if;

    if exists (
        select 1 from public.department_program dp
        join public.department_staff d on d.id = dp.department_id
        where dp.program_id = new.program_id and dp.department_id <> new.department_id and d.is_approved is true
    ) then
        select code into v_code from public.program where id = new.program_id;
        raise exception '% already has its Department account.', coalesce(v_code, 'This programme')
            using errcode = '23505';
    end if;
    return new;
end;
$function$;

-- ── 2. a Restore cannot push a programme past its cap ──────────────────────

create or replace function public._assert_seat_free(p_role text, p_target uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
    r record;
    v_count integer;
begin
    if p_role = 'faculty' then
        for r in select fp.program_id, p.code from public.faculty_program fp join public.program p on p.id = fp.program_id where fp.faculty_id = p_target loop
            select count(*) into v_count from public.faculty_program x join public.faculty_staff f on f.id = x.faculty_id
             where x.program_id = r.program_id and x.faculty_id <> p_target and f.is_approved is true;
            if v_count >= 10 then
                raise exception '% already has 10 active faculty accounts, so this one cannot be restored. Stop another faculty account in % first.', r.code, r.code
                    using errcode = '23505';
            end if;
        end loop;
    elsif p_role = 'registrar' then
        for r in select rp.program_id, p.code from public.registrar_program rp join public.program p on p.id = rp.program_id where rp.registrar_id = p_target loop
            select count(*) into v_count from public.registrar_program x join public.registrar_staff s on s.id = x.registrar_id
             where x.program_id = r.program_id and x.registrar_id <> p_target and s.is_approved is true;
            if v_count >= 2 then
                raise exception '% already has 2 active registrar accounts, so this one cannot be restored. Stop another registrar account in % first.', r.code, r.code
                    using errcode = '23505';
            end if;
        end loop;
    elsif p_role = 'department' then
        for r in select dp.program_id, p.code from public.department_program dp join public.program p on p.id = dp.program_id where dp.department_id = p_target loop
            select count(*) into v_count from public.department_program x join public.department_staff s on s.id = x.department_id
             where x.program_id = r.program_id and x.department_id <> p_target and s.is_approved is true;
            if v_count >= 1 then
                raise exception '% already has an active Department account, so this one cannot be restored. Stop that account first.', r.code
                    using errcode = '23505';
            end if;
        end loop;
    end if;
end;
$function$;

revoke all on function public._assert_seat_free(text, uuid) from public, anon, authenticated;

drop trigger if exists faculty_program_cap on public.faculty_program;
create trigger faculty_program_cap before insert on public.faculty_program
    for each row execute function public.faculty_program_cap();
drop trigger if exists registrar_program_cap on public.registrar_program;
create trigger registrar_program_cap before insert on public.registrar_program
    for each row execute function public.registrar_program_cap();
drop trigger if exists department_program_cap on public.department_program;
create trigger department_program_cap before insert on public.department_program
    for each row execute function public.department_program_cap();

do $mig$
declare
    d text;
begin
    d := pg_get_functiondef('public.set_account_stopped'::regproc);
    d := replace(d, 'null; /* db/134: no seat to check */', 'perform public._assert_seat_free(p_role, p_target);');
    if d not like '%_assert_seat_free%' then
        raise exception 'db/134 rollback: set_account_stopped was not patched, nothing was changed.';
    end if;
    execute d;

    d := pg_get_functiondef('public._provision_account'::regproc);
    d := replace(d, 'v_limit := null; /* db/134, was 10 */', 'v_limit := 10;');
    d := replace(d, 'v_limit := null; /* db/134, was 2 */',  'v_limit := 2;');
    d := replace(d, 'v_limit := null; /* db/134, was 1 */',  'v_limit := 1;');
    if d like '%db/134%' then
        raise exception 'db/134 rollback: _provision_account was not restored, nothing was changed.';
    end if;
    execute d;
end
$mig$;

commit;
