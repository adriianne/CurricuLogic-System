do $t$
declare
    r text := '';
    v_reg uuid := '00000000-0000-0000-0000-0000000000a1';
    v_d1 uuid := '00000000-0000-0000-0000-0000000000b1';
    v_stud public.university_student%rowtype; v_sid uuid;
    v_s1 integer; v_s2 integer; v_s3 integer; v_n integer; v_res jsonb; v_items jsonb; v_a integer;
begin
    select id into v_sid from public.university_student where student_id = '24000001';
    select * into v_stud from public.university_student where id = v_sid;
    select id into v_s1 from public.subject where prospectus_id = v_stud.prospectus_id and code = 'CS 101';
    select id into v_s2 from public.subject where prospectus_id = v_stud.prospectus_id and code = 'CS 102';
    select id into v_s3 from public.subject where prospectus_id = v_stud.prospectus_id and code = 'MA 101';

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    -- three items: two good, one for a subject of ANOTHER curriculum (refused), and one more good with no number
    v_items := jsonb_build_array(
        jsonb_build_object('subject_id', v_s1, 'old_code', 'IT 1', 'old_title', 'Intro to Computing', 'number', 1.75),
        jsonb_build_object('subject_id', (select id from public.subject where code = 'XX 101'), 'old_code', 'ZZ 9', 'old_title', 'Wrong curriculum', 'number', 2),
        jsonb_build_object('subject_id', v_s2, 'old_code', 'IT 2', 'old_title', 'Programming 1', 'number', null));
    v_res := public.registrar_credit_many(v_sid, 'school', 'Test College', 'Transcript of records checked', v_items);
    reset role;
    r := r || case when (v_res->>'credited')::int = 2 and jsonb_array_length(v_res->'failed') = 1 and v_res->'failed'->0->>'old_code' = 'ZZ 9'
                   then E'1 ok: two credited, the one for another curriculum is reported and refused (' || (v_res->'failed'->0->>'message') || E')\n' else E'1 FAILED: ' || v_res::text || E'\n' end;
    select count(*) into v_n from public.academic_record where student_id = v_sid and record_source = 'credited' and status = 'PASSED';
    r := r || case when v_n = 2 then E'2 ok: two credited rows exist, the refused item left nothing behind\n' else E'2 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.academic_record where student_id = v_sid and subject_id = v_s2 and grade = 'CRD' and grade_points is null;
    r := r || case when v_n = 1 then E'3 ok: an item with no number is just CRD\n' else E'3 FAILED\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'credit_added';
    r := r || case when v_n = 1 then E'4 ok: the student gets ONE notice for the whole list\n' else E'4 FAILED: student notices ' || v_n || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_d1 and type = 'credit_added';
    r := r || case when v_n = 1 then E'5 ok: the Dean gets ONE notice for the whole list\n' else E'5 FAILED: dean notices ' || v_n || E'\n' end;
    select count(*) into v_n from public.audit_log where action = 'CREDIT_SUBJECT' and new_values->>'student_id' = '24000001';
    select count(*) into v_a from public.audit_log where action = 'CREDIT_SUBJECTS_BULK' and record_id = v_sid::text;
    r := r || case when v_n = 2 and v_a = 1 then E'6 ok: every credit is in the audit log, plus one entry for the whole upload\n' else E'6 FAILED: ' || v_n || '/' || v_a || E'\n' end;
    select count(*) into v_n from public.subject_equivalent where subject_id in (v_s1, v_s2);
    r := r || case when v_n = 2 then E'7 ok: the pairings are remembered\n' else E'7 FAILED\n' end;

    -- running it again: both are already passed, nothing new, no extra notice
    set local role authenticated;
    v_res := public.registrar_credit_many(v_sid, 'school', 'Test College', 'Transcript of records checked', jsonb_build_array(
        jsonb_build_object('subject_id', v_s1, 'old_code', 'IT 1', 'old_title', 'Intro to Computing', 'number', 1.75)));
    reset role;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'credit_added';
    r := r || case when (v_res->>'credited')::int = 0 and jsonb_array_length(v_res->'failed') = 1 and v_n = 1
                   then E'8 ok: a second run credits nothing, says why, and sends no new notice\n' else E'8 FAILED: ' || v_res::text || ' ' || v_n || E'\n' end;

    -- the single credit still works exactly as before, with its own notice
    set local role authenticated;
    perform public.registrar_credit_subject(v_sid, v_s3, 'school', 'Test College', 'MA 1', 'Algebra', 2.0, 'Credited one on its own', true, null);
    reset role;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'credit_added';
    r := r || case when v_n = 2 then E'9 ok: a single credit still sends its own notice\n' else E'9 FAILED: ' || v_n || E'\n' end;

    -- limits and callers
    set local role authenticated;
    begin perform public.registrar_credit_many(v_sid, 'school', 'Test College', 'Transcript of records checked', '[]'::jsonb); r := r || E'10 empty: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: empty -> ' || sqlerrm || E'\n'; end;
    begin perform public.registrar_credit_many(v_sid, 'school', 'Test College', 'Transcript of records checked',
              (select jsonb_agg(jsonb_build_object('subject_id', v_s1, 'old_code', 'A' || g, 'old_title', 'Title ' || g)) from generate_series(1, 81) g));
          r := r || E'11 81 items: ALLOWED (BAD)\n';
    exception when others then r := r || E'11 ok: 81 items -> ' || sqlerrm || E'\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_d1, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_credit_many(v_sid, 'school', 'Test College', 'The Dean tries', v_items); r := r || E'12 dean: ALLOWED (BAD)\n';
    exception when others then r := r || E'12 ok: dean -> ' || sqlerrm || E'\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_credit_many(v_sid, 'school', 'Test College', 'The student tries', v_items); r := r || E'13 student: ALLOWED (BAD)\n';
    exception when others then r := r || E'13 ok: student -> ' || sqlerrm || E'\n'; end;
    begin perform public._credit_subject_core(v_sid, v_s1, 'school', 'X College', 'A', 'Title', null, 'Calls the core directly', true, null, true); r := r || E'14 core: ALLOWED (BAD)\n';
    exception when others then r := r || E'14 ok: the core cannot be called by a client -> ' || sqlerrm || E'\n'; end;
    reset role;
    set local role anon;
    begin perform public.registrar_credit_many(v_sid, 'school', 'Test College', 'Anonymous tries', v_items); r := r || E'15 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'15 ok: anon -> ' || sqlerrm || E'\n'; end;
    reset role;

    raise exception E'\nTEST 152 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
