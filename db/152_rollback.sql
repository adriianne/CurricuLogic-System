-- 152_rollback.sql
-- Puts registrar_credit_subject back to its db/150 form (notices inside it) and removes the bulk function and the core.
-- Credits already made stay.

begin;

drop function if exists public.registrar_credit_many(uuid, text, text, text, jsonb);

create or replace function public.registrar_credit_subject(
    p_student uuid, p_subject_id integer, p_origin_kind text, p_origin_name text, p_old_code text, p_old_title text,
    p_number numeric, p_reason text, p_remember boolean default true, p_old_subject_id integer default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud   public.university_student%rowtype;
    v_subj   public.subject%rowtype;
    v_kind   text := lower(btrim(coalesce(p_origin_kind, '')));
    v_origin text := public._credit_text(p_origin_name, 2, 120);
    v_code   text := upper(public._credit_text(p_old_code, 1, 30));
    v_title  text := public._credit_text(p_old_title, 2, 150);
    v_reason text := public._credit_text(p_reason, 5, 300);
    v_id     integer;
    v_rec    integer;
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can credit a subject.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_kind not in ('school', 'programme') then raise exception 'Say whether it comes from another school or another programme.' using errcode = '22023'; end if;
    if v_origin is null then raise exception 'Give the school or programme it comes from (2 to 120 characters).' using errcode = '22023'; end if;
    if v_code is null then raise exception 'Give the old subject code (up to 30 characters).' using errcode = '22023'; end if;
    if v_title is null then raise exception 'Give the old subject title (2 to 150 characters).' using errcode = '22023'; end if;
    if v_reason is null or char_length(regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 3 then
        raise exception 'Give the reason, in words (5 to 300 characters).' using errcode = '22023';
    end if;
    if p_number is not null and (p_number < 1 or p_number > 5) then raise exception 'The number must be between 1.00 and 5.00.' using errcode = '22023'; end if;

    select * into v_subj from public.subject where id = p_subject_id;
    if not found or v_subj.prospectus_id is distinct from v_stud.prospectus_id or not v_subj.is_active then
        raise exception 'That subject is not in this student''s curriculum.' using errcode = '22023';
    end if;
    if exists (select 1 from public.academic_record where student_id = p_student and subject_id = p_subject_id and status = 'PASSED') then
        raise exception 'The student has already passed this subject.' using errcode = '22023';
    end if;

    insert into public.subject_credit (student_id, subject_id, origin_kind, origin_name, old_code, old_title, old_subject_id,
                                       grade_number, reason, credited_by)
    values (p_student, p_subject_id, v_kind, v_origin, v_code, v_title, p_old_subject_id, p_number, v_reason, auth.uid())
    returning id into v_id;

    insert into public.academic_record (student_id, subject_id, grade, grade_points, status, taken_year, taken_term, record_source, credit_id)
    values (p_student, p_subject_id, 'CRD', p_number, 'PASSED', null, null, 'credited', v_id)
    returning id into v_rec;
    update public.subject_credit set record_id = v_rec where id = v_id;

    if coalesce(p_remember, true) then
        insert into public.subject_equivalent (old_code, old_title, subject_id, created_by)
        values (v_code, v_title, p_subject_id, auth.uid()) on conflict do nothing;
    end if;

    perform public.sync_student_year_level(p_student);

    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
    values (auth.uid(), 'registrar_staff', 'CREDIT_SUBJECT', 'subject_credit', v_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'subject', v_subj.code, 'from', v_origin, 'old_code', v_code, 'number', p_number, 'reason', v_reason));

    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'credit_added', 'A subject was credited to you',
                left(v_subj.code || ' ' || v_subj.title || ' was credited from ' || v_origin || '. It now counts as passed.', 1000));
    end if;
    perform public._credit_tell(v_stud.program_id, 'dept', 'credit_added', 'A subject was credited',
            v_stud.first_name || ' ' || v_stud.last_name || ' was credited ' || v_subj.code || ' (from ' || v_origin || ').');
    return jsonb_build_object('ok', true, 'credit_id', v_id, 'record_id', v_rec);
end;
$function$;
revoke all on function public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer) from public, anon;
grant execute on function public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer) to authenticated;

drop function if exists public._credit_subject_core(uuid, integer, text, text, text, text, numeric, text, boolean, integer, boolean);

commit;
