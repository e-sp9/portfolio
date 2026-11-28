import { fetchSiteContent, type SiteContent } from './content';

// The content is refetched at most this often, so reloading a page while styling it stays quick
const CONTENT_TTL = 60_000;
let cache: { content: Promise<SiteContent>; at: number } | undefined;

/** The works and the profile for the dev server, from microCMS (it needs the credentials in .env, as /blog does) */
export function loadSiteContent(): Promise<SiteContent> {
    if (!cache || Date.now() - cache.at > CONTENT_TTL) {
        const content = fetchSiteContent();
        cache = { content, at: Date.now() };
        // A failed fetch is retried on the next request
        content.catch(() => {
            if (cache?.content === content) cache = undefined;
        });
    }
    return cache.content;
}
