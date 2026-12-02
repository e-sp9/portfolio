import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { SiteContent } from './cms/content';
import { renderHome } from './cms/home';
import { SEED } from './cms/seed';

/** Two skills of the same name: each is a meter of its own, with its own value */
const TWINS: SiteContent = {
    ...SEED,
    profile: { ...SEED.profile, skills: [...SEED.profile.skills.slice(0, 6), { ...SEED.profile.skills[0]!, level: 10 }] },
};

let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
    const { outputs } = await Bun.build({ entrypoints: ['./index.html'], minify: true, splitting: true });
    const html = await outputs.find(output => output.path === './index.html')!.text();
    const assets = new Map(outputs.map(output => [output.path.slice(1), output]));
    server = Bun.serve({
        port: 0,
        fetch(request) {
            const { pathname, search } = new URL(request.url);
            if (pathname === '/') {
                const content = search === '?twins' ? TWINS : SEED;
                return new Response(renderHome(html, content), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            }
            const asset = assets.get(pathname);
            return asset ? new Response(asset) : new Response(null, { status: 404 });
        },
    });
    browser = await chromium.launch({ args: ['--no-sandbox'] });
}, 30_000);

afterAll(async () => {
    await browser?.close();
    server?.stop(true);
});

async function open(width: number, height: number, search = ''): Promise<Page> {
    const page = await browser!.newPage({ viewport: { width, height }, javaScriptEnabled: false });
    await page.route('https://**/*', route => route.abort());
    await page.goto(new URL(search, server!.url).href);
    return page;
}

interface Exposed {
    role: string;
    name: string;
    value?: number;
    min?: number;
    max?: number;
}

/**
 * What Chromium's accessibility tree gives assistive tech inside SKILLS, in order: every node
 * it does not ignore, the panel itself left out. A skill name that is also text of its own shows here.
 */
async function exposedSkills(page: Page): Promise<Exposed[]> {
    const cdp = await page.context().newCDPSession(page);
    try {
        const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#skills' });
        const { node } = await cdp.send('DOM.describeNode', { nodeId });
        const { nodes } = await cdp.send('Accessibility.getFullAXTree');
        const byId = new Map(nodes.map(ax => [ax.nodeId, ax]));
        const panel = nodes.find(ax => ax.backendDOMNodeId === node.backendNodeId)!;
        const exposed: Exposed[] = [];
        const visit = (ids: string[] = []) => {
            for (const ax of ids.map(id => byId.get(id)!)) {
                if (!ax.ignored) {
                    const property = (name: string) => ax.properties?.find(p => p.name === name)?.value.value as number | undefined;
                    const entry: Exposed = { role: String(ax.role?.value), name: String(ax.name?.value ?? '') };
                    if (ax.role?.value === 'meter') Object.assign(entry, { value: ax.value?.value, min: property('valuemin'), max: property('valuemax') });
                    exposed.push(entry);
                }
                visit(ax.childIds);
            }
        };
        visit(panel.childIds);
        return exposed;
    } finally {
        await cdp.detach();
    }
}

/** At most 768px wide, SKILLS shows its first seven (style.css) */
const shown = (width: number, content: SiteContent) => content.profile.skills.slice(0, width <= 768 ? 7 : undefined);
const asMeters = (skills: SiteContent['profile']['skills']): Exposed[] =>
    skills.map(({ name, level }) => ({ role: 'meter', name, value: level, min: 0, max: 100 }));

test('each skill shown reaches assistive tech once, as a meter named by its shown name, with its value from 0 to 100', async () => {
    for (const [width, height] of [[375, 812], [390, 844], [1280, 800], [1440, 900]] as const) {
        const page = await open(width, height);
        try {
            const skills = shown(width, SEED);
            // Nothing in the panel but the meters: no name read again as text of its own
            expect(await exposedSkills(page)).toEqual(asMeters(skills));

            const panel = page.locator('#skills');
            expect(await panel.getByRole('meter').count()).toBe(skills.length);
            for (const { name, level } of skills) {
                const meter = panel.getByRole('meter', { name, exact: true });
                expect(await meter.count()).toBe(1);
                expect(await meter.getAttribute('aria-valuenow')).toBe(String(level));
                expect(await meter.getAttribute('aria-valuemin')).toBe('0');
                expect(await meter.getAttribute('aria-valuemax')).toBe('100');
                expect(await meter.getAttribute('aria-label')).toBeNull();
            }
            // Each meter takes its name from the name shown in its own row
            const rows = await panel.locator('.skill-row').evaluateAll(rows => rows.map(row => {
                const name = row.querySelector('.skill-name')!;
                const bar = row.querySelector('[role="meter"]')!;
                return { labelledBy: bar.getAttribute('aria-labelledby'), id: name.id, hidden: name.getAttribute('aria-hidden') };
            }));
            expect(rows).toEqual(SEED.profile.skills.map((_, index) => ({ labelledBy: `skill-name-${index + 1}`, id: `skill-name-${index + 1}`, hidden: 'true' })));
        } finally {
            await page.close();
        }
    }
}, 30_000);

test('no two elements of the home page have the same id, and every aria-labelledby finds its one element', async () => {
    for (const search of ['', '?twins']) {
        const page = await open(1440, 900, search);
        try {
            const { ids, references } = await page.evaluate(() => ({
                ids: Array.from(document.querySelectorAll('[id]'), element => element.id),
                references: Array.from(document.querySelectorAll('[aria-labelledby]')).flatMap(element => element.getAttribute('aria-labelledby')!.split(/\s+/)),
            }));
            expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
            expect(references.length).toBeGreaterThan(0);
            for (const id of references) expect(ids.filter(other => other === id)).toEqual([id]);
        } finally {
            await page.close();
        }
    }
}, 30_000);

test('two skills of the same name are two meters, each with its own value', async () => {
    const page = await open(1440, 900, '?twins');
    try {
        expect(await exposedSkills(page)).toEqual(asMeters(TWINS.profile.skills));
        const meters = page.locator('#skills').getByRole('meter', { name: TWINS.profile.skills[0]!.name, exact: true });
        expect(await meters.evaluateAll(meters => meters.map(meter => meter.getAttribute('aria-valuenow')))).toEqual(['90', '10']);
    } finally {
        await page.close();
    }
}, 30_000);
