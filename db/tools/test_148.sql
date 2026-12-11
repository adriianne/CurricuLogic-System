-- test_148.sql  -- the live check for db/148 (the overload label). Run as ONE batch: it applies the db/148 body INSIDE the batch, acts as real
-- student and anonymous roles, and ends by raising an exception with the results, so NOTHING is saved. 11 Dec 2026: 9 of 9 ok.

create or replace function public.label_overload_request(p_request_id integer, p_units integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_student public.university_student%rowtype;
    v_req     public.request%rowtype;
    v_ov      public.overload_request%rowtype;
    v_year    integer;
    v_term    integer;
begin
    select * into v_student from public.university_student where user_id = auth.uid();
    if auth.uid() is null or not found then
        raise exception 'Only a student can label their own plan.' using errcode = '42501';
    end if;
    select * into v_req from public.request where id = p_request_id and student_id = v_student.id for update;
    if not found then
        raise exception 'That plan was not found.' using errcode = 'P0002';
    end if;
    if v_req.overload_units is not null then
        raise exception 'This plan is already labelled.' using errcode = '22023';
    end if;

    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    if (v_req.requested_year is not null and v_req.requested_year is distinct from v_year)
       or (v_req.requested_term is not null and v_req.requested_term is distinct from v_term) then
        raise exception 'This plan is for another term.' using errcode = '22023';
    end if;

    select * into v_ov from public.overload_request
     where student_id = v_student.id and academic_year = v_year and term = v_term and status = 'approved';
    if not found then
        raise exception 'You have no approved overload this term.' using errcode = '22023';
    end if;
    if p_units is null or p_units < 1 or p_units > v_ov.approved_units then
        raise exception 'The plan cannot use more extra units than the Dean approved.' using errcode = '22023';
    end if;

    update public.request set overload_request_id = v_ov.id, overload_units = p_units where id = p_request_id;
    return jsonb_build_object('ok', true, 'overload_units', p_units);
end;
$function$;

revoke all on function public.label_overload_request(integer, integer) from public, anon;
grant execute on function public.label_overload_request(integer, integer) to authenticated;



do $t$
declare
    r text := '';
    v_s1 public.university_student%rowtype; v_s2 public.university_student%rowtype;
    v_year integer; v_term integer; v_ov integer; v_req1 integer; v_req2 integer; v_req3 integer; v_n integer; v_u integer; v_o integer;
begin
    select current_academic_year, current_term into v_year, v_term from public.system_config where id = 1;
    select * into v_s1 from public.university_student where is_approved and user_id is not null and prospectus_id is not null order by created_at limit 1;
    select * into v_s2 from public.university_student where is_approved and user_id is not null and id <> v_s1.id order by created_at desc limit 1;
    r := r || E'0 info: ' || v_s1.student_id || ' and ' || v_s2.student_id || E'\n';

    insert into public.overload_request (student_id, program_id, academic_year, term, subject_ids, requested_units, reason, status, approved_units)
    values (v_s1.id, v_s1.program_id, v_year, v_term, array[(select id from public.subject where prospectus_id = v_s1.prospectus_id limit 1)], 3, 'Test overload for the label', 'approved', 3)
    returning id into v_ov;
    insert into public.request (student_id, prospectus_id, requested_term, requested_year, status) values (v_s1.id, v_s1.prospectus_id, v_term, v_year, 'submitted') returning id into v_req1;
    insert into public.request (student_id, prospectus_id, requested_term, requested_year, status) values (v_s1.id, v_s1.prospectus_id, v_term, v_year, 'submitted') returning id into v_req2;
    insert into public.request (student_id, prospectus_id, requested_term, requested_year, status) values (v_s2.id, coalesce(v_s2.prospectus_id, v_s1.prospectus_id), v_term, v_year, 'submitted') returning id into v_req3;

    perform set_config('request.jwt.claims', json_build_object('sub', v_s1.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    update public.request set overload_units = 1 where id = v_req2;
    get diagnostics v_n = row_count;
    r := r || case when v_n = 0 then E'1 ok: a student cannot update a plan directly (0 rows), so a function is needed\n' else E'1 FAILED: updated ' || v_n || E'\n' end;

    perform public.label_overload_request(v_req1, 3);
    reset role;
    select overload_units, overload_request_id into v_u, v_o from public.request where id = v_req1;
    r := r || case when v_u = 3 and v_o = v_ov then E'2 ok: the student labels their own plan with 3 extra units\n' else E'2 FAILED: ' || coalesce(v_u::text, 'null') || E'\n' end;

    set local role authenticated;
    begin perform public.label_overload_request(v_req1, 3); r := r || E'3 label twice: ALLOWED (BAD)\n';
    exception when others then r := r || E'3 ok: a plan that is already labelled is refused\n'; end;
    begin perform public.label_overload_request(v_req2, 4); r := r || E'4 4 units: ALLOWED (BAD)\n';
    exception when others then r := r || E'4 ok: more extra units than the Dean approved is refused\n'; end;
    begin perform public.label_overload_request(v_req2, 0); r := r || E'5 0 units: ALLOWED (BAD)\n';
    exception when others then r := r || E'5 ok: 0 units is refused\n'; end;
    begin perform public.label_overload_request(v_req3, 3); r := r || E'6 other student plan: ALLOWED (BAD)\n';
    exception when others then r := r || E'6 ok: a student cannot label someone else''s plan\n'; end;
    reset role;

    update public.request set requested_year = v_year - 1 where id = v_req2;
    set local role authenticated;
    begin perform public.label_overload_request(v_req2, 3); r := r || E'7 other term: ALLOWED (BAD)\n';
    exception when others then r := r || E'7 ok: a plan for another term is refused\n'; end;
    reset role;

    perform set_config('request.jwt.claims', json_build_object('sub', v_s2.user_id, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.label_overload_request(v_req3, 3); r := r || E'8 no approval: ALLOWED (BAD)\n';
    exception when others then r := r || E'8 ok: a student with no approved overload cannot label a plan\n'; end;
    reset role;
    set local role anon;
    begin perform public.label_overload_request(v_req3, 3); r := r || E'9 anon: ALLOWED (BAD)\n';
    exception when others then r := r || E'9 ok: someone not signed in is refused\n'; end;
    reset role;

    raise exception E'\nTEST 148 REPORT\n%\n(everything above was rolled back)', r;
end
$t$;
