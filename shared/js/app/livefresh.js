// livefresh.js
//
// "Live" refresh for a page that people watch: a small control (a dot, "Live · updated 3 s ago", a choice of 5 s / 15 s / Off and
// a Pause button) that calls the page's own quiet reload every few seconds, so new rows appear without pressing Ctrl+R.
//
//   const live = CurriculogicLive.create({
//       host,                            // the element the control is drawn in
//       key: 'logs',                     // remembers the choice for this browser tab
//       tick: async () => { ... },       // the quiet reload (no loading spinner, keep filters and page)
//       isOn: () => true,                // false while the page is not open: nothing runs
//       isBusy: () => false,             // true while the person is typing or choosing: this round is skipped
//       minSeconds: () => 5,             // a slower floor for a heavy reload (for example 15)
//   });
//   live.now();                          // reload once now (the page calls it after its own changes)
//
// It never runs while the browser tab is hidden, while paused, or while the choice is Off; coming back to the tab reloads at
// once if the page is out of date. One reload at a time: the next is timed from the END of the last one. It touches no
// database itself.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.CurriculogicLive = factory();
}(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const CHOICES = [5, 15, 0];            // seconds; 0 is Off
const DEFAULT_CHOICE = 5;

/* The choice that is valid now: a remembered one that is not on offer falls back to the default. */
function resolveChoice(stored) {
    const n = Number(stored);
    return stored !== null && stored !== undefined && stored !== '' && CHOICES.includes(n) ? n : DEFAULT_CHOICE;
}

/* Seconds between reloads: the chosen time, but never below the floor the page asks for. 0 means no reloading. */
function effectiveSeconds(choice, floor) {
    const c = Number(choice) || 0;
    if (c <= 0) return 0;
    return Math.max(c, Number(floor) || 0);
}

/* Should a round run now? Pure, so it can be tested. */
function shouldRun({ seconds, paused, hidden, on, busy, running }) {
    return seconds > 0 && !paused && !hidden && !!on && !busy && !running;
}

/* "just now", "3 s ago", "2 min ago". */
function agoText(sec) {
    const s = Math.max(0, Math.floor(sec));
    if (s < 3) return 'just now';
    if (s < 60) return s + ' s ago';
    return Math.floor(s / 60) + ' min ago';
}

function create(cfg) {
    const doc = (cfg.host && cfg.host.ownerDocument) || (typeof document !== 'undefined' ? document : null);
    const storageKey = 'curriculogic.live.' + (cfg.key || 'page');
    const read = () => { try { return window.sessionStorage.getItem(storageKey); } catch (e) { return null; } };
    const write = (v) => { try { window.sessionStorage.setItem(storageKey, String(v)); } catch (e) { /* private window: fine */ } };

    // This tab's own choice first; else the default set on the Profile page; else 5 seconds.
    const readDefault = () => { try { return window.localStorage.getItem('curriculogic.live.default'); } catch (e) { return null; } };
    let choice = resolveChoice(read() ?? readDefault());
    let paused = false;
    let running = false;
    let failed = false;
    let lastOk = Date.now();
    let timer = null;
    let clock = null;
    let el = null;

    const seconds = () => effectiveSeconds(choice, typeof cfg.minSeconds === 'function' ? cfg.minSeconds() : 0);
    const hidden = () => !!(doc && doc.hidden);

    function build() {
        if (el || !cfg.host || !doc) return;
        el = doc.createElement('div');
        el.className = 'live-bar';
        el.innerHTML =
            '<span class="live-dot" aria-hidden="true"></span>' +
            '<span class="live-text" role="status" aria-live="off"></span>' +
            '<label class="live-pick"><span class="live-pick-label">Live</span>' +
            '<select class="live-select" aria-label="How often this page updates by itself">' +
                '<option value="5">every 5 s</option><option value="15">every 15 s</option><option value="0">Off</option>' +
            '</select></label>' +
            '<button type="button" class="btn-small live-pause" aria-pressed="false">Pause</button>';
        cfg.host.appendChild(el);
        el.querySelector('.live-select').value = String(choice);
        el.querySelector('.live-select').addEventListener('change', (e) => {
            choice = resolveChoice(e.target.value);
            write(choice);
            if (choice > 0) paused = false;
            paint();
            schedule();
        });
        el.querySelector('.live-pause').addEventListener('click', () => {
            paused = !paused;
            paint();
            if (paused) clearTimeout(timer); else schedule(0);
        });
        doc.addEventListener('visibilitychange', () => {
            if (hidden()) return;
            const s = seconds();
            if (s > 0 && Date.now() - lastOk > s * 1000) schedule(0); else schedule();
        });
        clock = setInterval(paint, 1000);
    }

    function paint() {
        if (!el) return;
        const s = seconds();
        const on = s > 0 && !paused;
        el.classList.toggle('is-live', on && !failed);
        el.classList.toggle('is-paused', paused);
        el.classList.toggle('is-off', s === 0);
        el.classList.toggle('is-failed', failed && on);
        const text = el.querySelector('.live-text');
        text.textContent = s === 0 ? 'Live updates are off'
            : paused ? 'Paused'
            : failed ? 'Could not update. Trying again.'
            : 'Live · updated ' + agoText((Date.now() - lastOk) / 1000);
        const btn = el.querySelector('.live-pause');
        btn.textContent = paused ? 'Resume' : 'Pause';
        btn.setAttribute('aria-pressed', String(paused));
        btn.disabled = s === 0;
    }

    async function round() {
        const s = seconds();
        const state = { seconds: s, paused, hidden: hidden(), on: cfg.isOn ? cfg.isOn() : true, busy: cfg.isBusy ? cfg.isBusy() : false, running };
        if (!shouldRun(state)) { schedule(); return; }
        running = true;
        try { await cfg.tick(); failed = false; lastOk = Date.now(); }
        catch (e) { failed = true; if (typeof console !== 'undefined') console.warn('live refresh failed:', e && e.message); }
        running = false;
        paint();
        schedule();
    }

    function schedule(delay) {
        clearTimeout(timer);
        const s = seconds();
        if (s <= 0 || paused) return;
        timer = setTimeout(round, delay === undefined ? s * 1000 : delay);
    }

    build();
    paint();
    schedule();

    return {
        /* Reload once now, whatever the choice, and keep the timing going. */
        async now() {
            if (running) return;
            running = true;
            try { await cfg.tick(); failed = false; lastOk = Date.now(); } catch (e) { failed = true; }
            running = false;
            paint();
            schedule();
        },
        /* Called when the page opens: starts the clock from now. */
        wake() { lastOk = Date.now(); paint(); schedule(); },
        value() { return choice; },
        paused() { return paused; },
    };
}

return { create, resolveChoice, effectiveSeconds, shouldRun, agoText, CHOICES };

}));
