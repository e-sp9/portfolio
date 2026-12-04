// ─────────────────────────────────────────────────────────────────────────────
// microCMS — where the blog posts live. They are fetched at build time only,
// so the API key never reaches the browser or the Worker. The build only reads:
// a post's images are whatever is set in microCMS, used as they are.
// ─────────────────────────────────────────────────────────────────────────────

import { BlogSourceError, microCmsAccess, microCmsListQuery, requestMicroCms } from '../microcms-client';

export { BlogSourceError } from '../microcms-client';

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

/** What a content ID may be made of. It becomes a file name and a URL path. */
const POST_ID = /^[\w-]+$/;

type Env = Record<string, string | undefined>;

/** Fetches every published post, newest first. */
export async function fetchPosts(env: Env = process.env): Promise<Post[]> {
    const reader = microCmsAccess(env, 'The blog is built from microCMS');
    const posts: Post[] = [];
    for (;;) {
        const query = microCmsListQuery(FIELDS, '-publishedAt', posts.length);
        const response = await requestMicroCms(reader, ENDPOINT, query, 'Check MICROCMS_SERVICE_DOMAIN and MICROCMS_API_KEY.');
        const page = (await response.json()) as ApiList;
        posts.push(...page.contents.map(toPost));
        if (page.contents.length === 0 || posts.length >= page.totalCount) return posts;
    }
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
