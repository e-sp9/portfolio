# Model compression

The generator (`scripts/generate-omnis.ts`) uses `exportGLB` in `scripts/model-geometry.ts`. The exporter
encodes buffer views with required `EXT_meshopt_compression`. Float attributes
are kept at their original precision: there is no quantization, simplification,
mesh merging, or material deduplication. Parts with identical vertex data share
one accessor: the keyboard's keycaps are one shape per size, placed by their
nodes. Mesh/node names and material
`extras.role` remain available to the runtime's material assignment. The asset's
`copyright` names the design's version and license (`Omnis keyboard A-5.5.2-35deg by Ryota
Katada (github.com/e-sp9/omnis-keyboard), CC BY-NC-SA 4.0`).

The viewer loads compressed assets from `/models/meshopt/`, the only models
served. The six handheld consoles shown before the page kept to my own designs
(Issue #170) are gone, compressed files and the uncompressed ones kept for tabs
opened before the decoder shipped alike. The Omnis keyboard joined after the
decoder shipped, so it never had an uncompressed file.

To regenerate the compressed file, run the procedural generator.

```sh
bun install --frozen-lockfile
bun scripts/generate-omnis.ts
bun test
```

The encoder and glTF extension library are development dependencies only.
`model-scene.ts`, shared by the top page (`main.ts`) and `/omnis` (`omnis-view.ts`),
registers Three.js's bundled `MeshoptDecoder` with `GLTFLoader`;
no separate decoder download or CDN is needed. The tests that parse models
register the same decoder. `model-compression.test.ts` checks the compression
requirement, named meshes, material roles, the missing-decoder error, and that
`public/models/` holds only the compressed files listed in `models.ts`.

Compression does not reduce the models' decoded geometry or rendering cost.
It reduces transferred bytes even when the asset server does not apply HTTP
compression to `model/gltf-binary` responses.
