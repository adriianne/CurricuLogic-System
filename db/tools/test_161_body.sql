do $t$
declare r text := '';
begin
    update public.prospectus set program_title = 'Bachelor of Science in Information Technology (BSIT)' where id = 1;
    r := r || E'1 ok: a programme name is saved\n';
    update public.prospectus set program_title = null where id = 1;
    r := r || E'2 ok: and can be left empty\n';
    begin update public.prospectus set program_title = '   ' where id = 1; r := r || E'3 FAILED\n'; exception when others then r := r || E'3 ok: blank text refused\n'; end;
    begin update public.prospectus set program_title = repeat('x', 161) where id = 1; r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: over 160 characters refused\n'; end;
    raise exception E'\nTEST 161 REPORT\n%', r;
end
$t$;
