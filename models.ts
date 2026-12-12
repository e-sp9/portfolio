// ─────────────────────────────────────────────────────────────────────────────
// 3D model manifest: only what I have designed and made myself.
// To add one: drop the .glb into public/models/meshopt/ and add one entry here.
// It joins the rotation in list order, and the first entry is shown on load.
// With two or more, the footer selector shows its arrows and count (main.ts).
// ─────────────────────────────────────────────────────────────────────────────

export interface ModelDef {
    /** URL path to the .glb (served from public/) */
    path: string;
    /** Label shown in the model selector */
    label: string;
    kind?: string;
    /** The page about the model on this site, linked beside its kind in the selector (main.ts) */
    page?: string;
    /**
     * Year and three facts, read in the spec window under the selector (marquee.ts):
     * the year I designed it, and what sets it apart.
     */
    spec: readonly [year: string, first: string, second: string, third: string];
    /** Y-axis correction so the model faces the camera (radians) */
    rotationY?: number;
    /** Normalized size on screen — largest dimension in world units (default 1.5) */
    fit?: number;
    /** How far below the default angle the camera looks up at the model (radians, default 0); negative looks down on it */
    lookUp?: number;
    /**
     * How far below the usual height the model floats (world units, default 0).
     * Seen from below, the near top corners rise on screen as the model turns;
     * this keeps the whole turn inside the frame (view.test.ts)
     */
    sink?: number;
}

/**
 * The keyboard, from above: its key planes lean 50 degrees away from each
 * other, so from the default angle they are seen edge on. 27 degrees down puts
 * the camera 33 degrees up, showing both the key faces and the plates.
 */
const KEYBOARD_LOOK_DOWN = 27 * Math.PI / 180;

// For now one: the keyboard I am making.
export const MODELS: ModelDef[] = [
    {
        path: '/models/meshopt/omnis.glb', label: 'OMNIS', kind: 'SPLIT KEYBOARD', rotationY: 0.27, fit: 1.35, lookUp: -KEYBOARD_LOOK_DOWN,
        spec: ['2026', '37 KEYS', '50 DEG TENT', '55MM TRACKBALL'], page: '/omnis',
    },
];
