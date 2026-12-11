// ─────────────────────────────────────────────────────────────────────────────
// 3D model manifest: only what I have designed and made myself.
// To add one: drop the .glb into public/models/meshopt/ and add one entry here.
// It joins the rotation in list order, and the first entry is shown on load.
// With two or more, the footer selector shows its arrows and count (main.ts).
// ─────────────────────────────────────────────────────────────────────────────

export interface ModelDef {
    /** URL path to the .glb (served from public/) */
    path: string;
    /** Label shown in the footer model selector */
    label: string;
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
    /**
     * Keeps the model's whole turn clear of the sidebars on the desktop layout
     * too, smaller where a narrow screen leaves it less room between them
     * (view.ts sidebarZoom). Without it the desktop layout frames a model by the
     * height alone, and a wide one reaches under the sidebars at the narrowest
     * widths; the keyboard would hide both its ends.
     */
    clearSidebars?: boolean;
}

/**
 * The keyboard, from above: its key planes lean 50 degrees away from each
 * other, so from the default angle they are seen edge on. 17 degrees down puts
 * the camera 23 degrees up, where the design's own pictures are taken from.
 */
const KEYBOARD_LOOK_DOWN = 17 * Math.PI / 180;

// For now one: the keyboard I am making.
export const MODELS: ModelDef[] = [
    {
        path: '/models/meshopt/omnis.glb', label: 'OMNIS KEYBOARD', fit: 1.35, lookUp: -KEYBOARD_LOOK_DOWN, clearSidebars: true,
        spec: ['2026', '37 KEYS', '50 DEG TENT', '55MM TRACKBALL'],
    },
];
