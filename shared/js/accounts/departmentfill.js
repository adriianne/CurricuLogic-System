// departmentfill.js
//
// "Department" on the Admin's Create account form (16 Dec 2026). A faculty member or a Department account is created by
// choosing a college only; it covers every active programme of that college (Admin -> Programs -> College).
//
//   colleges(programmes)              -> the colleges of the active programmes, sorted, each once
//   programmesOf(programmes, college) -> the active programmes of that college, sorted by code (the first is the main one)
//
//   programmes  [{ id, code, college, is_active }]
//
// Pure functions, so they are unit-tested.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.CurriculogicDepartmentFill = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const clean = (v) => String(v ?? '').trim();
const open = (programmes) => (Array.isArray(programmes) ? programmes : []).filter((p) => p && p.is_active !== false);

function colleges(programmes) {
    return [...new Set(open(programmes).map((p) => clean(p.college)).filter(Boolean))].sort();
}

function programmesOf(programmes, college) {
    const wanted = clean(college).toLowerCase();
    if (!wanted) return [];
    return open(programmes)
        .filter((p) => clean(p.college).toLowerCase() === wanted)
        .sort((a, b) => clean(a.code).localeCompare(clean(b.code)));
}

return { colleges, programmesOf };
}));
