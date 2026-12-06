-- 134_no_staff_account_capacity.sql
--
-- STATUS: APPLIED to the live database on 6 Dec 2026 (after a backup).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026): the number of staff accounts must not be written into the code.
--   A programme was limited to 10 faculty, 2 registrar and 1 Department account (db/030, db/107, db/110,
--   db/114, db/130). A school that hires more people could not add them.
--
-- WHAT THIS CHANGES
--   1. The three capacity triggers on the programme link tables are removed, with their functions.
--   2. Restoring a stopped account no longer asks for a free seat (_assert_seat_free is removed).
--   3. Account creation (_provision_account) no longer limits any role.
--   Both long functions are patched in place from their live definitions, and each patch is checked, so a
--   change that did not take stops the migration and nothing is changed.
--
-- NOTHING IS DELETED OR CHANGED IN THE DATA. The college rule (faculty and Department cover one college) stays.
--
-- TO UNDO: db/134_rollback.sql.

begin;

-- ── 1. no restore check ─────────────────────────────────────────────────────
do $mig$
declare
    d text;
begin
    d := pg_get_functiondef('public.set_account_stopped'::regproc);
    d := replace(d, 'perform public._assert_seat_free(p_role, p_target);', 'null; /* db/134: no seat to check */');
    if d like '%_assert_seat_free%' or d not like '%db/134: no seat to check%' then
        raise exception 'db/134: the seat check in set_account_stopped was not found, nothing was changed.';
    end if;
    execute d;
end
$mig$;

-- ── 2. no limit at account creation ─────────────────────────────────────────
-- A null v_limit is already the "no limit" case: the check reads "if v_limit is not null and ...".
do $mig$
declare
    d text;
begin
    d := pg_get_functiondef('public._provision_account'::regproc);
    d := replace(d, 'v_limit := 10;', 'v_limit := null; /* db/134, was 10 */');
    d := replace(d, 'v_limit := 2;',  'v_limit := null; /* db/134, was 2 */');
    d := replace(d, 'v_limit := 1;',  'v_limit := null; /* db/134, was 1 */');
    if d ~ 'v_limit := [0-9]'
       or d not like '%db/134, was 10%' or d not like '%db/134, was 2 %' or d not like '%db/134, was 1 %'
       or d not like '%v_limit is not null and v_count >= v_limit%' then
        raise exception 'db/134: the three limits in _provision_account were not found, nothing was changed.';
    end if;
    execute d;
end
$mig$;

-- ── 3. no limit when programmes are assigned ────────────────────────────────
drop trigger if exists faculty_program_cap    on public.faculty_program;
drop trigger if exists registrar_program_cap  on public.registrar_program;
drop trigger if exists department_program_cap on public.department_program;

drop function if exists public.faculty_program_cap();
drop function if exists public.registrar_program_cap();
drop function if exists public.department_program_cap();
drop function if exists public._assert_seat_free(text, uuid);

commit;

-- CHECK AFTERWARDS (each should return no rows)
--   select tgname from pg_trigger where tgname like '%\_program\_cap';
--   select proname from pg_proc where proname in ('_assert_seat_free', 'faculty_program_cap', 'registrar_program_cap', 'department_program_cap');
