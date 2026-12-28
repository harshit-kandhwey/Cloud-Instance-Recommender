# Data sources

The instance specs and the internal ranking pricing are refreshed at **build time** by the `scripts/data/fetch-*.js` scripts and the scheduled data-refresh workflow (3.14). The shipped app never fetches anything — the served page keeps `connect-src 'none'`, and these sources are read only by CI/build tooling.

Pricing is used **internally for ranking only**: no dollar figure is printed in any output. The one price-derived figure shown is an aggregate relative percentage per provider (decision D8, narrowed in 3.17).

## Sources

| Purpose | Source | Endpoint | Auth | Key location |
| --- | --- | --- | --- | --- |
| Specs/families | Vantage instances API | `instances-api.vantage.sh` (`getAllGlobalInstances`) | Email-generated API key | `VANTAGE_API_KEY` (`.env` local / GH secret in CI) |
| AWS pricing | AWS Price List Bulk API | public bulk offer files over HTTPS GET | none | — |
| Azure pricing | Azure Retail Prices API | `prices.azure.com/api/retail/prices` | none (unauthenticated) | — |
| GCP pricing | GCP Cloud Billing Catalog API | `cloudbilling.googleapis.com/v1/services/*/skus` | API key (Cloud Billing API) | `GCP_BILLING_API_KEY` (`.env` local / GH secret CI) |

**Reconciliation:** both the specs source and each provider's pricing API are fetched and merged with the **official provider API as the superior precedence** on every field it carries. A field the official API does not carry is taken from Vantage but flagged UNVERIFIED in the refresh diff. This keeps a scraped/aggregated error from entering the region files unchallenged.

**Cadence:** specs monthly; pricing on a longer (~quarterly) cadence, since provider list prices change rarely. A run that changes neither the compute nor the database data opens no pull request; if it also had to keep a database file because its fetch failed, the workflow run fails so someone sees it.

**Two dates.** Each manifest carries `{P}_DATA_DATE`, the date of the last refresh, and `{P}_PRICE_DATE`, the date of the last pricing run. A specs-only run advances the first and carries the second forward. The app names the price date only when the two differ; a manifest without one was priced on its data date.

**GCP series coverage.** GCP pricing is composed per machine type from the catalogue's series SKUs (`scripts/data/fetch-official-gcp.js`): vCPU × core-hour + memory-GiB × RAM-hour (`SERIES_SKU_NAME`), plus attached local SSD × GiB-month ÷ 730 (`LOCAL_SSD_SKU_NAME`), supported since 3.15.7. Local SSD is quoted per gibibyte-**month** while cores and RAM are per hour, which is why the conversion is explicit.

Which SKU a series uses is a **table, not a rule**. Some series have a per-series local-SSD SKU (`c4`, `c4a`, `h4d`); others have none and are priced from the generic "SSD backed Local Storage" SKU (`a2`, `a3`, `c3`, `c3d`). `z3` is the reason the distinction is a table: it _has_ a per-series SKU that does **not** reproduce its published price, so it is deliberately mapped to the generic one. A new series must be verified against published prices before it is added, never inferred from the naming pattern.

Anything that does not reproduce the published price is left **unmapped/UNVERIFIED** — the Vantage price is kept — rather than reconciled to a wrong composed value, because reconcile prefers the official value and would otherwise overwrite a correct price with a confidently wrong one. Currently UNVERIFIED: `m1`/`m2` (indistinguishable "Memory-optimized" templates), `n1` and `c4d` (no usable catalogue SKU), and the single type `m4-ultramem-224` (composes 24.5% low in all 46 regions, with an unexplained 6.008% gap even against its own per-type SKUs). A refresh that adds such a family surfaces it as UNVERIFIED in the reconcile report for review.

## Windows pricing

Every record carries a Windows price beside the Linux one, and the recommender ranks a Windows row on the Windows price (3.15.x). The three providers supply it differently, and the differences matter when reading a refresh diff:

- **AWS** — vendor-published, `pricing[slug].mswin.ondemand` from Vantage. A **zero** means the machine is not sold with Windows (all Graviton, plus the Inferentia, GPU and FPGA families), and the recommender treats it that way.
- **Azure** — vendor-published, `pricing[slug].windows.ondemand`. Zero carries the same meaning as on AWS. The official fetcher drops `Cloud Services` meters: they share the VM service and SKU names, are priced with Windows included, and would otherwise be read as the Linux rate. It also drops `Basic_` sizes, which share a type name with the `Standard` sizes that are shipped, and reads `Win` in a product name as Windows. Some types, such as `a0`, really do cost the same on both.
- **GCP** — **composed by us**, not published per type: `hourly + vCPUs × licensing` (`scripts/data/fetch-official-gcp.js`). It is therefore **never zero**, and carries no information about whether a machine can run Windows. GCP's Arm types (`c4a`, `n4a`, `t2a`) get a synthetic Windows price like every other type despite not being able to run Windows at all, which is why the rule engine's Arm exclusion has to stay: for GCP it is the only real signal.

**AWS Windows rates.** The Price List carries a second Windows SKU for many types (operation `RunInstances:0002:box`, "License Included - Infrastructure") at the Linux rate. The official fetcher accepts only `RunInstances` for Linux and `RunInstances:0002` for Windows, and it stops the run if a region yields no price for either OS, which would mean the codes had changed. The pricing run of 2026-12-26 found nothing to correct in Vantage's AWS figures across 22,347 type and region pairs. A type the Price List does not carry is still reported as UNVERIFIED.

**One price per slot.** Each official fetcher stops the run if a type, region and operating system receive two different prices, since that means two source entries share one name. A repeat of the same price is ignored.

**Azure prices the feed does not list.** Where Azure lists a type in a region with a Linux price and no Windows one, `reconcile-data.js` sets the Windows price to zero, so Vantage's figure is never ranked on. A type the feed does not list at all under our name keeps both Vantage prices and is reported UNVERIFIED.

**Azure short names.** Vantage lists `e4`, `e8`, `e16`, `e32`, `e64`, `e96`, `e128`, `f32`, `f64`, `fx4` to `fx96` and `m176`, which Azure's own feed never prices. Their rows take the Linux rate from one size and the Windows rate from another, so `fetch-vantage.js` drops them; the full sizes beside them still ship. Other names the feed never prices, such as `m8` or `d2s`, match a single official size and are kept. The engine skips the same names, so data fetched earlier cannot recommend them either.

## Retired sizes

A price feed is no proof a size can be deployed: Azure's still prices some retired series. The engine keeps its own list, `retiredSizes` in each `src/providers/{id}/{id}-profile.js`, and never recommends a name on it. The data stays, so cloud-to-cloud sizing can still read a retired machine's specs. Checked 2026-12-27:

| Sizes | Source |
| --- | --- |
| Azure Av1 (`a0` to `a7`) | [Av1 retirement](https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/retirement/av1-series-retirement) |
| Azure HB (`hb60`, `hb60rs`) | [End of support in 2024](https://learn.microsoft.com/en-us/lifecycle/end-of-support/end-of-support-2024) |
| Azure `e64iv3`, `e64isv3` | [Isolation](https://learn.microsoft.com/en-us/azure/virtual-machines/isolation): sizes with an `i` in the name are deprecated entirely |
| Azure DCsv2 | [DCsv2 retirement](https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/lifecycle/retirement/dcsv2-series-retirement) |
| Azure NC, NCv2, NCv3, ND, NV, NVv3 | [Retirements and capacity restrictions](https://learn.microsoft.com/en-us/azure/virtual-machines/sizes/lifecycle/retirements-and-capacity-restrictions) and the per-series pages it links |
| AWS U-9tb1 to U-24tb1 | [EC2 instance types document history](https://docs.aws.amazon.com/ec2/latest/instancetypes/doc-history.html) |

Add a name only when a vendor page says it is retired or closed to new launches. A missing price, or removal from a size list, is not enough.

**Accepted limitation.** AWS P2, P3 (not `p3dn`), F1 and `g3s.xlarge` and Azure's H series are absent from some vendor lists, with no page found that says they are retired. They are still recommended.

## Key handling

- **Local:** copy `.env.example` to `.env` (gitignored) and fill in `VANTAGE_API_KEY` and `GCP_BILLING_API_KEY`. Never commit `.env`. The local runner imports only those two names from it; any other line (`NODE_OPTIONS`, `PATH`, and so on) is ignored, because the pipeline's child processes inherit the environment it builds.
- **CI:** the same names are GitHub Actions secrets, exposed to the data-refresh workflow as environment variables. AWS and Azure need no key. The workflow's own token is read-only and no checkout keeps a credential; `DATA_REFRESH_PAT` (the push and the pull request, so that the CI checks run on the result) is used only in the last step of the assemble job, after everything that evaluates vendor data has finished.

## Running a refresh

Two paths, same pipeline (the "CI + local runbook" model):

- **CI (default):** the `.github/workflows/data-refresh.yml` schedule (monthly specs, which keeps the shipped prices; pricing on the quarter) or a manual `workflow_dispatch` (`refresh_pricing`, `dry_run`). It opens a reviewed PR with the goldens already re-baselined; per `docs/operations/RELEASING.md`'s documented merge-policy exception, a human squash-merges it from GitHub's button — no CHANGELOG row or annotated tag needed, since data-refresh content is never changelogged.
- **Local, by hand:** `npm run refresh` (specs + pricing) or `npm run refresh -- --specs-only` (keeps the shipped prices). Needs `VANTAGE_API_KEY` in `.env` (plus `GCP_BILLING_API_KEY` for a pricing run); the script loads `.env` itself and never prints a key. It regenerates the `src/providers/` tree, writes the diff and reconcile reports under the gitignored `.refresh-cache/`, and prints the diff — it does **not** touch git. You then review, re-baseline any shifted goldens (bump `sw.js` `CACHE` if a region was pruned), commit `src/providers/` **with** a CHANGELOG version-map row + annotated tag, and open the PR. A no-op diff never reaches `split-data`, so the shipped compute data is untouched; on a pricing run, check `git status` for changed database files.

**Rate limits and transient errors.** Every network fetch goes through one helper (`fetchJson` in `scripts/lib/build-env.js`). An HTTP 429, 500, 502, 503 or 504, a network error, a timeout and a response body that fails to arrive are each retried up to four attempts in total, waiting `Retry-After` when the server sends it and otherwise 1, 2 then 4 seconds, never more than 60 seconds per wait. Any other status (a 404, a 400) is not retried. A request that still fails after the last attempt stops the run with `fetch failed: HTTP <status> <context> (after N attempts)`, naming the region the context carries: a region is never skipped quietly, so a run that cannot fetch it still fails, only later and with the reason. The database fetches are the exception: they keep the shipped file instead (see "Managed databases" below).

**Feed text in the report.** The refresh reports interpolate instance types, families, regions and spec values from the vendor feeds into the Markdown that becomes the pull-request body. Every such value goes through `reportText` in `scripts/lib/build-env.js` first: line breaks and control characters collapse to a space, the length is capped, link, table and HTML characters are escaped, and a mention, an issue reference and a bare URL are broken so nothing is notified or linked. An ordinary name (`m5.large`, `us-east-1`, `type@region`) is unchanged.

**Each step consumes what the one before it produced** (both paths): `official fetch → database fetch → fetch-vantage → reconcile-data → data-diff → recommendation-diff → split-data → golden-run` (the two fetches run on a pricing run only). The database fetch writes its own files straight into `src/providers/`. For the compute data, only `split-data` writes into that shipped tree; everything upstream reads it and writes to the gitignored `.refresh-cache/`, where the fresh data waits as `{p}-monolith.js`. That is what lets both diffs read the old data — including each type's specs, which live in the shipped manifest — while the new data sits beside it, and what stops a run that dies part-way from leaving a new manifest against old region files. The recommendation-diff step runs the engine over the old and new data for the sample inputs and flags any refresh that flips a recommended instance, loudly, in the PR body.

**Records priced for no operating system.** The diff report carries a standing section listing records the feed supplies with no price for any OS. The recommender drops these — it cannot rank what it cannot price — and this section is the only place that says so. It is **not** a change: it is rendered on every run, including a no-change one, and never on its own opens a PR, because the gaps outlive any single refresh. Each entry names the regions with no price and counts the regions that do have one; a type priced elsewhere is a publication lag rather than a withdrawal, since a feed says "not offered here" by omitting the record entirely. As of 2026-09-03 this is 19 records across 11 types — five AWS GPU sizes and the six Azure `l*asv3` sizes in `spaincentral`.

## Vetting log

Each refresh is reviewed via pull request (never a bot push to `main`), and the source data is spot-checked against the providers' own documentation before the automation is trusted. Record each vetting pass here.

| Date | Checked | Notes |
| --- | --- | --- |
| 2026-08-21 | Vantage bulk specs + pricing for AWS/Azure/GCP vs shipped data | Live-fetched all three bulk sources with the provisioned key and mapped every field against the committed region data. AWS and GCP reproduce exactly; Azure generation is absent from Vantage and is carried forward from shipped data. A live fetch→split→integrity dry run passed on all three. |
| 2026-08-30 | CPU-vendor classification tables for Azure and GCP; full refresh capture | Every Azure family→vendor and GCP series→platform mapping was cross-checked against the vendors' own per-series documentation, not inferred from naming: Azure's feed carries no CPU-vendor field and GCP's carries no architecture field, so the tables are the only available source. `c4n` and `m4n` were confirmed as Intel Emerald Rapids from Google's network-optimized machine-family document. The full three-provider capture ran with reconcile CLEAN and region counts unchanged at 35/60/46. The Azure naming tripwire fired on seven families it could not classify (`nca10v4`, `nccadsh100v5`, `ngadsv620`, `nmadsma35d`, `laosv5`, `lasv5`, `ndamsrv4`); all seven were checked against Microsoft Learn and **deliberately left unclassified** — no `Lasv5` or `Laosv5` page exists, and the naming pattern that would suggest a vendor is exactly the inference the tripwire design forbids. Re-check when the vendor publishes those pages. |

## Managed databases

One file per provider, `src/providers/{p}/database/database-data.js`, written by `scripts/data/fetch-database-{p}.js` on a pricing run. It is loaded only when an inventory has a database row. Prices order each region's classes and are not stored. A fetch that fails keeps the shipped file and does not stop the compute refresh; the refresh PR body says which provider was kept and why, or what changed. New data is refused the same way when an engine or a whole region disappears, more than 5% of engine/region offers are removed, or class listings fall by more than 20%; `DATABASE_ALLOW_DROP=1` (the workflow's `allow_database_drop` input) accepts it.

| Provider | Source | Sizes and limits |
| --- | --- | --- |
| AWS | RDS price list per region, no key. Current-generation, non-burstable instance hours | vCPU and memory from the same rows. Storage limits from the RDS storage documentation |
| Azure | Retail Prices API, no key | Hand-kept in `scripts/data/azure-database-specs.js`, each table cited. A compute series that file does not name stops the Azure database fetch |
| GCP | Cloud Billing Catalog (`GCP_BILLING_API_KEY`, sent as a header). Says only where Cloud SQL Enterprise custom sizes are sold | Shape limits from the Cloud SQL instance-settings documentation |

Left out, and why:

- AWS classes whose SQL Server licence is billed separately (`unbundledLicensing`): the price list has no licence fee, so they cannot be ranked against classes that include it.
- Azure SQL Database: General Purpose stands for SQL Server Standard and Business Critical for Enterprise. Express and Web have no tier.
- Cloud SQL for SQL Server: the published custom size table cannot be relied on, so no SQL Server row is sized on GCP.
