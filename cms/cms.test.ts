import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlogSourceError } from '../blog/microcms';
import { buildFromCms } from './build';
import { fetchSiteContent, fetchWorks, RESERVED_SLUGS, toProfile, toWorks, WORK_SLUG } from './content';
import { NO_WORK, isSameSite, renderCareer, renderHome, renderMaking, renderSkill, renderWork, renderWriting, skillRows } from './home';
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

/** As microCMS answers: a content that has been published has a publishedAt */
const PUBLISHED = { publishedAt: '2026-11-29T00:00:00.000Z' };
const env = { MICROCMS_SERVICE_DOMAIN: 'hidden-domain', MICROCMS_API_KEY: 'hidden-key' };

/** microCMS answering each API from `answers`, a list in pages as it does; returns the requests */
function microcms(answers: Record<string, unknown>): ReturnType<typeof spyOn> {
    return spyOn(globalThis, 'fetch').mockImplementation((async (url: string) => {
        const { pathname, searchParams } = new URL(url);
        const answer = answers[pathname.replace('/api/v1/', '')];
        if (answer === undefined) return Response.json({ message: 'API not found.' }, { status: 404 });
        if (!Array.isArray(answer)) return Response.json(answer);
        const offset = Number(searchParams.get('offset') ?? 0);
        return Response.json({ contents: answer.slice(offset, offset + Number(searchParams.get('limit') ?? 10)), totalCount: answer.length });
    }) as unknown as typeof fetch);
}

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
        expect(schemas.profile.apiFields.map((field) => field.fieldId)).toEqual(['skills', 'career', 'making', 'writing']);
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
        expect(renderSkill(skills[5]!, 5)).toBe(`                        <div class="skill-row">
                            <span class="skill-name" id="skill-name-6" aria-hidden="true">React Native</span>
                            <div class="skill-bar" role="meter" aria-labelledby="skill-name-6" aria-valuemin="0" aria-valuemax="100" aria-valuenow="60">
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
                            <span class="work-name">大手人材会社向けの人材紹介データベース<span class="title-arrow" aria-hidden="true"></span></span>
                            <span class="work-desc">人材紹介業務の基幹システムを、業務フローの標準化と並行して開発した。</span>
                        </a>`);
        expect(renderMaking(making[0]!)).toBe(`                        <div class="project-entry">
                            <a class="project-name" href="https://yokocho.build" target="_blank">Build Guide Yokocho</a>
                            <div class="project-desc">自作キーボードのビルドガイドを横断的に集めるポータル。</div>
                            <div class="project-tech">Astro / TypeScript<a class="project-repo" href="https://github.com/e-sp9/build-guide-yokocho" target="_blank">REPO</a></div>
                        </div>`);
        expect(renderMaking(making[1]!)).toContain('<div class="project-tech">Kailh Choc V2 / XIAO nRF52840 / RMK (Rust)</div>');
        // A page of this site opens in the same tab (the keyboard's page, /omnis)
        expect(renderMaking({ ...making[0]!, name: 'OMNIS Keyboard', url: 'https://e-sp9.dev/omnis', repoUrl: 'https://github.com/e-sp9/omnis-keyboard' })).toBe(`                        <div class="project-entry">
                            <a class="project-name" href="https://e-sp9.dev/omnis">OMNIS Keyboard</a>
                            <div class="project-desc">自作キーボードのビルドガイドを横断的に集めるポータル。</div>
                            <div class="project-tech">Astro / TypeScript<a class="project-repo" href="https://github.com/e-sp9/omnis-keyboard" target="_blank">REPO</a></div>
                        </div>`);
        expect(renderWriting(writing[2]!)).toBe(`                            <a class="writing-entry" href="https://blog.microcms.io/api-grouping" target="_blank" rel="noopener">
                                <span class="writing-title">APIをグルーピング<wbr>できるようになりました<span class="title-arrow" aria-hidden="true"></span></span>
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
        const card = /<a class="work-entry" href="([^"]*)">\s*<span class="work-name">([^<]*)<span class="title-arrow" aria-hidden="true"><\/span><\/span>\s*<span class="work-desc">([^<]*)<\/span>\s*<\/a>/g;
        const cards = [...html.matchAll(card)].map(([, href, title, summary]) => [href, title, summary]);
        expect(cards).toEqual(SEED.works.map((item) => [`/work/${item.slug}`, item.title, item.summary]));
        expect(html).toContain('<a class="ph-link" href="/work">');
    });

    test('sets SKILLS in as many rows as half the skills, rounded up, for the two columns of wide screens', () => {
        expect([1, 2, 9, 10, 11, 12, 13].map(skillRows)).toEqual([1, 1, 5, 5, 6, 6, 7]);
        expect(renderHome(topPage, SEED)).toContain('<div class="pc" id="skills" style="--skill-rows: 5">');
        const eleven = { ...SEED.profile, skills: [...SEED.profile.skills, { name: 'Zig', level: 20 }] };
        expect(renderHome(topPage, { ...SEED, profile: eleven })).toContain('<div class="pc" id="skills" style="--skill-rows: 6">');
        // The CSS takes the rows from there, five when the build has not set them
        expect(topPage).toContain('<div class="pc" id="skills"></div>');
    });

    test('says there is no case yet when there is none', () => {
        const html = renderHome(topPage, { ...SEED, works: [] });
        expect(html).toContain(`<div class="pc" id="works">\n${NO_WORK}\n                    </div>`);
        expect(NO_WORK).toContain('<span class="work-desc">まだありません。</span>');
        expect(html).not.toContain('class="work-entry"');
    });

    test('loses the rule above the posts on other sites when there are none', () => {
        const html = renderHome(topPage, { ...SEED, profile: { ...SEED.profile, writing: [] } });
        expect(html).not.toContain('class="writing-elsewhere"');
        expect(html).toContain('<a class="link-row" href="/blog">');
    });

    test('names each skill meter by the name shown in its row, under an id no other element of the page has', () => {
        // Two skills of the same name still get an id each
        const twins = { ...SEED.profile, skills: [...SEED.profile.skills, { ...SEED.profile.skills[0]!, level: 10 }] };
        for (const profile of [SEED.profile, twins]) {
            const html = renderHome(topPage, { ...SEED, profile });
            const ids: string[] = [];
            const meters: { labelledBy: string | null; label: string | null; now: string | null }[] = [];
            const names = new Map<string, string>();
            let name: string | undefined;
            new HTMLRewriter()
                .on('[id]', { element: (element) => void ids.push(element.getAttribute('id')!) })
                .on('#skills .skill-name', {
                    element(element) {
                        expect(element.getAttribute('aria-hidden')).toBe('true');
                        name = element.getAttribute('id')!;
                        names.set(name, '');
                    },
                    text(text) {
                        names.set(name!, names.get(name!)! + text.text);
                    },
                })
                .on('#skills [role="meter"]', {
                    element: (element) => void meters.push({
                        labelledBy: element.getAttribute('aria-labelledby'),
                        label: element.getAttribute('aria-label'),
                        now: element.getAttribute('aria-valuenow'),
                    }),
                })
                .transform(html);

            expect(new Set(ids).size).toBe(ids.length);
            expect(meters).toEqual(profile.skills.map(({ level }, index) => ({ labelledBy: `skill-name-${index + 1}`, label: null, now: String(level) })));
            expect([...names.entries()]).toEqual(profile.skills.map(({ name }, index) => [`skill-name-${index + 1}`, name]));
        }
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
        expect(html).toContain('<span class="skill-name" id="skill-name-1" aria-hidden="true">&lt;b&gt;C &amp; C++&lt;/b&gt;</span>');
        expect(html).toContain('<span class="writing-title">A<wbr>B &lt;img src=x&gt;<span class="title-arrow" aria-hidden="true"></span></span>');
        expect(html).toContain('href="https://example.com/?a=1&amp;b=&quot;2&quot;"');
        expect(html).not.toContain('<img src=x>');
    });
});

describe('reading microCMS', () => {
    afterEach(() => mock.restore());

    test('reads every page of the works and the profile, with the read key, from microCMS only', async () => {
        const many = Array.from({ length: 101 }, (_, i) => ({ ...seed.works[0], ...PUBLISHED, id: `case-${String(i).padStart(3, '0')}`, order: 101 - i }));
        const fetched = microcms({ works: many, profile: { ...seed.profile, ...PUBLISHED } });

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
        expect(works0.searchParams.get('fields')).toBe('id,publishedAt,order,title,summary,problem,work,outcome');
    });

    test('leaves out what has never been published, which only a key allowed to read every draft gets', async () => {
        const [first, second] = seed.works;
        for (const unpublished of [{ publishedAt: undefined }, { publishedAt: null }, { publishedAt: '' }, { publishedAt: ' ' }]) {
            microcms({ works: [{ ...first, ...PUBLISHED }, { ...second, ...unpublished }], profile: { ...seed.profile, ...PUBLISHED } });
            expect((await fetchSiteContent(env)).works.map((work) => work.slug)).toEqual([first!.id as string]);
            mock.restore();

            microcms({ works: [], profile: { ...seed.profile, ...unpublished } });
            await expect(fetchSiteContent(env)).rejects.toThrow('/profile has never been published');
            mock.restore();
        }
    });

    test('checks the whole list, drafts included, before it leaves the drafts out', async () => {
        const [first] = seed.works;
        // Something in the list that is not a content: it does not pass for a draft
        for (const contents of [[null], [{ ...first, ...PUBLISHED }, null], ['staffing-db']]) {
            spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents, totalCount: contents.length }));
            await expect(fetchWorks(env)).rejects.toThrow('is not an object');
            mock.restore();
        }
        spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ contents: [{ ...first, ...PUBLISHED, id: undefined }], totalCount: 1 }));
        await expect(fetchWorks(env)).rejects.toThrow('/works [0] has no content ID.');
        mock.restore();
        // The same content ID once published and once as a draft
        microcms({ works: [{ ...first, ...PUBLISHED }, { ...first, publishedAt: undefined }] });
        await expect(fetchWorks(env)).rejects.toThrow(`/works lists the content ID ${JSON.stringify(first!.id)} twice.`);
    });

    test('takes no case as no case, when microCMS says there is none', async () => {
        microcms({ works: [] });
        expect(await fetchWorks(env)).toEqual([]);
    });

    test('stops unless the list of cases comes whole', async () => {
        const works = seed.works.map((work, i) => ({ ...work, ...PUBLISHED, id: `case-${i}` }));
        const answering = (answer: (offset: number) => unknown) =>
            spyOn(globalThis, 'fetch').mockImplementation((async (url: string) =>
                Response.json(answer(Number(new URL(url).searchParams.get('offset'))))) as unknown as typeof fetch);
        const failure = async () => (await fetchWorks(env).catch((error) => error)) as Error;

        answering(() => ({ totalCount: 2 }));
        expect((await failure()).message).toBe('microCMS answered /works without a list of contents and a totalCount.');
        mock.restore();
        answering(() => ({ contents: works }));
        expect((await failure()).message).toBe('microCMS answered /works without a list of contents and a totalCount.');
        mock.restore();
        // One fewer than it says it has, then nothing more
        answering((offset) => ({ contents: offset === 0 ? works.slice(0, 1) : [], totalCount: 2 }));
        expect((await failure()).message).toBe('microCMS listed 1 of the 2 contents of /works. The next build reads it again.');
        mock.restore();
        answering(() => ({ contents: works, totalCount: 1 }));
        expect((await failure()).message).toBe('microCMS listed 2 of the 1 contents of /works. The next build reads it again.');
        mock.restore();
        // A case added between two pages: the count moves
        const many = Array.from({ length: 100 }, (_, i) => ({ ...works[0], id: `case-${i}` }));
        answering((offset) => ({ contents: offset === 0 ? many : [works[1]], totalCount: offset === 0 ? 101 : 102 }));
        expect((await failure()).message).toBe('/works changed while it was being read (101 contents, then 102). The next build reads it again.');
        mock.restore();
        // A case moved up between two pages: the same one twice
        answering((offset) => ({ contents: offset === 0 ? many : [many[99]], totalCount: 101 }));
        expect((await failure()).message).toBe('/works lists the content ID "case-99" twice.');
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
                ? Response.json({ contents: [], totalCount: 0 })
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

    test('a case needs a content ID that can be its URL, and one the static assets do not keep for themselves', () => {
        for (const id of ['staffing-db', 'a1', 'vc-crm-2', '4040', 'index-2']) expect(toWorks([{ ...seed.works[0], id }])[0]!.slug).toBe(id);
        for (const id of ['Staffing', 'staffing_db', '-a', 'a--b', '../x', '']) {
            expect(() => toWorks([{ ...seed.works[0], id }])).toThrow('cannot be a URL here');
        }
        // work/404.html would answer every missing /work/…, and work/index.html would be /work/
        expect(RESERVED_SLUGS).toEqual(['404', 'index']);
        for (const id of RESERVED_SLUGS) expect(() => toWorks([{ ...seed.works[0], id }])).toThrow('which the site keeps for itself');
        expect(WORK_SLUG.test('404')).toBe(true);
        expect(toWorks([])).toEqual([]);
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

    test('a post on another site gives its month, or its day, as on the calendar', () => {
        for (const date of ['2026-07', '2024-10-04', '2024-02-29', '2026-12-31']) expect(item('writing', { date })().writing[0]!.date).toBe(date);
        for (const date of ['2026.07', '2026-07-01T00:00:00.000Z', '2026-13', '2026-00', '2026-02-31', '2025-02-29', '2026-04-31', '2026-07-00', '2026-7']) {
            expect(item('writing', { date })).toThrow('not a month like 2026-07 or a day like 2024-10-04 on the calendar');
        }
    });

    test('the date the schema lets in is the one the build takes, but for days a month does not have', () => {
        const writing = schemas.profile.customFields.find((custom) => custom.fieldId === 'writingItem')!;
        const pattern = (writing.fields.find((field) => field.fieldId === 'date') as unknown as { patternMatchValidation: { regexp: { pattern: string } } })
            .patternMatchValidation.regexp.pattern;
        const allowed = new RegExp(pattern);
        for (const date of ['2026-07', '2024-10-04', '2026-02-31']) expect(date).toMatch(allowed);
        for (const date of ['2026-13', '2026-00', '2026-07-32', '2026-07-00', '2026.07']) expect(date).not.toMatch(allowed);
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

    test('fields the site does not read may stay in the profile, or be deleted: the section /work used to end with', () => {
        const kept = { ...seed.profile, operationsTitle: 'この2件を支えているボット運用', operations: '窓口のGrok Bot\n\n二段落目' };
        expect(toProfile(kept)).toEqual(SEED.profile);
        expect(toProfile({ ...kept, operationsTitle: '', operations: null })).toEqual(SEED.profile);
        expect(toProfile(seed.profile)).toEqual(SEED.profile);
        expect(Object.keys(SEED.profile).sort()).toEqual(['career', 'making', 'skills', 'writing']);
    });
});

describe('build', () => {
    let dist: string;
    const post = { id: 'post1', title: 'A post', content: '<p>c</p>', publishedAt: '2026-11-01T00:00:00.000Z', category: { name: 'テクノロジー', slug: 'technology' }, tags: [] };

    beforeEach(async () => {
        dist = await mkdtemp(join(tmpdir(), 'cms-build-'));
        spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(async () => {
        mock.restore();
        await rm(dist, { recursive: true, force: true });
    });

    test('reads each API once and writes the blog, /work and the panels of the top page from it', async () => {
        const fetched = microcms({
            blogs: [post],
            works: seed.works.map((work) => ({ ...work, ...PUBLISHED })),
            profile: { ...seed.profile, ...PUBLISHED },
        });
        await Bun.write(join(dist, 'index.html'), Bun.file(join(import.meta.dir, '../index.html')));

        await buildFromCms(env, dist);
        const read = (fetched.mock.calls as unknown as [string][]).map(([url]) => new URL(url).pathname).sort();
        expect(read).toEqual(['/api/v1/blogs', '/api/v1/profile', '/api/v1/works']);
        const files = await readdir(dist, { recursive: true });
        for (const file of ['blog.html', 'blog/post1.html', 'work.html', 'work/staffing-db.html', 'work/vc-crm.html', 'sitemap.xml', 'llms.txt']) {
            expect(files).toContain(file);
        }
        // The sitemap lists the cases /work has pages for, from the same read
        const sitemap = await Bun.file(join(dist, 'sitemap.xml')).text();
        for (const work of SEED.works) expect(sitemap).toContain(`<loc>https://e-sp9.dev/work/${work.slug}</loc>`);
        expect(await Bun.file(join(dist, 'index.html')).text()).toContain('<span class="skill-name" id="skill-name-1" aria-hidden="true">TypeScript</span>');
    });

    test('a profile that still has the fields of the section /work used to end with builds the same files as one without them', async () => {
        const profiles = { without: seed.profile, with: { ...seed.profile, operationsTitle: 'この2件を支えているボット運用', operations: '窓口のGrok Bot' } };
        const built: Record<string, Map<string, string>> = {};
        for (const [name, profile] of Object.entries(profiles)) {
            // Each build starts from an empty place of its own, so a file one of them leaves out shows
            const out = join(dist, name);
            mock.restore();
            spyOn(console, 'log').mockImplementation(() => {});
            microcms({ blogs: [post], works: seed.works.map((work) => ({ ...work, ...PUBLISHED })), profile: { ...profile, ...PUBLISHED } });
            await Bun.write(join(out, 'index.html'), Bun.file(join(import.meta.dir, '../index.html')));
            await buildFromCms(env, out);
            const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
            built[name] = new Map(await Promise.all(files.map(async (entry) => {
                const path = join(entry.parentPath, entry.name);
                return [path.slice(out.length + 1), await Bun.file(path).text()] as const;
            })));
        }
        const { without, with: kept } = built as Record<keyof typeof profiles, Map<string, string>>;
        for (const file of ['index.html', 'work.html', 'work/staffing-db.html', 'work/vc-crm.html', 'llms.txt', 'sitemap.xml']) expect(without.has(file)).toBe(true);
        expect([...kept.keys()].sort()).toEqual([...without.keys()].sort());
        for (const [file, text] of without) {
            expect(kept.get(file)).toBe(text);
            expect(text).not.toContain('ボット運用');
            expect(text).not.toContain('Grok Bot');
        }
    });

    test('without the credentials, stops and names them, and writes nothing', async () => {
        const fetched = spyOn(globalThis, 'fetch');
        await expect(buildFromCms({}, dist)).rejects.toThrow('Missing MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.');
        expect(fetched).not.toHaveBeenCalled();
        expect(await readdir(dist)).toEqual([]);
    });

    test('when the works or the profile cannot be read, stops before it writes anything', async () => {
        microcms({ blogs: [post], works: seed.works.map((work) => ({ ...work, ...PUBLISHED })) });
        await Bun.write(join(dist, 'work/staffing-db.html'), 'left by an earlier build');
        await Bun.write(join(dist, 'index.html'), 'bundled');

        const error = await buildFromCms(env, dist).catch((reason) => reason);
        expect(error).toBeInstanceOf(BlogSourceError);
        expect(error.message).toStartWith('microCMS answered 404 for /profile.');
        expect((await readdir(dist, { recursive: true })).sort()).toEqual(['index.html', 'work', 'work/staffing-db.html']);
        expect(await Bun.file(join(dist, 'index.html')).text()).toBe('bundled');
    });
});

test('a MAKING link to a page of this site opens in the same tab, any other in a new one', () => {
    for (const url of ['/omnis', '/', '/blog/a?b=c#d', 'https://e-sp9.dev', 'https://e-sp9.dev/', 'https://e-sp9.dev/omnis', 'https://E-SP9.dev/omnis', 'https://e-sp9.dev:443/omnis?x=1']) {
        expect([url, isSameSite(url)]).toEqual([url, true]);
    }
    for (const url of ['//evil.example/omnis', '/\\evil.example', 'https://e-sp9.dev.evil.example/omnis', 'https://evil.example/https://e-sp9.dev',
        'http://e-sp9.dev/omnis', 'https://www.e-sp9.dev/omnis', 'https://esp-9.dev/omnis', 'https://e-sp9.dev:8443/', 'omnis', 'mailto:a@e-sp9.dev', 'javascript:alert(1)', '']) {
        expect([url, isSameSite(url)]).toEqual([url, false]);
    }
});
