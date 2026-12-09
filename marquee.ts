import { createRenderLoop } from './render-loop';

// ─────────────────────────────────────────────────────────────────────────────
// The marquee of the spec window under the model selector (docs/DESIGN.md,
// "Spec window"). A line that does not fit waits a beat at its start, moves
// left at one speed until its end shows, waits a beat there and starts over.
// The speed is the same for any length (linear: the eye reads text moving at
// a steady pace), so a longer line takes longer. A line that fits never moves.
// ─────────────────────────────────────────────────────────────────────────────

export interface MarqueeTiming {
    /** px per second, whatever the length of the line */
    speed: number;
    /** Seconds the start of the line rests before it moves */
    startDelay: number;
    /** Seconds the end of the line rests before the line goes back to its start */
    endDelay: number;
}

export const MARQUEE: MarqueeTiming = { speed: 40, startDelay: 1.1, endDelay: 1.3 };

/** A line wider than its window by no more than this (px) fits: the rest is rounding */
const FIT_TOLERANCE = 0.5;

/**
 * The most time (s) one frame adds. After a longer gap, as while a model is
 * parsed, the line carries on from where it was seen, rather than past its
 * wait at the start: below 10 frames a second, it moves slower.
 */
export const MAX_FRAME_STEP = 0.1;

/** Seconds of one round for a line `overflow` px wider than its window, or 0 when it fits */
export function marqueeCycle(overflow: number, timing = MARQUEE) {
    return overflow > FIT_TOLERANCE ? timing.startDelay + overflow / timing.speed + timing.endDelay : 0;
}

/** How far (px) the line has moved left `elapsed` seconds in, for a line `overflow` px wider than its window */
export function marqueeOffset(elapsed: number, overflow: number, timing = MARQUEE) {
    const cycle = marqueeCycle(overflow, timing);
    if (!cycle) return 0;
    const t = elapsed % cycle;
    return Math.min(overflow, Math.max(0, (t - timing.startDelay) * timing.speed));
}

/**
 * Where in its round (s) to carry on when a line `from` px too wide becomes
 * `to` px too wide (the window or the font changed): at the same offset while
 * it moves, its wait unchanged at the start, at the new end once it is past it.
 * A line that did not move, or will not now, starts over.
 */
export function marqueeCarry(elapsed: number, from: number, to: number, timing = MARQUEE) {
    const cycle = marqueeCycle(from, timing);
    if (!cycle || !marqueeCycle(to, timing)) return 0;
    const t = elapsed % cycle;
    if (t <= timing.startDelay) return t;
    const arrived = timing.startDelay + from / timing.speed;
    const end = timing.startDelay + to / timing.speed;
    if (t >= arrived) return end + (t - arrived);
    return Math.min(end, timing.startDelay + marqueeOffset(t, from, timing) / timing.speed);
}

/**
 * What stops the line: no spec shown (`off`), the page or the window out of
 * sight, reduced motion, and the pointer, the focus or a press on the window.
 * It moves only while nothing holds it.
 */
export type MarqueeHold = 'off' | 'hidden' | 'offscreen' | 'reduced' | 'hover' | 'focus' | 'press';

export interface MarqueeOptions {
    /** px by which the line is wider than its window, as laid out */
    measure(): number;
    /** Shows the line `offset` px to the left, of `overflow` */
    draw(offset: number, overflow: number): void;
    timing?: MarqueeTiming;
    requestFrame?: typeof requestAnimationFrame;
    cancelFrame?: typeof cancelAnimationFrame;
}

/** The marquee's clock: runs frames only while the line overflows and nothing holds it */
export function createMarquee({ measure, draw, timing = MARQUEE, requestFrame, cancelFrame }: MarqueeOptions) {
    let elapsed = 0;
    let overflow = 0;
    const holds = new Set<MarqueeHold>();
    const paint = () => draw(marqueeOffset(elapsed, overflow, timing), overflow);
    // Each frame adds the time since the last (MAX_FRAME_STEP at most); a held line adds none,
    // so it carries on where it stopped
    const setRunning = createRenderLoop((_, delta) => {
        elapsed = (elapsed + Math.min(delta, MAX_FRAME_STEP)) % (marqueeCycle(overflow, timing) || Infinity);
        paint();
    }, requestFrame, cancelFrame);
    const update = () => setRunning(marqueeCycle(overflow, timing) > 0 && holds.size === 0);
    return {
        /** Back to the start of the line, its wait first (a new line) */
        restart() {
            elapsed = 0;
            overflow = measure();
            paint();
            update();
        },
        /** Measures the line again, and carries on from where it stands */
        remeasure() {
            const next = measure();
            if (Math.abs(next - overflow) < 0.01) return;
            elapsed = marqueeCarry(elapsed, overflow, next, timing);
            overflow = next;
            paint();
            update();
        },
        hold(reason: MarqueeHold) {
            holds.add(reason);
            update();
        },
        release(reason: MarqueeHold) {
            holds.delete(reason);
            update();
        },
        get offset() {
            return marqueeOffset(elapsed, overflow, timing);
        },
    };
}

export type Marquee = ReturnType<typeof createMarquee>;

/**
 * Runs the marquee of `text` in `viewport`, the window `root`: held while the
 * page is hidden, the window is off screen, a mouse or a pen is over it, a
 * pointer is pressed on it, it has the keyboard's focus, and with reduced motion, where the line is not moved
 * (style.css lays it out to be read whole). The window takes the focus only
 * while its line moves, so the keyboard can stop it too.
 */
export function attachMarquee(root: HTMLElement, viewport: HTMLElement, text: HTMLElement, reducedMotion: MediaQueryList) {
    // The setting as its change events tell it. Chromium updates a query's matches when it is
    // read, and then does not report the change: reading it each frame would keep the change
    // event from main.ts too, which listens to the same query.
    let reduced = reducedMotion.matches;
    /** How much wider the line is than its window, moved or not */
    const cut = () => Math.max(0, text.getBoundingClientRect().width - viewport.clientWidth);
    let offset = 0;
    let overflow = 0;
    // The fades show at an edge with more of the line beyond it: as the marquee moves it,
    // or, with reduced motion, as the window is scrolled where the line is still too wide
    const fade = () => {
        const [start, end] = reduced
            ? [viewport.scrollLeft > FIT_TOLERANCE, viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - FIT_TOLERANCE]
            : [offset > 0, offset < overflow];
        viewport.classList.toggle('fade-start', start);
        viewport.classList.toggle('fade-end', end);
    };
    /** Focusable while the line moves, so the keyboard can stop it */
    const focusable = () => {
        if (!reduced && cut() > FIT_TOLERANCE) root.tabIndex = 0;
        else root.removeAttribute('tabindex');
    };
    const marquee = createMarquee({
        measure: () => reduced ? 0 : cut(),
        draw(at, of) {
            offset = at;
            overflow = of;
            text.style.transform = at ? `translateX(${-at}px)` : '';
            fade();
        },
    });

    /** Back to the start of the line: also where it was scrolled to with reduced motion */
    const restart = () => {
        viewport.scrollLeft = 0;
        marquee.restart();
        focusable();
    };
    const setReduced = () => {
        if (reduced) marquee.hold('reduced');
        else marquee.release('reduced');
        restart();
    };
    reducedMotion.addEventListener('change', (event) => {
        reduced = event.matches;
        setReduced();
    });
    viewport.addEventListener('scroll', fade, { passive: true });

    // Each pointer on its own: the mice and pens over the window, and the pointers pressed on
    // it, so one finger let go does not free the line from the mouse over it or another finger.
    // A finger is not over the window: a tap also sends pointerenter, with no pointerleave
    // until the next tap elsewhere, so touch stops the line only while pressed.
    const over = new Set<number>();
    const pressed = new Set<number>();
    const holdWhile = (reason: MarqueeHold, pointers: Set<number>) => {
        if (pointers.size) marquee.hold(reason);
        else marquee.release(reason);
    };
    root.addEventListener('pointerenter', (event) => {
        if (event.pointerType === 'touch') return;
        over.add(event.pointerId);
        holdWhile('hover', over);
    });
    root.addEventListener('pointerleave', (event) => {
        over.delete(event.pointerId);
        holdWhile('hover', over);
    });
    root.addEventListener('pointerdown', (event) => {
        pressed.add(event.pointerId);
        holdWhile('press', pressed);
    });
    for (const type of ['pointerup', 'pointercancel'] as const) {
        window.addEventListener(type, (event) => {
            pressed.delete(event.pointerId);
            holdWhile('press', pressed);
        });
    }
    // The window takes taps itself. Without a listener of its own, Chromium's touch adjustment
    // hands a tap near its top edge to the selector's buttons above it, which then switch the
    // model. The tap does nothing else: the press above has stopped the line while it lasted.
    root.addEventListener('click', () => {});
    // A press can end out of the page's sight (the window left mid-press): let it go
    window.addEventListener('blur', () => {
        pressed.clear();
        holdWhile('press', pressed);
    });
    // Focus from the keyboard: a click or a tap on the window focuses it too, but should not leave it stopped
    root.addEventListener('focusin', () => {
        if (root.matches(':focus-visible')) marquee.hold('focus');
    });
    root.addEventListener('focusout', () => marquee.release('focus'));

    const setPageVisible = () => {
        if (document.visibilityState === 'visible') marquee.release('hidden');
        else marquee.hold('hidden');
    };
    document.addEventListener('visibilitychange', setPageVisible);
    setPageVisible();
    new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting) marquee.release('offscreen');
        else marquee.hold('offscreen');
    }).observe(root);
    // The window's width (a resize) and the line's (its font coming in)
    const resized = new ResizeObserver(() => {
        marquee.remeasure();
        fade();
        focusable();
    });
    resized.observe(viewport);
    resized.observe(text);

    setReduced();
    return {
        /** A new line: from its start, after its wait */
        restart,
        hold: marquee.hold,
        release: marquee.release,
    };
}
