// run_local.mjs -- tries a db migration and its rule test on a laptop, in PGlite (a Postgres that runs inside Node), with no server and no live data.
//
//   node db/tools/run_local.mjs 150
//
// It builds db/tools/local_fixture.sql (a small stand-in schema), applies db/<n>_*.sql (not the _rollback file), then runs db/tools/test_<n>_body.sql
// (the test without the migration in front of it) and prints its report. Then it runs db/<n>_rollback.sql and checks the stand-in is back to
// how it was. PGlite is installed outside the project; point PGLITE at it if it is somewhere else.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dbDir = path.join(here, '..');
const n = process.argv[2];
const withArg = process.argv.find(a => a.startsWith('--with='));   // migrations applied first, e.g. --with=150
if (!n) { console.error('usage: node db/tools/run_local.mjs <migration number>'); process.exit(2); }

const require = createRequire(process.env.PGLITE ? path.join(process.env.PGLITE, 'x.js') : import.meta.url);
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readdirSync(dbDir).find(f => f.startsWith(n + '_') && f.endsWith('.sql') && !f.includes('rollback'));
const rollback = fs.readdirSync(dbDir).find(f => f.startsWith(n + '_') && f.includes('rollback'));
if (!migration) { console.error('no db/' + n + '_*.sql found'); process.exit(2); }

const db = new PGlite();
const read = f => fs.readFileSync(f, 'utf8');
const run = async (label, sql) => { try { await db.exec(sql); } catch (e) { console.error(label + ' FAILED: ' + (e.message ?? e) + (e.position ? ' (at character ' + e.position + ')' : '')); process.exit(1); } };
await run('fixture', read(path.join(here, 'local_fixture.sql')));
const shape = async () => (await db.query(`select table_name, column_name from information_schema.columns where table_schema = 'public' order by 1, 2`)).rows.map(r => r.table_name + '.' + r.column_name).join('\n');
for (const w of (withArg ? withArg.slice(7).split(',') : [])) {
  const f = fs.readdirSync(dbDir).find(x => x.startsWith(w + '_') && x.endsWith('.sql') && !x.includes('rollback'));
  await run(f, read(path.join(dbDir, f)));
  console.log('applied first: ' + f);
}
const before = await shape();   // after the migrations it builds on, before this one
await run(migration, read(path.join(dbDir, migration)));
console.log('applied ' + migration);

const bodyArg = process.argv.find(a => a.startsWith('--body='));   // run another migration's test against this state, e.g. --body=150
const body = path.join(here, 'test_' + (bodyArg ? bodyArg.slice(7) : n) + '_body.sql');
try {
  await db.exec(read(body));
  console.log('the test did not raise its report (it should always end by raising)');
} catch (e) {
  const m = String(e.message ?? e);
  console.log(m.includes('REPORT') ? m : 'TEST ERROR: ' + m);
}
// the test rolled itself back inside its own batch only when it ran as a single statement; run the report check on a clean state
if (rollback) {
  await run(rollback, read(path.join(dbDir, rollback)));
  const after = await shape();
  console.log(after === before ? 'rollback ok: the stand-in schema is exactly as before' : 'ROLLBACK LEFT A DIFFERENCE:\n' + after.split('\n').filter(l => !before.split('\n').includes(l)).join('\n'));
}
await db.close();
