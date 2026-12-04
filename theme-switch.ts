// ═══════════════════════════════════════════════════════════════════════════════
// THEME SWITCH: loads the 3D switch (theme-switch-3d.ts, with three.js) once the
// page has loaded and gone idle, so it never holds up the page. The button
// draws the same switch in CSS until then, and keeps it without WebGL.
// Every page loads this: the top, /things and /hire through their bundles,
// /blog, /work and 404 as /theme-switch.js.
// ═══════════════════════════════════════════════════════════════════════════════

import './console-hire';

// The view count (page-views.ts), loaded only by a page with a mark for it: a blog post
if (document.querySelectorAll('[data-page-views]').length > 0) import('./page-views').catch(() => { });

const button = document.getElementById('theme-toggle');

function countContactClick(): void {
    try {
        navigator.sendBeacon('/api/event', JSON.stringify({ event: 'contact_click_x', page: location.pathname }));
    } catch { }
}

document.querySelectorAll<HTMLAnchorElement>('a.link-row[href="https://x.com/e___sp9"]').forEach(link => {
    link.addEventListener('click', countContactClick);
    // A middle click opens the link in a new tab without firing click
    link.addEventListener('auxclick', event => {
        if (event.button === 1) countContactClick();
    });
});

function whenIdle(run: () => void): void {
    if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 2000 });
    else setTimeout(run, 200);
}

if (button) {
    const load = () => whenIdle(() => {
        import('./theme-switch-3d')
            .then(({ mountSwitch3d }) => mountSwitch3d(button))
            // Not loaded (offline, blocked): the CSS switch stays
            .catch(() => { });
    });
    if (document.readyState === 'complete') load();
    else window.addEventListener('load', load, { once: true });
}
