// Writes the blog into dist/ as static files, and the posts it recommends into the
// top page there. A step of `bun run build` that comes after the pages are bundled,
// so dist/index.html is there to write into. Without the posts the build stops here.

import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { picks, writeEntrance } from './entrance';
import { BlogSourceError, fetchPosts } from './microcms';
import { blogFiles } from './site';
import { discoveryFiles } from '../discovery-site';

type Env = Record<string, string | undefined>;

/**
 * Generates the blog into `dist`, and puts the posts tagged for the top page into its
 * dist/index.html (blog/entrance.ts).
 *
 * Without the microCMS credentials, or when the posts cannot be fetched, this is an error and
 * nothing is written, locally and on GitHub Actions alike. The deploy workflow gets the keys
 * from GitHub Secrets, so a failure there stops the deploy and the live /blog stays as it is.
 */
export async function buildBlog(env: Env, dist: string): Promise<void> {
    const posts = await fetchPosts(env);
    // A post unpublished since the last build must not linger in a reused dist/
    await rm(join(dist, 'blog'), { recursive: true, force: true });
    const files = blogFiles(posts);
    for (const [path, render] of files) await Bun.write(join(dist, path), await render());
    // From the same posts as the pages above, so every pick links to an article this build wrote
    await writeEntrance(dist, posts);
    for (const [path, content] of await discoveryFiles(posts)) await Bun.write(join(dist, path), content);
    console.log(`Generated /blog: ${posts.length} posts, ${files.size} files, ${picks(posts).length} on the top page`);
}

if (import.meta.main) {
    try {
        await buildBlog(process.env, join(import.meta.dir, '../dist'));
    } catch (error) {
        if (!(error instanceof BlogSourceError)) throw error;
        console.error(`error: ${error.message}`);
        process.exit(1);
    }
}
