# e-sp9.dev

Source of **[e-sp9.dev](https://e-sp9.dev)** — my personal portfolio.

The home page frames a rotating 3D model of my OMNIS split keyboard as a
black-and-white photograph. The sidebars show skills, career, work,
projects and selected writing. The blog and Things pages mount full-colour
photographs on the same monochrome contact sheet.

## Stack

- [Bun](https://bun.com) — runtime, bundler, and dev server (HTML imports, no bundler config)
- [Three.js](https://threejs.org) — WebGL rendering: AgX tone mapping, fat edge lines via `LineSegments2`
- [glTF Transform](https://gltf-transform.dev) — `.glb` export in the model generation scripts
- [microCMS](https://microcms.io) — where the blog posts, the cases at `/work` and the panels of the top page are written; fetched at build time
- [Shiki](https://shiki.style) — syntax highlighting of the code blocks in posts, also at build time
- [Cloudflare Workers](https://workers.cloudflare.com) — static assets plus a tiny Worker that 301-redirects `www.e-sp9.dev` and the old domain `esp-9.dev` to the apex

## Development

```bash
bun install
bun run dev     # http://localhost:3000 with HMR
bun test        # includes browser and print tests (Chromium and Poppler)
bun run test:e2e # headless Playwright checks
```

The blog print regression checks Chromium's PDF with Poppler's `pdftoppm` and `pdftotext` (`poppler-utils` on Ubuntu, `poppler` on macOS).

`/blog` and `/work` need the microCMS credentials in `.env` (see [Blog](#blog)); the other pages work without them.
The panels of the top page that come from microCMS stay empty until the site is built (see [Work and the top page](#work-and-the-top-page)).

## Build & deploy

```bash
bun run build   # bundle index.html + things.html + hire.html + omnis.html into dist/, generate /blog and /work, copy public/
bun run deploy  # wrangler deploy
```

Everything that comes from microCMS is built right after the pages are bundled, since it also writes
into the top page (see [On the top page](#on-the-top-page)), by one step, [cms/build.ts](cms/build.ts):
it reads the cases and the profile once, then builds the blog and /work from them. Without the microCMS
credentials, or when the content cannot be fetched, the build stops there with an error, on GitHub
Actions too: a deploy never goes out without `/blog` or `/work`.

Pushing to `main`, and publishing, updating, unpublishing or deleting a post in microCMS, deploy
automatically via GitHub Actions ([.github/workflows/deploy.yml](.github/workflows/deploy.yml)).
Required secrets, the microCMS webhook, and token permissions are described in
[docs/DEPLOY.md](docs/DEPLOY.md) (Japanese).

## 3D models

Models are not sculpted in a DCC tool — each one is built in code with three.js math,
then exported to `.glb` with glTF Transform. The Omnis keyboard I am making
is built from the dimensions of its own design
([e-sp9/omnis-keyboard](https://github.com/e-sp9/omnis-keyboard), version A-5.5.2-35deg,
CC BY-NC-SA 4.0), read off its printable parts into [scripts/omnis-a552.json](scripts/omnis-a552.json).
The `.glb` names the design and its license in `asset.copyright`:

```bash
bun scripts/generate-omnis.ts # -> public/models/meshopt/omnis.glb
```

When the keyboard's design changes, read the dimensions again from a checkout of it
(the script checks every STL against the hashes the design records, and stops if the
parts no longer fit together the way the model expects):

```bash
bun scripts/extract-omnis.ts <path to omnis-keyboard>/case/a <commit>
```

The viewer ([main.ts](main.ts)) replaces the materials in the `.glb` and draws edge
lines with an 8° threshold, so smooth surfaces stay clean while deliberate feature
edges read as crisp outlines. A glTF material can name its finish with the extra
`{ "role": "shell" }` (or `lens`, `lcd`, `print`, `button`, `rubber`, `cavity`), and
the part gets that surface from [model-materials.ts](model-materials.ts).
`generate-omnis.ts` writes these roles (its geometry and export helpers
are in [scripts/model-geometry.ts](scripts/model-geometry.ts)). Parts without a role fall back to translucent
glass in three tiers by size, and a mesh named `screen` to the dark glossy screen.

The rotation shows only things I have designed and made myself. To add one: drop the `.glb`
into `public/models/meshopt/` and add one entry to [models.ts](models.ts) — it joins the
rotation in list order (the first entry is shown on load). The name and model type appear at the
lower left of the photograph. The previous/next buttons and `n/m` count appear with two or more models.
`lookUp` lowers the camera for that model, so it is seen from a little below, and `sink`
lowers the model so its whole turn stays inside the frame ([view.test.ts](view.test.ts)
checks every model through a full turn). A negative `lookUp` raises the camera: the
keyboard is seen from above, where its tented key planes show.

## Things

[`/things`](https://e-sp9.dev/things) is a grid of stuff I like. Each card shows a photo,
name, category, a one-liner, and a link. To add one: drop the photo into `public/things/`
and add one entry to [things.ts](things.ts). The page is `things.html` +
`things-page.ts` + `things.css`, built alongside the top page.

## Work and the top page

[`/work`](https://e-sp9.dev/work) shows my client work as case studies: a card per case and nothing
else. Each case gets a page at `/work/<slug>`, and its whole card links there. The build
([work/build.ts](work/build.ts), run from [cms/build.ts](cms/build.ts)) writes static HTML plus one
stylesheet ([work.css](work.css)). With no case, the WORK panel and `/work` say `まだありません。`.

The text is kept in microCMS, in two APIs besides the blog, and read at build time
([cms/content.ts](cms/content.ts)):

- `works` (list): one content per case. Its content ID is the `<slug>` of the page, so it is written
  in lowercase letters, digits and hyphens, and is neither `404` nor `index`: the static assets would
  serve `work/404.html` for every missing `/work/…`, and `work/index.html` at `/work/`. The cases are
  shown in the order of their `order` field. A case that has never been published is left out.
- `profile` (object): SKILLS, CAREER, MAKING and the posts on other sites in WRITING, one repeater
  field each. Other fields are not read: `operationsTitle` and `operations`, for a section `/work`
  used to end with, may stay in microCMS or be deleted.

The same build step writes the entries of SKILLS, CAREER, WORK (a card per case), MAKING and the
posts on other sites into the bundled `dist/index.html` ([cms/home.ts](cms/home.ts)), where
[index.html](index.html) has an empty place for each. So adding a case or editing a panel needs no
change to the code: the change in microCMS starts a deploy (see [docs/DEPLOY.md](docs/DEPLOY.md)).
`bun run dev` serves `index.html` as it is, with those panels empty; to see them, build and serve `dist/`.
`/work` in `bun run dev` is read from microCMS, like `/blog`.

When microCMS cannot be read, or what it answers does not fit (a field left empty, a link that is not
`http(s)`, a date not on the calendar, a content ID that cannot be a URL, a list of cases that does not
come whole, a profile never published), the build stops with an error that says where, and nothing is
deployed: the live site stays as the last deploy left it. The content is never taken from a copy kept
in the code, since a copy would go stale and bring back what was changed or taken out in microCMS.

The key the build reads with (`MICROCMS_API_KEY`) may only GET. With "下書きコンテンツの全取得" or
"公開終了コンテンツの全取得" it would also read drafts and unpublished content; the build leaves out
cases never published, but cannot tell a case that has been unpublished.

The schemas of the two APIs are in [cms/schema/](cms/schema/), in the shape of microCMS's API schema
export, to import when creating the APIs. [cms/seed/](cms/seed/) holds sample content,
as it is put into microCMS: `works.json` is a list of cases (`PUT /api/v1/works/<id>` with the rest of
each entry as the body), `profile.json` the body of `PATCH /api/v1/profile`. The build never reads the
seed; the tests do, as the content of the site.

The first time, before the code that reads the two APIs goes into `main` (steps in
[docs/DEPLOY.md](docs/DEPLOY.md), section 4):

1. Create the two APIs from the schema files, and check that `MICROCMS_API_KEY` may GET them and nothing more.
2. With my go-ahead, the portfolio PM (a bot) puts the seed in through the API, published, with a key of
   its own that may PUT `works` and PATCH `profile`. If `profile`, still empty, does not take the PATCH,
   I save it once in the admin screen and the PM puts it in again.
3. Run `bun ./cms/check.ts` with the production key in `.env`: it reads the two APIs as the build does and
   prints the cases and the counts of each panel, then whether that is the same as `cms/seed/`.

## Omnis

[`/omnis`](https://e-sp9.dev/omnis) is the page of the keyboard: the same model as the top page,
turning in a box of the page ([omnis-view.ts](omnis-view.ts) on the renderer, light and model
preparation shared with the top page in [model-scene.ts](model-scene.ts)), renders of the design,
what is settled and what is still in development, and a form to be told when it is released. The
form posts to `/api/waitlist` in the Worker ([waitlist-api.ts](waitlist-api.ts)), which keeps the
address in D1 behind a same-origin check, a hidden field, a rate limit and Cloudflare Turnstile;
[docs/WAITLIST.md](docs/WAITLIST.md) (Japanese) has the setup for production and how to try it
locally. The top page links to it beside the model's name.

## Hire

[`/hire`](https://e-sp9.dev/hire) is where to ask me for work: what I can take on, the kinds of
work I accept, and how to reach me. It is a static page, `hire.html` + `hire.css` (plus the theme toggle
in `hire-page.ts`), built alongside the top page and linked from its LINKS panel.

## Blog

`/blog` lists the posts I write in microCMS. Each post gets a page at
`/blog/<content ID>`, and `/blog/feed.xml` is the RSS feed. All of it is static: the build
([blog/build.ts](blog/build.ts)) fetches every post once, rewrites the body for reading
([blog/article.ts](blog/article.ts): highlighted code, AVIF and WebP images sized for the text column)
and writes plain HTML plus one stylesheet ([blog.css](blog.css)). The client loads the 3D theme switch
([theme-switch.ts](theme-switch.ts)) on first use and handles view counts ([page-views.ts](page-views.ts)).

A link pasted on a line of its own (a paragraph that holds nothing but a URL to another site) is shown
as a small card: the title of the page it leads to, a line of its description, the domain, and the
page's icon and picture. The build reads each of those pages once, for at most 3 seconds and 60 seconds
for all of them ([blog/link-preview.ts](blog/link-preview.ts)), and checks that the icon and the
picture would load here; a page it cannot read in time leaves the link as plain text, and never stops
the build. It connects only to public addresses: a host that resolves to a loopback, private or
link-local address (cloud metadata included), or to the address through which Azure's hosts serve their
machines (168.63.129.16, which GitHub's runners can reach), is not read, and each redirect is checked
the same way before it is followed. Links within a sentence stay as they are.

The microCMS credentials are kept in a local `.env` (git-ignored), and as GitHub Secrets for the deploy workflow:

```bash
MICROCMS_SERVICE_DOMAIN=...   # the "xxx" of xxx.microcms.io
MICROCMS_API_KEY=...          # a key that can GET the `blogs`, `works` and `profile` APIs (GET only: docs/DEPLOY.md)
```

They are used at build time only; the deploy workflow passes them to its build step alone.
A microCMS webhook starts that workflow (`repository_dispatch`) whenever a post is published, updated,
unpublished or deleted, so the live `/blog` follows the CMS without a local build.

### On the top page

The WRITING panel of the top page is the way in. It shows the posts tagged `おすすめ` in microCMS,
newest first, as small cards (the eyecatch, the category and the date, the title), then a link to
`/blog`, then my posts on other sites (from the `profile` API, see [Work and the top page](#work-and-the-top-page)).
The build puts the cards into the bundled `dist/index.html`
([blog/entrance.ts](blog/entrance.ts)), so tagging or untagging a post changes the top page with the
next deploy, and the webhook starts that deploy. With no post tagged, or no such tag at all, the
post published last stands in; while the blog has no post, the panel starts with the link to `/blog`.
`bun run dev` serves `index.html` as it is, without the cards; to see them, build and serve `dist/`.

### Eyecatches and shared pictures

A post's eyecatch is the image set in its `eyecatch` field in microCMS, one made for each post
(1200×630). It shows on the post's card in the list and above the title of its article, sized by
the image API like the other pictures. A post without one keeps the frame on its card, with
`NO IMAGE` in it. Its article shows the category and date above the title.

The picture of a shared link to the article (`og:image` and `twitter:image`) is the image set in its
`ogImage` field ("OGP" in the microCMS admin), one made for each post with its title on it, at its
own URL. It never shows on the page. A post without one is shared with its eyecatch instead, and so
is a post whose `ogImage` has no http(s) URL or no size in whole pixels. A post with neither has no
picture when shared: the site has no image of its own for shared links.

The build only reads both fields: it never makes or sets an image.

## Design

Layout, layer stack, and visual language are documented in [docs/DESIGN.md](docs/DESIGN.md).
