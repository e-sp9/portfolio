import index from "./index.html";
import things from "./things.html";
import hire from "./hire.html";
import { serveBlog, serveDiscovery } from "./blog/dev";
import { serveBlogStyles } from "./blog/site";
import { serveWork } from "./work/site";
import { serveNotFound, serveNotFoundStyles } from "./not-found/page";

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
    // The view count lives in D1, which only the Worker reaches: here views is null, as the Worker
    // answers without its binding, so the pages show no count and the console no error (page-views.ts)
    "/api/views": () => Response.json({ path: null, views: null }, { headers: { "Cache-Control": "no-store" } }),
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
