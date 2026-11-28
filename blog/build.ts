// Writes the blog into dist/ as static files, and the posts it recommends into the
// top page there. A step of `bun run build` that comes after the pages are bundled,
// so dist/index.html is there to write into. Without the posts the build stops here.
// On the way, the pages that links standing alone in a paragraph lead to are read for their cards.

import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { picks, writeEntrance } from './entrance';
import { fetchPreviews, type LinkPreview, pageKey, type PreviewOptions } from './link-preview';
import { BlogSourceError, fetchPosts, type Post } from './microcms';
import { blogFiles, cardLinks } from './site';
import { discoveryFiles } from '../discovery-site';
import { fetchWorks, type Work } from '../cms/content';

type Env = Record<string, string | undefined>;

/**
 * Reads the pages that links standing alone in a paragraph lead to, for their cards.
 * A page that cannot be read, or is not read within the budget, leaves its links as they are:
 * that never stops the build.
 */
async function readLinkPreviews(posts: Post[], options?: PreviewOptions): Promise<Map<string, LinkPreview>> {
    const links = await cardLinks(posts);
    if (links.length === 0) return new Map();
    const started = performance.now();
    const previews = await fetchPreviews(links, options);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const pages = [...new Set(links.map(pageKey))];
    const unread = pages.filter((page) => !previews.has(page));
    console.log(`Link cards: ${previews.size} of ${pages.length} pages read in ${seconds}s${unread.length ? `. Left as links: ${unread.join(', ')}` : ''}`);
    return previews;
}

/** What the blog is built with besides the posts */
interface BlogOptions {
    /** The cases at /work, for the sitemap and llms.txt */
    works?: Work[];
    /** How the pages of the link cards are read */
    previews?: PreviewOptions;
}

/**
 * Generates the blog into `dist`, and puts the posts tagged for the top page into its
 * dist/index.html (blog/entrance.ts).
 *
 * Without the microCMS credentials, or when the posts cannot be fetched, this is an error and
 * nothing is written, locally and on GitHub Actions alike. The deploy workflow gets the keys
 * from GitHub Secrets, so a failure there stops the deploy and the live /blog stays as it is.
 */
export async function buildBlog(env: Env, dist: string, { works = [], previews: previewOptions }: BlogOptions = {}): Promise<void> {
    const posts = await fetchPosts(env);
    const previews = await readLinkPreviews(posts, previewOptions);
    // A post unpublished since the last build must not linger in a reused dist/
    await rm(join(dist, 'blog'), { recursive: true, force: true });
    const files = blogFiles(posts, previews);
    for (const [path, render] of files) await Bun.write(join(dist, path), await render());
    // From the same posts as the pages above, so every pick links to an article this build wrote
    await writeEntrance(dist, posts);
    for (const [path, content] of await discoveryFiles(posts, works)) await Bun.write(join(dist, path), content);
    console.log(`Generated /blog: ${posts.length} posts, ${files.size} files, ${picks(posts).length} on the top page`);
}

if (import.meta.main) {
    try {
        // The step after this one (work/build.ts) reads the cases again for /work. A case changed in between
        // is in its pages and not yet in the sitemap; its change starts another deploy, which has it in both.
        await buildBlog(process.env, join(import.meta.dir, '../dist'), { works: await fetchWorks(process.env) });
    } catch (error) {
        if (!(error instanceof BlogSourceError)) throw error;
        console.error(`error: ${error.message}`);
        process.exit(1);
    }
}
