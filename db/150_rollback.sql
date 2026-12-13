-- 150_rollback.sql
-- Removes everything db/150 added. Credited subjects are deleted with it (their PASSED rows go, so those subjects count as not passed again).
-- Student types go back to nothing (the column is dropped). The audit_log rows stay.

begin;

drop trigger if exists academic_record_credit_guard on public.academic_record;
drop trigger if exists university_student_type_guard on public.university_student;

drop function if exists public.curriculum_student_count(integer);
drop function if exists public.dept_request_credit_revoke(integer, text);
drop function if exists public.suggest_credit_matches(uuid, text, text);
drop function if exists public.registrar_set_student_type(uuid, text, text, text);
drop function if exists public.registrar_revoke_credit(integer, text);
drop function if exists public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer);
drop function if exists public._credit_tell(integer, text, text, text, text);
drop function if exists public._credit_text(text, integer, integer);
drop function if exists public.university_student_type_guard();
drop function if exists public.academic_record_credit_guard();

delete from public.academic_record where record_source = 'credited';
alter table public.academic_record drop constraint if exists academic_record_source_values;
alter table public.academic_record drop column if exists credit_id;
alter table public.academic_record drop column if exists record_source;

drop table if exists public.student_type_log;
drop table if exists public.subject_equivalent;
drop table if exists public.subject_credit;

alter table public.university_student drop constraint if exists university_student_type_values;
alter table public.university_student drop constraint if exists university_student_previous_program_maxlen;
alter table public.university_student drop column if exists student_type;
alter table public.university_student drop column if exists previous_program;

commit;
