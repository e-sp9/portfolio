// ─────────────────────────────────────────────────────────────────────────────
// What the site shows besides the blog, kept in microCMS: the cases at /work
// (the `works` API, one content per case) and the rest of the top page (the
// `profile` API, one object). The build reads both once; nothing is written.
// The schemas are in cms/schema/, the content they started with in cms/seed/.
// ─────────────────────────────────────────────────────────────────────────────

import { BlogSourceError } from '../blog/microcms';

/** A case at /work, with a page of its own at /work/<slug> */
export interface Work {
    /** microCMS content ID. The page is at /work/<slug> */
    slug: string;
    /** The heading of the case */
    title: string;
    /** For the cards on /work and on the top page, and the description of the case page */
    summary: string;
    /** 先方の困りごと, one string per paragraph */
    problem: string[];
    /** やったこと */
    work: string[];
    /** いまどうなったか */
    outcome: string[];
}

export interface Skill {
    name: string;
    /** Length of the bar, in % */
    level: number;
}

export interface CareerEntry {
    startYear: number;
    /** Null while it goes on */
    endYear: number | null;
    role: string;
    company: string;
}

export interface MakingEntry {
    name: string;
    url: string;
    description: string;
    tech: string;
    /** A repository besides `url`, linked as REPO; null when there is none */
    repoUrl: string | null;
}

/** A post on another site, listed in the WRITING panel */
export interface WritingEntry {
    /** May hold <wbr>, where the title may break; nothing else is markup */
    title: string;
    url: string;
    /** 2026-07, or 2024-10-04 */
    date: string;
    /** Where it was published */
    site: string;
}

/** The closing section of /work: how the cases are run */
export interface Operations {
    title: string;
    paragraphs: string[];
}

export interface Profile {
    skills: Skill[];
    career: CareerEntry[];
    making: MakingEntry[];
    writing: WritingEntry[];
    operations: Operations;
}

export interface SiteContent {
    works: Work[];
    profile: Profile;
}

type Env = Record<string, string | undefined>;

/** What a case's content ID may be: it becomes a file name and the URL /work/<slug>, which analytics.ts counts as a case page */
export const WORK_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Content IDs the static assets give a meaning of their own, so a case cannot have them:
 * work/404.html would be served for every missing /work/… (not_found_handling in wrangler.jsonc),
 * and work/index.html at /work/ (html_handling).
 */
export const RESERVED_SLUGS = ['404', 'index'];

const WORKS = 'works';
const PROFILE = 'profile';
const WORK_FIELDS = 'id,publishedAt,order,title,summary,problem,work,outcome';
const PAGE_SIZE = 100;

/**
 * Reads one API of microCMS and returns its JSON. Errors name the API and never the URL,
 * so the service domain and the key stay out of logs. blog/microcms.ts reads the posts the same way.
 */
async function read(env: Env, endpoint: string, query: URLSearchParams): Promise<unknown> {
    const domain = env.MICROCMS_SERVICE_DOMAIN;
    const apiKey = env.MICROCMS_API_KEY;
    if (!domain || !apiKey) {
        const missing = ['MICROCMS_SERVICE_DOMAIN', 'MICROCMS_API_KEY'].filter((name) => !env[name]).join(' and ');
        throw new BlogSourceError(
            `Missing ${missing}. The top page and /work are built from microCMS: ` +
            'set both variables in .env, or as GitHub Secrets for the deploy workflow.',
        );
    }
    // The key is only ever sent to <domain>.microcms.io
    if (!/^[a-z0-9-]+$/i.test(domain)) {
        throw new BlogSourceError('MICROCMS_SERVICE_DOMAIN must be the subdomain only: the "xxx" of xxx.microcms.io.');
    }
    let response: Response;
    try {
        response = await fetch(`https://${domain}.microcms.io/api/v1/${endpoint}?${query}`, {
            headers: { 'X-MICROCMS-API-KEY': apiKey },
            // A redirect would take the key to another host
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
        });
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        throw new BlogSourceError(`No answer from microCMS for /${endpoint} (${typeof code === 'string' ? code : (error as Error).name}).`);
    }
    if (!response.ok) {
        // microCMS explains itself in `message`, quoted as one short line without the domain or the key
        const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
        const message = typeof body?.message === 'string'
            ? body.message.replaceAll(domain, '***').replaceAll(apiKey, '***').replace(/\s+/g, ' ').trim().slice(0, 200)
            : '';
        const said = message && ` It said: ${message.replace(/\.?$/, '.')}`;
        const check = [401, 403, 404].includes(response.status)
            ? ` Check that the ${endpoint} API exists, that its content is published, and that MICROCMS_API_KEY may GET it.`
            : '';
        throw new BlogSourceError(`microCMS answered ${response.status} for /${endpoint}.${said}${check}`);
    }
    return response.json().catch(() => {
        throw new BlogSourceError(`microCMS answered /${endpoint} with something that is not JSON.`);
    });
}

// ─── Checking what microCMS answered ─────────────────────────────────────────
// The answers become HTML, so every value is checked for what the pages need.
// A value that does not fit stops the build with the place it was found.

type Fields = Record<string, unknown>;

function fields(value: unknown, where: string): Fields {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new BlogSourceError(`${where} is not an object.`);
    return value as Fields;
}

function given(value: unknown): boolean {
    return value !== undefined && value !== null && value !== '';
}

function text(item: Fields, key: string, where: string): string {
    const value = item[key];
    if (typeof value !== 'string' || value.trim() === '') throw new BlogSourceError(`${where} has no ${key}.`);
    return value.trim();
}

/** A text area, one paragraph per line; empty lines are left out */
function paragraphs(item: Fields, key: string, where: string): string[] {
    return text(item, key, where).split(/\s*\n\s*/).filter(Boolean);
}

function number(item: Fields, key: string, where: string, min: number, max: number, integer = false): number {
    const value = item[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
        throw new BlogSourceError(`${where} has no ${key} ${integer ? 'whole number ' : ''}between ${min} and ${max}.`);
    }
    return value;
}

/** A link to another site: http or https, nothing a browser would run */
function link(item: Fields, key: string, where: string): string {
    const value = text(item, key, where);
    let url: URL | undefined;
    try {
        url = new URL(value);
    } catch {}
    if (!url || !['https:', 'http:'].includes(url.protocol)) throw new BlogSourceError(`${where} has a ${key} that is not an http(s) URL.`);
    return value;
}

function list(value: unknown, where: string): unknown[] {
    // microCMS answers an empty repeater with [] or null, or leaves it out
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw new BlogSourceError(`${where} is not a list.`);
    return value;
}

/** The entries of a repeater; `atLeastOne` for the panels that are not designed to stand empty */
function entries<T>(profile: Fields, key: string, atLeastOne: boolean, toEntry: (item: Fields, where: string) => T): T[] {
    const items = list(profile[key], `/${PROFILE} ${key}`).map((item, index) => {
        const where = `/${PROFILE} ${key}[${index}]`;
        return toEntry(fields(item, where), where);
    });
    if (atLeastOne && items.length === 0) throw new BlogSourceError(`/${PROFILE} has no ${key}: its panel on the top page needs at least one.`);
    return items;
}

const YEAR = [1900, 2100] as const;

/** A month (2026-07) or a day (2024-10-04) that is on the calendar */
function monthOrDay(item: Fields, key: string, where: string): string {
    const value = text(item, key, where);
    const [, year, month, day] = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value) ?? [];
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day ?? 1)));
    const real = year !== undefined && date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1
        && date.getUTCDate() === Number(day ?? 1);
    if (!real) throw new BlogSourceError(`${where} has a ${key} that is not a month like 2026-07 or a day like 2024-10-04 on the calendar.`);
    return value;
}

/** The profile as microCMS answers GET /api/v1/profile */
export function toProfile(answer: unknown): Profile {
    const profile = fields(answer, `/${PROFILE}`);
    return {
        skills: entries(profile, 'skills', true, (item, where) => ({
            name: text(item, 'name', where),
            level: number(item, 'level', where, 0, 100),
        })),
        career: entries(profile, 'career', true, (item, where) => {
            const startYear = number(item, 'startYear', where, ...YEAR, true);
            const endYear = given(item.endYear) ? number(item, 'endYear', where, startYear, YEAR[1], true) : null;
            return { startYear, endYear, role: text(item, 'role', where), company: text(item, 'company', where) };
        }),
        making: entries(profile, 'making', true, (item, where) => ({
            name: text(item, 'name', where),
            url: link(item, 'url', where),
            description: text(item, 'description', where),
            tech: text(item, 'tech', where),
            repoUrl: given(item.repoUrl) ? link(item, 'repoUrl', where) : null,
        })),
        writing: entries(profile, 'writing', false, (item, where) => ({
            title: text(item, 'title', where),
            url: link(item, 'url', where),
            date: monthOrDay(item, 'date', where),
            site: text(item, 'site', where),
        })),
        operations: {
            title: text(profile, 'operationsTitle', `/${PROFILE}`),
            paragraphs: paragraphs(profile, 'operations', `/${PROFILE}`),
        },
    };
}

/** The cases as microCMS lists them, in their 表示順 (order). Content IDs break ties. None is fine: the pages say there is none yet. */
export function toWorks(contents: unknown[]): Work[] {
    const seen = new Set<string>();
    const works = contents.map((content, index) => {
        const item = fields(content, `/${WORKS} [${index}]`);
        const slug = item.id;
        if (typeof slug !== 'string' || !WORK_SLUG.test(slug)) {
            throw new BlogSourceError(
                `/${WORKS} has the content ID ${JSON.stringify(slug)}, which cannot be a URL here: use lowercase letters, digits and hyphens (staffing-db).`,
            );
        }
        if (RESERVED_SLUGS.includes(slug)) {
            throw new BlogSourceError(`/${WORKS} has the content ID ${JSON.stringify(slug)}, which the site keeps for itself: use another (not ${RESERVED_SLUGS.join(' or ')}).`);
        }
        if (seen.has(slug)) throw new BlogSourceError(`/${WORKS} lists the content ID ${JSON.stringify(slug)} twice.`);
        seen.add(slug);
        const where = `/${WORKS}/${slug}`;
        return {
            order: number(item, 'order', where, 1, Number.MAX_SAFE_INTEGER),
            work: {
                slug,
                title: text(item, 'title', where),
                summary: text(item, 'summary', where),
                problem: paragraphs(item, 'problem', where),
                work: paragraphs(item, 'work', where),
                outcome: paragraphs(item, 'outcome', where),
            },
        };
    });
    return works
        .sort((a, b) => a.order - b.order || (a.work.slug < b.work.slug ? -1 : 1))
        .map(({ work }) => work);
}

/**
 * Whether a content has ever been published. A key allowed to read every draft also gets the ones
 * never published, which have no publishedAt; an empty one counts as none.
 */
function published(content: unknown): boolean {
    const publishedAt = (content as Fields | null)?.publishedAt;
    return typeof publishedAt === 'string' && publishedAt.trim() !== '';
}

/**
 * Checks the whole list as microCMS gave it, drafts included, before any is left out: every
 * content an object with a content ID, and no ID twice. A draft that shares its ID with a
 * published case, or something in the list that is not a content, means the list cannot be trusted.
 */
function wholeList(contents: unknown[]): Fields[] {
    const seen = new Set<string>();
    return contents.map((content, index) => {
        const item = fields(content, `/${WORKS} [${index}]`);
        if (typeof item.id !== 'string' || item.id === '') throw new BlogSourceError(`/${WORKS} [${index}] has no content ID.`);
        if (seen.has(item.id)) throw new BlogSourceError(`/${WORKS} lists the content ID ${JSON.stringify(item.id)} twice.`);
        seen.add(item.id);
        return item;
    });
}

/**
 * Fetches every published case, page by page. The list has to come whole: when microCMS answers
 * with something else than a list, or with fewer or more contents than its totalCount, or with a
 * totalCount that changes from one page to the next, nothing is used and the build stops.
 */
export async function fetchWorks(env: Env = process.env): Promise<Work[]> {
    const contents: unknown[] = [];
    let total: number | undefined;
    for (;;) {
        const query = new URLSearchParams({ fields: WORK_FIELDS, orders: 'order', limit: String(PAGE_SIZE), offset: String(contents.length) });
        const page = fields(await read(env, WORKS, query), `/${WORKS}`);
        if (!Array.isArray(page.contents) || !Number.isInteger(page.totalCount) || (page.totalCount as number) < 0) {
            throw new BlogSourceError(`microCMS answered /${WORKS} without a list of contents and a totalCount.`);
        }
        if (total !== undefined && page.totalCount !== total) {
            throw new BlogSourceError(`/${WORKS} changed while it was being read (${total} contents, then ${page.totalCount}). The next build reads it again.`);
        }
        total = page.totalCount as number;
        contents.push(...page.contents);
        if (contents.length > total || (page.contents.length === 0 && contents.length < total)) {
            throw new BlogSourceError(`microCMS listed ${contents.length} of the ${total} contents of /${WORKS}. The next build reads it again.`);
        }
        // Drafts that were never published come only to a key allowed to read every draft; they are left out,
        // once the list as a whole has been checked
        if (contents.length === total) return toWorks(wholeList(contents).filter(published));
    }
}

export async function fetchProfile(env: Env = process.env): Promise<Profile> {
    const answer = await read(env, PROFILE, new URLSearchParams());
    if (!published(answer)) throw new BlogSourceError(`/${PROFILE} has never been published: publish it in microCMS.`);
    return toProfile(answer);
}

/** Both APIs, read once for everything a build writes from them */
export async function fetchSiteContent(env: Env = process.env): Promise<SiteContent> {
    const [works, profile] = await Promise.all([fetchWorks(env), fetchProfile(env)]);
    return { works, profile };
}
