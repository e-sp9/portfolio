// ─────────────────────────────────────────────────────────────────────────────
// Article body — turns the rich-editor HTML from microCMS into what the
// article page styles: highlighted code blocks, right-sized images, tidy links.
// Runs at build time; no script is shipped for any of it.
// ─────────────────────────────────────────────────────────────────────────────

import { type BundledLanguage, bundledLanguages, createCssVariablesTheme, createHighlighter, type Highlighter } from 'shiki';
import { domainToUnicode } from 'node:url';
import { esc, unesc, unescUrl } from './html';
import { type LinkPreview, pageKey } from './link-preview';
import { ORIGIN } from '../discovery';

/** Width of the text column in CSS px. Keep in sync with --measure in blog.css. */
const MEASURE = 720;

/**
 * Above 1440px the blog grows with the text, up to this factor: --text-u-max in style.css.
 * Image `sizes` give the widest a frame gets there.
 */
export const WIDE_SCALE = 1.28;

const IMAGE_HOST = 'images.microcms-assets.io';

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

/** An absolute link to another site; links to this site and to posts brought over from the old blog are not */
function externalUrl(href: string, titles: ReadonlyMap<string, string>): URL | null {
    if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) return null;
    const url = new URL(href);
    return url.origin === ORIGIN || movedPost(url, titles) !== undefined ? null : url;
}

/** A link standing alone in a paragraph: its URL and the rel the editor gave it, both decoded, and its href as written */
interface StandaloneLink {
    href: string;
    rel: string;
    /** The card links to this, so it leads exactly where the link did */
    written: string;
}

/** Elements that only style text. The URL of a link may be written in them; anything else in a link would be lost with its card. */
const FORMATTING = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'mark', 'span', 'code', 'small', 'sub', 'sup']);

/**
 * The paragraphs of the body that are nothing but a link to another site, written out as its URL
 * (`<p><a href="https://…">https://…</a></p>`, as the rich editor makes of a pasted URL), by their
 * position among the paragraphs at the top level of the body. Paragraphs in lists, quotes and tables,
 * a link with text of its own, a link beside anything else, even a <br>, and a link that holds
 * anything but its URL and formatting, such as an image or a <br>, are left out.
 */
async function standaloneParagraphs(html: string, titles: ReadonlyMap<string, string>): Promise<Map<number, StandaloneLink>> {
    const found = new Map<number, StandaloneLink>();
    let index = -1;
    let paragraph: { links: number; written: string; rel: string; text: string; besides: boolean } | null = null;
    let inLink = false;

    await new HTMLRewriter()
        .on(`${ROOT} > p`, {
            element(el) {
                const at = ++index;
                const current = (paragraph = { links: 0, written: '', rel: '', text: '', besides: false });
                el.onEndTag(() => {
                    paragraph = null;
                    if (current.links !== 1 || current.besides) return;
                    // Both read as URLs, as a browser reads them
                    const href = unescUrl(current.written);
                    const url = externalUrl(href, titles);
                    const text = unescUrl(current.text).trim();
                    if (url && URL.canParse(text) && new URL(text).href === url.href) found.set(at, { href, rel: current.rel, written: current.written });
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
                    if (!FORMATTING.has(el.tagName)) paragraph.besides = true;
                    return;
                }
                if (el.tagName !== 'a' || paragraph.links++ > 0) {
                    paragraph.besides = true;
                    return;
                }
                paragraph.written = el.getAttribute('href') ?? '';
                paragraph.rel = unesc(el.getAttribute('rel') ?? '');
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

/** The links of the body that are shown as a card when the page they lead to can be read, in order */
export async function standaloneLinks(html: string, titles: ReadonlyMap<string, string>): Promise<string[]> {
    return [...(await standaloneParagraphs(html, titles)).values()].map(({ href }) => href);
}

/** Box of the picture on a card and of the icon, in CSS px: blog.css sizes them the same */
const CARD_IMAGE = { width: 176, height: 92 };
const CARD_ICON = 16;

/** An image from another site: never in the way of the page, and told nothing of it */
function foreignImage(className: string, src: string, width: number, height: number): string {
    return `<img class="${className}" src="${esc(src)}" alt="" width="${width}" height="${height}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
}

/**
 * A link that stands alone in its paragraph, as a card: the title of its page, a line of its
 * description, its domain with its icon, and its picture. Everything from the page is escaped.
 */
function linkCard(link: StandaloneLink, preview: LinkPreview): string {
    const url = new URL(link.href);
    const domain = domainToUnicode(url.hostname).replace(/^www\./, '') || url.hostname;
    // Other sites open in a new tab, as the links in the text do
    const rel = [...new Set([...link.rel.split(/\s+/).filter(Boolean), 'noopener'])].join(' ');
    return (
        // As written: its character references stay as they were. A quote it may hold is the only character that could end the attribute.
        `<p class="link-card"><a href="${link.written.replaceAll('"', '&quot;')}" target="_blank" rel="${esc(rel)}">` +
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
 * A link standing alone in a paragraph becomes a card when `previews` has its page (by `pageKey`).
 */
export async function renderArticle(
    html: string,
    titles: ReadonlyMap<string, string>,
    { eagerFirstImage = false, previews = new Map() }: { eagerFirstImage?: boolean; previews?: ReadonlyMap<string, LinkPreview> } = {},
): Promise<string> {
    const highlighter = await highlighterFor(html);
    const cards = previews.size > 0 ? await standaloneParagraphs(html, titles) : new Map<number, StandaloneLink>();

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
                const preview = link && previews.get(pageKey(link.href));
                if (link && preview) el.replace(linkCard(link, preview), { html: true });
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
                if (url.origin === ORIGIN) return;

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
