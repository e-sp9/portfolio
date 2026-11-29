// ─────────────────────────────────────────────────────────────────────────────
// Work pages — the cases at /work and one page per case at /work/<slug>,
// from the works and profile APIs of microCMS (cms/content.ts).
// Same shell as the blog (header, CRT overlays, virtual screen, footer),
// written out as static HTML: these pages carry no script beyond the theme toggle.
// ─────────────────────────────────────────────────────────────────────────────

import { esc } from '../blog/html';
import { PAGE_ICONS, renderFonts, renderPageShell } from '../page-shell';
import type { Operations, Work } from '../cms/content';
import { NONE_YET } from '../cms/home';

const SITE_URL = 'https://esp-9.dev';
export const WORK_TITLE = 'RYOTA KATADA / WORK';
export const WORK_DESCRIPTION = '片田 凌太（Ryota Katada）の仕事の事例と、それを支えているボット運用。';

function pad(n: number): string {
    return String(n).padStart(2, '0');
}

interface Page {
    /** Document title */
    title: string;
    /** Title when shared; defaults to the document title */
    ogTitle?: string;
    ogType: 'website' | 'article';
    description: string;
    /** Site-relative URL of the page */
    path: string;
    /** Contents of the virtual screen */
    main: string;
}

function layout(page: Page): string {
    const url = SITE_URL + page.path;
    return `<!DOCTYPE html>
<html lang="ja">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(page.title)}</title>
    <meta name="description" content="${esc(page.description)}">
${PAGE_ICONS}
    <link rel="canonical" href="${url}">

    <!-- OGP -->
    <meta property="og:title" content="${esc(page.ogTitle ?? page.title)}">
    <meta property="og:description" content="${esc(page.description)}">
    <meta property="og:type" content="${page.ogType}">
    <meta property="og:url" content="${url}">
    <meta name="twitter:card" content="summary">
    <meta name="twitter:site" content="@e___sp9">

${renderFonts('300;400;600')}

    <!-- Styles -->
    <link rel="stylesheet" href="/work.css">

</head>

${renderPageShell({
        bodyClass: 'work-page',
        section: { label: 'WORK', href: '/work' },
        screenId: 'work-screen',
        credit: 'Built with Bun',
        main: page.main,
    })}`;
}

function paragraphs(texts: string[]): string {
    return texts.map((text) => `                <p>${esc(text)}</p>`).join('\n');
}

/** A heading over its paragraphs */
function section(heading: string, texts: string[]): string {
    return `                <h2>${esc(heading)}</h2>
${paragraphs(texts)}`;
}

function card(item: Work, index: number): string {
    return `            <article class="case panel" style="animation-delay: ${index * 60}ms">
                <div class="case-meta"><span class="case-no">CASE ${pad(index + 1)}</span></div>
                <h2 class="case-title"><a class="case-link" href="/work/${item.slug}">${esc(item.title)}</a></h2>
                <p class="case-summary">${esc(item.summary)}</p>
            </article>`;
}

/** The list at /work: every case as a card, then how they are run. */
export function renderIndex(works: Work[], operations: Operations): string {
    return layout({
        title: WORK_TITLE,
        ogType: 'website',
        description: WORK_DESCRIPTION,
        path: '/work',
        main: `        <div class="work-head">
            <h1 class="ph"><span class="dot b"></span> WORK</h1>
            <div class="work-sub">
                <span>CLIENT WORK</span>
                <span class="work-count">${pad(works.length)} CASES</span>
            </div>
        </div>

        <div class="work-column">
${works.length === 0 ? `            <p class="case-summary">${NONE_YET}</p>` : `            <div class="cases-grid">
${works.map(card).join('\n')}
            </div>`}

            <section class="sheet sheet-body work-ops">
${section(operations.title, operations.paragraphs)}
            </section>
        </div>`,
    });
}

function neighbour(works: Work[], index: number, rel: 'prev' | 'next'): string {
    const item = works[index];
    if (!item) return '<span></span>';
    const label = rel === 'prev' ? `&#9664; CASE ${pad(index + 1)}` : `CASE ${pad(index + 1)} &#9654;`;
    return `<a class="case-nav-link panel" href="/work/${item.slug}" rel="${rel}">
                <span class="case-nav-label">${label}</span>
                <span class="case-nav-title">${esc(item.title)}</span>
            </a>`;
}

/** The case at /work/<slug>: its three sections, as they are. */
export function renderCase(works: Work[], index: number): string {
    const item = works[index];
    if (!item) throw new RangeError(`No case at index ${index}`);
    return layout({
        title: `${item.title} | RYOTA KATADA`,
        ogTitle: item.title,
        ogType: 'article',
        description: item.summary,
        path: `/work/${item.slug}`,
        main: `        <div class="work-head">
            <a class="work-link" href="/work">&#x2190; ALL WORK</a>
            <div class="work-sub">
                <span class="work-count">CASE ${pad(index + 1)} / ${pad(works.length)}</span>
            </div>
        </div>

        <article class="sheet">
            <header class="sheet-head">
                <div class="case-meta"><span class="case-no">CASE ${pad(index + 1)}</span></div>
                <h1 class="sheet-title">${esc(item.title)}</h1>
            </header>
            <div class="sheet-body">
${section('先方の困りごと', item.problem)}
${section('やったこと', item.work)}
${section('いまどうなったか', item.outcome)}
            </div>
        </article>

        <nav class="case-nav" aria-label="Other cases">
            ${neighbour(works, index - 1, 'prev')}
            ${neighbour(works, index + 1, 'next')}
        </nav>`,
    });
}
