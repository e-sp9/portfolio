import { join } from 'node:path';
import type { Post } from './blog/microcms';
import type { Work } from './cms/content';
import { renderLlms, renderRobots, renderSitemap } from './discovery';

export async function discoveryFiles(posts: Post[], works: Work[]): Promise<Map<string, string>> {
    const [index, hire] = await Promise.all(['index.html', 'hire.html'].map(path => Bun.file(join(import.meta.dir, path)).text()));
    return new Map([
        ['sitemap.xml', renderSitemap(posts, works)],
        ['robots.txt', renderRobots()],
        ['llms.txt', renderLlms(index!, hire!, posts, works)],
    ]);
}
