-- 140_rollback.sql  -- undoes db/140_login_by_super_admin_id.sql
-- After this, the Super Admin signs in by e-mail only again. (Run the sign-in function's previous version too, if it was
-- redeployed with the SUP- shape: it would then just return the generic failure for a SUP- ID.)

do $mig$
declare
    d text;
    s int;
    e int;
begin
    d := pg_get_functiondef('public.resolve_login_identifier'::regproc);
    s := position('-- db/140: Super Admin ID' in d);
    if s > 0 then
        e := position('end if;' in substr(d, s)) + s - 1 + length('end if;');
        d := substr(d, 1, s - 1) || ltrim(substr(d, e + 1), E' \n\r\t');
        execute d;
    end if;
end
$mig$;
