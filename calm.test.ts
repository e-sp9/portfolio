import { describe, expect, test } from 'bun:test';
import { CALM_PARAMS, type CalmField, calmField, calmFieldSteps, darkPalette, FIELD_SIZE, hashSeed, mulberry32, paintCalm, paintCalmSteps, PICTURE_SIZE } from './calm';
import { createCalmPictures } from './calm-background';
import { CALM_PALETTES, MODEL_CALM, type ModelCalm } from './calm-palettes';
import { MODELS } from './models';

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

function luminance([red, green, blue]: Rgb): number {
    const linear = (value: number) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** How far a colour is from grey, 0 to 1 */
function saturation([red, green, blue]: Rgb): number {
    const max = Math.max(red, green, blue);
    return max === 0 ? 0 : (max - Math.min(red, green, blue)) / max;
}

describe('the palettes of the models', () => {
    test('are the eight of the eyecatches, each a ramp from light to deep and two accents', () => {
        expect(Object.keys(CALM_PALETTES).sort()).toEqual(['clay', 'dusk', 'ink', 'rose', 'sage', 'sand', 'slate', 'teal']);
        // Two of them as the skill writes them, in full
        expect(CALM_PALETTES.sage).toEqual({ ramp: ['#f2f3ef', '#e2e7dc', '#c9d3c1', '#a3b39c', '#738a74', '#4a5f4e'], accents: ['#d9824f', '#e2b04a'] });
        expect(CALM_PALETTES.ink).toEqual({ ramp: ['#f3f3f2', '#e2e2e0', '#c8c8c5', '#9e9e9a', '#6a6a67', '#3f3f3d'], accents: ['#3b82f6', '#e8c547'] });
        for (const [name, { ramp, accents }] of Object.entries(CALM_PALETTES)) {
            expect({ name, ramp: ramp.length, accents: accents.length }).toEqual({ name, ramp: 6, accents: 2 });
            for (const colour of [...ramp, ...accents]) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
            const lights = ramp.map((colour) => luminance(rgb(colour)));
            expect({ name, lights }).toEqual({ name, lights: lights.toSorted((a, b) => b - a) });
        }
    });

    test('draw with the settings of the eyecatches', () => {
        expect(CALM_PARAMS).toEqual({
            scale: 0.4,
            warp: 1.05,
            contrast: 0.85,
            gamma: 1.25,
            soft: 0.45,
            grain: 26,
            lineWidth: 0.02,
            ribbons: [[0.68, 0.74, 1]],
            lines: [[0.84, 0]],
        });
    });

    test('every model has a palette no other model has, and a seed of its own', () => {
        expect(Object.keys(MODEL_CALM).sort()).toEqual(MODELS.map((model) => model.path).sort());
        const washes = MODELS.map((model) => MODEL_CALM[model.path]!);
        expect(new Set(washes.map((wash) => wash.palette)).size).toBe(MODELS.length);
        expect(new Set(washes.map((wash) => wash.seed)).size).toBe(MODELS.length);
        for (const wash of washes) expect(CALM_PALETTES[wash.palette]).toBeDefined();
    });

    test('the first model, shown on load, has the sage of the eyecatch the palettes started from', () => {
        expect(MODEL_CALM[MODELS[0]!.path]!.palette).toBe('sage');
        // The blue-greys the page already is stay out of the rotation
        const used = MODELS.map((model) => MODEL_CALM[model.path]!.palette);
        expect(used).not.toContain('slate');
        expect(used).not.toContain('ink');
    });

    test('the dark theme paints the same hue low and muted, up from the ground of the page', () => {
        for (const [name, palette] of Object.entries(CALM_PALETTES)) {
            const dark = darkPalette(palette);
            expect(dark.ramp[0]).toBe('#0a0a0a');
            const lights = dark.ramp.map((colour) => luminance(rgb(colour)));
            expect({ name, lights }).toEqual({ name, lights: lights.toSorted((a, b) => a - b) });
            // The brightest of it stays far below the dimmest text of the dark theme (#737373, 0.17)
            expect(lights.at(-1)!).toBeLessThan(0.1);
            for (const [i, accent] of dark.accents.entries()) {
                expect(luminance(rgb(accent))).toBeLessThan(0.12);
                expect(luminance(rgb(accent))).toBeLessThan(luminance(rgb(palette.accents[i]!)));
            }
            // Muted: the deep end of the light ramp carries more colour
            if (saturation(rgb(palette.ramp[4]!)) > 0.05) expect(saturation(rgb(dark.ramp[5]!))).toBeLessThan(saturation(rgb(palette.ramp[4]!)));
            expect(dark.grain).toBeLessThan(CALM_PARAMS.grain);
        }
    });
});

describe('the seed', () => {
    test('gives the same numbers every time, and other numbers for another seed', () => {
        expect(hashSeed('gbc')).toBe(hashSeed('gbc'));
        expect(hashSeed('gbc')).not.toBe(hashSeed('gbd'));
        const take = (seed: string) => {
            const rand = mulberry32(hashSeed(seed));
            return Array.from({ length: 5 }, rand);
        };
        expect(take('gbc')).toEqual(take('gbc'));
        expect(take('gbc')).not.toEqual(take('psp'));
        for (const value of take('gbc')) expect(value >= 0 && value < 1).toBe(true);
    });

    test('decides the field: the same shape for the same seed, within 0 and 1', () => {
        const field = calmField('gbc');
        expect({ width: field.width, height: field.height, length: field.values.length })
            .toEqual({ ...FIELD_SIZE, length: FIELD_SIZE.width * FIELD_SIZE.height });
        expect(calmField('gbc').values).toEqual(field.values);
        expect(calmField('gbc-2').values).not.toEqual(field.values);
        let low = 1;
        let high = 0;
        for (const value of field.values) {
            low = Math.min(low, value);
            high = Math.max(high, value);
        }
        expect(low).toBeGreaterThanOrEqual(0);
        expect(high).toBeLessThan(1);
        // A shape, not a flat ground
        expect(high - low).toBeGreaterThan(0.3);
    });

    test('decides the picture: the same pixels for the same seed and palette', () => {
        const field = calmField('gbc');
        const picture = paintCalm(field, CALM_PALETTES.sage, 'gbc');
        expect(picture.length).toBe(PICTURE_SIZE.width * PICTURE_SIZE.height * 4);
        expect(Bun.hash(paintCalm(calmField('gbc'), CALM_PALETTES.sage, 'gbc'))).toBe(Bun.hash(picture));
        expect(Bun.hash(paintCalm(field, CALM_PALETTES.sage, 'other'))).not.toBe(Bun.hash(picture));
        expect(Bun.hash(paintCalm(field, CALM_PALETTES.teal, 'gbc'))).not.toBe(Bun.hash(picture));
    });

    test('made a few rows at a time, the field and the picture come out the same', () => {
        const steps = calmFieldSteps('gbc');
        let pauses = 0;
        let field: CalmField;
        for (;;) {
            const step = steps.next();
            if (step.done) {
                field = step.value;
                break;
            }
            pauses++;
        }
        expect(pauses).toBeGreaterThan(5);
        expect(field.values).toEqual(calmField('gbc').values);

        const painting = paintCalmSteps(field, CALM_PALETTES.sage, 'gbc', PICTURE_SIZE, 10);
        let painted = painting.next();
        let paintPauses = 0;
        while (!painted.done) {
            paintPauses++;
            painted = painting.next();
        }
        expect(paintPauses).toBe(PICTURE_SIZE.height / 10 - 1);
        expect(Bun.hash(painted.value)).toBe(Bun.hash(paintCalm(field, CALM_PALETTES.sage, 'gbc')));
    });
});

describe('the picture', () => {
    const size = { width: 160, height: 90 };

    test('is opaque, and light on the whole: between the paper and the middle of its ramp', () => {
        for (const [path, wash] of Object.entries(MODEL_CALM)) {
            const palette = CALM_PALETTES[wash.palette];
            const pixels = paintCalm(calmField(wash.seed), palette, wash.seed, size);
            const mean: Rgb = [0, 0, 0];
            let seeThrough = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] !== 255) seeThrough++;
                for (let c = 0; c < 3; c++) mean[c]! += pixels[i + c]! / (pixels.length / 4);
            }
            expect(seeThrough).toBe(0);
            const [paper, middle] = [luminance(rgb(palette.ramp[0])), luminance(rgb(palette.ramp[3]))];
            const light = luminance(mean);
            // Gamma keeps the deep end to the smaller part, so the picture sits quietly behind the model
            expect({ path, quiet: light < paper && light > middle }).toEqual({ path, quiet: true });
        }
    });

    test('in the dark is low all over', () => {
        for (const wash of Object.values(MODEL_CALM)) {
            const pixels = paintCalm(calmField(wash.seed), darkPalette(CALM_PALETTES[wash.palette]), wash.seed, size);
            let brightest = 0;
            for (let i = 0; i < pixels.length; i += 4) brightest = Math.max(brightest, luminance([pixels[i]!, pixels[i + 1]!, pixels[i + 2]!]));
            expect(brightest).toBeLessThan(0.14);
        }
    });

    test('paints the accents at their heights: the ribbon and the contour', () => {
        // A field that rises evenly from left to right
        const width = 200;
        const field: CalmField = { width, height: 1, values: Float32Array.from({ length: width }, (_, x) => x / width) };
        const palette = { ramp: ['#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff'], accents: ['#ff0000', '#0000ff'], grain: 0 };
        const pixels = paintCalm(field, palette, 'accents', { width, height: 40 });
        const share = (from: number, to: number, isAccent: (r: number, g: number, b: number) => boolean) => {
            let hit = 0;
            let all = 0;
            for (let y = 0; y < 40; y++) {
                for (let x = Math.round(from * width); x < Math.round(to * width); x++) {
                    const i = (y * width + x) * 4;
                    all++;
                    if (isAccent(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!)) hit++;
                }
            }
            return hit / all;
        };
        const red = (r: number, g: number, b: number) => r > 200 && g < 60 && b < 60;
        const blue = (r: number, g: number, b: number) => b > 200 && r < 60 && g < 60;
        // The ribbon (second accent) fills the middle of its band and nothing outside it
        expect(share(0.7, 0.72, blue)).toBeGreaterThan(0.9);
        expect(share(0, 0.67, blue)).toBe(0);
        expect(share(0.75, 1, blue)).toBe(0);
        // The contour (first accent) is a line of grains around its height
        expect(share(0.835, 0.845, red)).toBeGreaterThan(0.5);
        expect(share(0, 0.81, red)).toBe(0);
        expect(share(0.87, 1, red)).toBe(0);
    });
});

describe('the pictures kept for the page', () => {
    const washes: Record<string, ModelCalm> = {
        '/a.glb': { palette: 'sage', seed: 'a' },
        '/b.glb': { palette: 'teal', seed: 'b' },
        '/c.glb': { palette: 'rose', seed: 'c' },
    };

    function setup(onPause: (pauses: number) => void = () => {}) {
        const made = { fields: [] as string[], paints: [] as string[], pauses: 0 };
        const tiny = { width: 8, height: 4 };
        let clock = 0;
        const pictures = createCalmPictures({
            washes,
            toPicture: (pixels) => ({ pixels }),
            *fieldSteps(seed) {
                made.fields.push(seed);
                return yield* calmFieldSteps(seed, tiny, 1);
            },
            *paintSteps(field, palette, seed) {
                made.paints.push(`${seed} ${palette.ramp[0]}`);
                return yield* paintCalmSteps(field, palette, seed, tiny, 1);
            },
            pause: async () => onPause(++made.pauses),
            // Every look at the clock is a slice gone by, so each row is a slice of its own
            now: () => (clock += 10),
        });
        return { pictures, made };
    }

    test('makes a picture once, and gives the same one from then on', async () => {
        const { pictures, made } = setup();
        const first = await pictures.get('/a.glb', false);
        expect(await pictures.get('/a.glb', false)).toBe(first!);
        await pictures.get('/b.glb', false);
        expect(await pictures.get('/a.glb', false)).toBe(first!);
        expect(made).toMatchObject({ fields: ['a', 'b'], paints: ['a #f2f3ef', 'b #eff4f3'] });
    });

    test('asked for twice before it is made, it is still made once', async () => {
        const { pictures, made } = setup();
        const [one, two] = await Promise.all([pictures.get('/a.glb', false), pictures.get('/a.glb', false)]);
        expect(one).toBe(two);
        expect(made.fields).toEqual(['a']);
        expect(made.paints).toHaveLength(1);
    });

    test('paints the dark theme over the same field, and after a change of theme only paints again', async () => {
        const { pictures, made } = setup();
        const light = await pictures.get('/a.glb', false);
        const dark = await pictures.get('/a.glb', true);
        expect(dark).not.toBe(light!);
        expect(made).toMatchObject({ fields: ['a'], paints: ['a #f2f3ef', 'a #0a0a0a'] });

        pictures.keepTheme(true);
        expect(await pictures.get('/a.glb', true)).toBe(dark!);
        const again = await pictures.get('/a.glb', false);
        expect(again).not.toBe(light!);
        expect(again!.pixels).toEqual(light!.pixels);
        expect(made).toMatchObject({ fields: ['a'], paints: ['a #f2f3ef', 'a #0a0a0a', 'a #f2f3ef'] });
    });

    test('has no picture for a model without a wash', () => {
        const { pictures, made } = setup();
        expect(pictures.get('/unknown.glb', false)).toBeNull();
        expect(made.fields).toEqual([]);
    });

    test('never works on in the turn of whoever asks, and hands the page its turn between slices', async () => {
        const { pictures, made } = setup();
        const asked = pictures.get('/a.glb', false);
        // Nothing is made before the first pause
        expect(made.fields).toEqual([]);
        await asked;
        // The field and the paint, 4 rows each: a pause before each starts, and after every row but its last
        expect(made.pauses).toBe(2 * (1 + 3));
    });

    test('a picture to show goes before the ones made ahead', async () => {
        const { pictures, made } = setup();
        const ahead = [pictures.get('/a.glb', false, { urgent: false }), pictures.get('/b.glb', false, { urgent: false })];
        const shown = pictures.get('/c.glb', false);
        await Promise.all([...ahead, shown]);
        expect(made.fields).toEqual(['c', 'a', 'b']);
    });

    test('a change of theme and back while a picture is made shares it: it is made once', async () => {
        const { pictures, made } = setup();
        const light = pictures.get('/a.glb', false);
        pictures.keepTheme(true);
        const dark = pictures.get('/a.glb', true);
        pictures.keepTheme(false);
        const back = pictures.get('/a.glb', false);
        expect(back).toBe(light);
        const [one, two] = await Promise.all([light, back, dark]);
        expect(one).toBe(two!);
        expect(made.fields).toEqual(['a']);
        expect(made.paints.toSorted()).toEqual(['a #0a0a0a', 'a #f2f3ef']);
        // The light one is kept; the dark one, of the theme left, is not
        expect(await pictures.get('/a.glb', false)).toBe(one!);
        await pictures.get('/a.glb', true);
        expect(made.paints.toSorted()).toEqual(['a #0a0a0a', 'a #0a0a0a', 'a #f2f3ef']);
    });

    test('a picture made ahead is dropped before it starts when its request is let go', async () => {
        const { pictures, made } = setup();
        const controller = new AbortController();
        const ahead = pictures.get('/a.glb', false, { urgent: false, ahead: controller.signal })!;
        controller.abort();
        await expect(ahead).rejects.toMatchObject({ name: 'AbortError' });
        // Asked for again, it is made afresh, and once
        const shown = await pictures.get('/a.glb', false);
        expect(shown).toBeDefined();
        expect(made).toMatchObject({ fields: ['a'], paints: ['a #f2f3ef'] });
    });

    test('a picture made ahead stops between two slices when its request is let go', async () => {
        const controller = new AbortController();
        // Let go halfway through the field
        const { pictures, made } = setup((pauses) => pauses === 3 && controller.abort());
        const ahead = pictures.get('/a.glb', false, { urgent: false, ahead: controller.signal })!;
        await expect(ahead).rejects.toMatchObject({ name: 'AbortError' });
        const pausesWhenDropped = made.pauses;
        expect(made).toMatchObject({ fields: ['a'], paints: [] });
        // Nothing went on after it
        await Bun.sleep(5);
        expect(made.pauses).toBe(pausesWhenDropped);
    });

    test('a picture on its way ahead that the page asks for is kept when the request ahead is let go', async () => {
        const { pictures, made } = setup();
        const controller = new AbortController();
        const ahead = pictures.get('/a.glb', false, { urgent: false, ahead: controller.signal })!;
        const shown = pictures.get('/a.glb', false)!;
        expect(shown).toBe(ahead);
        controller.abort();
        expect(await shown).toBeDefined();
        expect(made).toMatchObject({ fields: ['a'], paints: ['a #f2f3ef'] });
    });

    test('a picture made ahead goes to the front of the queue once the page asks for it', async () => {
        const { pictures, made } = setup();
        const controller = new AbortController();
        const ahead = ['/a.glb', '/b.glb'].map((path) => pictures.get(path, false, { urgent: false, ahead: controller.signal })!);
        const shown = pictures.get('/b.glb', false)!;
        controller.abort();
        await shown;
        await expect(ahead[0]!).rejects.toMatchObject({ name: 'AbortError' });
        expect(made).toMatchObject({ fields: ['b'], paints: ['b #eff4f3'] });
    });

    test('the field of a model is kept for the other theme while a picture still wants it', async () => {
        const { pictures, made } = setup();
        const controller = new AbortController();
        const ahead = pictures.get('/a.glb', false, { urgent: false, ahead: controller.signal })!;
        const dark = pictures.get('/a.glb', true)!;
        controller.abort();
        await expect(ahead).rejects.toMatchObject({ name: 'AbortError' });
        expect(await dark).toBeDefined();
        expect(made).toMatchObject({ fields: ['a'], paints: ['a #0a0a0a'] });
    });

    test('stopped, it drops what waits and what is at work, and makes nothing more', async () => {
        let stop = () => {};
        const { pictures, made } = setup((pauses) => pauses === 3 && stop());
        stop = () => pictures.stop();
        const asked = await Promise.allSettled([pictures.get('/a.glb', false)!, pictures.get('/b.glb', false, { urgent: false })!]);
        expect(asked.map((result) => result.status === 'rejected' && (result.reason as Error).name)).toEqual(['AbortError', 'AbortError']);
        await expect(pictures.get('/c.glb', false)!).rejects.toMatchObject({ name: 'AbortError' });
        expect(made).toMatchObject({ fields: ['a'], paints: [] });
    });

    test('a picture that could not be made is tried again the next time', async () => {
        let fail = true;
        const pictures = createCalmPictures({
            washes,
            toPicture: (pixels) => pixels.length,
            *fieldSteps(seed) {
                if (fail) throw new Error('no field');
                return yield* calmFieldSteps(seed, { width: 4, height: 2 });
            },
            *paintSteps(field, palette, seed) {
                return yield* paintCalmSteps(field, palette, seed, { width: 4, height: 2 });
            },
            pause: async () => {},
        });
        await expect(pictures.get('/a.glb', false)!).rejects.toThrow('no field');
        fail = false;
        expect(await pictures.get('/a.glb', false)).toBe(4 * 2 * 4);
    });
});
