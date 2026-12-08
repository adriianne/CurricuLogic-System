// onboarding.js
// The first-visit guide: a spotlight tour (the page dims, one control stays bright, a small card explains it) and a
// "Getting started" checklist in the sidebar whose ticks come from real data.
//
//   const guide = Onboarding.mount({
//       role: 'admin', userId, cardEl, steps: [{ target, title, text }], getItems: () => [{ id, label, done, go, who }],
//   });
//   guide.start()  guide.refresh()
//
// What it remembers (only in this browser, per account): that the tour was seen, and whether the checklist is folded away.
// It starts by itself the first time, after the forced password change is out of the way. Nothing is sent anywhere.

(function (factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (typeof window !== 'undefined') window.Onboarding = api;
}(function () {
'use strict';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PHONE_MAX = 900;           // the sidebar becomes a slide-in menu at this width (dashboard.css)

/* ---------- pure helpers (tested without a browser) ---------- */

const storageKey = (role, userId) => `cl-onboarding-${role || 'user'}-${userId || 'me'}`;

const stepLabel = (index, total) => `Step ${index + 1} of ${total}`;

function progress(items) {
    const list = items ?? [];
    const done = list.filter((i) => i.done).length;
    return { done, total: list.length, percent: list.length ? Math.round((done / list.length) * 100) : 0, allDone: list.length > 0 && done === list.length };
}

/* Where the explanation card goes. target = { left, top, width, height } or null (centred); pop = { width, height };
   vp = { width, height }. Returns { left, top, side, arrow }: side is where the card sits relative to the target,
   arrow is how far along the card's edge the pointer is. It prefers right, then below, left, above. */
function place(target, pop, vp, gap = 14, margin = 12) {
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
    if (!target) {
        return { left: Math.round((vp.width - pop.width) / 2), top: Math.round((vp.height - pop.height) / 2), side: 'center', arrow: 0 };
    }
    /* A whole page area (nearly the screen): the card sits inside it. Top-right on a computer, along the bottom on a phone. */
    if (target.width >= vp.width * 0.6 && target.height >= vp.height * 0.5) {
        const phone = vp.width <= PHONE_MAX;
        const left = phone ? (vp.width - pop.width) / 2 : target.left + target.width - pop.width - 24;
        const top = phone ? vp.height - pop.height - 16 : target.top + 24;
        return {
            left: Math.round(clamp(left, margin, Math.max(margin, vp.width - pop.width - margin))),
            top: Math.round(clamp(top, margin, Math.max(margin, vp.height - pop.height - margin))),
            side: 'inside', arrow: 0,
        };
    }
    const room = {
        right:  target.left + target.width + gap + pop.width + margin <= vp.width,
        bottom: target.top + target.height + gap + pop.height + margin <= vp.height,
        left:   target.left - gap - pop.width - margin >= 0,
        top:    target.top - gap - pop.height - margin >= 0,
    };
    const side = ['right', 'bottom', 'left', 'top'].find((s) => room[s]) || 'bottom';
    let left, top;
    if (side === 'right')  { left = target.left + target.width + gap; top = target.top + target.height / 2 - pop.height / 2; }
    if (side === 'left')   { left = target.left - gap - pop.width;    top = target.top + target.height / 2 - pop.height / 2; }
    if (side === 'bottom') { top = target.top + target.height + gap;  left = target.left + target.width / 2 - pop.width / 2; }
    if (side === 'top')    { top = target.top - gap - pop.height;     left = target.left + target.width / 2 - pop.width / 2; }
    left = clamp(left, margin, Math.max(margin, vp.width - pop.width - margin));
    top = clamp(top, margin, Math.max(margin, vp.height - pop.height - margin));
    const along = (side === 'right' || side === 'left')
        ? target.top + target.height / 2 - top
        : target.left + target.width / 2 - left;
    const limit = (side === 'right' || side === 'left') ? pop.height : pop.width;
    return { left: Math.round(left), top: Math.round(top), side, arrow: Math.round(clamp(along, 20, limit - 20)) };
}

/* Only the part of a box that is on screen (a tall page area is bigger than the window). r = { left, top, width, height }. */
function clipRect(r, vp) {
    const left = Math.max(0, r.left), top = Math.max(0, r.top);
    const right = Math.min(vp.width, r.left + r.width), bottom = Math.min(vp.height, r.top + r.height);
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/* The checklist card. items: [{ id, label, done, go, who }]. A step somebody else does shows who, until it is done. */
function checklistHtml(items, { collapsed = false } = {}) {
    const p = progress(items);
    if (collapsed) {
        return `<button type="button" class="ob-mini" data-ob="expand" aria-expanded="false"><i class="fa-solid fa-rocket" aria-hidden="true"></i>
            <span>Getting started</span><span class="ob-mini-count">${p.done}/${p.total}</span></button>`;
    }
    const rows = (items ?? []).map((i) => `<li class="ob-item${i.done ? ' done' : ''}">
        <span class="ob-tick" aria-hidden="true"><i class="fa-solid ${i.done ? 'fa-circle-check' : 'fa-circle'}"></i></span>
        ${i.go ? `<button type="button" class="ob-go" data-ob-go="${esc(i.go)}">${esc(i.label)}</button>` : `<span>${esc(i.label)}</span>`}
        ${!i.done && i.who ? `<span class="ob-tag">${esc(i.who)}</span>` : ''}
        <span class="ob-sr">${i.done ? '(done)' : '(to do)'}</span></li>`).join('');
    return `<div class="ob-card-head"><span class="ob-card-title"><i class="fa-solid fa-rocket" aria-hidden="true"></i> ${p.allDone ? 'All set' : 'Getting started'}</span>
            <button type="button" class="ob-x" data-ob="collapse" aria-label="Fold away the checklist" title="Fold away"><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button></div>
        <div class="ob-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}" aria-label="Setup progress"><span style="width:${p.percent}%"></span></div>
        <p class="ob-count-line">${p.allDone ? 'Everything is set up.' : `${p.done} of ${p.total} done`}</p>
        <ul class="ob-list">${rows}</ul>
        <button type="button" class="ob-replay" data-ob="tour"><i class="fa-solid fa-circle-play" aria-hidden="true"></i> Take the tour</button>`;
}

/* ---------- the browser part ---------- */

function mount(opts) {
    const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
    const win = opts.win || (typeof window !== 'undefined' ? window : null);
    if (!doc || !win) return null;
    const steps = (opts.steps ?? []).slice();
    const key = storageKey(opts.role, opts.userId);
    const shell = doc.getElementById('shell');

    const read = () => { try { return JSON.parse(win.localStorage.getItem(key) || '{}') || {}; } catch { return {}; } };
    const write = (patch) => { try { win.localStorage.setItem(key, JSON.stringify({ ...read(), ...patch })); } catch { /* storage blocked: it just shows again */ } };

    const items = () => { try { return opts.getItems ? opts.getItems() : []; } catch { return []; } };

    /* --- the checklist --- */
    function refresh() {
        if (!opts.cardEl) return;
        const list = items();
        if (!list.length) { opts.cardEl.innerHTML = ''; opts.cardEl.hidden = true; return; }
        opts.cardEl.hidden = false;
        opts.cardEl.innerHTML = checklistHtml(list, { collapsed: !!read().folded });
    }

    if (opts.cardEl) {
        opts.cardEl.addEventListener('click', (ev) => {
            const go = ev.target.closest('[data-ob-go]');
            if (go) { win.location.hash = go.dataset.obGo; shell?.classList.remove('nav-open'); return; }
            const act = ev.target.closest('[data-ob]')?.dataset.ob;
            if (act === 'collapse') { write({ folded: true }); refresh(); }
            if (act === 'expand')   { write({ folded: false }); refresh(); }
            if (act === 'tour')     { start(0); }
        });
    }

    /* --- the tour --- */
    let root = null, index = 0, openedNav = false, prevFocus = null, token = 0;
    const sleep = (ms) => new Promise((r) => win.setTimeout(r, ms));
    const isPhone = () => !!win.matchMedia && win.matchMedia(`(max-width: ${PHONE_MAX}px)`).matches;
    const q = (sel) => (root ? root.querySelector(sel) : null);

    function setNav(open) {
        if (!shell) return false;
        const was = shell.classList.contains('nav-open');
        shell.classList.toggle('nav-open', open);
        return was !== open;
    }

    /* A step with a "view" opens that page first (the page's own router does the work), so what is explained is on screen. */
    /* By default a view is opened through the page's address (#accounts), which every dashboard's router listens to; replace
       keeps the tour out of the browser history. A page can pass its own goTo. */
    const goTo = opts.goTo || ((view) => {
        if (win.location.hash !== '#' + view) win.location.replace('#' + view);
        if (win.scrollTo) win.scrollTo(0, 0);
    });
    const homeView = opts.homeView || 'dashboard';
    let shownView = null, navigated = false;

    async function show(i) {
        const my = ++token;
        index = Math.max(0, Math.min(steps.length - 1, i));
        const step = steps[index];
        if (step.view && step.view !== shownView) {
            try { await goTo(step.view); } catch { /* the page stays where it was */ }
            shownView = step.view; navigated = true;
            await sleep(350);
            if (my !== token || !root) return;
        }
        let el = step.target ? doc.querySelector(step.target) : null;

        /* a menu step on a phone: slide the menu in first */
        const inMenu = !!(el && el.closest('.sidebar'));
        if (isPhone() && inMenu) { if (setNav(true)) { openedNav = true; await sleep(300); } }
        else if (openedNav) { setNav(false); openedNav = false; await sleep(300); }
        if (my !== token || !root) return;

        let rect = null;
        if (el) {
            if (inMenu && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
                rect = clipRect({ left: r.left - 6, top: r.top - 6, width: r.width + 12, height: r.height + 12 }, { width: win.innerWidth, height: win.innerHeight });
                if (rect.width <= 0 || rect.height <= 0) rect = null;
            }
        }

        const spot = q('.ob-spot'), pop = q('.ob-pop');
        root.classList.toggle('no-target', !rect);
        root.classList.toggle('live', !!(rect && step.view));      // a real page is open behind: dim it less so it can be read
        spot.hidden = !rect;
        if (rect) { spot.style.left = rect.left + 'px'; spot.style.top = rect.top + 'px'; spot.style.width = rect.width + 'px'; spot.style.height = rect.height + 'px'; }

        /* the closing "you're set" card is not a numbered step */
        const numbered = steps.filter((s) => !s.final).length;
        const last = index === steps.length - 1;
        q('.ob-title').textContent = step.title;
        q('.ob-text').textContent = step.text;
        q('.ob-count').textContent = step.final ? '' : stepLabel(index, numbered);
        q('.ob-dots').innerHTML = step.final ? '' : steps.filter((s) => !s.final).map((_, n) => `<span class="${n === index ? 'on' : ''}"></span>`).join('');
        q('.ob-icon').hidden = !step.final;
        q('.ob-foot').hidden = !!step.final;
        q('.ob-back').hidden = index === 0;
        q('.ob-skip').hidden = last;
        q('.ob-next').textContent = step.final ? (step.button || 'Done') : (last ? 'Done' : (index === 0 ? 'Start' : 'Next'));

        const box = pop.getBoundingClientRect();
        const spec = place(rect, { width: box.width, height: box.height }, { width: win.innerWidth, height: win.innerHeight });
        pop.style.left = spec.left + 'px';
        pop.style.top = spec.top + 'px';
        pop.style.setProperty('--ob-arrow', spec.arrow + 'px');
        pop.className = 'ob-pop side-' + spec.side + (step.final ? ' final' : '');
        q('.ob-next').focus();
    }

    function finish() {
        if (!root) return;
        token++;
        win.removeEventListener('resize', onResize);
        doc.removeEventListener('keydown', onKey, true);
        root.remove();
        root = null;
        if (openedNav) { setNav(false); openedNav = false; }
        if (navigated) { try { goTo(homeView); } catch { /* stays where it is */ } }
        write({ tour: 'done' });
        try { prevFocus?.focus?.(); } catch { /* element gone */ }
        if (opts.onFinish) opts.onFinish();
    }

    const onResize = () => { if (root) show(index); };
    function onKey(ev) {
        if (!root) return;
        if (ev.key === 'Escape') { ev.preventDefault(); finish(); }
        else if (ev.key === 'ArrowRight') { ev.preventDefault(); index < steps.length - 1 ? show(index + 1) : finish(); }
        else if (ev.key === 'ArrowLeft') { ev.preventDefault(); if (index > 0) show(index - 1); }
        else if (ev.key === 'Tab') {
            const focusable = [...root.querySelectorAll('.ob-pop button:not([hidden])')];
            if (!focusable.length) return;
            const first = focusable[0], lastEl = focusable[focusable.length - 1];
            if (ev.shiftKey && doc.activeElement === first) { ev.preventDefault(); lastEl.focus(); }
            else if (!ev.shiftKey && doc.activeElement === lastEl) { ev.preventDefault(); first.focus(); }
            else if (!root.contains(doc.activeElement)) { ev.preventDefault(); first.focus(); }
        }
    }

    function start(from = 0) {
        if (root || !steps.length) return;
        shownView = null; navigated = false;
        prevFocus = doc.activeElement;
        root = doc.createElement('div');
        root.className = 'ob-root';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', 'Guided tour');
        root.innerHTML = `<div class="ob-block"></div><div class="ob-spot" hidden></div>
            <div class="ob-pop side-center" tabindex="-1"><span class="ob-arrow" aria-hidden="true"></span>
                <span class="ob-icon" hidden aria-hidden="true"><i class="fa-solid fa-circle-check"></i></span>
                <h3 class="ob-title"></h3><p class="ob-text"></p>
                <div class="ob-foot"><span class="ob-count"></span><span class="ob-dots" aria-hidden="true"></span></div>
                <div class="ob-btns"><button type="button" class="btn-small ob-skip">Skip tour</button><span class="ob-gap"></span>
                    <button type="button" class="btn-small ob-back">Back</button><button type="button" class="btn-primary ob-next">Next</button></div></div>`;
        doc.body.appendChild(root);
        root.querySelector('.ob-skip').addEventListener('click', finish);
        root.querySelector('.ob-back').addEventListener('click', () => show(index - 1));
        root.querySelector('.ob-next').addEventListener('click', () => (index >= steps.length - 1 ? finish() : show(index + 1)));
        win.addEventListener('resize', onResize);
        doc.addEventListener('keydown', onKey, true);
        show(from);
    }

    /* The first time: wait until the forced password change (if any) is out of the way. */
    async function autoStart() {
        if (opts.autoStart === false || read().tour === 'done') return;
        for (let waited = 0; waited < 600000 && doc.getElementById('force-password-overlay'); waited += 500) await sleep(500);
        if (read().tour === 'done') return;
        await sleep(400);
        start(0);
    }

    refresh();
    win.addEventListener('hashchange', refresh);
    win.addEventListener('focus', refresh);
    autoStart();

    return { start, refresh, finish, isOpen: () => !!root, seen: () => read().tour === 'done', key };
}

return { storageKey, stepLabel, progress, place, clipRect, checklistHtml, mount, PHONE_MAX };
}));
