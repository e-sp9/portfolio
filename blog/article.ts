// ─────────────────────────────────────────────────────────────────────────────
// Article body — turns the rich-editor HTML from microCMS into what the
// article page styles: highlighted code blocks, right-sized images, tidy links.
// Runs at build time; no script is shipped for any of it.
// ─────────────────────────────────────────────────────────────────────────────

import { type BundledLanguage, bundledLanguages, createCssVariablesTheme, createHighlighter, type Highlighter } from 'shiki';
import { domainToUnicode } from 'node:url';
import { esc, unesc, unescUrl } from './html';
import { type LinkPreview, pageKey } from './link-preview';
import type { MediaImage, Post } from './microcms';
import { FORMER_ORIGIN, ORIGIN } from '../discovery';

/** Width of the text column in CSS px. Keep in sync with --measure in blog.css. */
const MEASURE = 720;

/**
 * Above 1440px the blog grows with the text, up to this factor: --text-u-max in style.css.
 * Image `sizes` give the widest a frame gets there.
 */
export const WIDE_SCALE = 1.28;

const IMAGE_HOST = 'images.microcms-assets.io';

const JST_DATE = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });

/** ISO 8601 → YYYY.MM.DD in Japan time: how the blog dates its posts */
export function formatDate(iso: string): string {
    return JST_DATE.format(new Date(iso)).replaceAll('/', '.');
}

/** The blog these articles were first published on; links to it are brought along */
const OLD_BLOG_HOSTS = ['www.kissa-katada.com', 'kissa-katada.com'];

// Token colours come from the --code-* custom properties in blog.css, so code
// follows the light/dark theme without a second set of markup.
const CODE_THEME = createCssVariablesTheme({ name: 'site', variablePrefix: '--code-' });

let shiki: Promise<Highlighter> | undefined;

/** The shared highlighter, with the grammars this article asks for loaded. */
async function highlighterFor(html: string): Promise<Highlighter> {
    shiki ??= createHighlighter({ themes: [CODE_THEME], langs: [] });
    const highlighter = await shiki;
    const hints = [...html.matchAll(/language-([\w+#.-]+)|data-filename="[^"]*\.(\w+)"/g)]
        .map((match) => (match[1] ?? match[2] ?? '').toLowerCase())
        .filter((hint): hint is BundledLanguage => Object.hasOwn(bundledLanguages, hint));
    await highlighter.loadLanguage(...hints);
    return highlighter;
}

function codeBlock(highlighter: Highlighter, source: string, language: string | null, filename: string | null): string {
    // The file extension stands in when no language is given. It also overrides one for
    // .tsx/.jsx files: marked as TypeScript or JavaScript, they still need the JSX grammar.
    const extension = /\.(\w+)$/.exec(filename ?? '')?.[1];
    const hint = (/^[jt]sx$/i.test(extension ?? '') ? extension : language ?? extension)?.toLowerCase() ?? '';
    // Languages Shiki doesn't know stay plain
    const lang = highlighter.getLoadedLanguages().includes(hint) ? hint : 'text';
    const code = source.replace(/\r\n/g, '\n').replace(/^\n/, '').replace(/\n+$/, '');
    const labels =
        (filename ? `<span class="code-file">${esc(filename)}</span>` : '') +
        (language ? `<span class="code-lang">${esc(language)}</span>` : '');
    return (
        '<div class="code-block">' +
        (labels && `<div class="code-head">${labels}</div>`) +
        highlighter.codeToHtml(code, { lang, theme: 'site' }) +
        '</div>'
    );
}

/** Where an image is shown: the widths to ask the image API for, and how wide it is on the page (`sizes`) */
export interface Frame {
    widths: readonly number[];
    sizes: string;
}

/** The text column. Below 860px it is the page less the margins of the screen and the sheet, which narrow at 768px (blog.css). */
const COLUMN: Frame = {
    widths: [MEASURE / 2, MEASURE, MEASURE * 1.5, MEASURE * 2],
    sizes: `(min-width: 1441px) ${Math.ceil(MEASURE * WIDE_SCALE)}px, (min-width: 860px) ${MEASURE}px, (min-width: 769px) calc(100vw - 140px), calc(100vw - 72px)`,
};

/**
 * microCMS serves images through imgix, which makes AVIF and WebP of them at any width.
 * For an image `width` px wide shown in `frame`: the `<source>` that offers AVIF, the smaller of the
 * two, and the `src`, `srcset` and `sizes` of the `<img>` after it, which asks for WebP.
 * Escaped. Null for an image to leave as it is.
 */
export function resized(src: string, width: number, frame: Frame): { source: string; img: [string, string][] } | null {
    if (!URL.canParse(src) || !width) return null;
    const url = new URL(src);
    // GIFs would lose their animation, SVGs their vectors
    if (url.hostname !== IMAGE_HOST || /\.(gif|svg)$/i.test(url.pathname)) return null;

    const sized = (format: 'avif' | 'webp', w: number) => {
        url.searchParams.set('fm', format);
        url.searchParams.set('w', String(w));
        return esc(url.href);
    };
    // Never upscale: imgix would. Past the image's own width, the last candidate is the image at that width.
    const widths = frame.widths.filter((w) => w < width);
    if (widths.length < frame.widths.length) widths.push(width);
    if (widths.length === 1) {
        return { source: `<source type="image/avif" srcset="${sized('avif', widths[0]!)}">`, img: [['src', sized('webp', widths[0]!)]] };
    }
    const srcset = (format: 'avif' | 'webp') => widths.map((w) => `${sized(format, w)} ${w}w`).join(', ');
    return {
        source: `<source type="image/avif" srcset="${srcset('avif')}" sizes="${frame.sizes}">`,
        img: [['src', sized('webp', widths.at(-1)!)], ['srcset', srcset('webp')], ['sizes', frame.sizes]],
    };
}

/**
 * The body is read inside this element, so that its own paragraphs can be told apart from
 * those in lists, quotes and tables: `article-root > p`. It is taken off again on the way out.
 */
const ROOT = 'article-root';

const rooted = (html: string) => new Response(`<${ROOT}>${html}</${ROOT}>`);

/** The ID of the post that a link to the old blog leads to, when it is one of these posts */
function movedPost(url: URL, titles: ReadonlyMap<string, string>): string | undefined {
    if (!OLD_BLOG_HOSTS.includes(url.hostname)) return undefined;
    const id = url.pathname.split('/').filter(Boolean).at(-1);
    return id !== undefined && titles.has(id) ? id : undefined;
}

/** An absolute http(s) URL */
const ABSOLUTE = /^https?:\/\//i;

/** A URL as a browser reads it on this site: an absolute http(s) one, or a path from the root of the site */
function siteUrl(value: string): URL | null {
    if (ABSOLUTE.test(value)) return URL.canParse(value) ? new URL(value) : null;
    return value.startsWith('/') && URL.canParse(value, ORIGIN) ? new URL(value, ORIGIN) : null;
}

/** The hosts of this site, the old domain's included: all but ORIGIN's lead to it (worker.ts) */
const SITE_HOSTS = [ORIGIN, FORMER_ORIGIN].flatMap((origin) => [new URL(origin).hostname, `www.${new URL(origin).hostname}`]);

/** A page of this site, over https or http: never read from the web */
function onSite(url: URL): boolean {
    return /^https?:$/.test(url.protocol) && SITE_HOSTS.includes(url.hostname) && url.port === '';
}

/** Where an article is on this site, with or without the last slash */
const POST_PATH = /^\/blog\/([\w-]+)\/?$/;

/** The ID of the post a link leads to, here at /blog/<id> or on the old blog, when it is one of these posts */
function linkedPost(url: URL, titles: ReadonlyMap<string, string>): string | undefined {
    if (!onSite(url)) return movedPost(url, titles);
    const id = POST_PATH.exec(url.pathname)?.[1];
    return id !== undefined && titles.has(id) ? id : undefined;
}

/** A link standing alone in a paragraph: its URL and the rel the editor gave it, both decoded, and its href as written */
interface StandaloneLink {
    href: string;
    rel: string;
    /** The card links to this, so it leads exactly where the link did */
    written: string;
    /** The ID of the post it leads to, when it is one of these: its card is made from the post, and nothing is read from the web */
    post?: string;
    /** The link's own id, as written: the card's link keeps it, so what leads to the link still does */
    id?: string;
}

/**
 * Elements that only style text. The URL of a link may be written in them; anything else in a link would be lost with its card,
 * and so would an id one of them has.
 */
const FORMATTING = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'mark', 'span', 'code', 'small', 'sub', 'sup']);

/**
 * The paragraphs of the body that are nothing but a link written out as its URL
 * (`<p><a href="https://…">https://…</a></p>`, as the rich editor makes of a pasted URL), by their
 * position among the paragraphs at the top level of the body: links to another site, and links to
 * one of these posts, at /blog/<id> on this site (the path alone too) or on the old blog. Other links
 * within this site, paragraphs in lists, quotes and tables, a link with text of its own, a link beside
 * anything else, even a <br>, and a link that holds anything but its URL and formatting, such as an
 * image or a <br>, or formatting with an id, are left out.
 */
async function standaloneParagraphs(html: string, titles: ReadonlyMap<string, string>): Promise<Map<number, StandaloneLink>> {
    const found = new Map<number, StandaloneLink>();
    let index = -1;
    let paragraph: { links: number; written: string; rel: string; id: string; text: string; besides: boolean } | null = null;
    let inLink = false;

    await new HTMLRewriter()
        .on(`${ROOT} > p`, {
            element(el) {
                const at = ++index;
                const current = (paragraph = { links: 0, written: '', rel: '', id: '', text: '', besides: false });
                el.onEndTag(() => {
                    paragraph = null;
                    if (current.links !== 1 || current.besides) return;
                    // Both read as URLs, as a browser reads them
                    const href = unescUrl(current.written);
                    const url = siteUrl(href);
                    if (!url || siteUrl(unescUrl(current.text).trim())?.href !== url.href) return;
                    const post = linkedPost(url, titles);
                    // Another site is only ever linked to by its absolute URL
                    if (post !== undefined || (!onSite(url) && ABSOLUTE.test(href))) {
                        found.set(at, { href, rel: current.rel, written: current.written, ...(post !== undefined && { post }), ...(current.id && { id: current.id }) });
                    }
                });
            },
            // Text inside the link and around it: around it, only white space is allowed
            text(chunk) {
                if (!paragraph) return;
                if (inLink) paragraph.text += chunk.text;
                else if (unesc(chunk.text).trim()) paragraph.besides = true;
            },
        })
        .on(`${ROOT} > p *`, {
            element(el) {
                if (!paragraph) return;
                if (inLink) {
                    if (!FORMATTING.has(el.tagName) || el.hasAttribute('id')) paragraph.besides = true;
                    return;
                }
                if (el.tagName !== 'a' || paragraph.links++ > 0) {
                    paragraph.besides = true;
                    return;
                }
                paragraph.written = el.getAttribute('href') ?? '';
                paragraph.rel = unesc(el.getAttribute('rel') ?? '');
                paragraph.id = el.getAttribute('id') ?? '';
                inLink = true;
                el.onEndTag(() => {
                    inLink = false;
                });
            },
        })
        .transform(rooted(html))
        .text();
    return found;
}

/**
 * The links of the body to other sites that are shown as a card when the page they lead to can be read, in order.
 * Links to these posts are not among them: their cards are made from the posts.
 */
export async function standaloneLinks(html: string, titles: ReadonlyMap<string, string>): Promise<string[]> {
    return [...(await standaloneParagraphs(html, titles)).values()].filter((link) => link.post === undefined).map(({ href }) => href);
}

/** Box of the picture on a card and of the icon, in CSS px: blog.css sizes them the same */
const CARD_IMAGE = { width: 176, height: 92 };
const CARD_ICON = 16;

/** The box of the picture, which grows with the text above 1440px. The eyecatch is asked for at one, two and three times its width. */
const CARD_PICTURE: Frame = {
    widths: [CARD_IMAGE.width, CARD_IMAGE.width * 2, CARD_IMAGE.width * 3],
    sizes: `(min-width: 1441px) ${Math.ceil(CARD_IMAGE.width * WIDE_SCALE)}px, ${CARD_IMAGE.width}px`,
};

/** What the card of a post shows of it */
export type LinkedPost = Pick<Post, 'id' | 'title' | 'description' | 'publishedAt' | 'category' | 'eyecatch'>;

/** An attribute as written: its character references stay as they were. A quote it may hold is the only character that could end the attribute. */
function asWritten(value: string): string {
    return value.replaceAll('"', '&quot;');
}

/**
 * The id of the paragraph or the link a card stands for, as written, so that a link to it still leads to the card.
 * Nothing when there is none.
 */
function idAttribute(id: string | null | undefined): string {
    return id ? ` id="${asWritten(id)}"` : '';
}

/** An image from another site: never in the way of the page, and told nothing of it */
function foreignImage(className: string, src: string, width: number, height: number): string {
    return `<img class="${className}" src="${esc(src)}" alt="" width="${width}" height="${height}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
}

/**
 * A link that stands alone in its paragraph, as a card: the title of its page, a line of its
 * description, its domain with its icon, and its picture. Everything from the page is escaped.
 * `id` is that of the paragraph.
 */
function linkCard(link: StandaloneLink, preview: LinkPreview, id: string | null): string {
    const url = new URL(link.href);
    const domain = domainToUnicode(url.hostname).replace(/^www\./, '') || url.hostname;
    // Other sites open in a new tab, as the links in the text do
    const rel = [...new Set([...link.rel.split(/\s+/).filter(Boolean), 'noopener'])].join(' ');
    return (
        `<p class="link-card"${idAttribute(id)}><a href="${asWritten(link.written)}"${idAttribute(link.id)} target="_blank" rel="${esc(rel)}">` +
        '<span class="link-card-text">' +
        `<span class="link-card-title">${esc(preview.title)}</span>` +
        (preview.description && `<span class="link-card-desc">${esc(preview.description)}</span>`) +
        '<span class="link-card-site">' +
        (preview.icon ? foreignImage('link-card-icon', preview.icon, CARD_ICON, CARD_ICON) : '') +
        `<span class="link-card-domain">${esc(domain)}</span>` +
        '</span>' +
        '</span>' +
        (preview.image ? `<span class="link-card-image">${foreignImage('link-card-picture', preview.image, CARD_IMAGE.width, CARD_IMAGE.height)}</span>` : '') +
        '</a></p>'
    );
}

/** The eyecatch of a post on its card, as AVIF or WebP at the width of the box. It only adorns the card, whose text names the post. */
function cardPicture(image: MediaImage): string {
    const sources = resized(image.url, image.width, CARD_PICTURE);
    const attributes = [
        'class="link-card-picture"',
        ...(sources ? sources.img.map(([name, value]) => `${name}="${value}"`) : [`src="${esc(image.url)}"`]),
        `alt="" width="${CARD_IMAGE.width}" height="${CARD_IMAGE.height}" loading="lazy" decoding="async"`,
    ].join(' ');
    return sources ? `<picture>${sources.source}<img ${attributes}></picture>` : `<img ${attributes}>`;
}

/** A field of a post as text: anything but a string, a field left out included, is none */
function field(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

/**
 * A link to one of these posts that stands alone in its paragraph, as a card made from the post,
 * with nothing read from the web: its title, a line of its description, its category and date, and
 * its eyecatch. Those it lacks are left out; without a title there is no card, as for another site.
 * It opens here, in the same tab, as the other links within the site do: no target, no rel
 * (noreferrer would hide that the reader came from this site), and → where the card of another site
 * has ↗ (blog.css). A link written as this site's own address leads where it did. One to this site by
 * another of its addresses leads to the same page at that address, query and fragment and all. One to
 * the old blog leads to the post here with its fragment, as in the text: its query was the old blog's.
 * `id` is that of the paragraph.
 */
function postCard(link: StandaloneLink, post: LinkedPost, id: string | null): string | null {
    const title = field(post.title);
    if (!title.trim()) return null;
    const url = siteUrl(link.href)!;
    const href = url.origin === ORIGIN ? asWritten(link.written) : `/blog/${post.id}${esc(onSite(url) ? url.search + url.hash : url.hash)}`;
    const description = field(post.description);
    const category = field(post.category);
    const published = field(post.publishedAt);
    const eyecatch = post.eyecatch && field(post.eyecatch.url) ? post.eyecatch : null;
    return (
        `<p class="link-card link-card-post"${idAttribute(id)}><a href="${href}"${idAttribute(link.id)}>` +
        '<span class="link-card-text">' +
        `<span class="link-card-title">${esc(title)}</span>` +
        (description ? `<span class="link-card-desc">${esc(description)}</span>` : '') +
        '<span class="link-card-site">' +
        (category ? `<span class="link-card-category">${esc(category.toUpperCase())}</span>` : '') +
        (Number.isFinite(Date.parse(published)) ? `<time class="link-card-date" datetime="${esc(published)}">${formatDate(published)}</time>` : '') +
        '</span>' +
        '</span>' +
        (eyecatch ? `<span class="link-card-image">${cardPicture(eyecatch)}</span>` : '') +
        '</a></p>'
    );
}

/** Body images: AVIF or WebP at the widths the column shows. */
function sizeImage(image: HTMLRewriterTypes.Element): void {
    const sources = resized(unesc(image.getAttribute('src') ?? ''), Number(image.getAttribute('width')), COLUMN);
    if (!sources) return;
    for (const [name, value] of sources.img) image.setAttribute(name, value);
    image.before(`<picture>${sources.source}`, { html: true });
    image.after('</picture>', { html: true });
}

/**
 * Rewrites the body of one article for display.
 * `titles` maps the ID of every post to its title, to resolve links between posts.
 * Images load lazily, except the first when `eagerFirstImage`: with nothing above the
 * article's text, it is likely on the first screen, so it is fetched at once and first.
 * A link standing alone in a paragraph becomes a card when `previews` has its page (by `pageKey`),
 * or, for a link to one of these posts, when `posts` has the post (by ID).
 */
export async function renderArticle(
    html: string,
    titles: ReadonlyMap<string, string>,
    {
        eagerFirstImage = false,
        previews = new Map(),
        posts = new Map(),
    }: { eagerFirstImage?: boolean; previews?: ReadonlyMap<string, LinkPreview>; posts?: ReadonlyMap<string, LinkedPost> } = {},
): Promise<string> {
    const highlighter = await highlighterFor(html);
    const cards = previews.size > 0 || posts.size > 0 ? await standaloneParagraphs(html, titles) : new Map<number, StandaloneLink>();

    // What the stream is currently inside of
    let filename: string | null = null;
    let code: { source: string; language: string | null } | null = null;
    let moved: { from: string; title: string } | null = null;
    let images = 0;
    let paragraphs = -1;

    const rewriter = new HTMLRewriter()
        .on(ROOT, {
            element(el) {
                el.removeAndKeepContent();
            },
        })
        // Counted as standaloneParagraphs counts them
        .on(`${ROOT} > p`, {
            element(el) {
                const link = cards.get(++paragraphs);
                if (!link) return;
                const post = link.post === undefined ? undefined : posts.get(link.post);
                const preview = link.post === undefined ? previews.get(pageKey(link.href)) : undefined;
                const id = el.getAttribute('id');
                const card = post ? postCard(link, post, id) : preview ? linkCard(link, preview, id) : null;
                if (card) el.replace(card, { html: true });
            },
        })
        // The page's h1 is the article title
        .on('h1', {
            element(el) {
                el.tagName = 'h2';
            },
        })
        // <div data-filename><pre><code class="language-…"> becomes one highlighted block.
        // The wrapper only exists for blocks that were given a file name.
        .on('div[data-filename]', {
            element(el) {
                filename = unesc(el.getAttribute('data-filename') ?? '');
                el.removeAndKeepContent();
                el.onEndTag(() => {
                    filename = null;
                });
            },
        })
        .on('pre', {
            element(el) {
                const block = (code = { source: '', language: null });
                el.removeAndKeepContent();
                el.onEndTag((end) => {
                    end.before(codeBlock(highlighter, unesc(block.source), block.language, filename), { html: true });
                    code = null;
                });
            },
            text(chunk) {
                if (code) code.source += chunk.text;
                chunk.remove();
            },
        })
        .on('pre *', {
            element(el) {
                if (!code) return;
                const language = /(?:^|\s)language-(\S+)/.exec(el.getAttribute('class') ?? '')?.[1];
                if (language) code.language = language;
                if (el.tagName === 'br') code.source += '\n';
                el.removeAndKeepContent();
            },
        })
        .on('img', {
            element(el) {
                if (eagerFirstImage && images++ === 0) {
                    // Loads at once and ahead of the others, even if the editor marked it lazy
                    el.removeAttribute('loading');
                    el.setAttribute('fetchpriority', 'high');
                } else if (!el.hasAttribute('loading')) {
                    el.setAttribute('loading', 'lazy');
                }
                el.setAttribute('decoding', 'async');
                sizeImage(el);
            },
        })
        .on('iframe', {
            element(el) {
                if (!el.hasAttribute('loading')) el.setAttribute('loading', 'lazy');
                const width = Number(el.getAttribute('width'));
                const height = Number(el.getAttribute('height'));
                if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
                    const style = el.getAttribute('style');
                    el.setAttribute('style', `${style ? `${style}; ` : ''}aspect-ratio: ${width} / ${height}; height: auto;`);
                }
            },
        })
        // Wide tables scroll inside their own box instead of stretching the page
        .on('table', {
            element(el) {
                el.before('<div class="table-scroll">', { html: true });
                el.after('</div>', { html: true });
            },
        })
        .on('a[href]', {
            element(el) {
                const href = unesc(el.getAttribute('href') ?? '');
                if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) return;
                const url = new URL(href);
                // This site, also by the address posts were written with before the move: it opens here
                if (url.origin === ORIGIN || url.origin === FORMER_ORIGIN) return;

                // A link to one of these posts on the old blog: keep the reader here
                const id = movedPost(url, titles);
                if (id !== undefined) {
                    moved = { from: href, title: titles.get(id)! };
                    el.setAttribute('href', `/blog/${id}${esc(url.hash)}`);
                    el.removeAttribute('target');
                    el.removeAttribute('rel');
                    el.onEndTag(() => {
                        moved = null;
                    });
                    return;
                }

                // Other sites open in a new tab, like every external link on this site
                el.setAttribute('target', '_blank');
                const rel = new Set((el.getAttribute('rel') ?? '').split(/\s+/).filter(Boolean)).add('noopener');
                el.setAttribute('rel', [...rel].join(' '));
            },
            text(chunk) {
                // A link written as its bare URL would still show the old address: show the title
                if (moved && unesc(chunk.text) === moved.from) chunk.replace(moved.title);
            },
        });

    return rewriter.transform(rooted(html)).text();
}
