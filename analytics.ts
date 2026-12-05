/** Normalize a blog article path, including its static HTML aliases. */
export function pageviewPath(path: string): string | null {
    const clean = path.replace(/\/$/, '').replace(/\.html$/, '');
    return /^\/blog\/[A-Za-z0-9_-]+$/.test(clean) ? clean : null;
}

export const EVENT_NAMES = ['contact_click_x'] as const;
const CONTACT_PAGES = new Map([['/', '/'], ['/index.html', '/'], ['/hire', '/hire'], ['/hire.html', '/hire']]);

export function validateBeaconBody(body: unknown): { event: typeof EVENT_NAMES[number]; page: string } | null {
    if (!body || typeof body !== 'object') return null;
    const { event, page } = body as Record<string, unknown>;
    if (event !== EVENT_NAMES[0] || typeof page !== 'string') return null;
    const normalizedPage = CONTACT_PAGES.get(page);
    return normalizedPage ? { event, page: normalizedPage } : null;
}

const MAX_BEACON_BYTES = 2048;

export async function readBeacon(request: Request): Promise<unknown> {
    const origin = request.headers.get('Origin');
    const site = request.headers.get('Sec-Fetch-Site');
    if (origin === null ? site !== 'same-origin' : origin !== new URL(request.url).origin) return null;
    if (site !== null && site !== 'same-origin') return null;
    if (Number(request.headers.get('Content-Length')) > MAX_BEACON_BYTES || !request.body) return null;

    try {
        const reader = request.body.getReader();
        const bytes = new Uint8Array(MAX_BEACON_BYTES);
        let size = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (size + value.byteLength > bytes.length) {
                void reader.cancel().catch(() => { });
                return null;
            }
            bytes.set(value, size);
            size += value.byteLength;
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
    } catch {
        return null;
    }
}

/** JST is UTC+9 year-round. */
export function dateInJst(now: Date): string {
    return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
