-- 159_rollback.sql -- undoes db/159_late_enrolment.sql. The allowances and the open/closed history are lost.
begin;
do $mig$
declare
    v_def text;
begin
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then return; end if;
    execute replace(v_def, ' ''enrolment_status'', ''late_enrolment'',', '');
end
$mig$;
drop function if exists public.registrar_set_enrolment(boolean);
drop function if exists public.grant_late_enrolment(uuid, text);
drop function if exists public.revoke_late_enrolment(integer);
drop table if exists public.late_enrolment;
drop table if exists public.enrolment_status;
commit;
