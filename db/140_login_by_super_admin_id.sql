-- 140_login_by_super_admin_id.sql
--
-- STATUS: APPLIED to the live database on 7 Dec 2026 (the owner asked for "ID accept"), together with sign-in version 5. Checked: SUP-001 resolves to the Super Admin; SYS- IDs, students and staff unchanged; only the service role may call it.
--
-- WHY
--   The Super Admin (db/139) has an ID, SUP-001, but the sign-in lookup only knew uc-... (students) and EMP-... (staff), so the
--   ID was refused. The owner asked for it to work.
--
-- WHAT THIS CHANGES
--   resolve_login_identifier (called only by the sign-in Edge Function, with the service role) now also turns SUP-<3 to 12 letters or
--   digits> into the Super Admin's e-mail. Nothing else about it changes.
--
-- WHAT IT DOES NOT CHANGE
--   Administrators (SYS-...) are still reachable by e-mail only, as before. The lookup is not callable by the browser (service role
--   and owner only), so an ID still never reveals an e-mail to anyone. An unknown SUP- ID gets the same generic failure as any wrong
--   password.
--
-- TO UNDO: db/140_rollback.sql

do $mig$
declare
    d text;
    marker constant text := 'db/140: Super Admin ID';
    anchor constant text := '-- Not a recognised shape.';
begin
    d := pg_get_functiondef('public.resolve_login_identifier'::regproc);
    if d like '%' || marker || '%' then
        return;
    end if;
    if position(anchor in d) = 0 then
        raise exception 'db/140: the end of resolve_login_identifier was not found, nothing was changed.';
    end if;
    d := replace(d, anchor,
        '-- ' || marker || ': SUP-001 (the researchers'' Super Admin). Administrators stay e-mail only.
    if cleaned ~ ''^SUP-[A-Z0-9]{3,12}$'' then
        select email into found from super_administrator
        where upper(employee_id) = cleaned limit 1;
        return found;
    end if;

    ' || anchor);
    execute d;
end
$mig$;

-- Nobody but the service role may call it (unchanged, restated so a re-run cannot widen it).
revoke all on function public.resolve_login_identifier(text) from public, anon, authenticated;
grant execute on function public.resolve_login_identifier(text) to service_role;
