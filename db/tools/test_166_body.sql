do $t$
declare
    r text := ''; v_dean uuid := '00000000-0000-0000-0000-0000000000b1'; v_other uuid := '00000000-0000-0000-0000-0000000000b2';
    v_stud public.university_student%rowtype; v_a int; v_id int; v_j jsonb; v_cred int; v_b int;
begin
    select * into v_stud from public.university_student where student_id = '24000001';
    select id into v_a from public.subject where prospectus_id = 1 and code = 'CS 101';
    select id into v_b from public.subject where prospectus_id = 1 and code = 'CS 102';
    delete from public.academic_record where student_id = v_stud.id;
    insert into public.academic_record (student_id, subject_id, grade, grade_points, status, taken_year, taken_term)
    values (v_stud.id, v_a, '1.5', 1.5, 'PASSED', 2024, 1) returning id into v_id;
    insert into public.academic_record (student_id, subject_id, grade, status, record_source) values (v_stud.id, v_b, 'CRD', 'PASSED', 'credited') returning id into v_cred;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    v_j := public.dean_edit_grade(v_id, '5,0');
    r := r || case when v_j->>'status' = 'FAILED' and (select grade_points from public.academic_record where id = v_id) = 5 then E'1 ok: 5,0 is saved as failed\n' else E'1 FAILED\n' end;
    v_j := public.dean_edit_grade(v_id, '3.0');
    r := r || case when v_j->>'status' = 'PASSED' then E'2 ok: 3.0 passes\n' else E'2 FAILED\n' end;
    v_j := public.dean_edit_grade(v_id, 'drp');
    r := r || case when v_j->>'status' = 'DROPPED' then E'3 ok: DRP is dropped\n' else E'3 FAILED\n' end;
    begin perform public.dean_edit_grade(v_id, '95'); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: 95 is refused\n'; end;
    begin perform public.dean_edit_grade(v_id, 'DRP'); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: no change is refused\n'; end;
    begin perform public.dean_edit_grade(v_cred, '2.0'); r := r || E'6 FAILED\n'; exception when others then r := r || E'6 ok: a credit is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    begin perform public.dean_edit_grade(v_id, '2.0'); r := r || E'7 FAILED\n'; exception when others then r := r || E'7 ok: a Dean of another programme is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);
    begin perform public.dean_edit_grade(v_id, '2.0'); r := r || E'8 FAILED\n'; exception when others then r := r || E'8 ok: the Registrar is refused\n'; end;
    r := r || case when (select count(*) from public.audit_log where action = 'CORRECT_GRADE') = 3 then E'9 ok: each change is in the audit log\n' else E'9 FAILED\n' end;
    raise exception E'\nTEST 166 REPORT\n%', r;
end
$t$;
