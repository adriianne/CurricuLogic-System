do $t$
declare r text := '';
begin
    update public.prospectus set cmo = 'CMO No. 25 series of 2015' where id = 1;
    r := r || E'1 ok: a CMO reference is saved\n';
    update public.prospectus set cmo = null where id = 1;
    r := r || E'2 ok: and can be left empty\n';
    begin update public.prospectus set cmo = '   ' where id = 1; r := r || E'3 FAILED\n'; exception when others then r := r || E'3 ok: blank text refused\n'; end;
    begin update public.prospectus set cmo = repeat('x', 121) where id = 1; r := r || E'4 FAILED\n'; exception when others then r := r || E'4 ok: over 120 characters refused\n'; end;
    raise exception E'\nTEST 160 REPORT\n%', r;
end
$t$;
