-- create_super_admin.sql
--
-- RUN THIS YOURSELF, ONCE, in the Supabase SQL editor, after db/139_super_admin.sql is applied.
-- It makes the researchers' Super Admin account. Nobody but you should ever see the password: type it below, run, then
-- close the tab WITHOUT saving the query (do not commit this file with a real password in it).
--
-- The Super Admin is created separately from every Administrator. It can only create and stop University Administrators.
-- It cannot read students, grades, requests, schedules or backups.
--
-- Fill in the four values marked <<...>> and run the whole script.

do $do$
declare
    v_first   text := '<<First name>>';
    v_last    text := '<<Last name>>';
    v_email   text := lower('<<researcher e-mail>>');
    v_pass    text := '<<A strong password, 12+ characters with a letter, a number and a symbol>>';
    v_emp     text := 'SUP-01';
    v_uid     uuid := gen_random_uuid();
begin
    if v_first like '<<%' or v_last like '<<%' or v_email like '<<%' or v_pass like '<<%' then
        raise exception 'Fill in the four <<...>> values first.';
    end if;
    if public._password_problem(v_pass, 'admin') is not null then
        raise exception '%', public._password_problem(v_pass, 'admin');
    end if;
    if exists (select 1 from auth.users where lower(email) = v_email) then
        raise exception 'An account already exists for this e-mail.';
    end if;

    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                            raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                            confirmation_token, recovery_token, email_change, email_change_token_new)
    values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', v_email,
            extensions.crypt(v_pass, extensions.gen_salt('bf')), now(),
            '{"provider":"email","providers":["email"]}'::jsonb,
            jsonb_build_object('first_name', v_first, 'last_name', v_last), now(), now(), '', '', '', '');

    insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_uid, v_uid::text,
            jsonb_build_object('sub', v_uid::text, 'email', v_email), 'email', now(), now(), now());

    insert into public.super_administrator (user_id, employee_id, first_name, last_name, email, is_approved, must_change_password)
    values (v_uid, v_emp, v_first, v_last, v_email, true, false);
end
$do$;

-- Afterwards sign in on the Super Admin login page (features/auth/html/superadminloginpage.html) with this e-mail and password.
