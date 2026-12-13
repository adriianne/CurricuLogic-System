do $t$
declare
    r text := '';
    v_reg uuid := '00000000-0000-0000-0000-0000000000a1';
    v_dean uuid := '00000000-0000-0000-0000-0000000000b1';
    v_stud uuid := '00000000-0000-0000-0000-0000000000c1';
    v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_txt text; v_prev text; v_cl text; v_n integer;
begin
    select id into v_a from public.university_student where student_id = '24000003';
    select id into v_b from public.university_student where student_id = '24000004';
    select id into v_c from public.university_student where student_id = '24000001';
    -- the claims, as the registration page would have saved them
    update public.university_student set claimed_type = 'transferee' where id = v_a;
    update public.university_student set claimed_type = 'shiftee', claimed_previous_program = 'BS Information Systems' where id = v_b;
    begin update public.university_student set claimed_type = 'astronaut' where id = v_c; r := r || E'1 bad claim: ALLOWED (BAD)\n';
    exception when others then r := r || E'1 ok: only returnee, transferee or shiftee can be claimed\n'; end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.registrar_resolve_claim(v_a, true, null, null);
    perform public.registrar_resolve_claim(v_b, true, null, null);
    reset role;
    select student_type, claimed_type into v_txt, v_cl from public.university_student where id = v_a;
    r := r || case when v_txt = 'transferee' and v_cl is null then E'2 ok: a confirmed claim becomes the type, and the claim is cleared\n' else E'2 FAILED\n' end;
    select student_type, previous_program, claimed_type into v_txt, v_prev, v_cl from public.university_student where id = v_b;
    r := r || case when v_txt = 'shiftee' and v_prev = 'BS Information Systems' and v_cl is null then E'3 ok: a shiftee keeps the programme the student wrote\n' else E'3 FAILED\n' end;
    select count(*) into v_n from public.student_type_log where student_id in (v_a, v_b) and reason like 'Confirmed from the student%';
    r := r || case when v_n = 2 then E'4 ok: both are in the type log\n' else E'4 FAILED: ' || v_n || E'\n' end;
    select count(*) into v_n from public.audit_log where action = 'CONFIRM_STUDENT_CLAIM';
    r := r || case when v_n = 2 then E'5 ok: both are in the audit log\n' else E'5 FAILED\n' end;

    -- dismiss
    update public.university_student set claimed_type = 'returnee' where id = v_c;
    set local role authenticated;
    begin perform public.registrar_resolve_claim(v_c, false, null, null); r := r || E'6 dismiss with no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: a dismissal needs a reason -> ' || sqlerrm || E'\n'; end;
    perform public.registrar_resolve_claim(v_c, false, null, 'Papers show a regular student');
    reset role;
    select student_type, claimed_type into v_txt, v_cl from public.university_student where id = v_c;
    r := r || case when v_txt = 'regular' and v_cl is null then E'7 ok: a dismissed claim is cleared and the type stays as it was\n' else E'7 FAILED: ' || coalesce(v_txt, '?') || E'\n' end;
    select count(*) into v_n from public.audit_log where action = 'DISMISS_STUDENT_CLAIM';
    r := r || case when v_n = 1 then E'8 ok: the dismissal is in the audit log\n' else E'8 FAILED\n' end;

    -- nothing waiting, a shiftee with no programme, and the wrong callers
    set local role authenticated;
    begin perform public.registrar_resolve_claim(v_c, true, null, null); r := r || E'9 nothing waiting: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: nothing waiting -> ' || sqlerrm || E'\n'; end;
    reset role;
    update public.university_student set claimed_type = 'shiftee', claimed_previous_program = null where id = v_c;
    set local role authenticated;
    begin perform public.registrar_resolve_claim(v_c, true, null, null); r := r || E'10 shiftee, no programme: ALLOWED (BAD)\n';
    exception when others then r := r || E'10 ok: a shiftee needs a programme -> ' || sqlerrm || E'\n'; end;
    perform public.registrar_resolve_claim(v_c, true, 'BS Computer Science', null);
    reset role;
    select previous_program into v_prev from public.university_student where id = v_c;
    r := r || case when v_prev = 'BS Computer Science' then E'11 ok: the Registrar can supply the programme\n' else E'11 FAILED\n' end;

    update public.university_student set claimed_type = 'transferee', student_type = 'regular', previous_program = null where id = v_c;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_resolve_claim(v_c, true, null, null); r := r || E'12 dean: ALLOWED (BAD)\n';
    exception when others then r := r || E'12 ok: dean -> ' || sqlerrm || E'\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1', 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.registrar_resolve_claim(v_c, true, null, null); r := r || E'13 student: ALLOWED (BAD)\n';
    exception when others then r := r || E'13 ok: student -> ' || sqlerrm || E'\n'; end;
    reset role;
    set local role anon;
    begin perform public.registrar_resolve_claim(v_c, true, null, null); r := r || E'14 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'14 ok: anon -> ' || sqlerrm || E'\n'; end;
    reset role;

    -- setting the type directly also settles the claim
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;
    perform public.registrar_set_student_type(v_c, 'returnee', null, null);
    reset role;
    select claimed_type, student_type into v_cl, v_txt from public.university_student where id = v_c;
    r := r || case when v_cl is null and v_txt = 'returnee' then E'15 ok: setting the type by hand also clears a waiting claim\n' else E'15 FAILED\n' end;

    raise exception E'\nTEST 154 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
