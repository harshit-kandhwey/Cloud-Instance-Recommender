# Rule Engine API

`window.RuleEngine`, defined in [`src/core/rules/rule-engine.js`](../../src/core/rules/rule-engine.js), is the ENV/OS/Workload/Compliance/MinGen policy engine every provider selector runs candidate instances through before ranking. This document is its published, versioned boundary — the part of the module a reader outside this codebase (or a future internal consumer) can depend on without reading the implementation, and the part this project commits to not changing shape without a version bump and a changelog entry below.

This is 3.20's groundwork step for treating the rule engine as a product surface in its own right, not just the internals of the CSV-upload sizing tool wrapped around it (see `ROADMAP.md`'s `### 3.20` section). It does not yet commit to external distribution (no npm package, no separate build) — it commits to the surface being stable and documented where it already lives.

## How to load it

There is no build step in this project (classic scripts sharing one global scope, and `connect-src 'none'`). `rule-engine.js` is a plain `<script>` that assigns `window.RuleEngine` once loaded. It reads one other global, the provider registry, so load these first, in this order: `src/providers/provider-registry.js`, then each `src/providers/{id}/{id}-profile.js`. With those (and without the rest of the app) every function documented below works; none touches the DOM. A provider the registry does not know gets the neutral default of every rule.

## Version

`RuleEngine.apiVersion` — a SemVer string. See [API changelog](#api-changelog) below for what each version changed. This tracks the shape of the surface documented here, independently of the app's own `CHANGELOG.md` version map (an app patch can ship with no change to this surface at all, and vice versa is not expected but not architecturally prevented).

Current: **2.0.0**

## Stable surface

These are the members a consumer should treat as a real contract — signature and behavior change only with a version bump and a changelog entry.

### `apiVersion`

A SemVer string. See [Version](#version) above and the [API changelog](#api-changelog) below — documented there in full; listed here too so this section enumerates every member of the returned object.

### `apply(instances, options, provider)`

The main entry point. Filters and sorts a candidate `Instance[]` against one row's resolved rule inputs (`RuleOptions`), for one `Provider` (`"aws" | "azure" | "gcp"`). Returns `{ instances: Instance[], rules: string[] }` — the surviving/reordered candidates, plus a human-readable audit trail of which rules fired and how many candidates each one removed (or why a rule reports "not applied"). Every rule this file implements is described in the file's own header comment block (Rule 1a–1d, OS, MinGen, Workload preference, GPU, SQL, Burstable preference) — that comment block is the rule reference; this document is the API boundary around it, not a restatement of the rules themselves.

Never throws on a malformed VALUE within `options`: an unrecognised ENV/OS/Workload/Compliance/MinGen string is treated as "no rule fires for this value" and reported as such in the `rules` array, never silently guessed into a different value (the project's rule: never a plausible wrong answer). This guarantee assumes `options` itself is an object — `apply(instances, null, provider)` throws immediately on the first property read, the same as any other function called with a missing required argument; it is not part of the malformed-VALUE contract above.

### `RECOGNIZED`

`{ env: string[], envClasses: { production: string[], staging: string[], dev: string[] }, os: string[], workload: string[], compliance: string[], criticality: string[] }` — the exact vocabularies the upload-time hygiene check and the XLSX template use to say "this value is recognised," read live, never copied (see `docs/data/CANONICAL-SOURCES.md`'s "Recognised ENV / OS / Workload / Compliance / Criticality values" row). `RECOGNIZED.os` is intentionally an exact-match list for the hygiene check's own purposes (flagging nothing but the two real "not Linux" cases so real distro strings like "Ubuntu Linux (64-bit)" are never wrongly flagged); it is **not** the test `apply()` itself runs. The actual OS branch in `apply()` is `isWindowsOS()` — a case-insensitive PREFIX match on the product name, long or short (`Windows`, `Win2019`, `W2K19`), after any `Microsoft` or `MS` — so a value like `"Windows Server 2022"`, absent from `RECOGNIZED.os`'s exact strings, is still correctly treated as Windows by `apply()`. `RECOGNIZED` answers "what should the hygiene check flag," not "what will `apply()` do with this string" — read `isWindowsOS` (exposed separately below) for the latter.

### `WORKLOAD_FAMILIES`

`{ aws: {...}, azure: {...}, gcp: {...} }` — per-provider workload-name → preferred-family-prefix-list map. Each table is declared in that provider's profile (`rules.workloadFamilies`). `RECOGNIZED.workload` is derived from the first registered provider's keys; all three providers' key sets are pinned identical by `tests/suites/engine/workload-vocabulary-parity-test.js`, so reading any one provider's keys is equivalent to reading the recognised workload vocabulary.

### `getPreferredFamilies(workload, provider)`

`(string, Provider) => string[]`. Looks up `WORKLOAD_FAMILIES`, falling back to `"general"` for an unrecognised or blank workload. A name that is not an own key of the table (for example `constructor`) is unrecognised like any other. Pure, no side effects.

### `meetsMinGeneration(inst, minGen, provider)`

`(Instance, string, Provider) => boolean`. The generation comparison the MinGen filter uses; each provider's profile shares its parsing with `generationRank` (below) — see `azureRank` in the Azure profile and `GCP_GEN_ORDER` in the GCP profile. `minGen` is native to the given provider for every current caller (an AWS family number, an Azure v-number, or a GCP family name). One documented exception: on the GCP branch, a bare NUMBER (rather than a GCP family name) is read as a value from the legacy pre-per-provider shared "Min Gen" scale and translated (`num - 3`, floored at 0) — kept only for backward compatibility with that retired scale, not a general cross-provider translation. No current UI sends this form to the GCP branch; a caller that does should treat the result as a comparison against that legacy scale, not a native GCP generation.

### `generationRank(inst, provider)`

`(Instance, Provider) => number`. A comparable "newness" ordinal, higher is newer, for ranking rather than filtering (`meetsMinGeneration` is for filtering). Guaranteed to use the same underlying parse as `meetsMinGeneration` for Azure and GCP, so the two can never disagree about what counts as newer.

### `isWorkloadFit(instance, reqCpu, reqMemory)`

`(Instance, number, number) => boolean`. True when `instance` is close enough in size to `reqCpu`/`reqMemory` that honoring a workload preference for it would not amount to gross over-provisioning (bounded at 2× vCPUs / 4× memory; on GCP a database or SQL Server preference is also bounded at 1.5× the cheapest non-burstable candidate's price, applied by the sort rather than by this function — see the source file's `WORKLOAD_MAX_CPU_FACTOR`/`WORKLOAD_MAX_MEM_FACTOR`). With both bounds `0`/falsy, always true (no requirement to bound against).

## Internal surface (exposed, not yet a stability contract)

These are real exported functions — every one of them is called from elsewhere in this codebase — but their signatures track internal callers' needs first. They may gain parameters or change return shape across a patch release without a changelog entry here; a consumer that needs one of these classifications as a stable contract should ask for it to be promoted to the stable surface above, not depend on it as-is.

`SQL_WORKLOADS`, `isAccelerator`, `isBurstable`, `isCurrentGen`, `isARM`, `isFlagTrue`, `isWindowsOS`, `isUnclassedOS`, `hasNetworkTier`, `burstBandwidthGbps`, `physicalCores` — each is documented in-line in `rule-engine.js` next to its definition; that inline documentation is authoritative for behavior, this list exists only so `tests/suites/infra/rule-engine-api-spec-test.js` can confirm every exported key on `window.RuleEngine` is accounted for somewhere in this document (stable or internal), so an export added or removed here is never silently undocumented.

## Data shapes

`Instance` and `RuleOptions` are documented as JSDoc `@typedef`s at the top of `rule-engine.js` itself — that is their canonical, always-current form (a hand-copy here would drift the moment a field is added). Read them there; this document does not restate them.

## API changelog

| Version | Date | Change |
| --- | --- | --- |
| 2.0.0 | 2026-12-28 | Loading requires the provider registry and profiles first: what differs per provider moved out of the engine into each profile's `rules`. Also adds `SQL_WORKLOADS`, the workload names sized as databases (added in 4.0.10). `isWindowsOS` also accepts vendor-prefixed and short product names, and `apply()` names in its rules an OS that may mean Windows but is not classed so (`isUnclassedOS`). No other member, signature, value or rule outcome changed. |
| 1.1.0 | 2026-10-06 | `RECOGNIZED` adds `envClasses` (the ENV values grouped as `production`, `staging` and `dev`, read by the sizing policy) and `criticality` (the four Criticality values). Additive: no existing member or value changed. |
| 1.0.0 | 2026-09-28 | Initial published surface. No behavior change from the pre-existing `RuleEngine` module — this version marks the existing return-object shape as the documented, versioned boundary for the first time (3.20). |
