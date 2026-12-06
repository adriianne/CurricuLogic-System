-- 137_rollback.sql
--
-- Gives programmes and off-semester sections back to the Administrator (db/137). Programmes and Registrar assignments
-- made meanwhile stay; the college LIST is removed (program.college keeps the names).

begin;

drop function if exists public.registrar_save_program(text, text, integer, integer);
drop function if exists public.registrar_save_college(text, integer);
drop trigger if exists registrar_office_link on public.registrar_staff;
drop function if exists public.registrar_office_link();
drop function if exists public._is_active_registrar();
drop table if exists public.college;

create policy "admin creates programs" on public.program for insert to authenticated with check (is_system_admin());
create policy "admin updates programs" on public.program for update to authenticated using (is_system_admin()) with check (is_system_admin());

do $mig$
declare
    fn text;
    d  text;
begin
    d := pg_get_functiondef('public._provision_account'::regproc);
    d := replace(d, 'if v_role in (''student'', ''faculty'', ''department'') or (v_role = ''registrar'' and v_prog_code <> '''') then',
                    'if v_role in (''student'', ''faculty'', ''registrar'', ''department'') then');
    execute d;
    foreach fn in array array['public.add_offsem_section', 'public.remove_offsem_section'] loop
        d := pg_get_functiondef(fn::regproc);
        d := replace(d, 'v_admin := false; /* db/137: Department only */', 'v_admin := public.is_system_admin();');
        d := replace(d, 'Only a Department Staff of this programme', 'Only the System administrator or a Department Staff of this programme');
        execute d;
    end loop;
end
$mig$;

create or replace function public._backup_table_list()
returns text[]
language sql
immutable
as $$
    select array[
        'program', 'department_staff', 'faculty_staff', 'registrar_staff', 'system_administrator',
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
