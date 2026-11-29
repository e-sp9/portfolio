import * as THREE from 'three';
import type { ModelDef } from './models';

// ─────────────────────────────────────────────────────────────────────────────
// Where the camera and the model sit on the top page. main.ts places them with
// these, and view.test.ts checks with the same numbers that every model stays
// inside the frame through a whole turn.
// ─────────────────────────────────────────────────────────────────────────────

/** At this width and below the page stacks, and the canvas takes MOBILE_CANVAS of the height */
export const MOBILE_BP = 768;
export const MOBILE_CANVAS = 0.6;

/** Camera per layout before a model's lookUp, looking at the origin */
export const CAMERA: Record<'desktop' | 'mobile', { fov: number; position: [x: number, y: number, z: number] }> = {
    desktop: { fov: 24, position: [0, 0.5, 4.5] },
    mobile: { fov: 28, position: [0, 0.5, 4.8] },
};

/**
 * Share of the canvas height that the virtual screen's frame takes at 1440×900,
 * where the models are fitted (fit, sink). The bands above and below the frame
 * are fixed in px, so they take more of a shorter screen.
 */
export const FRAME_SHARE = 1 - (72 + 72) / 900;

/**
 * Camera zoom for a desktop canvas `height` px tall with a frame `frame` px tall:
 * on a screen where the frame takes less than FRAME_SHARE, the view shrinks by
 * as much, so the models are framed as at 1440×900.
 */
export function frameZoom(height: number, frame: number) {
    return Math.min(1, frame / height / FRAME_SHARE);
}

/** The model floats this high (less its sink) and bobs this far up and down */
export const FLOAT = { height: 0.05, bob: 0.025, speed: 0.7 };

/**
 * The polar angles the controls keep the user's own angle in (looking down 36°
 * to up 22°); a model's lookUp goes on top, cut at the same limits (main.ts)
 */
export const POLAR = { min: Math.PI * 0.3, max: Math.PI * 0.62 };

/**
 * How far a model reaches from the middle of the view through a whole turn of
 * the camera and at either end of its bob: up, down and to either side, as the
 * tangent of the angle off the view axis (px at zoom 1 over the focal length).
 */
export interface TurnReach { up: number; down: number; side: number }

/** A model's reach as shown, and turned up or down as far as the user can */
export interface ModelReach { shown: TurnReach; tilted: TurnReach }

/**
 * The reach of `model`, placed by placeModel and at its full scale, seen from
 * `position` lowered by the model's lookUp (`shown`), and from every angle the
 * user can turn the camera up or down to (`tilted`).
 */
export function turnReach(model: THREE.Object3D, def: ModelDef, position: readonly [number, number, number]): ModelReach {
    const orbit = new THREE.Spherical().setFromVector3(new THREE.Vector3(...position));
    const lowered = (phi: number) => THREE.MathUtils.clamp(phi + (def.lookUp ?? 0), POLAR.min, POLAR.max);
    const shown = reachFrom(orbit.radius, lowered(orbit.phi), lowered(orbit.phi));
    const tilted = reachFrom(orbit.radius, lowered(POLAR.min), lowered(POLAR.max));
    const v = new THREE.Vector3();
    model.updateMatrixWorld(true);
    model.traverse((o) => {
        // Before the edge lines go in: they are meshes too, with no vertices of the model
        if (!(o instanceof THREE.Mesh)) return;
        const p = o.geometry.getAttribute('position');
        for (let i = 0; i < p.count; i++) {
            v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
            const r = Math.hypot(v.x, v.z);
            for (const bob of [FLOAT.bob, -FLOAT.bob]) {
                const y = v.y - model.position.y + FLOAT.height - (def.sink ?? 0) + bob;
                shown.add(r, y);
                tilted.add(r, y);
            }
        }
    });
    return { shown: shown.reach, tilted: tilted.reach };
}

/**
 * The reach of circles around the y axis seen from `distance` at polar
 * angles `low` to `high`, as the camera turns around that axis. A circle of
 * radius r at height y is added with add(r, y).
 *
 * On the circle, a point's height on screen only grows or shrinks between the
 * nearest and the farthest point, so those two give its highest and lowest.
 * A point at distance ρ from the target rises highest seen from acos(ρ / distance)
 * below its own direction, and sinks lowest from as far above it. The circle
 * reaches farthest to the side, r / √((distance − y·cos φ)² − r²·sin²φ), at
 * cos φ = distance·y / (r² + y²).
 */
function reachFrom(distance: number, low: number, high: number) {
    const reach: TurnReach = { up: -Infinity, down: -Infinity, side: 0 };
    const ends = [low, high].map((phi) => ({ sin: Math.sin(phi), cos: Math.cos(phi) }));
    const rise = (z: number, y: number, sin: number, cos: number) => {
        const s = (y * sin - z * cos) / (distance - y * cos - z * sin);
        if (s > reach.up) reach.up = s;
        if (-s > reach.down) reach.down = -s;
    };
    // `phi` or the same angle a whole turn on, if it lies between low and high
    const within = (phi: number) => {
        const a = phi < low ? phi + 2 * Math.PI : phi > high ? phi - 2 * Math.PI : phi;
        return a >= low && a <= high;
    };
    return {
        reach,
        add(r: number, y: number) {
            for (const z of [r, -r]) {
                for (const { sin, cos } of ends) rise(z, y, sin, cos);
                if (low === high) continue;
                const toward = Math.atan2(z, y);
                const peak = Math.acos(Math.min(1, Math.sqrt(z * z + y * y) / distance));
                for (const phi of [toward + peak, toward - peak]) {
                    if (within(phi)) rise(z, y, Math.sin(phi), Math.cos(phi));
                }
            }
            if (r === 0) return;
            const phi = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(distance * y / (r * r + y * y), -1, 1)), low, high);
            const c = distance - y * Math.cos(phi);
            const side = r / Math.sqrt(c * c - (r * Math.sin(phi)) ** 2);
            if (side > reach.side) reach.side = side;
        },
    };
}

/** On mobile the model as shown takes this share of the width at most through its turn (a flat model about 80% face on), */
export const MOBILE_WIDTH = 0.84;
/** and keeps this far (px) below the header and above the canvas's bottom edge, where the model selector sits */
export const MOBILE_GAP = 16;

/**
 * Camera zoom and downward shift (px) for a mobile canvas `width` × `height`
 * with a `header` px tall over its top: the model as large as it can be with
 * its whole turn as shown inside MOBILE_WIDTH and MOBILE_GAP, and turned up or
 * down as far as it goes, still on the canvas and below the header. It is
 * centered between the header and the bottom edge as far as the tilts let it be.
 */
export function mobileFraming({ shown, tilted }: ModelReach, width: number, height: number, header: number) {
    const focal = height / 2 / Math.tan(THREE.MathUtils.degToRad(CAMERA.mobile.fov / 2));
    const frames = [
        { reach: shown, top: header + MOBILE_GAP, bottom: height - MOBILE_GAP, width: MOBILE_WIDTH * width },
        { reach: tilted, top: header, bottom: height, width },
    ];
    let zoom = Infinity;
    for (const a of frames) {
        zoom = Math.min(zoom, a.width / (2 * focal * a.reach.side));
        // a's top and b's bottom both fit, whatever the shift
        for (const b of frames) zoom = Math.min(zoom, (b.bottom - a.top) / (focal * (a.reach.up + b.reach.down)));
    }
    const lowest = Math.max(...frames.map((f) => f.top - height / 2 + zoom * focal * f.reach.up));
    const highest = Math.min(...frames.map((f) => f.bottom - height / 2 - zoom * focal * f.reach.down));
    const middle = (header + height) / 2;
    const centered = middle - height / 2 - zoom * focal * (shown.down - shown.up) / 2;
    return { zoom, shift: THREE.MathUtils.clamp(centered, lowest, highest) };
}

/** Centers `model` on the turntable and faces it to the camera. Returns the scale that gives it its fit. */
export function placeModel(model: THREE.Object3D, def: ModelDef) {
    const box = new THREE.Box3().setFromObject(model);
    const center = box.getCenter(new THREE.Vector3());

    model.position.sub(center);
    model.rotation.y = def.rotationY ?? 0;
    model.position.y += FLOAT.height;

    const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    return (def.fit ?? 1.5) / maxDim;
}

/** The model's height `t` seconds in */
export function floatHeight(def: ModelDef, t: number) {
    return FLOAT.height - (def.sink ?? 0) + Math.sin(t * FLOAT.speed) * FLOAT.bob;
}
