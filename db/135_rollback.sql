-- 135_rollback.sql
--
-- Removes force unlock (db/135). THE UNLOCK ROWS ARE DELETED with the table; their audit log entries stay.

begin;

drop function if exists public.grant_prerequisite_override(uuid, integer, text);
drop function if exists public.revoke_prerequisite_override(integer, text);
drop table if exists public.prerequisite_override;

create or replace function public._backup_table_list()
returns text[]
language sql
immutable
as $$
    select array[
        'program', 'department_staff', 'faculty_staff', 'registrar_staff', 'system_administrator',
        'prospectus', 'subject', 'prerequisite', 'elective_group', 'elective_group_member',
        'university_student', 'subject_offering', 'academic_record', 'grade_file', 'grade_file_row',
        'request', 'request_item', 'request_review', 'form_print', 'notification',
        'student_preference', 'advisee_assignment', 'department_program', 'faculty_program', 'registrar_program',
        'expected_student', 'bulk_upload_history', 'system_config', 'student_id_counter',
        'audit_log', 'account_stop_log', 'maintenance_log'
    ]::text[];
$$;

revoke all on function public._backup_table_list() from public, anon, authenticated, service_role;

commit;
