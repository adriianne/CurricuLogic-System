-- 162_subject_code_digit_start.sql
--
-- STATUS: APPLIED to the live database on 16 Dec 2026.
--
-- WHY
--   16 Dec 2026: the Animation prospectus prints codes such as "2DN 111". db/062 and update_subject only allowed a
--   code that starts with a letter, so such a curriculum could not be saved.
--
-- WHAT CHANGES
--   A code may start with a letter OR a number, and must still contain a letter ("111" stays refused). Everything
--   else about the shape is unchanged. Existing codes all pass the wider rule.
--
-- TO UNDO: db/162_rollback.sql (fails while a number-first code is saved).

begin;

alter table public.subject drop constraint if exists subject_code_shape;
alter table public.subject add constraint subject_code_shape
    check (code ~ '^(?=.*[A-Z])[A-Z0-9][A-Z0-9 _-]*$' and char_length(code) <= 20 and code = btrim(code) and code !~ '  ');

CREATE OR REPLACE FUNCTION public.update_subject(target_id integer, p_code text, p_title text, p_lec numeric, p_lab numeric, p_year integer DEFAULT NULL::integer, p_term integer DEFAULT NULL::integer, p_category text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
    v_staff   uuid;
    v_old     record;
    v_program integer;
    v_units   numeric;
begin
    select id into v_staff from department_staff
    where user_id = auth.uid() and is_approved;

    if v_staff is null then
        raise exception 'Only Department Staff can edit a subject.'
            using errcode = '42501';
    end if;

    select * into v_old from subject where id = target_id;
    if v_old.id is null then
        raise exception 'No such subject.' using errcode = '22023';
    end if;

    select program_id into v_program from prospectus where id = v_old.prospectus_id;
    if not public.department_covers_program(v_program) then
        raise exception 'You can only edit a subject of your own programme.'
            using errcode = '42501';
    end if;

    if coalesce(trim(p_code), '') = '' then
        raise exception 'Code is required.' using errcode = '22023';
    end if;

    if trim(p_code) !~ '^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9 _-]*$' then
        raise exception 'Code must start with a letter or a number, and contain a letter.' using errcode = '22023';
    end if;

    if coalesce(trim(p_title), '') = '' then
        raise exception 'Title is required.' using errcode = '22023';
    end if;

    if p_title !~ '[A-Za-z]' then
        raise exception 'Title must contain words, not only numbers.'
            using errcode = '22023';
    end if;

    v_units := coalesce(p_lec, 0) + coalesce(p_lab, 0);
    if v_units <= 0 then
        raise exception 'Units must be more than zero.' using errcode = '22023';
    end if;

    if exists (
        select 1 from subject
        where prospectus_id = v_old.prospectus_id
          and upper(code) = upper(trim(p_code))
          and id <> target_id
    ) then
        raise exception 'Another subject in this curriculum year already uses %',
            upper(trim(p_code)) using errcode = '23505';
    end if;

    update subject
    set code       = upper(trim(p_code)),
        title      = trim(p_title),
        lec_units  = coalesce(p_lec, 0),
        lab_units  = coalesce(p_lab, 0),
        units      = v_units,
        year_level = p_year,
        term       = p_term,
        category   = coalesce(p_category, category),
        updated_at = now()
    where id = target_id;

    insert into audit_log (actor_id, actor_role, action, table_name, record_id,
                           old_values, new_values)
    values (auth.uid(), 'department_staff', 'UPDATE_SUBJECT', 'subject',
            target_id::text,
            jsonb_build_object('code', v_old.code, 'title', v_old.title,
                               'units', v_old.units, 'lec', v_old.lec_units,
                               'lab', v_old.lab_units,
                               'year', v_old.year_level, 'term', v_old.term),
            jsonb_build_object('code', upper(trim(p_code)), 'title', trim(p_title),
                               'units', v_units, 'lec', coalesce(p_lec, 0),
                               'lab', coalesce(p_lab, 0),
                               'year', p_year, 'term', p_term));

    return jsonb_build_object(
        'done', true,
        'code', upper(trim(p_code)),
        'code_changed', upper(v_old.code) is distinct from upper(trim(p_code)),
        'records', (select count(*) from academic_record where subject_id = target_id)
    );
end;
$function$;

commit;
