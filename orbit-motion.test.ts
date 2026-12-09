import { expect, test } from 'bun:test';
import { PerspectiveCamera, type Spherical } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { configureOrbitMotion } from './idle-motion';

function motion(hz: number, mobile: boolean, autoRotate: boolean, dragAngle: number) {
    const camera = new PerspectiveCamera();
    camera.position.set(0, 0, 5);
    const controls = new OrbitControls(camera);
    controls.autoRotateSpeed = 0.5;
    configureOrbitMotion(controls, () => autoRotate, () => mobile);
    const drag = (controls as OrbitControls & { _sphericalDelta: Spherical })._sphericalDelta;
    drag.theta = dragAngle;
    expect(controls.update()).toBe(false);
    expect(drag.theta).toBe(dragAngle);
    for (let frame = 0; frame < hz; frame++) controls.update(1 / hz);
    return { remaining: drag.theta, angle: controls.getAzimuthalAngle() };
}

for (const mobile of [false, true]) {
    test(`one second of drag inertia matches at 60Hz and 120Hz (${mobile ? 'coarse' : 'fine'} pointer)`, () => {
        const at60 = motion(60, mobile, false, 1);
        const at120 = motion(120, mobile, false, 1);
        const expected = (mobile ? 0.998 : 0.996) ** 1000;
        expect(at60.remaining).toBeCloseTo(expected, 12);
        expect(at60.angle).toBeCloseTo(1 - expected, 12);
        expect(at120.remaining).toBeCloseTo(at60.remaining, 12);
        expect(at120.angle).toBeCloseTo(at60.angle, 12);
    });
}

test('idle rotation turns exactly 3° per second at either rate and leaves no drag momentum', () => {
    for (const hz of [60, 120]) {
        for (const mobile of [false, true]) {
            const idle = motion(hz, mobile, true, 0);
            expect(idle.angle).toBeCloseTo(-Math.PI / 60, 12);
            expect(idle.remaining).toBe(0);
            const still = motion(hz, mobile, false, 0);
            expect(still.angle).toBe(0);
            const manual = motion(hz, mobile, false, 1);
            const mixed = motion(hz, mobile, true, 1);
            expect(mixed.angle - idle.angle).toBeCloseTo(manual.angle, 12);
            expect(mixed.remaining).toBeCloseTo(manual.remaining, 12);
        }
    }
});
