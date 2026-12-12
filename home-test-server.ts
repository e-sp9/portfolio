import index from './index.html';
import things from './things.html';
import omnis from './omnis.html';
import { MODELS, type ModelDef } from './models';

export function startHomeTestServer() {
    return Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/': index,
            '/things': things,
            '/omnis': omnis,
        },
        async fetch(request) {
            const path = new URL(request.url).pathname;
            const file = Bun.file(`${import.meta.dir}/public${path}`);
            if (await file.exists()) return new Response(file);
            return new Response(null, { status: 404 });
        },
    });
}

const keyboard = MODELS.find((def) => def.path === '/models/meshopt/omnis.glb')!;

/**
 * Three models, for the tests of switching between them while the page has one
 * (models.ts): the keyboard as the page shows it, then two stand-ins with the
 * keyboard's .glb under URLs of their own (the server reads the path alone).
 * The second is smaller and seen from a
 * little below, the third from the default angle. Their lines keep the limits of
 * models.test.ts, and are cut in the spec window as the keyboard's is.
 */
export const LINEUP: readonly ModelDef[] = [
    keyboard,
    {
        path: `${keyboard.path}?two`, label: 'TEST MODEL TWO', fit: 0.8, lookUp: 12 * Math.PI / 180,
        spec: ['2025', 'TEST MODEL TWO', 'FROM BELOW', 'NARROW FIT'],
    },
    {
        path: `${keyboard.path}?three`, label: 'TEST MODEL THREE', fit: 1.1,
        spec: ['2024', 'TEST MODEL THREE', 'LEVEL VIEW', 'MID FIT'],
    },
];

const modelsModule = new RegExp(`^${`${import.meta.dir}/models.ts`.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}$`);

// Bun serves HTML imports minified in production mode. Use the readable
// bundle when a test needs to expose a private camera or render state, and
// `models` in place of the page's own (models.ts) when it needs more of them.
export async function instrumentHomeScript(
    page: import('@playwright/test').Page,
    origin: string,
    transform: (script: string) => string,
    models?: readonly ModelDef[],
) {
    const { outputs } = await Bun.build({
        entrypoints: [`${import.meta.dir}/main.ts`],
        minify: false,
        plugins: models ? [{
            name: 'models',
            setup(build) {
                build.onLoad({ filter: modelsModule }, () => ({ contents: `export const MODELS = ${JSON.stringify(models)};`, loader: 'js' }));
            },
        }] : [],
    });
    const script = transform(await outputs[0]!.text());
    await page.route(url => url.origin === origin && url.pathname.endsWith('.js'), route =>
        route.fulfill({ contentType: 'text/javascript', body: script }));
}
