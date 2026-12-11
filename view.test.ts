import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import { MODELS } from './models';
import { CAMERA, FLOAT, FRAME_SHARE, LOW_HEIGHT, MOBILE_BP, POLAR, ROOM, SPEC_GAP, fitToRoom, frameView, frameZoom, placeModel, sidebarZoom, turnProfile, turnReach, type Room } from './view';

type View = (typeof CAMERA)[keyof typeof CAMERA];

/**
 * A screen, its canvas (as tall as the screen on desktop, mobileCanvas on mobile) and
 * where the model must stay on it, in px from the canvas's top: on desktop,
 * inside the virtual screen's band (style.css --vs-top / --vs-bottom), above
 * the spec window (bottomBand); on mobile and low screens, in the room main.ts
 * measures from the page. `sidebars`: on desktop, how far the sidebars leave
 * the middle free either way, which keeps a model with clearSidebars smaller.
 */
interface Screen { w: number; h: number; canvasH: number; view: View; band?: [number, number]; room?: Room; sidebars?: number }

/** The canvas's height on mobile (style.css): 70svh held upright, 60vh sideways */
const mobileCanvas = (w: number, h: number) => h * (h >= w ? 0.7 : 0.6);

/** The text unit (style.css --text-u) of a screen at most 15:8 */
const textU = (w: number, h: number) => w <= 1440 ? 1 : Math.max(1, Math.min(1 + (w - 1440) * 0.00025, 1.28, (h - 348) / 672));

/**
 * How far above the bottom of the screen the models end: at the spec window's top,
 * which stands in the frame above the band (style.css --spec-bottom, 12px from 1001px
 * and 20px from 769 to 1000px; --spec-h 18 × --text-u), less SPEC_GAP where framed by frameView.
 */
const bottomBand = (w: number, h: number, band: number, gap = SPEC_GAP) => band + (w > 1000 ? 12 : 20) + 18 * textU(w, h) + gap;

const SCREENS: Screen[] = [
    // Desktop, framed by frameView: the bands are 72px, 40px at 1000px and below
    ...[[1920, 1080, 72], [1440, 900, 72], [1366, 768, 72], [1280, 720, 72], [1001, 700, 72], [1000, 700, 40], [1000, 600, 40], [769, 800, 40]].map(([w, h, band]): Screen => ({
        w: w!, h: h!, canvasH: h!, view: CAMERA.desktop, band: [band!, h! - bottomBand(w!, h!, band!)],
    })),
    // Desktop layout at LOW_HEIGHT and below: between the bands, and between the
    // sidebars, whose inner edges are 300px in from the sides (142px at 1000px and below)
    ...[[1280, 480, 72, 300], [1000, 480, 40, 142], [932, 430, 40, 142], [844, 390, 40, 142]].map(([w, h, band, sidebar]): Screen => ({
        w: w!, h: h!, canvasH: h!, view: CAMERA.desktop, room: { top: band!, bottom: h! - bottomBand(w!, h!, band!, 0), side: w! / 2 - sidebar! },
    })),
    // Mobile: below the fixed 48px header, down to the bottom of the canvas
    ...[[768, 1024], [430, 932], [414, 896], [390, 844], [375, 812], [375, 667], [320, 568], [667, 375]].map(([w, h]): Screen => ({
        w: w!, h: h!, canvasH: mobileCanvas(w!, h!), view: CAMERA.mobile, room: { top: 48, bottom: mobileCanvas(w!, h!), side: w! / 2 },
    })),
];
const ROOMED = SCREENS.filter((s) => s.room);

/** Phones, where a model takes about 80% of the width unless its height stops it first (Issue #90) */
const PHONES = ROOMED.filter(({ w }) => w >= 375 && w <= 430);

test('frameView centers the view on the frame: unshifted between bands as tall as each other, raised by half of what the spec window takes', () => {
    expect(frameView(900, 72, 828)).toEqual({ zoom: frameZoom(900, 756), shift: 0 });
    // 1440×900: the window's top 102px above the bottom (72 + 12 + 18), the frame SPEC_GAP above it
    const at1440 = frameView(900, 72, 900 - 102 - SPEC_GAP);
    expect(at1440.zoom).toBeCloseTo(716 / 900 / FRAME_SHARE, 12);
    expect(at1440.shift).toBe(-20);
    // 1000×700: 78px (40 + 20 + 18)
    const at1000 = frameView(700, 40, 700 - 78 - SPEC_GAP);
    expect(at1000.zoom).toBeCloseTo(572 / 700 / FRAME_SHARE, 12);
    expect(at1000.shift).toBe(-24);
    // A tall screen keeps zoom 1, and only rises
    expect(frameView(1024, 40, 1024 - 78 - SPEC_GAP)).toEqual({ zoom: 1, shift: -24 });
});

test('the screens are the ones main.ts fits to a room', () => {
    for (const { w, h, room } of SCREENS) expect(!!room).toBe(w <= MOBILE_BP || h <= LOW_HEIGHT);
});

/** How far a model reaches from the middle of the view, as tangents of the angle off the view axis (as turnReach) */
interface Spread { up: number; down: number; left: number; right: number; faceOn: number }

/** Projects onto the plane one unit in front of the camera: x and y of a point there are the tangents */
const unit = new THREE.PerspectiveCamera(90, 1, 0.01, 100);

/**
 * How far `points` reach through a whole turn of the camera around the y
 * axis, seen from `position` swung to each polar angle of `phis`, in steps of
 * `step` degrees. faceOn is the width seen from the first angle, not turned.
 */
function spread(points: Iterable<THREE.Vector3>, position: readonly [number, number, number], phis: number[], step: number): Spread {
    const orbit = new THREE.Spherical().setFromVector3(new THREE.Vector3(...position));
    const v = new THREE.Vector3();
    const out = { up: -Infinity, down: -Infinity, left: -Infinity, right: -Infinity, faceOn: 0 };
    for (const phi of phis) {
        for (let deg = 0; deg < 360; deg += step) {
            unit.position.setFromSpherical(new THREE.Spherical(orbit.radius, phi, orbit.theta + deg * Math.PI / 180));
            unit.lookAt(0, 0, 0);
            unit.updateMatrixWorld(true);
            let left = -Infinity, right = -Infinity;
            for (const p of points) {
                v.copy(p).project(unit);
                if (v.y > out.up) out.up = v.y;
                if (-v.y > out.down) out.down = -v.y;
                if (-v.x > left) left = -v.x;
                if (v.x > right) right = v.x;
            }
            out.left = Math.max(out.left, left);
            out.right = Math.max(out.right, right);
            if (phi === phis[0] && deg === 0) out.faceOn = left + right;
        }
    }
    return out;
}

/**
 * Each model as placed on the page, with, for each camera, how far its hull
 * reaches through the turn as shown and tilted, and its reach from turnReach
 */
const placed = await Promise.all(MODELS.map(async (def) => {
    const model = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await Bun.file(`public${def.path}`).arrayBuffer(), '')).scene;
    model.scale.setScalar(placeModel(model, def));
    const profile = turnProfile(model, def);
    const all: THREE.Vector3[] = [];
    for (const bob of [FLOAT.bob, -FLOAT.bob]) {
        model.position.y = FLOAT.height - (def.sink ?? 0) + bob;
        model.updateMatrixWorld(true);
        model.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            const p = o.geometry.getAttribute('position');
            for (let i = 0; i < p.count; i++) all.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld));
        });
    }
    // A point's place on screen is a ratio of two linear functions, so the
    // farthest points are corners of the convex hull
    const points = new Set<THREE.Vector3>();
    for (const face of new ConvexHull().setFromPoints(all).faces) {
        let edge = face.edge;
        do { points.add(edge.head().point); edge = edge.next; } while (edge !== face.edge);
    }
    // The camera's polar angle as shown, and every one the user can turn it to: their
    // own within POLAR, lowered by lookUp and cut at the same limits (main.ts)
    const lowered = (phi: number) => THREE.MathUtils.clamp(phi + (def.lookUp ?? 0), POLAR.min, POLAR.max);
    const low = lowered(POLAR.min), high = lowered(POLAR.max);
    const steps = Math.ceil((high - low) * 180 / Math.PI);
    const tilts = Array.from({ length: steps + 1 }, (_, i) => low + (high - low) * i / steps);
    const seen = (view: View) => ({
        reach: turnReach(profile, def, view.position),
        shown: spread(points, view.position, [lowered(new THREE.Spherical().setFromVector3(new THREE.Vector3(...view.position)).phi)], 1),
        // The sweep takes the tilts 1° apart and the turn in 2° steps, so it may fall a little short
        tilted: spread(points, view.position, tilts, 2),
    });
    return { def, points, seen: new Map([CAMERA.desktop, CAMERA.mobile].map((view) => [view, seen(view)])) };
}));
type Placed = (typeof placed)[number];

/** The camera main.ts frames for `model` on `screen` */
function frame(model: Placed, screen: Screen) {
    const { w, canvasH, view, band, room, sidebars } = screen;
    const reach = model.seen.get(view)!.reach;
    const framed = room ? fitToRoom(reach, canvasH, view.fov, room) : frameView(canvasH, band![0], band![1]);
    const shift = framed.shift;
    const zoom = !room && sidebars && model.def.clearSidebars ? Math.min(framed.zoom, sidebarZoom(reach, canvasH, view.fov, sidebars)) : framed.zoom;
    const focal = canvasH / 2 / Math.tan(THREE.MathUtils.degToRad(view.fov / 2)) * zoom;
    return { w, canvasH, view, zoom, shift, focal };
}

/** Where `s` lands on the canvas framed by `f`, in px from its top left */
function onCanvas(s: Spread, { w, canvasH, shift, focal }: ReturnType<typeof frame>) {
    return {
        top: canvasH / 2 + shift - focal * s.up,
        bottom: canvasH / 2 + shift + focal * s.down,
        left: w / 2 - focal * s.left,
        right: w / 2 + focal * s.right,
        faceOn: focal * s.faceOn,
    };
}

/** Within `a`..`b`, give or take rounding: a model framed to a limit lands on it */
const within = (x: number, a: number, b: number) => x >= a - 1e-3 && x <= b + 1e-3;

const span = ({ left, right, top, bottom }: ReturnType<typeof onCanvas>) => `${left.toFixed(1)}..${right.toFixed(1)} × ${top.toFixed(1)}..${bottom.toFixed(1)}`;
const name = (model: Placed, { w, h }: Screen) => `${model.def.label} at ${w}×${h}`;

test('every model stays inside its frame through a whole turn, at either end of its bob', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const screen of SCREENS) {
            const { w, band, room } = screen;
            const shown = onCanvas(model.seen.get(screen.view)!.shown, frame(model, screen));
            // As shown, ROOM.gap from the top and bottom of the room and ROOM.width of its width
            const [top, bottom] = band ?? [room!.top + ROOM.gap, room!.bottom - ROOM.gap];
            const side = room ? ROOM.width * room.side : w / 2;
            if (!within(shown.top, top, bottom) || !within(shown.bottom, top, bottom) || !within(shown.left, w / 2 - side, w / 2 + side) || !within(shown.right, w / 2 - side, w / 2 + side)) {
                out.push(`${name(model, screen)}: ${span(shown)}, frame ${(w / 2 - side).toFixed(1)}..${(w / 2 + side).toFixed(1)} × ${top}..${bottom.toFixed(1)}`);
            }
        }
    }
    expect(out).toEqual([]);
});

test('turned up or down as far as it goes, every model stays in its room, ROOM.edge clear of each side', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const screen of ROOMED) {
            const { w, room } = screen;
            const tilted = onCanvas(model.seen.get(screen.view)!.tilted, frame(model, screen));
            const [top, bottom, side] = [room!.top + ROOM.edge, room!.bottom - ROOM.edge, room!.side - ROOM.edge];
            if (!within(tilted.top, top, bottom) || !within(tilted.bottom, top, bottom) || !within(tilted.left, w / 2 - side, w / 2 + side) || !within(tilted.right, w / 2 - side, w / 2 + side)) {
                out.push(`${name(model, screen)}: ${span(tilted)}, room ${(w / 2 - side).toFixed(1)}..${(w / 2 + side).toFixed(1)} × ${top}..${bottom.toFixed(1)}`);
            }
        }
    }
    expect(out).toEqual([]);
});

test('every model is as large as its room lets it be, and on phones about 80% of the width unless its height stops it', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const screen of ROOMED) {
            const { w, room } = screen;
            const f = frame(model, screen);
            const shown = onCanvas(model.seen.get(screen.view)!.shown, f);
            const tilted = onCanvas(model.seen.get(screen.view)!.tilted, f);
            // A limit it touches, give or take the steps of the sweeps
            const touches = (a: number, b: number) => Math.abs(a - b) < 1;
            const byWidth = touches(shown.right - shown.left, 2 * ROOM.width * room!.side) || touches(tilted.left, w / 2 - room!.side + ROOM.edge);
            const byHeight = (touches(shown.top, room!.top + ROOM.gap) || touches(tilted.top, room!.top + ROOM.edge))
                && (touches(shown.bottom, room!.bottom - ROOM.gap) || touches(tilted.bottom, room!.bottom - ROOM.edge));
            if (!byWidth && !byHeight) {
                out.push(`${name(model, screen)}: ${span(shown)} as shown, ${span(tilted)} tilted, touching no limit`);
            }
            if (PHONES.includes(screen) && byWidth && Math.abs(shown.faceOn / w - 0.8) > 0.05) {
                out.push(`${name(model, screen)}: ${(shown.faceOn / w * 100).toFixed(1)}% of the width face on`);
            }
        }
    }
    expect(out).toEqual([]);
});

test('turnReach finds how far the hull reaches through the turn, through either camera', () => {
    // At 390×844, where a tangent of 0.001 is about 0.5px
    const out: string[] = [];
    for (const model of placed) {
        for (const [view, { reach, shown, tilted }] of model.seen) {
            for (const [state, swept, tolerance] of [['shown', shown, 0.001], ['tilted', tilted, 0.002]] as const) {
                const found = { up: swept.up, down: swept.down, side: Math.max(swept.left, swept.right) };
                for (const key of ['up', 'down', 'side'] as const) {
                    if (Math.abs(found[key] - reach[state][key]) > tolerance) {
                        out.push(`${model.def.label} (FOV ${view.fov}) ${state} ${key}: ${found[key].toFixed(4)} swept, ${reach[state][key].toFixed(4)} from turnReach`);
                    }
                }
            }
        }
    }
    expect(out).toEqual([]);
});

test('the camera, zoomed and shifted as main.ts does, puts the model where the framing says', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const screen of ROOMED) {
            const f = frame(model, screen);
            const camera = new THREE.PerspectiveCamera(f.view.fov, f.w / f.canvasH, 0.1, 100);
            camera.zoom = f.zoom;
            camera.setViewOffset(f.w, f.canvasH, 0, -f.shift, f.w, f.canvasH);
            camera.updateProjectionMatrix();
            camera.position.set(...f.view.position);
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld(true);
            unit.position.copy(camera.position);
            unit.lookAt(0, 0, 0);
            unit.updateMatrixWorld(true);
            const v = new THREE.Vector3(), t = new THREE.Vector3();
            let worst = 0;
            for (const p of model.points) {
                v.copy(p).project(camera);
                t.copy(p).project(unit);
                const at = onCanvas({ up: t.y, down: -t.y, left: -t.x, right: t.x, faceOn: 0 }, f);
                worst = Math.max(worst, Math.abs((v.x + 1) / 2 * f.w - at.right), Math.abs((1 - v.y) / 2 * f.canvasH - at.top));
            }
            if (worst > 0.01) out.push(`${name(model, screen)}: ${worst.toFixed(3)}px off`);
        }
    }
    expect(out).toEqual([]);
});

/**
 * Desktop screens framed by frameView, with how far the sidebars leave the middle free
 * either way, measured in headless Chromium: 142px in from the sides at 1000px and
 * below, 300px up to 1440px, and wider, 84vh between them (style.css --model-clear)
 */
const BETWEEN_SIDEBARS: Screen[] = [
    [769, 1024, 40, 242.5], [769, 800, 40, 242.5], [1000, 700, 40, 358], [1001, 700, 72, 200.5], [1280, 720, 72, 340], [1366, 768, 72, 383],
    [1440, 900, 72, 420], [1920, 1080, 72, 453.6], [1920, 1200, 72, 504], [2560, 1440, 72, 604.8], [2560, 1600, 72, 672],
].map(([w, h, band, sidebars]) => ({ w: w!, h: h!, canvasH: h!, view: CAMERA.desktop, band: [band!, h! - bottomBand(w!, h!, band!)], sidebars }));

test('on the desktop layout the keyboard keeps its whole turn ROOM.gap clear of the sidebars, ROOM.edge turned up or down, smaller only where they hold it', () => {
    const keyboards = placed.filter((model) => model.def.clearSidebars);
    expect(keyboards.map((model) => model.def.label)).toEqual(['OMNIS KEYBOARD']);
    const out: string[] = [];
    const held: string[] = [];
    for (const model of keyboards) {
        for (const screen of BETWEEN_SIDEBARS) {
            const { w, canvasH, band, sidebars } = screen;
            const f = frame(model, screen);
            // The sweeps of the hull, not turnReach
            const shown = onCanvas(model.seen.get(CAMERA.desktop)!.shown, f);
            const tilted = onCanvas(model.seen.get(CAMERA.desktop)!.tilted, f);
            const [gapL, gapR, edgeL, edgeR] = [w / 2 - sidebars! + ROOM.gap, w / 2 + sidebars! - ROOM.gap, w / 2 - sidebars! + ROOM.edge, w / 2 + sidebars! - ROOM.edge];
            if (!within(shown.left, gapL, w / 2) || !within(shown.right, w / 2, gapR) || !within(tilted.left, edgeL, w / 2) || !within(tilted.right, w / 2, edgeR)) {
                out.push(`${name(model, screen)}: ${span(shown)} as shown, ${span(tilted)} tilted, sidebars ${w / 2 - sidebars!}..${w / 2 + sidebars!}`);
            }
            const byHeight = frameView(canvasH, band![0], band![1]).zoom;
            if (f.zoom < byHeight) {
                held.push(`${w}×${screen.h}`);
                // Held by the sidebars: as large as they let it be, a limit touched give or take the steps of the sweeps
                if (Math.min(shown.left - gapL, gapR - shown.right) > 1 && Math.min(tilted.left - edgeL, edgeR - tilted.right) > 1) {
                    out.push(`${name(model, screen)}: zoom ${f.zoom.toFixed(3)}, smaller than the sidebars make it`);
                }
            } else if (f.zoom !== byHeight) out.push(`${name(model, screen)}: zoom ${f.zoom}, not the frame's ${byHeight}`);
        }
    }
    expect(out).toEqual([]);
    // Only the narrow screens constrain it; from 1280px wide the frame height determines the zoom
    expect(held).toEqual(['769×1024', '769×800', '1001×700']);
});

test('on a screen too short for the gaps, every model still shows, smaller, in what room there is', () => {
    const out: string[] = [];
    for (const model of placed) {
        // The desktop layout's bands (72px) leave 32px, 16px and nothing at all of these
        for (const h of [176, 160, 140]) {
            const screen: Screen = { w: 1280, h, canvasH: h, view: CAMERA.desktop, room: { top: 72, bottom: h - 72, side: 640 - 300 } };
            const f = frame(model, screen);
            const tilted = onCanvas(model.seen.get(CAMERA.desktop)!.tilted, f);
            const [top, bottom] = h - 72 > 72 ? [72, h - 72] : [0, h];
            if (!(f.zoom > 0) || !within(tilted.top, top, bottom) || !within(tilted.bottom, top, bottom)) {
                out.push(`${name(model, screen)}: zoom ${f.zoom.toFixed(3)}, ${span(tilted)} tilted, room ${top}..${bottom}`);
            }
        }
    }
    expect(out).toEqual([]);
});
