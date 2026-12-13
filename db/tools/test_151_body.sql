do $t$
declare
    r text := '';
    v_reg uuid := '00000000-0000-0000-0000-0000000000a1';
    v_d1 uuid := '00000000-0000-0000-0000-0000000000b1';
    v_d2 uuid := '00000000-0000-0000-0000-0000000000b2';
    v_f1 uuid := '00000000-0000-0000-0000-0000000000f1';
    v_f2 uuid := '00000000-0000-0000-0000-0000000000f2';
    v_stud public.university_student%rowtype; v_sid uuid;
    v_p2 integer; v_p3 integer; v_old_subject integer; v_new_subject integer; v_n integer; v_txt text; v_b integer; v_cid integer;
begin
    select id into v_sid from public.university_student where student_id = '24000001';
    select * into v_stud from public.university_student where id = v_sid;
    select id into v_p2 from public.prospectus where program_id = 2 and is_active;
    select id into v_p3 from public.prospectus where program_id = 3 and is_active;
    select id into v_old_subject from public.subject where prospectus_id = v_stud.prospectus_id and code = 'CS 101';
    select id into v_new_subject from public.subject where prospectus_id = v_p2 and code = 'IC 101';
    -- the student passed CS 101 in the old programme
    insert into public.academic_record (student_id, subject_id, grade, grade_points, status, taken_year, taken_term) values (v_sid, v_old_subject, '1.75', 1.75, 'PASSED', 2025, 1);

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into v_n from public.registrar_shift_targets(v_sid) where prospectus_id = v_p2;
    select count(*) into v_b from public.registrar_shift_targets(v_sid) where program_id = v_stud.program_id;
    r := r || case when v_n = 1 and v_b = 0 then E'1 ok: the targets are the other programmes the Registrar covers, not the student''s own\n' else E'1 FAILED\n' end;
    select count(*) into v_n from public.registrar_shift_targets(v_sid) where program_id = 3;
    r := r || case when v_n = 0 then E'2 ok: a programme the Registrar does not cover is not offered\n' else E'2 FAILED\n' end;

    begin perform public.registrar_shift_student(v_sid, v_p2, '  '); r := r || E'3 no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'3 ok: no reason -> ' || sqlerrm || E'\n'; end;
    begin perform public.registrar_shift_student(v_sid, v_p3, 'Moves to a programme nobody covers'); r := r || E'4 uncovered: ALLOWED (BAD)\n';
    exception when others then r := r || E'4 ok: uncovered -> ' || sqlerrm || E'\n'; end;
    begin perform public.registrar_shift_student(v_sid, v_stud.prospectus_id, 'Moves to the same programme'); r := r || E'5 same: ALLOWED (BAD)\n';
    exception when others then r := r || E'5 ok: same programme -> ' || sqlerrm || E'\n'; end;
    reset role;

    insert into public.request (student_id, prospectus_id, status, requested_term, requested_year) values (v_sid, v_stud.prospectus_id, 'submitted', 1, 2026);
    set local role authenticated;
    begin perform public.registrar_shift_student(v_sid, v_p2, 'The student has a plan waiting'); r := r || E'6 plan: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: waiting plan -> ' || sqlerrm || E'\n'; end;
    reset role;
    delete from public.request where student_id = v_sid;
    insert into public.overload_request (student_id, academic_year, term, status) values (v_sid, 2026, 1, 'pending');
    set local role authenticated;
    begin perform public.registrar_shift_student(v_sid, v_p2, 'The student has an overload waiting'); r := r || E'7 overload: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: open overload -> ' || sqlerrm || E'\n'; end;
    reset role;
    delete from public.overload_request where student_id = v_sid;

    -- refused for other people
    perform set_config('request.jwt.claims', json_build_object('sub', v_d1, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_shift_student(v_sid, v_p2, 'The Dean tries to move'); r := r || E'8 dean: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: dean -> ' || sqlerrm || E'\n'; end;
    begin perform * from public.shiftee_old_records(v_sid); r := r || E'9 dean reads old records: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: dean -> ' || sqlerrm || E'\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_shift_student(v_sid, v_p2, 'The student tries to move'); r := r || E'10 student: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: student -> ' || sqlerrm || E'\n'; end;
    reset role;
    set local role anon;
    begin perform public.registrar_shift_student(v_sid, v_p2, 'Anonymous tries to move'); r := r || E'11 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'11 ok: anon -> ' || sqlerrm || E'\n'; end;
    reset role;

    -- the move
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.registrar_shift_student(v_sid, v_p2, 'Shifted to the other programme this term');
    reset role;
    select * into v_stud from public.university_student where id = v_sid;
    r := r || case when v_stud.program_id = 2 and v_stud.prospectus_id = v_p2 and v_stud.student_type = 'shiftee' and v_stud.previous_program = 'Test programme' and v_stud.year_level = 1
                   then E'12 ok: the student is on the new programme and curriculum, a shiftee from the old programme, at year 1\n' else E'12 FAILED: ' || row_to_json(v_stud)::text || E'\n' end;
    select count(*) into v_n from public.student_type_log where student_id = v_sid and new_type = 'shiftee' and reason like 'Moved from Test programme to Other programme.%';
    r := r || case when v_n = 1 then E'13 ok: the move is in the type log with the programmes and the reason\n' else E'13 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.audit_log where action = 'SHIFT_STUDENT' and record_id = v_sid::text;
    r := r || case when v_n = 1 then E'14 ok: the move is in the audit log\n' else E'14 FAILED\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'student_shifted';
    r := r || case when v_n = 1 then E'15 ok: the student is told\n' else E'15 FAILED\n' end;
    select count(*) into v_n from public.notification where user_id in (v_d1, v_d2) and type = 'student_shifted';
    r := r || case when v_n = 2 then E'16 ok: the Dean of the old and of the new programme are told\n' else E'16 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.advisee_assignment a join public.faculty_staff f on f.id = a.faculty_id where a.student_id = v_sid and a.is_active and f.user_id = v_f1;
    r := r || case when v_n = 0 and exists (select 1 from public.advisee_assignment a join public.faculty_staff f on f.id = a.faculty_id where a.student_id = v_sid and f.user_id = v_f1)
                   then E'17 ok: the old adviser is taken off the student, and the row is kept\n' else E'17 FAILED\n' end;
    select count(*) into v_n from public.academic_record where student_id = v_sid and subject_id = v_old_subject and status = 'PASSED' and record_source = 'taken';
    r := r || case when v_n = 1 then E'18 ok: the old grades are untouched\n' else E'18 FAILED\n' end;

    -- who sees the student now
    perform set_config('request.jwt.claims', json_build_object('sub', v_d1, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into v_n from public.university_student where id = v_sid;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_d2, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into v_b from public.university_student where id = v_sid;
    reset role;
    r := r || case when v_n = 0 and v_b = 1 then E'19 ok: the old Dean no longer sees the student, the new Dean does\n' else E'19 FAILED: ' || v_n || '/' || v_b || E'\n' end;

    -- carry-over
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into v_n from public.shiftee_old_records(v_sid) where subject_id = v_old_subject and not carried;
    r := r || case when v_n = 1 then E'20 ok: the old programme''s passed subject is listed, not carried over yet\n' else E'20 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.suggest_credit_matches(v_sid, 'CS 101', 'Introduction to Computing') where subject_id = v_new_subject and why = 'Same title';
    r := r || case when v_n = 1 then E'21 ok: the same title in the new curriculum is suggested\n' else E'21 FAILED\n' end;
    select (public.registrar_credit_subject(v_sid, v_new_subject, 'programme', 'Test programme', 'CS 101', 'Introduction to Computing', 1.75, 'Carried over from the old programme', true, v_old_subject)->>'credit_id')::integer into v_cid;
    select count(*) into v_n from public.shiftee_old_records(v_sid) where subject_id = v_old_subject and carried;
    reset role;
    r := r || case when v_n = 1 then E'22 ok: after crediting, the old subject is marked as carried over\n' else E'22 FAILED\n' end;
    select count(*) into v_n from public.academic_record where student_id = v_sid and subject_id = v_new_subject and status = 'PASSED' and record_source = 'credited' and grade_points = 1.75;
    r := r || case when v_n = 1 then E'23 ok: the new curriculum subject is credited as CRD 1.75, from the old one\n' else E'23 FAILED\n' end;
    select old_subject_id into v_n from public.subject_credit where id = v_cid;
    r := r || case when v_n = v_old_subject then E'24 ok: the credit remembers which old subject it came from\n' else E'24 FAILED\n' end;

    raise exception E'\nTEST 151 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
