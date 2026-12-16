// The Dean's Curriculum card (shared/js/records/curriculumchange.js, db/165).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const C = createRequire(import.meta.url)('../shared/js/records/curriculumchange.js');

test('the card says what to do next, and what carries over', () => {
    assert.match(C.summary(undefined), /^Next: choose the prospectus year/);
    assert.equal(C.summary({ carried: 1, left_behind: 0 }), '1 graded subject will carry over.');
    assert.match(C.summary({ carried: 12, left_behind: 2 }), /12 graded subjects will carry over; 2 graded subjects are not in that prospectus/);
});
