import { expect, test } from 'bun:test';
import { MARQUEE, STALL_GAP, createMarquee, marqueeCarry, marqueeCycle, marqueeOffset, type MarqueeHold } from './marquee';

const { speed, startDelay, endDelay } = MARQUEE;

test('the marquee waits about 1.1s, moves at 40px/s, rests about 1.3s at the end, then starts over', () => {
    expect(MARQUEE).toEqual({ speed: 40, startDelay: 1.1, endDelay: 1.3 });
    const overflow = 120;
    const travel = overflow / speed;
    // The start waits
    for (const t of [0, 0.5, 1.09, startDelay]) expect(marqueeOffset(t, overflow)).toBe(0);
    // Then a straight line: the same px for each second
    expect(marqueeOffset(startDelay + 0.5, overflow)).toBeCloseTo(20, 9);
    expect(marqueeOffset(startDelay + 1, overflow)).toBeCloseTo(40, 9);
    expect(marqueeOffset(startDelay + 2.25, overflow)).toBeCloseTo(90, 9);
    // The end shows and rests
    for (const t of [startDelay + travel, startDelay + travel + 0.7, startDelay + travel + endDelay - 0.01]) {
        expect(marqueeOffset(t, overflow)).toBeCloseTo(overflow, 9);
    }
    // And the round starts over from the start, with its wait
    const cycle = marqueeCycle(overflow);
    expect(cycle).toBeCloseTo(startDelay + travel + endDelay, 12);
    expect(marqueeOffset(cycle, overflow)).toBe(0);
    expect(marqueeOffset(cycle + startDelay - 0.01, overflow)).toBe(0);
    expect(marqueeOffset(cycle + startDelay + 1, overflow)).toBeCloseTo(40, 9);
});

test('the speed is the same for any length: a longer line takes longer, not faster', () => {
    for (const overflow of [8, 40, 117.5, 400, 2000]) {
        const at = (s: number) => marqueeOffset(startDelay + s, overflow);
        const moving = Math.min(overflow / speed, 3) / 2;
        // Per second over a stretch of the move, and per frame at 60Hz
        expect((at(moving) - at(moving / 2)) / (moving / 2)).toBeCloseTo(speed, 9);
        expect((at(moving) - at(moving - 1 / 60)) * 60).toBeCloseTo(speed, 6);
        expect(marqueeCycle(overflow) - startDelay - endDelay).toBeCloseTo(overflow / speed, 12);
    }
});

test('a line that fits never moves', () => {
    for (const overflow of [-30, 0, 0.4, 0.5]) {
        expect(marqueeCycle(overflow)).toBe(0);
        for (const t of [0, 1.2, 3, 60]) expect(marqueeOffset(t, overflow)).toBe(0);
    }
});

test('a line measured again carries on where it stands', () => {
    // Waiting at the start: the same wait
    expect(marqueeCarry(0.8, 120, 60)).toBeCloseTo(0.8, 12);
    // Moving: the same offset
    const t = startDelay + 1.5;
    expect(marqueeOffset(marqueeCarry(t, 120, 200), 200)).toBeCloseTo(marqueeOffset(t, 120), 9);
    expect(marqueeOffset(marqueeCarry(t, 120, 80), 80)).toBeCloseTo(marqueeOffset(t, 120), 9);
    // Past the new end: rests at it, with the whole wait there
    const past = marqueeCarry(t, 120, 30);
    expect(marqueeOffset(past, 30)).toBeCloseTo(30, 9);
    expect(past).toBeCloseTo(startDelay + 30 / speed, 12);
    // Resting at the end: at the new end, with the rest of the wait
    const resting = startDelay + 120 / speed + 0.4;
    expect(marqueeCarry(resting, 120, 200)).toBeCloseTo(startDelay + 200 / speed + 0.4, 12);
    // A line that now fits, or did not move before, starts over
    expect(marqueeCarry(t, 120, 0)).toBe(0);
    expect(marqueeCarry(t, 0, 120)).toBe(0);
});

/** A marquee on a hand-run clock: frames run only when step() is called, `dt` seconds apart */
function setup(overflow: number) {
    let id = 0;
    const pending = new Map<number, FrameRequestCallback>();
    let now = 0;
    const drawn: number[] = [];
    const line = { overflow };
    const marquee = createMarquee({
        measure: () => line.overflow,
        draw: (offset) => drawn.push(offset),
        requestFrame: (callback) => {
            pending.set(++id, callback);
            return id;
        },
        cancelFrame: (frame) => pending.delete(frame),
    });
    const step = (seconds: number, dt = 1 / 60) => {
        for (let t = 0; t < seconds - 1e-9; t += dt) {
            now += dt * 1000;
            const callbacks = [...pending.values()];
            pending.clear();
            for (const callback of callbacks) callback(now);
        }
    };
    /** Back to the start; its first frame starts the clock and adds no time (render-loop.ts) */
    const restart = () => {
        marquee.restart();
        step(1 / 60);
    };
    return { marquee, step, restart, pending, drawn, line };
}

test('the clock runs frames only while the line is cut and nothing holds it', () => {
    const fits = setup(0);
    fits.marquee.restart();
    expect(fits.pending.size).toBe(0);
    expect(fits.drawn).toEqual([0]);

    const { marquee, step, restart, pending } = setup(120);
    restart();
    expect(pending.size).toBe(1);
    // 1.1s waiting and 1s moving, at 60Hz and then at 120Hz
    step(startDelay + 0.5);
    step(0.5, 1 / 120);
    expect(marquee.offset).toBeCloseTo(40, 6);
    for (const reason of ['off', 'hidden', 'offscreen', 'reduced'] as MarqueeHold[]) {
        marquee.hold(reason);
        expect(pending.size).toBe(0);
        marquee.release(reason);
        expect(pending.size).toBe(1);
    }
});

test('hover, focus and a press stop the line at once, and it carries on from there when let go', () => {
    const { marquee, step, restart, pending } = setup(200);
    restart();
    step(startDelay + 1);
    for (const reason of ['hover', 'focus', 'press'] as MarqueeHold[]) {
        const before = marquee.offset;
        marquee.hold(reason);
        expect(pending.size).toBe(0);
        step(2);
        expect(marquee.offset).toBe(before);
        marquee.release(reason);
        // No jump for the time it was held: the first frame after it adds nothing
        step(1 / 60);
        expect(marquee.offset).toBeCloseTo(before, 9);
        step(0.5);
        expect(marquee.offset).toBeCloseTo(before + speed / 2, 6);
    }
    // Two at once: moves again only when both let go
    marquee.hold('hover');
    marquee.hold('focus');
    marquee.release('hover');
    expect(pending.size).toBe(0);
    marquee.release('focus');
    expect(pending.size).toBe(1);
});

test('a new line goes back to its start at once and waits before it moves', () => {
    const { marquee, step, restart, drawn, line } = setup(200);
    restart();
    step(startDelay + 2);
    expect(marquee.offset).toBeCloseTo(80, 6);
    line.overflow = 150;
    marquee.restart();
    expect(drawn.at(-1)).toBe(0);
    expect(marquee.offset).toBe(0);
    // The clock keeps running through the restart: no frame is lost
    step(startDelay - 0.05);
    expect(marquee.offset).toBe(0);
    step(0.55);
    expect(marquee.offset).toBeCloseTo(20, 6);
});

test('a resize measures the line again and carries on from where it stands', () => {
    const { marquee, step, restart, pending, line } = setup(200);
    restart();
    step(startDelay + 1);
    const before = marquee.offset;
    line.overflow = 300;
    marquee.remeasure();
    expect(marquee.offset).toBeCloseTo(before, 6);
    step(1);
    expect(marquee.offset).toBeCloseTo(before + speed, 4);
    // Wide enough to fit: back to the start, and no more frames
    line.overflow = 0;
    marquee.remeasure();
    expect(marquee.offset).toBe(0);
    expect(pending.size).toBe(0);
});

test('frames however few a second keep the speed; a stall adds no time, so a new line still waits at its start', () => {
    expect(STALL_GAP).toBe(0.25);
    const { marquee, step, restart } = setup(400);
    restart();
    // Through the wait and on at 5 frames a second (0.2s apart): all the time counts
    step(3.2, 0.2);
    expect(marquee.offset).toBeCloseTo((3.2 - startDelay) * speed, 6);
    // The page held up for 2.5s (a model parsed): no time added, then frames as usual
    marquee.restart();
    step(2.5, 2.5);
    expect(marquee.offset).toBe(0);
    step(startDelay - 0.05);
    expect(marquee.offset).toBe(0);
    step(0.55);
    expect(marquee.offset).toBeCloseTo(20, 6);
});
