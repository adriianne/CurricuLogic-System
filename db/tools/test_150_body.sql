do $t$
declare
    r text := '';
    v_reg uuid; v_dean uuid; v_sid uuid; v_stud public.university_student%rowtype;
    v_s1 integer; v_s2 integer; v_cid integer; v_cid2 integer; v_n integer; v_txt text; v_num numeric;
    v_rec public.academic_record%rowtype;
begin
    -- a registrar, a Dean and an approved student of the same programme, with two subjects the student has not passed
    select rs.user_id, s.id into v_reg, v_sid
      from public.registrar_staff rs
      join public.university_student s on s.is_approved and s.user_id is not null and s.prospectus_id is not null
       and (s.program_id = rs.program_id or exists (select 1 from public.registrar_program rp where rp.registrar_id = rs.id and rp.program_id = s.program_id))
     where rs.is_approved and rs.user_id is not null
       and exists (select 1 from public.department_staff d where d.is_approved and d.user_id is not null
                   and (d.program_id = s.program_id or exists (select 1 from public.department_program dp where dp.department_id = d.id and dp.program_id = s.program_id)))
     order by s.created_at limit 1;
    select * into v_stud from public.university_student where id = v_sid;
    select d.user_id into v_dean from public.department_staff d
     where d.is_approved and d.user_id is not null
       and (d.program_id = v_stud.program_id or exists (select 1 from public.department_program dp where dp.department_id = d.id and dp.program_id = v_stud.program_id)) limit 1;
    select id into v_s1 from public.subject sb where prospectus_id = v_stud.prospectus_id and is_active
       and not exists (select 1 from public.academic_record a where a.student_id = v_stud.id and a.subject_id = sb.id) order by id limit 1;
    select id into v_s2 from public.subject sb where prospectus_id = v_stud.prospectus_id and is_active and id <> v_s1
       and not exists (select 1 from public.academic_record a where a.student_id = v_stud.id and a.subject_id = sb.id) order by id limit 1;
    r := r || E'0 info: registrar ' || coalesce(v_reg::text, 'none') || ', dean ' || coalesce(v_dean::text, 'none') || ', student ' || coalesce(v_stud.student_id, 'none') || E'\n';
    if v_reg is null or v_dean is null or v_stud.id is null or v_s1 is null or v_s2 is null then raise exception 'test setup is not complete'; end if;

    -- 1. the Registrar credits a subject
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select (public.registrar_credit_subject(v_stud.id, v_s1, 'school', 'Test College', 'ZZ 101', 'Test Old Subject', 1.75, 'Test credit for the rule check', true, null)->>'credit_id')::integer into v_cid;
    reset role;
    select * into v_rec from public.academic_record where credit_id = v_cid;
    r := r || case when v_rec.status = 'PASSED' and v_rec.grade = 'CRD' and v_rec.record_source = 'credited' and v_rec.taken_year is null and v_rec.taken_term is null and v_rec.grade_points = 1.75
                   then E'1 ok: a credit is a PASSED row, grade CRD with the number, no term or year\n' else E'1 FAILED: ' || coalesce(row_to_json(v_rec)::text, 'no row') || E'\n' end;
    select count(*) into v_n from public.audit_log where action = 'CREDIT_SUBJECT' and record_id = v_cid::text;
    r := r || case when v_n = 1 then E'2 ok: the credit is written to the audit log\n' else E'2 FAILED: audit rows ' || v_n || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'credit_added';
    r := r || case when v_n = 1 then E'3 ok: the student is told\n' else E'3 FAILED: student notices ' || v_n || E'\n' end;
    select count(*) into v_n from public.notification where user_id = v_dean and type = 'credit_added';
    r := r || case when v_n >= 1 then E'4 ok: the Dean is told\n' else E'4 FAILED: dean notices ' || v_n || E'\n' end;

    -- 2. refusals for the crediting function
    set local role authenticated;
    begin perform public.registrar_credit_subject(v_stud.id, v_s1, 'school', 'Test College', 'ZZ 101', 'Test Old Subject', null, 'Credit the same subject again', true, null);
          r := r || E'5 twice: ALLOWED (BAD)\n';
    exception when others then r := r || E'5 ok: a subject that is already passed cannot be credited again\n'; end;
    begin perform public.registrar_credit_subject(v_stud.id, v_s2, 'school', 'Test College', 'ZZ 102', 'Other Old Subject', 7, 'Number out of range', true, null);
          r := r || E'6 number 7: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: a number outside 1.00 to 5.00 is refused\n'; end;
    begin perform public.registrar_credit_subject(v_stud.id, v_s2, 'school', 'Test College', 'ZZ 102', 'Other Old Subject', null, '   ', true, null);
          r := r || E'7 no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: a credit without a reason is refused\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_credit_subject(v_stud.id, v_s2, 'school', 'Test College', 'ZZ 102', 'Other Old Subject', null, 'The Dean tries to credit', true, null);
          r := r || E'8 dean credits: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: the Dean cannot credit\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_credit_subject(v_stud.id, v_s2, 'school', 'Test College', 'ZZ 102', 'Other Old Subject', null, 'The student tries to credit', true, null);
          r := r || E'9 student credits: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: a student cannot credit\n'; end;
    reset role;
    set local role anon;
    begin perform public.registrar_credit_subject(v_stud.id, v_s2, 'school', 'Test College', 'ZZ 102', 'Other Old Subject', null, 'Anonymous tries to credit', true, null);
          r := r || E'10 anon credits: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: someone not signed in is refused\n'; end;
    reset role;

    -- 3. the guard: the Dean writes grade rows directly, but cannot fake, change or delete a credited row
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin insert into public.academic_record (student_id, subject_id, grade, status, taken_year, taken_term, record_source) values (v_stud.id, v_s2, 'CRD', 'PASSED', null, null, 'credited');
          r := r || E'11 fake credit: ALLOWED (BAD)\n';
    exception when others then r := r || E'11 ok: a credited row cannot be written directly\n'; end;
    begin update public.academic_record set grade_points = 3 where credit_id = v_cid; get diagnostics v_n = row_count;
          r := r || case when v_n = 0 then E'12 ok: a credited row cannot be changed directly (no row reached)\n' else E'12 changed: ALLOWED (BAD)\n' end;
    exception when others then r := r || E'12 ok: a credited row cannot be changed directly\n'; end;
    begin delete from public.academic_record where credit_id = v_cid; get diagnostics v_n = row_count;
          r := r || case when v_n = 0 then E'13 ok: a credited row cannot be deleted directly (no row reached)\n' else E'13 deleted: ALLOWED (BAD)\n' end;
    exception when others then r := r || E'13 ok: a credited row cannot be deleted directly\n'; end;
    begin insert into public.academic_record (student_id, subject_id, grade, grade_points, status, taken_year, taken_term) values (v_stud.id, v_s2, '2.00', 2.00, 'PASSED', 2020, 1);
          r := r || E'14 ok: a normal grade row can still be written directly by the Dean\n';
    exception when others then r := r || E'14 FAILED: the normal grade write was blocked: ' || sqlerrm || E'\n'; end;
    reset role;
    delete from public.academic_record where student_id = v_stud.id and subject_id = v_s2;

    -- 4. the student can read their own credit, a student of nobody else's cannot be read by a student
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into v_n from public.subject_credit;
    reset role;
    r := r || case when v_n = 1 then E'15 ok: the student sees only their own credit\n' else E'15 FAILED: the student sees ' || v_n || E' credits\n' end;

    -- 5. suggestions: the same title, and the remembered pairing
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select title into v_txt from public.subject where id = v_s2;
    select why into v_txt from public.suggest_credit_matches(v_stud.id, 'QQ 900', v_txt) where subject_id = v_s2;
    r := r || case when v_txt = 'Same title' then E'16 ok: a subject with the same title is suggested\n' else E'16 FAILED: ' || coalesce(v_txt, 'not suggested') || E'\n' end;
    select count(*) into v_n from public.suggest_credit_matches(v_stud.id, 'ZZ 101', 'Test Old Subject') where subject_id = v_s1;
    r := r || case when v_n = 0 then E'17 ok: a subject the student already passed is not suggested\n' else E'17 FAILED: a passed subject was suggested\n' end;
    reset role;

    -- 6. the Dean asks to revoke, the Registrar revokes
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.dept_request_credit_revoke(v_cid, 'Wrong subject was paired');
    reset role;
    select count(*) into v_n from public.notification where user_id = v_reg and type = 'credit_revoke_asked';
    r := r || case when v_n >= 1 then E'18 ok: the Registrar is told when the Dean asks for a revoke\n' else E'18 FAILED: registrar notices ' || v_n || E'\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_revoke_credit(v_cid, 'The student tries to revoke'); r := r || E'19 student revokes: ALLOWED (BAD)\n';
    exception when others then r := r || E'19 ok: a student cannot revoke\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_revoke_credit(v_cid, ''); r := r || E'20 no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'20 ok: a revoke without a reason is refused\n'; end;
    perform public.registrar_revoke_credit(v_cid, 'Wrong subject was paired');
    begin perform public.registrar_revoke_credit(v_cid, 'Revoke it a second time'); r := r || E'21 twice: ALLOWED (BAD)\n';
    exception when others then r := r || E'21 ok: a credit cannot be revoked twice\n'; end;
    reset role;
    select count(*) into v_n from public.academic_record where student_id = v_stud.id and subject_id = v_s1;
    r := r || case when v_n = 0 then E'22 ok: after a revoke the subject no longer counts as passed\n' else E'22 FAILED: rows left ' || v_n || E'\n' end;
    select count(*) into v_n from public.subject_credit where id = v_cid and revoked_at is not null and revoked_by = v_reg;
    r := r || case when v_n = 1 then E'23 ok: the credit is kept with who revoked it and when\n' else E'23 FAILED\n' end;

    -- 7. the same subject can be credited again after a revoke
    set local role authenticated;
    select (public.registrar_credit_subject(v_stud.id, v_s1, 'programme', 'Test Programme', 'ZZ 101', 'Test Old Subject', null, 'Credited again after the revoke', true, null)->>'credit_id')::integer into v_cid2;
    reset role;
    select grade, grade_points into v_txt, v_num from public.academic_record where credit_id = v_cid2;
    r := r || case when v_txt = 'CRD' and v_num is null then E'24 ok: it can be credited again, and a credit with no number is just CRD\n' else E'24 FAILED\n' end;

    -- 8. student type
    set local role authenticated;
    begin update public.university_student set student_type = 'transferee' where id = v_stud.id; get diagnostics v_n = row_count;
          r := r || E'25 direct type change: ALLOWED (BAD)\n';
    exception when others then r := r || E'25 ok: the type cannot be changed by a direct write\n'; end;
    perform public.registrar_set_student_type(v_stud.id, 'transferee', null, null);
    begin perform public.registrar_set_student_type(v_stud.id, 'shiftee', null, null); r := r || E'26 shiftee with no programme: ALLOWED (BAD)\n';
    exception when others then r := r || E'26 ok: a shiftee must name the previous programme\n'; end;
    perform public.registrar_set_student_type(v_stud.id, 'shiftee', 'Test Previous Programme', 'Shifted this term');
    reset role;
    select count(*) into v_n from public.student_type_log where student_id = v_stud.id;
    r := r || case when v_n = 2 then E'27 ok: each type change is logged\n' else E'27 FAILED: log rows ' || v_n || E'\n' end;
    set local role authenticated;
    perform public.registrar_set_student_type(v_stud.id, 'regular', null, 'Corrected: the papers show a regular student');
    reset role;
    select count(*) into v_n from public.university_student where id = v_stud.id and student_type = 'regular' and previous_program is null;
    r := r || case when v_n = 1 then E'28 ok: back to regular clears the previous programme\n' else E'28 FAILED\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_set_student_type(v_stud.id, 'returnee', null, null); r := r || E'29 student sets type: ALLOWED (BAD)\n';
    exception when others then r := r || E'29 ok: a student cannot set the type\n'; end;
    begin perform public.curriculum_student_count(v_stud.prospectus_id); r := r || E'30 student counts: ALLOWED (BAD)\n';
    exception when others then r := r || E'30 ok: a student cannot ask the curriculum count\n'; end;
    reset role;

    -- 9. the returnee count
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    v_n := public.curriculum_student_count(v_stud.prospectus_id);
    reset role;
    r := r || case when v_n >= 1 then E'31 ok: the Registrar sees how many students are on the curriculum (' || v_n || E')\n' else E'31 FAILED: ' || v_n || E'\n' end;

    raise exception E'\nTEST 150 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
