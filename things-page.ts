import { THINGS, type Thing } from './things';
import { initThemeController } from './theme-controller';
import './theme-switch';

initThemeController();

// ═══════════════════════════════════════════════════════════════════════════════
// CARDS
// ═══════════════════════════════════════════════════════════════════════════════

const EAGER_CARDS = 6;

function esc(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function hostOf(url: string): string {
    try {
        return new URL(url).hostname.replace(/^www\./, '');
    } catch {
        return url;
    }
}

function renderCard(thing: Thing, index: number): HTMLElement {
    const card = document.createElement('article');
    card.className = 'thing panel';
    card.style.animationDelay = `${index * 60}ms`;

    const id = String(index + 1).padStart(2, '0');
    const alt = esc(thing.alt ?? thing.name);
    const link = esc(thing.link);
    const loading = index === 0 ? ' fetchpriority="high"' : index < EAGER_CARDS ? '' : ' loading="lazy"';

    card.innerHTML = `
        <div class="mount">
            <div class="thing-meta">
                <span class="frame-id" aria-hidden="true">${id}</span>
                <span class="thing-cat">${esc(thing.category.toUpperCase())}</span>
                <span class="thing-id" aria-hidden="true">${id}A</span>
            </div>
            <div class="thing-photo">
                <img src="${esc(thing.image)}" alt="${alt}"${loading} decoding="async">
            </div>
        </div>
        <div class="thing-body">
            <h2 class="thing-title"><a class="thing-name" href="${link}" target="_blank" rel="noopener">${esc(thing.name)}<span class="thing-name-arrow" aria-hidden="true"></span></a></h2>
            <p class="thing-note" lang="ja">${esc(thing.note)}</p>
            <div class="thing-link link-row">
                <span class="link-icon" aria-hidden="true">&#9654;</span>
                <span class="link-label">${esc(hostOf(thing.link))}</span>
                <span class="link-arrow" aria-hidden="true">&#x2197;</span>
            </div>
        </div>
    `;
    return card;
}

const grid = document.getElementById('things-grid');
const count = document.getElementById('things-count');

if (grid) {
    const frag = document.createDocumentFragment();
    THINGS.forEach((thing, i) => frag.appendChild(renderCard(thing, i)));
    grid.appendChild(frag);
}

if (count) {
    count.textContent = `${String(THINGS.length).padStart(2, '0')} ITEMS`;
}
