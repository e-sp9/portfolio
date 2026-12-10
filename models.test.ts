import { expect, test } from 'bun:test';
import { MODELS } from './models';

test('every model in the manifest has its .glb in public/', async () => {
    for (const m of MODELS) expect([m.path, await Bun.file(`public${m.path}`).exists()]).toEqual([m.path, true]);
});

test('the lineup opens with the keyboard I am making, then runs in the order the consoles were played', () => {
    expect(MODELS.map((m) => m.label)).toEqual([
        'OMNIS KEYBOARD',
        'GAME BOY COLOR',
        'GAME BOY ADVANCE SP',
        'NINTENDO DS',
        'NINTENDO DSi',
        'NINTENDO 3DS',
        'PSP',
    ]);
});

test('only the clamshells are seen from below, and only the keyboard from above', () => {
    const angle = (m: (typeof MODELS)[number]) => Math.sign(m.lookUp ?? 0);
    expect(MODELS.filter((m) => angle(m) > 0).map((m) => m.label)).toEqual(['GAME BOY ADVANCE SP', 'NINTENDO DS', 'NINTENDO DSi', 'NINTENDO 3DS']);
    expect(MODELS.filter((m) => angle(m) < 0).map((m) => m.label)).toEqual(['OMNIS KEYBOARD']);
    // 17 degrees down: with the camera's own 6 degrees, the 23 degrees the keyboard's design is pictured from
    expect(MODELS[0]!.lookUp! * 180 / Math.PI).toBeCloseTo(-17, 10);
});

test('every model has its year and three facts on one line of the spec window', () => {
    // The line as main.ts writes it, items between dots
    expect(MODELS.map((m) => [m.label, m.spec.join(' · ')])).toEqual([
        ['OMNIS KEYBOARD', '2026 · 37 KEYS · 50 DEG TENT · 55MM TRACKBALL'],
        ['GAME BOY COLOR', '1998 · SHARP SM83 8.4MHz · 160x144 TFT · 56 COLORS'],
        ['GAME BOY ADVANCE SP', '2003 · ARM7TDMI 16.78MHz · 240x160 TFT · CLAMSHELL'],
        ['NINTENDO DS', '2004 · ARM9 67MHz · DUAL 256x192 TFT · TOUCHSCREEN'],
        ['NINTENDO DSi', '2008 · ARM9 134MHz · DUAL 256x192 TFT · 2 CAMERAS'],
        ['NINTENDO 3DS', '2011 · DUAL ARM11 268MHz · 800x240 3D · CIRCLE PAD'],
        ['PSP', '2004 · MIPS R4000 333MHz · 480x272 TFT · UMD DRIVE'],
    ]);
    for (const m of MODELS) {
        // In Share Tech Mono's glyphs, capitals as the label (but MHz), and at most 50 characters
        const line = m.spec.join(' · ');
        expect([m.label, /^[0-9A-Z .x]+$/.test(m.spec.join('').replaceAll('MHz', ''))]).toEqual([m.label, true]);
        expect([m.label, line.length <= 50]).toEqual([m.label, true]);
        // With reduced motion the line wraps between items, two lines in the window: each item
        // and its dot fit a line, two items to a line at most
        expect([m.label, m.spec.every((item) => item.length <= 18)]).toEqual([m.label, true]);
        expect([m.label, /^(19|20)\d\d$/.test(m.spec[0])]).toEqual([m.label, true]);
    }
});
