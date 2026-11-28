import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unesc } from '../blog/html';
import { BlogSourceError } from '../blog/microcms';
import { SEED } from '../cms/seed';
import { buildWork } from './build';
import { renderCase, renderIndex } from './pages';
import { workResponse } from './site';

const { works, profile: { operations } } = SEED;

/** What a reader sees: tags dropped, character references decoded */
const text = (html: string) => unesc(html.replace(/<[^>]+>/g, ''));

describe('the content the works API starts with', () => {
    /** Every sentence the site shows for the cases */
    const allText = [
        ...works.flatMap((item) => [item.title, item.summary, ...item.problem, ...item.work, ...item.outcome]),
        operations.title,
        ...operations.paragraphs,
    ];

    test('speaks as 私, and calls the cases by their headings', () => {
        for (const sentence of allText) {
            expect(sentence).not.toContain('本人');
            expect(sentence).not.toContain('人紹DB');
            expect(sentence.replaceAll('ベンチャーキャピタル向けCRM', '')).not.toContain('CRM');
        }
    });

    test('keeps the paragraphs of the manuscript apart', () => {
        expect(works.map((item) => [item.slug, item.problem.length, item.work.length, item.outcome.length])).toEqual([
            ['staffing-db', 1, 2, 1],
            ['vc-crm', 1, 1, 1],
        ]);
        expect(operations.paragraphs).toHaveLength(3);
    });
});

describe('pages', () => {
    test('the list links every case by its title, with its summary, then the bot operation', () => {
        const html = renderIndex(works, operations);
        for (const item of works) {
            expect(html).toContain(`<a class="case-link" href="/work/${item.slug}">${item.title}</a>`);
            expect(html).toContain(item.summary);
        }
        expect(html).toContain(`<span class="work-count">${String(works.length).padStart(2, '0')} CASES</span>`);
        const page = text(html);
        expect(page.indexOf(operations.title)).toBeGreaterThan(page.indexOf(works.at(-1)!.summary));
        for (const paragraph of operations.paragraphs) expect(html).toContain(`<p>${paragraph}</p>`);
    });

    test('a case page carries its three sections, in order, a paragraph each', () => {
        works.forEach((item, index) => {
            const html = renderCase(works, index);
            for (const paragraph of [...item.problem, ...item.work, ...item.outcome]) expect(html).toContain(`<p>${paragraph}</p>`);
            const page = text(html);
            const order = [
                item.title,
                '先方の困りごと', ...item.problem,
                'やったこと', ...item.work,
                'いまどうなったか', ...item.outcome,
            ].map((part) => page.indexOf(part));
            expect(order).not.toContain(-1);
            expect(order).toEqual([...order].sort((a, b) => a - b));
        });
    });

    test('a case page links its neighbours', () => {
        const first = renderCase(works, 0);
        expect(first).not.toContain('rel="prev"');
        expect(first).toContain(`<a class="case-nav-link panel" href="/work/${works[1]!.slug}" rel="next">`);
        const last = renderCase(works, works.length - 1);
        expect(last).toContain(`<a class="case-nav-link panel" href="/work/${works.at(-2)!.slug}" rel="prev">`);
        expect(last).not.toContain('rel="next"');
    });

    test('text from microCMS stays text', () => {
        const odd = [{ ...works[0]!, title: '<b>A & B</b>', problem: ['<script>x()</script>'] }];
        const html = renderCase(odd, 0) + renderIndex(odd, { title: '<i>', paragraphs: ['"q"'] });
        expect(html).not.toContain('<b>');
        expect(html).not.toContain('<script>x()');
        expect(html).not.toContain('<i>');
        expect(html).toContain('&lt;b&gt;A &amp; B&lt;/b&gt;');
    });
});

const env = { MICROCMS_SERVICE_DOMAIN: 'hidden-domain', MICROCMS_API_KEY: 'hidden-key' };

/** microCMS with the seed in it: the works as a list, the profile as an object */
async function seeded(): Promise<void> {
    const seed = {
        works: await Bun.file(join(import.meta.dir, '../cms/seed/works.json')).json(),
        profile: await Bun.file(join(import.meta.dir, '../cms/seed/profile.json')).json(),
    };
    spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
        const endpoint = new URL(url).pathname.split('/').pop();
        if (endpoint === 'works') return Response.json({ contents: seed.works, totalCount: seed.works.length, offset: 0, limit: 100 });
        if (endpoint === 'profile') return Response.json(seed.profile);
        return Response.json({ message: 'Not found' }, { status: 404 });
    }) as unknown as typeof fetch);
}

describe('build', () => {
    let dist: string;

    beforeEach(async () => {
        dist = await mkdtemp(join(tmpdir(), 'work-build-'));
        spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(async () => {
        mock.restore();
        await rm(dist, { recursive: true, force: true });
    });

    test('writes the list, a page per case and the stylesheet, where the static assets look for /work and /work/<slug>, and the panels of the top page', async () => {
        await seeded();
        await Bun.write(join(dist, 'work/renamed.html'), 'left by an earlier build');
        await Bun.write(join(dist, 'index.html'), Bun.file(join(import.meta.dir, '../index.html')));
        await buildWork(env, dist);
        expect((await readdir(dist, { recursive: true })).sort()).toEqual(
            ['index.html', 'work', 'work.css', 'work.html', ...works.map((item) => `work/${item.slug}.html`)].sort(),
        );
        const css = await Bun.file(join(dist, 'work.css')).text();
        expect(css).toContain('#work-screen');
        expect(css).toContain('.panel');
        expect(await Bun.file(join(dist, 'work.html')).text()).toBe(renderIndex(works, operations));
        const top = await Bun.file(join(dist, 'index.html')).text();
        for (const item of works) expect(top).toContain(`<a class="work-entry" href="/work/${item.slug}">`);
        expect(top).toContain('<span class="skill-name">TypeScript</span>');
    });

    test('without the credentials, the build stops and names them, and writes nothing', async () => {
        const fetched = spyOn(globalThis, 'fetch');
        await expect(buildWork({}, dist)).rejects.toThrow('Missing MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.');
        await expect(buildWork({ ...env, MICROCMS_API_KEY: '' }, dist)).rejects.toThrow('Missing MICROCMS_API_KEY.');
        expect(fetched).not.toHaveBeenCalled();
        expect(await readdir(dist)).toEqual([]);
    });

    test('when microCMS cannot be read, the build stops and leaves the earlier /work and top page as they are', async () => {
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ message: 'API not found.' }, { status: 404 }));
        await Bun.write(join(dist, 'work/staffing-db.html'), 'left by an earlier build');
        await Bun.write(join(dist, 'index.html'), 'bundled');

        const error = await buildWork(env, dist).catch((reason) => reason);
        expect(error).toBeInstanceOf(BlogSourceError);
        expect(error.message).toContain('404');
        expect(error.message).not.toContain('hidden');
        expect((await readdir(dist, { recursive: true })).sort()).toEqual(['index.html', 'work', 'work/staffing-db.html']);
        expect(await Bun.file(join(dist, 'index.html')).text()).toBe('bundled');
    });
});

describe('dev server', () => {
    const get = (path: string, load = async () => SEED) => workResponse(new Request(`http://localhost${path}`), load);

    test('serves /work and each case the way the static assets do, and nothing else', async () => {
        for (const path of ['/work', '/work/', ...works.map((item) => `/work/${item.slug}`)]) {
            const res = await get(path);
            expect(res.status).toBe(200);
            expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
        }
        expect((await get('/work.css')).headers.get('Content-Type')).toBe('text/css; charset=utf-8');
        expect((await get('/work/unknown')).status).toBe(404);
    });

    test('says what is wrong when microCMS cannot be read, and serves the stylesheet all the same', async () => {
        const failing = async () => {
            throw new BlogSourceError('Missing MICROCMS_API_KEY.');
        };
        const res = await get('/work', failing);
        expect(res.status).toBe(500);
        expect(await res.text()).toBe('Missing MICROCMS_API_KEY.');
        expect((await get('/work.css', failing)).status).toBe(200);
    });
});
