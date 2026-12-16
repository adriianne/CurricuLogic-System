do $t$
declare
    r text := ''; v_dean uuid := '00000000-0000-0000-0000-0000000000b1'; v_other uuid := '00000000-0000-0000-0000-0000000000b2';
    v_stud public.university_student%rowtype; v_old int; v_draft int; v_a int; v_b int; v_na int; v_j jsonb; v_n int;
begin
    alter table public.prospectus add column if not exists published_at timestamptz;
    alter table public.prospectus add column if not exists retired_at timestamptz;
    select * into v_stud from public.university_student where student_id = '24000001';
    select id into v_a from public.subject where prospectus_id = 1 and code = 'CS 101';
    select id into v_b from public.subject where prospectus_id = 1 and code = 'CS 102';
    insert into public.prospectus (program_id, is_active, academic_year, published_at) values (1, false, 2018, now()) returning id into v_old;
    insert into public.subject (prospectus_id, code, title, units, year_level, term) values (v_old, 'cs101', 'same course', 3, 1, 1) returning id into v_na;
    insert into public.prospectus (program_id, is_active, academic_year) values (1, false, 2019) returning id into v_draft;
    delete from public.request where student_id = v_stud.id;
    delete from public.overload_request where student_id = v_stud.id;
    delete from public.academic_record where student_id = v_stud.id;
    insert into public.academic_record (student_id, subject_id, grade, status, taken_year, taken_term)
    values (v_stud.id, v_a, '1.5', 'PASSED', 2024, 1), (v_stud.id, v_b, '2.0', 'PASSED', 2024, 1);

    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    select count(*) into v_n from public.dean_curriculum_targets(v_stud.id) t where t.prospectus_id = v_old and t.carried = 1 and t.left_behind = 1;
    r := r || case when v_n = 1 then E'1 ok: the list says 1 carries over and 1 does not\n' else E'1 FAILED\n' end;
    begin perform public.dean_change_curriculum(v_stud.id, v_draft); r := r || E'2 FAILED\n'; exception when others then r := r || E'2 ok: a draft is refused\n'; end;
    begin perform public.dean_change_curriculum(v_stud.id, 2); r := r || E'3 FAILED\n'; exception when others then r := r || E'3 ok: another programme is refused\n'; end;
    insert into public.request (student_id, prospectus_id, requested_year, requested_term) values (v_stud.id, 1, 2026, 1);
    begin perform public.dean_change_curriculum(v_stud.id, v_old); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: a waiting plan is refused\n'; end;
    delete from public.request where student_id = v_stud.id;
    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    begin perform public.dean_change_curriculum(v_stud.id, v_old); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: a Dean of another programme is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);
    begin perform public.dean_change_curriculum(v_stud.id, v_old); r := r || E'6 FAILED\n'; exception when others then r := r || E'6 ok: the Registrar is refused here\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    v_j := public.dean_change_curriculum(v_stud.id, v_old);
    r := r || case when (v_j->>'carried')::int = 1 and (v_j->>'left')::int = 1
                    and (select prospectus_id from public.university_student where id = v_stud.id) = v_old then E'7 ok: the student moved\n' else E'7 FAILED\n' end;
    r := r || case when exists (select 1 from public.academic_record where student_id = v_stud.id and subject_id = v_na and grade = '1.5')
                    and exists (select 1 from public.academic_record where student_id = v_stud.id and subject_id = v_b) then E'8 ok: the grade followed the code; the other stayed\n' else E'8 FAILED\n' end;
    perform public.dean_change_curriculum(v_stud.id, 1);
    select count(*) into v_n from public.academic_record where student_id = v_stud.id and subject_id in (v_a, v_b);
    r := r || case when v_n = 2 then E'9 ok: moving back restores both\n' else E'9 FAILED\n' end;
    update public.university_student set prospectus_id = null where id = v_stud.id;
    v_j := public.dean_change_curriculum(v_stud.id, v_old);
    r := r || case when (v_j->>'carried')::int = 1 then E'10 ok: a student with no curriculum of their own carries grades too\n' else E'10 FAILED\n' end;
    raise exception E'\nTEST 165 REPORT\n%', r;
end
$t$;
