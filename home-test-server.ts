import index from './index.html';
import things from './things.html';

export function startHomeTestServer() {
    return Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/': index,
            '/things': things,
        },
        async fetch(request) {
            const path = new URL(request.url).pathname;
            const file = Bun.file(`${import.meta.dir}/public${path}`);
            if (await file.exists()) return new Response(file);
            return new Response(null, { status: 404 });
        },
    });
}

// Bun serves HTML imports minified in production mode. Use the readable
// bundle when a test needs to expose a private camera or render state.
export async function instrumentHomeScript(
    page: import('@playwright/test').Page,
    origin: string,
    transform: (script: string) => string,
) {
    const { outputs } = await Bun.build({ entrypoints: [`${import.meta.dir}/main.ts`], minify: false });
    const script = transform(await outputs[0]!.text());
    await page.route(url => url.origin === origin && url.pathname.endsWith('.js'), route =>
        route.fulfill({ contentType: 'text/javascript', body: script }));
}
