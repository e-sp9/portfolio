import { join } from 'node:path';
import { standaloneLinks } from './article';
import { renderFeed } from './feed';
import { fetchPreviews, type LinkPreview, type PreviewOptions } from './link-preview';
import type { Post } from './microcms';
import { postTitles, renderIndex, renderPost } from './pages';
import { paginate } from './pagination';

/** blog.css imports style.css, so the pages load one stylesheet. */
async function bundleStyles(): Promise<string> {
    const { outputs } = await Bun.build({ entrypoints: [join(import.meta.dir, '../blog.css')] });
    return outputs[0]!.text();
}

/** /blog.css in development */
export async function serveBlogStyles(): Promise<Response> {
    return new Response(await bundleStyles(), { headers: { 'Content-Type': 'text/css; charset=utf-8' } });
}

/** Every link in the posts that is shown as a card when its page can be read, in order */
export async function cardLinks(posts: Post[]): Promise<string[]> {
    const titles = postTitles(posts);
    return (await Promise.all(posts.map((post) => standaloneLinks(post.content, titles)))).flat();
}

/** The pages those links lead to, read for their cards: each page once. Those that could not be read are left out. */
export async function linkPreviews(posts: Post[], options?: PreviewOptions): Promise<Map<string, LinkPreview>> {
    return fetchPreviews(await cardLinks(posts), options);
}

type Previews = ReadonlyMap<string, LinkPreview>;

/**
 * Every file the blog adds to the site, by its path under dist/.
 * The build writes them all; the dev server renders the one that is asked for.
 * `previews` gives articles their link cards; a loader runs only when rendering an article.
 */
export function blogFiles(posts: Post[], previews: Previews | (() => Promise<Previews>) = new Map()): Map<string, () => string | Promise<string>> {
    return new Map<string, () => string | Promise<string>>([
        ['blog.html', () => renderIndex(posts)],
        ...paginate(posts).paths.slice(1).map((path, index) => [`${path.slice(1)}.html`, () => renderIndex(posts, index + 2)] as const),
        ['blog.css', bundleStyles],
        ['blog/feed.xml', () => renderFeed(posts)],
        ...posts.map((post, index) => [`blog/${post.id}.html`, async () => renderPost(posts, index, typeof previews === 'function' ? await previews() : previews)] as const),
    ]);
}
