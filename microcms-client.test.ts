import { afterEach, expect, spyOn, test } from 'bun:test';
import { BlogSourceError, fetchPosts } from './blog/microcms';
import { fetchProfile, fetchWorks } from './cms/content';

const env = { MICROCMS_SERVICE_DOMAIN: 'fixture-domain', MICROCMS_API_KEY: 'fixture-key' };
const base = 'https://fixture-domain.microcms.io/api/v1';
const publishedAt = '2026-11-01T00:00:00Z';

let fetched: ReturnType<typeof spyOn>;
afterEach(() => fetched?.mockRestore());

function mockFetch(respond: (url: URL) => Response) {
    fetched = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL, init?: RequestInit) => {
        expect(init?.headers).toEqual({ 'X-MICROCMS-API-KEY': env.MICROCMS_API_KEY });
        expect(init?.redirect).toBe('error');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return respond(new URL(input));
    }) as typeof fetch);
    return fetched;
}

test('sends the existing list queries and advances by the number of entries read', async () => {
    const urls: string[] = [];
    mockFetch(url => {
        urls.push(url.href);
        const offset = url.searchParams.get('offset');
        if (url.pathname.endsWith('/blogs')) {
            return Response.json({
                contents: [{ id: `post-${offset}`, title: 'Post', publishedAt }],
                totalCount: 2,
            });
        }
        const work = { id: 'published', publishedAt, order: 1, title: 'Case', summary: 'Summary', problem: 'Problem', work: 'Work', outcome: 'Outcome' };
        return Response.json({ contents: [offset === '0' ? { id: 'draft' } : work], totalCount: 2 });
    });

    expect((await fetchPosts(env)).map(post => post.id)).toEqual(['post-0', 'post-1']);
    expect((await fetchWorks(env)).map(work => work.slug)).toEqual(['published']);
    const blogs = `${base}/blogs?fields=id%2Ctitle%2Cdescription%2Ccontent%2CpublishedAt%2CrevisedAt%2Ccategory.name%2Ccategory.slug%2Ctags.name%2Ceyecatch%2CogImage&orders=-publishedAt&limit=100`;
    const works = `${base}/works?fields=id%2CpublishedAt%2Corder%2Ctitle%2Csummary%2Cproblem%2Cwork%2Coutcome&orders=order&limit=100`;
    expect(urls).toEqual([`${blogs}&offset=0`, `${blogs}&offset=1`, `${works}&offset=0`, `${works}&offset=1`]);
});

test('keeps the profile URL and reads each call afresh', async () => {
    const profile = await Bun.file(`${import.meta.dir}/cms/seed/profile.json`).json();
    let reads = 0;
    mockFetch(url => {
        expect(url.href).toBe(`${base}/profile?`);
        reads++;
        return Response.json({ ...profile, publishedAt });
    });
    expect(await fetchProfile(env)).toEqual(await fetchProfile(env));
    expect(reads).toBe(2);
});

test('an incomplete list still stops works and ends blog pagination', async () => {
    const calls = mockFetch(() => Response.json({ contents: [], totalCount: 2 }));
    expect(await fetchPosts(env)).toEqual([]);
    await expect(fetchWorks(env)).rejects.toThrow('microCMS listed 0 of the 2 contents of /works. The next build reads it again.');
    expect(calls).toHaveBeenCalledTimes(2);
});

test('reports missing and invalid credentials before requesting content', async () => {
    const calls = mockFetch(() => Response.json({}));
    await expect(fetchPosts({})).rejects.toThrow(
        'Missing MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY. The blog is built from microCMS: set both variables in .env, or as GitHub Secrets for the deploy workflow.',
    );
    await expect(fetchProfile({ MICROCMS_SERVICE_DOMAIN: env.MICROCMS_SERVICE_DOMAIN })).rejects.toThrow(
        'Missing MICROCMS_API_KEY. The top page and /work are built from microCMS: set both variables in .env, or as GitHub Secrets for the deploy workflow.',
    );
    await expect(fetchWorks({ ...env, MICROCMS_SERVICE_DOMAIN: 'fixture-domain.microcms.io' })).rejects.toThrow(
        'MICROCMS_SERVICE_DOMAIN must be the subdomain only: the "xxx" of xxx.microcms.io.',
    );
    expect(calls).not.toHaveBeenCalled();
});

test('redacts HTTP errors and keeps each caller’s credential hint', async () => {
    mockFetch(() => Response.json({ message: 'fixture-domain\n refused fixture-key' }, { status: 403 }));
    await expect(fetchPosts(env)).rejects.toEqual(new BlogSourceError(
        'microCMS answered 403 for /blogs. It said: *** refused ***. Check MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.',
    ));
    await expect(fetchWorks(env)).rejects.toEqual(new BlogSourceError(
        'microCMS answered 403 for /works. It said: *** refused ***. Check that the works API exists, that its content is published, and that MICROCMS_API_KEY may GET it.',
    ));
});

test('keeps network failure messages and retries on a fresh call', async () => {
    let reads = 0;
    mockFetch(() => {
        reads++;
        if (reads === 1) throw Object.assign(new Error('fixture-domain'), { code: 'ECONNRESET' });
        if (reads === 2) throw new DOMException('fixture-key', 'TimeoutError');
        return Response.json({ contents: [], totalCount: 0 });
    });
    await expect(fetchPosts(env)).rejects.toEqual(new BlogSourceError('No answer from microCMS for /blogs (ECONNRESET).'));
    await expect(fetchWorks(env)).rejects.toEqual(new BlogSourceError('No answer from microCMS for /works (TimeoutError).'));
    expect(await fetchPosts(env)).toEqual([]);
    expect(reads).toBe(3);
});

test('keeps each caller’s handling of a successful response with invalid JSON', async () => {
    mockFetch(() => new Response('not JSON'));
    await expect(fetchPosts(env)).rejects.toBeInstanceOf(SyntaxError);
    await expect(fetchProfile(env)).rejects.toEqual(new BlogSourceError('microCMS answered /profile with something that is not JSON.'));
});
