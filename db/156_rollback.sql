-- Undoes db/156_clash_override.sql. The rows of clash_override are lost: take a backup first if any were made.
begin;
drop function if exists public.grant_clash_override(uuid, integer, text, integer, text, text);
drop function if exists public.revoke_clash_override(integer, text);
do $mig$
declare v_def text;
begin
    select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = '_backup_table_list';
    if v_def is null then return; end if;
    execute replace(v_def, ', ''clash_override''', '');
end
$mig$;
drop table if exists public.clash_override;
commit;
