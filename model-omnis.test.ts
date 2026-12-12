import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { roleOf, type Role } from './model-materials';
import { GAP_MM, UNIT_MM, YAW_DEG } from './scripts/generate-omnis';

const MM = UNIT_MM; // scripts/generate-omnis.ts exports 1 unit = 250 mm
const PATH = 'public/models/meshopt/omnis.glb';

type V3 = [number, number, number];
/** The dimensions read off the design (scripts/extract-omnis.ts), in mm in the left hand's desk coordinates */
const design = await Bun.file('scripts/omnis-a552.json').json() as {
    source: { repository: string; path: string; commit: string; license: string; model: string; fingerprint: string; files: number };
    size: { width: number; depth: number; height: number; depthWithPins: number };
    deck: { tilt: number; slope: number };
    case: { vertices: V3[]; faces: { name: string; loop: number[] }[] };
    base: { height: number; outline: [number, number][] };
    keys: { plate: { name: string }[]; corner: { name: string; kind: string; x: number; y: number; width: number; depth: number }[] };
    facet: { yaw: number; elevation: number; origin: V3; x: V3; y: V3; z: V3 };
    ball: { diameter: number; centre: V3; protrusion: number; cupOpening: number };
    dial: { diameter: number; root: number; thickness: number; teeth: number; protrusion: number };
    pair: { pivot: [number, number] };
};

async function load() {
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await Bun.file(PATH).arrayBuffer(), '');
    const meshes: THREE.Mesh[] = [];
    gltf.scene.traverse((o) => { if (o instanceof THREE.Mesh) meshes.push(o); });
    gltf.scene.updateMatrixWorld(true);
    return { scene: gltf.scene, meshes, byName: new Map(meshes.map((m) => [m.name, m])) };
}
const model = await load();
const part = (name: string) => {
    const mesh = model.byName.get(name);
    if (!mesh) throw new Error(`no part named ${name}`);
    return mesh;
};

/** A part's vertices where they stand, in mm (the export's axes: x right, y up, z toward the user) */
function points(mesh: THREE.Mesh): THREE.Vector3[] {
    const pos = mesh.geometry.getAttribute('position');
    return Array.from({ length: pos.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).multiplyScalar(MM));
}
const bounds = (...names: string[]) => new THREE.Box3().setFromPoints(names.flatMap((n) => points(part(n))));

/** A part's triangles where they stand, in mm, with their normals and areas */
function triangles(mesh: THREE.Mesh) {
    const p = points(mesh), idx = mesh.geometry.index!;
    return Array.from({ length: idx.count / 3 }, (_, i) => {
        const t = new THREE.Triangle(p[idx.getX(3 * i)]!, p[idx.getX(3 * i + 1)]!, p[idx.getX(3 * i + 2)]!);
        return { t, n: t.getNormal(new THREE.Vector3()), area: t.getArea() };
    }).filter(({ area }) => area > 1e-9);
}

/** The plane most of a part's area lies in: its outward normal and distance from the origin */
function mainPlane(mesh: THREE.Mesh) {
    const planes: { n: THREE.Vector3; d: number; area: number }[] = [];
    for (const { t, n, area } of triangles(mesh)) {
        const d = n.dot(t.a);
        let plane = planes.find((q) => q.n.dot(n) > 1 - 1e-6 && Math.abs(q.d - d) < 0.01);
        if (!plane) planes.push(plane = { n, d, area: 0 });
        plane.area += area;
    }
    return planes.sort((a, b) => b.area - a.area)[0]!;
}

/** Sets of triangles that share corners: one per separate body in a part */
function bodies(mesh: THREE.Mesh): number {
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index!;
    const key = (i: number) => [pos.getX(i), pos.getY(i), pos.getZ(i)].map((v) => Math.round(v * MM * 1000)).join();
    const parent = new Map<string, string>();
    const find = (k: string): string => { const p = parent.get(k) ?? k; if (p === k) return k; const r = find(p); parent.set(k, r); return r; };
    for (let i = 0; i < idx.count; i += 3) {
        const [a, b, c] = [key(idx.getX(i)), key(idx.getX(i + 1)), key(idx.getX(i + 2))];
        parent.set(find(b), find(a));
        parent.set(find(c), find(a));
    }
    return new Set([...new Set(Array.from({ length: pos.count }, (_, i) => key(i)))].map(find)).size;
}

/** Desk coordinates of the left hand (mm) to the export's axes, before the export centers the model */
const upright = ([x, y, z]: V3) => new THREE.Vector3(x - GAP_MM / 2 - design.pair.pivot[0], z, -y);
/** How far the export moved the model to center it: found on the left case, whose corners the design gives */
const centered = bounds('case_l').min.clone().sub(new THREE.Box3().setFromPoints(design.case.vertices.map(upright)).min);
/** Where a point of the left hand's desk coordinates stands in the model; `mirror` for the right hand */
const stands = (p: V3, mirror = false) => {
    const v = upright(p).add(centered);
    return mirror ? v.setX(-v.x) : v;
};
const onFacet = (x: number, y: number, z = 0): V3 => [0, 1, 2].map((k) => design.facet.origin[k]! + design.facet.x[k]! * x + design.facet.y[k]! * y + design.facet.z[k]! * z) as V3;
const deg = THREE.MathUtils.radToDeg;

/**
 * Pairs of meshes with triangles in one plane that overlap with some area
 * (more than 0.001 mm²): the depth test can't tell such faces apart, so they
 * flicker in triangle-shaped patches.
 */
function coplanarOverlaps(scene: THREE.Object3D): string[] {
    type Tri = { mesh: string; p: THREE.Vector3[]; n: THREE.Vector3; d: number };
    const buckets = new Map<string, Tri[]>();
    const keyOf = (n: THREE.Vector3, d: number) => `${[n.x, n.y, n.z].map((v) => Math.round(v * 500))}|${Math.round(d / 0.02)}`;
    scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        for (const { t, n } of triangles(o)) {
            // One normal per plane, whichever way the face looks
            n.multiplyScalar(Math.sign(Math.abs(n.x) > 1e-6 ? n.x : Math.abs(n.y) > 1e-6 ? n.y : n.z));
            const tri = { mesh: o.name, p: [t.a, t.b, t.c], n, d: n.dot(t.a) }, key = keyOf(n, tri.d);
            buckets.set(key, [...(buckets.get(key) ?? []), tri]);
        }
    });
    const area = (poly: THREE.Vector2[]) => poly.reduce((s, p, i) => s + p.cross(poly[(i + 1) % poly.length]!), 0) / 2;
    // The part of triangle a inside triangle b (Sutherland-Hodgman)
    const clip = (a: THREE.Vector2[], b: THREE.Vector2[]) => {
        const sense = Math.sign(area(b));
        return b.reduce((poly, e0, i) => {
            const e1 = b[(i + 1) % 3]!, side = (p: THREE.Vector2) => sense * (e1.clone().sub(e0).cross(p.clone().sub(e0)));
            return poly.flatMap((p, j) => {
                const q = poly[(j + 1) % poly.length]!, sp = side(p), sq = side(q);
                return [...(sp > 1e-9 ? [p] : []), ...((sp > 1e-9) !== (sq > 1e-9) ? [p.clone().lerp(q, sp / (sp - sq))] : [])];
            });
        }, a);
    };
    const found = new Set<string>();
    for (const [key, list] of buckets) {
        const [n, d] = key.split('|');
        const near = [...list, ...(buckets.get(`${n}|${Number(d) + 1}`) ?? [])];
        list.forEach((a, i) => {
            const u = new THREE.Vector3().crossVectors(a.n, Math.abs(a.n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
            const v = new THREE.Vector3().crossVectors(a.n, u);
            const flat = (t: Tri) => t.p.map((p) => new THREE.Vector2(p.dot(u), p.dot(v)));
            near.forEach((b, j) => {
                if ((j < list.length && j <= i) || Math.abs(a.d - b.d) > 0.01) return;
                if (Math.abs(area(clip(flat(a), flat(b)))) > 1e-3) found.add([a.mesh, b.mesh].sort().join(' / '));
            });
        });
    }
    return [...found].sort();
}

const HANDS = ['l', 'r'] as const;
const COLUMNS = [0, 1, 2, 3, 4].map((i) => `keys_c${i}`);
const CAPS = [...HANDS.flatMap((h) => [...COLUMNS, 'key_thumb1', 'key_thumb2'].map((n) => `${n}_${h}`)), 'key_click1', 'key_click2', 'key_voice'];

describe('Omnis keyboard (A-5.5.2-35deg)', () => {
    test('the dimensions are those of the design the model names: its version and the fingerprint of its printable parts', () => {
        // 24 files: the printable parts with the boards' stand-ins and the test prints,
        // which count in the design's fingerprint but are not read (scripts/extract-omnis.ts)
        expect(design.source).toEqual({
            repository: 'e-sp9/omnis-keyboard', path: 'case/a', commit: '6953e0b458d13f142d9ee3c62f5f9eb6efdeab0d', license: 'CC BY-NC-SA 4.0',
            model: 'A-5.5.2-35deg', fingerprint: 'dc2f6c270d59', files: 24,
        });
    });

    test('the .glb credits the design and names its license', async () => {
        const bytes = await Bun.file(PATH).arrayBuffer();
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, new DataView(bytes).getUint32(12, true))));
        expect(json.asset.copyright).toBe('Omnis keyboard A-5.5.2-35deg by Ryota Katada (github.com/e-sp9/omnis-keyboard), CC BY-NC-SA 4.0');
    });

    test('every part names a known role', () => {
        expect(model.meshes.filter((m) => !roleOf(m)).map((m) => m.name)).toEqual([]);
    });

    test('parts get the finish of what they are', () => {
        const expected: Record<string, Role> = {
            case_l: 'shell', case_r: 'shell', plate_l: 'shell', plate_r: 'shell',
            base_l: 'rubber', base_r: 'rubber',
            ...Object.fromEntries(CAPS.map((name) => [name, 'button'])),
            ball: 'lens',
            cup: 'button', corner_panel: 'button', corner_switches: 'button', dial: 'button', pins: 'button',
            wells_l: 'cavity', wells_r: 'cavity', usb_ports: 'cavity',
        };
        for (const [name, role] of Object.entries(expected)) expect([name, roleOf(part(name))]).toEqual([name, role]);
        expect(model.meshes.map((m) => m.name).sort()).toEqual(Object.keys(expected).sort());
    });

    test('one hand is 110.3 x 99.5 x 83.4 mm (plate, case and base), 100.95 mm deep with the pins\' heads', () => {
        for (const hand of HANDS) {
            const size = bounds(`case_${hand}`, `plate_${hand}`, `base_${hand}`).getSize(new THREE.Vector3());
            expect([size.x, size.z, size.y].map((v) => v.toFixed(1))).toEqual(['110.3', '99.5', '83.4']);
            expect(size.x).toBeCloseTo(design.size.width, 2);
            expect(size.z).toBeCloseTo(design.size.depth, 2);
            expect(size.y).toBeCloseTo(design.size.height, 2);
        }
        const withPins = bounds('case_l', 'plate_l', 'base_l', 'pins').getSize(new THREE.Vector3());
        expect(withPins.z.toFixed(2)).toBe('100.95');
    });

    test('the hands stand square to each other, the inner front corners of their bases 28 mm apart', () => {
        expect([GAP_MM, YAW_DEG]).toEqual([28, 0]);
        // The base reaches past that corner toward the other hand, under the corner facet
        const reach = Math.max(...design.base.outline.map(([x]) => x)) - design.pair.pivot[0];
        const between = bounds('base_r').min.x - bounds('base_l').max.x;
        expect(between + 2 * reach).toBeCloseTo(GAP_MM, 3);
        // Square to the desk and to each other: the back walls in one plane, facing away from the user
        for (const hand of HANDS) {
            const back = triangles(part(`case_${hand}`)).filter(({ n }) => n.z < -1 + 1e-9);
            expect(back.length).toBeGreaterThan(0);
        }
        expect(bounds('case_l').min.z).toBeCloseTo(bounds('case_r').min.z, 6);
        // The whole stands on the desk, centered
        const all = new THREE.Box3().setFromPoints(model.meshes.flatMap(points));
        const center = all.getCenter(new THREE.Vector3());
        expect([center.x, center.y, center.z].map((v) => Math.abs(v) < 1e-3)).toEqual([true, true, true]);
        expect(bounds('base_l').min.y).toBeCloseTo(all.min.y, 6);
    });

    test('37 keycaps: 20 on the left, 17 on the right', () => {
        const count = (names: string[]) => names.reduce((sum, name) => sum + bodies(part(name)), 0);
        const left = CAPS.filter((n) => !n.endsWith('_r')), right = CAPS.filter((n) => n.endsWith('_r'));
        expect([count(left), count(right)]).toEqual([20, 17]);
        expect(design.keys.plate.length + design.keys.corner.length).toBe(20);
        // Each column is three caps a pitch apart; every column the same caps
        for (const hand of HANDS) for (const name of COLUMNS) expect([name, bodies(part(`${name}_${hand}`))]).toEqual([name, 3]);
        const shape = (name: string) => part(name).geometry.getAttribute('position');
        for (const hand of HANDS) for (const name of COLUMNS) expect([name, hand, shape(`${name}_${hand}`) === shape('keys_c0_l')]).toEqual([name, hand, true]);
    });

    test('caps are 1u in the block, 1.5u under the thumb, 1.75u for the clicks, and the voice key is 14 mm square and 2 mm lower', () => {
        // As built, before its part's node stands it up: width, depth, and the top's height above the face its switch stands on
        const size = (name: string) => {
            const box = new THREE.Box3().setFromBufferAttribute(part(name).geometry.getAttribute('position') as THREE.BufferAttribute);
            return [(box.max.x - box.min.x) * MM, (box.max.y - box.min.y) * MM, box.max.z * MM].map((v) => Number(v.toFixed(3)));
        };
        expect(size('keys_c0_l')).toEqual([16.5, 16.5 + 2 * 17, 12]);
        for (const hand of HANDS) {
            expect(size(`key_thumb1_${hand}`)).toEqual([25, 16.5, 12]);
            expect(size(`key_thumb2_${hand}`)).toEqual([16.5, 16.5, 12]);
        }
        expect(size('key_click1')).toEqual([29.25, 16.5, 12]);
        expect(size('key_click2')).toEqual([29.25, 16.5, 12]);
        expect(size('key_voice')).toEqual([14, 14, 10]);
        expect(part('key_click1').geometry.getAttribute('position') === part('key_click2').geometry.getAttribute('position')).toBe(true);
    });

    test('the left corner: two clicks one above the other, the voice key beside the upper one, each standing out of the facet', () => {
        const out = new THREE.Vector3(...upright(design.facet.z).sub(upright([0, 0, 0]))).negate();
        for (const key of design.keys.corner) {
            const mesh = part(`key_${key.name}`);
            // The part's node stands on the facet at the key's place, its caps' tops facing out of the case
            const at = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).multiplyScalar(MM);
            expect(at.distanceTo(stands(onFacet(key.x, key.y)))).toBeLessThan(1e-3);
            const up = new THREE.Vector3(0, 0, 1).transformDirection(mesh.matrixWorld);
            expect(up.dot(out)).toBeCloseTo(1, 6);
        }
        const [click1, click2, voice] = design.keys.corner;
        // 17.9 mm apart since A-5.5.1, which moved the lower one 0.9 mm down to keep the caps from touching when they turn
        expect([click1!.x - click2!.x, click1!.y - click2!.y]).toEqual([0, 17.9]);
        expect([voice!.x, voice!.y]).toEqual([-16, 1.5]);
        // Top of the voice key 10 mm off the facet's face, the clicks 12 mm
        const facet = mainPlane(part('corner_panel'));
        const top = (name: string) => Math.max(...points(part(name)).map((p) => facet.n.dot(p) - facet.d));
        expect([top('key_click1'), top('key_click2'), top('key_voice')].map((v) => v.toFixed(3))).toEqual(['12.000', '12.000', '10.000']);
    });

    test('the key planes are tented 50 degrees, level from front to back', () => {
        expect([design.deck.tilt, design.deck.slope]).toEqual([50, 0]);
        for (const [hand, side] of [['l', -1], ['r', 1]] as const) {
            // The plate's face (most of its area, around the wells) and the well floors under the caps
            for (const name of [`plate_${hand}`, `wells_${hand}`]) {
                const { n } = mainPlane(part(name));
                expect([name, deg(Math.acos(n.y)).toFixed(3), n.z.toFixed(6), Math.sign(n.x)]).toEqual([name, '50.000', '0.000000', side]);
            }
            // Every cap of the hand's block faces the same way
            for (const name of COLUMNS) {
                const up = new THREE.Vector3(0, 0, 1).transformDirection(part(`${name}_${hand}`).matrixWorld);
                expect(deg(Math.acos(up.y))).toBeCloseTo(50, 4);
                expect(up.z).toBeCloseTo(0, 6);
            }
        }
    });

    test('the corner facets face 35 degrees round to the front and 15 degrees up, flush with what stands in their windows', () => {
        expect([design.facet.yaw, design.facet.elevation]).toEqual([35, 15]);
        for (const [hand, inset, side] of [['l', 'corner_panel', 1], ['r', 'cup', -1]] as const) {
            const { n, d } = mainPlane(part(inset));
            // From the hand's inner side (toward the other hand) round to the user
            expect(deg(Math.atan2(n.z, side * n.x))).toBeCloseTo(35, 2);
            expect(deg(Math.asin(n.y))).toBeCloseTo(15, 2);
            // The case has a face in the same plane, around the window
            const facet = triangles(part(`case_${hand}`)).filter((f) => f.n.dot(n) > 1 - 1e-6 && Math.abs(f.n.dot(f.t.a) - d) < 0.01);
            expect(facet.reduce((sum, f) => sum + f.area, 0)).toBeGreaterThan(500);
        }
    });

    test('the ball is 55 mm across, its centre 43.5 mm above the desk, and stands 15 mm out of the facet', () => {
        const centre = stands(design.ball.centre, true);
        const radii = points(part('ball')).map((p) => p.distanceTo(centre));
        expect((2 * Math.min(...radii)).toFixed(3)).toBe('55.000');
        expect((2 * Math.max(...radii)).toFixed(3)).toBe('55.000');
        expect(centre.y - bounds('base_r').min.y).toBeCloseTo(43.5, 3);
        const facet = mainPlane(part('cup'));
        expect(facet.n.dot(centre) - facet.d + design.ball.diameter / 2).toBeCloseTo(15, 3);
        // The cup's opening is narrower than the ball, and wider than the ball is where it passes the facet's face
        const opening = points(part('cup')).map((p) => p.distanceTo(centre.clone().addScaledVector(facet.n, facet.d - facet.n.dot(centre))));
        expect((2 * Math.min(...opening)).toFixed(1)).toBe('49.9');
        expect(2 * Math.min(...opening)).toBeGreaterThan(2 * Math.sqrt(27.5 ** 2 - 12.5 ** 2));
    });

    test('the dial lies level: 20.4 mm across, 5.6 mm thick, 48 teeth, 4.8 mm of it out of the facet', () => {
        const p = points(part('dial'));
        const levels = [...new Set(p.map((v) => v.y.toFixed(4)))].map(Number).sort((a, b) => a - b);
        expect(levels.length).toBe(2);
        expect(levels[1]! - levels[0]!).toBeCloseTo(5.6, 3);
        const box = bounds('dial'), axis = box.getCenter(new THREE.Vector3());
        const radii = p.map((v) => Math.hypot(v.x - axis.x, v.z - axis.z));
        expect((2 * Math.max(...radii)).toFixed(2)).toBe('20.40');
        expect((2 * Math.min(...radii)).toFixed(2)).toBe('19.52');
        const tips = new Set(p.filter((v, i) => radii[i]! > 10.19 && v.y > levels[0]! + 1).map((v) => `${v.x.toFixed(3)},${v.z.toFixed(3)}`));
        expect(tips.size).toBe(48);
        const facet = mainPlane(part('corner_panel'));
        expect(Math.max(...p.map((v) => facet.n.dot(v) - facet.d))).toBeCloseTo(4.8, 3);
    });

    test('the right hand is the mirror image of the left', () => {
        const key = (v: THREE.Vector3, flip: number) => [flip * v.x, v.y, v.z].map((c) => c.toFixed(3)).join();
        for (const name of ['case', 'plate', 'base', 'wells']) {
            const left = points(part(`${name}_l`)).map((v) => key(v, -1)).sort();
            expect([name, points(part(`${name}_r`)).map((v) => key(v, 1)).sort()]).toEqual([name, left]);
        }
        for (const name of [...COLUMNS, 'key_thumb1', 'key_thumb2']) {
            const left = points(part(`${name}_l`)).map((v) => key(v, -1)).sort();
            expect([name, points(part(`${name}_r`)).map((v) => key(v, 1)).sort()]).toEqual([name, left]);
        }
    });

    test('the case is a convex block: no fold of its outside turns inward', () => {
        for (const hand of HANDS) {
            const tris = triangles(part(`case_${hand}`));
            const all = points(part(`case_${hand}`));
            // The outside: every face but the short wall round the cable opening, which faces into it
            const outside = tris.filter(({ t, n }) => all.every((p) => n.dot(p) - n.dot(t.a) < 0.2));
            expect(outside.length).toBeGreaterThan(40);
            expect(tris.length - outside.length).toBe(12);
        }
    });

    test('windows and wells are cut through the case: no face of it lies across what stands in them', () => {
        for (const m of model.meshes) (m.material as THREE.Material).side = THREE.DoubleSide;
        const shells = model.meshes.filter((m) => roleOf(m) === 'shell');
        const ray = new THREE.Raycaster();
        /** The part a line from 30 mm outside `at` straight in along -`out` meets first, of the shells and `behind` */
        const first = (at: THREE.Vector3, out: THREE.Vector3, behind: string[]) => {
            ray.set(at.clone().addScaledVector(out, 30).divideScalar(MM), out.clone().negate());
            return ray.intersectObjects([...shells, ...behind.map(part)], false)[0]?.object.name;
        };
        // Every cap of the plates stands over a well's dark floor, with no face of the plate between
        let checked = 0;
        for (const hand of HANDS) {
            const { n } = mainPlane(part(`plate_${hand}`));
            for (const name of [...COLUMNS, 'key_thumb1', 'key_thumb2']) {
                const mesh = part(`${name}_${hand}`);
                const column = name.startsWith('keys_') ? [0, 17, 34] : [0];
                for (const v of column) {
                    const at = new THREE.Vector3(0, v / MM, 0).applyMatrix4(mesh.matrixWorld).multiplyScalar(MM);
                    expect([mesh.name, v, first(at, n, [`wells_${hand}`])]).toEqual([mesh.name, v, `wells_${hand}`]);
                    checked++;
                }
            }
        }
        expect(checked).toBe(34);
        // The windows: the panel on the left, the cup's rim and the ball on the right
        const left = mainPlane(part('corner_panel')), right = mainPlane(part('cup'));
        for (const [x, y] of [[0, 0], [20, -20], [-25, 5], [0, 30], [0, -27]]) {
            expect([x, y, first(stands(onFacet(x!, y!)), left.n, ['corner_panel'])]).toEqual([x, y, 'corner_panel']);
        }
        for (const [x, y] of [[26.5, 0], [-26.5, 0], [0, -26.5], [0, 30]]) {
            expect([x, y, first(stands(onFacet(x!, y!), true), right.n, ['cup'])]).toEqual([x, y, 'cup']);
        }
        expect(first(stands(onFacet(0, 0), true), right.n, ['ball', 'cup'])).toBe('ball');
        // The cable openings at the back
        const backs = points(part('usb_ports'));
        for (const sign of [-1, 1]) {
            const port = backs.filter((p) => Math.sign(p.x) === sign);
            const middle = new THREE.Box3().setFromPoints(port).getCenter(new THREE.Vector3());
            expect(first(middle, new THREE.Vector3(0, 0, -1), ['usb_ports'])).toBe('usb_ports');
        }
    });

    test('every material is a gray, its red, green and blue alike', async () => {
        const glb = await Bun.file(PATH).arrayBuffer();
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, new DataView(glb).getUint32(12, true)))) as {
            materials: { name: string; pbrMetallicRoughness: { baseColorFactor: number[] } }[];
        };
        expect(json.materials.map((m) => m.name).sort()).toEqual(['ball', 'base', 'caps', 'case', 'dark', 'trim']);
        for (const { name, pbrMetallicRoughness: { baseColorFactor: [r, g, b] } } of json.materials) {
            expect([name, Math.abs(r! - g!) < 1e-9, Math.abs(g! - b!) < 1e-9]).toEqual([name, true, true]);
        }
    });

    test('from below, the case\'s underside shows where it reaches past the base, 5.6 mm above the desk, and nothing is open', () => {
        for (const m of model.meshes) (m.material as THREE.Material).side = THREE.DoubleSide;
        const ray = new THREE.Raycaster();
        const desk = bounds('base_l').min.y;
        /** What a line straight up from under the desk at (x, y) of the left hand's desk coordinates meets first, and how high */
        const fromBelow = (x: number, y: number, mirror = false) => {
            ray.set(stands([x, y, -20], mirror).divideScalar(MM), new THREE.Vector3(0, 1, 0));
            const hit = ray.intersectObjects(model.meshes, false)[0];
            return hit && { name: hit.object.name, height: Number((hit.point.y * MM - desk).toFixed(3)) };
        };
        // Along the outer side and the back, the case reaches 1.5 mm past the base's top
        for (const [hand, mirror] of [['l', false], ['r', true]] as const) {
            for (const [x, y] of [[0, 0], [20, 44]]) {
                expect([hand, x, y, fromBelow(x!, y!, mirror)]).toEqual([hand, x, y, { name: `case_${hand}`, height: design.base.height }]);
            }
            // Under the base, the base's foot
            expect(fromBelow(50, 0, mirror)).toEqual({ name: `base_${hand}`, height: 0 });
        }
        // Everywhere under the case or the base, a line up meets one of them first
        const foot = design.case.faces.find((f) => f.name === 'bottom')!.loop.map((i) => design.case.vertices[i]!);
        const within = (loop: readonly (readonly number[])[], x: number, y: number) => {
            const sense = Math.sign(loop.reduce((sum, p, i) => sum + p[0]! * loop[(i + 1) % loop.length]![1]! - loop[(i + 1) % loop.length]![0]! * p[1]!, 0));
            return loop.every((p, i) => {
                const q = loop[(i + 1) % loop.length]!, length = Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!);
                return sense * ((q[0]! - p[0]!) * (y - p[1]!) - (q[1]! - p[1]!) * (x - p[0]!)) / length > 0.2;
            });
        };
        let checked = 0;
        const open: string[] = [];
        for (let x = -2; x <= 110; x += 2) for (let y = -56; y <= 46; y += 2) {
            if (!within(foot, x, y) && !within(design.base.outline, x, y)) continue;
            const hit = fromBelow(x, y);
            if (!hit || !['case_l', 'base_l'].includes(hit.name)) open.push(`${x},${y}: ${hit?.name}`);
            checked++;
        }
        expect(open).toEqual([]);
        expect(checked).toBeGreaterThan(2000);
        // The underside and the base's top lie in one plane, side by side
        const underside = triangles(part('case_l')).filter(({ t, n }) => n.z === 0 && n.y < -1 + 1e-9 && Math.abs(t.a.y - desk - design.base.height) < 1e-3);
        expect(underside.reduce((sum, { area }) => sum + area, 0)).toBeGreaterThan(100);
        expect(coplanarOverlaps(model.scene)).toEqual([]);
    });

    test('no triangle is flat to a line or a point, and every normal is a unit vector, on flat parts the face\'s own', () => {
        // The plate is left out: a few of its sides, read off the printed part, fold by up to about 2 degrees across their corners
        const flat = new Set(['pins', 'usb_ports', 'cup', 'corner_panel', 'dial', 'corner_switches', ...HANDS.flatMap((h) => ['case', 'base', 'wells'].map((n) => `${n}_${h}`))]);
        const out: string[] = [];
        for (const mesh of model.meshes) {
            const position = mesh.geometry.getAttribute('position'), normal = mesh.geometry.getAttribute('normal'), idx = mesh.geometry.index!;
            const corner = (i: number) => new THREE.Vector3().fromBufferAttribute(position, i).multiplyScalar(MM);
            const n = (i: number) => new THREE.Vector3().fromBufferAttribute(normal, i);
            for (let i = 0; i < normal.count; i++) {
                if (Math.abs(n(i).length() - 1) > 1e-4) out.push(`${mesh.name}: normal ${i} is ${n(i).length()} long`);
            }
            for (let i = 0; i < idx.count; i += 3) {
                const t = new THREE.Triangle(corner(idx.getX(i)), corner(idx.getX(i + 1)), corner(idx.getX(i + 2)));
                if (t.getArea() < 1e-3) out.push(`${mesh.name}: triangle ${i / 3} of ${t.getArea()} mm²`);
                else if (flat.has(mesh.name)) {
                    const face = t.getNormal(new THREE.Vector3());
                    for (let k = 0; k < 3; k++) if (n(idx.getX(i + k)).dot(face) < 1 - 1e-4) out.push(`${mesh.name}: triangle ${i / 3} faces away from its normals`);
                }
            }
        }
        expect(out).toEqual([]);
    });

    test('no two faces lie in one plane over each other', () => {
        expect(coplanarOverlaps(model.scene)).toEqual([]);
    });

    test('round surfaces draw no stray lines at the viewer\'s 8-degree threshold, and the folds meant to draw do', () => {
        const lines = (name: string) => new THREE.EdgesGeometry(part(name).geometry, 8).getAttribute('position').count / 2;
        // The ball: none at all
        expect(lines('ball')).toBe(0);
        // A cap: its four rings (the skirt's foot, the top of the skirt, the shoulder, the top), whole round its
        // round corners and nothing up them. The low voice key has no fold at its shoulder: three rings.
        const ring = lines('key_thumb2_l') / 4;
        expect(Number.isInteger(ring)).toBe(true);
        expect(lines('key_thumb1_l')).toBe(4 * ring);
        expect(lines('key_click1')).toBe(4 * ring);
        expect(lines('key_voice')).toBe(3 * ring);
        expect(lines('keys_c0_l')).toBe(3 * 4 * ring);
        // The dial: the rims of its two faces, and two lines down each of its 48 teeth, at its tip and at its root, both where a flank ends and the next begins
        const dial = new THREE.EdgesGeometry(part('dial').geometry, 8).getAttribute('position');
        let upright = 0;
        for (let i = 0; i < dial.count; i += 2) if (Math.abs(dial.getY(i) - dial.getY(i + 1)) * MM > 5) upright++;
        expect(upright).toBe(2 * 48);
        expect(dial.count / 2).toBe(2 * 48 + 2 * 2 * 48);
    });
});
