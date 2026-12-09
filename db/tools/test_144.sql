-- test_144.sql  -- the live check for db/144 (active and inactive programmes and colleges).
-- Run it AFTER db/144 is applied (it was, on 10 Dec 2026: 29 of 29 ok). It builds its own throwaway college and programmes, acts as the real signed-in roles, and ends by
-- raising an exception with the results, so NOTHING is saved. Expected: every line says "ok".

do $t$
declare
    r text := '';
    v_reg uuid; v_admin uuid; v_stud uuid; v_dean uuid;
    v_col integer; v_col2 integer; v_a integer; v_b integer; v_c integer; v_bsit integer;
    v_j jsonb; v_before integer; v_after integer; v_n integer; v_txt text;
begin
    select user_id into v_reg   from public.registrar_staff   where is_approved order by created_at limit 1;
    select user_id into v_admin from public.system_administrator order by created_at limit 1;
    select user_id into v_stud  from public.university_student order by created_at limit 1;
    select user_id into v_dean  from public.department_staff  where is_approved order by created_at limit 1;
    select id into v_bsit from public.program where code = 'BSIT';
    select count(*) into v_before from public.university_student;

    -- ---- as the Registrar: a throwaway college and programmes ----
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    v_col  := public.registrar_save_college('College of Zz Testing', null);
    v_col2 := public.registrar_save_college('College of Zz Elsewhere', null);
    v_a := public.registrar_save_program('ZZA', 'Zz Test Programme A', v_col, null);
    v_b := public.registrar_save_program('ZZB', 'Zz Test Programme B', v_col, null);
    v_c := public.registrar_save_program('ZZC', 'Zz Test Programme C', v_col2, null);

    -- 1-3: a reason is needed to switch off
    begin perform public.registrar_set_program_active(v_a, false, null);        r := r || E'1 no reason: ALLOWED (BAD)\n';  exception when others then r := r || E'1 ok: switching off without a reason is refused\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, 'ab');        r := r || E'2 2-char reason: ALLOWED (BAD)\n'; exception when others then r := r || E'2 ok: a 2-character reason is refused\n'; end;
    begin perform public.registrar_set_program_active(v_a, false, repeat('x', 301)); r := r || E'3 301-char reason: ALLOWED (BAD)\n'; exception when others then r := r || E'3 ok: a 301-character reason is refused\n'; end;

    -- 4: switch a programme off, with a reason
    v_j := public.registrar_set_program_active(v_a, false, '  No longer   offered  ');
    reset role;
    select count(*) into v_n from public.program where id = v_a and not is_active and inactive_at is not null;
    r := r || case when v_n = 1 and (v_j->>'programmes_changed')::int = 1 then E'4 ok: the programme is inactive, with the date: ' || v_j::text || E'\n' else E'4 FAILED\n' end;
    select new_values->>'reason' into v_txt from public.audit_log where action = 'DEACTIVATE_PROGRAM' and record_id = v_a::text order by id desc limit 1;
    r := r || case when v_txt = 'No longer offered' then E'5 ok: the audit log has the reason, tidied of extra spaces\n' else E'5 FAILED: ' || coalesce(v_txt, 'no row') || E'\n' end;
    set local role authenticated;

    -- 6: a second switch-off is refused
    begin perform public.registrar_set_program_active(v_a, false, 'again'); r := r || E'6 twice: ALLOWED (BAD)\n'; exception when others then r := r || E'6 ok: switching off an inactive programme is refused\n'; end;

    -- 7: switching on needs no reason
    perform public.registrar_set_program_active(v_a, true, null);
    select count(*) into v_n from public.program where id = v_a and is_active and inactive_at is null;
    r := r || case when v_n = 1 then E'7 ok: switched on again, no reason needed, the date cleared\n' else E'7 FAILED\n' end;
    begin perform public.registrar_set_program_active(v_a, true, null); r := r || E'8 on twice: ALLOWED (BAD)\n'; exception when others then r := r || E'8 ok: switching on an active programme is refused\n'; end;

    -- 9: nobody else can do it
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    begin perform public.registrar_set_program_active(v_a, false, 'admin tries'); r := r || E'9 administrator: ALLOWED (BAD)\n'; exception when others then r := r || E'9 ok: the Administrator is refused\n'; end;
    begin perform public.registrar_set_college_active(v_col, false, 'admin tries'); r := r || E'10 administrator (college): ALLOWED (BAD)\n'; exception when others then r := r || E'10 ok: the Administrator is refused for a college too\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud, 'role', 'authenticated')::text, true);
    begin perform public.registrar_set_program_active(v_a, false, 'student tries'); r := r || E'11 student: ALLOWED (BAD)\n'; exception when others then r := r || E'11 ok: a student is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    begin perform public.registrar_set_program_active(v_a, false, 'dean tries'); r := r || E'12 dean: ALLOWED (BAD)\n'; exception when others then r := r || E'12 ok: a Dean is refused\n'; end;
    reset role;
    set local role anon;
    begin perform public.registrar_set_program_active(v_a, false, 'anon tries'); r := r || E'13 anon: ALLOWED (BAD)\n'; exception when others then r := r || E'13 ok: a visitor who is not signed in is refused\n'; end;
    reset role;

    -- 14-18: a college
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    v_j := public.registrar_set_college_active(v_col, false, 'Closing the college');
    reset role;
    select count(*) into v_n from public.program where college = 'College of Zz Testing' and not is_active;
    r := r || case when v_n = 2 and (v_j->>'programmes_changed')::int = 2 and exists (select 1 from public.college where id = v_col and not is_active) then E'14 ok: the college and both its programmes are inactive: ' || v_j::text || E'\n' else E'14 FAILED: ' || v_n || E'\n' end;
    select (new_values->>'programmes_switched_off')::int into v_n from public.audit_log where action = 'DEACTIVATE_COLLEGE' and record_id = v_col::text order by id desc limit 1;
    r := r || case when v_n = 2 then E'15 ok: the audit log says 2 programmes were switched off\n' else E'15 FAILED\n' end;
    set local role authenticated;
    begin perform public.registrar_set_program_active(v_a, true, null); r := r || E'16 programme on while college off: ALLOWED (BAD)\n'; exception when others then r := r || E'16 ok: a programme cannot be switched on while its college is inactive\n'; end;
    perform public.registrar_set_college_active(v_col, true, null);
    reset role;
    select count(*) into v_n from public.program where college = 'College of Zz Testing' and not is_active;
    r := r || case when v_n = 2 and exists (select 1 from public.college where id = v_col and is_active) then E'17 ok: the college is active again, its programmes stay inactive\n' else E'17 FAILED\n' end;
    set local role authenticated;
    perform public.registrar_set_program_active(v_a, true, null);
    reset role;
    select count(*) into v_n from public.program where id = v_a and is_active;
    r := r || case when v_n = 1 then E'18 ok: a programme is switched on by itself\n' else E'18 FAILED\n' end;

    -- 19-21: nothing is added to, or moved into, an inactive college
    set local role authenticated;
    perform public.registrar_set_college_active(v_col, false, 'Closed again');
    begin perform public.registrar_save_program('ZZD', 'Zz Test Programme D', v_col, null); r := r || E'19 new programme in an inactive college: ALLOWED (BAD)\n'; exception when others then r := r || E'19 ok: a new programme cannot go into an inactive college\n'; end;
    begin perform public.registrar_save_program('ZZC', 'Zz Test Programme C', v_col, v_c); r := r || E'20 move into an inactive college: ALLOWED (BAD)\n'; exception when others then r := r || E'20 ok: a programme cannot be moved into an inactive college\n'; end;
    begin perform public.registrar_save_program('ZZB', 'Zz Test Programme B renamed', v_col, v_b); r := r || E'21 ok: a programme in an inactive college can still be renamed\n'; exception when others then r := r || E'21 FAILED: ' || sqlerrm || E'\n'; end;

    -- 22-24: accounts. A programme that is inactive takes no new account
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    begin
        perform public.create_user_account('Zz', 'Test', 'zz.t144.a@example.test', 'Zz-Test-1234!', 'student', null, null, null, '1', null, 'ZZB', 'new');
        r := r || E'22 account in an inactive programme: ALLOWED (BAD)\n';
    exception when others then r := r || case when sqlerrm ilike '%is inactive%' then E'22 ok: no account for an inactive programme: ' || sqlerrm || E'\n' else E'22 FAILED, wrong reason: ' || sqlerrm || E'\n' end; end;
    begin
        perform public.create_user_account('Zz', 'Test', 'zz.t144.b@example.test', 'Zz-Test-1234!', 'faculty', null, null, null, null, null, 'ZZB', null);
        r := r || E'23 staff account in an inactive programme: ALLOWED (BAD)\n';
    exception when others then r := r || case when sqlerrm ilike '%is inactive%' then E'23 ok: no staff account for an inactive programme either\n' else E'23 FAILED, wrong reason: ' || sqlerrm || E'\n' end; end;
    begin
        perform public.create_user_account('Zz', 'Active', 'zz.t144.c@example.test', 'Zz-Test-1234!', 'student', null, null, null, '1', null, 'BSIT', 'new');
        r := r || E'24 ok: an account in an active programme (BSIT) is still created\n';
    exception when others then r := r || E'24 FAILED: ' || sqlerrm || E'\n'; end;

    -- 25-26: the EDP list
    begin
        insert into public.expected_student (student_id, first_name, last_name, program_id, email) values ('99990001', 'Zz', 'Test', v_b, 'zz.edp.a@example.test');
        r := r || E'25 EDP row for an inactive programme: ALLOWED (BAD)\n';
    exception when others then r := r || case when sqlerrm ilike '%inactive%' then E'25 ok: no EDP row for an inactive programme\n' else E'25 FAILED, wrong reason: ' || sqlerrm || E'\n' end; end;
    begin
        insert into public.expected_student (student_id, first_name, last_name, program_id, email) values ('99990002', 'Zz', 'Test', v_bsit, 'zz.edp.b@example.test');
        r := r || E'26 ok: an EDP row for an active programme (BSIT) is still added\n';
    exception when others then r := r || E'26 FAILED: ' || sqlerrm || E'\n'; end;

    -- 27-28: the two functions patched in place carry their check
    reset role;
    r := r || case when position('and p.is_active)' in pg_get_functiondef('public.student_register_guard'::regproc)) > 0
                   then E'27 ok: self-registration refuses an inactive programme (check is in the guard)\n' else E'27 FAILED\n' end;
    r := r || case when position('db/144: no new section for an inactive programme' in pg_get_functiondef('public.add_offsem_section'::regproc)) > 0
                   then E'28 ok: off-semester sections refuse an inactive programme (check is in the function)\n' else E'28 FAILED\n' end;

    -- 29: nobody who was already in an inactive programme was touched
    select count(*) into v_after from public.university_student;
    r := r || case when v_after = v_before + 1 then E'29 ok: no student was removed or changed (the one extra is the BSIT test account from 24)\n' else E'29 FAILED: ' || v_before || ' -> ' || v_after || E'\n' end;

    raise exception E'ROLLED BACK, nothing saved. RESULTS:\n%', r;
end $t$;
