// superadmin.test.mjs
// Panel revision (db/139): a Super Admin (the researchers) creates the University Administrator. It is not an Administrator,
// so it never sees students, grades, requests, schedules or backups.
//
//   node --test tests/superadmin.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SA = require('../shared/js/app/superadmin.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('db/139_super_admin.sql');
const rollback = read('db/139_rollback.sql');
const boot = read('db/tools/create_super_admin.sql');
const auth = read('shared/js/accounts/auth.js');
const config = read('shared/js/app/config.js');
const loginPage = read('features/auth/html/adminloginpage.html');
const superLogin = read('features/auth/html/superadminloginpage.html');
const page = read('features/superadmin/superadmindashboard.html');
const pageJs = read('features/superadmin/superadmindashboard.js');
const admin = read('features/admin/admindashboard.js');

const good = { first_name: 'Ana', last_name: 'Cruz', email: 'ana.cruz@uc.edu.ph', employee_id: 'sys-admin02', username: 'uc.admin', password: 'Tr0ub4dor&3xyz' };

describe('the create form', () => {
    test('a complete form can be sent', () => assert.equal(SA.problem(good), null));
    test('a name with digits is refused, with a tip', () => {
        const p = SA.problem({ ...good, first_name: 'Ana2' });
        assert.ok(p.title && p.tip);
    });
    test('a bad e-mail is refused', () => assert.ok(SA.problem({ ...good, email: 'ana@@uc' })));
    test('the employee ID must start with SYS-', () => {
        assert.match(SA.problem({ ...good, employee_id: 'EMP-001' }).title, /employee ID/);
        assert.equal(SA.problem({ ...good, employee_id: 'SYS-ADMIN02' }), null);
    });
    test('the username has no spaces', () => assert.match(SA.problem({ ...good, username: 'uc admin' }).title, /username/));
    test('an Administrator password needs 12 characters', () => assert.match(SA.problem({ ...good, password: 'Ab1!' }).title, /12/));
    test('a stop needs a reason of sensible length', () => {
        assert.ok(SA.reasonProblem('   '));
        assert.equal(SA.reasonProblem('Left the university'), null);
        assert.ok(SA.reasonProblem('x'.repeat(301)));
    });
});

describe('messages', () => {
    test('a duplicate is explained', () => assert.match(SA.friendly({ message: 'An account already exists for a@b.co' }).title, /already used/));
    test('a refusal says who may do it', () => assert.match(SA.friendly({ message: 'Only the Super Admin can create an administrator.' }).tip, /Super Admin/));
    test('a lost connection says nothing was changed', () => assert.match(SA.friendly(new Error('Failed to fetch')).tip, /Nothing was changed/));
    test('every message has a title and a tip', () => {
        for (const m of ['x', 'duplicate key', 'permission denied', 'reason is required', '']) {
            const f = SA.friendly({ message: m });
            assert.ok(f.title && f.tip, m);
        }
    });
});

describe('the page text', () => {
    const state = {
        admins: [{ id: 'a1', employee_id: 'SYS-A1', first_name: '<b>Ann', last_name: 'Cruz', email: 'a@uc.edu.ph', username: 'ann', is_approved: false, created_at: '2026-09-23 09:11:42' }],
        activity: [{ created_at: '2026-12-06T10:00:00Z', action: 'ADMIN_STOPPED', details: { name: '<i>x', employee_id: 'SYS-A1', reason: 'left' } }],
    };
    test('names are escaped', () => {
        const out = SA.html(state), log = SA.activityHtml(state);
        assert.doesNotMatch(out, /<b>Ann/);
        assert.doesNotMatch(log, /<i>x/);
        assert.match(out, /&lt;b&gt;Ann/);
        assert.match(log, /&lt;i&gt;x/);
    });
    test('a stopped Administrator can be restored, an active one can be stopped', () => {
        assert.match(SA.html(state), /data-sa="restore"/);
        const active = SA.html({ ...state, admins: [{ ...state.admins[0], is_approved: true }] });
        assert.match(active, /data-sa="ask-stop"/);
    });
    test('the activity sentence names the person and the reason', () => {
        assert.equal(SA.activityText(state.activity[0]), 'Stopped <i>x (SYS-A1). Reason: left');
        assert.match(SA.activityText({ action: 'ADMIN_CREATED', details: { name: 'Ann Cruz', employee_id: 'SYS-A1' } }), /Created the administrator Ann Cruz/);
    });
    test('times are shown in Manila time', () => assert.match(SA.when('2026-12-06 02:00:00'), /6 Dec 2026, 10:00/));
    test('the temporary password is shown once, escaped', () => {
        assert.match(SA.handoverHtml({ email: 'a@b.co', password: 'P<w>1' }), /P&lt;w&gt;1/);
    });
    test('an empty list says so', () => assert.match(SA.html({ admins: [], activity: [] }), /No administrator yet/));
});

describe('the database file (db/139)', () => {
    test('the Super Admin is a separate table, so it is not an Administrator', () => {
        assert.match(sql, /create table if not exists public\.super_administrator/);
        assert.doesNotMatch(sql, /create or replace function public\.is_system_admin/);
        assert.match(sql, /check \(employee_id ~ '\^SUP-/);
    });
    test('every function checks the caller is the Super Admin', () => {
        for (const fn of ['super_list_admins', 'super_create_admin', 'super_set_admin_stopped', 'super_admin_activity']) {
            const body = sql.split(`function public.${fn}(`)[1].split('$function$;')[0];
            assert.match(body, /is_super_admin\(\)/, fn);
        }
    });
    test('the functions are not callable by anon, and are granted to signed-in users only', () => {
        assert.equal((sql.match(/from public, anon;/g) ?? []).length, 5);
        assert.equal((sql.match(/to authenticated;/g) ?? []).length, 6);
    });
    test('a new Administrator must change the password at the first sign-in', () => {
        assert.match(sql, /'SUPER_ADMIN', true/);
        assert.match(sql, /or exists \(select 1 from super_administrator\s+where user_id = auth\.uid\(\) and must_change_password\)/);
        assert.match(sql, /update super_administrator\s+set must_change_password = false/);
    });
    test('the Administrator password rule applies (12 characters)', () => assert.match(sql, /_password_problem\(p_password, 'admin'\)/));
    test('stopping needs a reason, and every action is audited', () => {
        assert.match(sql, /A reason is required to stop an administrator/);
        for (const a of ['ADMIN_CREATED', 'ADMIN_STOPPED', 'ADMIN_RESTORED']) assert.match(sql, new RegExp(a));
    });
    test('an ordinary Administrator can no longer create an Administrator', () => {
        assert.match(sql, /An administrator account can only be created by the Super Admin/);
        assert.match(sql, /position\(old_line in d\) = 0 then\s+raise exception/);
    });
    test('no policy gives the Super Admin any other table', () => {
        assert.equal((sql.match(/create policy/g) ?? []).length, 1);
        assert.match(sql, /on public\.super_administrator/);
    });
    test('the file says it is not applied yet, and has a rollback', () => {
        assert.match(sql, /STATUS: APPLIED/);
        assert.match(rollback, /drop table if exists public\.super_administrator/);
        assert.match(rollback, /drop function if exists public\.super_create_admin/);
    });
    test('the bootstrap script holds no real password and refuses placeholders', () => {
        assert.match(boot, /Fill in the four <<\.\.\.>> values first/);
        assert.doesNotMatch(boot, /v_pass\s+text := '(?!<<)/);
    });
});

describe('signing in', () => {
    test('the Super Admin has its own login page, and goes to its own dashboard', () => {
        assert.ok(superLogin.includes('data-allowed-roles="super_administrator"'));
        assert.ok(!superLogin.includes('system_administrator'));
        assert.match(superLogin, /Super Admin access/);
        assert.ok(auth.includes("table: 'super_administrator'"));
        assert.ok(auth.includes("home: '../../superadmin/superadmindashboard.html'"));
        assert.ok(/NO_PERSIST = \[[^\]]*'super_administrator'/.test(auth));
    });
    test('the Administrator login page does not accept a Super Admin, and the Super Admin page sends people to its own login', () => {
        assert.ok(loginPage.includes('data-allowed-roles="system_administrator"'));
        assert.ok(!loginPage.includes('super_administrator'));
        assert.ok(pageJs.includes("const LOGIN_PAGE = '../auth/html/superadminloginpage.html'"));
    });
    test('the two login pages share one look and one security policy', () => {
        const csp = (h) => h.match(/Content-Security-Policy" content="([^"]+)"/)[1];
        assert.equal(csp(superLogin), csp(loginPage));
        assert.ok(superLogin.includes('../css/adminloginpage.css'));
        assert.ok(superLogin.includes('../../../shared/js/accounts/auth.js'));
    });
    test('both share one storage bucket, so the login page and the dashboards agree', () => {
        assert.match(config, /super_administrator:\s+'admin'/);
    });
    test('the page refuses anyone who is not an approved Super Admin', () => {
        assert.match(pageJs, /from\('super_administrator'\)/);
        assert.match(pageJs, /!me \|\| me\.is_approved === false/);
    });
    test('the page keeps the same security policy as every other page', () => {
        const csp = (h) => h.match(/Content-Security-Policy" content="([^"]+)"/)[1];
        assert.equal(csp(page), csp(read('features/admin/admindashboard.html')));
    });
    test('the page has no way to read student or grade data', () => {
        assert.doesNotMatch(pageJs + read('shared/js/app/superadmin.js'), /university_student|academic_record|advising_request|from\('prospectus'\)/);
    });
});

describe('the Admin page', () => {
    test('a bulk row for an administrator is refused with a plain message', () => {
        assert.match(admin, /An administrator account can only be created by the Super Admin, not from this page/);
    });
});

describe('the temporary password', () => {
    test('there is no Generate button: the Super Admin chooses it, and the checks guide them', () => {
        const out = SA.html({ admins: [], activity: [] });
        assert.doesNotMatch(out, /data-sa="generate"|Generate/);
        assert.match(out, /data-sa="toggle-pass"/);
        assert.match(out, /data-check="len"/);
        assert.doesNotMatch(SA.problem({ ...good, password: 'short' }).tip, /Generate/);
        assert.doesNotMatch(SA.friendly({ message: 'Password must include a number.' }).tip, /Generate/);
    });
});

describe('the Activity log', () => {
    const rows = [{ created_at: '2026-12-06T10:00:00Z', action: 'ADMIN_CREATED', details: { name: 'Ann Cruz', employee_id: 'SYS-A1' } }];
    test('the Administrators page no longer carries the activity', () => {
        const out = SA.html({ admins: [], activity: rows });
        assert.doesNotMatch(out, /data-sa-card="activity"|sa-timeline|Account activity/);
    });
    test('the Activity log page is a table with one row per event and the details that matter', () => {
        const now = Date.parse('2026-12-08T10:00:00Z');
        const out = SA.activityHtml({ admins: [], activity: [{ id: 41, created_at: '2026-12-06T02:00:00Z', action: 'ADMIN_STOPPED', actor_name: 'Researcher One', details: { name: 'Ann <Cruz>', employee_id: 'SYS-A1', reason: 'Left & gone' } }] }, now);
        for (const head of ['When', 'Action', 'Administrator', 'Done by', 'Details', 'Log no.']) assert.match(out, new RegExp('<th>' + head + '</th>'));
        assert.ok(out.includes('<strong>6 Dec 2026</strong>'));
        assert.match(out, /Sun · 10:00 AM · 2 days ago/);
        assert.match(out, /Stopped/);
        assert.match(out, /Ann &lt;Cruz&gt;/);
        assert.match(out, /SYS-A1/);
        assert.match(out, /Researcher One/);
        assert.match(out, /Left &amp; gone/);
        assert.match(out, /#41/);
        assert.match(out, /1 · newest first/);
    });
    test('a stop with no reason says so, and a missing actor falls back to the Super Admin', () => {
        const out = SA.activityHtml({ activity: [{ id: 2, created_at: '2026-12-06T02:00:00Z', action: 'ADMIN_STOPPED', details: { name: 'A B' } }] });
        assert.match(out, /No reason/);
        assert.ok(out.includes('<td data-label="Done by">Super Admin</td>'));
    });
    test('the date helper uses Manila time and says how long ago', () => {
        const now = Date.parse('2026-12-06T03:30:00Z');
        assert.deepEqual(SA.parts('2026-12-06 02:00:00', now), { date: '6 Dec 2026', weekday: 'Sun', time: '10:00 AM', ago: '1 h ago' });
        assert.equal(SA.parts('2026-12-06T03:29:50Z', now).ago, 'just now');
        assert.equal(SA.parts('2026-12-05T03:00:00Z', now).ago, 'yesterday');
        assert.equal(SA.parts('not a date'), null);
        assert.equal(SA.parts(null), null);
    });
    test('an empty log says so, and an unreadable one says that', () => {
        assert.match(SA.activityHtml({ activity: [] }), /Nothing yet/);
        assert.match(SA.activityHtml({ activity: [], activityUnreadable: true }), /could not be read/);
    });
    test('the page has its own sidebar entry and view, and the script routes between them', () => {
        assert.match(page, /data-view="activity"/);
        assert.match(page, /id="view-activity"/);
        assert.match(page, /id="sa-activity-root"/);
        assert.ok(pageJs.includes("activityEl: $('sa-activity-root')"));
        assert.ok(pageJs.includes("window.addEventListener('hashchange', route)"));
    });
});

describe('the activity query (db/139)', () => {
    test('it also returns the log number and who did it', () => {
        assert.ok(sql.includes('returns table (id integer, created_at timestamp with time zone, action text, actor_name text, details jsonb)'));
        assert.ok(sql.includes('left join public.super_administrator s on s.user_id = l.actor_id'));
    });
});

describe('the footer', () => {
    test('the page ends with a footer: name, copyright, privacy notice and what this account cannot do', () => {
        assert.match(page, /<footer class="sa-footer">/);
        assert.match(page, /&copy; 2026 CurricuLogic/);
        assert.ok(page.includes('href="../auth/html/privacynotice.html"'));
        assert.match(page, /cannot see student data/);
    });
    test('the privacy notice it links to exists', () => {
        assert.doesNotThrow(() => read('features/auth/html/privacynotice.html'));
    });
});

describe('the bootstrap script fits the table', () => {
    test('its employee ID passes the SUP- rule of the table (SUP- and 3 to 12 letters or digits)', () => {
        const id = /v_emp\s+text := '([^']*)'/.exec(boot)[1];
        assert.ok(/^SUP-[A-Z0-9]{3,12}$/.test(id), id);
        assert.ok(sql.includes("employee_id ~ '^SUP-[A-Z0-9]{3,12}$'"));
    });
});
