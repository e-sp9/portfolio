import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { applyMaterialTheme, assignMaterials, roleOf } from './model-materials';

/** A unit-cube mesh scaled to `size`, whose material names `role` */
function part(name: string, size: number, role?: string) {
    const material = new THREE.MeshStandardMaterial();
    if (role) material.userData.role = role;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), material);
    mesh.name = name;
    return mesh;
}

describe('assignMaterials', () => {
    test('a part with a role gets that role, shared by every part with it', () => {
        const model = new THREE.Group().add(part('a', 1, 'button'), part('b', 2, 'button'), part('c', 3, 'shell'));
        const set = assignMaterials(model);
        const [a, b, c] = model.children as THREE.Mesh[];
        expect(a!.material).toBe(set.roles.get('button')!);
        expect(b!.material).toBe(a!.material);
        expect(c!.material).toBe(set.roles.get('shell')!);
        expect([...set.roles.keys()].sort()).toEqual(['button', 'shell']);
    });

    test('parts without a role fall back: "screen" by name, the rest by volume in thirds', () => {
        const model = new THREE.Group().add(
            part('Screen', 0.5), part('xs', 1), part('s', 2), part('m', 3), part('l', 4), part('xl', 5), part('lens', 6, 'lens'),
        );
        const set = assignMaterials(model);
        const mat = (name: string) => (model.getObjectByName(name) as THREE.Mesh).material;
        expect(mat('Screen')).toBe(set.screen);
        expect(mat('lens')).toBe(set.roles.get('lens')!);
        // 5 parts: ceil(5/3) = 2 largest, then up to ceil(10/3) = 4, then the rest
        expect(['xl', 'l', 'm', 's', 'xs'].map(mat)).toEqual([set.tiers[0], set.tiers[0], set.tiers[1], set.tiers[1], set.tiers[2]]);
    });

    test('an unknown role is ignored', () => {
        expect(roleOf(part('x', 1, 'chrome'))).toBeUndefined();
        expect(roleOf(part('x', 1))).toBeUndefined();
    });

    test('fallback materials keep their theme values', () => {
        const set = assignMaterials(new THREE.Group());
        applyMaterialTheme(set, false);
        expect(set.tiers.map((m) => m.opacity)).toEqual([0.03, 0.30, 0.42]);
        expect(set.screen.emissiveIntensity).toBe(0.15);
        applyMaterialTheme(set, true);
        expect(set.tiers.map((m) => m.opacity)).toEqual([0.08, 0.50, 0.60]);
        expect(set.screen.emissiveIntensity).toBe(0.4);
    });
});
