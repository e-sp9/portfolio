// ─────────────────────────────────────────────────────────────────────────────
// The wash of colour behind the 3D model on the top page (#calm-bg): the picture
// of the shown model (calm.ts, calm-palettes.ts), changed with the model in a
// cross-fade. style.css places it, veils it and times the fade; see docs/DESIGN.md, 6.6.
// ─────────────────────────────────────────────────────────────────────────────

import { type CalmField, calmFieldSteps, darkPalette, paintCalmSteps, PICTURE_SIZE } from './calm';
import { CALM_PALETTES, MODEL_CALM, type ModelCalm } from './calm-palettes';

/** How long a picture is worked on before the page gets its turn again (ms) */
const SLICE_MS = 6;

/** What a picture rejects with once nothing wants it any more: made ahead and let go, or the wash stopped */
const dropped = () => new DOMException('The picture is no longer wanted', 'AbortError');

interface Job {
    steps: Generator<void, unknown>;
    resolve(value: unknown): void;
    reject(error: unknown): void;
    /** True once nothing waits for what the job makes: it stops before its next slice */
    dropped(): boolean;
}

/** A picture on its way. Asked for again while it is, it is shared: one picture is never made twice at once. */
interface Making<Picture> {
    promise: Promise<Picture>;
    seed: string;
    /** Asked for by the page (to show it, or to have it ready): made whatever happens */
    needed: boolean;
    /** Goes before the pictures made ahead */
    urgent: boolean;
    /** Asked for ahead only: dropped once every one of these is aborted, unless it is needed */
    ahead: Set<AbortSignal>;
    /** Its painting, once its field is there */
    job: Job | null;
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

interface GetOptions {
    /** Before the pictures made ahead (the default), or after them */
    urgent?: boolean;
    /**
     * Made ahead, for as long as this is not aborted. A picture that only such requests want is
     * dropped when the last of them is aborted: taken out of the queue, or stopped between two
     * slices. Asked for without it, by the page, the same picture is kept on.
     */
    ahead?: AbortSignal;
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
    /** What is made: the fields by seed, the pictures by theme and path */
    const fields = new Map<string, CalmField>();
    const pictures = new Map<string, Picture>();
    /** What is on its way, by the same keys */
    const makingFields = new Map<string, { promise: Promise<CalmField>; job: Job }>();
    const making = new Map<string, Making<Picture>>();
    const queue: Job[] = [];
    let working = false;
    /** The theme whose pictures are kept (keepTheme); both until one is chosen */
    let keptDark: boolean | null = null;
    /** Set by stop: nothing more is made */
    let stopped = false;

    const isDropped = (picture: Making<Picture>) => !picture.needed && [...picture.ahead].every((signal) => signal.aborted);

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
                    if (stopped || job.dropped()) throw dropped();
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

    function run<T>(steps: Generator<void, T>, urgent: boolean, isJobDropped: () => boolean): { job: Job; promise: Promise<T> } {
        let job!: Job;
        const promise = new Promise<T>((resolve, reject) => {
            job = { steps, resolve: resolve as Job['resolve'], reject, dropped: isJobDropped };
        });
        if (urgent) queue.unshift(job);
        else queue.push(job);
        void work();
        return { job, promise };
    }

    /** Moves a job that waits in the queue to its front */
    function promote(job: Job | null | undefined) {
        const at = job ? queue.indexOf(job) : -1;
        if (at > 0) queue.unshift(...queue.splice(at, 1));
    }

    /**
     * Lets go of what is no longer wanted: what waits in the queue goes at once, the job at work
     * stops before its next slice. Forgotten here and now, so a picture asked for again right
     * after is made afresh instead of sharing one that is about to fail.
     */
    function sweep() {
        for (const [key, picture] of making) if (isDropped(picture)) making.delete(key);
        for (const [seed, field] of makingFields) if (field.job.dropped()) makingFields.delete(seed);
        for (let at = queue.length - 1; at >= 0; at--) {
            const job = queue[at]!;
            if (job.dropped()) {
                queue.splice(at, 1);
                job.reject(dropped());
            }
        }
    }

    /** The field of `seed`, made once, for the pictures of both themes. It is dropped when no picture on its way wants it any more. */
    function fieldOf(seed: string, urgent: boolean): Promise<CalmField> {
        const made = fields.get(seed);
        if (made) return Promise.resolve(made);
        const on = makingFields.get(seed);
        if (on) {
            if (urgent) promote(on.job);
            return on.promise;
        }
        const field = run(fieldSteps(seed), urgent, () => ![...making.values()].some((picture) => picture.seed === seed && !isDropped(picture)));
        makingFields.set(seed, field);
        field.promise.then(
            (value) => fields.set(seed, value),
            () => {},
        ).finally(() => {
            if (makingFields.get(seed) === field) makingFields.delete(seed);
        });
        return field.promise;
    }

    return {
        /** The picture of the model at `path` for the theme; null for a model without a wash */
        get(path: string, dark: boolean, { urgent = true, ahead }: GetOptions = {}): Promise<Picture> | null {
            const wash = washes[path];
            if (!wash) return null;
            if (stopped) return Promise.reject(dropped());
            const key = `${dark ? 'dark' : 'light'} ${path}`;
            const made = pictures.get(key);
            if (made !== undefined) return Promise.resolve(made);
            if (ahead?.aborted) return Promise.reject(dropped());

            let picture = making.get(key);
            if (picture && isDropped(picture)) {
                making.delete(key);
                picture = undefined;
            }
            if (picture) {
                // Already on its way: the same picture, now wanted by the page too, and sooner
                if (!ahead) picture.needed = true;
                if (urgent && !picture.urgent) {
                    picture.urgent = true;
                    promote(picture.job);
                    promote(makingFields.get(picture.seed)?.job);
                }
            } else {
                const own: Making<Picture> = { promise: null!, seed: wash.seed, needed: !ahead, urgent, ahead: new Set(), job: null };
                making.set(key, own);
                const palette = dark ? darkPalette(CALM_PALETTES[wash.palette]) : CALM_PALETTES[wash.palette];
                own.promise = fieldOf(wash.seed, urgent)
                    .then((field) => {
                        if (isDropped(own)) throw dropped();
                        const paint = run(paintSteps(field, palette, wash.seed), own.urgent, () => isDropped(own));
                        own.job = paint.job;
                        return paint.promise;
                    })
                    .then((pixels) => {
                        const done = toPicture(pixels);
                        // The other theme's pictures are not kept (keepTheme); this one is still handed to whoever asked
                        if (keptDark === null || keptDark === dark) pictures.set(key, done);
                        return done;
                    })
                    .finally(() => {
                        if (making.get(key) === own) making.delete(key);
                    });
                picture = own;
            }
            if (ahead) {
                picture.ahead.add(ahead);
                ahead.addEventListener('abort', sweep, { once: true });
            }
            return picture.promise;
        },
        /** Drops the pictures of the other theme; the fields stay, so they are only painted again. Those on their way go on. */
        keepTheme(dark: boolean) {
            keptDark = dark;
            const kept = dark ? 'dark ' : 'light ';
            for (const key of pictures.keys()) if (!key.startsWith(kept)) pictures.delete(key);
        },
        /** Stops for good: what waits goes at once, the job at work before its next slice, and nothing is kept */
        stop() {
            stopped = true;
            making.clear();
            makingFields.clear();
            pictures.clear();
            for (const job of queue.splice(0)) job.reject(dropped());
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
    /** Hides the wash while the model cannot be drawn (its WebGL context is lost), and brings it back */
    setHidden(hidden: boolean): void;
    /** Stops for good: what is on its way is not shown, and nothing more is made ahead */
    destroy(): void;
}

const NONE: CalmBackground = { prepare() {}, show() {}, setTheme() {}, setHidden() {}, destroy() {} };

/** Runs `task` once the page is idle, where the browser can tell; gives back what calls it off */
function whenIdle(task: () => void): () => void {
    if (typeof requestIdleCallback === 'function') {
        const id = requestIdleCallback(task, { timeout: 2000 });
        return () => cancelIdleCallback(id);
    }
    const id = setTimeout(task, 300);
    return () => clearTimeout(id);
}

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
    let destroyed = false;
    /** Counts what the page asked to show: a picture is shown only in answer to the last request */
    let generation = 0;
    /** The neighbours of the shown model made ahead: the wait for an idle moment, then their pictures */
    let ahead: AbortController | null = null;

    function stopAhead() {
        ahead?.abort();
        ahead = null;
    }

    /** Makes the neighbours of `path` in the rotation ahead, while nothing else is going on */
    function makeAhead(path: string) {
        stopAhead();
        const at = order.indexOf(path);
        if (at < 0) return;
        const controller = (ahead = new AbortController());
        const { signal } = controller;
        const theme = dark;
        signal.addEventListener('abort', whenIdle(() => {
            for (const step of [1, -1]) {
                void pictures.get(order[(at + step + order.length) % order.length]!, theme, { urgent: false, ahead: signal })?.catch(() => {});
            }
        }), { once: true });
    }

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
        const request = ++generation;
        // Asked for before the neighbours are let go: the one on its way ahead is the picture wanted now
        const wanted = pictures.get(path, dark);
        stopAhead();
        root!.classList.toggle('calm-none', !wanted);
        if (!wanted) return;
        wanted.then((picture) => {
            // Only the answer to the last request is shown, and with the change of that request
            if (request !== generation) return;
            present(picture, MODEL_CALM[path]!.palette, change);
            makeAhead(path);
        }, (error) => {
            // A picture is only dropped when the wash is destroyed
            if ((error as Error)?.name !== 'AbortError') console.error('Background picture error:', error);
        });
    }

    return {
        prepare(path) {
            if (destroyed) return;
            void pictures.get(path, dark)?.catch(() => {});
        },
        show(path) {
            if (destroyed || path === target) return;
            target = path;
            update('model');
        },
        setTheme(next) {
            if (destroyed || next === dark) return;
            dark = next;
            pictures.keepTheme(dark);
            update('theme');
        },
        setHidden(hidden) {
            root!.classList.toggle('calm-hidden', hidden);
        },
        destroy() {
            destroyed = true;
            generation++;
            target = null;
            stopAhead();
            pictures.stop();
            showing = null;
            root!.replaceChildren();
            delete root!.dataset.palette;
            delete root!.dataset.fade;
        },
    };
}
