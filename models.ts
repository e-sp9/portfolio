// ─────────────────────────────────────────────────────────────────────────────
// 3D model manifest.
// To add a model: drop the .glb into public/models/meshopt/ and add one entry here.
// It joins the rotation and the footer selector in list order; the first entry
// is shown on load.
// ─────────────────────────────────────────────────────────────────────────────

export interface ModelDef {
    /** URL path to the .glb (served from public/) */
    path: string;
    /** Label shown in the footer model selector */
    label: string;
    /**
     * Year and three facts, read in the spec window under the selector (marquee.ts).
     * A console: the year it came out (Japan), the CPU at its top clock, the screen
     * and one feature, true of every revision of the model. What I make myself:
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
     * (view.ts sidebarZoom). The consoles are framed by the height alone there,
     * and the wide ones reach under the sidebars at the narrowest widths; the
     * keyboard, wider still, would hide both its ends.
     */
    clearSidebars?: boolean;
}

/** Open clamshells: from a little below, so the upper screen faces the camera too */
const CLAMSHELL_LOOK_UP = 12 * Math.PI / 180;

/**
 * The keyboard, from above: its key planes lean 50 degrees away from each
 * other, so from the default angle they are seen edge on. 17 degrees down puts
 * the camera 23 degrees up, where the design's own pictures are taken from.
 */
const KEYBOARD_LOOK_DOWN = 17 * Math.PI / 180;

// What I am making first, then the consoles in the order I played them.
// The sinks center each clamshell's whole turn in the frame at 1440×900.
export const MODELS: ModelDef[] = [
    {
        path: '/models/meshopt/omnis.glb', label: 'OMNIS KEYBOARD', fit: 1.35, lookUp: -KEYBOARD_LOOK_DOWN, clearSidebars: true,
        spec: ['2026', '37 KEYS', '50 DEG TENT', '55MM TRACKBALL'],
    },
    {
        path: '/models/meshopt/gbc.glb', label: 'GAME BOY COLOR', fit: 1.35,
        spec: ['1998', 'SHARP SM83 8.4MHz', '160x144 TFT', '56 COLORS'],
    },
    {
        path: '/models/meshopt/gbasp.glb', label: 'GAME BOY ADVANCE SP', fit: 1.4, lookUp: CLAMSHELL_LOOK_UP, sink: 0.076,
        spec: ['2003', 'ARM7TDMI 16.78MHz', '240x160 TFT', 'CLAMSHELL'],
    },
    {
        path: '/models/meshopt/ds.glb', label: 'NINTENDO DS', fit: 1.34, lookUp: CLAMSHELL_LOOK_UP, sink: 0.098,
        spec: ['2004', 'ARM9 67MHz', 'DUAL 256x192 TFT', 'TOUCHSCREEN'],
    },
    {
        path: '/models/meshopt/dsi.glb', label: 'NINTENDO DSi', fit: 1.25, lookUp: CLAMSHELL_LOOK_UP, sink: 0.098,
        spec: ['2008', 'ARM9 134MHz', 'DUAL 256x192 TFT', '2 CAMERAS'],
    },
    {
        path: '/models/meshopt/3ds.glb', label: 'NINTENDO 3DS', fit: 1.22, lookUp: CLAMSHELL_LOOK_UP, sink: 0.098,
        spec: ['2011', 'DUAL ARM11 268MHz', '800x240 3D', 'CIRCLE PAD'],
    },
    {
        path: '/models/meshopt/psp.glb', label: 'PSP', fit: 1.45,
        spec: ['2004', 'MIPS R4000 333MHz', '480x272 TFT', 'UMD DRIVE'],
    },
];
