import { MODELS } from './models';
import { mountOmnisView, type OmnisView } from './omnis-view';
import { mountWaitlist } from './omnis-waitlist';
import { initThemeController } from './theme-controller';
import './theme-switch';

// /omnis: the keyboard in 3D (omnis-view.ts, with the top page's .glb), the release notice form
// (omnis-waitlist.ts), and the theme, set before first paint by the inline script in omnis.html.

const OMNIS = MODELS.find((def) => def.path === '/models/meshopt/omnis.glb')!;

let view: OmnisView | null = null;
initThemeController({
    initialDarkMode: document.body.classList.contains('dark-mode'),
    onApply: (isDarkMode) => view?.applyTheme(isDarkMode),
});

view = mountOmnisView(OMNIS, {
    canvas: document.getElementById('omnis-canvas') as HTMLCanvasElement,
    stage: document.getElementById('omnis-stage')!,
    status: document.getElementById('omnis-status')!,
    retry: document.getElementById('omnis-retry') as HTMLButtonElement,
    still: '/omnis/hero_yoru.jpg',
}, document.body.classList.contains('dark-mode'));

const form = document.getElementById('waitlist-form');
if (form instanceof HTMLFormElement) mountWaitlist(form);
