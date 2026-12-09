import { characterEntities } from 'character-entities';

/**
 * The arrow at the end of a title that links somewhere (.title-arrow in style.css): drawn by CSS,
 * glued to the last word, and hidden from assistive tech, which reads the title alone.
 */
export const TITLE_ARROW = '<span class="title-arrow" aria-hidden="true"></span>';

/** Escapes text for HTML or XML, in element content and in quoted attributes. */
export function esc(text: string): string {
    return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** The named character references of HTML (&copy;, &mdash;, &check; …), each as the character it stands for */
const EXACT: Readonly<Record<string, string>> = characterEntities;

/** The same, but &nbsp; a plain space: what the rich editor means by it in text */
const TEXT: Readonly<Record<string, string>> = { ...characterEntities, nbsp: ' ' };

function decode(html: string, entities: Readonly<Record<string, string>>): string {
    return html.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (reference, dec, hex, name) => {
        if (name) return Object.hasOwn(entities, name) ? entities[name]! : reference;
        const codePoint = dec ? Number(dec) : parseInt(hex, 16);
        return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : reference;
    });
}

/** Decodes character references in text: those the rich editor writes, and those other sites' pages do. */
export function unesc(html: string): string {
    return decode(html, TEXT);
}

/** Decodes character references in a URL, where &nbsp; is the no-break space it encodes (%C2%A0), as a browser reads it. */
export function unescUrl(value: string): string {
    return decode(value, EXACT);
}
