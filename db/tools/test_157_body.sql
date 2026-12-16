do $t$
declare r text := ''; v_p integer;
begin
    insert into public.program (code, name) values ('TST', 'Test') returning id into v_p;
    insert into public.prospectus (program_id) values (v_p);
    r := r || E'1 ok: a version needs no label\n';
    insert into public.prospectus (program_id, label) values (v_p, 'CHED CMO revision');
    r := r || E'2 ok: a label is saved\n';
    begin
        insert into public.prospectus (program_id, label) values (v_p, '   ');
        r := r || E'3 FAILED\n';
    exception when check_violation then r := r || E'3 ok: a blank label is refused\n'; end;
    begin
        insert into public.prospectus (program_id, label) values (v_p, repeat('x', 81));
        r := r || E'4 FAILED\n';
    exception when check_violation then r := r || E'4 ok: 81 characters are refused\n'; end;
    raise exception E'REPORT\n%', r;
end $t$;
