// Reads the works and the profile from microCMS the way the build does, with the key in .env,
// and says what the site would show: `bun ./cms/check.ts`. Nothing is written anywhere.
// Run it after putting content into microCMS, before the deploy that shows it.

import { BlogSourceError } from '../blog/microcms';
import { fetchSiteContent } from './content';
import { SEED } from './seed';

try {
    const content = await fetchSiteContent();
    const { works, profile } = content;
    console.log(`works: ${works.length} cases${works.length ? ` (${works.map((work) => work.slug).join(', ')})` : ''}`);
    console.log(
        `profile: ${profile.skills.length} skills, ${profile.career.length} career entries, ${profile.making.length} in MAKING, ` +
        `${profile.writing.length} posts on other sites`,
    );
    console.log(Bun.deepEquals(content, SEED) ? 'The same as cms/seed/.' : 'Not the same as cms/seed/ (expected once the content has been edited).');
} catch (error) {
    if (!(error instanceof BlogSourceError)) throw error;
    console.error(`error: ${error.message}`);
    process.exit(1);
}
