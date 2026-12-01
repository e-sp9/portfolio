// Preload in a separate Bun process to run the real dev server without reaching microCMS.
const domain = 'dev-cms-fixture';
process.env.MICROCMS_SERVICE_DOMAIN = domain;
process.env.MICROCMS_API_KEY = 'fixture-key';

const publishedAt = '2026-11-01T00:00:00Z';
const works = (await Bun.file(`${import.meta.dir}/seed/works.json`).json())
    .map((work: object) => ({ ...work, publishedAt }));
const profile = await Bun.file(`${import.meta.dir}/seed/profile.json`).json();

globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== `https://${domain}.microcms.io`) throw new Error(`Unexpected fetch: ${url.origin}`);
    console.log(url.pathname);
    switch (url.pathname) {
        case '/api/v1/works':
            return Response.json({ contents: works, totalCount: works.length });
        case '/api/v1/blogs':
            return Response.json({ contents: [], totalCount: 0 });
        case '/api/v1/profile':
            return Bun.argv.includes('--mock-profile-ok')
                ? Response.json({ ...profile, publishedAt })
                : new Response('Profile unavailable', { status: 503 });
        default:
            throw new Error(`Unexpected microCMS API: ${url.pathname}`);
    }
}) as typeof fetch;
