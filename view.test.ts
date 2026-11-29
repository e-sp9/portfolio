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

/** Phones, where a model takes about 80% of the width unless its height stops it first (Issue #90) */
const PHONES = VIEWPORTS.filter(({ w }) => w >= 375 && w <= 430);

const degrees = (a: number) => a * 180 / Math.PI;

/** Each model as placed on the page: the corners of its hull at either end of its bob, and its reach on mobile */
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
    const shownPhi = lowered(new THREE.Spherical().setFromVector3(new THREE.Vector3(...CAMERA.mobile.position)).phi);
    const low = lowered(POLAR.min), high = lowered(POLAR.max);
    const steps = Math.ceil(degrees(high - low));
    const tiltedPhis = Array.from({ length: steps + 1 }, (_, i) => low + (high - low) * i / steps);
    return { def, points, reach, shownPhi, tiltedPhis };
}));
type Placed = (typeof placed)[number];

/**
 * Where the model reaches on the canvas through a whole turn, in px from its
 * top left, framed as main.ts frames it. `phis` are the camera's polar angles
 * (as shown, lowered by lookUp, by default).
 */
function sweep(model: Placed, { w, h, band }: Viewport, phis?: number[], step = 1) {
    const mobile = w <= MOBILE_BP;
    const view = mobile ? CAMERA.mobile : CAMERA.desktop;
    const canvasH = mobile ? h * MOBILE_CANVAS : h;
    const camera = new THREE.PerspectiveCamera(view.fov, w / canvasH, 0.1, 100);
    if (mobile) {
        const { zoom, shift } = mobileFraming(model.reach, w, canvasH, MOBILE_HEADER);
        camera.zoom = zoom;
        camera.setViewOffset(w, canvasH, 0, -shift, w, canvasH);
    } else {
        camera.zoom = frameZoom(h, band[1]! - band[0]!);
    }
    camera.updateProjectionMatrix();
    const orbit = new THREE.Spherical().setFromVector3(new THREE.Vector3(...view.position));
    const turned = orbit.clone(), v = new THREE.Vector3();
    const reached = { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity, faceOn: 0 };
    for (const phi of phis ?? [orbit.phi + (model.def.lookUp ?? 0)]) {
        turned.phi = phi;
        // The auto-rotation turns the camera around the model
        for (let deg = 0; deg < 360; deg += step) {
            turned.theta = orbit.theta + deg * Math.PI / 180;
            camera.position.setFromSpherical(turned);
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld(true);
            let left = Infinity, right = -Infinity;
            for (const p of model.points) {
                v.copy(p).project(camera);
                const x = (v.x + 1) / 2 * w, y = (1 - v.y) / 2 * canvasH;
                reached.top = Math.min(reached.top, y);
                reached.bottom = Math.max(reached.bottom, y);
                left = Math.min(left, x);
                right = Math.max(right, x);
            }
            reached.left = Math.min(reached.left, left);
            reached.right = Math.max(reached.right, right);
            if (deg === 0 && !phis) reached.faceOn = right - left;
        }
    }
    return { ...reached, canvasH };
}

const span = ({ left, right, top, bottom }: ReturnType<typeof sweep>) => `${left.toFixed(1)}..${right.toFixed(1)} × ${top.toFixed(1)}..${bottom.toFixed(1)}`;

test('every model stays inside the frame through a whole turn, at either end of its bob', () => {
    const out: string[] = [];
    for (const model of placed) {
        for (const viewport of VIEWPORTS) {
            const { w, h, band } = viewport;
            const shown = sweep(model, viewport);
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
        for (const viewport of VIEWPORTS.filter(({ w }) => w <= MOBILE_BP)) {
            const { w, h } = viewport;
            const tilted = sweep(model, viewport, model.tiltedPhis, 2);
            if (tilted.top < MOBILE_HEADER || tilted.bottom > tilted.canvasH || tilted.left < 0 || tilted.right > w) {
                out.push(`${model.def.label} at ${w}×${h}: ${span(tilted)}, canvas 0..${w} × ${MOBILE_HEADER}..${tilted.canvasH.toFixed(1)}`);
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
            const shown = sweep(model, viewport);
            const tilted = sweep(model, viewport, model.tiltedPhis, 2);
            // A limit it touches, give or take the steps of the sweeps
            const touches = (a: number, b: number) => Math.abs(a - b) < 1;
            const byWidth = touches(shown.right - shown.left, MOBILE_WIDTH * w) || touches(tilted.left, 0);
            const byHeight = (touches(shown.top, band[0]!) || touches(tilted.top, MOBILE_HEADER))
                && (touches(shown.bottom, band[1]!) || touches(tilted.bottom, tilted.canvasH));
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
    const out: string[] = [];
    const viewport = VIEWPORTS.find(({ w, h }) => w === 390 && h === 844)!;
    const canvasH = viewport.h * MOBILE_CANVAS;
    const focal = canvasH / 2 / Math.tan(THREE.MathUtils.degToRad(CAMERA.mobile.fov / 2));
    for (const model of placed) {
        const { zoom, shift } = mobileFraming(model.reach, viewport.w, canvasH, MOBILE_HEADER);
        for (const [name, reach, phis, tolerance] of [
            ['shown', model.reach.shown, undefined, 0.5],
            // The sweep takes the tilts 1° apart, so it may fall a little short
            ['tilted', model.reach.tilted, model.tiltedPhis, 1],
        ] as const) {
            const found = sweep(model, viewport, phis && [...phis]);
            const expected = {
                top: canvasH / 2 + shift - zoom * focal * reach.up,
                bottom: canvasH / 2 + shift + zoom * focal * reach.down,
                left: viewport.w / 2 - zoom * focal * reach.side,
                right: viewport.w / 2 + zoom * focal * reach.side,
            };
            for (const key of ['top', 'bottom', 'left', 'right'] as const) {
                if (Math.abs(found[key] - expected[key]) > tolerance) {
                    out.push(`${model.def.label} ${name} ${key}: ${found[key].toFixed(2)} swept, ${expected[key].toFixed(2)} from turnReach`);
                }
            }
        }
    }
    expect(out).toEqual([]);
});
