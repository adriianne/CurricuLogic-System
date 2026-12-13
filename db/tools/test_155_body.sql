do $t$
declare
    r text := '';
    v_reg uuid := '00000000-0000-0000-0000-0000000000a1';
    v_s uuid; v_txt text; v_prev text; v_why text; v_n integer;
begin
    select id into v_s from public.university_student where student_id = '24000003';
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    set local role authenticated;

    -- the first tag, from Regular, needs no reason
    perform public.registrar_set_student_type(v_s, 'transferee', null, null);
    reset role;
    select student_type into v_txt from public.university_student where id = v_s;
    r := r || case when v_txt = 'transferee' then E'1 ok: the first tag, set from Regular, needs no reason\n' else E'1 FAILED\n' end;

    -- changing a tag that is already set needs one
    set local role authenticated;
    begin perform public.registrar_set_student_type(v_s, 'shiftee', 'BS Information Systems', null); r := r || E'2 change with no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'2 ok: changing a set tag with no reason -> ' || sqlerrm || E'\n'; end;
    begin perform public.registrar_set_student_type(v_s, 'shiftee', 'BS Information Systems', '   '); r := r || E'3 blank reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'3 ok: a blank reason -> ' || sqlerrm || E'\n'; end;
    begin perform public.registrar_set_student_type(v_s, 'shiftee', 'BS Information Systems', '12345'); r := r || E'4 reason with no words: ALLOWED (BAD)\n';
    exception when others then r := r || E'4 ok: a reason with no words -> ' || sqlerrm || E'\n'; end;
    reset role;
    select student_type into v_txt from public.university_student where id = v_s;
    r := r || case when v_txt = 'transferee' then E'5 ok: nothing changed while the reason was missing\n' else E'5 FAILED\n' end;

    set local role authenticated;
    perform public.registrar_set_student_type(v_s, 'shiftee', 'BS Information Systems', 'Papers show a shift inside UC');
    reset role;
    select student_type, previous_program into v_txt, v_prev from public.university_student where id = v_s;
    select reason into v_why from public.student_type_log where student_id = v_s order by id desc limit 1;
    r := r || case when v_txt = 'shiftee' and v_prev = 'BS Information Systems' and v_why = 'Papers show a shift inside UC' then E'6 ok: with a reason it changes, and the reason is in the type log\n' else E'6 FAILED\n' end;

    -- changing only the programme a shiftee came from is also a change
    set local role authenticated;
    begin perform public.registrar_set_student_type(v_s, 'shiftee', 'BS Computer Science', null); r := r || E'7 programme change with no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: a new previous programme needs a reason -> ' || sqlerrm || E'\n'; end;
    -- saving exactly the same thing again is not a change
    perform public.registrar_set_student_type(v_s, 'shiftee', 'BS Information Systems', null);
    reset role;
    r := r || E'8 ok: saving the same type again needs nothing\n';

    -- and back to Regular is a change too
    set local role authenticated;
    begin perform public.registrar_set_student_type(v_s, 'regular', null, null); r := r || E'9 back to Regular with no reason: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: back to Regular needs a reason -> ' || sqlerrm || E'\n'; end;
    perform public.registrar_set_student_type(v_s, 'regular', null, 'The papers show a regular student');
    reset role;
    select student_type, previous_program into v_txt, v_prev from public.university_student where id = v_s;
    r := r || case when v_txt = 'regular' and v_prev is null then E'10 ok: back to Regular with a reason\n' else E'10 FAILED\n' end;
    select count(*) into v_n from public.student_type_log where student_id = v_s;
    r := r || case when v_n = 3 then E'11 ok: three entries in the type log (transferee, shiftee, regular)\n' else E'11 FAILED: ' || v_n || E'\n' end;

    -- the claim route and the Admin route are not affected
    r := r || E'12 info: confirming a student''s claim (db/154) and the Admin setting a fresh account (db/153) do not go through this rule\n';

    raise exception E'\nTEST 155 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
