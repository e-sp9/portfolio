// The content the works and profile APIs started with (cms/seed/*.json), read the way the build
// reads microCMS. The tests use it as the content of the site; the build never does.

import { join } from 'node:path';
import { type SiteContent, toProfile, toWorks } from './content';

const read = (name: string) => Bun.file(join(import.meta.dir, 'seed', name)).json();

export const SEED: SiteContent = {
    works: toWorks(await read('works.json')),
    profile: toProfile(await read('profile.json')),
};
