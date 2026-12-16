do $t$
declare
    r text := '';
    v_dean uuid := '00000000-0000-0000-0000-0000000000b1';
    v_other uuid := '00000000-0000-0000-0000-0000000000b2';
    v_stud public.university_student%rowtype; v_id integer; v_n integer; v_req integer;
begin
    select * into v_stud from public.university_student where student_id = '24000001';
    update public.subject_offering set is_open = false where subject_id = 1 and section = 'A';

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    set local role authenticated;
    begin perform public.grant_section_override(v_stud.id, 2, 'B', 'Section is not closed'); r := r || E'1 FAILED\n'; exception when others then r := r || E'1 ok: an open section needs no allowance\n'; end;
    begin perform public.grant_section_override(v_stud.id, 1, 'A', 'no'); r := r || E'2 FAILED\n'; exception when others then r := r || E'2 ok: a reason is needed\n'; end;
    v_id := (public.grant_section_override(v_stud.id, 1, 'A', 'Needed to graduate on time')->>'id')::integer;
    r := r || E'3 ok: the Dean allows a closed section\n';
    begin perform public.grant_section_override(v_stud.id, 1, 'A', 'Same one again'); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: not twice\n'; end;
    begin insert into public.section_override (student_id, subject_id, section, academic_year, term, reason) values (v_stud.id, 1, 'A', 2026, 1, 'direct write'); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: no direct writes\n'; end;
    reset role;
    select count(*) into v_n from public.audit_log where action = 'GRANT_SECTION_OVERRIDE';
    r := r || case when v_n = 1 then E'6 ok: audit row\n' else E'6 FAILED\n' end;
    select count(*) into v_n from public.notification where user_id = v_stud.user_id and type = 'section_allowed';
    r := r || case when v_n = 1 then E'7 ok: student told\n' else E'7 FAILED\n' end;

    perform set_config('request.jwt.claims', json_build_object('sub', v_other)::text, true);
    set local role authenticated;
    begin perform public.grant_section_override(v_stud.id, 1, 'A', 'Wrong Dean'); r := r || E'8 FAILED\n'; exception when others then r := r || E'8 ok: another programme''s Dean refused\n'; end;
    select count(*) into v_n from public.section_override;
    r := r || case when v_n = 0 then E'9 ok: and cannot read\n' else E'9 FAILED\n' end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id)::text, true);
    set local role authenticated;
    select count(*) into v_n from public.section_override;
    reset role;
    r := r || case when v_n = 1 then E'10 ok: the student reads it\n' else E'10 FAILED\n' end;

    insert into public.request (student_id, prospectus_id, requested_term, requested_year) values (v_stud.id, 1, 1, 2026) returning id into v_req;
    insert into public.request_item (request_id, subject_id, offering_id) select v_req, subject_id, id from public.subject_offering where subject_id = 1 and section = 'A';
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean)::text, true);
    set local role authenticated;
    begin perform public.revoke_section_override(v_id); r := r || E'11 FAILED\n'; exception when others then r := r || E'11 ok: not while a plan holds it\n'; end;
    reset role;
    update public.request_item set status = 'rejected' where request_id = v_req;
    set local role authenticated;
    perform public.revoke_section_override(v_id);
    reset role;
    r := r || E'12 ok: cancelled once the subject is rejected\n';

    raise exception E'\nTEST 158 REPORT\n%', r;
end
$t$;
