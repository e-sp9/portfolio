import index from './index.html';

export function startHomeTestServer() {
    return Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        development: false,
        routes: {
            '/': index,
            '/models/*': request => new Response(Bun.file(`${import.meta.dir}/public${new URL(request.url).pathname}`)),
        },
        fetch: () => new Response(null, { status: 404 }),
    });
}
