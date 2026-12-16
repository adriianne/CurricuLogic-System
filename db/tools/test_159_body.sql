do $t$
declare
    r text := '';
    v_reg  uuid := '00000000-0000-0000-0000-0000000000a1';
    v_dean uuid := '00000000-0000-0000-0000-0000000000b1';
    v_other uuid := '00000000-0000-0000-0000-0000000000b2';
    v_stud public.university_student%rowtype; v_id integer; v_n integer;
begin
    select * into v_stud from public.university_student where student_id = '24000001';

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    set local role authenticated;
    begin perform public.grant_late_enrolment(v_stud.id, 'Enrolment is still open'); r := r || E'1 FAILED\n'; exception when others then r := r || E'1 ok: nothing to allow while open\n'; end;
    begin perform public.registrar_set_enrolment(false); r := r || E'2 FAILED\n'; exception when others then r := r || E'2 ok: the Dean cannot close enrolment\n'; end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg)::text, true);
    perform public.registrar_set_enrolment(false);
    r := r || E'3 ok: the Registrar closes it\n';
    begin perform public.registrar_set_enrolment(false); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: not twice\n'; end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    begin perform public.grant_late_enrolment(v_stud.id, 'no'); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: a reason is needed\n'; end;
    v_id := (public.grant_late_enrolment(v_stud.id, 'Came back from sick leave')->>'id')::integer;
    r := r || E'6 ok: the Dean allows one student\n';
    begin perform public.grant_late_enrolment(v_stud.id, 'Same one again'); r := r || E'7 FAILED\n'; exception when others then r := r || E'7 ok: not twice\n'; end;
    begin insert into public.late_enrolment (student_id, academic_year, term, reason) values (v_stud.id, 2026, 1, 'direct write'); r := r || E'8 FAILED\n'; exception when others then r := r || E'8 ok: no direct writes\n'; end;
    begin update public.enrolment_status set is_open = true; r := r || E'9 FAILED\n'; exception when others then r := r || E'9 ok: no direct reopen\n'; end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_other)::text, true);
    begin perform public.grant_late_enrolment(v_stud.id, 'Wrong Dean'); r := r || E'10 FAILED\n'; exception when others then r := r || E'10 ok: another programme''s Dean refused\n'; end;
    select count(*) into v_n from public.late_enrolment;
    r := r || case when v_n = 0 then E'11 ok: and cannot read\n' else E'11 FAILED\n' end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id)::text, true);
    select count(*) into v_n from public.late_enrolment;
    r := r || case when v_n = 1 then E'12 ok: the student reads it\n' else E'12 FAILED\n' end;
    select count(*) into v_n from public.enrolment_status where is_open = false;
    r := r || case when v_n = 1 then E'13 ok: and sees enrolment closed\n' else E'13 FAILED\n' end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    perform public.revoke_late_enrolment(v_id);
    begin perform public.revoke_late_enrolment(v_id); r := r || E'14 FAILED\n'; exception when others then r := r || E'14 ok: cancelled once only\n'; end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg)::text, true);
    perform public.registrar_set_enrolment(true);
    reset role;
    select count(*) into v_n from public.audit_log where action in ('CLOSE_ENROLMENT', 'OPEN_ENROLMENT', 'GRANT_LATE_ENROLMENT', 'REVOKE_LATE_ENROLMENT');
    r := r || case when v_n = 4 then E'15 ok: four audit rows\n' else E'15 FAILED (' || v_n || E')\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type like 'late_enrolment%';
    r := r || case when v_n = 2 then E'16 ok: student told twice\n' else E'16 FAILED\n' end;

    raise exception E'\nTEST 159 REPORT\n%', r;
end
$t$;
