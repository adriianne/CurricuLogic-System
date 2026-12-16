-- 168_registrar_year_level.sql
--
-- STATUS: APPLIED to the live database on 17 Dec 2026 (the owner said yes). Tried on a laptop first (run_local 168 --with=150,151,163,165,167: 5 of 5 ok).
--
-- WHY
--   The Registrar may set a student's year level too, like the Dean (asked 17 Dec 2026).
--
-- WHAT
--   _year_staff(student)     the Dean or the Registrar of the student's programme, or an error
--   dean_year_level and dean_set_year_level (db/167) now use it; the audit log and the student's notice say who did it. Names are unchanged.
--
-- Roll back with db/168_rollback.sql.

begin;

create or replace function public._year_staff(p_student uuid)
returns public.university_student
language plpgsql stable security definer set search_path to 'public', 'pg_temp'
as $function$
declare v public.university_student%rowtype;
begin
    if auth.uid() is null or public.credit_role() is null then
        raise exception 'Only the Dean or the Registrar can change a year level.' using errcode = '42501';
    end if;
    select * into v from public.university_student where id = p_student;
    if not found or public.credit_role(p_student) is null then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    return v;
end;
$function$;
revoke all on function public._year_staff(uuid) from public, anon, authenticated;

do $patch$
declare fn record; d text; before text;
begin
    for fn in select oid, proname from pg_proc where pronamespace = 'public'::regnamespace and proname in ('dean_year_level', 'dean_set_year_level') loop
        d := pg_get_functiondef(fn.oid);
        before := d;
        d := replace(d, 'public._dean_student(p_student)', 'public._year_staff(p_student)');
        d := replace(d, 'auth.uid(), ''department_staff'', ''SET_YEAR_LEVEL''', 'auth.uid(), public.credit_role(p_student), ''SET_YEAR_LEVEL''');
        d := replace(d, '''The Dean set your year level to ''', 'case when public.credit_role(p_student) = ''registrar_staff'' then ''The Registrar'' else ''The Dean'' end || '' set your year level to ''');
        if d = before or position('_year_staff' in d) = 0 then
            raise exception 'db/168: % does not look as expected; nothing changed', fn.proname;
        end if;
        execute d;
    end loop;
end
$patch$;

commit;
