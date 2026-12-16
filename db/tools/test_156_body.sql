do $t$
declare
    r text := '';
    v_dean uuid := '00000000-0000-0000-0000-0000000000b1';
    v_other uuid := '00000000-0000-0000-0000-0000000000b2';
    v_adv uuid := '00000000-0000-0000-0000-0000000000f1';
    v_stud public.university_student%rowtype; v_id integer; v_n integer; v_req integer; v_row public.clash_override%rowtype;
    ok boolean;
begin
    select * into v_stud from public.university_student where student_id = '24000001';

    -- 1. the Dean allows the pair, given the other way round
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    set local role authenticated;
    v_id := (public.grant_clash_override(v_stud.id, 2, 'B', 1, 'A', 'Behind after a stopped semester')->>'id')::integer;
    reset role;
    select * into v_row from public.clash_override where id = v_id;
    r := r || case when v_row.subject_a = 1 and v_row.section_a = 'A' and v_row.subject_b = 2 and v_row.section_b = 'B' then E'1 ok: stored in order\n' else E'1 FAILED\n' end;
    select count(*) into v_n from public.audit_log where action = 'GRANT_CLASH_OVERRIDE';
    r := r || case when v_n = 1 then E'2 ok: audit row\n' else E'2 FAILED\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'clash_allowed';
    r := r || case when v_n = 1 then E'3 ok: student told\n' else E'3 FAILED\n' end;

    -- 2. refusals
    set local role authenticated;
    begin perform public.grant_clash_override(v_stud.id, 1, 'A', 2, 'B', 'Same pair again'); r := r || E'4 FAILED: twice\n'; exception when others then r := r || E'4 ok: not twice\n'; end;
    begin perform public.grant_clash_override(v_stud.id, 1, 'A', 1, 'A', 'One subject only'); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: two different subjects\n'; end;
    begin perform public.grant_clash_override(v_stud.id, 1, 'Z', 2, 'B', 'No such section'); r := r || E'6 FAILED\n'; exception when others then r := r || E'6 ok: unposted section refused\n'; end;
    begin perform public.grant_clash_override(v_stud.id, 1, 'A', 4, 'B', 'Other curriculum'); r := r || E'7 FAILED\n'; exception when others then r := r || E'7 ok: other curriculum refused\n'; end;
    begin perform public.grant_clash_override(v_stud.id, 1, 'A', 2, 'B', 'no'); r := r || E'8 FAILED\n'; exception when others then r := r || E'8 ok: a reason is needed\n'; end;
    begin insert into public.clash_override (student_id, subject_a, section_a, subject_b, section_b, academic_year, term, reason) values (v_stud.id, 1, 'A', 3, 'A', 2026, 1, 'direct write'); r := r || E'9 FAILED: direct insert\n'; exception when others then r := r || E'9 ok: no direct writes\n'; end;
    reset role;
    perform set_config('request.jwt.claims', json_build_object('sub', v_other)::text, true);
    set local role authenticated;
    begin perform public.grant_clash_override(v_stud.id, 1, 'A', 2, 'B', 'Wrong Dean'); r := r || E'10 FAILED\n'; exception when others then r := r || E'10 ok: another programme''s Dean refused\n'; end;
    begin perform public.revoke_clash_override(v_id); r := r || E'11 FAILED\n'; exception when others then r := r || E'11 ok: and cannot cancel\n'; end;
    select count(*) into v_n from public.clash_override;
    r := r || case when v_n = 0 then E'12 ok: and cannot read\n' else E'12 FAILED\n' end;
    reset role;

    -- 3. who reads
    perform set_config('request.jwt.claims', json_build_object('sub', v_adv)::text, true);
    set local role authenticated;
    select count(*) into v_n from public.clash_override;
    reset role;
    r := r || case when v_n = 1 then E'13 ok: the adviser reads it\n' else E'13 FAILED\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id)::text, true);
    set local role authenticated;
    select count(*) into v_n from public.clash_override;
    reset role;
    r := r || case when v_n = 1 then E'14 ok: the student reads it\n' else E'14 FAILED\n' end;

    -- 4. cannot cancel while a live plan holds both
    insert into public.request (student_id, prospectus_id, requested_term, requested_year) values (v_stud.id, 1, 1, 2026) returning id into v_req;
    insert into public.request_item (request_id, subject_id, offering_id) select v_req, subject_id, id from public.subject_offering where subject_id in (1, 2);
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    set local role authenticated;
    begin perform public.revoke_clash_override(v_id); r := r || E'15 FAILED\n'; exception when others then r := r || E'15 ok: not while a plan holds both\n'; end;
    reset role;
    update public.request_item set status = 'rejected' where request_id = v_req and subject_id = 2;
    set local role authenticated;
    perform public.revoke_clash_override(v_id, 'Schedule changed');
    reset role;
    select count(*) into v_n from public.clash_override where id = v_id and revoked_at is not null;
    r := r || case when v_n = 1 then E'16 ok: cancelled once one side is rejected\n' else E'16 FAILED\n' end;

    raise exception E'\nTEST 156 REPORT\n%', r;
end
$t$;
