// Writes /work into dist/ as static files, and the panels of the top page that come from the
// same two APIs of microCMS (works and profile) into dist/index.html. Part of the step of
// `bun run build` in cms/build.ts, which reads the content and comes after the pages are bundled.

import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SiteContent } from '../cms/content';
import { writeHome } from '../cms/home';
import { workFiles } from './site';

/**
 * Generates /work into `dist`, and puts the entries of SKILLS, CAREER, WORK, MAKING and the posts
 * on other sites in WRITING into its dist/index.html (cms/home.ts).
 */
export async function buildWork(dist: string, content: SiteContent): Promise<void> {
    // A case renamed or taken out since the last build must not linger in a reused dist/
    await rm(join(dist, 'work'), { recursive: true, force: true });
    const files = workFiles(content.works);
    for (const [path, render] of files) await Bun.write(join(dist, path), await render());
    await writeHome(dist, content);
    console.log(`Generated /work: ${content.works.length} cases, ${files.size} files, and the panels of the top page`);
}
