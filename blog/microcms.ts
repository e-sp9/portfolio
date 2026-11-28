// ─────────────────────────────────────────────────────────────────────────────
// microCMS — where the blog posts live. They are fetched at build time only,
// so the API key never reaches the browser or the Worker. The build only reads:
// a post's images are whatever is set in microCMS, used as they are.
// ─────────────────────────────────────────────────────────────────────────────

export interface Post {
    /** microCMS content ID; the article is served at /blog/<id> */
    id: string;
    title: string;
    /** Summary shown on the card, in the meta description and in the feed */
    description: string;
    /** Article body as rich-editor HTML */
    content: string;
    /** ISO 8601 */
    publishedAt: string;
    /** ISO 8601, last published revision */
    revisedAt: string;
    /** Category slug (e.g. technology), shown uppercase */
    category: string | null;
    tags: string[];
    /** The eyecatch, shown on the card and above the title; null when the post has none */
    eyecatch: MediaImage | null;
    /** The picture of a shared link (og:image), never shown on the page; null when the post has none */
    ogImage: MediaImage | null;
}

/** An image field of a post: an image in the microCMS media library */
export interface MediaImage {
    url: string;
    /** Size of the image in px; 0 when microCMS does not give it */
    width: number;
    height: number;
}

/** A problem with the content source, worded so it can be printed as is */
export class BlogSourceError extends Error {
    override name = 'BlogSourceError';
}

interface ApiPost {
    id: string;
    title: string;
    description?: string;
    content?: string;
    publishedAt: string;
    revisedAt?: string;
    category?: { name?: string; slug?: string } | null;
    tags?: { name: string }[];
    // microCMS leaves an empty image field out of the answer
    eyecatch?: ApiImage | null;
    ogImage?: ApiImage | null;
}

interface ApiImage {
    url?: string;
    width?: number;
    height?: number;
}

interface ApiList {
    contents: ApiPost[];
    totalCount: number;
}

const ENDPOINT = 'blogs';
const FIELDS = 'id,title,description,content,publishedAt,revisedAt,category.name,category.slug,tags.name,eyecatch,ogImage';
const PAGE_SIZE = 100;

/** What a content ID may be made of. It becomes a file name and a URL path. */
const POST_ID = /^[\w-]+$/;

type Env = Record<string, string | undefined>;

interface Access {
    domain: string;
    apiKey: string;
}

/** Names of the credentials that are not set. They are kept in the local .env and in GitHub Secrets. */
function missingCredentials(env: Env): string[] {
    return ['MICROCMS_SERVICE_DOMAIN', 'MICROCMS_API_KEY'].filter((name) => !env[name]);
}

/** The service domain with the key, or the error that says what is wrong with them. */
function access(env: Env): Access {
    const domain = env.MICROCMS_SERVICE_DOMAIN;
    const apiKey = env.MICROCMS_API_KEY;
    if (!domain || !apiKey) {
        throw new BlogSourceError(
            `Missing ${missingCredentials(env).join(' and ')}. The blog is built from microCMS: ` +
            'set both variables in .env, or as GitHub Secrets for the deploy workflow.',
        );
    }
    // The key is only ever sent to <domain>.microcms.io
    if (!/^[a-z0-9-]+$/i.test(domain)) {
        throw new BlogSourceError('MICROCMS_SERVICE_DOMAIN must be the subdomain only: the "xxx" of xxx.microcms.io.');
    }
    return { domain, apiKey };
}

/** Fetches every published post, newest first. */
export async function fetchPosts(env: Env = process.env): Promise<Post[]> {
    const reader = access(env);
    const posts: Post[] = [];
    for (;;) {
        const query = new URLSearchParams({
            fields: FIELDS,
            orders: '-publishedAt',
            limit: String(PAGE_SIZE),
            offset: String(posts.length),
        });
        const response = await request(reader, `/${ENDPOINT}`, `https://${reader.domain}.microcms.io/api/v1/${ENDPOINT}?${query}`);
        const page = (await response.json()) as ApiList;
        posts.push(...page.contents.map(toPost));
        if (page.contents.length === 0 || posts.length >= page.totalCount) return posts;
    }
}

/**
 * One read from microCMS. Returns its answer once microCMS has accepted the request; anything else is an error.
 * Errors name the request (`what`) and never the URL, so the service domain and the key stay out of logs.
 */
async function request(access: Access, what: string, url: string): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(url, {
            headers: { 'X-MICROCMS-API-KEY': access.apiKey },
            // A redirect would take the key to another host
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
        });
    } catch (error) {
        const code = (error as { code?: unknown }).code;
        const reason = typeof code === 'string' ? code : (error as Error).name;
        throw new BlogSourceError(`No answer from microCMS for ${what} (${reason}).`);
    }
    if (!response.ok) throw await refusal(response, access, what);
    return response;
}

/** The error for an answer that is not a success. */
async function refusal(response: Response, { domain, apiKey }: Access, what: string): Promise<BlogSourceError> {
    // microCMS explains itself in `message`. It is quoted as one short line, without the domain or the key should it repeat them.
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const message = typeof body?.message === 'string'
        ? body.message.replaceAll(domain, '***').replaceAll(apiKey, '***').replace(/\s+/g, ' ').trim().slice(0, 200)
        : '';
    const said = message && ` It said: ${message.replace(/\.?$/, '.')}`;
    // These mean a wrong key, a key without the permission, or a wrong service
    const check = [401, 403, 404].includes(response.status) ? ' Check MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.' : '';
    return new BlogSourceError(`microCMS answered ${response.status} for ${what}.${said}${check}`);
}

function toPost(post: ApiPost): Post {
    if (!POST_ID.test(post.id)) {
        throw new BlogSourceError(`Unexpected content ID in /${ENDPOINT}: ${JSON.stringify(post.id)}`);
    }
    return {
        id: post.id,
        title: post.title,
        description: post.description ?? '',
        content: post.content ?? '',
        publishedAt: post.publishedAt,
        revisedAt: post.revisedAt ?? post.publishedAt,
        category: post.category?.slug ?? post.category?.name ?? null,
        tags: (post.tags ?? []).map((tag) => tag.name),
        eyecatch: toEyecatch(post.eyecatch),
        ogImage: toOgImage(post.ogImage),
    };
}

/** The eyecatch as microCMS returns it; null when the field is empty */
function toEyecatch(image: ApiImage | null | undefined): MediaImage | null {
    const url = image?.url;
    return url ? { url, width: image?.width ?? 0, height: image?.height ?? 0 } : null;
}

/**
 * The OGP image, only when a shared link can show it: an http(s) URL with the size of the image in px.
 * Anything else counts as no OGP image, so the article is shared with its eyecatch instead.
 */
function toOgImage(image: ApiImage | null | undefined): MediaImage | null {
    const { url, width, height } = image ?? {};
    if (typeof url !== 'string' || !/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) return null;
    return isSize(width) && isSize(height) ? { url, width, height } : null;
}

function isSize(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) > 0;
}
