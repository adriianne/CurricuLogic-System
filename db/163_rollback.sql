-- 163_rollback.sql -- undoes db/163_dean_subject_credits.sql: crediting is the Registrar's alone again.
begin;
drop function if exists public.save_subject_equivalent(integer, text, text, integer);
drop function if exists public.remove_subject_equivalent(integer);
drop function if exists public._equivalent_allowed(integer);
do $patch$
declare fn record; d text;
begin
    for fn in select p.oid, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace
              and p.proname in ('_credit_subject_core', 'registrar_credit_many', 'registrar_revoke_credit', 'registrar_set_student_type', 'curriculum_student_count') loop
        d := pg_get_functiondef(fn.oid);
        d := replace(d, 'v_prog = any (public.my_registrar_programs() || public.my_department_programs())', 'v_prog = any (public.my_registrar_programs())');
        d := replace(d, 'public.credit_role() is null', 'not exists (select 1 from public.registrar_staff where user_id = auth.uid() and is_approved)');
        d := replace(d, 'public.credit_role(p_student) is null', 'not public.is_registrar_of_student(p_student)');
        d := replace(d, 'public.credit_role(v_c.student_id) is null', 'not public.is_registrar_of_student(v_c.student_id)');
        d := replace(d, 'auth.uid(), public.credit_role(),', 'auth.uid(), ''registrar_staff'',');
        d := replace(d, 'v_stud.program_id, case when public.credit_role() = ''department_staff'' then ''registrar'' else ''dept'' end,', 'v_stud.program_id, ''dept'',');
        d := replace(d, 'Only the Registrar or the Dean can', 'Only the Registrar can');
        execute d;
    end loop;
end
$patch$;
drop function if exists public.credit_role(uuid);
commit;
