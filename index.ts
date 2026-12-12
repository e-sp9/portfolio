import index from "./index.html";
import things from "./things.html";
import hire from "./hire.html";
import omnis from "./omnis.html";
import { serveBlog, serveDiscovery } from "./blog/dev";
import { serveBlogStyles } from "./blog/site";
import { serveWork } from "./work/site";
import { serveNotFound, serveNotFoundStyles } from "./not-found/page";
import { answerEvent, answerViews } from "./analytics-api";
import { answerWaitlist } from "./waitlist-api";

/** A missing post or case gets the 404 page, as in production */
const orNotFound = (serve: (req: Request) => Promise<Response>) => async (req: Request) => {
  const response = await serve(req);
  return response.status === 404 ? serveNotFound() : response;
};

Bun.serve({
  routes: {
    "/": index,
    "/things": things,
    "/hire": hire,
    "/omnis": omnis,
    "/sitemap.xml": serveDiscovery,
    "/robots.txt": serveDiscovery,
    "/llms.txt": serveDiscovery,
    // The blog comes from microCMS: rendered on request here, written to
    // dist/ by the build (blog/build.ts, run from cms/build.ts).
    "/blog": serveBlog,
    "/blog/*": orNotFound(serveBlog),
    "/blog.css": serveBlogStyles,
    // The cases come from microCMS (cms/content.ts): rendered on request here, written to
    // dist/ by the build (work/build.ts, run from cms/build.ts).
    "/work": serveWork,
    "/work/*": orNotFound(serveWork),
    "/work.css": serveWork,
    // The 404 page's stylesheet (the build writes dist/not-found.css: not-found/build.ts)
    "/not-found.css": serveNotFoundStyles,
    // The shared module for /blog, /work and 404, which have no bundle of their own
    // (the build writes dist/theme-switch.js: package.json)
    "/theme-switch.js": async () => {
      const { outputs } = await Bun.build({ entrypoints: ["./theme-switch.ts"] });
      return new Response(outputs[0]);
    },
    // Use the same analytics handlers as the Worker, without a D1 binding.
    "/api/event": (request) => answerEvent(request),
    "/api/views": (request) => answerViews(request),
    // No D1 here: the form answers 503 (unavailable). Its whole flow, with the local D1 and
    // Turnstile's test keys, runs on wrangler dev (docs/WAITLIST.md).
    "/api/waitlist": (request) => answerWaitlist(request, {}),
  },
  // Serve everything under ./public (3D models etc.) so adding a model
  // requires no server changes.
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (!pathname.includes("..")) {
      const file = Bun.file(`./public${pathname}`);
      if (await file.exists()) {
        return new Response(file, {
          headers: pathname.endsWith(".glb")
            ? { "Content-Type": "model/gltf-binary" }
            : undefined,
        });
      }
    }
    return serveNotFound();
  },
  development: {
    hmr: true,
    console: true,
  },
});
