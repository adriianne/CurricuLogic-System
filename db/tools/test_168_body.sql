do $t$
declare r text := ''; v_stud public.university_student%rowtype; v_j jsonb;
begin
    alter table public.prospectus add column if not exists published_at timestamptz;
    select * into v_stud from public.university_student where student_id = '24000001';
    update public.subject set year_level = 4 where prospectus_id = 1 and code = 'CS 102';
    update public.university_student set year_level = 2, prospectus_id = 1 where id = v_stud.id;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);
    perform public.dean_set_year_level(v_stud.id, 3);
    r := r || case when (select year_level from public.university_student where id = v_stud.id) = 3 then E'1 ok: the Registrar sets the level\n' else E'1 FAILED\n' end;
    r := r || case when (select actor_role from public.audit_log where action = 'SET_YEAR_LEVEL' order by id desc limit 1) = 'registrar_staff'
                    and (select message from public.notification order by id desc limit 1) like 'The Registrar%' then E'2 ok: the log and the notice name the Registrar\n' else E'2 FAILED\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1', 'role', 'authenticated')::text, true);
    perform public.dean_set_year_level(v_stud.id, 4);
    r := r || case when (select message from public.notification order by id desc limit 1) like 'The Dean%' then E'3 ok: the Dean still can\n' else E'3 FAILED\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b2', 'role', 'authenticated')::text, true);
    begin perform public.dean_set_year_level(v_stud.id, 2); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: a Dean of another programme is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_stud.user_id, 'role', 'authenticated')::text, true);
    begin perform public.dean_set_year_level(v_stud.id, 2); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: the student is refused\n'; end;
    raise exception E'\nTEST 168 REPORT\n%', r;
end
$t$;
