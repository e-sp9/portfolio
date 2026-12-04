// ═══════════════════════════════════════════════════════════════════════════════
// PAGE VIEWS: blog post counts in the list cards and the article sheet.
// theme-switch.ts loads this only on pages with a data-page-views mark.
// ═══════════════════════════════════════════════════════════════════════════════

import { pageviewPath } from './analytics';

const VIEWS_BATCH_SIZE = 20;
const COMPACT_VIEWS = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1, useGrouping: false });

/** "1 view", "1,234 views" */
export function formatViews(views: number): string {
    return `${views.toLocaleString('en-US')} ${views === 1 ? 'view' : 'views'}`;
}

export function formatListViews(views: number): string {
    return views < 1_000_000 ? formatViews(views) : `${COMPACT_VIEWS.format(views)} views`;
}

/** A count worth showing: a whole number of 1 or more */
export function isShownCount(views: unknown): views is number {
    return Number.isSafeInteger(views) && (views as number) >= 1;
}

async function showCounts(paths: string[], marksByPath: Map<string, HTMLElement[]>, single: boolean): Promise<void> {
    try {
        const query = single ? 'path' : 'paths';
        const response = await fetch(`/api/views?${query}=${encodeURIComponent(paths.join(','))}`);
        if (!response.ok) return;
        const { views } = (await response.json()) as { views?: number | Record<string, unknown> };
        for (const path of paths) {
            const count = single ? views : typeof views === 'object' && views?.[pageviewPath(path) ?? ''];
            if (!isShownCount(count)) continue;
            for (const mark of marksByPath.get(path)!) {
                mark.textContent = mark.classList.contains('post-views') ? formatListViews(count) : formatViews(count);
                mark.hidden = false;
            }
        }
    } catch { }
}

function sendView(path: string): void {
    const key = `viewed:${path}`;
    try {
        if (sessionStorage.getItem(key) !== null) return;
        sessionStorage.setItem(key, '1');
    } catch { }

    const payload = JSON.stringify({ path });
    try {
        if (navigator.sendBeacon?.('/api/views', new Blob([payload], { type: 'application/json' }))) return;
    } catch { }
    void fetch('/api/views', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true,
    }).catch(() => { });
}

function trackArticleView(path: string): void {
    if (navigator.webdriver === true) return;
    const navigation = performance.getEntriesByType?.('navigation')?.[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type === 'reload' || navigation?.type === 'back_forward') return;

    function sendWhenVisible() {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', sendWhenVisible);
        sendView(path);
    }

    if (document.visibilityState === 'visible') sendView(path);
    else document.addEventListener('visibilitychange', sendWhenVisible);
}

async function showPageViews(): Promise<void> {
    const marksByPath = new Map<string, HTMLElement[]>();
    const marks = Array.from(document.querySelectorAll<HTMLElement>('[data-page-views]'));
    for (const mark of marks) {
        const path = mark.dataset.pageViews || location.pathname;
        const matches = marksByPath.get(path);
        if (matches) matches.push(mark);
        else marksByPath.set(path, [mark]);
    }
    const paths = [...marksByPath.keys()];
    const batches: Promise<void>[] = [];
    for (let i = 0; i < paths.length; i += VIEWS_BATCH_SIZE) {
        batches.push(showCounts(paths.slice(i, i + VIEWS_BATCH_SIZE), marksByPath, paths.length === 1));
    }

    const article = marks.find(mark => !mark.classList.contains('post-views'));
    const path = article && pageviewPath(article.dataset.pageViews || location.pathname);
    if (path) trackArticleView(path);

    await Promise.all(batches);
}

// The formatter is also imported by Bun tests.
if (typeof document !== 'undefined') void showPageViews();
