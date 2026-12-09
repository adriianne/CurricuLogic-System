// backupaudit.test.mjs
// Backup and maintenance in the audit log (panel revision, db/136): finished and failed backups, file checks and the
// nightly cleanup, and the history on Admin > Backup.
//
//   node --test tests/backupaudit.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('../shared/js/reports/backup.js');
const SL = require('../shared/js/records/systemlogs.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('db/136_backup_maintenance_audit.sql');
const back = read('db/136_rollback.sql');
const snapshot = read('db/schema-snapshot-2026-11-15.sql');
const admin = read('features/admin/admindashboard.js');

let id = 0;
const row = (created_at, action, new_values = {}, actor_id = 'a1') => ({ id: ++id, created_at, action, new_values, actor_id });
const start = (t, who) => row(t, 'BACKUP_DATA_READ', { tables: 33 }, who);

describe('the history', () => {
    test('a start and its completion are one line, with every detail', () => {
        const [line, ...rest] = B.history([
            start('2026-12-06 01:00:00'),
            row('2026-12-06 01:00:40', 'BACKUP_COMPLETED', { rows: 900, tables: 33, bytes: 5000, file_name: 'b.json', checksum: 'abc' }),
        ]);
        assert.equal(rest.length, 0);
        assert.deepEqual([line.kind, line.result, line.tables, line.rows, line.bytes, line.fileName, line.checksum], ['backup', 'completed', 33, 900, 5000, 'b.json', 'abc']);
        assert.equal(line.at, Date.UTC(2026, 11, 6, 1, 0, 0), 'the time of the start, read as UTC');
    });
    test('a failure keeps its reason', () => {
        const [line] = B.history([start('2026-12-06 01:00:00'), row('2026-12-06 01:00:05', 'BACKUP_FAILED', { reason: 'network' })]);
        assert.deepEqual([line.result, line.reason], ['failed', 'network']);
    });
    test('a start with no end is unfinished, and is not closed by another person or much later', () => {
        const lines = B.history([
            start('2026-12-06 01:00:00', 'a1'),
            row('2026-12-06 01:00:30', 'BACKUP_COMPLETED', {}, 'a2'),
            row('2026-12-06 05:00:00', 'BACKUP_COMPLETED', {}, 'a1'),
        ]);
        assert.deepEqual(lines.map((l) => l.result), ['completed', 'completed', 'unfinished']);
    });
    test('an older backup, ended by an export row, shows what was saved then', () => {
        const [line] = B.history([start('2026-11-27 02:06:00'), row('2026-11-27 02:06:30', 'EXPORT_REPORT', { report: 'backup', format: 'file', rows: 13893 })]);
        assert.deepEqual([line.result, line.rows, line.fileName], ['completed', 13893, null]);
    });
    test('file checks have their own lines, newest first', () => {
        const lines = B.history([
            row('2026-12-06 02:00:00', 'BACKUP_CHECKED', { result: 'not usable', file_name: 'x.json' }),
            row('2026-12-06 03:00:00', 'BACKUP_CHECKED', { result: 'complete' }),
        ]);
        assert.deepEqual(lines.map((l) => [l.kind, l.result]), [['check', 'complete'], ['check', 'not usable']]);
    });
    test('other rows and an empty log give nothing', () => {
        assert.deepEqual(B.history([row('2026-12-06 02:00:00', 'EXPORT_REPORT', { report: 'analytics' })]), []);
        assert.deepEqual(B.history(null), []);
    });
});

describe('System logs', () => {
    test('has a filter for backup and maintenance', () => {
        assert.deepEqual(SL.activitySpec({ group: 'BACKUPS' }).prefixes, ['BACKUP', 'MAINTENANCE']);
    });
    test('says each new entry in words', () => {
        const say = (action, v) => SL.entrySummary({ action, new_values: v });
        assert.equal(say('BACKUP_COMPLETED', { rows: 10, tables: 33, file_name: 'b.json' }), 'Backup saved · 10 rows · 33 tables · b.json');
        assert.equal(say('BACKUP_FAILED', { reason: 'network' }), 'Backup failed: network');
        assert.equal(say('BACKUP_CHECKED', { result: 'complete', file_name: 'b.json' }), 'Backup file checked · complete · b.json');
        assert.equal(say('MAINTENANCE_CLEANUP', { removed: 1 }), 'Nightly cleanup: 1 item removed');
        assert.equal(say('MAINTENANCE_CLEANUP', { removed: 0 }), 'Nightly cleanup: 0 items removed');
    });
});

describe('db/136', () => {
    const quoted = (src, name) => {
        const at = src.indexOf(name);
        return at;
    };
    test('drafted, one transaction, administrator only', () => {
        assert.match(sql, /STATUS: (DRAFTED, NOT APPLIED|APPLIED to the live database)/);
        assert.match(sql, /\nbegin;[\s\S]*\ncommit;/);
        assert.match(sql, /auth\.uid\(\) is null or not public\.is_system_admin\(\)/);
        assert.match(sql, /revoke all on function public\.log_backup_event\(text, jsonb\) from public, anon;/);
    });
    test('the cleanup patch fits the function as it is, only for a real run, and the rollback takes it out again', () => {
        assert.ok(quoted(sql, 'old_line') > 0);
        const line = "return v_result || jsonb_build_object('dry_run', p_dry_run);";
        const at = snapshot.indexOf('CREATE OR REPLACE FUNCTION public.cleanup_unused_data');
        const fn = snapshot.slice(at, snapshot.indexOf('$function$\n;', at));
        assert.equal(fn.split(line).length, 2, 'the line to patch is there exactly once');
        const literal = (src, from) => {          // a quoted SQL literal starting at or after `from`
            const a = src.indexOf("'if not p_dry_run then", from);
            let b = a + 1;
            while (!(src[b] === "'" && src[b + 1] !== "'" && src[b - 1] !== "'")) b += src[b] === "'" ? 2 : 1;
            return src.slice(a + 1, b).replaceAll("''", "'");
        };
        const block = literal(sql, 0);
        assert.match(block, /^if not p_dry_run then[\s\S]*MAINTENANCE_CLEANUP[\s\S]*end if;\n\n {2}$/);
        const patched = fn.replace(line, block + line);
        assert.equal(patched.replace(literal(back, 0), ''), fn);
    });
});

describe('Admin > Backup', () => {
    test('has the history card', () => assert.match(read('features/admin/admindashboard.html'), /id="backup-history"/));
    test('records completed, failed and checked, and still records an export if db/136 is not there', () => {
        for (const e of ['completed', 'failed', 'checked']) assert.ok(admin.includes(`recordBackupEvent('${e}'`), e);
        assert.match(admin, /if \(!recorded\) await window\.ReportFile\.logExport\('backup'/);
    });
});

describe('Admin > Backup: backups and file checks have a card each', () => {
    const html = read('features/admin/admindashboard.html');
    const cards = html.slice(html.indexOf('id="view-backup"'), html.indexOf('id="view-logs"'));
    const at = (needle) => cards.indexOf(needle);

    test('Backup history, then Check a backup file, then Check files history, in that order', () => {
        assert.ok(at('>Backup history<') > 0 && at('>Check a backup file<') > at('>Backup history<') && at('>Check files history<') > at('>Check a backup file<'));
        assert.match(cards, /id="backup-check-history"/);
    });
    test('each card says what it lists', () => {
        assert.match(cards, /Every backup, newest first\. Also in System logs\./);
        assert.match(cards, /Every file check, newest first\. Also in System logs\./);
        assert.doesNotMatch(cards, /Every backup and file check/);
    });
    test('the backups card lists backups only and the checks card lists file checks only', () => {
        assert.ok(admin.includes("backupHistoryTable(lines.filter((b) => b.kind !== 'check'), names)"));
        assert.ok(admin.includes("checkHistoryTable(lines.filter((b) => b.kind === 'check'), names)"));
    });
    test('an empty list says so in its own words', () => {
        assert.ok(admin.includes("'No backup has been made yet.'"));
        assert.ok(admin.includes("'No backup file has been checked yet.'"));
    });
    test('both cards are refreshed after a file is checked, and say so when the history cannot be loaded', () => {
        assert.match(admin, /await recordBackupEvent\('checked'[\s\S]*?loadLastBackup\(\);/);
        assert.match(admin, /if \(box\) box\.innerHTML = note;\s*if \(checkBox\) checkBox\.innerHTML = note;/);
    });
    test('the check card shows complete and not usable as pills, with the reason under a bad one', () => {
        assert.ok(admin.includes("complete:     ['ok', 'File is complete']"));
        assert.ok(admin.includes("'not usable': ['bad', 'File not usable']"));
        assert.ok(admin.includes('<span class="row-sub">${escapeHtml(b.reason)}</span>'));
    });
});

describe('Admin > Backup in preview: sample rows for both cards', () => {
    const start = admin.indexOf('const SAMPLE_ACTOR');
    const body = admin.slice(start, admin.indexOf('/* Both history cards and the "Last backup" line'));
    const sample = new Function(body + '; return sampleBackupLines();')();

    test('samples are used in preview only; without a sign-in outside preview the cards say they could not load', () => {
        assert.match(admin, /if \(PREVIEW\) \{\s*lines = sampleBackupLines\(\);/);
        assert.match(admin, /\} else if \(!supabase\) \{\s*failed\(\);\s*return;/);
        assert.equal(admin.split('sampleBackupLines()').length - 1, 2);      // the definition and the one call
    });
    test('they show every outcome the real cards can show', () => {
        const have = (kind, result) => sample.some((s) => s.kind === kind && s.result === result);
        for (const r of ['completed', 'failed', 'unfinished']) assert.ok(have('backup', r), r);
        for (const r of ['complete', 'not usable']) assert.ok(have('check', r), r);
    });
    test('newest first, a bad file carries its reason and a failed backup its reason', () => {
        for (let i = 1; i < sample.length; i++) assert.ok(sample[i - 1].at >= sample[i].at);
        assert.match(sample.find((s) => s.result === 'not usable').reason, /checksum does not match/);
        assert.match(sample.find((s) => s.result === 'failed').reason, /grades table/);
    });
    test('file names look like real ones, and the latest check is of the latest backup and comes after it', () => {
        const done = sample.filter((s) => s.kind === 'backup' && s.result === 'completed');
        for (const s of sample.filter((x) => x.fileName)) assert.match(s.fileName, /^curriculogic-backup-\d{4}-\d{2}-\d{2}-1030\.json$/);
        const latestBackup = done[0];
        const latestCheck = sample.find((s) => s.kind === 'check');
        assert.ok(latestCheck.at > latestBackup.at);
        assert.equal(latestCheck.fileName, latestBackup.fileName);
        assert.equal(latestCheck.checksum, latestBackup.checksum);
    });
});
