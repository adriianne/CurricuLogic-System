// Two functions with one name in a page script: the later silently replaces the earlier. That emptied the Dean's
// "Required subject" list (17 Dec 2026), because Grade upload had a renderSubjectOptions of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const files = readdirSync('features', { recursive: true }).map(String).filter(f => f.endsWith('.js'));

test('no page script declares the same top-level function twice', () => {
    for (const f of files) {
        const names = [...readFileSync('features/' + f, 'utf8').matchAll(/^(?:async )?function ([A-Za-z0-9_$]+)/gm)].map(m => m[1]);
        assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], f);
    }
});
