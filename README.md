# 🌐 Cloud Instance Recommender

A client-side, auditable rule-evaluation engine for cloud infrastructure decisions — sizing across AWS, Azure, and Google Cloud Platform (GCP) is its first and most developed policy set. Upload a VM inventory CSV, apply ENV/OS/Workload/Compliance rules, and get right-sized instance recommendations — all processing happens entirely in your browser, no data is ever sent to a server.

![Cloud Instance Recommender](https://img.shields.io/badge/Cloud-Instance%20Recommender-blue) ![License](https://img.shields.io/badge/License-PolyForm_Noncommercial-orange)

> **🌐 Live Demo**: [https://harshit-kandhwey.github.io/Cloud-Instance-Recommender/](https://harshit-kandhwey.github.io/Cloud-Instance-Recommender/)

**Why not just use AWS Migration Evaluator, Azure Migrate, or GCP's Migration Center?** Each of those is free, but single-provider. This tool does all three side by side from one file, and — unlike a vendor's own hosted tool — nothing you upload is ever sent anywhere: it's read and processed entirely in your own browser.

**Built for teams that can't send inventory data to a vendor.** Regulated-industry infra teams, government contractors, air-gapped or data-residency-constrained shops, and MSPs handling client data often hit this wall with mainstream cloud-cost platforms like CloudHealth, Densify, and Turbonomic: their default deployment is a SaaS connection back to the vendor, even where a self-hosted tier exists elsewhere in that platform's lineup. This tool has no such connection to disable or negotiate around — your compliance-relevant inventory data never leaves your browser, and every recommendation carries an audit trail of the rules that produced it.

---

## 🚀 Features

### 📊 Multi-Cloud Support

- **AWS** — EC2 instance recommendations with Graviton (ARM) support
- **Azure** — Virtual Machine sizing with ARM instances (Ampere Altra, plus the v6 and v7 Arm families)
- **GCP** — Compute Engine optimization with T2A, C4A and N4A (ARM) instances
- **Multi-Cloud** — Side-by-side comparison across all three providers in one run

### 🎯 Recommendation Types

- **Like-to-Like** — Cheapest instance that meets or exceeds current vCPUs and memory
- **Optimized** — Smart right-sizing based on actual CPU/memory utilization (N/2, N, N+1 strategy)
- **Both** — Generate like-to-like and optimized simultaneously; AWS produces two separate bulk template files

### 🧠 Rule Engine

Four dropdowns and a set of Compliance checkboxes set global defaults for the entire batch without editing your CSV:

| Control | Purpose |
| --- | --- |
| **ENV** | Production / Staging / Dev / Test — tightens generation and burstable rules; Dev/Test at low utilization _prefers_ burstable |
| **OS** | Linux / Windows / macOS — selects the price the row is ranked on; Windows excludes machines the provider does not sell with Windows, Arm/Graviton included |
| **Workload** | General / Database / **SQL Server** / Web Server / Cache / ML/AI (GPU) / Batch / HPC / **SAP** / Analytics / File Server / NoSQL / Application Server / Container Host / Build Farm / Domain Controller — sorts preferred families first (on GCP, for Database and SQL Server, only up to 1.5× the price of the cheapest fit); **ML/AI requires an accelerator, every other workload excludes one; SQL Server enforces a 4-vCPU licence floor** |
| **Compliance** | Any of Current-Generation Hardware / AWS Nitro Enclaves / Confidential Computing / Azure Trusted Launch. The old PCI / HIPAA / SOC2 / FIPS values still work as aliases; none of these certifies compliance |
| **Min Gen** | Minimum generation number/family, native to each cloud — excludes older instance generations |

Per-row CSV column values always override these global defaults.

### ⚠️ Conflict Detection

The Rule Engine highlights contradicting filter combinations in red and explains the conflict:

- Windows selected + a processor filter restricted to Graviton/ARM only
- Production or Staging ENV (burstable excluded) + a family filter restricted to burstable types only
- ML/AI workload + a processor filter restricted to Intel/AMD only
- macOS selected + Azure/GCP providers active (macOS is AWS-only)

### 🔧 Advanced Filtering

- **Current Generation Only** — Exclude end-of-life families
- **Minimum Generation** — Per-row CSV column or dropdown. Every value is native to its own cloud (AWS family number, Azure v-number, GCP family name): single-provider pages take one `Min Gen`, multi-cloud takes `AWS Min Gen` / `Azure Min Gen` / `GCP Min Gen` so nothing is translated between clouds.
- **Processor Types** — Intel / AMD / ARM; Azure and GCP accept full platform names (e.g. "Intel Xeon", "AMD EPYC") and normalize them automatically
- **Instance Categories** (multi-cloud) — General Purpose, Burstable, Memory Optimized, Compute Optimized, Storage Optimized, GPU, HPC
- **AWS Instance Families** — Filter by family prefix (m, r, c, …)
- **Azure Filters** — VM Series (D-series, E-series, …), Processor Architecture, VM Family prefix (Standard_D, …)
- **GCP Filters** — Machine Series (N2, E2, C3D, …), Machine Type Category (standard, highmem, highcpu, …), Processor Platform
- **Exclude Specific Types** — GPU, Burstable, ARM/Graviton, FPGA, Previous Generation, etc. per provider; also settable per row via the `Exclude` CSV column

### 📦 AWS Pricing Calculator Bulk Template

AWS-only export that generates a CSV matching the EC2 Instances worksheet for the AWS Pricing Calculator Bulk Import. When both recommendation types are generated, **two separate files** are produced (Like-to-Like and Optimized) to prevent double-counting.

Beside the exports, every tool page links to its provider's official pricing calculator (all three on Multi-Cloud). The link opens a new tab and carries nothing from your inventory.

### ⚡ Lazy Per-Region Data Loading

Instance data is split into one file per region (141 files across the three providers). A page load fetches only a tiny manifest per provider; the region files your CSV actually references are fetched in the background right after upload, and anything still missing is loaded on demand during generation. A manifest holds every type's specifications (roughly 140–600 KB uncompressed per provider, about 1.2 MB on Multi-Cloud), against ~25 MB for the whole dataset up front. If Generate is clicked before data is ready, the request is queued and fires automatically. Managed database data is in separate files, downloaded the first time a file has a database row, so sizing databases offline needs one online run first.

### 🧵 Web Worker Processing with Real Progress

Recommendation batches run in a Web Worker, so large CSVs never freeze the page — with a progress bar that reports actual rows processed ("Processing row 250 of 1000"). If the worker can't start (e.g. opening the page from `file://`) or stalls, processing falls back automatically to a chunked main-thread run with the same progress reporting and identical output.

### 🌍 Region Validation

After upload, a Region Check panel shows one chip per unique region in your CSV: green = recognized, amber = auto-resolved (e.g. `us-east-1a → us-east-1`), red = unknown (those rows would fall back to built-in sample data). A non-blocking warning also appears at Generate time if unknown regions remain.

### 🔗 Column Auto-Mapping

Headers like `vCPUs`, `RAM`, or `Hostname` are automatically matched to the canonical columns (`CPU Count`, `Memory (GB)`, `VM Name`, …) via exact, normalized, and synonym matching. Unambiguous matches apply silently with a note; ambiguous or missing required columns open a mapping panel with one dropdown per field. The applied mapping can be reviewed and changed anytime via the **✏️ Edit mapping** button.

A confirmed mapping is remembered per header set and replayed on the next file with the same headers — so it is also **listed, with a Forget button**, because a mapping confirmed once would otherwise be reapplied silently forever.

Two inventory-tool exports are recognised on sight and need no mapping at all:

- **RVTools** — the `vInfo` sheet is found (not `vHost`, which lists the ESXi servers the VMs run _on_), `VM` is used for the VM name (not `Host`), and `Memory` — MiB, though the header never says so, and written with a thousands separator — is read and converted correctly.
- **AWS Application Discovery Service** — its import template maps straight through: logical cores become the vCPU count, `RAM.TotalSizeInMB` becomes memory, and memory _utilization_, which ADS does not report, is worked out as (used ÷ total) × 100. Without that, an ADS file could only be sized on CPU.

Both presets were built against real exports, because both formats hide something a specification would not tell you.

Memory in **MB/MiB** is converted when the header says so, or when a recognised format says so. When neither does but the values look like MiB, you are **asked** rather than second-guessed: a fleet of genuine 512 GB machines exists, and dividing it by 1024 would be its own kind of corruption.

### 🩺 Input Check

After the data loads, rows that will not size sensibly are named with the row numbers your spreadsheet shows: missing or zero CPU and memory, figures no provider sells, utilization outside 0–100%, blank names. A repeated VM name is a **question** — one VM listed twice, or two VMs sharing a name? — and nothing is dropped until you answer. Percentile readings that run backwards (p50, p90, p95, p99 and Peak must not fall as they go up; CPU and memory are checked separately) are also a question, with the row numbers; nothing is corrected, and a missing reading is not treated as zero. A VM whose p95 does not fit its `Criticality` is a question too (see [Expected use](#expected-use)); no data, label or recommendation is changed. When a file carries percentile or peak readings for some VMs and not others, it also says how well the data supports sizing: each VM is High (a percentile or peak reading for everything it reports), Medium (for only one of CPU and memory) or Low (an average only, or nothing), with the row numbers of the thinner ones, and the file as a whole is Low, Medium or High by VM count (under 25, 25 to 249, 250 or more). The two are separate: more VMs do not make a thin row richer. It is a report, not a gate.

### ⌨️ Four ways to get data in

Upload a file, **paste rows straight from a spreadsheet**, **enter VMs by hand** (with a copies count for a row of near-identical machines, in-place editing, and Resource Type, Node Count and Cluster Name for a Kubernetes node pool, and DB Engine, DB Edition and High Availability for a database), or **load one of three sample datasets** — small, 500-VM, or deliberately messy. All four go through the same pipeline, so the mapping, the unit handling and the input check apply identically to each.

### 📗 Excel Upload

Upload `.xlsx` files directly. In a multi-sheet workbook the sheet whose columns best match an inventory is opened, and a picker lets you switch. Parsing runs fully in-browser via a vendored SheetJS; the ~930 KB parser script is loaded only when an Excel file is actually selected. A file may hold up to 100,000 rows and 500 columns, and a workbook that declares more than 200 MB uncompressed is refused before it is opened; a refused file leaves the previous upload loaded.

Uploads are routed by their **content**, not their file extension: a workbook saved as `.csv` (or a CSV saved as `.xlsx`) is still read correctly, and you are told it happened. A legacy `.xls` or a file that is neither is rejected with an explanation rather than parsed into nonsense.

### ✍️ Manual VM Entry

For small inventories, skip the file entirely: "Or enter VMs manually" opens a form (name, CPU, memory, utilization, region with autocomplete) where you add and remove VMs one by one. The list persists across reloads and feeds the exact same pipeline as uploads — region validation, worker processing, preview, and exports all behave identically. Enterprise-scale bulk upload via CSV/xlsx remains the primary path.

### 🧱 Resource Type

An optional **`Resource Type`** column (`compute`/`vm`, `database`, `kubernetes`, `storage`, `serverless`; blank means compute) says what each row is. `storage` and `serverless` rows are listed as `Not sized` with the reason. A `database` row is a managed relational server: it needs `DB Engine` (PostgreSQL, MySQL or SQL Server), `DB Edition` for SQL Server (Express, Web, Standard or Enterprise) and `High Availability` (Yes or No; a blank is asked about once per file, never assumed). CPU Count and Memory (GB) are the server's, and an optional `Storage (GB)` is checked against the class maximum. It gets the cheapest class holding that size: Amazon RDS, Azure SQL Database (General Purpose for Standard, Business Critical for Enterprise) or Azure Database for PostgreSQL / MySQL Flexible Server, or a Cloud SQL Enterprise custom size. Optimized resizes CPU only. Not sized, with the reason: any other engine, SQL Server on Google Cloud, SQL Server Express and Web on Azure, and Express on AWS. Burstable classes, AWS classes whose SQL Server licence is billed separately, IOPS, connection limits and engine versions are not considered, and family filters and rules do not apply. A `kubernetes` row is a node pool: CPU Count and Memory (GB) are per node, it is sized per node, and `Node Count` (a whole number, required) is carried into pool totals and CPU and memory totals; without one the pool is `Not sized`. None of these count towards the savings percentage, the calculator bulk template or snapshot drift, and each type gets its own sheet in the Excel download. An unrecognised value is asked about in the input check.

### 🧾 No-Match Remediation Export

When some rows get no recommendation from any provider, the **CSV ▾** menu offers a **No-Match Rows** export (with count) — exactly those rows together with their `No Match Reason` and `Rules Applied` diagnostics, to fix and re-upload.

### 🧩 App Grouping, Portfolio & Executive Excel

Add an optional **`App Name`** column and the tool groups your estate by application:

- **App → Workload mapping** — when a file has `App Name` but no `Workload` column, a panel lets you assign a workload per application; every VM in that app inherits it at generation (a row's own `Workload` cell still takes precedence).
- **App Summary CSV** — a per-application rollup (VM count, total vCPUs/memory, matched vs no-match, and a **Scale-Out Candidates** count that is blank rather than 0 when no VM in the app carried both a median and a peak) exported alongside the results.
- **📊 App Portfolio page** — after generating, **Open App Portfolio** hands the results to a dedicated `app-portfolio.html` (entirely in-browser — nothing is uploaded) with an **Overview** tab (sortable app table with a name search plus **No-match only** and **Compliance only** filters, rankings, and data-hygiene callouts) and **one tab per app** (KPIs, ENV/OS/workload donut charts, compliance and region chips, recommended-family distribution, match health with top no-match reasons, right-sizing counts on Optimized runs, and a **scale-out advisory** for VMs with a low median and a high peak, shown as guidance with its reasoning and only for VMs carrying both readings). Each app tab has an **⬇️ App CSV** button that exports just that application's VM rows, and the whole portfolio downloads as an executive Excel workbook.
- **Executive Excel** — a styled `.xlsx` download: a **Portfolio Summary** (one row per app + an estate TOTALS row), a **Contents** sheet with links, one **sheet per app** (plus **Unassigned**), and an **About** sheet. Both Excel downloads are written by the vendored `write-excel-file`, loaded on first use.

Everything runs client-side. The Overview tab's KPI row includes a relative-only "Optimized ranks ~X% lower than Like-to-Like" figure per provider when both were generated — no absolute dollar amount, and the exported Executive Excel workbook carries none either.

![App Portfolio Overview tab with estate totals and a table of applications](docs/images/portfolio.png)

### ⭐ Filter Presets

Save the current filter configuration — recommendation type, optimization thresholds, Rule Engine defaults, provider filters, and exclude selections — under a name and re-apply it in two clicks from the bar above the Generate button. Presets are scoped per tool page (an AWS preset won't appear on Azure), stored in your browser's localStorage, and can be updated or deleted in place. **Export / Import** moves a page's presets to another browser or machine as a JSON file (at most 1 MB and 200 presets); importing never overwrites — a colliding name comes in with an "(imported)" suffix. Nothing is applied automatically — a preset takes effect only when you click Apply.

- **Browser Storage and fleet snapshots** — a Browser Storage section on every tool page lists what the tool keeps in your browser, with sizes, and clears it. Save the last run as a named snapshot and compare it with a later run of the same estate: changed VMs and cells are shown, and a different estate is refused rather than paired. Snapshots stay in your browser. A snapshot can also be exported as a JSON file and imported back (nothing is sent anywhere; the file holds the per-VM results, which include the columns you uploaded; an import is validated first and never replaces an existing snapshot). Snapshots are kept in the browser's IndexedDB database, and ones an earlier version saved in local storage are moved there. The move is one way: an earlier version of the tool will not show them. See [user-guide.html](user-guide.html#browser-storage).

Sizes the vendor has retired are never recommended. A row can still be sized from one in cloud-to-cloud mode.

### 🔀 Cloud-to-cloud sizing and GCP custom shapes

Turn on **Cloud-to-cloud sizing** and a row with no `CPU Count` or `Memory (GB)` is sized from its `Current Instance Type`, even if that type belongs to a cloud you are not targeting; a **`Sized From`** column names it. On GCP runs, when the standard pick over-provisions by 25% or more, a **`GCP Custom Fit`** column suggests a tighter custom machine type where the family offers one.

### 🧩 User-Defined Rules

Its own top-level Custom Rules section, under **Set the course** on every tool page and closed until you open it, lets you author your own conditional filters without touching the CSV: pick a dimension (**ENV / OS / Workload / Compliance**), a value to match (e.g. `database`), an action (**Exclude** or **Include Only**), and the families or types it applies (e.g. `r5, r6` or `burstable`). Every row whose value on that dimension matches gets the rule's tokens folded into its Exclude / Include Only — the same per-row mechanism the CSV's own `Exclude` column feeds, so a custom rule and a CSV cell can never disagree about how a token is interpreted. Rules are listed with a delete button, stored per page (like presets), and picked up automatically on the next Generate — no re-upload needed.

Use this for a standing preference the built-in Rule Engine doesn't express — "always exclude burstable for Database regardless of ENV," or "for HIPAA rows, include only Nitro-supported families" — without hand-editing every row.

### 🎛️ Alternative recommendations (per row)

Beside the primary **Best Match** (like-to-like) and utilization-based **Optimized** picks, each row carries up to four labeled alternatives per provider — every one a genuinely deployable instance drawn from the same valid candidate pool, differing only in what it optimizes for:

- **Most Cost Optimized** — the cheapest instance that still meets the requirement, ignoring the workload family.
- **Workload Based** — the cheapest instance in the workload-appropriate family (e.g. memory-optimized for Cache/Database), even if it over-provisions; blank when there's no workload or no member exists in the preferred family.
- **Newest Generation** — the newest hardware that fits, kept close to the requested size.
- **Best Network** — the cheapest instance that clears the network-tier signal (AWS baseline bandwidth / Azure accelerated networking; GCP has no such published field, so a ≥4-vCPU proxy is used instead), kept close to the requested size; blank when nothing in the fit window clears it.

They appear as separate columns in the results grid/CSV and preview (hideable like any column), and the **Excel export adds one sheet per strategy**. Pricing is only ever used to rank internally — never shown.

### 📈 Size against a statistic, or per row

Averages hide bursts. A VM averaging 20% CPU looks like an obvious downsize; the same VM with a p95 of 85% is not one, and shipping that downsize under-provisions it in production. **Size against** in Optimization Settings picks which statistic drives the N/2 / N / N+1 rules — **Average** (the default, and the historical behaviour), **p90**, **p95**, **p99**, **Peak**, or **Per-row policy** — reading the matching `… p90` / `… p95` / `… p99` / `… Peak` columns when present. Per-row policy sizes each VM on the statistic its ENV, Criticality and Workload select (a Production critical VM on p99, a Dev VM on the average), and a safety veto holds a downsize, with a `Review Flag`, when the VM's own Peak or p95 says it is saturating. The **Sizing Policy** section on each tool page edits the statistics, the memory cap and the veto thresholds, saved per page in this browser, with a reset to the shipped defaults, previews what each ENV and Criticality would be sized on, and exports and imports a policy as a JSON file. It also offers bundled policy packs, and keeps the memory cap and veto thresholds under advanced settings.

![Sizing Policy panel: a policy pack and the statistic chosen for each Criticality level](docs/images/sizing-policy.png)

Resolution is **per row, not per run**: fleet exports routinely carry p95 for monitored VMs and only an average for the rest, so a row missing the requested statistic falls back to what it does have rather than dropping to "no utilization data". The fallback prefers the _higher_ remaining statistic, because sizing against a lower number than you asked for under-provisions. Every row reports the basis actually used in a **`Sized On`** column (`p95`, `Average (fallback)`, …), so a recommendation can be traced to the number behind it. If you pick p95 or Peak and the upload has no such columns, the control says so at that moment instead of letting the run look like something it isn't.

### 📗 Downloads — Excel first, CSVs on demand

The results area leads with a single primary **📊 Download Results (Excel)** button: a styled `.xlsx` with a **Recommendations** sheet (formatted header row, autofilter, fitted column widths, numeric columns typed as real numbers so sorting/filtering behave with no import dialog) plus one sheet per alternative strategy (Most Cost Optimized / Workload Based / Newest Generation / Best Network). The spreadsheet engine is lazy-loaded on first click.

The flat CSV exports live behind an inline **CSV ▾** checklist next to it: **Results** (always), plus **No-Match Rows** and **App Summary** when they have rows (each with its count). Tick the ones you want and click **Download selected** — each is the same file its single download would produce.

### 🧭 Nearest-Miss Diagnostics

When a row gets no recommendation, a per-provider **Nearest Miss** column shows the closest instance that satisfied the CPU/memory requirement and names the filter group(s) that excluded it — e.g. `m7i.large (2 vCPU / 8 GB) — relax: current-generation only` — so you know exactly which filter to relax instead of guessing.

### 🔀 Scenario Comparison

Pin a generation run, tweak filters, re-generate, and pin again — runs are **named** (default "Run N", editable in place) and any number can be pinned (up to 6). **Two runs** get a detailed pairwise view: a summary (VMs changed, match rate A → B, newly matched / newly unmatched), the configuration settings that differed, and a table of only the changed rows with old → new values per recommendation column. **Three or more runs** get an **N-way matrix** — one column per run over the rows that differ across the whole set, with each value that departs from the first run's highlighted, plus a per-run match rate. Rows pair by VM Name (or by position when names aren't unique), so use the same input file across runs. Either view exports to CSV. Scenarios live in memory for the session only.

### 🧪 What-if Simulation

After a run, **Simulate** re-runs the same rows and settings under a growth percentage (vCPU and memory), another region, x86 only or ARM only, or (on the multi-cloud page) a single provider, and shows the difference from the actual run. Every simulated figure states the growth assumption. A simulated result is shown only: it cannot be downloaded, pinned or saved as a snapshot, and the actual results are left as they were.

![What-if simulation panel comparing a growth scenario with the actual run](docs/images/what-if.png)

### 🖨️ Executive Print Report

After a run, **🖨️ Print Report** opens a print-ready (or save-as-PDF) one-page summary: a titled header with the generation date and data vintage, headline stat tiles (VMs assessed, matched with rate, no-match, applications), a per-provider right-sizing line, and the three on-screen charts — the match-rate donut, recommended-family donuts, and vCPU/RAM before → after bars — reused unchanged. It is built from the same numbers the preview shows, so the printed figures always agree with the screen. Nothing leaves the page: the report lives hidden in the page and the button reveals only it while printing, forcing a light background so a dark-theme screen never prints an ink-heavy page. A plain Ctrl+P still prints the page as you see it.

### 📲 Install & Offline (PWA)

The site is an installable Progressive Web App. A service worker precaches the app shell and keeps everything you've used — pages, scripts, region data — so after the first visit the tool works offline for the regions you've already loaded. A page you navigate to while online always loads the current version; scripts and region data refresh in the background and apply on your next visit.

### 🧭 Section Menu & Help

Each tool page has a section menu on the left (a scrollable strip above the page on narrow screens), and each section it lists has a 💡 button that opens a short help popup with a link into the user guide. The App Portfolio Overview tab has the same.

### 🌓 Dark Mode & Accessibility

A theme toggle in the nav switches light/dark instantly (no flash on load); your choice persists across pages and reloads, and with no saved choice the site follows the OS setting. The UI is keyboard-operable end to end — collapsible sections and sortable table headers work with Enter/Space, status updates are announced to screen readers, and every page has a skip-to-content link and visible focus outlines.

---

## 📁 Project Structure

```
Cloud-Instance-Recommender/
├── index.html               # Landing page
├── aws.html                 # AWS recommendations
├── azure.html               # Azure recommendations
├── gcp.html                 # GCP recommendations
├── multicloud.html          # Multi-cloud comparison
├── app-portfolio.html       # App-centric dashboard + executive Excel (fed by a handoff)
├── user-guide.html          # Full user guide
│
├── sw.js                    # Service worker — offline cache (stale-while-revalidate);
│                            #   stays at repo root — its scope defaults to its own
│                            #   directory, and this static host can't send the
│                            #   Service-Worker-Allowed header needed to widen it back
│
├── public/
│   ├── manifest.json        # PWA manifest (installable app)
│   └── icon-*.png           # App icons
│
├── assets/
│   ├── fonts/               # Inter and Poppins (WOFF2 subsets) with their OFL licences
│   └── templates/
│       ├── aws/             # AWS Pricing Calculator bulk upload templates (.xlsx)
│       └── cloud_instance_recommender_template.xlsx  # Validated input workbook (dropdowns); built by scripts/testing/make-template.js
│
├── styles/
│   ├── theme.css            # Light/dark theme tokens (CSS custom properties)
│   ├── style.css            # Main application styles
│   ├── portfolio.css        # App Portfolio dashboard styles
│   ├── index_style.css      # Landing page styles
│   ├── user-guide.css       # User guide styles
│   └── inline-utilities.css # Utility classes that replace inline style attributes (the CSP forbids them)
│
├── logos/                   # Cloud provider logos
│
├── docs/
│   ├── ARCHITECTURE.md      # Module map, load order, worker protocol, stored data
│   ├── architecture/        # Local-only design-decision reference (gitignored)
│   ├── data/                # CANONICAL-SOURCES.md, DATA-SOURCES.md, RULE-ENGINE-API.md
│   ├── operations/          # RELEASING.md — the release process
│   └── product/             # Local-only future-major working drafts (gitignored)
│
├── scripts/                 # Node build tooling (never shipped to the page)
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
├── tests/                   # Plain-Node test harness: suites + golden compare (see tests/README.md)
│
├── js/                                      # Residual — everything else moved to
│   │                                        #   src/ in the 3.16 tail (below).
│   │                                        #   Kept here: neither fits the
│   │                                        #   core/providers/features/ui taxonomy.
│   ├── pwa-register.js                     # Service-worker registration (loaded by every page)
│   └── vendor/
│       ├── xlsx.full.min.js                # SheetJS (Excel parsing/upload, lazy-loaded)
│       ├── XLSX-LICENSE.txt                # Apache-2.0 license for SheetJS
│       ├── write-excel-file.min.js         # Styled Excel writer (both exports, lazy-loaded)
│       ├── WRITE-EXCEL-FILE-LICENSE.txt    # MIT license for write-excel-file
│       └── FFLATE-LICENSE.txt              # MIT license for fflate, bundled in the writer
│
└── src/                                     # Modules load in the order listed in
                                              #   the HTML pages; they share one
                                              #   global scope (no build step, no
                                              #   bundler) regardless of directory.
    ├── core/
    │   ├── engine/
    │   │   ├── base-instance-selector.js   # Abstract base class + lazy region loading
    │   │   ├── instance-selector-factory.js # Provider factory + recommendation orchestration
    │   │   ├── generate.js                 # Option gathering + worker batch runner
    │   │   ├── resource-type.js            # What kind of resource a row is (Resource Type)
    │   │   ├── database-selector.js       # Sizes a managed database row
    │   │   └── recommendation-worker.js    # Web Worker running batches off the main thread
    │   └── rules/
    │       ├── rule-engine.js              # ENV/OS/Workload/Compliance/MinGen rule logic
    │       ├── sizing-policy.js            # Sizing policy — statistic per row from ENV, Criticality, Workload; storage
    │       └── user-rules.js               # User-defined conditional rules — model, evaluator, storage
    │
    ├── providers/
    │   ├── aws/
    │   │   ├── aws-instance-selector.js    # AWS-specific logic
    │   │   ├── aws-specific.js             # AWS filter UI and sample CSV
    │   │   ├── aws-profile.js              # What differs about AWS, declared once
    │   │   ├── aws-bulk-template.js        # AWS Pricing Calculator bulk template
    │   │   ├── database/                   # Managed database data
    │   │   ├── aws-data.js                 # Manifest: data date + region key list
    │   │   └── regions/                    # One data file per region (35 files)
    │   ├── azure/
    │   │   ├── azure-instance-selector.js  # Azure-specific logic
    │   │   ├── azure-specific.js           # Azure filter UI and sample CSV
    │   │   ├── azure-profile.js            # What differs about Azure, declared once
    │   │   ├── database/                   # Managed database data
    │   │   ├── azure-data.js               # Manifest: data date + region key list
    │   │   └── regions/                    # One data file per region (60 files)
    │   └── gcp/
    │       ├── gcp-instance-selector.js    # GCP-specific logic
    │       ├── gcp-specific.js             # GCP filter UI and sample CSV
    │       ├── gcp-profile.js              # What differs about GCP, declared once
    │       ├── database/                   # Managed database data
    │       ├── gcp-data.js                 # Manifest: data date + region key list
    │       └── regions/                    # One data file per region (46 files)
    │
    ├── features/
    │   ├── expected-use.js                 # Expected use per Criticality and its overrides; storage
    │   ├── ingest.js                       # Upload (incl. drag & drop), parsing, column mapping, MB→GB
    │   ├── preview.js                      # Stats bar + results preview table
    │   ├── portfolio.js                    # App Portfolio: analytics, dashboard, executive Excel
    │   ├── xlsx-export.js                  # Styled results .xlsx export
    │   ├── xlsx-writer.js                  # The .xlsx writer both exports share
    │   ├── downloads.js                    # CSV exports, bulk template, portfolio handoff
    │   ├── fleet-snapshots.js              # Named, versioned snapshots of a run's per-VM results; export/import as a file
    │   ├── snapshot-db.js                  # Where snapshots are kept: the browser's IndexedDB database
    │   ├── scenario-compare.js             # Pin + diff two generation runs
    │   ├── simulation.js                   # What-if re-run of the last run, never exported or saved
    │   ├── manual-entry.js                 # Form-based VM entry
    │   └── presets.js                      # Filter presets (save/apply, localStorage)
    │
    ├── ui/
    │   ├── charts.js                       # Inline-SVG result charts (match rate, family mix, before→after)
    │   ├── form-controls.js                # Filters, rule engine UI, option readers
    │   ├── multicloud-page.js              # Multicloud filter logic (multicloud.html only)
    │   ├── ui-shell.js                     # Page init, sticky button, accessibility
    │   ├── guide-pages.js                  # User guide as one chapter per page (user-guide.html only)
    │   ├── storage-manager-ui.js           # Browser storage panel (measure, clear)
    │   ├── user-rules-ui.js                # User-defined rules panel (add/list/delete)
    │   ├── sizing-policy-packs.js          # Bundled policy packs and the advanced-controls registry
    │   ├── sizing-policy-ui.js             # Sizing policy editor
    │   └── expected-use-ui.js              # Expected-use override editor
    │
    └── shared/
        ├── app-core.js                     # Shared state, mapping tables, data readiness, region validation
        ├── storage-keys.js                 # Every localStorage key the app owns
        ├── theme-init.js                   # Sets the light/dark theme before first paint
        ├── provider-init.js                # Runs the page's provider toggle on load
        ├── page-actions.js                 # Delegated dispatch for the tool pages' controls
        └── storage-manager.js              # Measures, writes and clears the app's own localStorage keys
```

### Instance data layout

Each provider ships a small **manifest** (`src/providers/{provider}/{provider}-data.js`) declaring the data date and the price date, each instance type's specifications, and the list of available region keys, plus one file per region under `src/providers/{provider}/regions/` carrying that region's prices. A type's specs are identical in every region that offers it, so they are stored once rather than repeated per region; the loader merges the two halves back together as it reads, and nothing above it sees the split. Pages load only the manifest up front; region files are `<script>`-injected on demand (the CSP forbids `fetch`). A monolithic data file dropped in place of the manifest also works — the loader detects it and behaves as before. The data is regenerated at build time from provider APIs, entirely outside the shipped tree until the last step, and every validation runs before any file is written — so a rejected refresh changes nothing on disk. That is not a transaction: each file is replaced atomically, but one at a time, so an interruption partway can still leave some region files new and some old (re-run it; the result is deterministic). [docs/data/DATA-SOURCES.md](docs/data/DATA-SOURCES.md) records every source, why the official provider APIs take precedence over the aggregated specs feed, and the known coverage gaps. The served page never fetches anything external.

---

## 🚀 Quick Start

### 1. Access the Application

[https://harshit-kandhwey.github.io/Cloud-Instance-Recommender/](https://harshit-kandhwey.github.io/Cloud-Instance-Recommender/)

Or run locally (no build tools needed):

```bash
git clone https://github.com/harshit-kandhwey/Cloud-Instance-Recommender.git
cd Cloud-Instance-Recommender
python -m http.server 8080
# Open http://localhost:8080
```

### 2. Prepare Your CSV (or Excel file)

Download the sample CSV from any provider page and fill in your VM inventory. `.xlsx` workbooks are also accepted, and a multi-sheet workbook opens the sheet that looks most like an inventory, with a picker to switch. Column names don't have to match exactly — common variants like `vCPUs`, `RAM`, or `Hostname` are auto-mapped, and anything ambiguous opens a mapping panel.

**Required columns:**

| Column              | Description                                     |
| ------------------- | ----------------------------------------------- |
| `VM Name`           | Identifier for the VM                           |
| `CPU Count`         | Number of vCPUs                                 |
| `Memory (GB)`       | RAM in gigabytes                                |
| `[Provider] Region` | e.g. `AWS Region`, `Azure Region`, `GCP Region` |

**Optional columns (enable rule-based filtering per row):**

| Column | Values | Effect |
| --- | --- | --- |
| `App Name` | Any text | Groups VMs by application for the App Summary CSV and the App Portfolio; enables app→workload inheritance |
| `CPU Utilization` | 0–100 | Average CPU; drives N/2 / N / N+1 optimization |
| `Memory Utilization` | 0–100 | Average memory; drives N/2 / N / N+1 optimization |
| `CPU Utilization p90` `Memory Utilization p90` | 0–100 | p90 readings, used when the run sizes against p90 |
| `CPU Utilization p95` `Memory Utilization p95` | 0–100 | p95 readings, used when the run sizes against p95 (see below) |
| `CPU Utilization p99` `Memory Utilization p99` | 0–100 | p99 readings, used when the run sizes against p99 |
| `CPU Utilization p50` `Memory Utilization p50` | 0–100 | Median readings; mapped and carried but never used for sizing. Read next to Peak by the scale-out advisory (a VM with a median of 20% or less and a peak of 80% or more) |
| `CPU Utilization Peak` `Memory Utilization Peak` | 0–100 | Peak/max readings, used when the run sizes against Peak |
| `Disk (GB)` | Number (MB/MiB headers convert automatically) | Optional provisioned disk; carried through to the outputs after any MB/MiB→GB conversion, and rounded up to a whole GB for the AWS bulk template. Does not affect sizing |
| `ENV` | Production / Staging / Dev / Test | Tightens burstable and generation rules |
| `OS` | Linux / Windows / macOS | Selects which price the row is ranked on, and excludes machines the provider does not sell with that OS (ARM/Graviton included) |
| `Workload` | General / Database / SQL Server / Web Server / Cache / ML/AI / Batch / HPC / SAP / Analytics / File Server / NoSQL / Application Server / Container Host / Build Farm / Domain Controller | Sorts preferred families first; `ML/AI` (or `GPU`) requires an accelerator, every other value excludes one; `SQL Server` enforces a 4-vCPU licence floor |
| `Criticality` | Critical / High / Medium / Low | How costly an outage of this VM is. Checked at upload and shown in the preview. It changes a recommendation only when **Size against** is set to the per-row policy, which reads it together with ENV and Workload |
| `Compliance` | Comma-separated: Current-Generation Hardware / AWS Nitro Enclaves / Confidential Computing / Azure Trusted Launch (PCI / HIPAA / SOC2 / FIPS still work as aliases) | Narrows to instances carrying each requirement's signal; does not certify compliance |
| `Min Gen` | AWS: 5/6/7 · Azure: 3/4/5 · GCP: n2/n2d/n4 | Minimum instance generation to include (single-provider pages) |
| `AWS Min Gen` `Azure Min Gen` `GCP Min Gen` | as above, per cloud | Multi-cloud sheets: one column per provider, each in that cloud's own scale |
| `Exclude` | Comma-separated type names (e.g. `Burstable,GPU`) | Exclude specific instance types for this row only |
| `Include Only` | Comma-separated families or types (e.g. `r5,r6` or `burstable`) | Allow-list for this row: only matching instances are considered |
| `Resource Type` | compute / vm / database / kubernetes / storage / serverless | Says what the row is; see [Resource Type](#-resource-type) |
| `Node Count` `Cluster Name` | Whole number; any text | Kubernetes node pool rows |
| `DB Engine` `DB Edition` `High Availability` `Storage (GB)` | See [Resource Type](#-resource-type) | Managed database rows |

#### Expected use

When a row has a recognised `Criticality`, the input check compares its p95, CPU and memory separately, with what is expected of it, and asks about readings outside it. "Below" and "above" are strict.

| Criticality | Asks below | Asks above |
| ----------- | ---------- | ---------- |
| Critical    | 10%        | 85%        |
| High        | 10%        | 85%        |
| Medium      | 5%         | 90%        |
| Low         | never      | 85%        |

For Dev, Test and QA environments the "below" question is off. The optional `Expected Use Min` and `Expected Use Max` columns set a limit for one machine (0 to 100, blank to inherit; a Min of 0 or a Max of 100 silences that side); a value that cannot be used is named and that limit is not checked. Each limit is taken from the most specific source that gives it: the machine, then its application, then its environment, then its Criticality. A blank or unrecognised Criticality and a missing reading are never asked about. A row with an average but no p95 is not checked, and the check says how many.

The **Sizing Policy** section on each tool page overrides the environment and application limits, saved per page in this browser: blank inherits, `off` turns a limit off, or give a percentage. It applies the next time a file is loaded.

**`Current Instance Type`** (optional, not a rule column) — if your VMs already run in a cloud, this carries what they run on today (`m5.xlarge`, `Standard_D4s_v3`, `n2-standard-4`) through the preview and every export untouched, sitting immediately left of the recommendations so each one can be read against what it replaces. Also recognised as `Instance Type`, `VM Size`, `Machine Type` or `Current Size`. **It does not affect sizing** — CPU Count and Memory (GB) still drive that.

**`CPU Architecture`** (optional, not a rule column) — what the source machine runs: `x86` (also `x86_64`, `x64`, `amd64`) or `ARM` (also `arm64`, `aarch64`). Also recognised as `CPU Arch` or `Processor Architecture`. It does not change any pick; it is read by the architecture columns below.

**Example (multi-cloud):**

```csv
VM Name,CPU Count,Memory (GB),CPU Utilization,Memory Utilization,AWS Region,Azure Region,GCP Region,ENV,OS,Workload,Compliance,AWS Min Gen,Azure Min Gen,GCP Min Gen,Exclude,Current Instance Type
web-server-01,4,16,45,60,us-east-1,East US,us-central1-a,Production,Linux,Web Server,,,,,,m5.xlarge
db-server-02,8,32,70,80,us-west-2,West US 2,us-west1-b,Production,Windows,Database,PCI,,,,"Burstable,GPU",m5.2xlarge
worker-node-07,8,16,85,75,us-west-2,West US 2,us-west1-b,Production,Linux,ML/AI,HIPAA,7,5,n4,,c5.2xlarge
```

### 3. Generate Recommendations

1. Upload your CSV file
2. Select recommendation type (Like-to-Like / Optimized / Both)
3. Configure optimization thresholds (optional)
4. Set Rule Engine defaults in Advanced Filtering (optional)
5. Click **Generate Recommendations**
6. Click **📊 Download Results (Excel)** — or pick flat CSVs from the **CSV ▾** checklist beside it (and the AWS Bulk Template if on the AWS page)

---

## 📊 Output Format

The results CSV contains your original columns plus per-provider recommendation columns:

| Column | Description |
| --- | --- |
| `AWS Like-to-Like Instance` | Recommended EC2 type |
| `AWS Like-to-Like Family` | Family category of that instance — `General purpose`, `Compute optimized`, … |
| `AWS Like-to-Like vCPUs` | vCPU count of recommended instance |
| `AWS Like-to-Like Memory (GiB)` | Memory of recommended instance |
| `AWS Like-to-Like Architecture` `AWS Optimized Architecture` | Whether that pick's CPU architecture (x86 or ARM) is the source's: `Same architecture (x86)`, `Different architecture: …`, or `Unknown: …` with the reason. The source is read from `CPU Architecture`, or from a `Current Instance Type` the catalogue knows; never from the OS or a name. A matching architecture does not prove the workload will run. Alternative picks and GCP Custom Fit are not checked |
| `AWS Optimized Instance` | Optimized EC2 type (if selected) |
| `AWS Optimized Family` | Family category of the optimized instance |
| `AWS Rules Applied` | Which ENV/OS/Workload/Compliance/MinGen rules fired |
| `AWS Most Cost Optimized` `AWS Workload Based` `AWS Newest Generation` `AWS Best Network` | Alternative picks for the same row |
| `AWS No Match Reason` | Explains why no instance was found (when applicable) |
| `AWS Nearest Miss` | On no-match rows: closest instance that met CPU/memory, and which filters to relax |
| _(Azure and GCP columns follow the same pattern)_ |  |
| `Review Flag` | _Per-row policy runs only:_ blank unless the safety veto held a downsize because the VM's own Peak or p95 says it is saturating, then says which (`CPU downsize held for review: Peak 97% reaches 95%`) |
| `Sized On` | _Optimized runs:_ which utilization statistic sized the row — `Average`, `p95`, `Peak`, `… (fallback)`, or split per axis (`CPU: …, Mem: …`) |
| `AWS Like-to-Like Candidates` `AWS Like-to-Like Exclusions` `AWS Like-to-Like Reason` | How many sizes the region had, how many each filter and rule removed, and why the first survivor is the pick. The same three columns follow for `Optimized`, whose reason also states how CPU and memory were sized |
| `Policy Chain` | _Per-row policy runs:_ each step that chose the statistic, and what was read |
| `AWS Optimized CPU Reduction %` `AWS Optimized Memory Reduction %` `AWS Optimized Impact` | The Optimized pick against the size the row has today: a negative percent is an increase; Impact is `Reduction`, `Increase`, `Mixed` or `No change`. Blank without a pick |
| `Workload Signature` | _Optimized runs:_ the shape of each dimension's readings (`Idle`, `Bursty`, `Busy`, `Variable`, `Steady`) with the readings used. It needs a p50 or Average and a p95, p99 or Peak, and otherwise says which is missing |
| `Family Equivalence` | _Multi-cloud runs:_ whether the clouds landed on the same family class — `General purpose on AWS, AZURE, GCP`, or `Differs — AWS …, GCP …` |
| `Sized From` | _Cloud-to-cloud runs:_ the current instance type the row's size was read from |
| `GCP Custom Fit` | _GCP runs:_ a tighter custom machine type when the standard pick over-provisions |

To see every filter and rule in the order it ran, add `?debug` to a tool page's address and generate: each pass then has a `Trace` column.

The Excel workbook's **Run Details** sheet and the print report record what the run used: providers, sizing basis, filters, page defaults, regions and data dates.

The in-browser **results preview** table includes sortable columns, a live search filter, a per-row copy button, vCPU diff highlighting (green = smaller / amber = larger vs Like-to-Like), a **fit/headroom flag** (a ▲% beside a like-for-like match, showing how far the chosen instance over-provisions its worst axis versus the requested size — the discrete-sizing and ratio-mismatch waste), and a stats bar showing match rate, rules fired, a relative cost figure when both recommendation types were generated, and data freshness date. Above the table, a **Now to next** list reads up to 8 machines from current size to recommended instance, following the table's filter and sort, with no prices. Rows that got no recommendation from any provider can be exported separately via the **CSV ▾** menu's **No-Match Rows** item for fix-and-re-upload remediation. The grid downloads primarily as a styled Excel workbook (**📊 Download Results (Excel)**, with a sheet per alternative strategy) — with the flat CSVs behind the **CSV ▾** checklist — and any two runs can be pinned and diffed with **Scenario comparison** to see exactly what a filter change did — including a one-click **Export comparison CSV** that writes the configuration changes and the changed recommendation rows to a single file. A **🖨️ Print Report** button opens a print-ready one-page executive summary (headline stats plus the match-rate, family, relative cost, and before → after charts) to print or save as PDF.

![Results preview table after a run, with the recommended instances beside each VM](docs/images/results.png)

> **No absolute pricing appears anywhere in output — a relative estimate does, since 3.17.** Cloud pricing depends on region, OS, discounts, Reserved Instances, Savings Plans, and enterprise agreements, so a static dollar figure in a CSV would be misleading within weeks — that has not changed, and no export, column, or sheet carries one. What the stats bar, the App Portfolio Overview, and the Executive Print Report now show instead is a single aggregate, per-provider **relative** figure — "Optimized ranks ~X% lower than Like-to-Like" — computed from the same internal ranking data the engine always used, shown only when both recommendation types were generated, and always paired with the data-freshness date and a reminder to use the provider's pricing calculator for an actual quote.

### AWS Bulk Template

Available only on the AWS page. Produces a CSV matching the Amazon EC2 Instances worksheet format for [AWS Pricing Calculator Bulk Import](https://calculator.aws/#/bulk-import). When both L2L and Optimized are generated, two separate files appear — import only one per estimate to avoid double-counting.

Rows with no AWS match and rows that are not compute are left out, and the page says how many. A row with no `OS` value is written with the run's default OS.

If your upload carried a `Disk (GB)` column, a positive value is written to **Storage amount per Instance (GB)**, rounded up to a whole GB (minimum 1 GB); missing, zero, negative, and non-numeric values are left blank. **Storage Type, IOPS and throughput are always left blank** for the calculator to default — the bulk importer parses this file strictly, and a wrong value in those fields fails the whole import rather than one column.

---

## 🔧 N/2, N, N+1 Optimization Strategy

Industry-standard thresholds (fully editable in the UI):

| Utilization | CPU action      | Memory action   |
| ----------- | --------------- | --------------- |
| ≤ 40%       | Downsize to N/2 | Downsize to N/2 |
| 40–80%      | Keep same (N)   | Keep same (N)   |
| > 80%       | Upsize to N+1   | Upsize to N+1   |

> AWS, Azure, and GCP cost advisors consistently flag resources with sustained average utilization below 40% as over-provisioned. The 80% upsize trigger aligns with SRE practice of maintaining headroom below 80% peak.

---

## 🔌 API / Programmatic Usage

```javascript
// Create and initialize a provider selector
const awsSelector = InstanceSelectorFactory.createSelector("aws");
await awsSelector.initialize(csvData, regions);

// Like-to-Like
const l2l = awsSelector.getLikeToLikeInstance("us-east-1", 4, 16, options);

// Optimized
const optimized = awsSelector.getOptimizedInstance(
  "us-east-1",
  4,
  16,
  45,
  60,
  options,
);

// Batch — process full CSV across multiple providers
const results = await getInstanceRecommendationWithSelector(
  csvData,
  ["aws", "azure", "gcp"],
  {
    generateLikeToLike: true,
    generateOptimized: true,
    currentGenerationOnly: true,
    ruleDefaultEnv: "Production",
    ruleDefaultWorkload: "Database",
  },
);
```

---

## 🔒 Security & Privacy

- **Client-Side Only** — All processing runs in your browser
- **No Data Transmission** — CSV files never leave your machine
- **No Authentication** — No login, fully anonymous
- **Local Storage** — Only what you set or ask for is stored in the browser: preferences and usage statistics, theme choice, confirmed column mappings, saved filter presets, custom rules, sizing policy and manual VM entries (in local storage). Fleet snapshots you save (in IndexedDB; in local storage where the browser has no database) and the copy of your last results that the App Portfolio page reads (removed the next time that page is opened after it is a day old) also hold the columns you uploaded. The uploaded CSV/xlsx file itself is never stored
- **Offline Cache** — The service worker caches the app's own static files (pages, scripts, instance data) for offline use; your uploads and results are never cached

---

## 🛠️ Architecture

The module map, load order, worker protocol and stored-data schema are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

The application uses a modular, class-based architecture:

- **`BaseInstanceSelector`** — Abstract base with common region loading, data parsing, and filtering
- **`AWSInstanceSelector` / `AzureInstanceSelector` / `GCPInstanceSelector`** — Provider-specific field mappings, region normalization, and generation detection
- **`RuleEngine`** — Pure function that applies ENV/OS/Workload/Compliance/MinGen rules to the filtered candidate list; its published API surface is documented in [`docs/data/RULE-ENGINE-API.md`](docs/data/RULE-ENGINE-API.md)
- **`InstanceSelectorFactory`** — Creates the right selector per provider and orchestrates per-row processing
- **`src/{core,features,ui,shared}/**/*.js`** — The page controller, split by concern rather than one file: `app-core.js` (shared state, loads first), `ingest.js` (upload/mapping), `generate.js` (option gathering + worker runs), `preview.js` / `downloads.js` (results + exports), `ui-shell.js` (page chrome, accessibility)

---

## 📄 License

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE):

- **Free for any noncommercial purpose** — personal use, education, research, and hobby projects, including modifying the code, self-hosting, and sharing forks (with the license and [NOTICE](NOTICE) preserved).
- **Charitable organizations, educational institutions, government institutions, and public research organizations** may use the code for permitted purposes regardless of their source of funding, per the license's noncommercial-organization provision.
- **The hosted application is free for everyone**, including commercial users — the license governs the source code, not visiting the site.
- **Other commercial use of the code** (for-profit self-hosting, embedding in commercial products or services, commercial redistribution) requires written permission — reach out at harshitkandhwey@gmail.com.

**If this project ever goes quiet:** it's maintained by one person, and the license already gives you a way forward without needing anyone's ongoing involvement — fork the repository and self-host it yourself, under the same noncommercial terms.

Contributions are welcome; see [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## 📞 Contact & Support

- **Live Demo**: [https://harshit-kandhwey.github.io/Cloud-Instance-Recommender/](https://harshit-kandhwey.github.io/Cloud-Instance-Recommender/)
- **User Guide**: See `user-guide.html` in this repository
- **Version History**: See [CHANGELOG.md](CHANGELOG.md)
- **Roadmap**: See [ROADMAP.md](ROADMAP.md)
- **Data Sources**: See [docs/data/DATA-SOURCES.md](docs/data/DATA-SOURCES.md)
- **Release Process**: See [docs/operations/RELEASING.md](docs/operations/RELEASING.md)
- **Bugs / Requests**: Open an issue on GitHub
- **Email**: harshitkandhwey@gmail.com

---

_Made with ❤️ for cloud infrastructure optimization_
