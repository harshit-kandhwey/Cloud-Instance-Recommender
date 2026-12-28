# Tests

Plain-Node test harness — no framework, and no npm install for the core suites.

**This file is the single source of truth for testing.** What must be covered, what the gates are, and what is deliberately left uncovered are all below. Other docs link here rather than restating any of it.

## The gates

Six CI jobs run on every pull request and every push to `main`. A PR is green only when all of them are.

| Command | What it proves | CI job |
| --- | --- | --- |
| `npm run format:check` | everything is Prettier-formatted | `format` |
| `node tests/syntax-check.js` | every first-party JS file parses (`node --check`) | `test` |
| `node tests/run-all.js` | all suites pass, and the golden outputs match byte for byte | `test` |
| `npm run coverage:check` | no user-reachable name is untested and unwaived | `test` |
| `npm run typecheck` | `tsc --noEmit` over `src/` (`checkJs` on; `ts-ratchet-test` forbids a `// @ts-nocheck` opt-out) and `tsc -p tsconfig.node.json` over every file in `scripts/` and `tests/` | `typecheck` |
| `npm run test:property` | the engine invariants hold over randomised input | `property` |
| `npm run test:e2e` | the real flow works in a real browser (Chromium + WebKit, one CI run each, side by side) | `e2e` |
| `npm run test:visual` | the rendered pages still look right (Chromium) | `visual` |

`npm run test:mutation` is the one gate **outside** CI — periodic and manual, because a legitimate refactor can move the score. See [Mutation](#mutation).

## Running them locally

The core loop needs nothing installed:

```bash
node tests/run-all.js            # all suites + golden byte-compare
node tests/run-all.js --smoke    # (npm run test:smoke) critical-path subset
node tests/syntax-check.js       # node --check over first-party JS
npm run coverage:check           # behavioral surface covered or waived
node tests/suites/ingest/column-mapping-test.js   # a single suite
```

Suites run in parallel, one per core up to 8, and results still print in name order. The suites `tests/serial.json` names run afterwards, one at a time, because they assert how long something took. `CIR_TEST_JOBS=1` runs everything in series (use it to rule out load when a suite fails), and `CIR_TEST_TIMEOUT_MS` changes the 120s per-suite limit. `syntax-check.js` shares the same pool.

`--smoke` runs only the suites named in `tests/smoke.json` (load → ingest → generate → export) plus the golden compare — a ~3s local sanity pass versus the full run. It is a **developer convenience, not a CI gate**: CI still runs the full suite on every PR and on `main`. A `smoke.json` entry that names a suite which no longer exists is a hard error, so the list can't silently rot.

The remaining gates need dev dependencies, which is why they are kept out of `npm test`:

```bash
npm ci                                    # dev deps for everything below
npx playwright install chromium webkit    # one-time browser download (e2e)

npm run typecheck        # both type programs
npm run test:property    # fast-check engine invariants
npm run test:e2e         # Playwright, Chromium + WebKit
npm run test:visual      # visual regression, Chromium only
npm run format:check     # what `npm run format` would change
```

### Property gate

`tests/property/` runs hundreds of random pools and requests through the real selector pipeline and asserts four guarantees: a matched box always meets the requested size, a no-match happens exactly when nothing fits, a stricter target never returns a cheaper box, and identical input yields an identical recommendation. On failure fast-check prints the shrunk counterexample and a seed to reproduce it.

### Mutation

StrykerJS, driven by `tests/mutation-run.js` — a single-process in-process oracle (Stryker uses the command runner because no framework plugin understands this repo's `vm` harness). Scoped to the engine core (`src/core/rules/rule-engine.js` + `src/core/engine/instance-selector-factory.js`), where a survived mutant is a real test hole.

```bash
npm ci
npm run test:mutation    # ~3 min; HTML report at reports/mutation/index.html
```

Baseline score at introduction was 53%; it measured 40.24% in 3.19 and 43.18% in 3.22 (the `thresholds.break` of 40 in `stryker.config.json` is a ratchet — raise it as the oracle grows, never lower it). `tests/mutation-run.js` is NOT a substitute for `run-all.js`; it is a fast, engine-scoped killer set that also folds in the property gate.

### Visual gate

`tests/visual/` + `playwright-visual.config.js` pin the rendered look of the four provider pages in their empty, pre-upload state (`pages.visual.spec.js`) plus three richer states (`states.visual.spec.js`): the dark theme, the region-validation chips after an upload, and the populated results preview table. `portfolio.visual.spec.js` adds the App Portfolio overview. So an accidental CSS/layout/token regression fails even when every functional assertion still passes.

The catch with pixel baselines is that they are **OS- and engine-specific**: a screenshot taken on Windows or macOS differs from ubuntu on font hinting alone. So the committed baselines are the `-linux` set, generated on the ubuntu CI runner — never on a contributor's machine. Every job names its runner image (`ubuntu-24.04`) rather than `ubuntu-latest`, so a change of the default image can neither move every baseline at once nor break the browser install; moving to a newer image is its own step, which regenerates the baselines. The baselines are committed under `tests/visual/__screenshots__/`, and the `visual` job compares against them on every push and pull request, provided at least one `-linux` baseline is committed (with none, the job skips the compare). To regenerate them after an intended visual change, run the CI workflow manually with `update_baselines=true` (Actions → CI → Run workflow): the `visual` job regenerates the PNGs and uploads them as the `visual-baselines-linux` artifact; review every changed PNG by eye, then commit them.

## What must be covered

The coverage gate is a **tiered policy, not a percentage** — there is no line- or branch-coverage target anywhere in this repo, deliberately. The rule, enforced by `scripts/testing/build-coverage-inventory.js --check` and reported in [coverage-inventory.md](coverage-inventory.md):

- **The build tools have their own tier.** Under `scripts/`, a tool's reachable set is its `main()` plus every function it exports. Each must be covered by a suite (children a suite spawns count, since they inherit the coverage collector) or waived in `coverage-waivers.json` under a `path::name` key with a reason; the gate fails otherwise. The ledger reports it as its own "Build tools" section.
- **The surface** is every top-level `function NAME()` and `window.NAME =` across `src/` (plus `js/pwa-register.js`, the one first-party file the 3.16 tail's js/ -> src/ move left outside `src/`), excluding the generated region files and the `*-data.js` manifests. These are classic scripts, so every top-level function really is a window property that a page or the worker calls by name.
- **Behavioral tier — must be covered or waived.** A name a user can reach: a handler on a real page element (an inline `onclick=`, or a `data-on-<event>` / `data-then-<event>` that the delegated dispatcher reads), a handler in generated markup (an inline handler, a `data-on-<event>`, or `actionAttrs("<event>", "name")` and its `then` option), an `addEventListener` target, or a name the recommendation worker calls. A behavioral name with no suite and no waiver is a **gap**, and the gate fails.
- **Internal tier — waivable in bulk.** A helper reached only through another function. Still never skipped by accident: every waiver carries a written reason in [coverage-waivers.json](coverage-waivers.json).
- **The tier is derived, not declared.** The tool reads the pages and the JS to decide what is reachable, so a name cannot be demoted to "internal" by opinion.
- **Coverage is execution-based, not source-text.** The tool runs every suite under V8's coverage collector; a name counts as covered only when a suite actually ran it. It also exits 1 if any suite fails during that pass, since a partial run cannot produce a trustworthy ledger.

Why tiered: one suite per exported function, over the several hundred globals this app defines, is unfinishable — and an unfinishable gate gets switched off. Gating the reachable surface is the part that stays honest.

**Writing the test itself is a separate discipline from choosing what to test: a guard is not finished until you have planted the bug it exists to catch and watched it go red.** Several guards in this repo passed against a real planted bug, so this is not a formality.

## What is NOT covered

Stated plainly, because a gate's silence reads as approval:

- **A tool's private helpers.** The `scripts/` tier gates each tool's `main()` and exports; a helper reached only through them is listed in the ledger but may be uncovered without failing the gate.
- **`scripts/testing/build-coverage-inventory.js` itself.** It runs on load, so no suite can import it, and the gate is its own check.
- **Waived behavioral names.** Real, reachable code the gate accepts on a written reason rather than a test. The ledger lists each one with its waiver.
- **Uncovered internal helpers.** Allowed by tier, unlisted by policy — the ledger names them all.
- **A line that ran is not a line that was checked.** Coverage cannot tell a real assertion from a call with no oracle behind it. Only the mutation gate answers that, and it is scoped to two engine files.
- **The suites are not a browser.** They run in `vm` against a simulated DOM, so real layout, real event dispatch, real storage and real workers are covered only by the `e2e` (Chromium + WebKit) and `visual` (Chromium) jobs.
- **The visual gate skips when no `-linux` baseline is committed at all**, so an emptied `__screenshots__/` looks exactly like a pass; with any baseline present, a screenshot that lacks its own is written and reported as a failure by Playwright's default.
- **Generated data is excluded from the coverage ledger**, not from every gate — the region files and the manifests are pinned for consistency by `suites/infra/data-integrity-test.js`, which `npm test` runs like any other suite.

## Layout

Suites are grouped by feature area. `run-all.js` and the coverage ledger both recurse, so a suite is found at any nested path:

| Folder | What it covers |
| --- | --- |
| `suites/ingest/` | file upload, CSV/xlsx parsing, sheet & column mapping, paste, input hygiene |
| `suites/engine/` | core sizing — fit, families, generations, nearest-miss, node pools, databases, sizing policy, the worker protocol & watchdog |
| `suites/workload/` | workload-class rules (burstable, GPU, SQL) and app→workload grouping |
| `suites/preview/` | the results preview table — filters, visibility, pagination, search, staleness |
| `suites/export/` | downloads — CSV, xlsx, report, scenario compare, portfolio, no-match export; fleet snapshots and the what-if |
| `suites/manual-entry/` | the manual VM entry form and its bulk edit |
| `suites/ui/` | theme, accessibility, charts, presets, region validation, samples, ranges |
| `suites/infra/` | lazy region loading, monolith fallback, page parity, PWA, vendor integrity, data/manifest integrity, and the build tools |

`suites/harness.js` (the shared simulated-DOM sandbox) stays at the `suites/` root — it is not a suite, so nothing runs it directly.

## How it works

- **`suites/**/*-test.js`** — each suite builds a small simulated-DOM sandbox (`vm.createContext` with stubbed `document`/`localStorage`/`Worker`), loads the real app scripts into it, and drives the actual functions: CSV/xlsx ingestion, column mapping, region validation, lazy region loading, the recommendation worker protocol, preview rendering, accessibility attributes, manual entry, and the split tool.
- **`golden/golden-run.js`** — runs the built-in sample CSV through the pure recommendation pipeline (rule engine + selectors + factory) and serializes exactly like `downloadResults()`. `run-all.js` byte-compares the output against `golden/goldens/*.csv`. Scenarios cover AWS like-to-like, the AWS/Azure/GCP multicloud blend, single-provider Azure and GCP (so a regression isolated to one selector shows on its own line), and a fully filtered-out AWS run that locks the No-Match reason and nearest-miss hint.

## Golden maintenance

The goldens are tied to the committed instance data (see `window.{P}_DATA_DATE` in `src/providers/{p}/{p}-data.js`) — a data refresh regenerates all of them:

```bash
node --max-old-space-size=4096 tests/golden/golden-run.js . tests/golden/goldens
```

The scheduled data refresh runs this itself and commits the result in its pull request, whose flip report is what to read; `npm run refresh` regenerates them too.

A golden also legitimately shifts when a recommendation-logic bug fix changes what the correct output for some row actually is — plenty of real fixes have (Windows-price ranking, Min Gen misreads, the network-tier tie-break, and others). What matters is not the trigger but the review: attribute the diff before adopting it — regenerate from the pre-fix code in a throwaway worktree and diff base-vs-fixed, so the change is isolated to the exact row/column the fix targets, not an unrelated regression riding along. A diff that touches more than the fix explains is a red flag, not a golden to accept.

## Conventions

- A suite exits 0 on success, non-zero on any failed check; `run-all.js` aggregates and prints per-suite PASS/FAIL.
- An async suite runs its body in `settles(async () => { … })` from the harness, so a promise that never settles fails the suite instead of exiting 0. `test-runner-test.js` refuses a bare async block.
- Suites run beside each other: write only under a `mkdtemp` directory, listen only on port 0, and name a suite that needs the machine to itself in `tests/serial.json`.
- Suites are self-contained on purpose (each carries its own sandbox setup) so one suite's stubs can't silently change another's behavior.
