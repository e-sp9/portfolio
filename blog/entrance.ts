// ─────────────────────────────────────────────────────────────────────────────
// The way into the blog from the top page: the WRITING panel of index.html.
// The posts it shows are the ones tagged おすすめ in microCMS, or, while no post
// has the tag, the newest post. The build writes them into the bundled page
// (dist/index.html) as small cards with their eyecatch, so which posts show is
// decided in microCMS: tagging or publishing a post updates it, and its webhook
// starts a deploy.
// ─────────────────────────────────────────────────────────────────────────────

import { join } from 'node:path';
import { formatDate, type Frame, resized } from './article';
import { esc, TITLE_ARROW } from './html';
import type { MediaImage, Post } from './microcms';

/** Name of the tag that puts a post on the top page */
export const PICK_TAG = 'おすすめ';

/** Element of index.html the picks go into. Left empty, it is hidden and the panel opens on the link to /blog. */
const SLOT = '#writing-picks';

/**
 * The posts to show: those tagged おすすめ, in the order given (the build gives them newest
 * first). When no post has the tag, or the tag does not exist, the post published last stands
 * in, so the panel shows the blog as it is now. None while the blog has no post.
 */
export function picks(posts: Post[]): Post[] {
    const tagged = posts.filter((post) => post.tags.includes(PICK_TAG));
    if (tagged.length > 0 || posts.length === 0) return tagged;
    return [posts.reduce((newest, post) => (Date.parse(post.publishedAt) > Date.parse(newest.publishedAt) ? post : newest))];
}

/** Box of the eyecatch on a card at the base size of the sidebar, in CSS px (1200 × 630 scaled): style.css sizes it */
const PICK_IMAGE = { width: 208, height: 109 };

/**
 * How wide the eyecatch is shown (style.css): beside the text on phones, two fifths of the
 * panel; in the narrow sidebar up to 1000px; the width of the sidebar's text from there, which
 * grows with the text above 1440px, and more where the wide-and-short layout widens the sidebar.
 */
const PICK_PICTURE: Frame = {
    widths: [PICK_IMAGE.width, PICK_IMAGE.width * 2, PICK_IMAGE.width * 3, PICK_IMAGE.width * 4],
    sizes: '(max-width: 768px) calc(40vw - 18px), (max-width: 1000px) 98px, (min-width: 1441px) and (min-aspect-ratio: 15/8) 414px, (min-width: 1441px) 273px, 208px',
};

/** The eyecatch of a pick, as AVIF or WebP at the width of its box. It only adorns the card, whose text names the post. */
function pickPicture(image: MediaImage): string {
    const sources = resized(image.url, image.width, PICK_PICTURE);
    const attributes = [
        ...(sources ? sources.img.map(([name, value]) => `${name}="${value}"`) : [`src="${esc(image.url)}"`]),
        `alt="" width="${PICK_IMAGE.width}" height="${PICK_IMAGE.height}" loading="lazy" decoding="async"`,
    ].join(' ');
    return `<span class="writing-pick-image">${sources ? `<picture>${sources.source}<img ${attributes}></picture>` : `<img ${attributes}>`}</span>`;
}

/**
 * The picks as small cards that link to their articles, ready for the slot: the eyecatch, the
 * category and the date, the title. A post without an eyecatch has a card without a picture.
 */
export function renderPicks(picked: Post[]): string {
    return picked
        .map((post) => {
            const category = post.category ? `<span class="writing-pick-cat">${esc(post.category.toUpperCase())}</span>` : '';
            return (
                `<a class="writing-entry writing-pick" href="/blog/${esc(post.id)}">` +
                (post.eyecatch ? pickPicture(post.eyecatch) : '') +
                '<span class="writing-pick-text">' +
                `<span class="writing-meta">${category}<time datetime="${esc(post.publishedAt)}">${formatDate(post.publishedAt)}</time></span>` +
                `<span class="writing-title">${esc(post.title)}${TITLE_ARROW}</span>` +
                '</span>' +
                '</a>'
            );
        })
        .join('');
}

/**
 * Writes the picks into the top page that `bun build` put in `dist`, in place of whatever the
 * slot held. A page without the slot is an error, so a panel taken out or renamed is noticed
 * instead of the picks quietly going missing.
 *
 * The height estimates of style.css (--fit-*) leave the panel out, picks and all, so it never makes
 * the text smaller: each pick lengthens the right sidebar, which scrolls.
 */
export async function writeEntrance(dist: string, posts: Post[]): Promise<void> {
    const path = join(dist, 'index.html');
    const page = Bun.file(path);
    if (!(await page.exists())) {
        throw new Error(`${path} is missing: the pages are bundled before the blog is built, as \`bun run build\` does.`);
    }
    let found = false;
    const html = new HTMLRewriter()
        .on(SLOT, {
            element(slot) {
                found = true;
                slot.setInnerContent(renderPicks(picks(posts)), { html: true });
            },
        })
        .transform(await page.text());
    if (!found) throw new Error(`The top page has no ${SLOT} for the posts of the blog.`);
    await Bun.write(path, html);
}
