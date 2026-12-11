import { expect, test } from 'bun:test';
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { addModelOutlines } from './model-outlines';
import { CAMERA, FLOAT, turnProfile, turnReach } from './view';

test('batches sibling outlines with identical transforms and retains indexed topology and endpoints', () => {
    const root = new THREE.Group();
    root.position.set(2, 3, 5);
    root.scale.setScalar(1.35);
    root.rotation.y = -0.3;
    const group = new THREE.Group();
    group.rotation.x = 0.4;
    root.add(group);
    const position = new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3);
    const meshes = [[0, 1, 2], [0, 2, 3], [0, 1, 2]].map(indices => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', position);
        geometry.setIndex(indices);
        return new THREE.Mesh(geometry);
    });
    group.add(...meshes);
    meshes[2]!.position.x = 3;
    root.updateMatrixWorld(true);
    const expected = meshes.flatMap(mesh => {
        const edges = new THREE.EdgesGeometry(mesh.geometry, 8).getAttribute('position');
        return Array.from({ length: edges.count }, (_, i) =>
            new THREE.Vector3().fromBufferAttribute(edges, i).applyMatrix4(mesh.matrixWorld).toArray());
    });

    addModelOutlines(root, new LineMaterial());
    root.updateMatrixWorld(true);
    const lines = group.children.filter(child => child instanceof LineSegments2);
    expect(lines).toHaveLength(2);
    const actual = lines.flatMap(line => {
        const { instanceStart, instanceEnd, instanceDistanceStart } = line.geometry.attributes;
        expect(instanceDistanceStart).toBeUndefined();
        return Array.from({ length: instanceStart!.count }, (_, i) => [instanceStart!, instanceEnd!].map(attribute =>
            new THREE.Vector3().fromBufferAttribute(attribute, i).applyMatrix4(line.matrixWorld).toArray())).flat();
    });
    expect(actual).toEqual(expected);
});

test('keeping the largest swept radius at each Float32 height preserves both camera reaches', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
        0.2, -0.2, 0.1, 0.3, -0.2, 0.4, 0, 0.12, 0, 0.4, 0.12, -0.1, 0.3, 0.5, 0.1,
    ], 3));
    const root = new THREE.Mesh(geometry);
    const def = { path: '', label: '', spec: ['', '', '', ''], lookUp: -0.23, sink: 0.1 } as const;
    const p = geometry.getAttribute('position');
    const full = Float32Array.from(Array.from({ length: p.count }, (_, i) =>
        [Math.hypot(p.getX(i), p.getZ(i)), p.getY(i) + FLOAT.height - def.sink]).flat());
    const profile = turnProfile(root, def);
    expect(profile.length).toBe(6);
    for (const view of Object.values(CAMERA)) {
        expect(turnReach(profile, def, view.position)).toEqual(turnReach(full, def, view.position));
    }
});
