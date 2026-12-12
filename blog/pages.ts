// ─────────────────────────────────────────────────────────────────────────────
// Blog pages — the list at /blog and one page per article at /blog/<id>.
// Same shell as things.html (header, grain, main, footer),
// written out as static HTML with a theme switch and client-side view counts.
// ─────────────────────────────────────────────────────────────────────────────

import { formatDate, type Frame, renderArticle, resized, WIDE_SCALE } from './article';
import { addHeadingIds } from './heading-ids';
import { esc, TITLE_ARROW } from './html';
import type { LinkPreview } from './link-preview';
import { PAGE_ICONS, renderFonts, renderPageShell } from '../page-shell';
import type { MediaImage, Post } from './microcms';
import { jsonLd } from '../discovery';
import { blogPagePath, paginate, POSTS_PER_PAGE, renderPagination } from './pagination';

export const SITE_URL = 'https://e-sp9.dev';
export const BLOG_TITLE = 'RYOTA KATADA / BLOG';
export const BLOG_DESCRIPTION = '技術とガジェットとコーヒーと、日々のこと。片田 凌太（Ryota Katada）のブログです。';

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
    /** Extra tags for <head> */
    head?: string;
    /** Picture shown with a shared link */
    image?: { url: string; width: number; height: number; alt: string };
    /** Contents of the virtual screen */
    main: string;
}

function layout(page: Page): string {
    const url = SITE_URL + page.path;
    const { image } = page;
    // The large card only for a picture that fills it without being blown up: from 600 × 315, the size Facebook shows large
    const card = image && image.width >= 600 && image.height >= 315 ? 'summary_large_image' : 'summary';
    return `<!DOCTYPE html>
<html lang="ja">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(page.title)}</title>
    <meta name="description" content="${esc(page.description)}">
${PAGE_ICONS}
    <link rel="canonical" href="${url}">
    <link rel="alternate" type="application/rss+xml" title="${BLOG_TITLE}" href="/blog/feed.xml">

    <!-- OGP -->
    <meta property="og:title" content="${esc(page.ogTitle ?? page.title)}">
    <meta property="og:description" content="${esc(page.description)}">
    <meta property="og:type" content="${page.ogType}">
    <meta property="og:url" content="${url}">${page.head ?? ''}${image ? `
    <meta property="og:image" content="${esc(image.url)}">${image.width && image.height ? `
    <meta property="og:image:width" content="${image.width}">
    <meta property="og:image:height" content="${image.height}">` : ''}
    <meta property="og:image:alt" content="${esc(image.alt)}">` : ''}
    <meta name="twitter:card" content="${card}">
    <meta name="twitter:site" content="@e___sp9">${image ? `
    <meta name="twitter:image" content="${esc(image.url)}">
    <meta name="twitter:image:alt" content="${esc(image.alt)}">` : ''}

${renderFonts('300;400;600')}

    <!-- Styles -->
    <link rel="stylesheet" href="/blog.css">

</head>

${renderPageShell({
        bodyClass: 'blog-page',
        section: { label: 'BLOG', href: '/blog' },
        screenId: 'blog-screen',
        credit: 'Built with Bun + microCMS',
        main: page.main,
    })}`;
}

function meta(post: Post): string {
    const category = post.category ? `<span class="post-cat">${esc(post.category.toUpperCase())}</span>` : '';
    return `${category}<time class="post-date" datetime="${esc(post.publishedAt)}">${formatDate(post.publishedAt)}</time>`;
}

function tags(post: Post): string {
    if (post.tags.length === 0) return '';
    return `<ul class="post-tags">${post.tags.map((tag) => `<li>#${esc(tag)}</li>`).join('')}</ul>`;
}

/**
 * On a card: a column of the grid in blog.css, less the margins of the screen, the gaps and the borders.
 * With two columns, the narrowest margins (below 768px) are counted, so it never comes out short.
 * Above 1440px the frame is narrower than the screen less its margins, so three columns come out a little long.
 */
const CARD: Frame = {
    widths: [400, 600, 800],
    sizes: '(min-width: 1100px) calc((100vw - 204px) / 3), (min-width: 640px) calc(50vw - 28px), calc(100vw - 40px)',
};
/** Across the top of the article sheet, 800px at most (more above 1440px); below that, the page less the margins, which narrow at 768px */
const SHEET: Frame = {
    widths: [400, 800, 1200, 1600],
    sizes: `(min-width: 1441px) ${Math.ceil(800 * WIDE_SCALE)}px, (min-width: 860px) 800px, (min-width: 769px) calc(100vw - 60px), calc(100vw - 40px)`,
};

/** Cards whose eyecatch loads at once: what the first screen of most displays shows (two rows of three, or three of two). The rest wait until they are scrolled near. */
const EAGER_CARDS = 6;

/** The decorative eyecatch, sized for its frame. The title is shown separately. */
function eyecatch(image: MediaImage, frame: Frame, loading: string): string {
    const sources = resized(image.url, image.width, frame);
    const attributes = [
        ...(sources ? sources.img.map(([name, value]) => `${name}="${value}"`) : [`src="${esc(image.url)}"`]),
        ...(image.width && image.height ? [`width="${image.width}"`, `height="${image.height}"`] : []),
        'alt=""',
        loading,
        'decoding="async"',
    ].filter(Boolean).join(' ');
    return sources ? `<picture>${sources.source}<img ${attributes}></picture>` : `<img ${attributes}>`;
}

function frameMeta(post: Post, number: number): string {
    return `<div class="post-meta"><span class="frame-id" aria-hidden="true">${pad(number)}</span>${meta(post)}</div>`;
}

function card(post: Post, index: number, number: number): string {
    // Cards fade in one after another, as on /things; past the first screens they stop waiting
    const delay = Math.min(index, 12) * 60;
    // The first eyecatch is the largest thing on the first screen, so it goes first
    const loading = index === 0 ? 'fetchpriority="high"' : index < EAGER_CARDS ? '' : 'loading="lazy"';
    // A post without an eyecatch keeps the frame, so the cards in a row stay aligned
    const picture = post.eyecatch
        ? `<div class="post-eyecatch">${eyecatch(post.eyecatch, CARD, loading)}</div>`
        : '<div class="post-eyecatch post-eyecatch-none" aria-hidden="true">NO IMAGE</div>';
    const description = post.description && `<p class="post-desc">${esc(post.description)}</p>`;
    return `            <article class="post panel" style="animation-delay: ${delay}ms">
                <div class="mount">
                    ${frameMeta(post, number)}
                    ${picture}
                </div>
                <div class="post-body">
                    <h2 class="post-title"><a class="post-link" href="/blog/${post.id}">${esc(post.title)}${TITLE_ARROW}</a></h2>
                    ${description}
                    <div class="post-foot">
                        ${tags(post)}
                        <span class="post-views" data-page-views="/blog/${esc(post.id)}" hidden></span>
                    </div>
                </div>
            </article>`;
}

/** The list at /blog: every post as a card, newest first. */
export function renderIndex(posts: Post[], page = 1): string {
    const pagination = paginate(posts, page);
    return layout({
        title: page === 1 ? BLOG_TITLE : `${BLOG_TITLE} / PAGE ${page}`,
        ogType: 'website',
        description: BLOG_DESCRIPTION,
        path: blogPagePath(page),
        main: `        <div class="blog-head">
            <h1 class="ph">BLOG</h1>
            <div class="blog-sub">
                <span class="dx" aria-hidden="true"></span>
                <span class="blog-count">${pad(posts.length)} POSTS</span>
                <a class="blog-link" href="/blog/feed.xml">RSS</a>
            </div>
        </div>

        <div class="posts-grid">
${pagination.items.map((post, i) => card(post, i, (page - 1) * POSTS_PER_PAGE + i + 1)).join('\n')}
        </div>
        ${renderPagination(page, pagination.paths)}`,
    });
}

function neighbour(post: Post | undefined, rel: 'prev' | 'next'): string {
    if (!post) return '<span></span>';
    const label = rel === 'prev' ? '<span aria-hidden="true">&#9664; </span>OLDER' : 'NEWER<span aria-hidden="true"> &#9654;</span>';
    return `<a class="article-nav-link panel" href="/blog/${post.id}" rel="${rel}">
                <span class="article-nav-label">${label}</span>
                <span class="article-nav-title">${esc(post.title)}</span>
            </a>`;
}

/**
 * Below the other posts, the author's work and how to ask for it, in the words of those pages.
 * Plain links in the same tab, without rel="noreferrer", so the move is counted as one within the site.
 */
const WORK_AND_HIRE = `<nav class="article-more" aria-label="Work and hire">
            <a class="article-more-link panel" href="/work">
                <span class="article-more-label">WORK<span aria-hidden="true"> &rarr;</span></span>
                <span class="article-more-desc">仕事の事例</span>
            </a>
            <a class="article-more-link panel" href="/hire">
                <span class="article-more-label">HIRE<span aria-hidden="true"> &rarr;</span></span>
                <span class="article-more-desc">仕事の依頼窓口</span>
            </a>
        </nav>`;

/**
 * Back to the list, above the post and again below the older and newer posts, where a reader who has
 * finished it looks for the way on. A plain link in the same tab, without rel="noreferrer", so the move
 * is counted as one within the site. The arrow and its space are not read: the link is "ALL POSTS".
 */
const BACK_TO_LIST = '<a class="blog-link blog-back" href="/blog"><span aria-hidden="true">&#x2190; </span>ALL POSTS</a>';

/** The ID of every post with its title, which links between posts are resolved by */
export function postTitles(posts: Post[]): Map<string, string> {
    return new Map(posts.map((p) => [p.id, p.title]));
}

/**
 * The article at /blog/<id>. `posts` is the whole list, newest first.
 * `previews` holds the pages that its links standing alone in a paragraph lead to, which make their cards.
 * Links to the other posts make theirs from `posts`.
 */
export async function renderPost(posts: Post[], index: number, previews: ReadonlyMap<string, LinkPreview> = new Map()): Promise<string> {
    const post = posts[index];
    if (!post) throw new RangeError(`No post at index ${index}`);
    // Without an eyecatch, the first image of the body is the one that may be on the first screen
    const body = await renderArticle(post.content, postTitles(posts), {
        eagerFirstImage: !post.eyecatch,
        previews,
        posts: new Map(posts.map((p) => [p.id, p])),
    });
    // The revision date only shows when it is a later day than the publication
    const revised = formatDate(post.revisedAt);
    const sub = tags(post) + (revised === formatDate(post.publishedAt)
        ? ''
        : `<span class="article-revised">UPDATED <time datetime="${esc(post.revisedAt)}">${revised}</time></span>`);
    // The picture of a shared link: the OGP image as it is in microCMS, else the eyecatch. Only the eyecatch shows on the page.
    // A post with neither has no picture: the site has no image of its own for shared links.
    const shared = post.ogImage ?? post.eyecatch;

    return addHeadingIds(layout({
        title: `${post.title} | RYOTA KATADA`,
        ogTitle: post.title,
        ogType: 'article',
        description: post.description || BLOG_DESCRIPTION,
        path: `/blog/${post.id}`,
        head: `
    <meta property="article:published_time" content="${esc(post.publishedAt)}">
    <meta property="article:modified_time" content="${esc(post.revisedAt)}">
    ${jsonLd({
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        author: { '@type': 'Person', name: '片田 凌太', url: `${SITE_URL}/` },
        url: `${SITE_URL}/blog/${post.id}`,
        datePublished: post.publishedAt,
        ...(revised === formatDate(post.publishedAt) ? {} : { dateModified: post.revisedAt }),
    })}`,
        image: shared ? { ...shared, alt: post.title } : undefined,
        main: `        <div class="blog-head">
            ${BACK_TO_LIST}
            <div class="blog-sub">
                <span class="blog-count">POST ${pad(index + 1)} / ${pad(posts.length)}</span>
            </div>
        </div>

        <article class="article">${post.eyecatch ? `
            <div class="mount article-cover">
                ${frameMeta(post, index + 1)}
                <div class="article-eyecatch">${eyecatch(post.eyecatch, SHEET, 'fetchpriority="high"')}</div>
            </div>` : ''}
            <header class="article-head">
                ${post.eyecatch ? '' : `<div class="post-meta">${meta(post)}</div>`}
                <h1 class="article-title">${esc(post.title)}</h1>${sub && `
                <div class="article-sub">${sub}</div>`}
            </header>
            <div class="article-body">
${body}
            </div>
            <span class="article-views" data-page-views hidden></span>
        </article>

        <nav class="article-nav" aria-label="Other posts">
            ${neighbour(posts[index + 1], 'prev')}
            ${neighbour(posts[index - 1], 'next')}
        </nav>

        <div class="article-back">
            ${BACK_TO_LIST}
        </div>

        ${WORK_AND_HIRE}`,
    }));
}
