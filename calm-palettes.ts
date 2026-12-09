// ─────────────────────────────────────────────────────────────────────────────
// The colours of the wash behind each 3D model on the top page (calm.ts draws it).
// The palettes are the eight of the blog's eyecatches; each model has one of its
// own and a fixed seed, so a model always comes with the same picture.
// To add a model: give it a palette no other model has (two are free) and a seed.
// A model without an entry is shown without a wash.
// ─────────────────────────────────────────────────────────────────────────────

import type { CalmPalette } from './calm';

export const CALM_PALETTES = {
    /** Sage green, ochre, terracotta */
    sage: { ramp: ['#f2f3ef', '#e2e7dc', '#c9d3c1', '#a3b39c', '#738a74', '#4a5f4e'], accents: ['#d9824f', '#e2b04a'] },
    /** Blue-green, mustard, coral */
    teal: { ramp: ['#eff4f3', '#dce8e6', '#bcd3d0', '#8fb3af', '#5d8a87', '#3a625f'], accents: ['#d9734e', '#e6b54a'] },
    /** Sand, slate blue, vermilion */
    sand: { ramp: ['#f5f2ec', '#ece4d6', '#dccdb4', '#c2ab86', '#977f5f', '#625340'], accents: ['#c8553d', '#4f6d8f'] },
    /** Pale violet to indigo, ochre, coral */
    dusk: { ramp: ['#f3f2f6', '#e3e1ec', '#c9c5da', '#a59fc0', '#776f99', '#4b4570'], accents: ['#d8735a', '#e2a54b'] },
    /** Clay, deep green, ochre */
    clay: { ramp: ['#f6f0ec', '#efdfd6', '#e0c2b2', '#c99a83', '#a06b57', '#6e463a'], accents: ['#5e7f6e', '#e2b04a'] },
    /** Dusty pink, ochre, blue-green */
    rose: { ramp: ['#f6f1f1', '#eee0e1', '#ddc4c8', '#c19da6', '#91707f', '#604a5c'], accents: ['#5f8fa0', '#e0a43a'] },
    /** Blue-grey, orange, red */
    slate: { ramp: ['#f2f3f5', '#e1e6ed', '#c7d0dd', '#a0aec3', '#6e809f', '#46587a'], accents: ['#d4553f', '#e0913a'] },
    /** Ink grey, yellow, the blue of the site */
    ink: { ramp: ['#f3f3f2', '#e2e2e0', '#c8c8c5', '#9e9e9a', '#6a6a67', '#3f3f3d'], accents: ['#3b82f6', '#e8c547'] },
} as const satisfies Record<string, CalmPalette>;

export type CalmPaletteName = keyof typeof CALM_PALETTES;

/** The wash of a model: which palette, and the seed its shape and grain come from */
export interface ModelCalm {
    palette: CalmPaletteName;
    seed: string;
}

/**
 * By the model's path (models.ts). The models are see-through greys, so any hue sits behind
 * them; the hues alternate cool and warm in the order of the rotation, and the first one,
 * shown on load, is the sage of the eyecatch the palettes started from. Slate and ink, the
 * blue-greys the page already is, are the two left free.
 */
export const MODEL_CALM: Readonly<Record<string, ModelCalm>> = {
    '/models/meshopt/gbc.glb': { palette: 'sage', seed: 'gbc' },
    '/models/meshopt/gbasp.glb': { palette: 'clay', seed: 'gbasp-2' },
    '/models/meshopt/ds.glb': { palette: 'dusk', seed: 'ds-3' },
    '/models/meshopt/dsi.glb': { palette: 'sand', seed: 'dsi-4' },
    '/models/meshopt/3ds.glb': { palette: 'teal', seed: '3ds' },
    '/models/meshopt/psp.glb': { palette: 'rose', seed: 'psp-5' },
};
