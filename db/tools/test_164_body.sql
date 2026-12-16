do $t$
declare r text := ''; v_new int; v_old int; v_empty int; v_ret int; v_future int; v_n int;
begin
    alter table public.prospectus add column if not exists published_at timestamptz;
    alter table public.prospectus add column if not exists retired_at timestamptz;
    alter table public.prospectus add column if not exists updated_at timestamptz;
    update public.system_config set current_academic_year = 2026;
    select id into v_new from public.prospectus where program_id = 1 and is_active;
    update public.prospectus set academic_year = 2024 where id = v_new;
    insert into public.prospectus (program_id, is_active, academic_year) values (1, false, 2018) returning id into v_old;
    insert into public.subject (prospectus_id, code, title, units, year_level, term) values (v_old, 'OLD 1', 'Old subject', 3, 1, 1);
    insert into public.prospectus (program_id, is_active, academic_year) values (1, false, 2019) returning id into v_empty;
    insert into public.prospectus (program_id, is_active, academic_year, retired_at) values (1, false, 2017, now()) returning id into v_ret;
    insert into public.prospectus (program_id, is_active, academic_year) values (1, false, 2030) returning id into v_future;
    insert into public.subject (prospectus_id, code, title, units, year_level, term) values (v_ret, 'R 1', 'x', 3, 1, 1), (v_future, 'F 1', 'x', 3, 1, 1);

    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1', 'role', 'authenticated')::text, true);
    perform public.activate_prospectus(v_old);
    select count(*) into v_n from public.prospectus where program_id = 1 and is_active;
    r := r || case when v_n = 1 and (select is_active from public.prospectus where id = v_old) then E'1 ok: an older curriculum becomes the only active one\n' else E'1 FAILED\n' end;
    perform public.activate_prospectus(v_new);
    r := r || case when (select is_active from public.prospectus where id = v_new) then E'2 ok: and it can be switched back\n' else E'2 FAILED\n' end;
    begin perform public.activate_prospectus(v_empty); r := r || E'3 FAILED\n'; exception when others then r := r || E'3 ok: no subjects is refused\n'; end;
    begin perform public.activate_prospectus(v_ret); r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: retired is refused\n'; end;
    begin perform public.activate_prospectus(v_future); r := r || E'5 FAILED\n'; exception when others then r := r || E'5 ok: a year that has not started is refused\n'; end;
    perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b2', 'role', 'authenticated')::text, true);
    begin perform public.activate_prospectus(v_old); r := r || E'6 FAILED\n'; exception when others then r := r || E'6 ok: a Dean of another programme is refused\n'; end;
    raise exception E'\nTEST 164 REPORT\n%', r;
end
$t$;
