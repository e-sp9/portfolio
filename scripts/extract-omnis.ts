/**
 * Reads the Omnis keyboard's design and writes the dimensions that
 * scripts/generate-omnis.ts builds the model from (scripts/omnis-a552.json).
 *
 * The design is github.com/e-sp9/omnis-keyboard (CC BY-NC-SA 4.0, read from
 * its LICENSE), case/a: the printable parts in stl/, and stl/build.json with
 * the parameters they were made from and a hash of each file. build.json also
 * records the stand-ins for the boards (*_mock.stl) and the test prints
 * (fit_test.stl, cap_fit_test.stl): they count in the fingerprint, as in the
 * design's manifest.py, but nothing is read from them. Only needed again when
 * the design changes:
 *
 *   bun scripts/extract-omnis.ts <path to case/a> <commit of that checkout>
 *
 * What comes from where:
 *   - the silver case, the plate above it and the black base are measured on
 *     the STLs (left_base, left_plate, left_foot), moved from the way they
 *     are printed to the way they are assembled as the design's shell.py
 *     does it (base_printable, plate.printable, to_world);
 *   - keys, the corner facet, the ball, the dial, the pins and the cable
 *     opening are placed by the same formulas as layout.py, shell.py,
 *     left_corner.py and fixtures.py, from the parameters in build.json;
 *   - the cup's opening is measured on right_ball_cup.stl.
 *
 * Everything is in mm in desk coordinates of the left hand: x toward the
 * other hand, y away from the user, z up. The right hand is its mirror in x.
 */
import { createHash } from 'node:crypto';

type V3 = [number, number, number];
type V2 = [number, number];
interface Plane { n: V3; d: number; area: number }

const [dir, commit] = process.argv.slice(2);
if (!dir || !/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('usage: bun scripts/extract-omnis.ts <path to case/a> <commit>');

// The license of the whole repository, two levels up from case/a
const LICENSES: Record<string, string> = { 'Attribution-NonCommercial-ShareAlike 4.0 International': 'CC BY-NC-SA 4.0' };
const licenseTitle = (await Bun.file(`${dir}/../../LICENSE`).text()).split('\n', 1)[0]!.trim();
const license = LICENSES[licenseTitle];
if (!license) throw new Error(`the design's LICENSE is "${licenseTitle}": check what the model may say about it`);

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3) => mul(a, 1 / Math.hypot(...a));
const rad = (deg: number) => deg * Math.PI / 180;
const round = (x: number) => Number(x.toFixed(6)) + 0;
const rounded = (v: unknown): unknown => typeof v === 'number' ? round(v) : Array.isArray(v) ? v.map(rounded)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rounded(x)])) : v;
const close = (a: number, b: number, tol: number, what: string) => {
  if (Math.abs(a - b) > tol) throw new Error(`${what}: ${a} is not ${b} (within ${tol})`);
};

// ─── The record of the build: version, parameters, hashes ────────────────────

const build = await Bun.file(`${dir}/stl/build.json`).json() as {
  sets: Record<string, { model: string; params: Record<string, any> }>;
  files: Record<string, { set: string; sha256: string }>;
};
const names = Object.keys(build.files).sort();
for (const name of names) {
  const sha = createHash('sha256').update(new Uint8Array(await Bun.file(`${dir}/stl/${name}`).arrayBuffer())).digest('hex');
  if (sha !== build.files[name]!.sha256) throw new Error(`${name} is not the file build.json records`);
}
// The design's own fingerprint of the set (manifest.py): the recorded hashes, by file name.
const fingerprint = createHash('sha256').update(names.map((n) => `${n}:${build.files[n]!.sha256}`).join('\n')).digest('hex').slice(0, 12);
const sets = [...new Set(names.map((n) => build.files[n]!.set))];
if (sets.length !== 1) throw new Error('the STLs were made from more than one set of parameters');
const { model, params: p } = build.sets[sets[0]!]!;

// ─── STL ─────────────────────────────────────────────────────────────────────

/** The STLs read, to make sure none of the stand-ins or test prints is */
const read = new Set<string>();

async function readStl(name: string, place: (v: V3) => V3 = (v) => v): Promise<V3[][]> {
  read.add(name);
  const buf = Buffer.from(await Bun.file(`${dir}/stl/${name}`).arrayBuffer());
  return Array.from({ length: buf.readUInt32LE(80) }, (_, i) =>
    [0, 1, 2].map((k) => place([0, 1, 2].map((c) => buf.readFloatLE(84 + i * 50 + 12 + (k * 3 + c) * 4)) as V3)));
}

/** The planes the triangles lie in, largest first. */
function planesOf(tris: V3[][]): (Plane & { tris: V3[][] })[] {
  const out: (Plane & { tris: V3[][] })[] = [];
  for (const t of tris) {
    const c = cross(sub(t[1]!, t[0]!), sub(t[2]!, t[0]!)), area = Math.hypot(...c) / 2;
    if (area < 1e-9) continue;
    const n = unit(c), d = dot(n, t[0]!);
    let plane = out.find((q) => dot(q.n, n) > 1 - 1e-5 && Math.abs(q.d - d) < 0.02);
    if (!plane) out.push(plane = { n, d, area: 0, tris: [] });
    plane.area += area;
    plane.tris.push(t);
  }
  return out.sort((a, b) => b.area - a.area);
}

/** The planes no vertex of `points` lies outside of: the faces of their convex hull that the mesh has. */
const supporting = (planes: (Plane & { tris: V3[][] })[], points: V3[]) =>
  planes.filter((q) => q.area > 1 && points.every((v) => dot(q.n, v) - q.d < 0.02));

/**
 * The convex polyhedron inside every plane: its corners, and each plane's face
 * as a loop seen from outside. Where more than three faces meet, the planes
 * measured on an STL cross a little apart (up to 0.2 mm on the case, whose
 * faces the design merges within 2 degrees): corners closer than `weld` are
 * one corner, of every face that crosses there.
 */
function polyhedron(planes: Plane[], weld = 0.3) {
  const corners: { sum: V3; count: number; on: Set<number> }[] = [];
  for (let i = 0; i < planes.length; i++) for (let j = i + 1; j < planes.length; j++) for (let k = j + 1; k < planes.length; k++) {
    const [a, b, c] = [planes[i]!, planes[j]!, planes[k]!];
    const det = dot(a.n, cross(b.n, c.n));
    if (Math.abs(det) < 1e-6) continue;
    const v = mul(add(add(mul(cross(b.n, c.n), a.d), mul(cross(c.n, a.n), b.d)), mul(cross(a.n, b.n), c.d)), 1 / det);
    if (planes.some((q) => dot(q.n, v) - q.d > 0.05)) continue;
    let corner = corners.find((w) => Math.hypot(...sub(mul(w.sum, 1 / w.count), v)) < weld);
    if (!corner) corners.push(corner = { sum: [0, 0, 0], count: 0, on: new Set() });
    corner.sum = add(corner.sum, v);
    corner.count++;
    for (const face of [i, j, k]) corner.on.add(face);
  }
  const vertices = corners.map((w) => mul(w.sum, 1 / w.count));
  const faces = planes.map((q, face) => {
    const on = vertices.map((v, i) => ({ v, i })).filter(({ i }) => corners[i]!.on.has(face));
    const centre = mul(on.reduce((s, { v }) => add(s, v), [0, 0, 0] as V3), 1 / on.length);
    const ex = unit(cross(q.n, Math.abs(q.n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), ey = cross(q.n, ex);
    const angle = ({ v }: { v: V3 }) => Math.atan2(dot(sub(v, centre), ey), dot(sub(v, centre), ex));
    return { normal: q.n, loop: on.sort((a, b) => angle(a) - angle(b)).map(({ i }) => i) };
  }).filter((f) => f.loop.length >= 3);
  // A closed surface: every edge between exactly two faces, and Euler's formula
  const edges = new Map<string, number>();
  for (const f of faces) f.loop.forEach((a, i) => {
    const b = f.loop[(i + 1) % f.loop.length]!, key = a < b ? `${a}-${b}` : `${b}-${a}`;
    edges.set(key, (edges.get(key) ?? 0) + 1);
  });
  if ([...edges.values()].some((count) => count !== 2) || vertices.length - edges.size + faces.length !== 2) {
    throw new Error('the planes do not close into one convex polyhedron');
  }
  return { vertices, faces };
}

const boundsOf = (points: V3[]) => ({
  min: [0, 1, 2].map((k) => Math.min(...points.map((v) => v[k]!))) as V3,
  max: [0, 1, 2].map((k) => Math.max(...points.map((v) => v[k]!))) as V3,
});

// ─── The key plane in desk coordinates (shell.py: posture, frame) ────────────

if (p.slope !== 0) throw new Error('written for a key plane without a front-to-back slope');
const tilt = rad(p.tilt);
const deckAxes = { u: [Math.cos(tilt), 0, Math.sin(tilt)] as V3, v: [0, 1, 0] as V3, w: [-Math.sin(tilt), 0, Math.cos(tilt)] as V3 };
const uOut = -p.cap / 2 - p.margin_outer;
const uIn = p.pitch * (p.stagger.length - 1) + p.cap / 2 + p.margin_inner;
const vBack = Math.max(...p.stagger) + p.pitch * (p.rows - 1) + p.cap / 2 + p.well_gap + p.rim;

// ─── The silver case: a convex polyhedron (shell.py: corner_hull) ────────────

// Printed with its underside on the bed; assembled, it stands on the base.
const caseTris = await readStl('left_base.stl', (v) => [v[0], v[1], v[2] + p.foot_h]);
const casePoints = caseTris.flat();
const casePlanes = supporting(planesOf(caseTris), casePoints);
const elev = rad(p.facet_elev), yaw = rad(p.facet_yaw);
const facetNormal: V3 = [Math.cos(elev) * Math.cos(yaw), -Math.cos(elev) * Math.sin(yaw), Math.sin(elev)];
const skirt: V3 = [Math.cos(rad(p.facet_skirt)) * Math.cos(yaw), -Math.cos(rad(p.facet_skirt)) * Math.sin(yaw), -Math.sin(rad(p.facet_skirt))];
const outer: V3 = [-Math.cos(rad(p.outer_lean)), 0, Math.sin(rad(p.outer_lean))];
const known: [string, V3][] = [
  ['facet', facetNormal], ['seam', deckAxes.w], ['bottom', [0, 0, -1]], ['back', [0, 1, 0]],
  ['outer', outer], ['skirt', skirt], ['roof', [0, 0, 1]],
];
const nameOf = (n: V3) => known.find(([, k]) => dot(n, k) > 1 - 1e-5)?.[0] ?? 'side';
const caseHull = polyhedron(casePlanes);
const caseFaces = caseHull.faces.map((f) => ({ name: nameOf(f.normal), ...f }));
for (const [name] of known) if (caseFaces.filter((f) => f.name === name).length !== 1) throw new Error(`the case has no single ${name} face`);

// The seam face gives the height the key plane stands at (shell.py: base_height).
// The case's top land is cut 0.008 mm under the seam, to clear the plate.
const seam = casePlanes.find((q) => nameOf(q.n) === 'seam')!;
const SEAT_CLEARANCE = 0.008;
const seamW = p.bezel - p.seam;
const baseHeight = (seam.d - (seamW - SEAT_CLEARANCE) + p.bezel) / Math.cos(tilt);
close(baseHeight, p.h_low, 0.005, 'height of the key plane');
const ref: V3 = [uOut, p.v_front, p.bezel];
const deckOrigin = sub([0, p.v_front, p.h_low], add(add(mul(deckAxes.u, ref[0]), mul(deckAxes.v, ref[1])), mul(deckAxes.w, ref[2])));
const fromDeck = ([u, v, w]: V3): V3 => add(deckOrigin, add(add(mul(deckAxes.u, u), mul(deckAxes.v, v)), mul(deckAxes.w, w)));

// ─── The plate above the seam (shell.py: exterior) ───────────────────────────

// Printed with its underside (w = -plate_t) on the bed. Under the seam it is
// inside the case; above it, its outside is convex.
const plateTris = await readStl('left_plate.stl', (v) => [v[0], v[1], v[2] - p.plate_t]);
const above = plateTris.flat().filter((v) => v[2] > seamW - 1e-3);
// The planes include the land the plate rests on, at the seam.
const plateHull = polyhedron(supporting(planesOf(plateTris.filter((t) => t.every((v) => v[2] > seamW - 1e-3))), above));
const plateFaces = plateHull.faces.map((f) => ({
  name: f.normal[2] > 1 - 1e-6 ? 'top' : f.normal[2] < -1 + 1e-6 ? 'seam' : 'side',
  normal: add(add(mul(deckAxes.u, f.normal[0]), mul(deckAxes.v, f.normal[1])), mul(deckAxes.w, f.normal[2])),
  loop: f.loop,
}));
for (const name of ['top', 'seam']) if (plateFaces.filter((f) => f.name === name).length !== 1) throw new Error(`the plate has no single ${name} face`);
const plateVertices = plateHull.vertices.map(fromDeck);
// The plate's outline at the seam is the case's.
const caseSeam = caseFaces.find((f) => f.name === 'seam')!.loop.map((i) => caseHull.vertices[i]!);
const plateSeam = plateFaces.find((f) => f.name === 'seam')!.loop.map((i) => plateVertices[i]!);
if (caseSeam.length !== plateSeam.length) throw new Error('the plate and the case do not meet in one outline');
for (const v of plateSeam) close(Math.min(...caseSeam.map((c) => Math.hypot(...sub(c, v)))), 0, 0.03, 'plate and case at the seam');

// ─── The black base (shell.py: foot) ─────────────────────────────────────────

/** Convex hull, counterclockwise, without points along its edges. */
function hull2(points: V2[]): V2[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: V2[]) => list.reduce<V2[]>((h, q) => {
    while (h.length >= 2 && turn(h[h.length - 2]!, h[h.length - 1]!, q) <= 1e-6) h.pop();
    return [...h, q];
  }, []);
  const lower = half(sorted), upper = half(sorted.reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** A convex counterclockwise outline with every edge moved in by `inset`. */
function insetConvex(outline: V2[], inset: number): V2[] {
  const lines = outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length]!, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n: V2 = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
    return { n, d: n[0] * a[0] + n[1] * a[1] - inset };
  });
  return lines.map((l, i) => {
    const m = lines[(i + lines.length - 1) % lines.length]!, det = m.n[0] * l.n[1] - m.n[1] * l.n[0];
    return [(m.d * l.n[1] - l.d * m.n[1]) / det, (m.n[0] * l.d - l.n[0] * m.d) / det];
  });
}

const footTris = await readStl('left_foot.stl');
const footPoints = footTris.flat();
const footOutline = hull2(footPoints.filter((v) => v[2] < 1e-3).map((v) => [v[0], v[1]]));
// Upright to where the bevel begins; the bevel's upper edge is under the rib that locates the case.
const underBevel = hull2(footPoints.filter((v) => Math.abs(v[2] - (p.foot_h - p.foot_bevel)) < 1e-3).map((v) => [v[0], v[1]]));
if (underBevel.length !== footOutline.length) throw new Error('the base is not upright under its bevel');
underBevel.forEach((q, i) => close(Math.hypot(q[0] - footOutline[i]![0], q[1] - footOutline[i]![1]), 0, 1e-3, 'side of the base'));

// ─── Keys (layout.py, parts.py: keycap, cap_heights) ─────────────────────────

const plateKeys = [
  ...(p.stagger as number[]).flatMap((shift, col) => Array.from({ length: p.rows }, (_, row) =>
    ({ name: `c${col}r${row}`, u: p.pitch * col, v: shift + p.pitch * row, rot: 0, width: p.cap, depth: p.cap }))),
  // The main thumb key (Space on the left, Enter on the right) and the one beside it
  { name: 'thumb1', u: p.enter_at[0], v: p.enter_at[1], rot: p.enter_rot, width: p.enter_w * p.pitch - (p.pitch - p.cap), depth: p.cap },
  { name: 'thumb2', u: p.thumb2_at[0], v: p.thumb2_at[1], rot: p.thumb2_rot, width: p.cap, depth: p.cap },
];
const voiceNeed = p.sw_top + p.sw_height_tol + p.sw_travel + p.sw_travel_tol + p.sw_stem_tol + p.cap_margin;
const voiceSkirt = p.sw_stem + Math.ceil((voiceNeed - p.sw_stem) / p.layer - 1e-9) * p.layer;
const caps = {
  // Heights above the face the switch stands on; insets from the cap's outline
  key: { skirt: p.cap_skirt, top: p.cap_top, band: Math.min(1, (p.cap_top - p.cap_skirt) / 4), taper: p.cap_taper, edge: 0.38 + 0.32, edgeHeight: 0.40 + 0.45, round: p.cap_round, topRound: Math.max(0.4, p.cap_round - 0.45) },
  voice: { skirt: voiceSkirt, top: voiceSkirt + p.voice_cap_h, band: Math.min(0.7, p.voice_cap_h / 4), taper: 1.0, edge: 0.55, edgeHeight: 0.6, round: p.cap_round, topRound: Math.max(0.5, p.cap_round - 0.6) },
};
const cornerKeys = (p.corner_keys as [string, string, number, number, number, number][]).map(([name, kind, x, y]) => ({
  name, kind, x, y,
  width: kind === 'click' ? p.click_w * p.pitch - (p.pitch - p.cap) : p.voice_cap,
  depth: kind === 'click' ? p.cap : p.voice_cap,
}));
for (const [file, w, d, cap] of [['keycap_1u.stl', p.cap, p.cap, caps.key], ['keycap_enter.stl', plateKeys.find((k) => k.name === 'thumb1')!.width, p.cap, caps.key],
  ['keycap_space.stl', cornerKeys[0]!.width, p.cap, caps.key], ['keycap_voice.stl', p.voice_cap, p.voice_cap, caps.voice]] as const) {
  const b = boundsOf((await readStl(file)).flat());
  close(b.max[0] - b.min[0], w, 0.01, `${file} width`);
  close(b.max[1] - b.min[1], d, 0.01, `${file} depth`);
  // Printed top down, with the stem's post standing out of the cap
  close(b.max[2] - b.min[2], cap.top - (p.sw_stem - p.stem_depth), 0.01, `${file} height`);
}

// ─── The corner facet (shell.py: ball_cup_frame; parts.py: ball_arch_section) ─

// x and y in the facet (y up it), z into the case; the origin on its outer face, in front of the ball's centre.
const ball: V3 = [p.ball_x, p.ball_y, p.ball_z];
const facetY = unit(sub([0, 0, 1], mul(facetNormal, facetNormal[2])));
const facetAxes = { x: mul(cross(facetY, facetNormal), -1), y: facetY, z: mul(facetNormal, -1) };
const ballDepth = p.ball_d / 2 - p.ball_prot;
const facetOrigin = add(ball, mul(facetNormal, ballDepth));
const fromFacet = ([x, y, z]: V3): V3 => add(facetOrigin, add(add(mul(facetAxes.x, x), mul(facetAxes.y, y)), mul(facetAxes.z, z)));
const facetFace = caseFaces.find((f) => f.name === 'facet')!;
close(dot(facetNormal, caseHull.vertices[facetFace.loop[0]!]!), dot(facetNormal, facetOrigin), 0.005, 'the facet lies on the case');

const hw = p.ball_win_hw;
const cut = Math.max(3, Math.min(0.36 * hw, hw - p.ball_win_top_half - 1));
const windowTop = p.ball_win_knee + p.ball_win_slope * (hw - p.ball_win_top_half);
const windowOutline: V2[] = [
  [-hw + cut, -hw], [hw - cut, -hw], [hw, -hw + cut], [hw, p.ball_win_knee],
  [p.ball_win_top_half, windowTop], [-p.ball_win_top_half, windowTop], [-hw, p.ball_win_knee], [-hw, -hw + cut],
];
// The bezel in it: a gap all round, a wider one under the window's roof (parts.py: ball_bezel_section).
const bezelTop = windowTop - p.ball_cup_roof_gap;
const gable = insetConvex(windowOutline, p.ball_cup_gap);
const along = (a: V2, b: V2): V2 => { const t = (bezelTop - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, bezelTop]; };
const bezelOutline: V2[] = [...gable.slice(0, 4), along(gable[3]!, gable[4]!), along(gable[6]!, gable[5]!), ...gable.slice(6)];

// The cup holds the ball behind an opening narrower than the ball.
const cupTris = await readStl('right_ball_cup.stl');
const cupOpening = 2 * Math.min(...cupTris.flat().filter((v) => v[2] < ballDepth).map((v) => Math.hypot(v[0], v[1])));

// ─── The dial (left_corner.py: dial, dial_frame) ─────────────────────────────

// A disc lying level, its axis upright, standing out of the facet's face.
const dialDepth = p.dial_d / 2 * Math.cos(elev) - p.dial_projection;
const dialCentre = fromFacet([p.dial_x, p.dial_y - p.dial_register_drop, dialDepth + p.dial_t / 2 * Math.sin(elev)]);
const dialAxisFacet: V3 = [0, Math.sin(rad(90 + p.facet_elev)), Math.cos(rad(90 + p.facet_elev))];
const dialAxis = add(add(mul(facetAxes.x, dialAxisFacet[0]), mul(facetAxes.y, dialAxisFacet[1])), mul(facetAxes.z, dialAxisFacet[2]));
close(dialAxis[2], 1, 1e-9, 'the dial lies level');
const wheel = boundsOf((await readStl('left_wheel.stl')).flat());
close(wheel.max[0] - wheel.min[0], p.dial_d, 0.01, 'dial diameter');
close(wheel.max[2] - wheel.min[2], p.dial_t, 0.01, 'dial thickness');

// ─── Fixing pins and the cable opening (fixtures.py: pins; shell.py: cable_window) ─

const pins = (p.pin_sites_xy as V3[]).map(([x, y, turn]) => ({ at: [x, y, p.foot_h + 2] as V3, turn }));
const usbX = fromDeck([uIn - 18, vBack, p.bezel])[0];
const back = casePlanes.find((q) => nameOf(q.n) === 'back')!;
close(back.d, vBack, 0.005, 'back wall');

// ─── Size, and how the two hands stand (render.py: pair) ─────────────────────

const body = boundsOf([...caseHull.vertices, ...plateVertices, ...footOutline.map(([x, y]): V3 => [x, y, 0])]);
const headOut = pins.map(({ at, turn }) => at[1] + Math.cos(rad(turn)) * p.pin_head_len);
// The hands are set apart by the distance between the base's inner front
// corners, as it stands under the tilted block alone (shell.py: _foot_main):
// 2.2 mm (FOOT_CORNER) of that corner is cut off.
const FOOT_CORNER = 2.2;
const pivot: V2 = [p.foot_wing_x, p.v_front + p.foot_inset + FOOT_CORNER];

const data = {
  source: {
    repository: 'e-sp9/omnis-keyboard', path: 'case/a', commit, license,
    model, fingerprint, files: names.length,
  },
  units: 'mm, desk coordinates of the left hand: x toward the other hand, y away from the user, z up; the right hand is its mirror in x',
  size: {
    width: body.max[0] - body.min[0], depth: body.max[1] - body.min[1], height: body.max[2] - body.min[2],
    depthWithPins: Math.max(body.max[1], ...headOut) - Math.min(body.min[1], ...headOut),
  },
  deck: { tilt: p.tilt, slope: p.slope, origin: deckOrigin, ...deckAxes },
  case: { vertices: caseHull.vertices, faces: caseFaces },
  plate: { top: p.bezel, wellFloor: p.well_step, wellGap: p.well_gap, vertices: plateVertices, faces: plateFaces },
  base: { height: p.foot_h, bevel: p.foot_bevel, outline: footOutline },
  keys: { plate: plateKeys, corner: cornerKeys, caps },
  switch: { body: p.sw_body, shoulder: p.sw_shoulder, crown: p.sw_crown, top: p.sw_top, stem: p.stem_slot[0] },
  facet: { yaw: p.facet_yaw, elevation: p.facet_elev, origin: facetOrigin, ...facetAxes, window: windowOutline, bezel: bezelOutline, wall: p.wall },
  ball: { diameter: p.ball_d, centre: ball, protrusion: p.ball_prot, cupOpening },
  dial: {
    at: [p.dial_x, p.dial_y], centre: dialCentre, axis: dialAxis, diameter: p.dial_d, root: p.dial_d - 2 * p.dial_knurl,
    thickness: p.dial_t, teeth: p.dial_teeth, protrusion: p.dial_projection, clearance: p.dial_gap,
  },
  pins: {
    sites: pins,
    // Seen along the pin from its head: the head's box (`length` out from the pin's site, `back` behind it), and the gabled shaft behind it
    head: { halfWidth: 3.7, length: p.pin_head_len, back: 0.15, height: 3.2 },
    shaft: [[-2.5, 0], [2.5, 0], [2.5, 2], [0, 4.5], [-2.5, 2]],
  },
  usb: { x: usbX, y: vBack, sill: p.foot_h + p.cable_sill, width: p.cable_w, height: p.cable_h, shoulder: 2.5, depth: p.wall },
  pair: { pivot, hero: { gap: 44, yaw: 3 }, front: { gap: 32, yaw: 0 } },
};

const stray = [...read].filter((name) => /_mock\.stl$|fit_test\.stl$/.test(name));
if (stray.length) throw new Error(`read a stand-in or a test print: ${stray.join(', ')}`);

const out = new URL('./omnis-a552.json', import.meta.url).pathname;
/** JSON with every list or object that fits a line on one line. */
function print(v: unknown, indent = ''): string {
  const flat = (x: unknown): string => Array.isArray(x) ? `[${x.map(flat).join(', ')}]`
    : x && typeof x === 'object' ? `{ ${Object.entries(x).map(([k, y]) => `${JSON.stringify(k)}: ${flat(y)}`).join(', ')} }` : JSON.stringify(x);
  if (v === null || typeof v !== 'object' || indent.length + flat(v).length <= 150) return flat(v);
  const inner = `${indent} `;
  return Array.isArray(v)
    ? `[\n${v.map((x) => inner + print(x, inner)).join(',\n')}\n${indent}]`
    : `{\n${Object.entries(v).map(([k, x]) => `${inner}${JSON.stringify(k)}: ${print(x, inner)}`).join(',\n')}\n${indent}}`;
}
await Bun.write(out, `${print(rounded(data))}\n`);
console.log(`${model} ${fingerprint}: ${names.length} STLs`);
console.log(`  one hand ${data.size.width.toFixed(2)} x ${data.size.depth.toFixed(2)} x ${data.size.height.toFixed(2)} mm, ${data.size.depthWithPins.toFixed(2)} with the pins`);
console.log(`  case ${caseHull.vertices.length} corners, ${caseFaces.length} faces; plate ${plateVertices.length} corners, ${plateFaces.length} faces; base ${footOutline.length} corners`);
console.log(`  cup opening ${cupOpening.toFixed(2)}; written to ${out}`);
