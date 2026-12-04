// ═══════════════════════════════════════════════════════════════════════════════
// PAGE VIEWS: the view count of the page (GET /api/views, worker.ts), written into
// every element marked data-page-views: on a blog post, the corner of its sheet
// (blog/pages.ts). The mark comes hidden and stays hidden unless the count is 1 or
// more, so nothing shows with scripts off, offline, at 0, or on the dev server,
// which has no D1. theme-switch.ts loads this only on a page with a mark. To show
// the count on more pages, mark them, and let /api/views answer for their paths.
// ═══════════════════════════════════════════════════════════════════════════════

/** "1 view", "1,234 views" */
export function formatViews(views: number): string {
    return `${views.toLocaleString('en-US')} ${views === 1 ? 'view' : 'views'}`;
}

/** A count worth showing: a whole number of 1 or more */
export function isShownCount(views: unknown): views is number {
    return Number.isSafeInteger(views) && (views as number) >= 1;
}

/** Fills the marks of the page, if any; never throws, wherever it runs */
export async function showPageViews(): Promise<void> {
    try {
        const marks = document.querySelectorAll<HTMLElement>('[data-page-views]');
        if (marks.length === 0) return;
        const response = await fetch(`/api/views?path=${encodeURIComponent(location.pathname)}`);
        if (!response.ok) return;
        const { views } = (await response.json()) as { views?: unknown };
        if (!isShownCount(views)) return;
        for (const mark of Array.from(marks)) {
            mark.textContent = formatViews(views);
            mark.hidden = false;
        }
    } catch { }
}

void showPageViews();
