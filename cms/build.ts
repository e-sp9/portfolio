// The step of `bun run build` that reads microCMS, after the pages are bundled: the blog
// (blog/build.ts), then /work and the panels of the top page (work/build.ts). The cases are read
// once and go to both, so the sitemap and llms.txt list the cases /work has pages for.
// Without the content the build stops here, and nothing is deployed.

import { join } from 'node:path';
import { buildBlog } from '../blog/build';
import { BlogSourceError } from '../blog/microcms';
import { buildWork } from '../work/build';
import { fetchSiteContent } from './content';

type Env = Record<string, string | undefined>;

/**
 * Writes everything that comes from microCMS into `dist`. The works and the profile are read
 * first, so when either cannot be read, or holds something the pages cannot show, nothing is
 * written. The content is never taken from anywhere else: a deploy stops, and the live site
 * stays as the last one left it.
 */
export async function buildFromCms(env: Env, dist: string): Promise<void> {
    const content = await fetchSiteContent(env);
    await buildBlog(env, dist, { works: content.works });
    await buildWork(dist, content);
}

if (import.meta.main) {
    try {
        await buildFromCms(process.env, join(import.meta.dir, '../dist'));
    } catch (error) {
        if (!(error instanceof BlogSourceError)) throw error;
        console.error(`error: ${error.message}`);
        process.exit(1);
    }
}
