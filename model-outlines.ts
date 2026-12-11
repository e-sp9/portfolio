import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

type Position = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
type Index = THREE.BufferGeometry['index'];

function sameTriangles(a: Index, b: Index) {
    if (a === b) return true;
    if (!a || !b || a.count !== b.count) return false;
    for (let i = 0; i < a.count; i++) {
        if (a.getX(i) !== b.getX(i)) return false;
    }
    return true;
}

/** Keep each line's original model-view transform, including its GPU rounding. */
export function addModelOutlines(root: THREE.Object3D, material: LineMaterial) {
    const cache = new Map<Position, { index: Index; positions: Float32Array }[]>();
    const batches = new Map<THREE.Object3D, Map<string, { mesh: THREE.Mesh; parts: Float32Array[] }>>();
    root.traverse(node => {
        if (!(node instanceof THREE.Mesh) || !node.parent) return;
        const geometry: THREE.BufferGeometry = node.geometry;
        const position = geometry.getAttribute('position');
        // Separate glTF primitives can share a position accessor but have
        // different indices. Reuse an outline only for the same triangles.
        const entries = cache.get(position) ?? [];
        let entry = entries.find(other => sameTriangles(geometry.index, other.index));
        if (!entry) {
            const edges = new THREE.EdgesGeometry(geometry, 8);
            entry = { index: geometry.index, positions: edges.getAttribute('position').array as Float32Array };
            entries.push(entry);
            cache.set(position, entries);
            edges.dispose();
        }

        if (node.matrixAutoUpdate) node.updateMatrix();
        const key = node.matrix.elements.join(',');
        let siblings = batches.get(node.parent);
        if (!siblings) batches.set(node.parent, siblings = new Map());
        const batch = siblings.get(key);
        if (batch) batch.parts.push(entry.positions);
        else siblings.set(key, { mesh: node, parts: [entry.positions] });
    });
    for (const [parent, siblings] of batches) {
        for (const { mesh, parts } of siblings.values()) {
            const positions = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
            let offset = 0;
            for (const part of parts) {
                positions.set(part, offset);
                offset += part.length;
            }
            const line = new LineSegments2(new LineSegmentsGeometry().setPositions(positions), material);
            line.matrix.copy(mesh.matrix);
            line.matrixAutoUpdate = false;
            line.renderOrder = 3;
            parent.add(line);
        }
    }
}
