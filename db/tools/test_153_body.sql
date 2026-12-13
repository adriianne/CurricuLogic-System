do $t$
declare
    r text := '';
    v_adm uuid := '00000000-0000-0000-0000-0000000000d1';
    v_reg uuid := '00000000-0000-0000-0000-0000000000a1';
    v_dean uuid := '00000000-0000-0000-0000-0000000000b1';
    v_old uuid := '00000000-0000-0000-0000-0000000000c1';
    v_n integer; v_txt text; v_prev text; v_id uuid;
begin
    -- 24000003 and 24000004 are fresh accounts (no grade rows); 24000001 is the older test student
    insert into public.academic_record (student_id, subject_id, grade, grade_points, status, taken_year, taken_term)
        select id, (select id from public.subject where code = 'CS 101'), '2.00', 2.00, 'PASSED', 2025, 1 from public.university_student where student_id = '24000001';

    perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.set_student_background('24000003', 'transferee', null);
    perform public.set_student_background('24000004', 'shiftee', 'BS Information Systems');
    reset role;
    select student_type, previous_program into v_txt, v_prev from public.university_student where student_id = '24000003';
    r := r || case when v_txt = 'transferee' and v_prev is null then E'1 ok: a fresh account is set to transferee\n' else E'1 FAILED: ' || coalesce(v_txt, '?') || E'\n' end;
    select student_type, previous_program into v_txt, v_prev from public.university_student where student_id = '24000004';
    r := r || case when v_txt = 'shiftee' and v_prev = 'BS Information Systems' then E'2 ok: a shiftee carries the programme they came from\n' else E'2 FAILED: ' || coalesce(v_txt, '?') || E'\n' end;
    select count(*) into v_n from public.student_type_log where new_type in ('transferee', 'shiftee') and reason like 'Set by the System Administrator%';
    r := r || case when v_n = 2 then E'3 ok: both are in the type log\n' else E'3 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.audit_log where action = 'SET_STUDENT_TYPE' and actor_role = 'system_administrator';
    r := r || case when v_n = 2 then E'4 ok: both are in the audit log\n' else E'4 FAILED: ' || v_n || E'\n' end;

    set local role authenticated;
    begin perform public.set_student_background('24000003', 'shiftee', 'Another Programme'); r := r || E'5 second change: ALLOWED (BAD)\n';
    exception when others then r := r || E'5 ok: an account that already has a type is refused -> ' || sqlerrm || E'\n'; end;
    begin perform public.set_student_background('24000001', 'transferee', null); r := r || E'6 account with grades: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: an account that already has grades is refused -> ' || sqlerrm || E'\n'; end;
    begin perform public.set_student_background('24000002', 'regular', null); r := r || E'7 regular: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: only transferee or shiftee -> ' || sqlerrm || E'\n'; end;
    begin perform public.set_student_background('24000002', 'shiftee', null); r := r || E'8 shiftee without programme: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: a shiftee must name the programme -> ' || sqlerrm || E'\n'; end;
    begin perform public.set_student_background('99999999', 'transferee', null); r := r || E'9 unknown id: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: unknown student -> ' || sqlerrm || E'\n'; end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.set_student_background('24000002', 'transferee', null); r := r || E'10 registrar: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: the Registrar cannot use it (the Registrar has the student page) -> ' || sqlerrm || E'\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.set_student_background('24000002', 'transferee', null); r := r || E'11 dean: ALLOWED (BAD)\n';
    exception when others then r := r || E'11 ok: dean -> ' || sqlerrm || E'\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_old, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.set_student_background('24000002', 'transferee', null); r := r || E'12 student: ALLOWED (BAD)\n';
    exception when others then r := r || E'12 ok: student -> ' || sqlerrm || E'\n'; end;
    reset role;
    set local role anon;
    begin perform public.set_student_background('24000002', 'transferee', null); r := r || E'13 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'13 ok: anon -> ' || sqlerrm || E'\n'; end;
    reset role;

    -- the Registrar can still change the type afterwards, on the student's page
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.registrar_set_student_type((select id from public.university_student where student_id = '24000003'), 'returnee', null, 'Papers show a returning student');
    reset role;
    select student_type into v_txt from public.university_student where student_id = '24000003';
    r := r || case when v_txt = 'returnee' then E'14 ok: the Registrar can still change the type later\n' else E'14 FAILED\n' end;

    raise exception E'\nTEST 153 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
