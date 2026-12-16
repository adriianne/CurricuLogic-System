// The "****" footnote: "must finish all academic courses and must be taken solely in a semester" (BSIT 2020-2021).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const FN = require('../shared/js/curriculum/footnotes.js');
const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');

const footnotes = [{ marker: '****', text: '**** must finish all academic courses and must be taken solely in a semester', through_year: null }];

test('"all academic courses" means through year 4, held to before the subject itself', () => {
    assert.equal(FN.throughYear('****', footnotes), 4);
    assert.equal(FN.standingPositionFor(4, 4, 2), 41);
    assert.equal(FN.standingPositionFor(4, 4, 1), 32);
});

test('a footnote that names its years keeps them', () => {
    assert.equal(FN.throughYear('**', [{ marker: '**', text: 'must have finished all the academic units from 1st Year to 2nd year (1st semester)' }]), 2);
});

test('the builder offers ****, keeps the "solely" half as a note, and the prospectus prints the mark', () => {
    const builder = read('features/department/curriculum-builder.js');
    assert.ok(builder.includes("label: 'Must finish all academic courses', threshold: 4"));
    assert.ok(builder.includes('must be taken solely in a semester'));
    assert.ok(read('shared/js/curriculum/prospectusgrid.js').includes('(y === 4 && t === 1)'));
});
