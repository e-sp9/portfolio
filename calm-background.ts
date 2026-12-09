// ─────────────────────────────────────────────────────────────────────────────
// The wash of colour behind the 3D model on the top page (#calm-bg): the picture
// of the shown model (calm.ts, calm-palettes.ts), changed with the model in a
// cross-fade. style.css places it, veils it and times the fade; see docs/DESIGN.md, 6.6.
// ─────────────────────────────────────────────────────────────────────────────

import { type CalmField, calmFieldSteps, darkPalette, paintCalmSteps, PICTURE_SIZE } from './calm';
import { CALM_PALETTES, MODEL_CALM, type ModelCalm } from './calm-palettes';

/** How long a picture is worked on before the page gets its turn again (ms) */
const SLICE_MS = 6;

interface Job {
    steps: Generator<void, unknown>;
    resolve(value: unknown): void;
    reject(error: unknown): void;
}

interface PictureOptions<Picture> {
    /** The painted pixels (RGBA, PICTURE_SIZE) as what the page draws */
    toPicture(pixels: Uint8ClampedArray<ArrayBuffer>): Picture;
    /** The washes by model; those of the site unless a test gives its own */
    washes?: Readonly<Record<string, ModelCalm>>;
    /** The two steps of a picture (calm.ts) */
    fieldSteps?: typeof calmFieldSteps;
    paintSteps?: typeof paintCalmSteps;
    /** Gives the page its turn between two slices of work */
    pause?: () => Promise<void>;
    now?: () => number;
}

/**
 * The pictures of the models, made when first asked for and kept: the field of a model once,
 * its picture once per theme. The work is done a slice at a time, one picture after another,
 * so it never holds a frame for long; a picture asked for with `urgent` goes before the
 * ones being made ahead.
 */
export function createCalmPictures<Picture>({
    toPicture,
    washes = MODEL_CALM,
    fieldSteps = calmFieldSteps,
    paintSteps = paintCalmSteps,
    pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    now = () => performance.now(),
}: PictureOptions<Picture>) {
    const fields = new Map<string, Promise<CalmField>>();
    const pictures = new Map<string, Promise<Picture>>();
    const queue: Job[] = [];
    let working = false;

    async function work() {
        if (working) return;
        working = true;
        // Whoever asks for a picture goes on at once: the work starts in a turn of its own
        await pause();
        let job: Job | undefined;
        while ((job = queue.shift())) {
            try {
                let sliceEnd = now() + SLICE_MS;
                for (;;) {
                    const step = job.steps.next();
                    if (step.done) {
                        job.resolve(step.value);
                        break;
                    }
                    if (now() >= sliceEnd) {
                        await pause();
                        sliceEnd = now() + SLICE_MS;
                    }
                }
            } catch (error) {
                job.reject(error);
            }
        }
        working = false;
    }

    function run<T>(steps: Generator<void, T>, urgent: boolean): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const job: Job = { steps, resolve: resolve as Job['resolve'], reject };
            if (urgent) queue.unshift(job);
            else queue.push(job);
            void work();
        });
    }

    /** Keeps what `make` gives under `key`. What could not be made is forgotten, and tried again the next time it is asked for. */
    function kept<T>(made: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> {
        let promise = made.get(key);
        if (!promise) {
            const fresh = make();
            made.set(key, promise = fresh);
            fresh.catch(() => {
                if (made.get(key) === fresh) made.delete(key);
            });
        }
        return promise;
    }

    return {
        /** The picture of the model at `path` for the theme; null for a model without a wash */
        get(path: string, dark: boolean, urgent = true): Promise<Picture> | null {
            const wash = washes[path];
            if (!wash) return null;
            return kept(pictures, `${dark ? 'dark' : 'light'} ${path}`, () => {
                const palette = dark ? darkPalette(CALM_PALETTES[wash.palette]) : CALM_PALETTES[wash.palette];
                return kept(fields, wash.seed, () => run(fieldSteps(wash.seed), urgent))
                    .then((field) => run(paintSteps(field, palette, wash.seed), urgent))
                    .then(toPicture);
            });
        },
        /** Drops the pictures of the other theme; the fields stay, so they are only painted again */
        keepTheme(dark: boolean) {
            const kept = dark ? 'dark ' : 'light ';
            for (const key of pictures.keys()) if (!key.startsWith(kept)) pictures.delete(key);
        },
    };
}

export interface CalmBackground {
    /** Makes the wash of the model at `path` ahead, so it is there when the model is shown */
    prepare(path: string): void;
    /** Shows the wash of the model at `path` in place of the one showing; none for a model without one */
    show(path: string): void;
    /** Follows the theme of the page */
    setTheme(dark: boolean): void;
}

const NONE: CalmBackground = { prepare() {}, show() {}, setTheme() {} };

/** Waits until the page is idle, where the browser can tell */
const whenIdle: (task: () => void) => void = typeof requestIdleCallback === 'function'
    ? (task) => requestIdleCallback(task, { timeout: 2000 })
    : (task) => setTimeout(task, 300);

/**
 * Sets up the wash in `root`, for the models at `order` (their paths, in the order of the
 * rotation). Two canvases: the lower one holds what shows, the upper one fades the next
 * picture in over it (the duration and the curve are its transition in style.css, none with
 * reduced motion). A picture that arrives while another fades in takes over from what is
 * on screen at that moment, so quick presses never make it jump.
 */
export function initCalmBackground(root: HTMLElement | null, order: readonly string[]): CalmBackground {
    if (!root) return NONE;
    const layer = (name: string) => {
        const canvas = document.createElement('canvas');
        canvas.className = name;
        canvas.width = PICTURE_SIZE.width;
        canvas.height = PICTURE_SIZE.height;
        return canvas;
    };
    const base = layer('calm-base');
    const top = layer('calm-top');
    const baseContext = base.getContext('2d');
    const topContext = top.getContext('2d');
    if (!baseContext || !topContext) return NONE;
    root.replaceChildren(base, top);

    const pictures = createCalmPictures<HTMLCanvasElement>({
        toPicture(pixels) {
            const canvas = layer('');
            canvas.getContext('2d')!.putImageData(new ImageData(pixels, PICTURE_SIZE.width, PICTURE_SIZE.height), 0, 0);
            return canvas;
        },
    });

    let dark = false;
    let target: string | null = null;
    let showing: HTMLCanvasElement | null = null;

    function present(picture: HTMLCanvasElement, palette: string, change: 'model' | 'theme') {
        if (picture === showing) return;
        showing = picture;
        root!.dataset.palette = palette;
        // What is on screen now becomes the lower layer: the upper one as far as it has faded in
        const faded = Number(getComputedStyle(top).opacity);
        if (faded > 0) {
            baseContext!.globalAlpha = faded;
            baseContext!.drawImage(top, 0, 0);
        }
        topContext!.drawImage(picture, 0, 0);
        root!.dataset.fade = change;
        top.style.transition = 'none';
        top.style.opacity = '0';
        // Without this the two values of opacity would be one change, and nothing would fade
        void top.offsetWidth;
        top.style.transition = '';
        top.style.opacity = '1';
    }

    function update(change: 'model' | 'theme') {
        const path = target;
        if (path === null) return;
        const wanted = pictures.get(path, dark);
        root!.classList.toggle('calm-none', !wanted);
        if (!wanted) return;
        const theme = dark;
        wanted.then((picture) => {
            // Only the last one asked for is shown
            if (target !== path || dark !== theme) return;
            present(picture, MODEL_CALM[path]!.palette, change);
            // The neighbours in the rotation are made ahead, while nothing else is going on
            whenIdle(() => {
                if (target !== path || dark !== theme) return;
                const at = order.indexOf(path);
                if (at < 0) return;
                for (const step of [1, -1]) void pictures.get(order[(at + step + order.length) % order.length]!, dark, false)?.catch(() => {});
            });
        }, (error) => console.error('Background picture error:', error));
    }

    return {
        prepare(path) {
            void pictures.get(path, dark)?.catch(() => {});
        },
        show(path) {
            if (path === target) return;
            target = path;
            update('model');
        },
        setTheme(next) {
            if (next === dark) return;
            dark = next;
            pictures.keepTheme(dark);
            update('theme');
        },
    };
}
