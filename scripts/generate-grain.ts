/** Bake the seamless silver-grain texture once with bun scripts/generate-grain.ts. */
import { crc32, deflateSync } from 'node:zlib';

const size = 480;
// Each row starts with filter byte 0 (None). Match the canvas's clamped rounding.
const rows = new Uint8ClampedArray((size + 1) * size);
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
        rows[y * (size + 1) + 1 + x] = 128 + 122 * Math.tanh(grain * amplitude * 1.58);
    }
}

function chunk(type: string, data: Buffer = Buffer.alloc(0)) {
    const result = Buffer.alloc(12 + data.length);
    result.writeUInt32BE(data.length);
    result.write(type, 4, 'ascii');
    data.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
}

const header = Buffer.alloc(13);
header.writeUInt32BE(size, 0);
header.writeUInt32BE(size, 4);
header[8] = 8; // 8-bit depth, grayscale (type 0), no interlacing
const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND'),
]);
await Bun.write(new URL('../public/silver.png', import.meta.url), png);
