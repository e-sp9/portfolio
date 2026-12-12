// ─────────────────────────────────────────────────────────────────────────────
// The panels of the top page that come from microCMS: SKILLS, CAREER, WORK,
// MAKING and the posts on other sites in WRITING. index.html has an empty place
// for each; the build writes the entries into the bundled page (dist/index.html),
// in the markup index.html used to carry by hand.
// ─────────────────────────────────────────────────────────────────────────────

import { join } from 'node:path';
import { esc, TITLE_ARROW } from '../blog/html';
import { ORIGIN } from '../discovery';
import type { CareerEntry, MakingEntry, SiteContent, Skill, Work, WritingEntry } from './content';

/** Said where the cases go while there is none: on the top page and at /work */
export const NONE_YET = 'まだありません。';

/** Lines of a panel's entries, indented as in index.html; `depth` is the indentation of the place they go into */
function inside(depth: number, entries: string[]): string {
    return entries.length === 0 ? '' : `\n${entries.join('\n')}\n${' '.repeat(depth)}`;
}

/** A title where <wbr> marks a place it may break: that tag is kept, everything else is text */
const breakable = (title: string) => esc(title).replace(/&lt;wbr\s*\/?&gt;/gi, '<wbr>');

/**
 * A skill's name, and its bar as a meter named by that name. Assistive tech gets the name once, from
 * the meter: the shown name is hidden from it. `index` is the skill's place in SKILLS, the only list
 * of skills on the page, so the name's id is the page's only one.
 */
export function renderSkill({ name, level }: Skill, index: number): string {
    const id = `skill-name-${index + 1}`;
    return `                        <div class="skill-row">
                            <span class="skill-name" id="${id}" aria-hidden="true">${esc(name)}</span>
                            <div class="skill-bar" role="meter" aria-labelledby="${id}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${level}">
                                <div class="skill-fill" style="width:${level}%"></div>
                            </div>
                        </div>`;
}

export function renderCareer({ startYear, endYear, role, company }: CareerEntry): string {
    return `                        <div class="career-entry">
                            <div class="career-year">${startYear} -${endYear === null ? '' : ` ${endYear}`}</div>
                            <div class="career-role">${esc(role)}</div>
                            <div class="career-company">${esc(company)}</div>
                        </div>`;
}

/** What the WORK panel says while there is no case */
export const NO_WORK = `                        <span class="work-desc">${NONE_YET}</span>`;

export function renderWork({ slug, title, summary }: Work): string {
    return `                        <a class="work-entry" href="/work/${slug}">
                            <span class="work-name">${esc(title)}${TITLE_ARROW}</span>
                            <span class="work-desc">${esc(summary)}</span>
                        </a>`;
}

/**
 * Whether `url` is a page of this site, which opens in the same tab: a path from the root
 * (not "//host" or "/\host", which browsers read as another host), or an address on ORIGIN.
 */
export function isSameSite(url: string): boolean {
    if (url.startsWith('/')) return !/^\/[/\\]/.test(url);
    try {
        return new URL(url).origin === ORIGIN;
    } catch {
        return false;
    }
}

/** A new tab for another site, none for a page of this one */
const opens = (url: string) => isSameSite(url) ? '' : ' target="_blank"';

export function renderMaking({ name, url, description, tech, repoUrl }: MakingEntry): string {
    const repo = repoUrl === null ? '' : `<a class="project-repo" href="${esc(repoUrl)}"${opens(repoUrl)}>REPO</a>`;
    return `                        <div class="project-entry">
                            <a class="project-name" href="${esc(url)}"${opens(url)}>${esc(name)}</a>
                            <div class="project-desc">${esc(description)}</div>
                            <div class="project-tech">${esc(tech)}${repo}</div>
                        </div>`;
}

/** 2026-07 and 2024-10-04 both show as the month: 2026.07, 2024.10 */
export function renderWriting({ title, url, date, site }: WritingEntry): string {
    return `                            <a class="writing-entry" href="${esc(url)}" target="_blank" rel="noopener">
                                <span class="writing-title">${breakable(title)}${TITLE_ARROW}</span>
                                <span class="writing-meta"><time datetime="${date}">${date.slice(0, 7).replace('-', '.')}</time> · ${esc(site)}</span>
                            </a>`;
}

/**
 * Rows of SKILLS where the wide-and-short layout sets it in two columns (style.css), filled column
 * by column: half the skills, rounded up, so the ten of now stay five by two and an eleventh adds a row.
 */
export function skillRows(count: number): number {
    return Math.max(1, Math.ceil(count / 2));
}

/** Each place in index.html, what goes into it, and how deep it sits */
function places({ works, profile }: SiteContent): [selector: string, depth: number, entries: string[]][] {
    return [
        ['#skills', 20, profile.skills.map(renderSkill)],
        ['#career', 20, profile.career.map(renderCareer)],
        ['#works', 20, works.length === 0 ? [NO_WORK] : works.map(renderWork)],
        ['#making', 20, profile.making.map(renderMaking)],
        ['#writing-elsewhere', 24, profile.writing.map(renderWriting)],
    ];
}

/** The top page with the entries in their places. A place that is missing is an error, so a panel taken out or renamed is noticed. */
export function renderHome(page: string, content: SiteContent): string {
    const missing = new Set<string>();
    let rewriter = new HTMLRewriter();
    for (const [selector, depth, entries] of places(content)) {
        missing.add(selector);
        rewriter = rewriter.on(selector, {
            element(place) {
                missing.delete(selector);
                // With no post on another site, the rule above them goes too
                if (selector === '#writing-elsewhere' && entries.length === 0) {
                    place.remove();
                    return;
                }
                place.setInnerContent(inside(depth, entries), { html: true });
                if (selector === '#skills') place.setAttribute('style', `--skill-rows: ${skillRows(entries.length)}`);
            },
        });
    }
    const html = rewriter.transform(page);
    if (missing.size > 0) throw new Error(`The top page has no ${[...missing].join(', ')} for the entries from microCMS.`);
    return html;
}

/** Writes the entries into the top page that `bun build` put in `dist`. */
export async function writeHome(dist: string, content: SiteContent): Promise<void> {
    const path = join(dist, 'index.html');
    const page = Bun.file(path);
    if (!(await page.exists())) {
        throw new Error(`${path} is missing: the pages are bundled before /work is built, as \`bun run build\` does.`);
    }
    await Bun.write(path, renderHome(await page.text(), content));
}
