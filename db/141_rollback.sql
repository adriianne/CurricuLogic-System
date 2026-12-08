-- 141_rollback.sql  -- undoes db/141_registrar_sets_term.sql
-- After this the Administrator changes the term again (directly), and the Registrar cannot.
-- Put the Admin page's old "Change term" card back from git (features/admin/admindashboard.html and .js) at the same time.

create policy "only system admin can update system_config" on public.system_config
    for update to authenticated
    using (public.is_system_admin())
    with check (public.is_system_admin());

drop function if exists public.term_offering_count(integer, integer);
drop function if exists public.registrar_set_term(integer, integer);
