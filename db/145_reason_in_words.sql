-- 145_reason_in_words.sql
--
-- STATUS: APPLIED to the live database on 10 Dec 2026 (the owner said "apply db/145 first"). Checked with db/tools/test_145.sql on 10 Dec 2026: 15 of 15 ok (rolled back).
--
-- WHY
--   Live check of db/144 (10 Dec 2026): making a programme inactive with the reason "123" was accepted. The rule only
--   counted characters (3 to 300). A reason is read later in System logs, so it has to be written in words.
--
-- WHAT THIS CHANGES
--   registrar_set_program_active and registrar_set_college_active (db/144): switching OFF now needs a reason with at least
--   3 letters ("123", "!!!" and "a 1 2" are refused). Switching ON still needs no reason. The length limits (3 to 300)
--   stay. Reasons already saved are not touched.
--   The two functions are patched in place from their live definitions (the same way db/144 patched the others), each
--   anchor must appear exactly once, and the migration can be run twice: a function that carries the marker is skipped.
--
-- TO UNDO: db/145_rollback.sql.

begin;

do $do$
declare
    v_name text;
    v_def  text;
    v_old1 constant text := 'if char_length(v_reason) < 3 then';
    v_new1 constant text := 'if char_length(v_reason) < 3 or char_length(regexp_replace(v_reason, ''[^[:alpha:]]'', '''', ''g'')) < 3 then /* db/145: in words */';
    v_old2 constant text := 'Give a reason (at least 3 characters).';
    v_new2 constant text := 'Give a reason in words (at least 3 letters).';
begin
    foreach v_name in array array['registrar_set_program_active', 'registrar_set_college_active'] loop
        select pg_get_functiondef(p.oid) into v_def
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = v_name;
        if v_def is null then raise exception 'db/145: % not found', v_name; end if;
        if position('db/145: in words' in v_def) > 0 then continue; end if;   -- already patched
        if (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1) <> 1 then
            raise exception 'db/145: anchor 1 is not found exactly once in %', v_name;
        end if;
        if (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2) <> 1 then
            raise exception 'db/145: anchor 2 is not found exactly once in %', v_name;
        end if;
        execute replace(replace(v_def, v_old1, v_new1), v_old2, v_new2);
    end loop;
end
$do$;

-- create or replace keeps the grants, but say them again so nothing is left open.
revoke all on function public.registrar_set_program_active(integer, boolean, text) from public, anon;
revoke all on function public.registrar_set_college_active(integer, boolean, text) from public, anon;
grant execute on function public.registrar_set_program_active(integer, boolean, text) to authenticated;
grant execute on function public.registrar_set_college_active(integer, boolean, text) to authenticated;

commit;
