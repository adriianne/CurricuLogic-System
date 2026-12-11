// unitlimits.test.mjs
// Panel revision after the defense of 27 Nov 2026: no unit limit is typed in. The limit is the heaviest regular
// semester of the student's curriculum, and the degree total is the sum of its placed subjects.
//
//   node --test tests/unitlimits.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const E = require('../shared/engine/engine.js');
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const s = (year_level, term, units, extra = {}) => ({ year_level, term, units, ...extra });

describe('curriculumLimits', () => {
    test('the heaviest 1st or 2nd semester is the limit; the total is every placed subject', () => {
        const out = E.curriculumLimits([s(1, 1, 23), s(1, 2, 26), s(2, 1, 20), s(2, 1, 4)]);
        assert.deepEqual(out, { maxUnits: 26, maxUnitsGraduating: 26, targetUnits: 73 });
    });
    test('a summer term does not set the limit, but counts in the total', () => {
        assert.deepEqual(E.curriculumLimits([s(1, 1, 18), s(1, 3, 30)]), { maxUnits: 18, maxUnitsGraduating: 18, targetUnits: 48 });
    });
    test('catalogue electives and retired subjects do not count', () => {
        const out = E.curriculumLimits([s(1, 1, 21), s(null, null, 75), s(1, 1, 9, { is_active: false })]);
        assert.deepEqual(out, { maxUnits: 21, maxUnitsGraduating: 21, targetUnits: 21 });
    });
    test('units given as text, as the database returns them', () => {
        assert.equal(E.curriculumLimits([s(1, 1, '3.00'), s(1, 1, '2.00')]).maxUnits, 5);
    });
    test('an empty curriculum gives nothing', () => {
        assert.deepEqual(E.curriculumLimits([]), {});
        assert.deepEqual(E.curriculumLimits(undefined), {});
    });
    test('a student may take their whole heaviest semester (BSN: 31 units)', () => {
        const subjects = Array.from({ length: 31 }, (_, i) => ({ id: i + 1, code: `N${i}`, title: `N${i}`, units: 1, year_level: 1, term: 2 }));
        const out = E.assess({ id: 'x', year_level: 1 }, [], { subjects, rules: [], offerings: [] },
            { ...E.curriculumLimits(subjects), term: 2, respectOfferings: false });
        assert.equal(out.maxUnits, 31);
        assert.equal(out.recommendedUnits, 31);
    });
});

describe('nothing reads a typed limit any more', () => {
    for (const f of ['features/admin/admindashboard.js', 'features/student/studentdashboard.js', 'features/department/curriculum-builder.js',
        'shared/js/app/programs.js', 'supabase/functions/assess-student/core.js', 'supabase/functions/assess-student/index.ts',
        'supabase/functions/submit-advising-request/core.js', 'supabase/functions/submit-advising-request/index.ts']) {
        test(f, () => assert.doesNotMatch(read(f), /max_units|target_units|limitsOf/));
    }
    test('both server functions and the student page take the limit from the curriculum', () => {
        // the limit is still the curriculum's; an approved overload (db/147) is added on top of it, and nothing else
        assert.match(read('supabase/functions/assess-student/core.js'), /\.\.\.engine\.withExtraUnits\(engine\.curriculumLimits\(subjects\), input\.extraUnits\)/);
        assert.match(read('supabase/functions/submit-advising-request/core.js'), /\.\.\.engine\.curriculumLimits\(subjects\)/);
        assert.match(read('features/student/studentdashboard.js'), /\.\.\.CurricuLogicEngine\.withExtraUnits\(CurricuLogicEngine\.curriculumLimits\(kb\.subjects\), OVERLOAD_EXTRA\)/);
    });
});

describe('the server functions only use what they define', () => {
    // 6 Dec 2026: submit-advising-request kept passing `program` after its program lookup was removed, which would have
    // failed every plan with "program is not defined".
    test('submit-advising-request has no bare `program` left', () => {
        const src = read('supabase/functions/submit-advising-request/index.ts');
        assert.doesNotMatch(src, /(^|[^\w.])program(?![\w_])\s*[,)}]/m);
        assert.doesNotMatch(read('supabase/functions/submit-advising-request/dist/index.js'), /^\s+program,\s*$/m);
    });
    test('assess-student still reads the programme it passes on', () => {
        const src = read('supabase/functions/assess-student/index.ts');
        assert.match(src, /const \{ data: program \}/);
        assert.match(src, /student, program,/);
    });
});
