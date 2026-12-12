import { expect, test } from 'bun:test';
import { MODELS } from './models';

test('the original work on display is OMNIS KEYBOARD', () => {
    expect(MODELS.map(({ label, kind, path }) => ({ label, kind, path }))).toEqual([
        { label: 'OMNIS', kind: 'SPLIT KEYBOARD', path: '/models/meshopt/omnis.glb' },
    ]);
    // 27 degrees down, plus the camera's own 6 degrees, matches the design view.
    expect(MODELS[0]!.lookUp! * 180 / Math.PI).toBeCloseTo(-27, 10);
});

test('each model has a year and three items that fit the spec window', () => {
    expect(MODELS[0]!.spec.join(' · ')).toBe('2026 · 37 KEYS · 50 DEG TENT · 55MM TRACKBALL');
    for (const { spec } of MODELS) {
        expect(spec).toHaveLength(4);
        expect(spec[0]).toMatch(/^(19|20)\d\d$/);
        expect(spec.join(' · ').length).toBeLessThanOrEqual(50);
        for (const item of spec) {
            expect(item).toMatch(/^[0-9A-Z .]+$/);
            expect(item.length).toBeLessThanOrEqual(18);
        }
    }
});
