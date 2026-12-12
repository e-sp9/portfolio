import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { addModelOutlines } from './model-outlines';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { MODELS, type ModelDef } from './models';
import { initThemeController } from './theme-controller';
import { applyMaterialTheme, assignMaterials, type ModelMaterials } from './model-materials';
import { CAMERA, LOW_HEIGHT, MOBILE_BP, POLAR, SPEC_GAP, fitToRoom, floatHeight, frameView, placeModel, sidebarZoom, turnProfile, turnReach, type ModelReach, type Room } from './view';
import { configureOrbitMotion, idleMotion } from './idle-motion';
import { MODEL_ENTER_SCALE, modelTransitionProgress } from './model-transition';
import { createRenderLoop } from './render-loop';
import { attachMarquee } from './marquee';
import './theme-switch';
import { hideInitialLoader } from './loader';

const MAX_PIXEL_RATIO = 2;

// ═══════════════════════════════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════════════════════════════

let scene: THREE.Scene;
let camera: THREE.PerspectiveCamera;
let renderer: THREE.WebGLRenderer;
let environmentTarget: THREE.WebGLRenderTarget | null = null;
let controls: OrbitControls;
let ambientLight: THREE.AmbientLight | null = null;
let keyLight: THREE.DirectionalLight | null = null;
let fillLight: THREE.DirectionalLight | null = null;

interface CachedModel {
    def: ModelDef;
    root: THREE.Object3D;
    scale: number;
    edgeMaterial: LineMaterial;
    materials: ModelMaterials;
    profile: Float32Array;
    reaches: Map<(typeof CAMERA)[keyof typeof CAMERA], ModelReach>;
}

interface ViewOffset {
    y: number;
    width: number;
    height: number;
}

interface ViewFraming {
    zoom: number;
    offset: ViewOffset | null;
    /**
     * The most the camera may zoom on the shown model, through its entrance
     * too: on desktop, as far as the sidebars let a model with clearSidebars be
     */
    limit?: number;
}

interface ModelTransition {
    start: number | null;
    fromLookUp: number;
    framing: {
        fromZoom: number;
        fromOffsetY: number;
        targetZoom: number;
        targetOffset: ViewOffset;
    } | null;
}

const modelCache = new Map<ModelDef, CachedModel>();
const pendingModels = new Map<ModelDef, Promise<CachedModel>>();
let shown: CachedModel | null = null;
let shownIndex = 0;
let selectedIndex = 0;
let requestId = 0;
let isLoadingModel = false;
let modelLoadError: 'load' | 'unavailable' | null = null;
let transition: ModelTransition | null = null;
// The model's angle goes on top of the user's own orbit within the polar limits.
let lookUp = 0;
let applied = 0;

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarsePointerQuery = window.matchMedia('(pointer: coarse)');
let reducedMotion = reducedMotionQuery.matches;
let renderDirty = true;
const renderedCamera = new THREE.Matrix4();
const renderedModel = new THREE.Matrix4();
reducedMotionQuery.addEventListener('change', (event) => {
    reducedMotion = event.matches;
    if (reducedMotion) settleTransition();
    renderDirty = true;
});

// ═══════════════════════════════════════════════════════════════════════════════
// SCENE SETUP
// ═══════════════════════════════════════════════════════════════════════════════

function createEnvironment() {
    const pmrem = new THREE.PMREMGenerator(renderer);
    // Bake a window high on the left and narrow rim lights once, leaving
    // the floor dark in the trackball. No panels in the live scene.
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
        environmentTarget = pmrem.fromScene(studio, 0, 0.1, 100, { size: 128 });
        scene.environment = environmentTarget.texture;
    } finally {
        panel.dispose();
        white.dispose();
        pmrem.dispose();
    }
}

function initThree() {
    const canvas = document.getElementById('three-canvas') as HTMLCanvasElement;

    // Renderer
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Scene & Environment
    scene = new THREE.Scene();
    createEnvironment();
    canvas.addEventListener('webglcontextlost', () => {
        scene.environment = null;
        environmentTarget?.dispose();
        environmentTarget = null;
    });
    canvas.addEventListener('webglcontextrestored', () => {
        createEnvironment();
        renderDirty = true;
    });

    // Camera
    camera = new THREE.PerspectiveCamera(CAMERA.desktop.fov, 1, 0.1, 100);
    camera.position.set(...CAMERA.desktop.position);

    // Controls
    controls = new OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.enableZoom = false;
    controls.autoRotateSpeed = 0.5;
    controls.minPolarAngle = POLAR.min;
    controls.maxPolarAngle = POLAR.max;
    configureOrbitMotion(controls, () => !reducedMotion, () => coarsePointerQuery.matches);

    const orbitControls = controls as OrbitControls & {
        state: number;
        _rotateUp(angle: number): void;
    };
    // The browser handles vertical scrolling and pinch-to-zoom. A horizontal touch
    // drag turns the model without tilting it; the mouse can still turn and tilt.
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

    // Lighting
    ambientLight = new THREE.AmbientLight(0xffffff);
    scene.add(ambientLight);

    keyLight = new THREE.DirectionalLight(0xffffff);
    keyLight.position.set(-4, 8, -1);
    scene.add(keyLight);

    fillLight = new THREE.DirectionalLight(0xffffff);
    fillLight.position.set(5, 4, -3);
    scene.add(fillLight);

    handleResize();
    window.addEventListener('resize', handleResize);
    // The canvas also changes size without the window, as when a scrollbar comes or goes.
    // The spec window too, with reduced motion, and where it stands in the frame the models keep clear of it.
    const resized = new ResizeObserver(handleResize);
    resized.observe(canvas);
    resized.observe(modelSpec);

    // Apply theme to Three.js objects (lighting)
    applyTheme();
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODEL LOADING
// ═══════════════════════════════════════════════════════════════════════════════

const modelLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

/** OMNIS has two bases mirrored about x = 0. Draw both patches on one
 * plane, visible only from above. */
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

function prepareModel(root: THREE.Object3D, def: ModelDef): CachedModel {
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
    return { def, root, scale, edgeMaterial, materials, profile, reaches: new Map() };
}

function getModel(def: ModelDef, onProgress?: (event: ProgressEvent) => void) {
    let pending = pendingModels.get(def);
    if (!pending) {
        pending = modelLoader.loadAsync(def.path, onProgress)
            .then(gltf => {
                const entry = prepareModel(gltf.scene, def);
                modelCache.set(def, entry);
                return entry;
            })
            .finally(() => pendingModels.delete(def));
        pendingModels.set(def, pending);
    }
    return pending;
}

function showModel(next: CachedModel) {
    if (next === shown) return;
    const first = shown === null;
    shown?.root.removeFromParent();
    shown = next;
    next.root.scale.setScalar(next.scale * MODEL_ENTER_SCALE);
    scene.add(next.root);
    const target = measureFraming();
    let framing: ModelTransition['framing'] = null;
    if (target) {
        if (first || reducedMotion || !target.offset) {
            applyFraming(target.zoom, target.offset);
        } else {
            framing = {
                // A model kept clear of the sidebars comes in no larger than they let it be,
                // from its first frame: the last model's zoom may be larger than its own
                fromZoom: Math.min(camera.zoom, target.limit ?? Infinity),
                fromOffsetY: camera.view?.enabled ? camera.view.offsetY : 0,
                targetZoom: target.zoom,
                targetOffset: target.offset,
            };
        }
    }
    transition = { start: null, fromLookUp: lookUp, framing };
    if (reducedMotion) settleTransition();
    applyTheme();
}

// Use the actual screen programs (including transparent back/front passes) and
// upload the buffers before the first entrance. A one-pixel scissor leaves the
// canvas clear while the GPU processes the draw.
async function warmFirstModel(root: THREE.Object3D, id: number) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (gl.isContextLost()) return;
    scene.add(root);
    renderer.setScissor(0, 0, 1, 1);
    renderer.setScissorTest(true);
    try {
        renderer.render(scene, camera);
    } finally {
        renderer.setScissorTest(false);
        root.removeFromParent();
    }

    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return;
    gl.flush();
    try {
        while (id === requestId && gl.isSync(fence) && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
            await new Promise(resolve => setTimeout(resolve, 16));
        }
    } finally {
        if (gl.isSync(fence)) gl.deleteSync(fence);
    }
}

async function selectModel(index: number, initial = false) {
    const id = ++requestId;
    selectedIndex = index;
    updateSpec();
    const def = MODELS[index]!;
    const cached = modelCache.get(def);
    if (!cached) {
        isLoadingModel = true;
        updateModelHud();
    }

    const fill = initial ? document.querySelector<HTMLElement>('.loader-fill') : null;
    try {
        const next = cached ?? await getModel(def, event => {
            if (id === requestId && fill && event.total > 0) {
                fill.style.width = (event.loaded / event.total * 100) + '%';
            }
        });
        if (id !== requestId) return;
        if (!shown && !reducedMotion) {
            await warmFirstModel(next.root, id);
            if (id !== requestId) return;
        }
        shownIndex = index;
        showModel(next);
        modelLoadError = null;
        hideInitialLoader(fill, document.getElementById('loader'));
    } catch (error) {
        if (id !== requestId) return;
        console.error('Model load error:', error);
        selectedIndex = shownIndex;
        if (!shown) {
            modelLoadError = 'load';
            hideStartupLoader();
        }
    }
    isLoadingModel = false;
    updateModelHud();
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODEL SELECTOR
// ═══════════════════════════════════════════════════════════════════════════════

const modelLabel = document.getElementById('model-label')!;
const modelCount = document.getElementById('model-count')!;
const modelPrev = document.getElementById('model-prev')!;
const modelNext = document.getElementById('model-next')!;
const modelRetry = document.getElementById('model-retry')!;

function hideStartupLoader() {
    document.getElementById('loader')?.classList.add('hidden');
}

function updateModelHud() {
    const restoreFocus = !modelLoadError && document.activeElement === modelRetry;
    modelLabel.textContent = isLoadingModel ? 'LOADING...'
        : modelLoadError === 'load' ? 'MODEL LOAD FAILED'
        : modelLoadError === 'unavailable' ? '3D VIEW UNAVAILABLE'
        : MODELS[shownIndex]!.label;
    modelLabel.classList.toggle('loading', isLoadingModel);
    modelCount.textContent = `${shownIndex + 1}/${MODELS.length}`;
    // The arrows and the count only with another model to switch to (index.html starts them hidden)
    modelCount.hidden = modelPrev.hidden = modelNext.hidden = MODELS.length < 2 || modelLoadError !== null;
    modelRetry.hidden = modelLoadError !== 'load';
    modelRetry.setAttribute('aria-disabled', String(isLoadingModel));
    // RETRY goes once the model is back: the focus moves on to the next arrow, or without
    // the arrows to the label, which now names the model
    if (restoreFocus) (modelNext.hidden ? modelLabel : modelNext).focus({ preventScroll: true });
    updateSpec();
}

// ═══════════════════════════════════════════════════════════════════════════════
// SPEC WINDOW
// ═══════════════════════════════════════════════════════════════════════════════

// The selected model's year and hardware on one line (models.ts), moved as a marquee
// where it does not fit (marquee.ts). Not a live region: the selector's label already
// says which model is shown, and the line is there to read, not to be announced.
const modelSpec = document.getElementById('model-spec')!;
const specText = modelSpec.querySelector<HTMLElement>('.spec-text')!;
const specMarquee = attachMarquee(modelSpec, modelSpec.querySelector<HTMLElement>('.spec-window')!, specText, reducedMotionQuery);
let specIndex = -1;
// Laid out from here on: without scripts it is not shown at all. Kept in the layout while
// out of use (.off), so the framing (room, measureFraming) does not move when it shows.
modelSpec.hidden = false;

/**
 * Shows the selected model's spec, at once when the selection changes, even
 * while that model loads; none on the first load, and none without a model to
 * show (the load failed, or no 3D). A failed switch goes back to the shown one.
 */
function updateSpec() {
    const on = shown !== null && !modelLoadError;
    modelSpec.classList.toggle('off', !on);
    if (!on) {
        specMarquee.hold('off');
        return;
    }
    if (selectedIndex !== specIndex) {
        specIndex = selectedIndex;
        // Items kept whole, the dots between them left out of the reading; where the line
        // wraps (reduced motion on mobile), a dot stays at the end of the line before it
        specText.replaceChildren(...MODELS[specIndex]!.spec.flatMap((text, i) => {
            const item = document.createElement('span');
            item.className = 'spec-item';
            item.textContent = text;
            if (!i) return [item];
            const dot = document.createElement('span');
            dot.setAttribute('aria-hidden', 'true');
            dot.textContent = '\u00b7';
            return ['\u00a0', dot, ' ', item];
        }));
        specMarquee.restart();
    }
    specMarquee.release('off');
}

function switchModel(dir: 1 | -1) {
    if (MODELS.length < 2 || modelLoadError) return;
    const nextIndex = (selectedIndex + dir + MODELS.length) % MODELS.length;
    void selectModel(nextIndex);
}

modelPrev.addEventListener('click', () => switchModel(-1));
modelNext.addEventListener('click', () => switchModel(1));
modelRetry.addEventListener('click', () => {
    if (modelLoadError === 'load' && !isLoadingModel) void selectModel(shownIndex);
});

// ═══════════════════════════════════════════════════════════════════════════════
// RESIZE
// ═══════════════════════════════════════════════════════════════════════════════

let viewportWidth = 0;

function handleResize() {
    renderDirty = true;
    const w = window.innerWidth;
    // Drawn at the size the canvas is shown at: on mobile 70svh or 60vh, which holds
    // while a phone's address bar comes and goes and window.innerHeight changes
    const { width, height } = renderer.domElement.getBoundingClientRect();
    if (!w || !width || !height) return;

    const view = w <= MOBILE_BP ? CAMERA.mobile : CAMERA.desktop;
    camera.aspect = width / height;
    camera.fov = view.fov;
    if (w !== viewportWidth) {
        camera.position.set(...view.position);
        applied = lowerCamera(lookUp);
        viewportWidth = w;
    }
    renderer.setDrawingBufferSize(width, height, Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));

    const framing = measureFraming();
    if (framing) {
        applyFraming(framing.zoom, framing.offset);
        // A resize changes the canvas and its room. Keep its new projection
        // while the model scale and lookUp finish their transition.
        if (transition) transition.framing = null;
    }
}

/**
 * Fits the view: on mobile and on low screens, to the shown model's whole turn
 * in the room it has on the canvas; on desktop, to the virtual screen between
 * its bands, and for a model with clearSidebars, no larger than the sidebars let it be.
 */
function measureFraming(): ViewFraming | undefined {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const box = renderer.domElement.getBoundingClientRect();
    if (!w || !h || !box.width || !box.height) return;

    const view = w <= MOBILE_BP ? CAMERA.mobile : CAMERA.desktop;
    if ((w <= MOBILE_BP || h <= LOW_HEIGHT) && shown) {
        const { zoom, shift } = fitToRoom(reachOf(shown, view), box.height, view.fov, room(box));
        return { zoom, offset: { y: -shift, width: box.width, height: box.height } };
    }
    if (w <= MOBILE_BP) return { zoom: 1, offset: null };
    const { top, bottom } = frameBands();
    const { zoom, shift } = frameView(box.height, top, Math.min(box.height - bottom, specTop(box) - SPEC_GAP));
    const limit = shown?.def.clearSidebars ? sidebarZoom(reachOf(shown, view), box.height, view.fov, room(box).side) : Infinity;
    return { zoom: Math.min(zoom, limit), offset: shift ? { y: -shift, width: box.width, height: box.height } : null, limit };
}

/** The model's reach through its turn seen through `view`, found once */
function reachOf({ profile, def, reaches }: CachedModel, view: (typeof CAMERA)[keyof typeof CAMERA]) {
    let reach = reaches.get(view);
    if (!reach) reaches.set(view, reach = turnReach(profile, def, view.position));
    return reach;
}

function applyFraming(zoom: number, offset: ViewOffset | null) {
    camera.zoom = zoom;
    if (offset) camera.setViewOffset(offset.width, offset.height, 0, offset.y, offset.width, offset.height);
    else camera.clearViewOffset();
}

/**
 * The room the model has on the canvas `box`: what the header, the model
 * selector and the sidebars leave of it. On desktop they lie over the canvas;
 * on mobile the header does, and the rest comes after it.
 */
function room(box: DOMRect): Room {
    const middle = box.left + box.width / 2;
    let side = box.width / 2;
    for (const id of ['sidebar-l', 'sidebar-r']) {
        // Without a box of its own (display: contents) on mobile
        const bar = document.getElementById(id)!.getBoundingClientRect();
        if (!bar.width) continue;
        side = Math.min(side, bar.right <= middle ? middle - bar.right : bar.left - middle);
    }
    const selector = document.getElementById('model-selector')!.getBoundingClientRect();
    return {
        // Fixed at the top of the page, over the canvas at its top
        top: document.getElementById('exp-header')!.offsetHeight,
        bottom: Math.min(box.height, selector.top - box.top, specTop(box)),
        side,
    };
}

/**
 * Where the spec window starts, in px from the canvas `box`'s top. On the
 * desktop layout it stands in the frame above the selector's band; on mobile it
 * is below the canvas, under the selector.
 */
function specTop(box: DOMRect) {
    const spec = modelSpec.getBoundingClientRect();
    return spec.height ? spec.top - box.top : Infinity;
}

/** Height of the bands above and below the virtual screen (style.css) */
function frameBands() {
    const style = getComputedStyle(document.documentElement);
    return {
        top: parseFloat(style.getPropertyValue('--vs-top')) || 0,
        bottom: parseFloat(style.getPropertyValue('--vs-bottom')) || 0,
    };
}

const orbit = new THREE.Spherical();
const offset = new THREE.Vector3();

/**
 * Swings the camera `angle` radians down around the target, keeping its
 * distance and side, as far as the controls' polar limits let it.
 * Returns the angle it swung.
 */
function lowerCamera(angle: number) {
    orbit.setFromVector3(offset.subVectors(camera.position, controls.target));
    const phi = orbit.phi + angle;
    orbit.phi = THREE.MathUtils.clamp(phi, controls.minPolarAngle, controls.maxPolarAngle);
    camera.position.copy(controls.target).add(offset.setFromSpherical(orbit));
    return angle - (phi - orbit.phi);
}

// ═══════════════════════════════════════════════════════════════════════════════
// ANIMATION
// ═══════════════════════════════════════════════════════════════════════════════

function transformChanged(current: THREE.Matrix4, previous: THREE.Matrix4) {
    return current.elements.some((value, index) => Math.abs(value - previous.elements[index]!) > 1e-6);
}

function settleTransition() {
    if (!transition || !shown) return;
    shown.root.scale.setScalar(shown.scale);
    lookUp = shown.def.lookUp ?? 0;
    if (transition.framing) applyFraming(transition.framing.targetZoom, transition.framing.targetOffset);
    transition = null;
    renderDirty = true;
}

function advanceTransition(time: number) {
    if (!transition || !shown) return;
    transition.start ??= time;
    const progress = modelTransitionProgress(time - transition.start);
    if (progress === 1) {
        settleTransition();
        return;
    }

    shown.root.scale.setScalar(shown.scale * THREE.MathUtils.lerp(MODEL_ENTER_SCALE, 1, progress));
    lookUp = THREE.MathUtils.lerp(transition.fromLookUp, shown.def.lookUp ?? 0, progress);
    if (transition.framing) {
        const { fromZoom, fromOffsetY, targetZoom, targetOffset } = transition.framing;
        applyFraming(THREE.MathUtils.lerp(fromZoom, targetZoom, progress), {
            ...targetOffset,
            y: THREE.MathUtils.lerp(fromOffsetY, targetOffset.y, progress),
        });
    }
}

function animate(t: number, delta: number) {
    const motion = idleMotion(reducedMotion, t);
    advanceTransition(t);

    // The controls keep the user's own angle (auto-rotation, drag and its
    // inertia) within the polar limits; the model's angle goes on top, cut at
    // the limits. Switching back leaves the user's angle as it would have been.
    lowerCamera(-applied);
    controls.update(delta);
    applied = lowerCamera(lookUp);
    camera.lookAt(controls.target);

    if (shown) shown.root.position.y = floatHeight(shown.def, motion.floatTime);

    if (reducedMotion) {
        camera.updateMatrixWorld();
        const root = shown?.root;
        root?.updateMatrixWorld();
        if (!renderDirty && !transformChanged(camera.matrixWorld, renderedCamera)
            && (!root || !transformChanged(root.matrixWorld, renderedModel))) return;
        renderedCamera.copy(camera.matrixWorld);
        if (root) renderedModel.copy(root.matrixWorld);
    }

    renderer.render(scene, camera);
    renderDirty = false;
}

// ═══════════════════════════════════════════════════════════════════════════════
// THEME TOGGLE
// ═══════════════════════════════════════════════════════════════════════════════

function applySceneTheme(isDarkMode: boolean) {
    renderDirty = true;
    // Update Three.js materials and lighting for theme
    if (!ambientLight) return; // Three.js not initialized yet

    ambientLight.intensity = isDarkMode ? 0.65 : 0.5;
    if (keyLight) keyLight.intensity = isDarkMode ? 3.5 : 3;
    if (fillLight) fillLight.intensity = isDarkMode ? 1.6 : 1.2;

    // Reapply on entry as well as on theme changes. Cached models may have been
    // off-scene when the theme changed.
    if (shown) {
        const { edgeMaterial, materials } = shown;
        edgeMaterial.color.set(isDarkMode ? 0xaaaaaa : 0x222222);
        edgeMaterial.opacity = isDarkMode ? 0.32 : 0.22;
        applyMaterialTheme(materials, isDarkMode);
    }
}

const applyTheme = initThemeController({ onApply: applySceneTheme });
// From here body.dark-mode, which the controller toggles, carries the theme alone; the mark
// index.html put on <html> for the first frames would keep the background dark and unanimated
document.documentElement.classList.remove('dark-init');

// ═══════════════════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════════════════

function start() {
    try {
        initThree();
    } catch (error) {
        console.error('3D initialization error:', error);
        modelLoadError = 'unavailable';
        hideStartupLoader();
        updateModelHud();
        return;
    }
    document.getElementById('loader')?.classList.remove('hidden');
    void selectModel(0, true);

    const setRendering = createRenderLoop(animate);
    let canvasVisible = false;
    const updateRendering = () => setRendering(canvasVisible && document.visibilityState === 'visible');
    const visibilityObserver = new IntersectionObserver(([entry]) => {
        canvasVisible = entry?.isIntersecting ?? false;
        updateRendering();
    });
    visibilityObserver.observe(document.getElementById('three-canvas')!);
    document.addEventListener('visibilitychange', updateRendering);
}

start();
