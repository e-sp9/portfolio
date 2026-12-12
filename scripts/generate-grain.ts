/** Bake the seamless silver-grain texture once with bun scripts/generate-grain.ts. */
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ headless: true });
try {
    const page = await browser.newPage();
    const png = await page.evaluate(() => {
        const size = 480;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const context = canvas.getContext('2d')!;
        const frame = context.createImageData(size, size);
        let seed = 620425;
        const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
        const field = Float32Array.from({ length: size * size }, () => random() + random() + random() - 1.5);
        const at = (x: number, y: number) => field[(y % size) * size + x % size]!;
        const smooth = (t: number) => t * t * (3 - 2 * t);
        const mix = (x: number, y: number, t: number) => x + (y - x) * t;

        // Wrap each octave at the tile edge. All wavelengths divide 480 exactly.
        function layer(x: number, y: number, scale: number) {
            const period = size / scale;
            const u = x / scale, v = y / scale;
            const a = Math.floor(u), b = Math.floor(v);
            const dx = smooth(u - a), dy = smooth(v - b);
            const sample = (i: number, j: number) => at(31 * scale + i % period, 23 * scale + j % period);
            return mix(mix(sample(a, b), sample(a + 1, b), dx),
                mix(sample(a, b + 1), sample(a + 1, b + 1), dx), dy);
        }

        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const grain = 0.78 * at(x, y) + 0.68 * layer(x, y, 2) + 0.38 * layer(x, y, 3)
                    + 0.19 * layer(x, y, 6) + 0.1 * layer(x, y, 12);
                const amplitude = 1 + 0.24 * layer(x, y, 8) + 0.17 * layer(x, y, 30);
                const i = (y * size + x) * 4;
                frame.data.fill(128 + 122 * Math.tanh(grain * amplitude * 1.58), i, i + 3);
                frame.data[i + 3] = 255;
            }
        }
        context.putImageData(frame, 0, 0);
        return canvas.toDataURL().split(',')[1]!;
    });
    await Bun.write(new URL('../public/silver.png', import.meta.url), Buffer.from(png, 'base64'));
} finally {
    await browser.close();
}
