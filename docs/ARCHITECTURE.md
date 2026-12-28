# Architecture

How the tool is put together: where code lives, what loads in what order, how the recommendation worker talks to the page, and every place the browser stores data. Read this before adding a module, a stored key, or a page. For the working conventions, see [CONTRIBUTING.md](../.github/CONTRIBUTING.md).

## Shape of the system

Cloud Instance Recommender is a static, client-side application. There is no server and no build step. Every script is a classic `<script>` sharing one global scope, and the Content Security Policy sets `connect-src 'none'`, so page code cannot call the network. Region and pricing data ship as static files and are injected as same-origin scripts.

Nothing a user uploads leaves the browser. The persisted data is preferences, manually entered VMs, saved mappings, rules, presets, sizing policies, expected-use limits, fleet snapshots, and a copy of the last results for the App Portfolio page (removed the next time that page is opened after it is a day old), all in the browser's own storage. Snapshots and that copy include the uploaded columns, not the original file. The Browser Storage section on every tool page shows what is stored and lets the user clear it.

## Module map

```
aws.html, azure.html, gcp.html, multicloud.html   the four tool pages (one renderer each)
src/
  shared/      app-core.js        state, mapping tables, readiness, region validation, actionAttrs (control markup)
               storage-keys.js    every localStorage key the app owns
               storage-manager.js measure, write and clear the app's own keys
               page-actions.js    delegated dispatch for controls (data-on-click / data-on-change), only for the names in its PAGE_ACTION_NAMES list, and the data-style applier
               theme-init.js      sets the light/dark theme before first paint and wires the theme toggle (all seven pages)
               provider-init.js   runs the page's provider toggle on load (the four tool pages)
  core/
    rules/     rule-engine.js     ENV / OS / Workload / Compliance rules (window.RuleEngine)
               sizing-policy.js   sizing policy: statistic per row from ENV, Criticality and Workload, with storage
               user-rules.js      user-defined rule model, evaluator and storage
    engine/    generate.js        builds a run and calls the batch runner
               resource-type.js   what a row is (Resource Type) and whether it is sized
               database-selector.js  sizes a managed database row from {P}_DATABASE
               recommendation-worker.js  runs a batch off the main thread
               base-instance-selector.js, instance-selector-factory.js, provider selectors
  providers/   provider-registry.js  what differs between clouds, behind one object (Providers)
               aws/ azure/ gcp/   profile (the declaration), data files, selector, filter UI,
                                  database/ (managed database data); aws/ also has the bulk template
  features/    expected-use.js, ingest.js, manual-entry.js, presets.js, portfolio.js, downloads.js,
               preview.js, scenario-compare.js, simulation.js, fleet-snapshots.js, snapshot-db.js,
               xlsx-export.js, xlsx-writer.js
  ui/          ui-shell.js, form-controls.js, charts.js, user-rules-ui.js,
               sizing-policy-ui.js (the Sizing Policy editor),
               sizing-policy-packs.js (its bundled packs and advanced-controls registry),
               expected-use-ui.js (the expected-use override editor),
               storage-manager-ui.js (the Browser Storage section),
               multicloud-page.js (multicloud.html only: the unified filter getters)
```

Provider-independent modules live under `src/` and are loaded by every tool page. Provider code lives under `src/providers/`, and the core names no provider: it asks `Providers`. The registry and every profile load on every page, the worker and the App Portfolio, ahead of the engine, because a page reads columns and type names of providers whose data it never loads. `provider-boundary-test` fails on a provider name in `src/core`, `features`, `ui` or `shared` outside its short list of values and frozen formats.

### Adding a provider

Write `src/providers/{id}/` (profile, selector, data, filter UI), add the id to `PROVIDERS` in `scripts/pages/page-modules.js`, and run the sync tool. Outside that folder these still need a hand: the four pages' markup and `app-portfolio.html`'s script tags, the sample CSVs, the download names in `page-actions.js`, and the data pipeline under `scripts/data`. The page-parity test fails if the four pages load different provider-independent modules, or load them in a different order.

## Load order

The module lists are declared once, in `scripts/pages/page-modules.js`. `node scripts/pages/sync-page-modules.js` writes them into the marked `page-modules` blocks of the four tool pages, `sw.js` and the recommendation worker; the output is committed, so serving the site still needs no build step. To add a module, add its path to `ENGINE` (a selector or the worker needs it) or `APP`, then run the tool. Do not edit inside the markers: `page-modules-test` fails on any drift, and on a module tag written outside them.

Scripts run in the order the page lists them. Most are deferred; `src/shared/storage-keys.js`, `theme-init.js`, `provider-init.js` and `multicloud-page.js` are blocking head scripts, because they must run before the deferred modules (the theme before first paint, the keys before any module reads one, and the multicloud getters before the modules that would overwrite them). Two rules follow:

- `src/shared/storage-keys.js` loads before any module that reads a key at top level. `user-rules.js`, `presets.js`, `app-core.js`, `ui-shell.js`, `downloads.js`, `ingest.js`, and `manual-entry.js` all read `STORAGE_KEYS` when they load.
- `src/shared/storage-manager.js` loads before the snapshot and storage-panel modules that call it. `fleet-snapshots.js` loads before `storage-manager-ui.js`.

`storage-keys-test` enforces the first rule on all four pages and in the worker.

## The recommendation worker

`src/core/engine/recommendation-worker.js` runs generation off the main thread. It imports the rule and selector modules with `importScripts` (the generated `ENGINE` list above): it loads `storage-keys.js` first, because `user-rules.js` reads the registry at load time.

Messages from the page:

| Message | Fields | Meaning |
| --- | --- | --- |
| `run` | `csvData`, `providers`, `options`, `regionData`, `flags` | Generate for these rows. `regionData` carries the region globals the main thread resolved; `flags` carries each provider's readiness flag, region keys, data date, specs and database data. |

Messages back to the page:

| Message    | Fields          | Meaning                            |
| ---------- | --------------- | ---------------------------------- |
| `progress` | `done`, `total` | Rows processed so far.             |
| `result`   | `results`       | The completed rows.                |
| `error`    | `message`       | The run failed; the page shows it. |

Region data arrives by `postMessage` because the worker cannot fetch. A region the main thread did not send falls back to sample data, so the main thread must send everything it can resolve.

## Managed databases

`src/providers/{p}/database/database-data.js` (`{P}_DATABASE`, written by `scripts/data/fetch-database-{p}.js`) holds each engine's classes per region in price order, or custom-size limits, with no price in it. It is not precached: `loadDatabaseData` injects it before a run that has a database row, and it reaches the worker in the `run` message's flags. What differs between providers is data, not code.

## Engine objects

Four classes name the shapes the engine passes around. Each lives beside the code that builds it, so no page, worker or cache list names them separately. None of them is a result row: rows stay plain objects.

| Class | File | What it is |
| --- | --- | --- |
| `Candidate` | `base-instance-selector.js` | One priced machine in a region's pool |
| `Recommendation` | `base-instance-selector.js` | What one sizing pass returns for one row and provider: a pick, or why there is none. It carries a price for ranking and never enters a row |
| `Policy` | `sizing-policy.js` | A sizing policy. A structured clone to the worker drops the class; `normalizeSizingPolicy` restores it |
| `ValidationResult` | `sizing-policy.js` | A validator's usable value, its problems, and `ok` |

## Stored data

Every key the app owns is listed in `src/shared/storage-keys.js` and nowhere else. `storage-keys-test` fails if a key string appears outside that file.

| Registry id | Key | Owner | Holds |
| --- | --- | --- | --- |
| `appMap` | `cloudInstanceRecommenderAppMap` | `ingest.js` | Application to workload assignments |
| `columnMaps` | `cloudInstanceRecommenderColumnMaps` | `ingest.js` | Saved column mappings, versioned |
| `expectedUse` | `cloudInstanceRecommenderExpectedUse` | `expected-use.js` | Expected-use limits, keyed by page and versioned; may hold application names (below) |
| `filterPresets` | `cloudInstanceRecommenderFilterPresets` | `presets.js` | Named filter presets |
| `fleetSnapshots` | `cloudInstanceRecommenderFleetSnapshots` | `fleet-snapshots.js` | Named snapshots of a run, only where there is no database or a move is incomplete (below) |
| `manualVMs` | `cloudInstanceRecommenderManualVMs` | `manual-entry.js` | VMs entered by hand |
| `portfolioData` | `cloudInstanceRecommenderPortfolioData` | `app-core.js`, `downloads.js` | The portfolio copy of the last run; ignored and removed on read once its `generatedAt` is more than 24 hours old or unreadable (`portfolioCopyIsFresh`), or when the stored text is not valid JSON |
| `sections` | `cloudInstanceRecommenderSections` | `ui-shell.js` | Which sections are collapsed |
| `sizingPolicies` | `cloudInstanceRecommenderSizingPolicies` | `sizing-policy.js` | The sizing policy, keyed by page and versioned (below) |
| `snapshotDeletes` | `cloudInstanceRecommenderSnapshotDeletes` | `fleet-snapshots.js` | Snapshots deleted while the database would not open, until it has had the deletion (below) |
| `stats` | `cloudInstanceRecommenderStats` | `downloads.js` | Local usage counts |
| `theme` | `cloudInstanceRecommenderTheme` | `theme-init.js` | The light or dark choice; absent means follow the OS |
| `userRules` | `cloudInstanceRecommenderUserRules` | `user-rules.js` | User-defined rules, keyed by page |

### Storage manager

`AppStorage` (`src/shared/storage-manager.js`) is the one path for reading the sizes of, writing, and clearing these keys:

- `usage()` returns each owned key's state and size, in UTF-16 bytes, and counts nothing outside the registry.
- `write(id, value)` returns `{ ok }` or `{ ok: false, reason }`. A browser quota error is `quota`; any other failure is `unavailable`. Neither throws, and an earlier value survives a refused write.
- `clear(id)` and `clearAll()` remove owned keys only.

The storage quota is set by the browser, typically about 5 MB per site. The app measures usage rather than assuming a budget.

### Fleet snapshot entry

`FleetSnapshots` (`src/features/fleet-snapshots.js`) owns the entries and decides where they are kept (see Snapshot database below); under the `fleetSnapshots` key they are one JSON array. Each entry:

| Field | Type | Notes |
| --- | --- | --- |
| `v` | number | `1` when every row is compute, `2` when any is not, so a build that predates Resource Type keeps the entry without reading it. Entries with a version other than these two are ignored on read, not migrated, and left untouched in storage by a save or delete. |
| `id` | string | Unique within the list. |
| `name` | string | Trimmed, 1 to 60 characters, unique within the list. |
| `takenAt` | string | ISO 8601 time the snapshot was built. |
| `providers` | string[] | Providers the run used. |
| `rules` | object[] | The user-defined rules the run applied. |
| `rows` | object[] | A copy of the run's per-VM results. |
| `sizingPolicy` | object or null | The policy the run sized on; `null` when it sized without one. Absent in entries saved before it was recorded, which read as "not recorded" (see Sizing policy). |

Each result row carries the uploaded columns of its VM next to the recommendation, so a snapshot holds the inventory's data, though not the original file; an exported snapshot file holds the same rows. A snapshot never stores `priceSavings`. That value lives on the results array, not on a row, so copying rows cannot carry it.

Drift comparison (`FleetSnapshots.compareFleet`) treats two runs as the same estate only when their `VM Name` sets overlap by at least `MIN_OVERLAP` (90%) of the larger side, and both sides have unique, non-blank names. Anything else is refused, and the refusal names what was added and removed.

### Snapshot file (3.22)

`exportEntry` writes one stored snapshot as JSON (`format: "cir-fleet-snapshot"`, `v` as for the stored entry, name, `takenAt`, providers, rules, `sizingPolicy` when recorded, rows) and `importText` reads such a file back through the same `build` and `save` as a captured run, so the quota check and the two-tab guard apply. `parseImport` refuses, with a named reason and without storing anything: text over 192 MB, anything that is not JSON, a file of another format or version, more than 20,000 rows, a row holding anything but plain values, a key that would reach an object's prototype (`__proto__`, `constructor`, `prototype`), more than 8 providers or 500 rules, a sizing policy that is present but not complete and valid, and a missing date or name. A name already in use is a refusal that carries a suggested rename; an import never replaces an existing snapshot. `exportEntry` flags a file that is over the row or size cap (`overCap`), since this build would refuse it.

The caps come from a measured fleet (Chromium, all three providers, both recommendation types, policy sizing): without the explanation columns a VM is about 3.1 KB of JSON; with them (101 columns) about 6.4 KB, so 20,000 VMs make 122 MB, 160 MB with 60 extra uploaded columns, and 159 MB on a `?debug` run. At 20,000 VMs an import takes 7 to 23 seconds and the page holds 1.1 to 1.6 GB of heap. Re-measure before raising them.

### Snapshot database (IndexedDB)

`SnapshotDB` (`src/features/snapshot-db.js`) stores the same entries in IndexedDB: database `cir-fleet-snapshots`, version 1, object store `snapshots` with generated keys (so entries list in save order), a unique index on `id` and an index on `name`. The tool pages load it, and it is the store for snapshots; callers reach it only through `FleetSnapshots`, whose `list`, `save`, `remove`, `exportEntry`, `importText` and `clear` are asynchronous.

`list`, `get`, `save`, `remove` and `clear` are asynchronous and never reject. Each resolves to `{ ok: true, ... }` or `{ ok: false, reason, detail }`, and a failed `list` carries no `entries`. The reasons are `unavailable` (no IndexedDB, a refused open, or one that does not answer within 10 seconds), `blocked`, `newer-version` (a later build wrote the database), `quota`, `invalid`, `duplicate`, `duplicate-id`, `missing` and `failed`. A write is reported only after its transaction commits, `save` never overwrites, and an entry of another version is left in place by `save` and `remove`.

**One operation at a time.** `FleetSnapshots` queues every storage operation, and holds a Web Lock of the same name where the browser has them, so a move in one tab cannot copy an entry back after a delete or clear in another.

**Moving old snapshots.** Before a list, any array under the key is moved: each element is read by id; a missing one is saved and read back; it counts only if what the database returns is identical to it. The key is removed only when every element counts and the stored text has not changed since it was read. Otherwise the whole key stays and the move is tried again on the next list. A refused element (another version, a name the adapter will not take, a name or id already held by a different entry, no room) and text that is not a list are therefore never removed. Elements that are readable but not in the database are listed after the database's own, and `remove` deletes the key's identical copy before the database's, so a move cannot bring a deleted snapshot back.

**When the database is not there.** Without IndexedDB the key is used as before and the panel says so. If it exists but cannot be opened, the list is reported as failed (the panel says storage is unavailable and shows only what the key holds), and a save goes to the key, to be moved later. Any other database failure refuses the save with its reason. A failed list is never shown as "No snapshots saved".

**Deleting while it will not open.** A snapshot held under the key can still be deleted when the database reports `unavailable`, `blocked` or `quota` (not `newer-version` or `failed`). The key's copy is removed and `{ "v": 1, "deleted": [{ "id", "ref" }] }` is written under `snapshotDeletes`, `ref` being `refOf` the entry; if the record cannot be written the copy is put back. The next list that reaches the database applies each record before any move: it removes a matching copy from the key and from the database, never an entry with other content under the same id, then drops the record. Until then a matching entry is not listed. A record that is damaged or of another version is neither applied nor written over. Clearing the snapshot row in this state removes and records the key's snapshots the same way; "Clear all app data" also keeps the record. Clearing the record's own row can bring deleted snapshots back. A build without this record, and a database-using build that has not yet listed, still shows the database's copy.

**Telling entries apart.** A row carries `refOf` (a digest of the whole entry) only when another listed entry has its id, because hashing every large snapshot on each repaint takes seconds.

**Other tabs.** A successful `save`, `remove` or `clear` posts on a `BroadcastChannel` of the lock's name, with no data in the message, and the other tabs re-read their lists (`onRemoteChange`). The panel also listens for the `storage` event and reloads the manual VM list and usage counters, which a tab holds in memory and would otherwise write back.

**Measuring.** `FleetSnapshots.usage()` walks the database by cursor and returns the number of records, those of other versions separately, and their size as UTF-8 JSON, which the Browser Storage section shows on the snapshot row.

**Clearing.** The Browser Storage section's clear of the snapshot row, and of everything, calls `SnapshotDB.clear()` in the same queued step as the key removal and reports a failure. Clearing the snapshot row keeps the key when the database could not be cleared, unless it could not be opened (above). A successful clear also removes `snapshotDeletes`.

An older build of the app reads only the key, so after a rollback the moved snapshots are still in the database but it does not list them.

## Sizing policy

`src/core/rules/sizing-policy.js` decides which utilization statistic a row is sized on (`avg`, `p90`, `p95`, `p99` or `peak`, ascending) from its ENV, Criticality and Workload. It is pure data plus a pure resolver (`resolvePolicyStatistic`). A run reads it only when **Size against** is set to `policy`: `generate.js` snapshots the stored policy into `options.sizingPolicy` (the worker cannot read storage), `recommendation-worker.js` imports the module, and `instance-selector-factory.js` validates the policy once per run and resolves each row's CPU and memory statistics from it. A policy that is not valid, or a missing module, stops that run with the problem named. Every other statistic leaves the policy unread. In a policy run `evaluateDownsizeVeto` (in the factory) checks, for each dimension the sizing pass would downsize, the row's own Peak and p95: Peak at or above `peakMin`, or p95 above `p95Max`, sets `holdCpuDownsize` or `holdMemoryDownsize` in the row's options (honoured by `getOptimizedInstance`, which then keeps that dimension's size) and records the reason in a `Review Flag` column that exists only on optimized policy runs. A missing reading never holds a downsize.

A policy is stored under the `sizingPolicies` key as one entry per tool page, each `{ v: 1, criticality, workload, envCeiling, memoryCeiling, veto }`. Criticality and Workload each name a statistic and the higher wins (a SQL Server workload name the policy does not list takes the `database` one, from `RuleEngine.SQL_WORKLOADS`); the row's ENV class (`production`, `staging` or `dev`, read from `RuleEngine.RECOGNIZED.envClasses`) then caps it; memory is held at `memoryCeiling` or below. The policy also carries the safety veto's thresholds, `veto: { peakMin: 95, p95Max: 85 }` (percent, above 0 and at most 100). A blank or unrecognised ENV is capped like production and a blank Criticality counts as medium, because sizing on the higher figure is the safe error. Every value is checked against the engine's own vocabularies: an entry from another version is dropped for the defaults, and a bad cell keeps its default and is named in the problems the validator returns. A policy that fails validation is never saved.

`src/ui/sizing-policy-ui.js` draws the editor into `#sizingPolicyPanel` on the four tool pages, from the same vocabularies. It reads through `inspectSizingPolicy`, which says what of a stored entry was dropped, saves through `saveSizingPolicy`, and resets with `removeSizingPolicy`, so a reset page follows the shipped defaults rather than a copy of them.

A policy file is `{ format: "cir-sizing-policy", v: 1, page, policy }`. `parseSizingPolicyFile` treats it as untrusted: it refuses, with a reason, text over 64 KB, another format or version, an unknown field, a value the validator rejects, and a policy missing any shipped setting, so nothing in a file is completed from the defaults. An accepted file fills the editor form; only Save stores it.

`sizing-policy-packs.js` holds `SIZING_POLICY_PACKS`, each derived from `DEFAULT_SIZING_POLICY` and filling the form like an import, and `SIZING_ADVANCED_CONTROLS`, the policy groups the editor hides until asked. A gated group is shown whenever its value differs from the shipped one as the panel is drawn or filled, and hiding it changes no value.

A run records the policy it used on its results array, `results.sizingPolicy`: the validated policy, or `null` when the run did not size on one (another statistic, or no optimized pass). It is never on a row or in a results export. Snapshots and pinned scenarios copy it from there, not from storage. The same array carries the run's `userRules` and `filterConfig`, read before the first await, which a snapshot's `rules` and a pin's configuration copy. `readSizingPolicyRecord` reads the policy back: a record that is absent, incomplete or invalid is "not recorded", and is never filled from the defaults. `compareSizingPolicies` words the difference for snapshot and scenario comparisons, including the comparison CSV.

When the stored policy of the page cannot be used in full, the run still takes the shipped defaults for what is missing and says so: `options.sizingPolicyProblems` carries the problems to the run, the page shows them in a toast, each row's `Sized On` ends "saved policy not used in full", and the record gains `notUsed`, the list of problems, which snapshot and scenario comparisons report.

## Expected use

`src/features/expected-use.js` says how busy a machine of each Criticality is expected to be. Only the upload check reads it (`findExpectedUseMismatch` in `ingest.js`, which compares each row's CPU and memory p95 with the limits and asks); no run reads it, and it is not part of the sizing policy or a run's record.

A record is `{ v: 1, criticality, environment, applications }`, one per tool page under the `expectedUse` key. Each map entry is `{ min?, max? }` in percent (0 to 100). `criticality` is keyed by the engine's Criticality values, `environment` by its ENV classes (`production`, `staging`, `dev`, the last holding Dev, Test and QA) and `applications` by the lower-cased, trimmed `App Name`. Each side resolves on its own: the row's `Expected Use Min` / `Max` cell, then the application, then the environment, then the Criticality. In the application and environment maps an absent side inherits and `null` turns it off; in `criticality` an absent side keeps the default and `null` turns it off. A given `environment` or `applications` map replaces the default one whole, so the shipped `dev: { min: null }` can be removed.

`normalizeExpectedUseSettings` validates, `loadExpectedUseSettings` returns a usable record whatever is stored, `saveExpectedUseSettings` refuses an invalid one, and `resolveExpectedUse` applies the order. The upload check does not apply the page's default ENV: a row with no ENV of its own takes no environment entry.

`src/ui/expected-use-ui.js` draws the override editor into `#expectedUsePanel`, inside the Sizing Policy section: a lower and upper limit per ENV class and per application. A blank box inherits and `off` stores `null`. It saves through `saveExpectedUseSettings`, carries `criticality` over unedited, and resets with `removeExpectedUseSettings`. It reads through `inspectExpectedUseSettings`, which says what of a stored entry was dropped.

## Validated input template

`assets/templates/cloud_instance_recommender_template.xlsx` is a ready-to-fill workbook (an `Inventory` sheet with example rows, an `Allowed values` sheet and a `Read me` sheet) whose ENV, OS, Workload and Criticality columns are dropdowns. It is a committed static file produced by `scripts/testing/make-template.js`, not built in the page: the vendored workbook writers cannot emit data validation, and a static file needs no library in the browser. Each tool page's "Download Excel Template" control is a plain `<a download>` link to it (so it works under `connect-src 'none'`), and `sw.js` precaches it so the link works offline. The app reads the `Inventory` sheet because sheets are scored by their columns and the reference sheets carry none of the required ones; `xlsx-ingest-test.js` pins that.

The script uses Node built-ins only. It writes the sheet XML, including the `dataValidations` rules, and a STORE-only zip with a fixed timestamp, so the same inputs always give the same bytes. It reads each dropdown's values from `RuleEngine.RECOGNIZED` (never a copy) and lists them on the `Allowed values` sheet, where each rule points at its range. Compliance is free text because it takes several comma-separated values.

`node scripts/testing/make-template.js` rewrites the file and `--check` fails if the committed file differs from what the script builds now. `tests/suites/export/validated-template-test.js` runs that comparison in the suite, so a change to the engine's vocabularies fails CI until the file is regenerated and committed. The same suite checks that each dropdown offers exactly the engine's values, that the package is well formed, and that the vendored reader opens it.

## Pricing and output

Prices rank recommendations internally. The only price figure shown is the relative per-provider saving (`results.priceSavings`), in the stats bar, the portfolio overview, and the executive print report, always with the data's freshness date. No dollar figure appears in any output, and no export carries a price column.

## Security boundaries

- The Content Security Policy is delivered in a `<meta>` placed before anything that loads a resource, so it governs every script on the page. A meta policy cannot carry `frame-ancestors`, and the static host sets no response headers, so the pages can be embedded in another site's frame; they hold no account and no state-changing action, but a hosting layer that can set headers should add `frame-ancestors 'none'`.
- The Content Security Policy allows scripts and styles only from the site itself. Pages carry no inline script, no inline style block and no style attributes; data-driven styles are set through the CSS object model (`data-style`), and controls dispatch through `data-on-*` attributes. `unsafe-inline` is not used for scripts or styles.
- Stored values are untrusted input. The stored-value loaders for presets, the app map, column mappings, user rules, sizing policies and expected-use settings tolerate malformed and hostile values without throwing; `tests/suites/infra/storage-tamper-test.js` checks this.
- User text reaches the page only through `escapeHtml`, and never through an inline event handler. New UI uses data attributes and a delegated listener.
- Exports escape spreadsheet formula prefixes on every path, through one function (`guardFormula`).
- An upload is refused before it is parsed when it is over 10 MB, 100,000 rows or 500 columns, or is a workbook that declares more than 200 MB uncompressed; imported JSON (presets, rules, snapshot files) is size-capped and shape-checked before anything is stored.
- A control may invoke only a name in `PAGE_ACTION_NAMES`, and the spreadsheet parser is checked for identity and version (`xlsxParserIsSafe`) before it reads an upload.

## Tests and gates

`tests/README.md` describes the six CI jobs. The Node suites run under `tests/run-all.js` and drive the same module files the page loads. End-to-end specs under `tests/e2e/` run the shipped pages in a real browser.
