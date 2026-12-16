// Every message class the shared scripts put on a ".msg" must be shown by the stylesheet: ".msg" alone is hidden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../shared/css/dashboard.css', import.meta.url), 'utf8');

for (const kind of ['error', 'success', 'pending', 'warning', 'bad', 'ok']) {
    test(`a "msg ${kind}" message is visible`, () => {
        assert.match(css, new RegExp(`\\n\\.msg\\.${kind}(:not\\(:empty\\))?\\s*\\{ display: block;`));
    });
}
