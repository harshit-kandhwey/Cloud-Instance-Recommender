# Contributing to Cloud Instance Recommender

Thank you for your interest in contributing! This document explains how to get involved.

## Ways to Contribute

- **Bug reports** — Found something broken? Open an issue using the bug report template.
- **Feature requests** — Have an idea? Open an issue using the feature request template.
- **Data updates** — Cloud instance data changes with new generation releases. PRs to refresh instance data are welcome.
- **UI/UX improvements** — Suggest or implement better user experience.
- **Documentation** — Improve the README, user guide, or inline code comments.

## Getting Started

This is a **pure static website** — the site itself has no build step and no compilation. What you clone is what gets served, so you can open any HTML file in a browser and it works.

```bash
git clone https://github.com/harshit-kandhwey/Cloud-Instance-Recommender.git
cd Cloud-Instance-Recommender
# Open any HTML file directly in a browser, or serve with:
python -m http.server 8080
# Then visit http://localhost:8080
```

npm is used **only for development tooling** — Prettier, the TypeScript checker and the test tooling (Playwright, fast-check, axe, and Stryker for the manual mutation gate). Nothing from `node_modules` ever reaches a user's browser, and no npm step is needed to run the site. To use the tooling:

```bash
npm ci                      # install the dev dependencies (Prettier, TypeScript, test tooling)
npm run format              # or format:check — CI fails on unformatted files
npm run typecheck
```

## Project Structure

The module map, load order, worker protocol and stored-data schema are in [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

**Adding a module:** add its path to `scripts/pages/page-modules.js` and run `node scripts/pages/sync-page-modules.js`. The script tags, the service worker precache and the recommendation worker's imports are generated from that list.

**Adding a section to a tool page:** give it an `id`, a link in the page's `nav.rail` menu, and a bulb help button with its popover (`id="help-<section id>"`), on each of the four pages. `tests/suites/infra/page-parity-test.js` checks that the menu, buttons and popovers match.

```
├── index.html              # Landing page
├── aws.html                # AWS recommender
├── azure.html              # Azure recommender
├── gcp.html                # GCP recommender
├── multicloud.html         # Multi-cloud comparison
├── app-portfolio.html      # App Portfolio dashboard + executive Excel
├── user-guide.html         # Interactive user guide
│
├── sw.js                   # Service worker (offline cache) — see note below
│
├── public/
│   ├── manifest.json       # PWA manifest (installable app)
│   └── icon-*.png          # App icons
│
├── assets/
│   ├── fonts/              # Inter and Poppins WOFF2; checksums in SECURITY.md
│   └── templates/          # aws/ (AWS Pricing Calculator bulk templates) and
│                           #   cloud_instance_recommender_template.xlsx (validated input workbook)
│
├── styles/
│   ├── theme.css           # Light/dark theme tokens — new colors go here
│   ├── style.css           # Main styles (uses var(--token) only)
│   ├── portfolio.css       # App Portfolio dashboard styles
│   ├── index_style.css     # Landing page styles
│   ├── user-guide.css      # User guide styles
│   └── inline-utilities.css # Utility classes that replace inline style attributes
│
├── logos/                  # Cloud provider logos
│
├── docs/
│   ├── ARCHITECTURE.md     # Module map, load order, worker protocol, stored data
│   ├── architecture/       # Local-only design-decision reference (gitignored)
│   ├── data/               # CANONICAL-SOURCES.md, DATA-SOURCES.md, RULE-ENGINE-API.md
│   ├── operations/         # RELEASING.md — the release process
│   └── product/            # Local-only future-major working drafts (gitignored)
│
├── scripts/                # Node build tooling (never shipped to the page)
│   ├── data/
│   │   ├── refresh-local.js                   # npm run refresh: the whole pipeline, in order
│   │   ├── fetch-official-{aws,azure,gcp}.js  # Official provider pricing APIs
│   │   ├── fetch-database-aws.js                   # Managed database classes (RDS price list)
│   │   ├── fetch-database-azure.js                 # Azure SQL, PostgreSQL and MySQL (Retail Prices API)
│   │   ├── fetch-database-gcp.js                   # Where Cloud SQL custom sizes are sold
│   │   ├── azure-database-specs.js                 # Hand-kept Azure database sizes, cited
│   │   ├── fetch-vantage.js                   # Specs + families (Vantage API)
│   │   ├── reconcile-data.js                  # Merge; official API wins, rest flagged UNVERIFIED
│   │   ├── data-diff.js                       # Old vs new data, as a refresh-PR report
│   │   ├── recommendation-diff.js             # Recommendation flips across the golden scenarios
│   │   └── split-data.js                      # Monolith to manifest + per-region files
│   ├── pages/
│   │   ├── page-modules.js                    # Which modules the pages load, in order (add one here)
│   │   └── sync-page-modules.js               # Writes that list into the pages and both workers
│   ├── testing/
│   │   ├── build-coverage-inventory.js        # npm run coverage:check gate
│   │   ├── make-template.js                   # Builds the validated Excel template (dropdowns); zero-dep
│   │   └── static-server.js                   # Zero-dep static server for the Playwright rig
│   └── lib/
│       ├── database-data.js                   # Shipped managed-database data shape
│       ├── build-env.js                       # Generic Node/CI primitives (argv, atomic write, sandboxed loaders)
│       └── record-schema.js                   # Shipped record shape (FIELD_ORDER, round8, region loaders)
│
├── tests/                  # Plain-Node suites + golden compare (see tests/README.md)
│
├── js/                     # Residual — everything else moved to src/ in the
│   │                       #   3.16 tail (below). Kept here because neither
│   │                       #   fits the core/providers/features/ui taxonomy.
│   ├── pwa-register.js     # Service-worker registration (loaded by every page)
│   └── vendor/             # Vendored libs + licenses: xlsx.full (SheetJS) PARSES
│                           #   uploads, write-excel-file only WRITES Excel.
│                           #   Keep byte-identical to upstream — never format them.
│
└── src/                    # Modules load in the order listed in the HTML pages;
                             #   they share one global scope (no build step, no
                             #   bundler) regardless of which directory they sit in.
    ├── core/
    │   ├── engine/
    │   │   ├── base-instance-selector.js   # + lazy region loading
    │   │   ├── instance-selector-factory.js
    │   │   ├── generate.js                 # Worker batch runner
    │   │   ├── resource-type.js            # What kind of resource a row is
    │   │   ├── database-selector.js       # Sizes a managed database row
    │   │   └── recommendation-worker.js    # Web Worker batch processing
    │   └── rules/
    │       ├── rule-engine.js
    │       ├── sizing-policy.js            # Sizing policy — statistic per row from ENV, Criticality, Workload; storage
    │       └── user-rules.js               # User-defined conditional rules — model, evaluator, storage
    ├── providers/  # providers/provider-registry.js: what differs between clouds
    │   ├── aws/    # Profile, selector, UI, manifest + regions/ data (35 files),
    │   │           #   database/ data, AWS bulk template
    │   ├── azure/  # Profile, selector, UI, manifest + regions/ data (60 files), database/
    │   └── gcp/    # Profile, selector, UI, manifest + regions/ data (46 files), database/
    ├── features/
    │   ├── expected-use.js      # Expected use per Criticality and its overrides; storage
    │   ├── ingest.js            # Upload (incl. drag & drop), parsing, column mapping
    │   ├── preview.js
    │   ├── portfolio.js         # App Portfolio (loaded only on app-portfolio.html)
    │   ├── xlsx-export.js       # Styled results .xlsx export
    │   ├── xlsx-writer.js       # The .xlsx writer both exports share
    │   ├── downloads.js         # + App Portfolio handoff
    │   ├── fleet-snapshots.js   # Named, versioned snapshots of a run's per-VM results; export/import as a file
    │   ├── snapshot-db.js       # IndexedDB adapter: where snapshots are kept
    │   ├── scenario-compare.js  # Pin + diff two generation runs
    │   ├── simulation.js        # What-if re-run of the last run, never exported or saved
    │   ├── manual-entry.js
    │   └── presets.js           # Filter presets (save/apply, localStorage)
    ├── ui/
    │   ├── charts.js            # Inline-SVG result charts, no library
    │   ├── form-controls.js     # Filters + option readers
    │   ├── multicloud-page.js  # Multicloud filter logic (multicloud.html only)
    │   ├── ui-shell.js          # Page init + accessibility
    │   ├── guide-pages.js       # User guide as one chapter per page
    │   ├── storage-manager-ui.js # Browser storage panel (measure, clear)
    │   ├── user-rules-ui.js     # User-defined rules panel (add/list/delete)
    │   ├── sizing-policy-packs.js # Policy packs and advanced-controls registry
    │   ├── sizing-policy-ui.js  # Sizing policy editor
    │   └── expected-use-ui.js   # Expected-use override editor
    └── shared/
        ├── app-core.js          # State, mapping tables, readiness, regions
        ├── storage-keys.js      # Every localStorage key the app owns
        ├── theme-init.js        # Sets the light/dark theme before first paint
        ├── provider-init.js     # Runs the page's provider toggle on load
        ├── page-actions.js      # Delegated dispatch for the tool pages' controls
        └── storage-manager.js   # Measures, writes and clears the app's own localStorage keys
```

## Updating Instance Data

Instance data is auto-generated from provider APIs — do not edit it manually. Each provider has a small manifest (`src/providers/{p}/{p}-data.js` with the data date, each type's specifications, and the region key list) plus one file per region under `src/providers/{p}/regions/` carrying that region's prices. A type's specs are stored once, in the manifest; the loaders merge the two halves back together at read time, so nothing above a loader sees that the data is stored in two pieces.

To refresh the data, run the pipeline — never hand-edit a region file:

1. Put `VANTAGE_API_KEY` in a gitignored `.env` at the repo root — always required. Add `GCP_BILLING_API_KEY` too unless running with `--specs-only` (below), which skips the official pricing fetch and needs it not at all. The run fails early, naming any key it is missing
2. Run `npm run refresh` — add `-- --specs-only` to skip the official pricing fetch and keep the shipped prices, or `-- --date YYYY-MM-DD` to stamp a specific snapshot date. Each step consumes what the one before it produced: `fetch-official-{aws,azure,gcp}` → `fetch-database-{aws,azure,gcp}` → `fetch-vantage` → `reconcile-data` → `data-diff` → `recommendation-diff` → `split-data` → `golden-run`. The `fetch-database-*` steps write the managed-database files straight into `src/providers/`. Of the rest, only `split-data` writes the shipped data; everything upstream reads it and writes to the gitignored `.refresh-cache/`, where the fresh data waits as `{provider}-monolith.js`. That is what lets both diffs read the old data — specs included — while the new data sits beside it. Reports land in `.refresh-cache/` too
3. Review `.refresh-cache/diff-report.md` and `rec-flips-report.md` plus `reconcile-report.md`, spot-check known instance types, then commit the manifest **and** the regenerated `regions/` files (and any changed `database/` files) together, with a CHANGELOG row. The run has already re-baselined the goldens; commit those that changed
4. **Open a pull request** — refreshed data reaches `main` through review, never a direct push. The scheduled `.github/workflows/data-refresh.yml` runs this same pipeline and opens the same kind of PR, with the goldens already re-baselined, but follows [docs/operations/RELEASING.md](../docs/operations/RELEASING.md#merge-policy-fast-forward-only-never-squash-or-rebase)'s generated-data exception rather than step 3 above: no CHANGELOG row, no annotated tag, and squash-merge from GitHub's button is fine

On a no-op diff nothing downstream runs, so `split-data` never fires and the shipped compute data is left untouched. A pricing run may still have changed the `database/` files, which the diff does not cover, so check `git status`. `scripts/data/split-data.js` can also be run alone against a monolith dropped by hand at `.refresh-cache/{provider}-monolith.js`: it reads that file and writes the manifest and region files, and is idempotent (input and output are different files, so a re-run rebuilds the same manifest). Every validation it performs — the region-set cross-check, the region-invariant specs check, and the full round-trip — runs **before any file is written**, so a rejected monolith changes nothing on disk. That is not the same as a transaction: each file is replaced atomically, but they are replaced one at a time, so an interruption partway (disk full, kill) can still leave some region files new and some old. Re-run it; the result is deterministic.

Where each field comes from, why the official provider APIs outrank the specs source, and which GCP series stay unverified are documented in [docs/data/DATA-SOURCES.md](../docs/data/DATA-SOURCES.md).

If the refresh **adds** a region, also add it to the hardcoded list the provider's selector filters through (`awsRegions` in `src/providers/aws/aws-instance-selector.js`, the display-name map in `src/providers/azure/azure-instance-selector.js`). Those lists feed the manual-entry region autocomplete, while the upload's region chips validate straight against the manifest — so a region that is only in the manifest is accepted from a CSV but never suggested for manual entry. `tests/suites/infra/lazy-test.js` fails when the two disagree. If the refresh **removes** a region, bump `CACHE` in `sw.js` (see "Service Worker" below).

## Service Worker (offline support)

`sw.js` precaches the app shell (pages, stylesheets, scripts, manifest, icon, fonts and the Excel template) and runtime-caches everything else same-origin with stale-while-revalidate, so code and data changes reach users automatically on their next online visit — ordinary changes need no service-worker action.

Four cases do need one:

- **Adding an HTML page or stylesheet** — add it to the `PRECACHE` list in `sw.js` so it works offline from the first install.
- **Forcing a clean re-precache** (e.g. after renaming or deleting shell files) — bump the `CACHE` version string in `sw.js`.
- **A data refresh that removes or renames region files** — bump `CACHE`. Ordinary data refreshes need no bump: changed manifests and region files are picked up by stale-while-revalidate (returning users see the previous data for one visit, then the new data). A _deleted_ file is the exception — revalidating it 404s, so the cache keeps serving the old copy indefinitely, and only a new `CACHE` evicts it. `scripts/data/split-data.js` prints a warning naming every region file it prunes; if that warning appears, bump.
- **A change to the SHAPE of the shipped data** — bump `CACHE`. Stale-while-revalidate can hand a client that already has the new loader a region file in the old format. The loader is written so that merges harmlessly to itself, but that is accidental resilience rather than a property anyone is maintaining, and it costs one line to not depend on it.

Note the service worker only registers on a secure context (GitHub Pages, `localhost`) — pages opened via `file://` simply skip it.

## Running Tests

```bash
node tests/run-all.js       # all suites + golden byte-compare — no install needed
```

That is the quick loop, **not** the full bar. Eight commands across six CI jobs gate every pull request, and the rest need `npm ci` first. [tests/README.md](../tests/README.md) is the single source of truth for testing: the gate list, how to run each one, what the coverage policy requires, what is deliberately left uncovered, and when to regenerate goldens. Check your work against the gate table there before opening a PR rather than against the one command above.

## Versioning and Releases

Versions live only in [CHANGELOG.md](../CHANGELOG.md) and git tags — never in the pages, the README, or `package.json`. Every non-generated commit gets a version, a changelog row, and an annotated tag; a scheduled data-refresh commit follows the exception under "Updating Instance Data" above instead. Releases are published per minor line, from a dedicated `release/<minor>` branch. [docs/operations/RELEASING.md](../docs/operations/RELEASING.md) is the full process, opening a minor through publishing it.

## Pull Request Guidelines

1. **Fork** the repository and create a branch from `main`
2. **Describe** what you changed and why in the PR description
3. **Test** your changes against every gate in [tests/README.md](../tests/README.md#the-gates) — CI runs the tabled gates on every PR; `npm run test:mutation` is the one gate outside CI, run periodically by hand — and check the full flow in a browser with a sample CSV. If you added a guard, plant the bug it exists to catch and watch it go red before trusting it
4. **If an automated review tool comments on the PR, answer every finding it raises individually** — fixed, confirmed stale, rejected with a stated reason, or knowingly deferred. Triaging by which _file_ a finding sits in is not the same as triaging the finding: a file already addressed for one comment can still carry others that were never read.
5. **Keep PRs focused** — one logical change per PR
6. **Do not** commit generated data files unless you are refreshing instance data

## Code Style

- Plain HTML5, CSS3, and vanilla JavaScript (ES6+)
- No frameworks and no build step — the shipped site is raw HTML/CSS/JS. (npm exists for dev tooling only; see [Getting Started](#getting-started).)
- Keep functions small and focused
- Prefer `const` over `let`; avoid `var`
- Use descriptive variable names
- No comments explaining _what_ the code does — only add a comment when the _why_ is non-obvious

**Before hand-listing a fact that names real fields, values, or files, check whether it already has a canonical source — and if it does, derive from that source instead of retyping it.** Two 3.15 bugs shared one root cause: a second, independent copy of a list that already existed elsewhere (`FIELD_ORDER` in `scripts/lib/record-schema.js`) silently fell behind the original when a field was added to one and not the other, and nothing caught it because nothing checked the two against each other. Prefer `specFields(name)` / `priceFields(name)` (or the equivalent for whatever list you're touching) over writing the field names out again. If no canonical source exists yet and you're about to create a second copy of one, that's the signal to introduce one instead.

**[docs/data/CANONICAL-SOURCES.md](../docs/data/CANONICAL-SOURCES.md) is the registry** — check it before adding a new consumer of a shared fact, or before deciding a fact needs a canonical source it doesn't have yet.

**Only one engine may parse a file.** Anything a user supplied is read through `window._xlsxParser` (`ensureXlsxLoaded()` in `ingest.js`), which is checked to be the vendored, patched SheetJS build. Never read through the bare `window.XLSX`. Excel files are written only through `src/features/xlsx-writer.js`, always with `worker: false`: the writer's worker is a `blob:` script that the CSP refuses. `tests/suites/ingest/xlsx-engine-isolation-test.js` and `tests/suites/export/xlsx-writer-test.js` enforce this; the reasoning is in [SECURITY.md](SECURITY.md).

Formatting is Prettier's job, not yours: run `npm run format` before you commit (`npm run format:check` shows what it would change, and is one of the CI gates). `.prettierignore` keeps Prettier away from the vendored builds and the generated region data — never reformat those.

## Input Format

The accepted input format includes these optional columns: `App Name`, `ENV`, `OS`, `Workload`, `Compliance`, `Criticality`, `Min Gen`, `Exclude`, `Include Only`, `Disk (GB)`, `Current Instance Type`, `CPU Architecture`, `Expected Use Min`, `Expected Use Max`, and utilization percentile or peak readings (`… p50`, `… p90`, `… p95`, `… p99`, `… Peak`). `Resource Type` says what a row is; node pools add `Node Count` and `Cluster Name`, and database rows add `DB Engine`, `DB Edition`, `High Availability` and `Storage (GB)`. The README's column table is the full reference.

`App Name` groups VMs by application (App Summary CSV + App Portfolio) and lets VMs inherit a workload from the app→workload mapping panel.

Any sample CSV templates in the repo or in the HTML `<pre>` previews should include the columns `tests/suites/ui/sample-templates-test.js` lists.

**Header matching.** Common variants (`vCPUs`, `RAM`, `Hostname`, …) are auto-mapped to the canonical names; the synonym table is `COLUMN_SYNONYMS` in `src/shared/app-core.js`. Anything ambiguous or missing opens the mapping panel rather than being guessed at. `Resource Type` and the database columns are matched on the exact header only.

**Excel.** A multi-sheet workbook opens the sheet whose headers best look like an inventory — scored with `autoMatchHeaders`, see `pickBestSheet` in `src/features/ingest.js` — and a picker lets the user switch.

**Limits.** An upload is refused above 10 MB, 100,000 rows, 500 columns, or a workbook that declares more than 200 MB uncompressed (`MAX_UPLOAD_SIZE`, `MAX_INVENTORY_ROWS`, `MAX_INVENTORY_COLUMNS` and `MAX_XLSX_UNCOMPRESSED_BYTES` in `src/features/ingest.js`). The user guide states the same numbers by hand, so change both together, and keep `tests/suites/ingest/inventory-limits-test.js` pinned to them.

**Import presets** (`IMPORT_PRESETS`, `src/features/ingest.js`) auto-map a known tool's export — RVTools and AWS Application Discovery Service today. A preset identifies the format by headers that _only_ that tool ships, then names just what the generic matcher cannot work out for itself: the columns it would find ambiguous, the units the header hides, and (via `derive`) any canonical column the format carries only implicitly. ADS, for instance, reports memory _used_ in megabytes; the optimizer needs a percentage on a 0–100 scale, so the derivation is (used ÷ total) × 100.

Keep presets narrow — a preset that claims a file it has not really recognised will mis-map it silently, which is worse than falling back to the mapping panel.

**Build a preset against a real export, never against documentation.** Both existing presets exist because a real file contradicted what a specification would have told you: RVTools writes `Memory` with a thousands separator, so `parseFloat` silently returned a number 1000× too small; and its workbook's `vHost` sheet (the ESXi servers) outscored `vInfo` (the VMs) on generic column counting, so the wrong machines were loaded. Neither is discoverable by reasoning. If you cannot get a genuine export, do not write the preset.

**Memory units are converted only on explicit evidence:** a header that says so (`Memory (MB)`), or an import preset that knows the format's convention. When neither does, the values may only raise the _question_ — a fleet whose median memory is implausible as GB is reported in the input check with both answers offered (`convertMemoryToGb` / `keepMemoryAsGb`), and nothing is touched until one is given.

Do not add a code path that converts on the values alone. A real fleet of 512 GB–1 TB machines exists, and dividing it by 1024 corrupts it exactly as badly as leaving RVTools' MiB alone.

## Reporting Bugs

Please use the [bug report template](ISSUE_TEMPLATE/bug_report.yml). Include:

- Browser and OS
- Steps to reproduce
- What you expected vs. what happened
- A sample CSV if relevant (anonymize sensitive data)

## License of Contributions

This project is licensed under the [PolyForm Noncommercial License 1.0.0](../LICENSE). By submitting a pull request, you agree that:

1. Your contribution is provided under the project's license, and
2. You grant the maintainer a perpetual, worldwide, royalty-free right to use, modify, and **relicense** your contribution as part of this project (this keeps a future move to a more permissive license possible without tracking down every past contributor).

## Questions?

Open a [Discussion](../../../discussions) or reach out at harshitkandhwey@gmail.com.
