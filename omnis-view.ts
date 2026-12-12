import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { configureOrbitMotion, idleMotion } from './idle-motion';
import { MAX_PIXEL_RATIO, createStage, lightStage, modelLoader, prepareModel, shareTouches, themeModel, type PreparedModel, type Stage } from './model-scene';
import type { ModelDef } from './models';
import { createRenderLoop } from './render-loop';
import { CAMERA, MOBILE_BP, POLAR, fitToRoom, floatHeight, turnReach, type ModelReach } from './view';

// ─────────────────────────────────────────────────────────────────────────────
// The keyboard on /omnis: one model in a box of the page, turning by itself
// unless motion is reduced, turned by a drag (sideways on touch, so the page
// still scrolls). The renderer, light and model are the top page's
// (model-scene.ts); the camera sits as there, the model's lookUp applied once,
// and its whole turn fits the box as on the top page's phones (view.ts fitToRoom).
// ─────────────────────────────────────────────────────────────────────────────

export interface OmnisView {
    /** Lights and finish for the theme; safe to call before the model is in */
    applyTheme(isDarkMode: boolean): void;
}

interface Elements {
    canvas: HTMLCanvasElement;
    stage: HTMLElement;
    status: HTMLElement;
    retry: HTMLButtonElement;
    /** A still of the keyboard, shown in the box where WebGL is unavailable */
    still: string;
}

const LABEL = {
    loading: 'LOADING...',
    failed: 'MODEL LOAD FAILED',
    unavailable: '3D VIEW UNAVAILABLE',
};

const lowered = (phi: number, def: ModelDef) => THREE.MathUtils.clamp(phi + (def.lookUp ?? 0), POLAR.min, POLAR.max);

export function mountOmnisView(def: ModelDef, elements: Elements, isDarkMode: boolean): OmnisView {
    const { canvas, stage: box, status, retry } = elements;
    let dark = isDarkMode;
    let stage: Stage;
    try {
        stage = createStage(canvas, () => { dirty = true; });
    } catch (error) {
        console.warn('3D view unavailable:', error);
        showStill(elements);
        status.textContent = LABEL.unavailable;
        box.classList.add('is-still');
        return { applyTheme(isDark) { dark = isDark; } };
    }
    const { renderer, scene, lights } = stage;
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const coarsePointerQuery = window.matchMedia('(pointer: coarse)');
    let reducedMotion = reducedMotionQuery.matches;
    let dirty = true;
    let model: PreparedModel | null = null;
    const reaches = new Map<(typeof CAMERA)[keyof typeof CAMERA], ModelReach>();

    const camera = new THREE.PerspectiveCamera(CAMERA.desktop.fov, 1, 0.1, 100);
    camera.position.set(...CAMERA.desktop.position);
    const controls = new OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.enableZoom = false;
    controls.autoRotateSpeed = 0.5;
    // The user turns and tilts as far as the top page lets them, its limits lowered by
    // the model's lookUp, as turnReach measures the model's reach (view.ts)
    controls.minPolarAngle = lowered(POLAR.min, def);
    controls.maxPolarAngle = lowered(POLAR.max, def);
    configureOrbitMotion(controls, () => !reducedMotion, () => coarsePointerQuery.matches);
    shareTouches(controls, canvas);

    reducedMotionQuery.addEventListener('change', (event) => {
        reducedMotion = event.matches;
        dirty = true;
    });

    let layout: (typeof CAMERA)[keyof typeof CAMERA] | null = null;
    /** The camera of the layout, back at the front and lowered by the model's lookUp */
    function placeCamera(view: (typeof CAMERA)[keyof typeof CAMERA]) {
        const orbit = new THREE.Spherical().setFromVector3(new THREE.Vector3(...view.position));
        orbit.phi = lowered(orbit.phi, def);
        camera.position.setFromSpherical(orbit);
        camera.fov = view.fov;
        layout = view;
    }

    function frame() {
        dirty = true;
        const { width, height } = canvas.getBoundingClientRect();
        if (!width || !height) return;
        const view = window.innerWidth <= MOBILE_BP ? CAMERA.mobile : CAMERA.desktop;
        if (view !== layout) placeCamera(view);
        camera.aspect = width / height;
        renderer.setDrawingBufferSize(width, height, Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
        if (!model) {
            camera.updateProjectionMatrix();
            return;
        }
        let reach = reaches.get(view);
        if (!reach) reaches.set(view, reach = turnReach(model.profile, def, view.position));
        // The whole box is the room: the bar along its bottom lies over the floor in front of the model
        const { zoom, shift } = fitToRoom(reach, height, view.fov, { top: 0, bottom: height, side: width / 2 });
        camera.zoom = zoom;
        camera.setViewOffset(width, height, 0, -shift, width, height);
    }

    function applyTheme(isDark: boolean) {
        dark = isDark;
        dirty = true;
        lightStage(lights, isDark);
        if (model) themeModel(model, isDark);
    }

    let loading = false;
    /** The label, and the box's state: .is-live once the model shows and turns (omnis.css) */
    function setStatus(text: string) {
        status.textContent = text;
        box.classList.toggle('is-loading', loading);
        box.classList.toggle('is-live', model !== null);
        // RETRY stays while it loads again (as on the top page: main.ts), so a focus on it is kept
        retry.setAttribute('aria-disabled', String(loading));
    }

    /** Loads the model. RETRY shows once it fails, and goes when it is in. */
    async function load() {
        if (loading || model) return;
        loading = true;
        setStatus(LABEL.loading);
        try {
            const gltf = await modelLoader.loadAsync(def.path);
            model = prepareModel(gltf.scene, def);
            model.root.scale.setScalar(model.scale);
            scene.add(model.root);
            applyTheme(dark);
            frame();
            loading = false;
            setStatus(def.label);
            // The focus leaves RETRY with it for the label, which now names the model; anywhere
            // else (the form below, say) it stays where the person put it
            const focused = document.activeElement === retry;
            retry.hidden = true;
            if (focused) status.focus({ preventScroll: true });
        } catch (error) {
            console.error('Model load error:', error);
            loading = false;
            setStatus(LABEL.failed);
            retry.hidden = false;
        }
    }
    retry.addEventListener('click', () => void load());

    const renderedCamera = new THREE.Matrix4();
    const renderedModel = new THREE.Matrix4();
    function animate(t: number, delta: number) {
        const motion = idleMotion(reducedMotion, t);
        controls.update(delta);
        if (model) model.root.position.y = floatHeight(def, motion.floatTime);
        if (reducedMotion) {
            // Nothing moves by itself: draw only when the user turns the model or the view changes
            camera.updateMatrixWorld();
            model?.root.updateMatrixWorld();
            const cameraMoved = renderedCamera.elements.some((v, i) => Math.abs(v - camera.matrixWorld.elements[i]!) > 1e-6);
            const modelMoved = model !== null && renderedModel.elements.some((v, i) => Math.abs(v - model!.root.matrixWorld.elements[i]!) > 1e-6);
            if (!dirty && !cameraMoved && !modelMoved) return;
            renderedCamera.copy(camera.matrixWorld);
            if (model) renderedModel.copy(model.root.matrixWorld);
        }
        renderer.render(scene, camera);
        dirty = false;
    }

    applyTheme(dark);
    frame();
    new ResizeObserver(frame).observe(canvas);
    window.addEventListener('resize', frame);

    const setRendering = createRenderLoop(animate);
    let visible = false;
    const update = () => setRendering(visible && document.visibilityState === 'visible');
    new IntersectionObserver(([entry]) => {
        visible = entry?.isIntersecting ?? false;
        update();
    }).observe(canvas);
    document.addEventListener('visibilitychange', update);

    void load();
    return { applyTheme };
}

/** The keyboard as a still in the photograph, in place of the canvas (over its ground, under its caption) */
function showStill({ canvas, still }: Elements) {
    canvas.hidden = true;
    const img = document.createElement('img');
    img.className = 'omnis-still';
    img.src = still;
    img.alt = '';
    img.width = 1600;
    img.height = 900;
    img.decoding = 'async';
    canvas.before(img);
}
