-- 152_credit_many.sql
--
-- STATUS: APPLIED to the live database on 13 Dec 2026 (the owner said yes). Tried on a laptop first (node db/tools/run_local.mjs 152 --with=150: 15 of 15 ok; the db/150 and db/151 tests still pass with it),
-- then a live rule check on a real Registrar, student and Dean, rolled back (10 of 10 ok; no row left behind, grade fingerprint unchanged).
--
-- WHY
--   A transferee brings a whole transcript: 30 to 50 subjects. db/150 credits one subject per call, and each call tells the student and the
--   Dean. Crediting a transcript that way would send 50 notices to the student and 50 to the Dean.
--
-- WHAT
--   1. _credit_subject_core(..., p_quiet)   the body of registrar_credit_subject (db/150), moved here with one extra argument. p_quiet = true
--                                           leaves out the two notices. Every check, every row and every audit entry is the same.
--   2. registrar_credit_subject(...)        the same signature and result as before; it now calls the core with p_quiet = false. Nothing changes
--                                           for a single credit.
--   3. registrar_credit_many(student, kind, origin, reason, items)
--                                           credits a list in one call. items = [{subject_id, old_code, old_title, number, old_subject_id}], 1 to 80.
--                                           Each item stands alone: one that is refused (already passed, wrong curriculum, bad number) is reported and
--                                           the rest go on. At the end the student gets ONE notice and the Dean gets ONE notice, and one audit entry
--                                           records the whole upload. Returns { credited, failed: [{ old_code, message }] }.
--
-- Roll back with db/152_rollback.sql (it puts the db/150 version of registrar_credit_subject back).

begin;

create or replace function public._credit_subject_core(
    p_student uuid, p_subject_id integer, p_origin_kind text, p_origin_name text, p_old_code text, p_old_title text,
    p_number numeric, p_reason text, p_remember boolean, p_old_subject_id integer, p_quiet boolean)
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

    if not coalesce(p_quiet, false) then
        if v_stud.user_id is not null then
            insert into public.notification (user_id, type, title, message)
            values (v_stud.user_id, 'credit_added', 'A subject was credited to you',
                    left(v_subj.code || ' ' || v_subj.title || ' was credited from ' || v_origin || '. It now counts as passed.', 1000));
        end if;
        perform public._credit_tell(v_stud.program_id, 'dept', 'credit_added', 'A subject was credited',
                v_stud.first_name || ' ' || v_stud.last_name || ' was credited ' || v_subj.code || ' (from ' || v_origin || ').');
    end if;
    return jsonb_build_object('ok', true, 'credit_id', v_id, 'record_id', v_rec);
end;
$function$;
revoke all on function public._credit_subject_core(uuid, integer, text, text, text, text, numeric, text, boolean, integer, boolean) from public, anon, authenticated;

create or replace function public.registrar_credit_subject(
    p_student uuid, p_subject_id integer, p_origin_kind text, p_origin_name text, p_old_code text, p_old_title text,
    p_number numeric, p_reason text, p_remember boolean default true, p_old_subject_id integer default null)
returns jsonb
language sql
security definer
set search_path to 'public', 'pg_temp'
as $function$
    select public._credit_subject_core(p_student, p_subject_id, p_origin_kind, p_origin_name, p_old_code, p_old_title,
                                       p_number, p_reason, p_remember, p_old_subject_id, false);
$function$;
revoke all on function public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer) from public, anon;
grant execute on function public.registrar_credit_subject(uuid, integer, text, text, text, text, numeric, text, boolean, integer) to authenticated;

create or replace function public.registrar_credit_many(p_student uuid, p_origin_kind text, p_origin_name text, p_reason text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
    v_stud   public.university_student%rowtype;
    v_item   jsonb;
    v_ok     integer := 0;
    v_failed jsonb := '[]'::jsonb;
    v_origin text := public._credit_text(p_origin_name, 2, 120);
begin
    if auth.uid() is null or not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved) then
        raise exception 'Only the Registrar can credit subjects.' using errcode = '42501';
    end if;
    select * into v_stud from public.university_student where id = p_student;
    if not found or not public.is_registrar_of_student(p_student) then
        raise exception 'That student was not found in your programme.' using errcode = 'P0002';
    end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
        raise exception 'There is nothing to credit.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_items) > 80 then
        raise exception 'Credit at most 80 subjects at a time.' using errcode = '22023';
    end if;

    for v_item in select * from jsonb_array_elements(p_items) loop
        begin
            perform public._credit_subject_core(
                p_student, nullif(v_item->>'subject_id', '')::integer, p_origin_kind, p_origin_name,
                v_item->>'old_code', v_item->>'old_title', nullif(v_item->>'number', '')::numeric,
                p_reason, true, nullif(v_item->>'old_subject_id', '')::integer, true);
            v_ok := v_ok + 1;
        exception when others then
            v_failed := v_failed || jsonb_build_array(jsonb_build_object('old_code', coalesce(v_item->>'old_code', ''), 'message', sqlerrm));
        end;
    end loop;

    if v_ok > 0 then
        insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, new_values)
        values (auth.uid(), 'registrar_staff', 'CREDIT_SUBJECTS_BULK', 'university_student', p_student::text,
                jsonb_build_object('student_id', v_stud.student_id, 'from', v_origin, 'credited', v_ok, 'refused', jsonb_array_length(v_failed)));
        if v_stud.user_id is not null then
            insert into public.notification (user_id, type, title, message)
            values (v_stud.user_id, 'credit_added', v_ok || ' subject' || case when v_ok = 1 then ' was' else 's were' end || ' credited to you',
                    left(v_ok || ' subject' || case when v_ok = 1 then '' else 's' end || ' from ' || coalesce(v_origin, 'your earlier studies') || ' now count as passed. See your academic record.', 1000));
        end if;
        perform public._credit_tell(v_stud.program_id, 'dept', 'credit_added', v_ok || ' subject' || case when v_ok = 1 then '' else 's' end || ' credited',
                v_stud.first_name || ' ' || v_stud.last_name || ' was credited ' || v_ok || ' subject' || case when v_ok = 1 then '' else 's' end
                || ' (from ' || coalesce(v_origin, 'earlier studies') || ').');
    end if;
    return jsonb_build_object('ok', true, 'credited', v_ok, 'failed', v_failed);
end;
$function$;
revoke all on function public.registrar_credit_many(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.registrar_credit_many(uuid, text, text, text, jsonb) to authenticated;

commit;
