import { expect, test } from 'bun:test';
import { renderNotFound } from '../not-found/page';
import { renderCase, renderIndex as renderWorkIndex } from '../work/pages';
import { SEED } from '../cms/seed';
import post from './fixtures/theme-toggle/post.json';
import { renderIndex, renderPost } from './pages';
import { THEME_TOGGLE_SCRIPT } from './theme-toggle';

const pages = [
    ['blog-index', () => renderIndex([post])],
    ['blog-empty', () => renderIndex([])],
    ['blog-post', () => renderPost([post], 0)],
    ['work-index', () => renderWorkIndex(SEED.works)],
    ['work-case', () => renderCase(SEED.works, 0)],
    ['404', () => renderNotFound()],
] as const;

for (const [name, render] of pages) {
    test(`${name} includes one shared controller immediately before the 3D switch`, async () => {
        const html = await render();

        const parts = html.split(THEME_TOGGLE_SCRIPT);
        expect(parts).toHaveLength(2);
        const afterComments = parts[1]!.replace(/^\s*(?:<!--[\s\S]*?-->\s*)*/, '');
        expect(afterComments.startsWith('<script type="module" src="/theme-switch.js"></script>')).toBe(true);
        expect(html.split("localStorage.setItem('portfolio-theme'")).toHaveLength(2);
    });
}
