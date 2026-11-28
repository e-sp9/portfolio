// Writes /work into dist/ as static files, and the panels of the top page that come from the
// same two APIs of microCMS (works and profile) into dist/index.html. A step of `bun run build`
// that comes after the pages are bundled. Without the content the build stops here.

import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { BlogSourceError } from '../blog/microcms';
import { fetchSiteContent } from '../cms/content';
import { writeHome } from '../cms/home';
import { workFiles } from './site';

type Env = Record<string, string | undefined>;

/**
 * Generates /work into `dist`, and puts the entries of SKILLS, CAREER, WORK, MAKING and the posts
 * on other sites in WRITING into its dist/index.html (cms/home.ts). Both from one read of microCMS.
 *
 * Without the microCMS credentials, or when the works or the profile cannot be read, this is an
 * error and nothing is written, locally and on GitHub Actions alike. The content is never taken
 * from anywhere else: a deploy stops, and the live site stays as the last one left it.
 */
export async function buildWork(env: Env, dist: string): Promise<void> {
    const content = await fetchSiteContent(env);
    // A case renamed or taken out since the last build must not linger in a reused dist/
    await rm(join(dist, 'work'), { recursive: true, force: true });
    const files = workFiles(content);
    for (const [path, render] of files) await Bun.write(join(dist, path), await render());
    await writeHome(dist, content);
    console.log(`Generated /work: ${content.works.length} cases, ${files.size} files, and the panels of the top page`);
}

if (import.meta.main) {
    try {
        await buildWork(process.env, join(import.meta.dir, '../dist'));
    } catch (error) {
        if (!(error instanceof BlogSourceError)) throw error;
        console.error(`error: ${error.message}`);
        process.exit(1);
    }
}
