// footer.test.mjs
// Every role's dashboard ends with a footer: the product name and role, the copyright line, and a link to the privacy notice.
//
//   node --test tests/footer.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('shared/css/dashboard.css');

const pages = [
    ['features/admin/admindashboard.html', 'System Administrator'],
    ['features/registrar/registrardashboard.html', 'Registrar'],
    ['features/department/departmentdashboard.html', 'Department'],
    ['features/faculty/facultydashboard.html', 'Faculty'],
    ['features/student/studentdashboard.html', 'Student'],
];

describe('the footer on each role page', () => {
    for (const [file, role] of pages) {
        const html = read(file);
        test(`${file}: one footer, with the role, the copyright and the privacy notice`, () => {
            assert.equal((html.match(/<footer class="app-footer">/g) ?? []).length, 1);
            const footer = html.split('<footer class="app-footer">')[1].split('</footer>')[0];
            assert.ok(footer.includes(`</span> · ${role}</span>`), role);
            assert.ok(footer.includes('&copy; 2026 CurricuLogic. A capstone project of the College of Computer Studies, University of Cebu.'));
            assert.ok(footer.includes('<a href="../auth/html/privacynotice.html">Privacy notice</a>'));
        });
        test(`${file}: the footer sits after the page content and inside the main area, before the shell closes`, () => {
            const content = html.indexOf('<div class="content">');
            const footer = html.indexOf('<footer class="app-footer">');
            const profile = html.indexOf('id="view-profile"');
            assert.ok(content > 0 && profile > content && footer > profile, 'after the last page');
            const after = html.slice(html.indexOf('</footer>') + '</footer>'.length, html.indexOf('</footer>') + 60);
            assert.match(after, /^\s*<\/div>\s*<\/div>/);     // the main area, then the shell
        });
    }
    test('the privacy notice it links to exists', () => assert.ok(existsSync(new URL('../features/auth/html/privacynotice.html', import.meta.url))));
    test('every page has the same footer text apart from its role', () => {
        const texts = pages.map(([f]) => read(f).split('<footer class="app-footer">')[1].split('</footer>')[0].replace(/\s+/g, ' ').replace(/· [A-Za-z ]+<\/span>/, '· ROLE</span>'));
        assert.equal(new Set(texts).size, 1);
    });
});

describe('the footer styles', () => {
    test('it sticks to the bottom of a short page, follows the theme, stacks on a phone, and is left out of a printout', () => {
        assert.ok(css.includes('.app-footer { margin-top: auto;'));
        assert.ok(css.includes('.main:has(> .app-footer) { display: flex; flex-direction: column; min-height: 100vh; }'));
        assert.ok(css.includes('var(--line)') && css.includes('var(--slate)') && css.includes('var(--indigo)'));
        assert.ok(css.includes('@media (max-width: 760px) { .app-footer { flex-direction: column;'));
        assert.ok(css.includes('@media print { .app-footer { display: none; } }'));
    });
});
