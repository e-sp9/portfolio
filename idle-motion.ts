import { Vector3 } from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export const ORBIT_RETENTION_PER_MS = { desktop: 0.996, mobile: 0.998 };

/** Configures the home orbit (Y-up, no pan or zoom) for updates on the render clock. */
export function configureOrbitMotion(
    controls: OrbitControls,
    autoRotate: () => boolean,
    mobile: () => boolean,
) {
    const orbit = controls as OrbitControls & {
        state: number;
        _getAutoRotationAngle(delta: number): number;
    };
    const update = controls.update.bind(controls);
    const yAxis = new Vector3(0, 1, 0);
    controls.enableDamping = true;
    controls.autoRotate = false;
    controls.update = (delta = null) => {
        // r182's pointer handlers queue angles in _sphericalDelta, then call update()
        // without a time step. Leave those angles for the next animation frame.
        if (delta === null) return false;

        // Apply the idle rotation directly so the manual damping never retains it.
        if (autoRotate() && orbit.state === -1) {
            controls.object.position.sub(controls.target)
                .applyAxisAngle(yAxis, -orbit._getAutoRotationAngle(delta))
                .add(controls.target);
        }
        // OrbitControls applies this fraction of the remaining angle and retains
        // the rest. Both the applied angle and the remaining speed compose in time.
        const retention = mobile() ? ORBIT_RETENTION_PER_MS.mobile : ORBIT_RETENTION_PER_MS.desktop;
        controls.dampingFactor = -Math.expm1(Math.log(retention) * delta * 1000);
        return update(delta);
    };
}

export function idleMotion(reducedMotion: boolean, elapsedTime: number) {
    return {
        autoRotate: !reducedMotion,
        floatTime: reducedMotion ? 0 : elapsedTime,
    };
}
