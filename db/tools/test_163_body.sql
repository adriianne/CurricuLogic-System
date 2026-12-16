do $t$
declare
    r text := ''; v_reg uuid; v_dean uuid; v_other uuid; v_stud public.university_student%rowtype;
    v_s1 int; v_s2 int; v_x int; v_cid int; v_eq int; v_n int; v_txt text;
begin
    v_reg := '00000000-0000-0000-0000-0000000000a1'; v_dean := '00000000-0000-0000-0000-0000000000b1'; v_other := '00000000-0000-0000-0000-0000000000b2';
    select * into v_stud from public.university_student where student_id = '24000001';
    select id into v_s1 from public.subject where prospectus_id = 1 and code = 'CS 101';
    select id into v_s2 from public.subject where prospectus_id = 1 and code = 'CS 102';
    select id into v_x  from public.subject where prospectus_id = 2 and code = 'XX 101';

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.registrar_set_student_type(v_stud.id, 'transferee', null, null);
    select (public.registrar_credit_subject(v_stud.id, v_s1, 'school', 'Test College', 'ZZ 101', 'Old Subject', 1.75, 'Dean checked the record', true, null)->>'credit_id')::int into v_cid;
    reset role;
    select actor_role into v_txt from public.audit_log where action = 'CREDIT_SUBJECT' and record_id = v_cid::text;
    r := r || case when v_txt = 'department_staff' then E'1 ok: the Dean sets the type and credits; the log says it was the Dean\n' else E'1 FAILED ' || coalesce(v_txt, '?') || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_reg and type = 'credit_added';
    r := r || case when v_n = 1 then E'2 ok: the Registrar is told\n' else E'2 FAILED notices ' || v_n || E'\n' end;

    set local role authenticated;
    select (public.registrar_credit_many(v_stud.id, 'school', 'Test College', 'Transcript checked', jsonb_build_array(jsonb_build_object('subject_id', v_s2, 'old_code', 'ZZ 102', 'old_title', 'Other Old', 'number', 2)))->>'credited')::int into v_n;
    r := r || case when v_n = 1 then E'3 ok: the Dean credits from a transcript\n' else E'3 FAILED ' || v_n || E'\n' end;
    perform public.registrar_revoke_credit(v_cid, 'Wrong old subject');
    r := r || E'4 ok: the Dean takes a credit back\n';

    -- creditable subjects
    select public.save_subject_equivalent(null, 'it 101', 'Intro to IT', v_s1) into v_eq;
    select old_code into v_txt from public.subject_equivalent where id = v_eq;
    r := r || case when v_txt = 'IT 101' then E'5 ok: the Dean adds a creditable subject\n' else E'5 FAILED\n' end;
    begin perform public.save_subject_equivalent(null, 'IT 101', 'intro to it', v_s1); r := r || E'6 FAILED: twice\n'; exception when others then r := r || E'6 ok: the same pair twice is refused\n'; end;
    perform public.save_subject_equivalent(v_eq, 'IT 101', 'Introduction to IT', v_s2);
    r := r || E'7 ok: and edits it\n';
    begin perform public.save_subject_equivalent(null, 'IT 9', 'Another', v_x); r := r || E'8 FAILED\n'; exception when others then r := r || E'8 ok: a subject of another programme is refused\n'; end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_credit_subject(v_stud.id, v_s1, 'school', 'Test College', 'ZZ 101', 'Old Subject', null, 'Another Dean tries', true, null); r := r || E'9 FAILED\n'; exception when others then r := r || E'9 ok: a Dean of another programme cannot credit this student\n'; end;
    begin perform public.remove_subject_equivalent(v_eq); r := r || E'10 FAILED\n'; exception when others then r := r || E'10 ok: nor remove this list entry\n'; end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_credit_subject(v_stud.id, v_s1, 'school', 'Test College', 'ZZ 101', 'Old Subject', null, 'The student tries', true, null); r := r || E'11 FAILED\n'; exception when others then r := r || E'11 ok: a student cannot credit\n'; end;
    begin perform public.save_subject_equivalent(null, 'AA 1', 'Nope', v_s1); r := r || E'12 FAILED\n'; exception when others then r := r || E'12 ok: nor add to the list\n'; end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select (public.registrar_credit_subject(v_stud.id, v_s1, 'school', 'Test College', 'ZZ 101', 'Old Subject', null, 'Registrar credits as before', true, null)->>'credit_id')::int into v_cid;
    perform public.remove_subject_equivalent(v_eq);
    reset role;
    select actor_role into v_txt from public.audit_log where action = 'CREDIT_SUBJECT' and record_id = v_cid::text;
    r := r || case when v_txt = 'registrar_staff' then E'13 ok: the Registrar works as before and removes the entry\n' else E'13 FAILED\n' end;
    raise exception E'\nTEST 163 REPORT\n%', r;
end
$t$;
