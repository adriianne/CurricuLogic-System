// sectionallow.test.mjs
// db/158 (16 Dec 2026): the Dean may let one student into a section the Department closed as full, this term only.
//
//   node --test tests/sectionallow.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SA = require('../shared/js/enrolment/sectionallow.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const rows = [{ id: 1, subject_id: 7, section: 'BSIT-1A', reason: 'Graduating' }];

test('only the allowed subject and section count as open; the others stay closed', () => {
    const out = SA.open([
        { subject_id: 7, section: 'BSIT-1A', is_open: false },
        { subject_id: 7, section: 'BSIT-1B', is_open: false },
        { subject_id: 8, section: 'BSIT-1A', is_open: false },
    ], rows);
    assert.deepEqual(out.map((o) => o.is_open), [true, false, false]);
});
test('nothing is allowed when nothing was granted or it could not be read', async () => {
    assert.equal(SA.open([{ subject_id: 7, section: 'BSIT-1A', is_open: false }], [])[0].is_open, false);
    assert.deepEqual(SA.open(null, rows), []);
    assert.deepEqual(await SA.load(null, 'x', { term: 1, year: 2026 }), []);
});
test('the Dean page and the student page load it, and both server functions honour it', () => {
    assert.match(read('features/department/departmentdashboard.html'), /enrolment\/sectionallow\.js/);
    assert.match(read('features/student/studentdashboard.html'), /enrolment\/sectionallow\.js/);
    for (const fn of ['submit-advising-request', 'assess-student']) {
        assert.match(read(`supabase/functions/${fn}/index.ts`), /from\("section_override"\)/);
    }
});
