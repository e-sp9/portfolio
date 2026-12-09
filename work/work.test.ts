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

const { works } = SEED;

/** What a reader sees: tags dropped, character references decoded */
const text = (html: string) => unesc(html.replace(/<[^>]+>/g, ''));

describe('the content the works API starts with', () => {
    /** Every sentence the site shows for the cases */
    const allText = works.flatMap((item) => [item.title, item.summary, ...item.problem, ...item.work, ...item.outcome]);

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
    });
});

describe('pages', () => {
    test('the list is the cases and nothing else: a card each, linking its page by its title, with its summary', () => {
        const html = renderIndex(works);
        expect(html).toContain(`<span class="work-count">${String(works.length).padStart(2, '0')} CASES</span>`);
        const column = html.slice(html.indexOf('<div class="work-column">'), html.indexOf('</main>'));
        const cards = column.split('<article class="case panel"').slice(1);
        expect(cards).toHaveLength(works.length);
        works.forEach((item, index) => {
            // One link a card, its title: work.css stretches it over the whole card
            expect(cards[index]!.match(/<a /g)).toHaveLength(1);
            expect(cards[index]).toContain(`<a class="case-link" href="/work/${item.slug}">${item.title}<span class="title-arrow" aria-hidden="true"></span></a>`);
            expect(cards[index]).toContain(`<p class="case-summary">${item.summary}</p>`);
        });
        // Nothing follows the cards
        expect(text(column).trim().endsWith(works.at(-1)!.summary)).toBe(true);
        expect(column).not.toContain('<section');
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
        const html = renderCase(odd, 0) + renderIndex(odd);
        expect(html).not.toContain('<b>');
        expect(html).not.toContain('<script>x()');
        expect(html).toContain('&lt;b&gt;A &amp; B&lt;/b&gt;');
    });
});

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
        await Bun.write(join(dist, 'work/renamed.html'), 'left by an earlier build');
        await Bun.write(join(dist, 'index.html'), Bun.file(join(import.meta.dir, '../index.html')));
        await buildWork(dist, SEED);
        expect((await readdir(dist, { recursive: true })).sort()).toEqual(
            ['index.html', 'work', 'work.css', 'work.html', ...works.map((item) => `work/${item.slug}.html`)].sort(),
        );
        const css = await Bun.file(join(dist, 'work.css')).text();
        expect(css).toContain('#work-screen');
        expect(css).toContain('.panel');
        expect(await Bun.file(join(dist, 'work.html')).text()).toBe(renderIndex(works));
        const top = await Bun.file(join(dist, 'index.html')).text();
        for (const item of works) expect(top).toContain(`<a class="work-entry" href="/work/${item.slug}">`);
        expect(top).toContain('<span class="skill-name" id="skill-name-1" aria-hidden="true">TypeScript</span>');
    });

    test('with no case, writes /work saying so, and no page of a case', async () => {
        await Bun.write(join(dist, 'index.html'), Bun.file(join(import.meta.dir, '../index.html')));
        await buildWork(dist, { ...SEED, works: [] });
        expect((await readdir(dist, { recursive: true })).sort()).toEqual(['index.html', 'work.css', 'work.html']);
        const list = await Bun.file(join(dist, 'work.html')).text();
        expect(list).toContain('<span class="work-count">00 CASES</span>');
        expect(list).toContain('<p class="case-summary">まだありません。</p>');
        expect(list).not.toContain('cases-grid');
    });
});

describe('dev server', () => {
    const get = (path: string, load = async () => works) => workResponse(new Request(`http://localhost${path}`), load);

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
