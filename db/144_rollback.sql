-- 144_rollback.sql  -- undoes db/144_programme_college_active.sql
-- After this nothing can be marked inactive any more, and anything that was inactive is simply a normal programme or college again.
-- The audit rows (DEACTIVATE_*, REACTIVATE_*) are kept.

begin;

drop trigger if exists expected_student_active_programme on public.expected_student;
drop function if exists public.expected_student_active_programme();
drop function if exists public.registrar_set_program_active(integer, boolean, text);
drop function if exists public.registrar_set_college_active(integer, boolean, text);

do $mig$
declare
    d text;
    s integer;
    e integer;
begin
    -- registrar_save_program: take the inactive-college check out again
    d := pg_get_functiondef('public.registrar_save_program'::regproc);
    s := position('-- db/144: nothing is added to an inactive college.' in d);
    if s > 0 then
        e := position('-- db/143: a programme name is used once.' in substr(d, s)) + s - 1;
        d := substr(d, 1, s - 1) || substr(d, e);
        execute d;
    end if;

    -- _provision_account
    d := pg_get_functiondef('public._provision_account'::regproc);
    s := position(E'\n        -- db/144: nothing new is added to an inactive programme.' in d);
    if s > 0 then
        e := position('end if;' in substr(d, s)) + s - 1 + length('end if;');
        d := substr(d, 1, s - 1) || substr(d, e);
        execute d;
    end if;

    -- student_register_guard
    d := pg_get_functiondef('public.student_register_guard'::regproc);
    if position('where p.id = new.program_id and p.is_active)' in d) > 0 then
        execute replace(d, 'where p.id = new.program_id and p.is_active)', 'where p.id = new.program_id)');
    end if;

    -- add_offsem_section
    d := pg_get_functiondef('public.add_offsem_section'::regproc);
    s := position(E'\n    -- db/144: no new section for an inactive programme.' in d);
    if s > 0 then
        e := position('end if;' in substr(d, s)) + s - 1 + length('end if;');
        d := substr(d, 1, s - 1) || substr(d, e);
        execute d;
    end if;
end
$mig$;

alter table public.program drop column if exists inactive_at;
alter table public.program drop column if exists is_active;
alter table public.college drop column if exists inactive_at;
alter table public.college drop column if exists is_active;

commit;
