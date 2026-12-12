import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { addModelOutlines } from './model-outlines';
import { applyMaterialTheme, assignMaterials, type ModelMaterials } from './model-materials';
import type { ModelDef } from './models';
import { placeModel, turnProfile } from './view';

// ─────────────────────────────────────────────────────────────────────────────
// The 3D view's renderer, light and models, shared by the top page (main.ts) and
// /omnis (omnis-view.ts). Both load the same .glb (models.ts) and show it with
// the same studio light, outlines and finish; the build puts this module and
// three.js in one chunk for both pages.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_PIXEL_RATIO = 2;

export interface StageLights {
    ambient: THREE.AmbientLight;
    key: THREE.DirectionalLight;
    fill: THREE.DirectionalLight;
}

export interface Stage {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    lights: StageLights;
}

/**
 * Bakes a window high on the left and narrow rim lights once, leaving the floor
 * dark in the trackball. No panels in the live scene.
 */
function bakeStudio(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const studio = new THREE.Scene();
    const panel = new THREE.PlaneGeometry();
    const white = new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(10) });
    const addPanel = (x: number, y: number, z: number, width: number, height: number) => {
        const light = new THREE.Mesh(panel, white);
        light.position.set(x, y, z);
        light.scale.set(width, height, 1);
        light.lookAt(0, 0, 0);
        studio.add(light);
    };
    addPanel(-6, 6, 2, 5, 4);
    addPanel(6, 3, -2, 1.5, 7);
    addPanel(0, 7, -5, 10, 1.5);
    addPanel(-4, 0, -6, 1.5, 8);
    try {
        const target = pmrem.fromScene(studio, 0, 0.1, 100, { size: 128 });
        scene.environment = target.texture;
        return target;
    } finally {
        panel.dispose();
        white.dispose();
        pmrem.dispose();
    }
}

/**
 * The renderer on `canvas`, a scene lit by the baked studio, and three lights.
 * Throws where WebGL is unavailable. The studio is baked again when a lost
 * context comes back; `onRestored` runs after that, to draw again.
 */
export function createStage(canvas: HTMLCanvasElement, onRestored: () => void): Stage {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    let studio: THREE.WebGLRenderTarget | null = bakeStudio(renderer, scene);
    canvas.addEventListener('webglcontextlost', () => {
        scene.environment = null;
        studio?.dispose();
        studio = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
        studio = bakeStudio(renderer, scene);
        onRestored();
    });

    const ambient = new THREE.AmbientLight(0xffffff);
    scene.add(ambient);
    const key = new THREE.DirectionalLight(0xffffff);
    key.position.set(-4, 8, -1);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff);
    fill.position.set(5, 4, -3);
    scene.add(fill);
    return { renderer, scene, lights: { ambient, key, fill } };
}

/** The lights for the light or the dark theme */
export function lightStage({ ambient, key, fill }: StageLights, isDarkMode: boolean) {
    ambient.intensity = isDarkMode ? 0.65 : 0.5;
    key.intensity = isDarkMode ? 5.8 : 4.5;
    fill.intensity = isDarkMode ? 1.45 : 1.1;
}

/**
 * The browser handles vertical scrolling and pinch-to-zoom over the canvas. A
 * horizontal touch drag turns the model without tilting it; the mouse can still
 * turn and tilt.
 */
export function shareTouches(controls: OrbitControls, canvas: HTMLCanvasElement) {
    const orbitControls = controls as OrbitControls & {
        state: number;
        _rotateUp(angle: number): void;
    };
    canvas.style.touchAction = 'pan-y pinch-zoom';
    // Two fingers leave the model alone. With zoom and pan off, the controls would
    // otherwise keep turning with the first finger, and swing the model to the
    // fingers' midpoint as a pinch starts.
    controls.touches.TWO = null;
    const rotateUp = orbitControls._rotateUp.bind(controls);
    orbitControls._rotateUp = (angle) => {
        // The controls' states from TOUCH_ROTATE (3) on are touches
        if (orbitControls.state < 3) rotateUp(angle);
    };
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODELS
// ═══════════════════════════════════════════════════════════════════════════════

export const modelLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

/** A loaded model, placed on the turntable and dressed for the view */
export interface PreparedModel {
    def: ModelDef;
    root: THREE.Object3D;
    scale: number;
    edgeMaterial: LineMaterial;
    materials: ModelMaterials;
    /** Its widest swept radius at each height (view.ts turnProfile) */
    profile: Float32Array;
}

/**
 * OMNIS has two bases mirrored about x = 0. Draw both patches on one plane,
 * visible only from above. The plane lies in the bases' undersides: drawn
 * behind them (polygonOffset), so they do not flicker where they overlap it.
 */
function addContactShadow(root: THREE.Object3D) {
    const base = root.getObjectByName('base_r');
    if (!(base instanceof THREE.Mesh) || !base.geometry.boundingBox) return;
    const { min, max } = base.geometry.boundingBox;
    const plane = new THREE.PlaneGeometry(max.x * 2.03, (max.z - min.z) * 1.27);
    const shadow = new THREE.Mesh(plane, new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        vertexShader: `
            varying vec2 foot;
            void main() {
                foot = uv * 2.0 - 1.0;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }`,
        fragmentShader: `
            varying vec2 foot;
            void main() {
                vec2 p = vec2(abs(foot.x) * 2.0 - 1.0, foot.y);
                // The front inside corners of the two bases are cut away.
                float corner = max(0.0, -p.x - p.y - 0.55);
                float fade = smoothstep(0.0, 1.0, dot(p * p, p * p) + corner * corner);
                gl_FragColor = vec4(0.0, 0.0, 0.0, 0.38 * (1.0 - fade));
            }`,
    }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = min.y;
    shadow.renderOrder = -1;
    // The bounds are local to base_r. Inherit its transform and its ancestors'.
    base.add(shadow);
}

export function prepareModel(root: THREE.Object3D, def: ModelDef): PreparedModel {
    const scale = placeModel(root, def);
    root.scale.setScalar(scale);
    const profile = turnProfile(root, def);
    const edgeMaterial = new LineMaterial({
        linewidth: 0.8,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        worldUnits: false,
    });
    const materials = assignMaterials(root);
    addModelOutlines(root, edgeMaterial);
    addContactShadow(root);
    return { def, root, scale, edgeMaterial, materials, profile };
}

/** The outlines and the finish for the light or the dark theme */
export function themeModel({ edgeMaterial, materials }: PreparedModel, isDarkMode: boolean) {
    edgeMaterial.color.set(isDarkMode ? 0xffffff : 0x111111);
    edgeMaterial.opacity = isDarkMode ? 0.42 : 0.25;
    applyMaterialTheme(materials, isDarkMode);
}
