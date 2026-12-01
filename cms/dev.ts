import { fetchWorks, type Work } from './content';

// The content is refetched at most this often, so reloading a page while styling it stays quick
const WORKS_TTL = 60_000;
let cache: { works: Promise<Work[]>; at: number } | undefined;

/** The works for the dev server, from microCMS (it needs the credentials in .env, as /blog does) */
export function loadWorks(): Promise<Work[]> {
    if (!cache || Date.now() - cache.at > WORKS_TTL) {
        const works = fetchWorks();
        cache = { works, at: Date.now() };
        // A failed fetch is retried on the next request
        works.catch(() => {
            if (cache?.works === works) cache = undefined;
        });
    }
    return cache.works;
}
