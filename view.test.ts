import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import { MODELS } from './models';
import { CAMERA, FLOAT, MOBILE_BP, POLAR, ROOM, fitToRoom, placeModel, turnProfile, turnReach, type Room } from './view';

type View = (typeof CAMERA)[keyof typeof CAMERA];

/** All layouts draw into the photograph alone. CSS pixels, as measured in the browser. */
interface Screen { w: number; h: number; canvasH: number; view: View; room: Room }

const SCREENS: Screen[] = [
    [1920, 1200], [1920, 1080], [2560, 1440], [2560, 1600], [1440, 900], [1366, 768], [1280, 720],
    [1001, 700], [1000, 700], [1000, 600], [769, 800], [769, 1024], [1280, 480], [1000, 480],
    [932, 430], [844, 390], [768, 1024], [430, 932], [414, 896], [390, 844], [375, 812],
    [375, 667], [320, 568], [667, 375],
].map(([width, height]) => {
    const w = width!, h = height!;
    const clamp = THREE.MathUtils.clamp;
    const mobile = w <= MOBILE_BP;
    const rail = mobile ? 14 : clamp(w / 32, 22, 88) + clamp(w * .184, 168, 328) + clamp(w * .019, 15, 36);
    const side = w / 2 - rail - (mobile ? 6 : 9);
    const photo = mobile ? clamp(h * .49, 300, 530) : h - (h <= 590 ? 96 : 143) - 74;
    const canvasH = photo - .66 * (mobile ? 78 : clamp(h * .11, 66, 124));
    return { w, h, canvasH, view: mobile ? CAMERA.mobile : CAMERA.desktop, room: { top: 0, bottom: canvasH, side } };
});

const PHONES = SCREENS.filter(({ w }) => w >= 375 && w <= 430);

test('the film edges and sidebars stay outside the canvas across the mobile breakpoint', () => {
    for (const { w, canvasH, room, view } of SCREENS) {
        expect(room.side * 2).toBeLessThan(w);
        expect(room.side * 2).toBeGreaterThan(0);
        expect(canvasH).toBeGreaterThan(0);
        expect(view).toBe(w <= MOBILE_BP ? CAMERA.mobile : CAMERA.desktop);
    }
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
    const { w, canvasH, view, room } = screen;
    const reach = model.seen.get(view)!.reach;
    const { zoom, shift } = fitToRoom(reach, canvasH, view.fov, room);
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
            const { w, room } = screen;
            const shown = onCanvas(model.seen.get(screen.view)!.shown, frame(model, screen));
            // As shown, ROOM.gap from the top and bottom of the room and ROOM.width of its width
            const [top, bottom] = [room.top + ROOM.gap, room.bottom - ROOM.gap];
            const side = ROOM.width * room.side;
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
        for (const screen of SCREENS) {
            const { w, room } = screen;
            const tilted = onCanvas(model.seen.get(screen.view)!.tilted, frame(model, screen));
            const [top, bottom, side] = [room.top + ROOM.edge, room.bottom - ROOM.edge, room.side - ROOM.edge];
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
        for (const screen of SCREENS) {
            const { w, room } = screen;
            const f = frame(model, screen);
            const shown = onCanvas(model.seen.get(screen.view)!.shown, f);
            const tilted = onCanvas(model.seen.get(screen.view)!.tilted, f);
            // A limit it touches, give or take the steps of the sweeps
            const touches = (a: number, b: number) => Math.abs(a - b) < 1;
            const byWidth = touches(shown.right - shown.left, 2 * ROOM.width * room.side) || touches(tilted.left, w / 2 - room.side + ROOM.edge);
            const byHeight = (touches(shown.top, room.top + ROOM.gap) || touches(tilted.top, room.top + ROOM.edge))
                && (touches(shown.bottom, room.bottom - ROOM.gap) || touches(tilted.bottom, room.bottom - ROOM.edge));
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
        for (const screen of SCREENS) {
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
