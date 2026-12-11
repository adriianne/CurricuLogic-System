-- 147_rollback.sql
-- Removes the overload request (db/147): the three functions, the two columns on request, the table (and its rows), and the backup entry.

begin;

drop function if exists public.dept_decide_overload(integer, boolean, integer, text);
drop function if exists public.student_cancel_overload(integer);
drop function if exists public.student_request_overload(integer[], text);

alter table public.request drop column if exists overload_request_id;
alter table public.request drop column if exists overload_units;
drop table if exists public.overload_request;

do $mig$
declare
    v_def text;
    v_new constant text := '''student_wish'', ''overload_request'', ''grade_file''';
    v_old constant text := '''student_wish'', ''grade_file''';
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is not null and position('''overload_request''' in v_def) > 0 then
        execute replace(v_def, v_new, v_old);
    end if;
end
$mig$;

revoke all on function public._backup_table_list() from public, anon, authenticated, service_role;

commit;
