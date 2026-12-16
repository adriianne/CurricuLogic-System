do $t$
declare r text := ''; v_dean uuid := '00000000-0000-0000-0000-0000000000b1'; v_other uuid := '00000000-0000-0000-0000-0000000000b2';
    v_stud public.university_student%rowtype; v_j jsonb;
begin
    alter table public.prospectus add column if not exists published_at timestamptz;
    select * into v_stud from public.university_student where student_id = '24000001';
    update public.subject set year_level = 4 where prospectus_id = 1 and code = 'CS 102';
    update public.university_student set year_level = 2, prospectus_id = 1 where id = v_stud.id;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    perform public.dean_set_year_level(v_stud.id, 1);
    r := r || case when (select year_level from public.university_student where id = v_stud.id) = 1 then E'1 ok: a lower level is set\n' else E'1 FAILED\n' end;
    perform public.sync_student_year_level(v_stud.id);
    r := r || case when (select year_level from public.university_student where id = v_stud.id) = 1 then E'2 ok: the grades do not push it back up\n' else E'2 FAILED\n' end;
    v_j := public.dean_year_level(v_stud.id);
    r := r || case when (v_j->>'locked')::boolean and (v_j->>'computed')::int = 2 and (v_j->>'last')::int = 4 then E'3 ok: the card can show locked, computed and last year\n' else E'3 FAILED\n' end;
    begin perform public.dean_set_year_level(v_stud.id, 5); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: past the last year is refused\n'; end;
    perform public.dean_set_year_level(v_stud.id, null);
    r := r || case when (select year_level = 2 and not year_level_locked from public.university_student where id = v_stud.id) then E'5 ok: automatic follows the grades again\n' else E'5 FAILED\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
    begin perform public.dean_set_year_level(v_stud.id, 3); r := r || E'6 FAILED\n'; exception when others then r := r || E'6 ok: a Dean of another programme is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a1', 'role', 'authenticated')::text, true);
    begin perform public.dean_set_year_level(v_stud.id, 3); r := r || E'7 FAILED\n'; exception when others then r := r || E'7 ok: the Registrar is refused\n'; end;
    r := r || case when (select count(*) from public.audit_log where action = 'SET_YEAR_LEVEL') = 2 then E'8 ok: both changes are in the audit log\n' else E'8 FAILED\n' end;
    perform set_config('request.jwt.claims', json_build_object('sub', v_dean, 'role', 'authenticated')::text, true);
    perform public.dean_set_year_level(v_stud.id, 4);
    update public.university_student set program_id = 2 where id = v_stud.id;
    r := r || case when (select not year_level_locked from public.university_student where id = v_stud.id) then E'9 ok: a programme move clears the lock\n' else E'9 FAILED\n' end;
    raise exception E'\nTEST 167 REPORT\n%', r;
end
$t$;
