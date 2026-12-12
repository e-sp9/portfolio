import { expect, test } from 'bun:test';

test('only loading indicators blink and reduced motion stops them', async () => {
    const css = await Bun.file(new URL('./style.css', import.meta.url)).text();
    expect(css).not.toContain('dither-drift');
    expect(css).toMatch(/\.loader-text\s*\{[^}]*animation:\s*blink 1\.2s step-end infinite;/);
    expect(css).toMatch(/#model-label\.loading\s*\{[^}]*animation:\s*blink 1\.2s step-end infinite;/);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.loader-text,\s*#model-label\.loading\s*\{\s*animation:\s*none;/);
});
