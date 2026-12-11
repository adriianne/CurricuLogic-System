-- 145_rollback.sql
-- Puts registrar_set_program_active and registrar_set_college_active back to the db/144 rule (3 to 300 characters of any kind).

begin;

do $do$
declare
    v_name text;
    v_def  text;
    v_new1 constant text := 'if char_length(v_reason) < 3 or char_length(regexp_replace(v_reason, ''[^[:alpha:]]'', '''', ''g'')) < 3 then /* db/145: in words */';
    v_old1 constant text := 'if char_length(v_reason) < 3 then';
    v_new2 constant text := 'Give a reason in words (at least 3 letters).';
    v_old2 constant text := 'Give a reason (at least 3 characters).';
begin
    foreach v_name in array array['registrar_set_program_active', 'registrar_set_college_active'] loop
        select pg_get_functiondef(p.oid) into v_def
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = v_name;
        if v_def is null then raise exception 'db/145 rollback: % not found', v_name; end if;
        if position('db/145: in words' in v_def) = 0 then continue; end if;   -- not patched
        execute replace(replace(v_def, v_new1, v_old1), v_new2, v_old2);
    end loop;
end
$do$;

commit;
