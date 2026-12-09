-- test_144_real_students.sql  -- db/144 with REAL students: what each role can see before and after a programme with students is made inactive.
-- Rolled back at the end, so nothing is saved. Run after db/144 is applied. Expected: every "same" line says ok.
-- Personal details are never printed: only counts.

-- p_full: a student's own records, notices and requests as well. Staff roles are counted on the lists they use (students, programmes,
-- curricula, sections); counting every academic record for each of them is slow and says nothing more about this change.
create or replace function pg_temp.snap(p_uid uuid, p_prog integer, p_full boolean default false) returns text language plpgsql as $f$
declare s text;
begin
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select (select count(*) from public.university_student) || '/' ||
           (select count(*) from public.university_student where program_id = p_prog) || '/' ||
           (select count(*) from public.program) || '/' ||
           (select count(*) from public.prospectus) || '/' ||
           (select count(*) from public.subject_offering) || '/' ||
           case when p_full then (select count(*) from public.academic_record) || '/' || (select count(*) from public.notification) || '/' || (select count(*) from public.request) else '-' end
      into s;
    execute 'reset role';
    return s;
end $f$;

do $t$
declare
    r text := '';
    v_reg uuid; v_admin uuid; v_bsn integer; v_bsit integer;
    v_stu uuid; v_stu2 uuid; v_dean uuid; v_fac uuid;
    b_stu text; a_stu text; b_stu2 text; a_stu2 text; b_dean text; a_dean text; b_fac text; a_fac text; b_reg text; a_reg text; b_adm text; a_adm text;
    v_j jsonb; v_n_before integer; v_n_after integer; v_edp integer; v_open boolean;
begin
    select id into v_bsn  from public.program where code = 'BSN';
    select id into v_bsit from public.program where code = 'BSIT';
    select user_id into v_reg   from public.registrar_staff   where is_approved order by created_at limit 1;
    select user_id into v_admin from public.system_administrator order by created_at limit 1;
    select u.user_id into v_stu  from public.university_student u where u.program_id = v_bsn  and u.is_approved order by u.created_at limit 1;
    select u.user_id into v_stu2 from public.university_student u where u.program_id = v_bsit and u.is_approved order by u.created_at limit 1;
    select d.user_id into v_dean from public.department_staff d join public.department_program dp on dp.department_id = d.id where dp.program_id = v_bsn and d.is_approved order by d.created_at limit 1;
    select f.user_id into v_fac  from public.faculty_staff f join public.faculty_program fp on fp.faculty_id = f.id where fp.program_id = v_bsn and f.is_approved order by f.created_at limit 1;
    select count(*) into v_n_before from public.university_student where program_id = v_bsn;

    -- what each person sees BEFORE (students / students of the programme / programmes / curricula / sections / [student only: records / notices / requests])
    b_stu  := pg_temp.snap(v_stu,  v_bsn, true);
    b_stu2 := pg_temp.snap(v_stu2, v_bsit, true);
    b_dean := case when v_dean is null then null else pg_temp.snap(v_dean, v_bsn) end;
    b_fac  := case when v_fac  is null then null else pg_temp.snap(v_fac,  v_bsn) end;
    b_reg  := pg_temp.snap(v_reg,   v_bsn);
    b_adm  := pg_temp.snap(v_admin, v_bsn);

    -- the Registrar makes BSN (27 students) inactive
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    v_j := public.registrar_set_program_active(v_bsn, false, 'Test with real students');
    execute 'reset role';
    r := r || case when (v_j->>'students')::int = v_n_before and v_n_before > 0
                   then E'1 ok: the question would say ' || v_n_before || E' students stay as they are (the count is real, not zero)\n'
                   else E'1 FAILED: ' || v_j::text || ' vs ' || v_n_before || E'\n' end;
    select count(*) into v_n_after from public.university_student where program_id = v_bsn;
    r := r || case when v_n_after = v_n_before then E'2 ok: all ' || v_n_after || E' students of BSN are still there, none removed or moved\n' else E'2 FAILED: ' || v_n_before || ' -> ' || v_n_after || E'\n' end;
    r := r || case when exists (select 1 from public.program where id = v_bsn and not is_active) then E'3 ok: BSN is now inactive\n' else E'3 FAILED\n' end;

    -- and what each person sees AFTER
    a_stu  := pg_temp.snap(v_stu,  v_bsn, true);
    a_dean := case when v_dean is null then null else pg_temp.snap(v_dean, v_bsn) end;
    a_fac  := case when v_fac  is null then null else pg_temp.snap(v_fac,  v_bsn) end;
    a_reg  := pg_temp.snap(v_reg,   v_bsn);
    a_adm  := pg_temp.snap(v_admin, v_bsn);
    r := r || case when a_stu = b_stu  then E'4 ok: a BSN student sees exactly the same as before (' || a_stu || E')\n' else E'4 FAILED: ' || b_stu || ' -> ' || a_stu || E'\n' end;
    r := r || case when v_dean is null then E'5 n/a: no active Dean covers BSN yet\n'
                   when a_dean = b_dean then E'5 ok: the Dean of BSN sees exactly the same as before (' || a_dean || E')\n' else E'5 FAILED: ' || b_dean || ' -> ' || a_dean || E'\n' end;
    r := r || case when v_fac is null then E'6 n/a: no active Faculty covers BSN yet\n'
                   when a_fac = b_fac then E'6 ok: the Faculty adviser of BSN sees exactly the same as before (' || a_fac || E')\n' else E'6 FAILED: ' || b_fac || ' -> ' || a_fac || E'\n' end;
    r := r || case when a_reg = b_reg then E'7 ok: the Registrar sees exactly the same as before (' || a_reg || E')\n' else E'7 FAILED: ' || b_reg || ' -> ' || a_reg || E'\n' end;
    r := r || case when a_adm = b_adm then E'8 ok: the Administrator sees exactly the same as before (' || a_adm || E')\n' else E'8 FAILED: ' || b_adm || ' -> ' || a_adm || E'\n' end;

    -- BSIT: the students who are on the EDP list but have not registered yet
    select count(*) into v_edp from public.expected_student e
     where e.program_id = v_bsit and not exists (select 1 from public.university_student u where u.student_id = e.student_id);
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.registrar_set_program_active(v_bsit, false, 'Test with real students');
    execute 'reset role';
    a_stu2 := pg_temp.snap(v_stu2, v_bsit, true);
    r := r || case when a_stu2 = b_stu2 then E'9 ok: a BSIT student sees exactly the same as before (' || a_stu2 || E')\n' else E'9 FAILED: ' || b_stu2 || ' -> ' || a_stu2 || E'\n' end;
    select exists (select 1 from public.program p where p.id = v_bsit and p.is_active) into v_open;
    r := r || case when v_open then E'10 FAILED: BSIT should be closed to registration\n'
                   else E'10 info: with BSIT inactive, ' || v_edp || E' student(s) on its EDP list who have not registered yet would be refused until it is made active again (the registration guard checks this same condition)\n' end;

    -- and the same students can be switched back on, with nothing lost
    perform set_config('request.jwt.claims', json_build_object('sub', v_reg, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.registrar_set_program_active(v_bsn, true, null);
    perform public.registrar_set_program_active(v_bsit, true, null);
    execute 'reset role';
    r := r || case when (select count(*) from public.program where is_active) = 10 then E'11 ok: both made active again, all 10 programmes active, nothing lost\n' else E'11 FAILED\n' end;

    raise exception E'ROLLED BACK, nothing saved. RESULTS:\n%', r;
end $t$;
