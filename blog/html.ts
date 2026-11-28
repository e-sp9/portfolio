import { characterEntitiesHtml4 } from 'character-entities-html4';

/** Escapes text for HTML or XML, in element content and in quoted attributes. */
export function esc(text: string): string {
    return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/**
 * The named character references decoded: those of HTML 4 (&copy;, &mdash;, &hellip; …), and &apos;.
 * &nbsp; is a plain space, as the rich editor means it.
 */
const ENTITIES: Readonly<Record<string, string>> = { ...characterEntitiesHtml4, apos: "'", nbsp: ' ' };

/** Decodes character references: those the rich editor writes, and those other sites' pages do. */
export function unesc(html: string): string {
    return html.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (reference, dec, hex, name) => {
        if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name]! : reference;
        const codePoint = dec ? Number(dec) : parseInt(hex, 16);
        return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : reference;
    });
}
