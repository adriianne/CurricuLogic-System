-- test_145.sql  -- the live check for db/145 (a reason must be written in words).
-- Run it as ONE statement batch. It first applies the db/145 patch INSIDE the batch (so it also works before db/145 is
-- applied), builds a throwaway college and programme, acts as the real signed-in Registrar, and ends by raising an
-- exception with the results, so NOTHING is saved. Expected: every line says "ok".

do $do$
declare
    v_name text; v_def text;
    v_old1 constant text := 'if char_length(v_reason) < 3 then';
    v_new1 constant text := 'if char_length(v_reason) < 3 or char_length(regexp_replace(v_reason, ''[^[:alpha:]]'', '''', ''g'')) < 3 then /* db/145: in words */';
    v_old2 constant text := 'Give a reason (at least 3 characters).';
    v_new2 constant text := 'Give a reason in words (at least 3 letters).';
begin
    foreach v_name in array array['registrar_set_program_active', 'registrar_set_college_active'] loop
        select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = v_name;
        if position('db/145: in words' in v_def) > 0 then continue; end if;
        if (length(v_def) - length(replace(v_def, v_old1, ''))) / length(v_old1) <> 1 then raise exception 'anchor 1 in %', v_name; end if;
        if (length(v_def) - length(replace(v_def, v_old2, ''))) / length(v_old2) <> 1 then raise exception 'anchor 2 in %', v_name; end if;
        execute replace(replace(v_def, v_old1, v_new1), v_old2, v_new2);
    end loop;
end
$do$;

do $t$
declare
    r text := '';
    v_reg uuid; v_col integer; v_a integer; v_j jsonb; v_txt text; v_n integer;
begin
    select user_id into v_reg from public.registrar_staff where is_approved order by created_at limit 1;
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    v_col := public.registrar_save_college('College of Zz Testing', null);
    v_a   := public.registrar_save_program('ZZA', 'Zz Test Programme A', v_col, null);

    -- programme: what is refused
    begin perform public.registrar_set_program_active(v_a, false, '123');       r := r || E'1 "123": ALLOWED (BAD)\n';      exception when others then r := r || E'1 ok: "123" is refused (' || sqlerrm || E')\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, '!!! ???');   r := r || E'2 "!!! ???": ALLOWED (BAD)\n';  exception when others then r := r || E'2 ok: symbols alone are refused\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, 'ab');        r := r || E'3 "ab": ALLOWED (BAD)\n';       exception when others then r := r || E'3 ok: two letters are refused\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, '1 2 3 a b'); r := r || E'4 "1 2 3 a b": ALLOWED (BAD)\n'; exception when others then r := r || E'4 ok: digits with only two letters are refused\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, '   ');       r := r || E'5 blanks: ALLOWED (BAD)\n';     exception when others then r := r || E'5 ok: blanks are refused\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, null);        r := r || E'6 null: ALLOWED (BAD)\n';       exception when others then r := r || E'6 ok: no reason is refused\n'; end;
    select count(*) into v_n from public.program where id = v_a and is_active;
    r := r || case when v_n = 1 then E'7 ok: after all those refusals the programme is still active\n' else E'7 FAILED\n' end;

    -- programme: what is accepted
    v_j := public.registrar_set_program_active(v_a, false, 'Test 12 of the new feature');
    r := r || case when (v_j->>'programmes_changed')::int = 1 then E'8 ok: a reason in words with digits is accepted\n' else E'8 FAILED\n' end;
    perform public.registrar_set_program_active(v_a, true, null);
    r := r || E'9 ok: switching on needs no reason\n';
    v_j := public.registrar_set_program_active(v_a, false, 'Ya, wala na');
    r := r || E'10 ok: a short reason with 8 letters is accepted\n';
    perform public.registrar_set_program_active(v_a, true, '');

    -- college
    begin perform public.registrar_set_college_active(v_col, false, '123');    r := r || E'11 college "123": ALLOWED (BAD)\n'; exception when others then r := r || E'11 ok: "123" is refused for a college too\n'; end;
    begin perform public.registrar_set_college_active(v_col, false, '--- 99'); r := r || E'12 college symbols: ALLOWED (BAD)\n'; exception when others then r := r || E'12 ok: symbols and digits are refused for a college\n'; end;
    v_j := public.registrar_set_college_active(v_col, false, 'Closing the college');
    r := r || case when (v_j->>'programmes_changed')::int = 1 then E'13 ok: a college reason in words is accepted\n' else E'13 FAILED\n' end;
    perform public.registrar_set_college_active(v_col, true, null);
    r := r || E'14 ok: the college switches on with no reason\n';

    -- the marker is there exactly once in each function (so running the migration twice does nothing)
    reset role;
    select count(*) into v_n from pg_proc p where p.proname in ('registrar_set_program_active', 'registrar_set_college_active')
        and (length(pg_get_functiondef(p.oid)) - length(replace(pg_get_functiondef(p.oid), 'db/145: in words', ''))) / length('db/145: in words') = 1;
    r := r || case when v_n = 2 then E'15 ok: both functions carry the db/145 marker exactly once\n' else E'15 FAILED: ' || v_n || E'\n' end;

    raise exception E'\nTEST 145 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
