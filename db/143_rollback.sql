-- 143_rollback.sql  -- undoes db/143_programme_name_once.sql
-- After this a programme name can be used twice again. (The college message wording is left as it is: it is only text.)

drop index if exists public.program_name_once;

do $mig$
declare
    d text;
    s int;
    e int;
begin
    d := pg_get_functiondef('public.registrar_save_program'::regproc);
    s := position('-- db/143: a programme name is used once' in d);
    if s > 0 then
        e := position('end if;' in substr(d, s)) + s - 1 + length('end if;');
        d := substr(d, 1, s - 1) || ltrim(substr(d, e + 1), E' \n\r\t');
        execute d;
    end if;
end
$mig$;
