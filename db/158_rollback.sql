-- Undoes 158_section_override.sql. The allowances recorded so far are lost (the audit log keeps them).
begin;
drop function if exists public.grant_section_override(uuid, integer, text, text);
drop function if exists public.revoke_section_override(integer);
drop table if exists public.section_override;
do $mig$
declare v_def text;
begin
    select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is not null then execute replace(v_def, ' ''section_override'',', ''); end if;
end
$mig$;
commit;
