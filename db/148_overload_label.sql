-- 148_overload_label.sql
--
-- STATUS: APPLIED to the live database on 11 Dec 2026 (the owner said "go ahead"). Checked with db/tools/test_148.sql: 9 of 9 ok (rolled back).
--
-- WHY
--   db/147 added request.overload_request_id and request.overload_units, and submit-advising-request was to set them after a plan that
--   uses the Dean's approved extra units is saved. But that function runs with the STUDENT'S OWN permissions, and a student has no
--   update permission on request (only the adviser and the Registrar do). The update would have saved nothing, and the plan would never
--   carry the label "Approved overload plan". Found while testing locally on 11 Dec 2026, before any student used it.
--
-- WHAT THIS ADDS
--   label_overload_request(request id, units): a student labels THEIR OWN plan with the extra units it uses. It checks that the plan is
--   theirs, is for the current term and is not labelled yet, that the Dean approved an overload for them this term, and that the plan
--   does not claim more extra units than were approved. It writes nothing else.
--   (The server still decides in submit-advising-request whether a plan is over the limit and how far; this only records it.)
--
-- TO UNDO: db/148_rollback.sql.

begin;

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

commit;
