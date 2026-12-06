import { decodeHTML, decodeHTMLAttribute } from 'entities/decode';
import { esc } from './html';

const HEADINGS = [2, 3, 4, 5, 6].map(level => `.article-body h${level}`).join(', ');

interface Heading {
    id: string;
    text: string;
    keep?: boolean;
}

/** Assign IDs after article transforms, so the IDs in the rendered page are the ones we reserve. */
export function addHeadingIds(html: string): string {
    const headings: (Heading | null)[] = [];
    const idCounts = new Map<string, number>();
    const anchorNames = new Set<string>();
    let excluded = 0;
    let heading: Heading | null = null;
    let text = '';

    new HTMLRewriter()
        .on('[id]', {
            element(el) {
                const id = decodeHTMLAttribute(el.getAttribute('id')!);
                idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
            },
        })
        .on('a[name]', {
            element(el) {
                anchorNames.add(decodeHTMLAttribute(el.getAttribute('name')!));
            },
        })
        .on('pre, code, template', {
            element(el) {
                excluded++;
                el.onEndTag(() => { excluded--; });
            },
        })
        .on(HEADINGS, {
            element(el) {
                const id = decodeHTMLAttribute(el.getAttribute('id') ?? '');
                heading = excluded ? null : { id: /[\t\n\f\r ]/.test(id) ? '' : id, text: '' };
                headings.push(heading);
                el.onEndTag(() => { heading = null; });
            },
            text(chunk) {
                if (!heading || heading.id) return;
                text += chunk.text;
                if (chunk.lastInTextNode) {
                    heading.text += decodeHTML(text);
                    text = '';
                }
            },
        })
        .transform(html);

    // Other elements keep their targets. For each authored heading ID, keep its first use
    // before allocating new IDs, even if a generated heading comes earlier in the article.
    for (const heading of headings) {
        if (heading?.id) idCounts.set(heading.id, idCounts.get(heading.id)! - 1);
    }
    const used = new Set([...idCounts].filter(([, count]) => count > 0).map(([id]) => id));
    for (const heading of headings) {
        if (heading?.id && !used.has(heading.id)) {
            heading.keep = true;
            used.add(heading.id);
        }
    }
    for (const name of anchorNames) used.add(name);

    let index = 0;
    return new HTMLRewriter().on(HEADINGS, {
        element(el) {
            const heading = headings[index++];
            if (!heading || heading.keep) return;
            const words = heading.text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu);
            const base = heading.id || words?.join('-') || 'heading';
            let id = base;
            for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
            used.add(id);
            el.setAttribute('id', esc(id));
        },
    }).transform(html);
}
