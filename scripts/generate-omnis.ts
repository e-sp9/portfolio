/**
 * Generate the Omnis keyboard (design A-5.5.2-35deg) as a 3D model (.glb):
 * my own split keyboard, 37 keys, the key planes tented 50 degrees, a 55 mm
 * trackball in the right hand's corner and a dial, two wide click keys and a
 * small voice key in the left hand's.
 *
 * Built with the geometry and export helpers in model-geometry.ts. Every
 * dimension comes from scripts/omnis-a552.json, which scripts/extract-omnis.ts
 * reads off the design's printable parts (github.com/e-sp9/omnis-keyboard).
 *
 * Only what is seen from outside is built, as on the real one:
 *   - the silver case, a convex polyhedron, with the plate of the key plane
 *     on it and the corner facet (35 degrees round to the front, 15 up) with
 *     its eight-sided window;
 *   - the black base under it;
 *   - the keycaps, in wells cut through the plate's face;
 *   - right: the ball and the cup that holds it, flush in the window;
 *   - left: the panel in the window with the dial lying level above the two
 *     1.75u click keys, and the voice key beside the upper one, 2 mm lower;
 *   - the fixing pins' heads and the cable opening at the back.
 * The case is hollow and clear in the viewer, so nothing inside is built and
 * no two faces in one plane overlap in area: the case is open under the plate
 * and where it stands on the base (its underside, in the plane of the base's
 * top 5.6 mm up, shows only past the base's top, beside it), and the window
 * and the wells are holes in its faces.
 *
 * Built in mm for the left hand in the design's desk coordinates (x toward
 * the other hand, y away from the user, z up); the right hand is the mirror
 * image. The export stands the two hands side by side, turns y up and the
 * user's side to +z, centers them and scales to 1 unit = 250 mm. Every glTF
 * material names its finish in extras.role; the colors stay without hue.
 *
 * Run: bun scripts/generate-omnis.ts
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  band, exportGLB, fanCap, mirroredX, planarFace, roundedRect, srgb, sweepSide,
  type MaterialDefs, type Outline, type Part,
} from './model-geometry';

type V2 = [number, number];
type V3 = [number, number, number];
interface Face { name: string; normal: V3; loop: number[] }
interface CapSpec { skirt: number; top: number; band: number; taper: number; edge: number; edgeHeight: number; round: number; topRound: number }
interface Design {
  source: { repository: string; commit: string; license: string; model: string };
  deck: { origin: V3; u: V3; v: V3; w: V3 };
  case: { vertices: V3[]; faces: Face[] };
  plate: { top: number; wellFloor: number; wellGap: number; vertices: V3[]; faces: Face[] };
  base: { height: number; bevel: number; outline: V2[] };
  keys: {
    plate: { name: string; u: number; v: number; rot: number; width: number; depth: number }[];
    corner: { name: string; kind: 'click' | 'voice'; x: number; y: number; width: number; depth: number }[];
    caps: { key: CapSpec; voice: CapSpec };
  };
  switch: { body: number; shoulder: number; crown: number; top: number; stem: number };
  facet: { origin: V3; x: V3; y: V3; z: V3; window: V2[]; bezel: V2[] };
  ball: { diameter: number; centre: V3; protrusion: number; cupOpening: number };
  dial: { centre: V3; diameter: number; root: number; thickness: number; teeth: number; clearance: number };
  pins: { sites: { at: V3; turn: number }[]; head: { halfWidth: number; length: number; back: number; height: number }; shaft: V2[] };
  usb: { x: number; y: number; sill: number; width: number; height: number; shoulder: number; depth: number };
  pair: { pivot: V2 };
}
const design = await Bun.file(new URL('./omnis-a552.json', import.meta.url)).json() as Design;

/** 1 unit of the export */
export const UNIT_MM = 250;
/**
 * How the two hands stand, measured as the design does (render.py): the inner
 * front corners of their bases GAP_MM apart, each hand turned about that
 * corner by YAW_DEG, its inner side coming forward. Square to each other and
 * 28 mm apart, both corners face the viewer and neither hand hides the other
 * as the model turns (compared on screen at 24, 28 and 32 mm, 0 to 10 degrees).
 */
export const GAP_MM = 28;
export const YAW_DEG = 0;

const P = Math.PI;
const v2 = (x: number, y: number) => new THREE.Vector2(x, y);
const v3 = (p: readonly number[]) => new THREE.Vector3(p[0], p[1], p[2]);
const merged = (list: THREE.BufferGeometry[]) => mergeGeometries(list, false)!;

// ─── Frames ──────────────────────────────────────────────────────────────────

const frame = (o: V3, x: V3, y: V3, z: V3) => new THREE.Matrix4().makeBasis(v3(x), v3(y), v3(z)).setPosition(v3(o));
/** The key plane: u toward the thumb, v away from the user, w out of the face the switches stand on. */
const DECK = frame(design.deck.origin, design.deck.u, design.deck.v, design.deck.w);
/** The corner facet: x and y in its outer face (y up it), z into the case. */
const FACET = frame(design.facet.origin, design.facet.x, design.facet.y, design.facet.z);
const FACET_OUT = v3(design.facet.z).negate();
const onDeck = (u: number, v: number, w: number) => new THREE.Vector3(u, v, w).applyMatrix4(DECK);
const onFacet = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z).applyMatrix4(FACET);
/** A part built standing on z = 0, set on the facet at (x, y): its z turned out of the case. */
const outOfFacet = (x: number, y: number) => FACET.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, 0)).multiply(new THREE.Matrix4().makeRotationY(P));

// ─── Parts ───────────────────────────────────────────────────────────────────

/** A part of the left hand in desk coordinates; `at` places a geometry that several parts share. */
interface Piece { name: string; material: string; geometry: THREE.BufferGeometry; at?: THREE.Matrix4; hands: 'both' | 'left' | 'right' | 'joined' }
const pieces: Piece[] = [];
const add = (name: string, material: string, geometry: THREE.BufferGeometry, hands: Piece['hands'], at?: THREE.Matrix4) => {
  pieces.push({ name, material, geometry, at, hands });
};

// ─── The silver case and the plate ───────────────────────────────────────────

const windowLoop = design.facet.window.map(([x, y]) => onFacet(x, y));
// The cable opening in the back wall: square below, its upper corners cut off.
const usb = design.usb;
const usbLoop = (y: number) => ([
  [-usb.width / 2, 0], [usb.width / 2, 0], [usb.width / 2, usb.height - usb.shoulder], [usb.width / 2 - usb.shoulder, usb.height],
  [-usb.width / 2 + usb.shoulder, usb.height], [-usb.width / 2, usb.height - usb.shoulder],
] as V2[]).map(([x, z]) => new THREE.Vector3(usb.x - x, y, usb.sill + z));   // counterclockwise seen from behind

function buildCase() {
  const corners = design.case.vertices.map(v3);
  const faces = design.case.faces
    // Open under the plate and onto the base
    .filter((f) => f.name !== 'seam' && f.name !== 'bottom')
    .map((f) => planarFace(f.loop.map((i) => corners[i]!), v3(f.normal),
      f.name === 'facet' ? [windowLoop] : f.name === 'back' ? [usbLoop(usb.y)] : []));
  // Its underside shows where it reaches past the base's top: along the outer side and the back
  const below = outside(caseFoot(), baseTop());
  const down = new THREE.Vector3(0, 0, -1), at = (loop: THREE.Vector2[]) => loop.map((p) => new THREE.Vector3(p.x, p.y, design.base.height));
  const underside = below.loops.map((loop) => planarFace(at(loop), down, below.hole ? [at(below.hole)] : []));
  add('case', 'case', merged([...faces, ...underside, band(usbLoop(usb.y - usb.depth), usbLoop(usb.y), { inward: true })]), 'both');
  add('usb_ports', 'dark', planarFace(usbLoop(usb.y - usb.depth), new THREE.Vector3(0, 1, 0)), 'joined');
}

/** Where the case stands on the base: the outline of its bottom face, counterclockwise seen from above. */
function caseFoot(): THREE.Vector2[] {
  const corners = design.case.vertices;
  return design.case.faces.find((f) => f.name === 'bottom')!.loop.map((i) => v2(corners[i]![0], corners[i]![1])).reverse();
}

/** The outline of the base's flat top, inside its bevel. */
const baseTop = () => insetOutline(design.base.outline.map(([x, y]) => v2(x, y)), design.base.bevel);

/** The outline of rectangles that overlap, sides along the axes: one loop, counterclockwise. */
function unionOutline(rects: { x0: number; x1: number; y0: number; y1: number }[]): THREE.Vector2[] {
  const cuts = (list: number[]) => [...new Set(list)].sort((a, b) => a - b);
  const xs = cuts(rects.flatMap((r) => [r.x0, r.x1])), ys = cuts(rects.flatMap((r) => [r.y0, r.y1]));
  const filled = (i: number, j: number) => i >= 0 && j >= 0 && i < xs.length - 1 && j < ys.length - 1
    && rects.some((r) => r.x0 <= xs[i]! && r.x1 >= xs[i + 1]! && r.y0 <= ys[j]! && r.y1 >= ys[j + 1]!);
  // Each cell's sides that face out, the inside on their left
  const next = new Map<string, V2>();
  const edge = (a: V2, b: V2) => next.set(a.join(), b);
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < ys.length - 1; j++) {
    if (!filled(i, j)) continue;
    const [x0, x1, y0, y1] = [xs[i]!, xs[i + 1]!, ys[j]!, ys[j + 1]!];
    if (!filled(i, j - 1)) edge([x0, y0], [x1, y0]);
    if (!filled(i + 1, j)) edge([x1, y0], [x1, y1]);
    if (!filled(i, j + 1)) edge([x1, y1], [x0, y1]);
    if (!filled(i - 1, j)) edge([x0, y1], [x0, y0]);
  }
  const loop: V2[] = [];
  const start = [...next.values()][0]!;
  for (let at = start; loop.length === 0 || at.join() !== start.join(); at = next.get(at.join())!) {
    if (loop.length === next.size) break;
    loop.push(at);
  }
  // All of the outline in the one loop: no island, no well apart from the rest
  if (loop.length !== next.size) throw new Error('the wells do not join into one outline');
  // Corners only
  return loop.filter((p, i) => {
    const a = loop[(i + loop.length - 1) % loop.length]!, b = loop[(i + 1) % loop.length]!;
    return Math.abs((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0])) > 1e-9;
  }).map(([x, y]) => v2(x, y));
}

/** The wells the keycaps travel in: one around the 15 keys of the block, one for each thumb key. */
function wellOutlines(): THREE.Vector2[][] {
  const grow = design.plate.wellGap;
  const block = design.keys.plate.filter((k) => k.rot === 0), thumbs = design.keys.plate.filter((k) => k.rot !== 0);
  const turned = thumbs.map((k) => {
    const c = Math.cos(k.rot * P / 180), s = Math.sin(k.rot * P / 180), hw = k.width / 2 + grow, hd = k.depth / 2 + grow;
    return ([[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]] as V2[]).map(([x, y]) => v2(k.u + x * c - y * s, k.v + x * s + y * c));
  });
  const outline = unionOutline(block.map((k) => ({
    x0: k.u - k.width / 2 - grow, x1: k.u + k.width / 2 + grow, y0: k.v - k.depth / 2 - grow, y1: k.v + k.depth / 2 + grow,
  })));
  // Holes in one face may not touch: no corner of a well lies in another, and no two of their sides cross
  const inside = (p: THREE.Vector2, loop: THREE.Vector2[]) => loop.reduce((odd, a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    return (a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y) ? !odd : odd;
  }, false);
  const side = (a: THREE.Vector2, b: THREE.Vector2, p: THREE.Vector2) => Math.sign(b.clone().sub(a).cross(p.clone().sub(a)));
  const cross = (a: THREE.Vector2[], b: THREE.Vector2[]) => a.some((p, i) => b.some((r, j) => {
    const q = a[(i + 1) % a.length]!, t = b[(j + 1) % b.length]!;
    return side(p, q, r) !== side(p, q, t) && side(r, t, p) !== side(r, t, q);
  }));
  const wells = [outline, ...turned];
  wells.forEach((a, i) => wells.forEach((b, j) => {
    if (i < j && (a.some((p) => inside(p, b)) || b.some((p) => inside(p, a)) || cross(a, b))) throw new Error('two wells overlap');
  }));
  return wells;
}

function buildPlate() {
  const { top, wellFloor } = design.plate;
  const corners = design.plate.vertices.map(v3);
  const out = v3(design.deck.w);
  const wells = wellOutlines();
  const rim = wells.map((w) => w.map((p) => onDeck(p.x, p.y, top)));
  const floor = wells.map((w) => w.map((p) => onDeck(p.x, p.y, wellFloor)));
  add('plate', 'case', merged([
    ...design.plate.faces.filter((f) => f.name !== 'seam')
      .map((f) => planarFace(f.loop.map((i) => corners[i]!), v3(f.normal), f.name === 'top' ? rim : [])),
    ...wells.map((_, i) => band(floor[i]!, rim[i]!, { inward: true })),
  ]), 'both');
  // Under the caps it is dark: the switches stand there
  add('wells', 'dark', merged(floor.map((loop) => planarFace(loop, out))), 'both');
}

// ─── The black base ──────────────────────────────────────────────────────────

/** A convex counterclockwise outline with every side moved in by `inset`. */
function insetOutline(outline: THREE.Vector2[], inset: number): THREE.Vector2[] {
  const lines = outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length]!, n = v2(b.y - a.y, a.x - b.x).normalize();
    return { n, d: n.dot(a) - inset };
  });
  return lines.map((l, i) => {
    const m = lines[(i + lines.length - 1) % lines.length]!, det = m.n.cross(l.n);
    return v2((m.d * l.n.y - l.d * m.n.y) / det, (m.n.x * l.d - l.n.x * m.d) / det);
  });
}

/**
 * What is left of the convex outline `a` outside the convex outline `b`
 * (both counterclockwise): loops, or `a` with `b` as a hole.
 */
function outside(a: THREE.Vector2[], b: THREE.Vector2[]): { loops: THREE.Vector2[][]; hole?: THREE.Vector2[] } {
  const EPS = 1e-6;
  // b's part of a: a clipped by each of b's sides
  let common = a;
  b.forEach((p, i) => {
    const q = b[(i + 1) % b.length]!, side = (r: THREE.Vector2) => q.clone().sub(p).cross(r.clone().sub(p));
    common = common.flatMap((r, j) => {
      const t = common[(j + 1) % common.length]!, sr = side(r), st = side(t);
      return [...(sr >= -EPS ? [r] : []), ...((sr > EPS && st < -EPS) || (sr < -EPS && st > EPS) ? [r.clone().lerp(t, sr / (sr - st))] : [])];
    });
  });
  common = common.filter((p, i) => p.distanceTo(common[(i + 1) % common.length]!) > EPS);
  if (common.length < 3) return { loops: [a] };
  // How far round a's outline a point on it lies: the side's index plus the share of the side; -1 off the outline
  const along = (p: THREE.Vector2) => {
    for (let i = 0; i < a.length; i++) {
      const s = a[i]!, e = a[(i + 1) % a.length]!, d = e.clone().sub(s), t = p.clone().sub(s).dot(d) / d.lengthSq();
      if (t > -EPS && t < 1 - EPS && Math.abs(d.cross(p.clone().sub(s))) / d.length() < 1e-5) return i + Math.max(t, 0);
    }
    return -1;
  };
  const at = common.map(along);
  const inner = common.map((p, i) => {
    const j = (i + 1) % common.length;
    return at[i]! < 0 || at[j]! < 0 || along(p.clone().lerp(common[j]!, 0.5)) < 0;   // this side of the common part crosses a
  });
  if (inner.every(Boolean)) return { loops: [a], hole: common };
  const loops: THREE.Vector2[][] = [];
  common.forEach((p, i) => {
    if (!inner[i] || inner[(i + common.length - 1) % common.length]) return;
    // From p, where the common part leaves a's outline, to q, where it comes back
    const chain = [p];
    let j = i;
    do { j = (j + 1) % common.length; chain.push(common[j]!); } while (inner[j]);
    const from = at[i]!, to = at[j]!;
    // Round a from p to q, then back along the common part
    const loop = [p];
    for (let k = Math.floor(from) + 1; ; k++) {
      const turn = k % a.length + (k % a.length < from ? a.length : 0), end = to + (to < from ? a.length : 0);
      if (turn >= end - EPS) break;
      if (turn > from + EPS) loop.push(a[k % a.length]!);
    }
    loops.push([...loop, ...chain.reverse().slice(0, -1)]);
  });
  return { loops };
}

function buildBase() {
  const { height, bevel } = design.base;
  const outline = design.base.outline.map(([x, y]) => v2(x, y));
  const at = (pts: THREE.Vector2[], z: number) => pts.map((p) => new THREE.Vector3(p.x, p.y, z));
  const foot = at(outline, 0), shoulder = at(outline, height - bevel), top = baseTop();
  // Its top shows where the case does not stand on it: in front and toward the other hand
  const shown = outside(top, caseFoot());
  const up = new THREE.Vector3(0, 0, 1);
  add('base', 'base', merged([
    planarFace(foot, new THREE.Vector3(0, 0, -1)), band(foot, shoulder), band(shoulder, at(top, height)),
    ...shown.loops.map((loop) => planarFace(at(loop, height), up, shown.hole ? [at(shown.hole, height)] : [])),
  ]), 'both');
}

// ─── Keycaps ─────────────────────────────────────────────────────────────────

/**
 * A keycap standing on z = 0 (the face its switch stands on): the skirt, the
 * taper to the shoulder, the small chamfer and the flat top. Its corners stay
 * round all the way up, so the folds that draw are its rings.
 */
function capGeometry(width: number, depth: number, c: CapSpec): THREE.BufferGeometry {
  const outline: Outline = (inset) => roundedRect(width - 2 * inset, depth - 2 * inset, inset > c.taper ? c.topRound : c.round)(0);
  const waist = c.skirt + c.band, shoulder = c.top - c.edgeHeight, crown = c.taper + c.edge;
  const side = (z0: number, inset0: number, z1: number, inset1: number) => {
    const blend = Math.atan2(inset1 - inset0, z1 - z0) / (P / 2);
    return sweepSide(outline, [{ inset: inset0, z: z0, blend }, { inset: inset1, z: z1, blend }], 1);
  };
  // The low voice key folds by under 9 degrees at its shoulder: at the viewer's
  // 8-degree threshold that would draw along its sides and not round its
  // corners. Its side runs straight from the skirt to the top instead.
  const fold = Math.atan2(c.edge, c.edgeHeight) - Math.atan2(c.taper, shoulder - waist);
  return merged([
    side(c.skirt, 0, waist, 0),
    ...(fold > 12 * P / 180 ? [side(waist, 0, shoulder, c.taper), side(shoulder, c.taper, c.top, crown)] : [side(waist, 0, c.top, crown)]),
    fanCap(outline(crown), c.top, 1),
  ]);
}

function buildKeys() {
  const { plate, corner, caps } = design.keys;
  const cap = (width: number, depth: number, spec = caps.key) => capGeometry(width, depth, spec);
  const move = (x: number, y: number, deg = 0) => new THREE.Matrix4().makeTranslation(x, y, 0).multiply(new THREE.Matrix4().makeRotationZ(deg * P / 180));
  // The block: five columns of three, each the same three caps, set to its column's stagger
  const columns = [...new Set(plate.filter((k) => k.rot === 0).map((k) => k.u))].map((u) => plate.filter((k) => k.rot === 0 && k.u === u));
  const first = columns[0]!;
  const column = merged(first.map((k) => cap(k.width, k.depth).applyMatrix4(move(0, k.v - first[0]!.v))));
  columns.forEach((keys, i) => add(`keys_c${i}`, 'caps', column, 'both', DECK.clone().multiply(move(keys[0]!.u, keys[0]!.v))));
  const shapes = new Map<string, THREE.BufferGeometry>();
  const shared = (width: number, depth: number, spec: CapSpec) => {
    const key = `${width}x${depth}x${spec.top}`;
    if (!shapes.has(key)) shapes.set(key, cap(width, depth, spec));
    return shapes.get(key)!;
  };
  for (const k of plate.filter((k) => k.rot !== 0)) {
    add(`key_${k.name}`, 'caps', shared(k.width, k.depth, caps.key), 'both', DECK.clone().multiply(move(k.u, k.v, k.rot)));
  }
  // The left corner: the caps stand on switches that stand on the panel
  const sw = design.switch;
  const housings: THREE.BufferGeometry[] = [];
  for (const k of corner) {
    const spec = k.kind === 'voice' ? caps.voice : caps.key;
    add(`key_${k.name}`, 'caps', shared(k.width, k.depth, spec), 'left', outOfFacet(k.x, k.y));
    const square = (size: number, z: number) => [[1, -1], [1, 1], [-1, 1], [-1, -1]].map(([sx, sy]) => new THREE.Vector3(sx! * size / 2, sy! * size / 2, z));
    housings.push(merged([
      band(square(sw.body, 0), square(sw.body, sw.shoulder)), band(square(sw.body, sw.shoulder), square(sw.crown, sw.top)),
      planarFace(square(sw.crown, sw.top), new THREE.Vector3(0, 0, 1)),
      // The stem, up into the cap
      band(square(sw.stem, sw.top), square(sw.stem, spec.skirt + spec.band)),
    ]).applyMatrix4(outOfFacet(k.x, k.y)));
  }
  add('corner_switches', 'trim', merged(housings), 'left');
}

// ─── The corners ─────────────────────────────────────────────────────────────

/**
 * The dial: a disc lying level, knurled with saw teeth. A tooth's two folds,
 * at its tip and at its root, stand at one bearing, where its flank ends and
 * the next begins: 48 teeth draw 96 upright lines in 48 pairs, which stay
 * apart on screen, where the folds of V-shaped teeth, every other one at a
 * tip and a root round the rim, would run into a dark band.
 */
function buildDial() {
  const d = design.dial;
  // A tip at the point that stands farthest out of the facet
  const front = Math.atan2(FACET_OUT.y, FACET_OUT.x);
  // Up the flank from the root to the tip, then straight back down
  const rim = (z: number) => Array.from({ length: d.teeth }, (_, k) => {
    const a0 = front + (k - 1) / d.teeth * 2 * P, a1 = front + k / d.teeth * 2 * P;
    return [[d.root / 2, a0], [d.diameter / 2, a1]].map(([r, a]) => new THREE.Vector3(d.centre[0] + r! * Math.cos(a!), d.centre[1] + r! * Math.sin(a!), z));
  }).flat();
  const low = rim(d.centre[2] - d.thickness / 2), high = rim(d.centre[2] + d.thickness / 2);
  add('dial', 'trim', merged([
    band(low, high), planarFace(high, new THREE.Vector3(0, 0, 1)), planarFace(low, new THREE.Vector3(0, 0, -1)),
  ]), 'left');
}

/**
 * The slot the dial stands out of: the part of the dial's clearance in front
 * of the facet's face, seen along the facet's normal.
 */
function dialSlot(): THREE.Vector3[] {
  const d = design.dial;
  const toFacet = FACET.clone().invert();
  const r = d.diameter / 2 + d.clearance, h = d.thickness / 2 + d.clearance;
  const pts: THREE.Vector2[] = [];
  for (const z of [-h, h]) {
    const ring = Array.from({ length: 120 }, (_, i) => new THREE.Vector3(
      d.centre[0] + r * Math.cos(i / 120 * 2 * P), d.centre[1] + r * Math.sin(i / 120 * 2 * P), d.centre[2] + z).applyMatrix4(toFacet));
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      if (a.z <= 0) pts.push(v2(a.x, a.y));
      if ((a.z <= 0) !== (b.z <= 0)) pts.push(v2(a.x + (b.x - a.x) * a.z / (a.z - b.z), a.y + (b.y - a.y) * a.z / (a.z - b.z)));
    });
  }
  // Convex hull, counterclockwise
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: THREE.Vector2[]) => list.reduce<THREE.Vector2[]>((hull, q) => {
    while (hull.length >= 2 && hull[hull.length - 1]!.clone().sub(hull[hull.length - 2]!).cross(q.clone().sub(hull[hull.length - 1]!)) <= 1e-9) hull.pop();
    return [...hull, q];
  }, []);
  const lower = half(sorted), upper = half(sorted.reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)].map((p) => onFacet(p.x, p.y));
}

function buildCorners() {
  const bezel = design.facet.bezel.map(([x, y]) => onFacet(x, y));
  // Left: the panel the three keys stand on, with the dial's slot
  add('corner_panel', 'trim', planarFace(bezel, FACET_OUT, [dialSlot()]), 'left');

  // Right: the cup's front, flush in the window, with the opening the ball stands out of
  const ball = design.ball, R = ball.diameter / 2;
  const SEG = 96;
  const opening = Array.from({ length: SEG }, (_, i) => onFacet(ball.cupOpening / 2 * Math.cos(i / SEG * 2 * P), ball.cupOpening / 2 * Math.sin(i / SEG * 2 * P)));
  add('cup', 'trim', planarFace(bezel, FACET_OUT, [opening]), 'right');

  // The ball: its poles on the facet's normal, so its rings lie around the opening
  const sphere = new THREE.SphereGeometry(R, 48, 24);
  sphere.deleteAttribute('uv');
  sphere.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), FACET_OUT));
  sphere.translate(...design.ball.centre);
  add('ball', 'ball', sphere, 'right');
}

// ─── Fixing pins ─────────────────────────────────────────────────────────────

/** How far it is from `p` along `dir` to where that line enters the case; negative when `p` is already in it. */
function toCase(p: THREE.Vector3, dir: THREE.Vector3): number {
  const corners = design.case.vertices.map(v3);
  let nearest = Infinity;
  for (const f of design.case.faces) {
    const n = v3(f.normal), along = n.dot(dir);
    if (along >= -1e-9) continue;                                  // the line enters through this face, if any
    const t = (n.dot(corners[f.loop[0]!]!) - n.dot(p)) / along;
    const hit = p.clone().addScaledVector(dir, t);
    const within = design.case.faces.every((g) => v3(g.normal).dot(hit) <= v3(g.normal).dot(corners[g.loop[0]!]!) + 0.05);
    if (within && t < nearest) nearest = t;
  }
  if (!Number.isFinite(nearest)) throw new Error('a pin misses the case');
  return nearest;
}

function buildPins() {
  const { head, shaft, sites } = design.pins;
  const list: THREE.BufferGeometry[] = [];
  for (const { at, turn } of sites) {
    // The pin's own frame: x across, y out of the wall toward its head, z up
    const m = new THREE.Matrix4().makeTranslation(...at).multiply(new THREE.Matrix4().makeRotationZ(turn * P / 180));
    const inward = new THREE.Vector3(0, -1, 0).transformDirection(m);
    const thick = head.back + head.length;
    const box = new THREE.BoxGeometry(2 * head.halfWidth, thick, head.height).translate(0, thick / 2 - head.back, head.height / 2).applyMatrix4(m);
    box.deleteAttribute('uv');
    list.push(box);
    // The shaft shows between the head and the wall where the wall stands back from the head:
    // under the head on the front wall, which leans out over it. Where the shaft's outline
    // meets the wall, it ends.
    const under = shaft.map(([x, z]) => new THREE.Vector3(x, -head.back, z).applyMatrix4(m));
    const gap = under.map((p) => toCase(p, inward));
    if (Math.max(...gap) < 0.2) continue;
    const near: THREE.Vector3[] = [], far: THREE.Vector3[] = [];
    under.forEach((p, i) => {
      const j = (i + 1) % under.length;
      if (gap[i]! > 0) { near.push(p); far.push(p.clone().addScaledVector(inward, gap[i]!)); }
      if ((gap[i]! > 0) !== (gap[j]! > 0)) {
        const meets = p.clone().lerp(under[j]!, gap[i]! / (gap[i]! - gap[j]!));
        near.push(meets); far.push(meets);
      }
    });
    list.push(band(far, near));
  }
  add('pins', 'trim', merged(list), 'joined');
}

// ─── Pose and export ─────────────────────────────────────────────────────────

/**
 * Stands the two hands on the desk (GAP_MM, YAW_DEG), turns y up and the
 * user's side to +z, centers them and scales them to the export's unit.
 */
function pose(list: Piece[]): Part[] {
  const [px, py] = design.pair.pivot;
  // The left hand, in desk coordinates
  const stand = new THREE.Matrix4().makeTranslation(-GAP_MM / 2, py, 0)
    .multiply(new THREE.Matrix4().makeRotationZ(-YAW_DEG * P / 180)).multiply(new THREE.Matrix4().makeTranslation(-px, -py, 0));
  const mirror = new THREE.Matrix4().makeScale(-1, 1, 1);
  const upright = new THREE.Matrix4().makeBasis(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0));

  type Placed = { name: string; material: string; geometry: THREE.BufferGeometry; at?: THREE.Matrix4 };
  const placed: Placed[] = [];
  for (const p of list) {
    if (p.at) {
      // Shared between parts, so left as built: the part's node carries where it stands.
      // A cap is its own mirror image, so the right hand's node only turns it.
      const left = stand.clone().multiply(p.at);
      if (p.hands !== 'right') placed.push({ name: p.hands === 'both' ? `${p.name}_l` : p.name, material: p.material, geometry: p.geometry, at: upright.clone().multiply(left) });
      if (p.hands === 'both' || p.hands === 'right') {
        placed.push({ name: p.hands === 'both' ? `${p.name}_r` : p.name, material: p.material, geometry: p.geometry, at: upright.clone().multiply(mirror).multiply(left).multiply(mirror) });
      }
      continue;
    }
    const left = p.geometry.clone().applyMatrix4(stand), right = () => mirroredX(left);
    const one = (name: string, g: THREE.BufferGeometry) => placed.push({ name, material: p.material, geometry: g.applyMatrix4(upright) });
    if (p.hands === 'joined') one(p.name, merged([left, right()]));
    else if (p.hands === 'left') one(p.name, left);
    else if (p.hands === 'right') one(p.name, right());
    else { one(`${p.name}_r`, right()); one(`${p.name}_l`, left); }
  }

  const bounds = new THREE.Box3(), corner = new THREE.Vector3();
  for (const p of placed) {
    const position = p.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      corner.fromBufferAttribute(position, i);
      bounds.expandByPoint(p.at ? corner.applyMatrix4(p.at) : corner);
    }
  }
  const size = bounds.getSize(new THREE.Vector3()), center = bounds.getCenter(new THREE.Vector3());
  console.log(`  size: ${size.x.toFixed(1)} x ${size.y.toFixed(1)} x ${size.z.toFixed(1)} mm`);
  const scale = 1 / UNIT_MM;
  const scaled = new Set<THREE.BufferGeometry>();
  return placed.map((p) => {
    if (!p.at) {
      return { name: p.name, material: p.material, geometry: p.geometry.translate(-center.x, -center.y, -center.z).scale(scale, scale, scale) };
    }
    if (!scaled.has(p.geometry)) { p.geometry.scale(scale, scale, scale); scaled.add(p.geometry); }
    const position = new THREE.Vector3(), rotation = new THREE.Quaternion();
    p.at.decompose(position, rotation, new THREE.Vector3());
    position.sub(center).multiplyScalar(scale);
    return { name: p.name, material: p.material, geometry: p.geometry, position: position.toArray() as [number, number, number], rotation };
  });
}

/**
 * Colors (silver case, black base, keys and ball) are for other glTF viewers;
 * the portfolio uses `role`. Grays only, red, green and blue alike.
 */
const MATERIALS: MaterialDefs = {
  case: { color: srgb(0xbbbbbb), metallic: 0.80, roughness: 0.60, role: 'shell' },   // the case and the plate
  base: { color: srgb(0x161616), metallic: 0.00, roughness: 0.90, role: 'rubber' },
  caps: { color: srgb(0x262626), metallic: 0.00, roughness: 0.55, role: 'button' },
  ball: { color: srgb(0x202020), metallic: 0.00, roughness: 0.40, role: 'lens' },
  trim: { color: srgb(0x262626), metallic: 0.00, roughness: 0.55, role: 'button' },  // the cup, the left panel, the dial, the pins
  dark: { color: srgb(0x0e0e0e), metallic: 0.05, roughness: 0.60, role: 'cavity' },
};

if (import.meta.main) {
  buildCase();
  buildPlate();
  buildBase();
  buildKeys();
  buildCorners();
  buildDial();
  buildPins();
  const { repository, model, license } = design.source;
  await exportGLB(pose(pieces), MATERIALS, 'OmnisKeyboard', './public/models/meshopt/omnis.glb',
    `Omnis keyboard ${model} by Ryota Katada (github.com/${repository}), ${license}`);
}
