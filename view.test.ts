import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import { MODELS } from './models';
import { CAMERA, FLOAT, MOBILE_BP, MOBILE_CANVAS, MOBILE_GAP, MOBILE_WIDTH, POLAR, frameZoom, mobileFraming, placeModel, turnReach } from './view';

/** The fixed header over the top of the canvas on mobile (style.css) */
const MOBILE_HEADER = 48;

/**
 * The band of the canvas a model must stay in, in px from its top: inside the
 * virtual screen (style.css --vs-top / --vs-bottom, 40px at 1000px and below),
 * and on mobile MOBILE_GAP below the fixed header and above the bottom edge.
 */
const VIEWPORTS = [
    { w: 1440, h: 900, band: [72, 828] },
    { w: 1366, h: 768, band: [72, 696] },
    { w: 1280, h: 720, band: [72, 648] },
    { w: 1000, h: 700, band: [40, 660] },
    { w: 1000, h: 480, band: [40, 440] },
    ...[[768, 1024], [430, 932], [414, 896], [390, 844], [375, 812], [375, 667], [320, 568], [667, 375]].map(([w, h]) => ({
        w: w!, h: h!, band: [MOBILE_HEADER + MOBILE_GAP, h! * MOBILE_CANVAS - MOBILE_GAP],
    })),
];
type Viewport = (typeof VIEWPORTS)[number];
const MOBILE = VIEWPORTS.filter(({ w }) => w <= MOBILE_BP);

/** Phones, where a model takes about 80% of the width unless its height stops it first (Issue #90) */
const PHONES = MOBILE.filter(({ w }) => w >= 375 && w <= 430);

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

/** Each model as placed on the page, how far its hull reaches through the turn, and its reach on mobile from turnReach */
const placed = await Promise.all(MODELS.map(async (def) => {
    const model = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await Bun.file(`public${def.path}`).arrayBuffer(), '')).scene;
    model.scale.setScalar(placeModel(model, def));
    const reach = turnReach(model, def, CAMERA.mobile.position);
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
    const polar = (position: readonly [number, number, number]) => new THREE.Spherical().setFromVector3(new THREE.Vector3(...position)).phi;
    const low = lowered(POLAR.min), high = lowered(POLAR.max);
    const steps = Math.ceil((high - low) * 180 / Math.PI);
    const tilts = Array.from({ length: steps + 1 }, (_, i) => low + (high - low) * i / steps);
    return {
        def, points, reach,
        desktop: spread(points, CAMERA.desktop.position, [lowered(polar(CAMERA.desktop.position))], 1),
        shown: spread(points, CAMERA.mobile.position, [lowered(polar(CAMERA.mobile.position))], 1),
        // The sweep takes the tilts 1° apart and the turn in 2° steps, so it may fall a little short
        tilted: spread(points, CAMERA.mobile.position, tilts, 2),
    };
}));
type Placed = (typeof placed)[number];

/** The camera main.ts frames for `model` on `viewport` */
function frame(model: Placed, { w, h, band }: Viewport) {
    const mobile = w <= MOBILE_BP;
    const view = mobile ? CAMERA.mobile : CAMERA.desktop;
    const canvasH = mobile ? h * MOBILE_CANVAS : h;
    const { zoom, shift } = mobile ? mobileFraming(model.reach, w, canvasH, MOBILE_HEADER) : { zoom: frameZoom(h, band[1]! - band[0]!), shift: 0 };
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

const span = ({ left, right, top, bottom }: ReturnType<typeof onCanvas>) => `${left.toFixed(1)}..${right.toFixed(1)} × ${top.toFixed(1)}..${bottom.toFixed(1)}`;

test('every model stays inside the frame through a whole turn, at either end of its bob', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const viewport of VIEWPORTS) {
            const { w, h, band } = viewport;
            const shown = onCanvas(viewport.w <= MOBILE_BP ? model.shown : model.desktop, frame(model, viewport));
            if (shown.top < band[0]! || shown.bottom > band[1]! || shown.left < 0 || shown.right > w) {
                out.push(`${model.def.label} at ${w}×${h}: ${span(shown)}, frame 0..${w} × ${band[0]}..${band[1]!.toFixed(1)}`);
            }
        }
    }
    expect(out).toEqual([]);
});

test('on mobile, turned up or down as far as it goes, every model stays on the canvas below the header', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const viewport of MOBILE) {
            const f = frame(model, viewport);
            const tilted = onCanvas(model.tilted, f);
            if (tilted.top < MOBILE_HEADER || tilted.bottom > f.canvasH || tilted.left < 0 || tilted.right > f.w) {
                out.push(`${model.def.label} at ${viewport.w}×${viewport.h}: ${span(tilted)}, canvas 0..${f.w} × ${MOBILE_HEADER}..${f.canvasH.toFixed(1)}`);
            }
        }
    }
    expect(out).toEqual([]);
});

test('on phones every model is as large as the frame lets it be, about 80% of the width unless its height stops it', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const viewport of PHONES) {
            const { w, h, band } = viewport;
            const f = frame(model, viewport);
            const shown = onCanvas(model.shown, f);
            const tilted = onCanvas(model.tilted, f);
            // A limit it touches, give or take the steps of the sweeps
            const touches = (a: number, b: number) => Math.abs(a - b) < 1;
            const byWidth = touches(shown.right - shown.left, MOBILE_WIDTH * w) || touches(tilted.left, 0);
            const byHeight = (touches(shown.top, band[0]!) || touches(tilted.top, MOBILE_HEADER))
                && (touches(shown.bottom, band[1]!) || touches(tilted.bottom, f.canvasH));
            if (!byWidth && !byHeight) {
                out.push(`${model.def.label} at ${w}×${h}: ${span(shown)} as shown, ${span(tilted)} tilted, touching no limit`);
            }
            if (byWidth && Math.abs(shown.faceOn / w - 0.8) > 0.05) {
                out.push(`${model.def.label} at ${w}×${h}: ${(shown.faceOn / w * 100).toFixed(1)}% of the width face on`);
            }
        }
    }
    expect(out).toEqual([]);
});

test('turnReach finds how far the hull reaches through the turn', () => {
    // At 390×844, where a tangent of 0.001 is about 0.5px
    const out: string[] = [];
    for (const model of placed) {
        for (const [name, reach, swept, tolerance] of [
            ['shown', model.reach.shown, model.shown, 0.001],
            ['tilted', model.reach.tilted, model.tilted, 0.002],
        ] as const) {
            const found = { up: swept.up, down: swept.down, side: Math.max(swept.left, swept.right) };
            for (const key of ['up', 'down', 'side'] as const) {
                if (Math.abs(found[key] - reach[key]) > tolerance) {
                    out.push(`${model.def.label} ${name} ${key}: ${found[key].toFixed(4)} swept, ${reach[key].toFixed(4)} from turnReach`);
                }
            }
        }
    }
    expect(out).toEqual([]);
});

test('the mobile camera, zoomed and shifted as main.ts does, puts the model where the framing says', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const viewport of MOBILE) {
            const f = frame(model, viewport);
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
            if (worst > 0.01) out.push(`${model.def.label} at ${viewport.w}×${viewport.h}: ${worst.toFixed(3)}px off`);
        }
    }
    expect(out).toEqual([]);
});
