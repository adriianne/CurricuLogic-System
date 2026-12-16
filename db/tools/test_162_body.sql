do $t$
declare r text := ''; pid int; c text; n int := 0;
begin
    insert into public.program (code, name) values ('ZZ', 'test') returning id into pid;
    insert into public.prospectus (program_id) values (pid) returning id into pid;
    foreach c in array array['2DN 111', 'ENGL 101', 'CC-INTCOM11', '2DN-INTERN22'] loop
        n := n + 1; insert into public.subject (prospectus_id, code, title) values (pid, c, 'x'); r := r || n || ' ok: saved ' || c || E'\n';
    end loop;
    foreach c in array array['111', '-ENGL', '2DN  115', 'eng 1', ' 2DN 116'] loop
        n := n + 1;
        begin insert into public.subject (prospectus_id, code, title) values (pid, c, 'x'); r := r || n || ' FAILED: saved [' || c || E']\n';
        exception when check_violation then r := r || n || ' ok: refused [' || c || E']\n'; end;
    end loop;
    raise exception E'\nTEST 162 REPORT\n%', r;
end
$t$;
