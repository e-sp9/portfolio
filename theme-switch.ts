// ═══════════════════════════════════════════════════════════════════════════════
// THEME SWITCH: loads the 3D switch (theme-switch-3d.ts, with three.js) after
// the first press, or when the home page with its 3D scene goes idle. The
// button draws the switch in CSS until then, and keeps it without WebGL.
// Every page loads this: the top, /things and /hire through their bundles,
// /blog, /work and 404 as /theme-switch.js.
// ═══════════════════════════════════════════════════════════════════════════════

import './console-hire';

// View counts (page-views.ts), loaded only by blog pages with marks for them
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
    const isHome = Boolean(document.getElementById('three-canvas'));
    const load = () => {
        import('./theme-switch-3d')
            .then(async ({ mountSwitch3d }) => {
                if (!isHome) {
                    // Let the CSS theme change paint before initializing WebGL.
                    const transition = document.body.getAnimations().find(animation =>
                        animation instanceof CSSTransition && animation.transitionProperty === 'background-color');
                    await transition?.finished.catch(() => { });
                }
                mountSwitch3d(button, isHome);
            })
            // Not loaded (offline, blocked): the CSS switch stays
            .catch(() => { });
    };
    if (isHome) {
        const loadWhenIdle = () => whenIdle(load);
        if (document.readyState === 'complete') loadWhenIdle();
        else window.addEventListener('load', loadWhenIdle, { once: true });
    } else {
        button.addEventListener('click', load, { once: true });
    }
}
