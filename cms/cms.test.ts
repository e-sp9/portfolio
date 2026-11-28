import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { BlogSourceError } from '../blog/microcms';
import { fetchSiteContent, toProfile, toWorks, WORK_SLUG } from './content';
import { renderCareer, renderHome, renderMaking, renderSkill, renderWork, renderWriting } from './home';
import { SEED } from './seed';

const read = (path: string) => Bun.file(join(import.meta.dir, path)).json();

interface SchemaField {
    fieldId: string;
    name: string;
    kind: string;
    required: boolean;
    customFieldIds?: string[];
}

interface Schema {
    apiFields: SchemaField[];
    customFields: { fieldId: string; name: string; fieldOrderByColumn: string[][]; fields: SchemaField[] }[];
}

const schemas: Record<'works' | 'profile', Schema> = { works: await read('schema/works.json'), profile: await read('schema/profile.json') };
const seed = { works: (await read('seed/works.json')) as Record<string, unknown>[], profile: (await read('seed/profile.json')) as Record<string, unknown> };
const topPage = await Bun.file(join(import.meta.dir, '../index.html')).text();

describe('schemas', () => {
    test('can be read into microCMS: field IDs it accepts, custom fields that exist, every field placed once', () => {
        for (const schema of Object.values(schemas)) {
            const all = [...schema.apiFields, ...schema.customFields.flatMap((custom) => custom.fields)];
            for (const field of [...all, ...schema.customFields]) {
                expect(field.fieldId).toMatch(/^[A-Za-z0-9_-]{2,20}$/);
                expect(['id', 'createdat', 'updatedat', 'publishedat', 'revisedat', 'fieldid']).not.toContain(field.fieldId.toLowerCase());
                expect(field.name.length).toBeGreaterThan(0);
            }
            expect(new Set(schema.apiFields.map((field) => field.fieldId)).size).toBe(schema.apiFields.length);
            const customIds = schema.customFields.map((custom) => custom.fieldId);
            for (const field of schema.apiFields.filter((field) => field.kind === 'repeater')) {
                for (const id of field.customFieldIds!) expect(customIds).toContain(id);
            }
            for (const custom of schema.customFields) {
                expect(custom.fieldOrderByColumn.flat().sort()).toEqual(custom.fields.map((field) => field.fieldId).sort());
                // A custom field cannot hold another one
                for (const field of custom.fields) expect(['custom', 'repeater']).not.toContain(field.kind);
            }
        }
    });

    test('name their fields in Japanese for the admin screen, in the order the page shows them', () => {
        for (const schema of Object.values(schemas)) {
            for (const field of [...schema.apiFields, ...schema.customFields.flatMap((custom) => custom.fields)]) {
                expect(field.name).toMatch(/[぀-ヿ一-鿿]/);
            }
        }
        expect(schemas.works.apiFields.map((field) => field.fieldId)).toEqual(['order', 'title', 'summary', 'problem', 'work', 'outcome']);
        expect(schemas.profile.apiFields.map((field) => field.fieldId)).toEqual(['skills', 'career', 'making', 'writing', 'operationsTitle', 'operations']);
    });

    test('match the seed: it fills every required field and nothing the schema does not have', () => {
        const check = (item: Record<string, unknown>, fields: SchemaField[], besides: string[]) => {
            expect(Object.keys(item).filter((key) => !besides.includes(key)).every((key) => fields.some((field) => field.fieldId === key))).toBe(true);
            for (const field of fields.filter((field) => field.required)) expect(item[field.fieldId]).toBeDefined();
        };
        for (const work of seed.works) check(work, schemas.works.apiFields, ['id']);
        check(seed.profile, schemas.profile.apiFields, []);
        for (const field of schemas.profile.apiFields.filter((field) => field.kind === 'repeater')) {
            for (const item of seed.profile[field.fieldId] as Record<string, unknown>[]) {
                expect(field.customFieldIds).toContain(item.fieldId as string);
                check(item, schemas.profile.customFields.find((custom) => custom.fieldId === item.fieldId)!.fields, ['fieldId']);
            }
        }
    });

    test('match what the build reads: a required field left out of the seed stops it', () => {
        for (const field of schemas.works.apiFields.filter((field) => field.required)) {
            const { [field.fieldId]: _, ...without } = seed.works[0]!;
            expect(() => toWorks([without])).toThrow(BlogSourceError);
        }
        for (const field of schemas.profile.apiFields.filter((field) => field.required)) {
            const { [field.fieldId]: _, ...without } = seed.profile;
            expect(() => toProfile(without)).toThrow(BlogSourceError);
        }
        for (const custom of schemas.profile.customFields) {
            const key = schemas.profile.apiFields.find((field) => field.customFieldIds?.includes(custom.fieldId))!.fieldId;
            for (const field of custom.fields) {
                const [first, ...rest] = seed.profile[key] as Record<string, unknown>[];
                const { [field.fieldId]: _, ...without } = first!;
                const read = () => toProfile({ ...seed.profile, [key]: [without, ...rest] });
                if (field.required) expect(read).toThrow(BlogSourceError);
                else expect(read).not.toThrow();
            }
        }
    });
});

describe('the top page', () => {
    // The markup index.html carried by hand before the move, entry for entry
    test('gets each entry in the markup it had in index.html', () => {
        const { skills, career, making, writing } = SEED.profile;
        expect(renderSkill(skills[5]!)).toBe(`                        <div class="skill-row">
                            <span class="skill-name">React&nbsp;Native</span>
                            <div class="skill-bar">
                                <div class="skill-fill" style="width:60%"></div>
                            </div>
                        </div>`);
        expect(renderCareer(career[0]!)).toBe(`                        <div class="career-entry">
                            <div class="career-year">2026 -</div>
                            <div class="career-role">Forward Deployed Engineer</div>
                            <div class="career-company">ONSITE</div>
                        </div>`);
        expect(renderCareer(career[3]!)).toContain('<div class="career-year">2023 - 2023</div>');
        expect(renderWork(SEED.works[0]!)).toBe(`                        <a class="work-entry" href="/work/staffing-db">
                            <span class="work-name">大手人材会社向けの人材紹介データベース</span>
                            <span class="work-desc">人材紹介業務の基幹システムを、業務フローの標準化と並行して開発した。</span>
                        </a>`);
        expect(renderMaking(making[0]!)).toBe(`                        <div class="project-entry">
                            <a class="project-name" href="https://yokocho.build" target="_blank">Build Guide Yokocho</a>
                            <div class="project-desc">自作キーボードのビルドガイドを横断的に集めるポータル。</div>
                            <div class="project-tech">Astro / TypeScript<a class="project-repo" href="https://github.com/e-sp9/build-guide-yokocho" target="_blank">REPO</a></div>
                        </div>`);
        expect(renderMaking(making[1]!)).toContain('<div class="project-tech">Kailh Choc V2 / XIAO nRF52840 / RMK (Rust)</div>');
        expect(renderWriting(writing[2]!)).toBe(`                            <a class="writing-entry" href="https://blog.microcms.io/api-grouping" target="_blank" rel="noopener">
                                <span class="writing-title">APIをグルーピング<wbr>できるようになりました</span>
                                <span class="writing-meta"><time datetime="2025-07">2025.07</time> · microCMS Blog</span>
                            </a>`);
        expect(renderWriting(writing[3]!)).toContain('<time datetime="2024-10-04">2024.10</time> · GIG interview');
    });

    test('has a place for each panel, and the build fills every one of them', () => {
        const html = renderHome(topPage, SEED);
        const count = (part: string) => html.split(part).length - 1;
        expect(count('class="skill-row"')).toBe(10);
        expect(count('class="career-entry"')).toBe(6);
        expect(count('class="work-entry"')).toBe(SEED.works.length);
        expect(count('class="project-entry"')).toBe(3);
        expect(html.slice(html.indexOf('id="writing-elsewhere"'), html.indexOf('<!-- LINKS Panel -->')).match(/class="writing-entry"/g)).toHaveLength(4);
        // Each panel keeps its own entries
        const panel = (heading: string) => html.slice(html.indexOf(`</span> ${heading}</h2>`), html.indexOf('</div>\n                </div>', html.indexOf(`</span> ${heading}</h2>`)));
        expect(panel('SKILLS')).toContain('skill-row');
        expect(panel('CAREER')).toContain('career-entry');
        expect(panel('MAKING')).toContain('project-entry');
    });

    test('has a card per case, in order, each with its own link, title and summary', () => {
        const html = renderHome(topPage, SEED);
        const card = /<a class="work-entry" href="([^"]*)">\s*<span class="work-name">([^<]*)<\/span>\s*<span class="work-desc">([^<]*)<\/span>\s*<\/a>/g;
        const cards = [...html.matchAll(card)].map(([, href, title, summary]) => [href, title, summary]);
        expect(cards).toEqual(SEED.works.map((item) => [`/work/${item.slug}`, item.title, item.summary]));
        expect(html).toContain('<a class="ph-link" href="/work">');
    });

    test('loses the rule above the posts on other sites when there are none', () => {
        const html = renderHome(topPage, { ...SEED, profile: { ...SEED.profile, writing: [] } });
        expect(html).not.toContain('class="writing-elsewhere"');
        expect(html).toContain('<a class="link-row" href="/blog">');
    });

    test('is an error without a place for the entries, so a panel taken out or renamed is noticed', () => {
        expect(() => renderHome(topPage.replace('id="making"', ''), SEED)).toThrow('The top page has no #making');
    });

    test('keeps text from microCMS as text; only <wbr> in a title is markup', () => {
        const profile = toProfile({
            ...seed.profile,
            skills: [{ fieldId: 'skillItem', name: '<b>C & C++</b>', level: 50 }],
            writing: [{ fieldId: 'writingItem', title: 'A<wbr>B <img src=x>', url: 'https://example.com/?a=1&b="2"', date: '2026-01', site: '"site"' }],
        });
        const html = renderHome(topPage, { works: SEED.works, profile });
        expect(html).toContain('<span class="skill-name">&lt;b&gt;C&nbsp;&amp;&nbsp;C++&lt;/b&gt;</span>');
        expect(html).toContain('<span class="writing-title">A<wbr>B &lt;img src=x&gt;</span>');
        expect(html).toContain('href="https://example.com/?a=1&amp;b=&quot;2&quot;"');
        expect(html).not.toContain('<img src=x>');
    });
});

describe('reading microCMS', () => {
    afterEach(() => mock.restore());

    const env = { MICROCMS_SERVICE_DOMAIN: 'hidden-domain', MICROCMS_API_KEY: 'hidden-key' };

    test('reads every page of the works and the profile, with the read key, from microCMS only', async () => {
        const many = Array.from({ length: 101 }, (_, i) => ({ ...seed.works[0], id: `case-${String(i).padStart(3, '0')}`, order: 101 - i }));
        const fetched = spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
            const { pathname, searchParams } = new URL(url);
            if (pathname === '/api/v1/profile') return Response.json(seed.profile);
            const offset = Number(searchParams.get('offset'));
            return Response.json({ contents: many.slice(offset, offset + Number(searchParams.get('limit'))), totalCount: many.length });
        }) as unknown as typeof fetch);

        const { works, profile } = await fetchSiteContent(env);
        expect(works).toHaveLength(101);
        // In their 表示順, whatever order microCMS answered in
        expect(works[0]!.slug).toBe('case-100');
        expect(profile).toEqual(SEED.profile);
        expect(fetched).toHaveBeenCalledTimes(3);
        for (const [url, init] of fetched.mock.calls as unknown as [string, RequestInit][]) {
            expect(new URL(url).origin).toBe('https://hidden-domain.microcms.io');
            expect(init.headers).toEqual({ 'X-MICROCMS-API-KEY': 'hidden-key' });
            expect(init.redirect).toBe('error');
        }
        const works0 = new URL((fetched.mock.calls[0] as unknown as [string])[0]);
        expect(works0.pathname).toBe('/api/v1/works');
        expect(works0.searchParams.get('fields')).toBe('id,order,title,summary,problem,work,outcome');
    });

    test('says which variables are missing, and asks nothing of microCMS without them', async () => {
        const fetched = spyOn(globalThis, 'fetch');
        await expect(fetchSiteContent({})).rejects.toThrow('Missing MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.');
        await expect(fetchSiteContent({ ...env, MICROCMS_SERVICE_DOMAIN: 'example.com/#' })).rejects.toThrow('the subdomain only');
        expect(fetched).not.toHaveBeenCalled();
    });

    test('keeps the domain and the key out of its errors, and names the API that failed', async () => {
        spyOn(globalThis, 'fetch').mockImplementation((async (url: string) =>
            new URL(url).pathname.endsWith('/works')
                ? Response.json({ contents: seed.works, totalCount: seed.works.length })
                : Response.json({ message: 'hidden-domain: API not found with hidden-key' }, { status: 404 })) as unknown as typeof fetch);
        const refused = await fetchSiteContent(env).catch((error) => error);
        expect(refused).toBeInstanceOf(BlogSourceError);
        expect(refused.message).toStartWith('microCMS answered 404 for /profile.');
        expect(refused.message).toContain('Check that the profile API exists');
        expect(refused.message).not.toContain('hidden');

        mock.restore();
        spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new Error('Unable to connect to https://hidden-domain.microcms.io'), { code: 'ConnectionRefused' }));
        const unreachable = await fetchSiteContent(env).catch((error) => error);
        expect(unreachable.message).toMatch(/^No answer from microCMS for \/(works|profile) \(ConnectionRefused\)\.$/);

        mock.restore();
        spyOn(globalThis, 'fetch').mockImplementation((async () => new Response('<html>maintenance</html>')) as unknown as typeof fetch);
        const garbled = await fetchSiteContent(env).catch((error) => error);
        expect(garbled).toBeInstanceOf(BlogSourceError);
        expect(garbled.message).toMatch(/^microCMS answered \/(works|profile) with something that is not JSON\.$/);
    });
});

describe('what microCMS answers', () => {
    const profileWith = (key: string, items: unknown) => () => toProfile({ ...seed.profile, [key]: items });
    const item = (key: string, fields: Record<string, unknown>) => profileWith(key, [{ ...(seed.profile[key] as object[])[0], ...fields }]);

    test('a case needs a content ID that can be its URL, and there has to be one case at least', () => {
        for (const id of ['staffing-db', 'a1', 'vc-crm-2']) expect(id).toMatch(WORK_SLUG);
        for (const id of ['Staffing', 'staffing_db', '-a', 'a--b', '../x', '']) {
            expect(() => toWorks([{ ...seed.works[0], id }])).toThrow('cannot be a URL here');
        }
        expect(() => toWorks([])).toThrow('/works has no published content');
    });

    test('a case is split into paragraphs at its line breaks, blank lines or not', () => {
        const [work] = toWorks([{ ...seed.works[0], work: ' first\r\nsecond\n\n\n  third  \n' }]);
        expect(work!.work).toEqual(['first', 'second', 'third']);
    });

    test('cases sort by their 表示順, then by content ID', () => {
        const works = toWorks([
            { ...seed.works[0], id: 'c', order: 2 },
            { ...seed.works[0], id: 'b', order: 2 },
            { ...seed.works[0], id: 'a', order: 3 },
        ]);
        expect(works.map((work) => work.slug)).toEqual(['b', 'c', 'a']);
    });

    test('a career that goes on has no end year, and one cannot end before it starts', () => {
        expect(toProfile(seed.profile).career.map((entry) => entry.endYear)).toEqual([null, 2026, 2025, 2023, 2023, 2020]);
        expect(item('career', { endYear: null })().career[0]!.endYear).toBeNull();
        expect(item('career', { startYear: 2024, endYear: 2023 })).toThrow('endYear whole number between 2024 and 2100');
        expect(item('career', { startYear: 2024.5 })).toThrow(BlogSourceError);
    });

    test('a skill is between 0 and 100', () => {
        expect(item('skills', { level: 101 })).toThrow('level between 0 and 100');
        expect(item('skills', { level: '90' })).toThrow(BlogSourceError);
    });

    test('links lead to http(s) pages only', () => {
        expect(item('making', { url: 'javascript:alert(1)' })).toThrow('url that is not an http(s) URL');
        expect(item('making', { repoUrl: 'data:text/html,x' })).toThrow('repoUrl that is not an http(s) URL');
        expect(item('writing', { url: '/blog/abc' })).toThrow(BlogSourceError);
        expect(item('making', { repoUrl: '' })().making[0]!.repoUrl).toBeNull();
    });

    test('a post on another site gives its month, or its day', () => {
        expect(item('writing', { date: '2026.07' })).toThrow('2026-07 or 2024-10-04');
        expect(item('writing', { date: '2026-07-01T00:00:00.000Z' })).toThrow(BlogSourceError);
    });

    test('SKILLS, CAREER and MAKING need an entry at least; the posts on other sites may be none', () => {
        for (const key of ['skills', 'career', 'making']) {
            expect(profileWith(key, [])).toThrow(`/profile has no ${key}`);
            expect(profileWith(key, null)).toThrow(`/profile has no ${key}`);
        }
        expect(profileWith('writing', [])().writing).toEqual([]);
        expect(profileWith('writing', undefined)().writing).toEqual([]);
        expect(profileWith('skills', 'TypeScript')).toThrow('is not a list');
    });
});
