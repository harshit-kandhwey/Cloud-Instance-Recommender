// Service worker: offline support for the (static) Cloud Instance Recommender.
//
// The app shell (HTML + CSS + manifest + icon) is precached on install so
// navigations work offline. Everything else same-origin (JS modules, provider
// data manifests, lazily-loaded region files, vendored SheetJS, logos) is
// cached at runtime with stale-while-revalidate: served instantly from cache
// and refreshed in the background when online, so instance data stays current
// without a build step.
//
// Bump CACHE to force a clean re-precache on the next visit. A data refresh
// normally does NOT need one — two things do:
//   - it DELETES region files: revalidating a deleted file 404s, so the cached
//     copy would be served forever;
//   - the SHAPE of the data changes: stale-while-revalidate can hand a client
//     that already has the new loader a region file in the old format. Today the
//     loader merges such a file to itself and nothing breaks, but that is
//     accidental resilience, not a property anyone is maintaining.
// See "Service Worker" in CONTRIBUTING.md.
//
// CSP note: the page's `connect-src 'none'` restricts fetch/XHR from the page,
// not the service worker — the SW's own fetches run in the worker context
// (GitHub Pages sends no CSP header for sw.js), so caching works. Lazy region
// loading via <script> injection is intercepted here and served from cache.

// Bumped v2 -> v3: css/ renamed to styles/ and manifest.json/icon.svg moved
// into public/, so several PRECACHE keys below changed — a same-name cache
// would keep the old keys around forever unused (activate only deletes whole
// OTHER cache names, never prunes stale keys within one), so this forces a
// clean re-precache instead of accumulating dead entries.
const CACHE = "cir-cache-v16";

// Kept small and stable — anything missed here is still runtime-cached on first
// online visit. cache.add is per-file so one bad path can't abort the precache.
//
// PRECACHE_SCRIPTS holds every module any page loads, so a first-ever offline
// navigation (before any online visit filled the runtime cache) has a full
// application to run, not just a cached page shell.
const PRECACHE_SCRIPTS = [
  // page-modules:start (generated; edit scripts/pages/page-modules.js)
  "src/shared/storage-keys.js",
  "src/shared/theme-init.js",
  "src/shared/provider-init.js",
  "src/ui/multicloud-page.js",
  "src/providers/aws/aws-data.js",
  "src/providers/provider-registry.js",
  "src/providers/aws/aws-profile.js",
  "src/providers/azure/azure-profile.js",
  "src/providers/gcp/gcp-profile.js",
  "src/core/rules/rule-engine.js",
  "src/core/rules/user-rules.js",
  "src/core/rules/sizing-policy.js",
  "src/core/engine/resource-type.js",
  "src/core/engine/database-selector.js",
  "src/core/engine/base-instance-selector.js",
  "src/providers/aws/aws-instance-selector.js",
  "src/core/engine/instance-selector-factory.js",
  "src/providers/aws/aws-specific.js",
  "src/shared/app-core.js",
  "src/ui/ui-shell.js",
  "src/features/expected-use.js",
  "src/features/ingest.js",
  "src/features/manual-entry.js",
  "src/ui/form-controls.js",
  "src/core/engine/generate.js",
  "src/features/preview.js",
  "src/ui/charts.js",
  "src/features/downloads.js",
  "src/features/presets.js",
  "src/ui/user-rules-ui.js",
  "src/ui/sizing-policy-packs.js",
  "src/ui/sizing-policy-ui.js",
  "src/ui/expected-use-ui.js",
  "src/features/xlsx-writer.js",
  "src/features/xlsx-export.js",
  "src/features/scenario-compare.js",
  "src/features/simulation.js",
  "src/shared/storage-manager.js",
  "src/features/fleet-snapshots.js",
  "src/features/snapshot-db.js",
  "src/ui/storage-manager-ui.js",
  "src/shared/page-actions.js",
  "src/providers/aws/aws-bulk-template.js",
  "src/providers/azure/azure-data.js",
  "src/providers/azure/azure-instance-selector.js",
  "src/providers/azure/azure-specific.js",
  "src/providers/gcp/gcp-data.js",
  "src/providers/gcp/gcp-instance-selector.js",
  "src/providers/gcp/gcp-specific.js",
  "src/features/portfolio.js",
  // page-modules:end
];

const PRECACHE = [
  "index.html",
  "aws.html",
  "azure.html",
  "gcp.html",
  "multicloud.html",
  "app-portfolio.html",
  "user-guide.html",
  "styles/theme.css",
  "styles/style.css",
  "styles/index_style.css",
  "styles/portfolio.css",
  "styles/inline-utilities.css",
  "styles/user-guide.css",
  "src/ui/guide-pages.js",
  "assets/fonts/inter-latin.woff2",
  "assets/fonts/poppins-600-latin.woff2",
  "assets/fonts/poppins-700-latin.woff2",
  "docs/images/results.png",
  "docs/images/sizing-policy.png",
  "docs/images/portfolio.png",
  "docs/images/what-if.png",
  "js/pwa-register.js",
  "public/manifest.json",
  "public/icon-32.png",
  "public/icon-180.png",
  "public/icon-192.png",
  "assets/templates/cloud_instance_recommender_template.xlsx",
  ...PRECACHE_SCRIPTS,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        Promise.allSettled(PRECACHE.map((url) => cache.add(url))),
      )
      .then((results) => {
        // A failed add stays tolerated (runtime caching fills the gap on the next
        // online visit), but a first offline visit depends on the precache, so an
        // incomplete one is named rather than silent.
        const failed = PRECACHE.filter(
          (_, i) => results[i].status === "rejected",
        );
        if (failed.length) {
          console.warn(
            `[sw] precache incomplete: ${failed.length} of ${PRECACHE.length} failed: ${failed.join(", ")}`,
          );
        }
      }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    req.mode === "navigate" ? networkFirst(event) : staleWhileRevalidate(event),
  );
});

// A page navigation (typing the URL, following a link) is network-first: a
// returning user's FIRST load after a deploy must see the new HTML, not the
// previous visit's cached shell. Stale-while-revalidate would serve the OLD page
// here and only refresh the cache for the visit after this one — after a deploy,
// every open tab and every fresh load keeps running the previous release until a
// second navigation happens to land after the background refresh completes.
// Falls back to a cached copy of this exact page when offline, then to the
// precached index.html shell as a last resort (unchanged from before).
async function networkFirst(event) {
  const req = event.request;
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    // waitUntil, not awaited here: the worker must not be recycled mid-write, but the
    // response should reach the page immediately rather than wait on the cache put.
    if (res && res.ok && res.type === "basic") {
      event.waitUntil(cache.put(req, res.clone()).catch(() => {}));
    }
    return res;
  } catch {
    return (
      (await cache.match(req)) ||
      (await cache.match("index.html")) ||
      Response.error()
    );
  }
}

async function staleWhileRevalidate(event) {
  const req = event.request;
  const cache = await caches.open(CACHE);
  const cached = await cache.match(req);
  const network = fetch(req)
    .then((res) => {
      // Only cache complete, same-origin OK responses.
      if (res && res.ok && res.type === "basic") cache.put(req, res.clone());
      return res;
    })
    .catch(() => undefined);

  if (cached) {
    event.waitUntil(network); // refresh in the background
    return cached;
  }
  // Navigations never reach here — networkFirst above handles req.mode ===
  // "navigate" — so there is no offline-shell fallback to give a non-navigation
  // request; an uncached asset offline is a genuine miss.
  return (await network) || Response.error();
}
