// ─────────────────────────────────────────────────────────────────────────────
// The "calm" picture of the blog's eyecatches, for the wash of colour behind the
// 3D model on the top page (calm-background.ts shows it; docs/DESIGN.md, 6.6).
//
// The same drawing as the eyecatches: one large, slow shape from 2D simplex
// noise (fBm, warped twice through itself), painted in one hue from light to
// deep with the steps mixed by grain, an accent ribbon and a dotted contour at
// fixed heights, and the grain of paper on top.
//
// It is made in two steps, so the costly one is done once per model:
//   1. the field: the height of the shape, on a coarse grid (the shape is smooth)
//   2. the paint: the colours and the grain, at the size of the picture, from a
//      palette. The light and the dark theme paint the same field.
// Both depend on the seed alone: the same seed gives the same picture.
// ─────────────────────────────────────────────────────────────────────────────

/** A hue from light to deep (the ground), and the colours of the ribbon and the contour */
export interface CalmPalette {
    /** Six colours, #rrggbb, light to deep */
    ramp: readonly string[];
    /** Two colours, #rrggbb */
    accents: readonly string[];
    /** Paper grain, in levels of 255 from darkest to lightest; that of the eyecatches when left out */
    grain?: number;
}

/** How the shape is drawn. The values of the eyecatches (the "base" of their palettes.json). */
export const CALM_PARAMS = {
    /** Noise units over the height of the picture: small, for one large shape */
    scale: 0.4,
    /** How far the noise is pushed through itself */
    warp: 1.05,
    contrast: 0.85,
    /** Above 1, more of the picture stays light */
    gamma: 1.25,
    /** How much of the smooth blend goes into each grain-mixed pixel */
    soft: 0.45,
    /** Paper grain, in levels of 255 from darkest to lightest */
    grain: 26,
    /** Half the height of the contour */
    lineWidth: 0.02,
    /** Ribbons: [from, to, accent] in heights of the field */
    ribbons: [[0.68, 0.74, 1]],
    /** Contours: [height, accent] */
    lines: [[0.84, 0]],
} as const;

interface Size {
    width: number;
    height: number;
}

/** The grid the field is computed on, and the size of the painted picture (16:9) */
export const FIELD_SIZE: Readonly<Size> = { width: 160, height: 90 };
export const PICTURE_SIZE: Readonly<Size> = { width: 640, height: 360 };

type Rgb = readonly [number, number, number];

/** A seeded generator of numbers in [0, 1) */
export function mulberry32(seed: number): () => number {
    let a = seed;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A seed as a number */
export function hashSeed(seed: string): number {
    let h = 1779033703 ^ seed.length;
    for (let i = 0; i < seed.length; i++) {
        h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
        h = (h << 13) | (h >>> 19);
    }
    return h >>> 0;
}

const GRADIENTS = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

/** 2D simplex noise over a table shuffled by `rand`, about -1 to 1 */
function simplex(rand: () => number): (x: number, y: number) => number {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const t = p[i]!;
        p[i] = p[j]!;
        p[j] = t;
    }
    const perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) perm[i] = p[i & 255]!;

    const corner = (gi: number, x: number, y: number) => {
        let t = 0.5 - x * x - y * y;
        if (t <= 0) return 0;
        const g = GRADIENTS[gi & 7]!;
        t *= t;
        return t * t * (g[0] * x + g[1] * y);
    };
    return (xin, yin) => {
        const s = (xin + yin) * F2;
        const i = Math.floor(xin + s);
        const j = Math.floor(yin + s);
        const t = (i + j) * G2;
        const x0 = xin - (i - t);
        const y0 = yin - (j - t);
        const i1 = x0 > y0 ? 1 : 0;
        const j1 = 1 - i1;
        const ii = i & 255;
        const jj = j & 255;
        return 70 * (
            corner(perm[ii + perm[jj]!]!, x0, y0)
            + corner(perm[ii + i1 + perm[jj + j1]!]!, x0 - i1 + G2, y0 - j1 + G2)
            + corner(perm[ii + 1 + perm[jj + 1]!]!, x0 - 1 + 2 * G2, y0 - 1 + 2 * G2)
        );
    };
}

/** The height of the shape at each point of the grid, 0 to 1, row by row */
export interface CalmField {
    width: number;
    height: number;
    values: Float32Array;
}

/**
 * Computes the field of `seed`, a few rows at a time: each `next()` does `rowsPerStep` rows
 * and the last one returns the field, so the caller can leave the frame to the page in
 * between (calm-background.ts) or run it through at once (`calmField`).
 */
export function* calmFieldSteps(seed: string, { width, height }: Size = FIELD_SIZE, rowsPerStep = 8): Generator<void, CalmField> {
    const rand = mulberry32(hashSeed(seed));
    const noise = simplex(rand);
    const fbm = (x: number, y: number, octaves: number) => {
        let value = 0;
        let amplitude = 0.5;
        let frequency = 1;
        for (let i = 0; i < octaves; i++) {
            value += amplitude * noise(x * frequency, y * frequency);
            frequency *= 2.02;
            amplitude *= 0.5;
        }
        return value;
    };
    const o = Array.from({ length: 8 }, () => rand() * 200);
    const { scale, warp, contrast } = CALM_PARAMS;
    const values = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            // Both in heights of the picture, so the shape keeps its proportions at any width
            const px = (x / height) * scale;
            const py = (y / height) * scale;
            const qx = fbm(px + o[0]!, py + o[1]!, 3);
            const qy = fbm(px + o[2]!, py + o[3]!, 3);
            const rx = fbm(px + warp * qx + o[4]!, py + warp * qy + o[5]!, 3);
            const ry = fbm(px + warp * qx + o[6]!, py + warp * qy + o[7]!, 3);
            const v = fbm(px + warp * rx, py + warp * ry, 4);
            values[y * width + x] = Math.min(0.9999, Math.max(0, v * contrast + 0.5));
        }
        if ((y + 1) % rowsPerStep === 0 && y + 1 < height) yield;
    }
    return { width, height, values };
}

function rgb(hex: string): Rgb {
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

const smooth = (edge0: number, edge1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
};

/**
 * Paints `field` in `palette` into RGBA pixels, `width` × `height` of them, a few rows at a
 * time like `calmFieldSteps`. The grain comes from `seed`, apart from the field, so two
 * palettes painted over one field have theirs in the same places.
 */
export function* paintCalmSteps(field: CalmField, palette: CalmPalette, seed: string, { width, height }: Size = PICTURE_SIZE, rowsPerStep = 24): Generator<void, Uint8ClampedArray<ArrayBuffer>> {
    const ramp = palette.ramp.map(rgb);
    const accents = palette.accents.map(rgb);
    const { gamma, soft, lineWidth, ribbons, lines } = CALM_PARAMS;
    const grain = palette.grain ?? CALM_PARAMS.grain;
    const rand = mulberry32(hashSeed(`${seed}/grain`));
    const pixels = new Uint8ClampedArray(width * height * 4);
    const last = ramp.length - 1;
    // Where the centre of a pixel falls on the grid of the field
    const stepX = field.width / width;
    const stepY = field.height / height;
    let k = 0;
    for (let y = 0; y < height; y++) {
        const fy = Math.min(field.height - 1, Math.max(0, (y + 0.5) * stepY - 0.5));
        const y0 = Math.floor(fy);
        const y1 = Math.min(field.height - 1, y0 + 1);
        const wy = fy - y0;
        for (let x = 0; x < width; x++) {
            const fx = Math.min(field.width - 1, Math.max(0, (x + 0.5) * stepX - 0.5));
            const x0 = Math.floor(fx);
            const x1 = Math.min(field.width - 1, x0 + 1);
            const wx = fx - x0;
            const top = field.values[y0 * field.width + x0]! * (1 - wx) + field.values[y0 * field.width + x1]! * wx;
            const bottom = field.values[y1 * field.width + x0]! * (1 - wx) + field.values[y1 * field.width + x1]! * wx;
            const u = top * (1 - wy) + bottom * wy;

            // The ground: two neighbouring steps of the ramp mixed by grain, and a little of their blend
            const t = Math.pow(u, gamma) * last;
            const i = Math.min(last - 1, Math.floor(t));
            const f = t - i;
            const from = ramp[i]!;
            const to = ramp[i + 1]!;
            const pick = rand() < f ? to : from;
            let r = pick[0] + (from[0] + (to[0] - from[0]) * f - pick[0]) * soft;
            let g = pick[1] + (from[1] + (to[1] - from[1]) * f - pick[1]) * soft;
            let b = pick[2] + (from[2] + (to[2] - from[2]) * f - pick[2]) * soft;

            // A ribbon of an accent between two heights, thinning out in grains towards its edges
            for (const [low, high, accent] of ribbons) {
                if (u > low && u < high) {
                    const m = Math.min(u - low, high - u) / ((high - low) / 2);
                    if (rand() < smooth(0, 0.5, m) * 0.97 + 0.03) {
                        const c = accents[accent]!;
                        r += (c[0] - r) * 0.88;
                        g += (c[1] - g) * 0.88;
                        b += (c[2] - b) * 0.88;
                    }
                }
            }
            // A contour of grains along one height
            for (const [level, accent] of lines) {
                const e = Math.abs(u - level);
                if (e < lineWidth && rand() < Math.pow(1 - e / lineWidth, 1.5) * 0.95) {
                    const c = accents[accent]!;
                    r += (c[0] - r) * 0.92;
                    g += (c[1] - g) * 0.92;
                    b += (c[2] - b) * 0.92;
                    break;
                }
            }
            // Paper grain
            const n = (rand() - 0.5) * grain;
            pixels[k++] = r + n;
            pixels[k++] = g + n;
            pixels[k++] = b + n;
            pixels[k++] = 255;
        }
        if ((y + 1) % rowsPerStep === 0 && y + 1 < height) yield;
    }
    return pixels;
}

/** Runs the steps of a field or a picture through at once */
function finish<T>(steps: Generator<void, T>): T {
    for (;;) {
        const step = steps.next();
        if (step.done) return step.value;
    }
}

/** The field of `seed`, computed at once */
export function calmField(seed: string, size: Size = FIELD_SIZE): CalmField {
    return finish(calmFieldSteps(seed, size));
}

/** The picture of `field` in `palette`, painted at once */
export function paintCalm(field: CalmField, palette: CalmPalette, seed: string, size: Size = PICTURE_SIZE): Uint8ClampedArray<ArrayBuffer> {
    return finish(paintCalmSteps(field, palette, seed, size));
}

/** The ground of the dark theme (--bg of body.dark-mode in style.css) */
const DARK_GROUND: Rgb = [10, 10, 10];
/** How far each step of the dark ramp is from the ground towards the hue: the first is the ground itself */
const DARK_STEPS = [0, 0.12, 0.24, 0.37, 0.5, 0.62];
const DARK_ACCENT = 0.4;
/** How much of its colour the hue keeps in the dark */
const DARK_SATURATION = 0.7;
/** Less grain than on paper: at full strength it would be cut off at black, and show as noise */
const DARK_GRAIN = 8;

const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

/** A colour with `keep` of its saturation, around its own grey */
function muted(c: Rgb, keep: number): Rgb {
    const grey = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    return [grey + (c[0] - grey) * keep, grey + (c[1] - grey) * keep, grey + (c[2] - grey) * keep];
}

const between = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/**
 * The palette for the dark theme: the same hue, low and muted. The ground of the page stands
 * where the paper was, and the shape rises from it as far as a dim tone of the hue (the
 * fifth of the ramp, which carries it); the accents are dimmed the same way.
 */
export function darkPalette(palette: CalmPalette): CalmPalette {
    const hue = muted(rgb(palette.ramp[4]!), DARK_SATURATION);
    return {
        ramp: DARK_STEPS.map((k) => hex(between(DARK_GROUND, hue, k))),
        accents: palette.accents.map((accent) => hex(between(DARK_GROUND, muted(rgb(accent), DARK_SATURATION), DARK_ACCENT))),
        grain: DARK_GRAIN,
    };
}
