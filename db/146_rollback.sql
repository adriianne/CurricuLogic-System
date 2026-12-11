-- 146_rollback.sql
-- Removes the student wishlist (db/146): the three functions, the table (and its rows), and takes the table out of the backup list.

begin;

drop function if exists public.dept_notify_wish_section(integer);
drop function if exists public.dept_decide_wishes(integer[], boolean, text);
drop function if exists public.dept_record_wish(text, integer, text, date);
drop table if exists public.student_wish;

do $mig$
declare
    v_def text;
    v_new constant text := '''prerequisite_override'', ''student_wish'', ''grade_file''';
    v_old constant text := '''prerequisite_override'', ''grade_file''';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is not null and position('''student_wish''' in v_def) > 0 then
        execute replace(v_def, v_new, v_old);
    end if;
end
$mig$;

revoke all on function public._backup_table_list() from public, anon, authenticated, service_role;

commit;
