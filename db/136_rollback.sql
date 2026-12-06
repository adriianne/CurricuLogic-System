-- 136_rollback.sql
--
-- Removes db/136: the Backup page can no longer record its events and the nightly cleanup stops writing to the audit
-- log. Audit rows already written stay.

begin;

drop function if exists public.log_backup_event(text, jsonb);

do $mig$
declare
    d text;
begin
    d := pg_get_functiondef('public.cleanup_unused_data'::regproc);
    if d not like '%MAINTENANCE_CLEANUP%' then
        return;
    end if;
    d := replace(d,
        'if not p_dry_run then
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (null, ''system'', ''MAINTENANCE_CLEANUP'', ''database'', null,
            v_result || jsonb_build_object(''removed'',
                (select coalesce(sum(value::integer), 0) from jsonb_each_text(v_result))));
  end if;

  ', '');
    if d like '%MAINTENANCE_CLEANUP%' then
        raise exception 'db/136 rollback: cleanup_unused_data was not restored, nothing was changed.';
    end if;
    execute d;
end
$mig$;

commit;
