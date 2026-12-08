-- 143_programme_name_once.sql
--
-- STATUS: APPLIED to the live database on 8 Dec 2026 (the owner said "yes apply db/143"), as a bug fix. Checked with a rolled-back test: every duplicate name refused, a programme keeps its own name, renames and new colleges still work, and the index refuses a direct duplicate insert.
--
-- WHY
--   registrar_save_program refused a programme code that was already used, and registrar_save_college refused a college name that
--   was already used (both ignoring capital letters), but nothing stopped the same programme NAME being used twice: a new code
--   with the same name, the same name in capitals in another college, or renaming one programme to another's name.
--
-- WHAT THIS DOES
--   1. registrar_save_program refuses a name already used by another programme (ignoring capitals and extra spaces). It applies
--      to adding and to editing; a programme keeping its own name is fine. Patched in place from the live definition, and the
--      patch is checked.
--   2. A unique index on the lower-cased, trimmed name, so two registrars saving the same name at the same moment cannot both
--      succeed. (Colleges already have the same kind of index, college_name_once.)
--   3. registrar_save_college's refusal no longer points at screens that no longer exist ("the dropdown", "the Colleges table").
--
-- Nothing live had a duplicate name when this was written, so the index can be created.
--
-- TO UNDO: db/143_rollback.sql

do $mig$
declare
    d text;
    marker constant text := 'db/143: a programme name is used once';
    anchor constant text := 'if p_id is not null then';
    old_msg constant text := 'Choose it from the dropdown, or rename it in the Colleges table.';
begin
    d := pg_get_functiondef('public.registrar_save_program'::regproc);
    if d not like '%' || marker || '%' then
        if (length(d) - length(replace(d, anchor, ''))) / length(anchor) <> 1 then
            raise exception 'db/143: the place to add the check in registrar_save_program was not found exactly once, nothing was changed.';
        end if;
        d := replace(d, anchor,
            '-- ' || marker || '. A programme keeps its own name when it is edited.
    if exists (select 1 from public.program pr where lower(btrim(pr.name)) = lower(v_name) and pr.id is distinct from p_id) then
        raise exception ''The programme name "%" is already in use. Use a different name, or change the programme that has it.'', v_name using errcode = ''23505'';
    end if;

    ' || anchor);
        execute d;
    end if;

    d := pg_get_functiondef('public.registrar_save_college'::regproc);
    if position(old_msg in d) > 0 then
        execute replace(d, old_msg, 'Find its card on the page, or rename it there.');
    end if;
end
$mig$;

create unique index if not exists program_name_once on public.program (lower(btrim(name)));
