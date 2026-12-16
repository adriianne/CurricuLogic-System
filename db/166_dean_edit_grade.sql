-- 166_dean_edit_grade.sql
--
-- STATUS: APPLIED to the live database on 17 Dec 2026 (the owner said yes). Tried on a laptop first (run_local 166 --with=150,151,163: 9 of 9 ok).
--
-- WHY
--   The Dean can correct one mistyped grade on a student's page (asked 17 Dec 2026), without preparing a file again.
--
-- WHAT
--   dean_edit_grade(record, grade)  the Dean of the student's programme only; a taken subject (a credit is changed on the credit screen);
--       1.0 to 5.0 (3.0 and below passes) or DRP/W; the old and new values go to the audit log and the student is told.
--
-- Roll back: drop function public.dean_edit_grade(integer, text);

begin;

create or replace function public.dean_edit_grade(p_record_id integer, p_grade text)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp'
as $function$
declare
    v_rec    public.academic_record%rowtype;
    v_stud   public.university_student%rowtype;
    v_text   text := upper(btrim(coalesce(p_grade, '')));
    v_points numeric(3,2);
    v_status text;
    v_code   text;
begin
    if auth.uid() is null or public.credit_role() is distinct from 'department_staff' then
        raise exception 'Only the Dean can correct a grade here.' using errcode = '42501';
    end if;
    select * into v_rec from public.academic_record where id = p_record_id for update;
    if not found or not public.is_department_of_student(v_rec.student_id) then
        raise exception 'That grade was not found in your programme.' using errcode = 'P0002';
    end if;
    if v_rec.record_source <> 'taken' then
        raise exception 'This subject was credited. Change it on the Subject Credits page.' using errcode = '22023';
    end if;

    if v_text in ('DRP', 'DROP', 'DROPPED', 'W', 'WD', 'WITHDRAWN', 'UW') then
        v_status := 'DROPPED';
    else
        if v_text ~ '^[0-9]+,[0-9]+$' then v_text := replace(v_text, ',', '.'); end if;
        if v_text !~ '^[0-9]{1,2}(\.[0-9]{1,2})?$' or v_text::numeric < 1 or v_text::numeric > 5 then
            raise exception 'Type a grade from 1.0 to 5.0, or DRP for a dropped subject.' using errcode = '22023';
        end if;
        v_points := v_text::numeric;
        v_status := case when v_points <= 3 then 'PASSED' else 'FAILED' end;
    end if;
    if v_status is not distinct from v_rec.status::text and v_points is not distinct from v_rec.grade_points then
        raise exception 'That is already the grade on file.' using errcode = '22023';
    end if;

    update public.academic_record
       set grade = v_text, grade_points = v_points, status = v_status, updated_at = now()
     where id = p_record_id;

    select * into v_stud from public.university_student where id = v_rec.student_id;
    select code into v_code from public.subject where id = v_rec.subject_id;
    insert into public.audit_log (actor_id, actor_role, action, table_name, record_id, old_values, new_values)
    values (auth.uid(), 'department_staff', 'CORRECT_GRADE', 'academic_record', p_record_id::text,
            jsonb_build_object('student_id', v_stud.student_id, 'subject', v_code, 'grade', v_rec.grade, 'status', v_rec.status),
            jsonb_build_object('student_id', v_stud.student_id, 'subject', v_code, 'grade', v_text, 'status', v_status));
    if v_stud.user_id is not null then
        insert into public.notification (user_id, type, title, message)
        values (v_stud.user_id, 'grade_corrected', 'A grade was corrected',
                left('The Dean corrected your grade in ' || coalesce(v_code, 'a subject') || ' from ' || coalesce(v_rec.grade, 'none')
                     || ' to ' || v_text || '.', 1000));
    end if;
    return jsonb_build_object('ok', true, 'grade', v_text, 'status', v_status);
end;
$function$;
revoke all on function public.dean_edit_grade(integer, text) from public, anon;
grant execute on function public.dean_edit_grade(integer, text) to authenticated;

commit;
