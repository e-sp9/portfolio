import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { MODELS, type ModelDef } from './models';
import { initThemeController } from './theme-controller';
import { applyMaterialTheme, assignMaterials, type ModelMaterials } from './model-materials';
import { CAMERA, LOW_HEIGHT, MOBILE_BP, POLAR, fitToRoom, floatHeight, frameZoom, placeModel, turnProfile, turnReach, type ModelReach, type Room } from './view';
import { advanceAutoMomentum, idleMotion, removeAutoMomentum, shouldClearMomentum } from './idle-motion';
import { createRenderLoop } from './render-loop';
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
let model: THREE.Object3D | null = null;
let edgeMat: LineMaterial;
let materials: ModelMaterials | null = null;
let ambientLight: THREE.AmbientLight | null = null;
let keyLight: THREE.DirectionalLight | null = null;
let fillLight: THREE.DirectionalLight | null = null;

let currentIndex = 0;
let shown: ModelDef = MODELS[currentIndex]!;
let isLoadingModel = false;
let modelLoadError: 'load' | 'unavailable' | null = null;
let targetScale = 1;
// The shown model's vertices as the turn sweeps them, and how far they reach
// seen through each camera (worked out when first needed): on mobile and low
// screens, they fit the view to the model
let profile: Float32Array | null = null;
const reaches = new Map<(typeof CAMERA)[keyof typeof CAMERA], ModelReach>();
// How far below the user's angle the camera looks up at the model: easing
// toward the shown model's lookUp like the scale, and the part of it applied
// within the controls' polar limits
let lookUp = 0;
let targetLookUp = 0;
let applied = 0;

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotion = reducedMotionQuery.matches;
let previousReducedMotion: boolean | undefined;
let autoMomentum = 0;
let renderDirty = true;
const renderedCamera = new THREE.Matrix4();
const renderedModel = new THREE.Matrix4();
reducedMotionQuery.addEventListener('change', (event) => {
    reducedMotion = event.matches;
    renderDirty = true;
});

// ═══════════════════════════════════════════════════════════════════════════════
// SCENE SETUP
// ═══════════════════════════════════════════════════════════════════════════════

function createEnvironment() {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    try {
        environmentTarget = pmrem.fromScene(room);
        scene.environment = environmentTarget.texture;
    } finally {
        room.dispose();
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
    controls.enableDamping = true;
    controls.dampingFactor = 0.04;
    controls.enablePan = false;
    controls.enableZoom = false;
    controls.autoRotate = idleMotion(reducedMotion, 0).autoRotate;
    controls.autoRotateSpeed = 0.5;
    controls.minPolarAngle = POLAR.min;
    controls.maxPolarAngle = POLAR.max;

    const orbitControls = controls as OrbitControls & {
        state: number;
        _sphericalDelta: THREE.Spherical;
        _getAutoRotationAngle(deltaTime: number | null): number;
        _rotateUp(angle: number): void;
    };
    const update = controls.update.bind(controls);
    // Pointer handlers also call update(), so track their damping steps too.
    controls.update = (deltaTime = null) => {
        controls.autoRotate = !reducedMotion;
        if (shouldClearMomentum(previousReducedMotion, reducedMotion)) {
            orbitControls._sphericalDelta.theta = removeAutoMomentum(orbitControls._sphericalDelta.theta, autoMomentum);
            autoMomentum = 0;
        }
        previousReducedMotion = reducedMotion;
        const angle = controls.autoRotate && orbitControls.state === -1
            ? orbitControls._getAutoRotationAngle(deltaTime) : 0;
        const changed = update(deltaTime);
        autoMomentum = advanceAutoMomentum(autoMomentum, angle, controls.enableDamping ? controls.dampingFactor : 1);
        return changed;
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
    ambientLight = new THREE.AmbientLight(0x405570, 2.0);
    scene.add(ambientLight);

    keyLight = new THREE.DirectionalLight(0xc0d8f0, 2.5);
    keyLight.position.set(3, 5, 6);
    scene.add(keyLight);

    fillLight = new THREE.DirectionalLight(0x90a8c8, 1.5);
    fillLight.position.set(-4, 2, 4);
    scene.add(fillLight);

    handleResize();
    window.addEventListener('resize', handleResize);
    // The canvas also changes size without the window, as when a scrollbar comes or goes
    new ResizeObserver(handleResize).observe(canvas);

    // Apply theme to Three.js objects (lighting)
    applyTheme();
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODEL LOADING
// ═══════════════════════════════════════════════════════════════════════════════

function disposeModel() {
    if (!model) return;
    scene.remove(model);
    renderDirty = true;
    model.traverse((child) => {
        if (child instanceof THREE.Mesh) {
            child.geometry.dispose();
            if (Array.isArray(child.material)) {
                child.material.forEach(m => m.dispose());
            } else {
                child.material.dispose();
            }
        }
    });
    model = null;
    materials = null;
}

function loadModel(def: ModelDef, opts: { initial?: boolean } = {}) {
    if (isLoadingModel) return;
    isLoadingModel = true;
    updateModelHud();

    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const fill = document.querySelector('.loader-fill') as HTMLElement | null;

    loader.load(
        def.path,
        (gltf) => {
            disposeModel();
            model = gltf.scene;
            shown = def;
            currentIndex = MODELS.indexOf(def);
            const scaleFactor = placeModel(model, def);
            targetScale = scaleFactor;
            targetLookUp = def.lookUp ?? 0;
            model.scale.setScalar(scaleFactor);
            profile = turnProfile(model, def);
            reaches.clear();
            frameView();
            // Pop-in: start slightly small, animate() eases toward targetScale
            model.scale.setScalar(scaleFactor * 0.85);

            // ─────────────────────────────────────────────────────────────────
            // Materials
            // ─────────────────────────────────────────────────────────────────
            edgeMat = new LineMaterial({
                color: 0x222222,
                linewidth: 0.8,
                transparent: true,
                opacity: 0.25,
                depthWrite: false,
                depthTest: true,
                worldUnits: false,
                resolution: new THREE.Vector2(
                    renderer.domElement.width,
                    renderer.domElement.height
                ),
            });

            // ─────────────────────────────────────────────────────────────────
            // Mesh Processing
            // ─────────────────────────────────────────────────────────────────
            // Role materials where the model names them, volume tiers elsewhere
            materials = assignMaterials(model);

            scene.add(model);
            renderDirty = true;

            // Create edge lines
            const meshes: THREE.Mesh[] = [];
            model.traverse((child) => {
                if (child instanceof THREE.Mesh) meshes.push(child);
            });

            meshes.forEach((child) => {
                const edges = new THREE.EdgesGeometry(child.geometry, 8);
                const lineGeo = new LineSegmentsGeometry().fromEdgesGeometry(edges);
                const line = new LineSegments2(lineGeo, edgeMat);

                line.position.copy(child.position);
                line.quaternion.copy(child.quaternion);
                line.scale.copy(child.scale);
                line.renderOrder = 3;
                line.computeLineDistances();

                child.parent!.add(line);
            });

            // Apply current theme to newly created materials
            applyTheme();

            isLoadingModel = false;
            modelLoadError = null;
            updateModelHud();

            // Fade out loader (initial load only)
            if (opts.initial) {
                hideInitialLoader(fill, document.getElementById('loader'));
            }
        },
        (xhr) => {
            if (opts.initial && fill && xhr.total > 0) {
                fill.style.width = (xhr.loaded / xhr.total * 100) + '%';
            }
        },
        (err) => {
            console.error('Model load error:', err);
            isLoadingModel = false;
            if (!model) {
                modelLoadError = 'load';
                hideStartupLoader();
            }
            updateModelHud();
        }
    );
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
        : MODELS[currentIndex]!.label;
    modelLabel.classList.toggle('loading', isLoadingModel);
    modelCount.textContent = `${currentIndex + 1}/${MODELS.length}`;
    modelCount.hidden = modelPrev.hidden = modelNext.hidden = modelLoadError !== null;
    modelRetry.hidden = modelLoadError !== 'load';
    modelRetry.setAttribute('aria-disabled', String(isLoadingModel));
    if (restoreFocus) modelNext.focus({ preventScroll: true });
}

function switchModel(dir: 1 | -1) {
    if (isLoadingModel || modelLoadError) return;
    const nextIndex = (currentIndex + dir + MODELS.length) % MODELS.length;
    loadModel(MODELS[nextIndex]!);
}

modelPrev.addEventListener('click', () => switchModel(-1));
modelNext.addEventListener('click', () => switchModel(1));
modelRetry.addEventListener('click', () => {
    if (modelLoadError === 'load') loadModel(MODELS[currentIndex]!);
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

    frameView();
    if (edgeMat) edgeMat.resolution.set(width, height);
}

/**
 * Zooms the view: on mobile and on low screens, to the shown model's whole turn
 * in the room it has on the canvas; on desktop, to the virtual screen between its bands.
 */
function frameView() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const box = renderer.domElement.getBoundingClientRect();
    if (!w || !h || !box.width || !box.height) return;

    const view = w <= MOBILE_BP ? CAMERA.mobile : CAMERA.desktop;
    if ((w <= MOBILE_BP || h <= LOW_HEIGHT) && profile) {
        let reach = reaches.get(view);
        if (!reach) reaches.set(view, reach = turnReach(profile, shown, view.position));
        const { zoom, shift } = fitToRoom(reach, box.height, view.fov, room(box));
        camera.zoom = zoom;
        camera.setViewOffset(box.width, box.height, 0, -shift, box.width, box.height);
    } else {
        camera.zoom = w <= MOBILE_BP ? 1 : frameZoom(box.height, box.height - frameBands());
        camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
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
        bottom: Math.min(box.height, selector.top - box.top),
        side,
    };
}

/** Height of the bands above and below the virtual screen (style.css) */
function frameBands() {
    const style = getComputedStyle(document.documentElement);
    return (parseFloat(style.getPropertyValue('--vs-top')) || 0) + (parseFloat(style.getPropertyValue('--vs-bottom')) || 0);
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

function animate(t: number, delta: number) {
    const motion = idleMotion(reducedMotion, t);
    controls.autoRotate = motion.autoRotate;

    if (model) {
        model.position.y = floatHeight(shown, motion.floatTime);
        // Ease scale toward target (pop-in on model switch)
        const s = model.scale.x + (targetScale - model.scale.x) * 0.08;
        model.scale.setScalar(s);
        // Swing to the new model's angle at the same pace
        lookUp += (targetLookUp - lookUp) * 0.08;
    }

    // The controls keep the user's own angle (auto-rotation, drag and its
    // inertia) within the polar limits; the model's angle goes on top, cut at
    // the limits. Switching back leaves the user's angle as it would have been.
    lowerCamera(-applied);
    controls.update(delta);
    applied = lowerCamera(lookUp);
    camera.lookAt(controls.target);

    if (reducedMotion) {
        camera.updateMatrixWorld();
        model?.updateMatrixWorld();
        if (!renderDirty && !transformChanged(camera.matrixWorld, renderedCamera)
            && (!model || !transformChanged(model.matrixWorld, renderedModel))) return;
        renderedCamera.copy(camera.matrixWorld);
        if (model) renderedModel.copy(model.matrixWorld);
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

    if (isDarkMode) {
        // Edge lines: brighter and more opaque
        if (edgeMat) {
            edgeMat.color.set(0xaaaaaa);
            edgeMat.opacity = 0.5;
        }
        // Lighting: increase intensity
        ambientLight.intensity = 3.0;
        if (keyLight) keyLight.intensity = 3.5;
        if (fillLight) fillLight.intensity = 2.5;
    } else {
        // Edge lines: original values
        if (edgeMat) {
            edgeMat.color.set(0x222222);
            edgeMat.opacity = 0.25;
        }
        // Lighting: original intensity
        ambientLight.intensity = 2.0;
        if (keyLight) keyLight.intensity = 2.5;
        if (fillLight) fillLight.intensity = 1.5;
    }
    // Body, screen and role materials
    if (materials) applyMaterialTheme(materials, isDarkMode);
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
    loadModel(MODELS[currentIndex]!, { initial: true });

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
