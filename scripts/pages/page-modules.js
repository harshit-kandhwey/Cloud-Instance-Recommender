// The one declaration of which modules the tool pages load, and in what order.
// After editing: node scripts/pages/sync-page-modules.js
//
// Add a module to ENGINE if a selector or the worker needs it, otherwise to APP.
"use strict";

const PROVIDERS = ["aws", "azure", "gcp"];

/** @type {Record<string, string[]>} tool page -> the providers it loads */
const PAGES = {
  "aws.html": ["aws"],
  "azure.html": ["azure"],
  "gcp.html": ["gcp"],
  "multicloud.html": PROVIDERS,
};

/**
 * @param {string[]} providers
 * @param {string} kind
 */
const providerFiles = (providers, kind) =>
  providers.map((p) => `src/providers/${p}/${p}-${kind}.js`);

// Blocking head scripts, hand-written in the pages because they sit above the
// stylesheets; listed here for the precache and checked against the pages.
const BOOT = [
  "src/shared/storage-keys.js",
  "src/shared/theme-init.js",
  "src/shared/provider-init.js",
];
const PAGE_BOOT = { "multicloud.html": ["src/ui/multicloud-page.js"] };

// The provider registry and what each provider declares. Every page loads all of
// them: a page sizes from and reads columns of providers whose data it never loads.
const PROFILES = [
  "src/providers/provider-registry.js",
  ...providerFiles(PROVIDERS, "profile"),
];

// Loaded by the pages, the recommendation worker and the test harness.
const ENGINE = [
  ...PROFILES,
  "src/core/rules/rule-engine.js",
  "src/core/rules/user-rules.js",
  "src/core/rules/sizing-policy.js",
  "src/core/engine/resource-type.js",
  "src/core/engine/database-selector.js",
  "src/core/engine/base-instance-selector.js",
];

const FACTORY = "src/core/engine/instance-selector-factory.js";

// A provider's own page-only modules, loaded where its data is.
/** @type {Record<string, string[]>} */
const PROVIDER_APP = {
  aws: ["src/providers/aws/aws-bulk-template.js"],
};
const providerApp = (/** @type {string[]} */ providers) =>
  providers.flatMap((p) => PROVIDER_APP[p] || []);

// Page only.
const APP = [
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
];

// Not on a tool page, but app-portfolio.html must work offline too.
const PRECACHE_ONLY = ["src/features/portfolio.js"];

/** The deferred scripts of one tool page, in load order. @param {string} page */
function pageScripts(page) {
  const providers = PAGES[page];
  if (!providers) throw new Error(`unknown tool page: ${page}`);
  const data = providerFiles(providers, "data");
  const selectors = providerFiles(providers, "instance-selector");
  const specific = providerFiles(providers, "specific");
  // The two layouts differ in where the data manifests and the factory sit.
  const own = providerApp(providers);
  return providers.length === 1
    ? [...data, ...ENGINE, ...selectors, FACTORY, ...specific, ...APP, ...own]
    : [...ENGINE, ...data, ...selectors, ...specific, FACTORY, ...APP, ...own];
}

/** What the recommendation worker imports, in order. */
function engineScripts() {
  return [
    // first: user-rules.js reads the key registry as it loads
    "src/shared/storage-keys.js",
    ...ENGINE,
    ...providerFiles(PROVIDERS, "instance-selector"),
    FACTORY,
  ];
}

/** Every module some page loads, once each, for the service worker. */
function precacheScripts() {
  return [
    ...new Set([
      ...BOOT,
      ...Object.values(PAGE_BOOT).flat(),
      ...Object.keys(PAGES).flatMap(pageScripts),
      ...PRECACHE_ONLY,
    ]),
  ];
}

module.exports = {
  PAGES,
  BOOT,
  PAGE_BOOT,
  PROFILES,
  PROVIDER_APP,
  pageScripts,
  engineScripts,
  precacheScripts,
};
