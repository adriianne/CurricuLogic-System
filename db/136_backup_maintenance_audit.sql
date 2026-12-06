-- 136_backup_maintenance_audit.sql
--
-- STATUS: APPLIED to the live database on 6 Dec 2026 (after a backup).
--
-- WHY
--   Panel revision (defense, 27 Nov 2026): backup and maintenance must be in the audit log, with the date and the
--   other details. A backup left only "started" and "report exported" rows; a failed one left no reason, a file check
--   left nothing, and the nightly cleanup wrote to its own table (maintenance_log) only.
--
-- WHAT THIS ADDS
--   1. log_backup_event(event, details): how the Backup page records BACKUP_COMPLETED, BACKUP_FAILED and
--      BACKUP_CHECKED. System administrator only; only the listed details are kept.
--   2. Every REAL run of the nightly cleanup adds one audit row, MAINTENANCE_CLEANUP, with what it removed. A dry run
--      adds nothing. cleanup_unused_data is patched in place from its live definition and the patch is checked.
--
--   Never stored: anything from inside a backup file. A checksum, a file name and counts only.
--
-- TO UNDO: db/136_rollback.sql (the audit rows already written stay: they are history).

begin;

create or replace function public.log_backup_event(p_event text, p_details jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_action text;
    v_in     jsonb := coalesce(p_details, '{}'::jsonb);
    v_out    jsonb;
begin
    if auth.uid() is null or not public.is_system_admin() then
        raise exception 'Only a System administrator can record a backup event.' using errcode = '42501';
    end if;
    v_action := case p_event
        when 'completed' then 'BACKUP_COMPLETED'
        when 'failed'    then 'BACKUP_FAILED'
        when 'checked'   then 'BACKUP_CHECKED'
    end;
    if v_action is null or jsonb_typeof(v_in) <> 'object' then
        raise exception 'Unknown backup event.' using errcode = '22023';
    end if;

    v_out := jsonb_strip_nulls(jsonb_build_object(
        'file_name', left(v_in ->> 'file_name', 120),
        'rows',      case when v_in ->> 'rows'   ~ '^[0-9]{1,12}$' then (v_in ->> 'rows')::bigint end,
        'tables',    case when v_in ->> 'tables' ~ '^[0-9]{1,4}$'  then (v_in ->> 'tables')::integer end,
        'bytes',     case when v_in ->> 'bytes'  ~ '^[0-9]{1,12}$' then (v_in ->> 'bytes')::bigint end,
        'checksum',  left(v_in ->> 'checksum', 64),
        'result',    left(v_in ->> 'result', 20),
        'reason',    left(v_in ->> 'reason', 300),
        'made_at',   left(v_in ->> 'made_at', 40)
    ));

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'system_administrator', v_action, 'database', null, v_out);
end;
$function$;

revoke all on function public.log_backup_event(text, jsonb) from public, anon;
grant execute on function public.log_backup_event(text, jsonb) to authenticated;

-- the nightly cleanup says what it did in the audit log too
do $mig$
declare
    d text;
    old_line constant text := 'return v_result || jsonb_build_object(''dry_run'', p_dry_run);';
begin
    d := pg_get_functiondef('public.cleanup_unused_data'::regproc);
    if d like '%MAINTENANCE_CLEANUP%' then
        return;
    end if;
    d := replace(d, old_line,
        'if not p_dry_run then
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (null, ''system'', ''MAINTENANCE_CLEANUP'', ''database'', null,
            v_result || jsonb_build_object(''removed'',
                (select coalesce(sum(value::integer), 0) from jsonb_each_text(v_result))));
  end if;

  ' || old_line);
    if d not like '%MAINTENANCE_CLEANUP%' then
        raise exception 'db/136: the end of cleanup_unused_data was not found, nothing was changed.';
    end if;
    execute d;
end
$mig$;

commit;

-- CHECK AFTERWARDS: the next nightly run (03:00 Manila) adds one row:
--   select created_at, new_values from public.audit_log where action = 'MAINTENANCE_CLEANUP' order by id desc limit 3;
