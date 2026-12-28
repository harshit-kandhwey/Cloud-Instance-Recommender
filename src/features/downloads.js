// Downloads & stats: results CSV, no-match remediation export, AWS bulk
// template, and usage statistics.

function downloadResults() {
  if (!processedResults || processedResults.length === 0) {
    showToast(
      "No results to download. Please generate recommendations first.",
      "warning",
    );
    return;
  }

  // Every row, in the order the preview is currently sorted by
  const rows = resultsInPreviewOrder(processedResults);
  const headers = Object.keys(rows[0]);
  const csvContent = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) =>
      headers.map((header) => escapeCsvCell(row[header] ?? "")).join(","),
    ),
  ].join("\n");

  downloadCsv(csvContent, exportFilename("instance_recommendations", "csv"));
}

// getInstanceColumns / isNoMatchValue are defined in app-core.js (shared with
// the preview and the App Portfolio page).

// ─── No-match remediation export ──────────────────────────────────────────────
// A row qualifies when EVERY instance column present is a no-match.
function getNoMatchRows(results) {
  if (!results || !results.length) return [];
  const instCols = getInstanceColumns(results);
  if (!instCols.length) return [];
  return results.filter((row) => rowIsAllNoMatch(row, instCols));
}

// Exports the fully-unmatched rows with their original input columns plus
// the diagnostic columns (No Match Reason / Rules Applied) — a remediation
// worksheet: fix these rows, re-upload, re-generate.
function downloadNoMatchRows() {
  const noMatch = getNoMatchRows(resultsInPreviewOrder(processedResults));
  if (!noMatch.length) {
    showToast(
      "Every row received at least one recommendation — nothing to export.",
      "info",
    );
    return;
  }

  const resultKeys = Object.keys(processedResults[0]);
  const inputHeaders = columnHeaders.filter((h) => resultKeys.includes(h));
  const diagCols = resultKeys.filter(
    (k) =>
      (k.includes("No Match Reason") || k.includes("Rules Applied")) &&
      !inputHeaders.includes(k),
  );
  const headers = [...inputHeaders, ...diagCols];

  const csvContent = [
    headers.map(escapeCsvCell).join(","),
    ...noMatch.map((row) =>
      headers.map((h) => escapeCsvCell(row[h] ?? "")).join(","),
    ),
  ].join("\n");

  downloadCsv(csvContent, exportFilename("no_match_rows", "csv"));
}

// ─── CSV multiselect dropdown ─────────────────────────────────────────────────
// Excel is the primary one-click download; the flat CSV exports are the
// secondary, opt-in choice behind a "CSV ▾" checklist. Results is always
// offered; No-Match and App Summary appear only when they have rows (each with
// its count), so the menu never lists an empty export. Rendered from the same
// getNoMatchRows / getAppSummary primitives the exports use.
function renderCsvMenu(results) {
  const menu = document.getElementById("csvMenu");
  if (!menu) return;
  const noMatch = getNoMatchRows(results).length;
  const apps = getAppSummary(results).length;
  const item = (id, label, checked) =>
    `<label class="csv-menu-item"><input type="checkbox" value="${id}"${
      checked ? " checked" : ""
    } /> ${label}</label>`;
  const items = [item("results", "Results CSV", true)];
  if (noMatch > 0) {
    items.push(item("nomatch", `No-Match Rows CSV (${noMatch})`, false));
  }
  if (apps > 0) {
    items.push(item("appsummary", `App Summary CSV (${apps})`, false));
  }
  menu.innerHTML = `${items.join("")}<button type="button" class="btn btn-primary csv-menu-go"${actionAttrs("click", "downloadSelectedCsvs")}>Download selected</button>`;
}

// Show/hide the checklist; an outside click closes it (registered only while open
// so it never lingers).
function toggleCsvMenu() {
  const menu = document.getElementById("csvMenu");
  const btn = document.getElementById("csvMenuBtn");
  if (!menu) return;
  const willShow = menu.classList.contains("hidden");
  menu.classList.toggle("hidden", !willShow);
  if (btn) btn.setAttribute("aria-expanded", String(willShow));
  if (willShow) {
    setTimeout(
      () => document.addEventListener("click", _csvMenuOutsideClick),
      0,
    );
  } else {
    document.removeEventListener("click", _csvMenuOutsideClick);
  }
}

function _csvMenuOutsideClick(e) {
  const dd = document.querySelector(".csv-dropdown");
  if (dd && dd.contains(e.target)) return;
  const menu = document.getElementById("csvMenu");
  if (menu) menu.classList.add("hidden");
  const btn = document.getElementById("csvMenuBtn");
  if (btn) btn.setAttribute("aria-expanded", "false");
  document.removeEventListener("click", _csvMenuOutsideClick);
}

// Fires each checked export. Multiple downloads in one gesture are allowed by
// browsers (the second may prompt once); each export is the same function its
// own menu entry maps to, so the file is identical to a single-pick download.
function downloadSelectedCsvs() {
  const menu = document.getElementById("csvMenu");
  if (!menu) return;
  const checked = /** @type {HTMLInputElement[]} */ (
    Array.from(menu.querySelectorAll('input[type="checkbox"]:checked'))
  ).map((c) => c.value);
  if (!checked.length) {
    showToast("Select at least one CSV to download.", "warning");
    return;
  }
  const exporters = {
    results: downloadResults,
    nomatch: downloadNoMatchRows,
    appsummary: downloadAppSummary,
  };
  checked.forEach((id) => {
    if (typeof exporters[id] === "function") exporters[id]();
  });
  menu.classList.add("hidden");
  const btn = document.getElementById("csvMenuBtn");
  if (btn) btn.setAttribute("aria-expanded", "false");
  document.removeEventListener("click", _csvMenuOutsideClick);
}

// The Analysis group now holds only the App Portfolio hand-off; hide its labeled
// cluster when that button is hidden so the label never sits over an empty group.
function updateAnalysisGroupVisibility() {
  const group = document.getElementById("analysisGroup");
  if (!group) return;
  const btn = document.getElementById("openAppPortfolioBtn");
  const anyVisible = btn && !btn.classList.contains("hidden");
  if (anyVisible) group.classList.remove("hidden");
  else group.classList.add("hidden");
}

// ─── Executive print report ───────────────────────────────────────────────────
// Builds the print-only summary into its hidden container, then hands the page
// to the browser's print dialog. The report reuses the on-screen charts, so
// there is no separate document and nothing leaves the page (CSP-safe).
//
// A body class scopes the print stylesheet: only a deliberate "Print report"
// press adds it, so a plain Ctrl+P still prints the page as seen and no other
// page sharing style.css ever prints blank. renderExecutiveReport is guarded —
// a page without the report placeholder simply prints normally.
function printExecutiveReport() {
  if (!processedResults || processedResults.length === 0) {
    showToast(
      "Generate recommendations first, then print the executive report.",
      "warning",
    );
    return;
  }

  if (typeof renderExecutiveReport === "function") {
    renderExecutiveReport(processedResults);
  }

  document.body.classList.add("printing-report");
  // Drop the class once the dialog closes. afterprint is the reliable signal;
  // the timeout is a fallback for browsers that never fire it, long enough that
  // a blocking print() has taken its snapshot before the class is removed.
  const cleanup = () => document.body.classList.remove("printing-report");
  window.addEventListener("afterprint", cleanup, { once: true });
  setTimeout(cleanup, 3000);

  window.print();
}

// ─── Per-app rollup / App Summary export ──────────────────────────────────────
// Aggregates the per-VM results by App Name: VM count, total vCPUs / memory,
// and how many VMs did / didn't get a recommendation. Recommendations stay
// per-VM in the main export — this is a reporting rollup on top. Returns [] when
// there is no App Name column. VMs with a blank App Name belong to no app and
// are skipped, so the count matches the "N apps" chip in the stats bar.
function getAppSummary(results) {
  if (!results || !results.length) return [];
  const keys = Object.keys(results[0]);
  if (!keys.includes("App Name")) return [];
  const instCols = getInstanceColumns(results);
  const byApp = new Map();
  results.forEach((row) => {
    const app = String(row["App Name"] || "").trim();
    if (!app) return; // VMs with no app aren't part of any app rollup
    if (!byApp.has(app)) {
      byApp.set(app, {
        app,
        vms: 0,
        vcpus: 0,
        memory: 0,
        matched: 0,
        noMatch: 0,
        scaleOut: 0,
        scaleOutEvaluated: 0,
        outsideTotals: [],
      });
    }
    const s = byApp.get(app);
    s.vms++;
    const machines = machineCount(row);
    s.vcpus += (parseInt(row["CPU Count"], 10) || 0) * machines;
    s.memory += (parseFloat(row["Memory (GB)"]) || 0) * machines;
    if (!machines) s.outsideTotals.push(row);
    const advisory = classifyScaleOut(row);
    if (advisory.evaluated) s.scaleOutEvaluated++;
    if (advisory.candidate) s.scaleOut++;
    const hasMatch =
      instCols.length > 0 && instCols.some((c) => !isNoMatchValue(row[c]));
    if (hasMatch) s.matched++;
    else s.noMatch++;
  });
  return [...byApp.values()].sort((a, b) => a.app.localeCompare(b.app));
}

// Exports the per-app rollup as its own CSV — resource totals + match counts.
function downloadAppSummary() {
  const summary = getAppSummary(processedResults);
  if (!summary.length) {
    const hasAppNameCol =
      processedResults &&
      processedResults.length &&
      Object.keys(processedResults[0]).includes("App Name");
    showToast(
      hasAppNameCol
        ? "The App Name column is empty for every row — fill it in to get an app summary."
        : "No App Name column in the results — add one to your file to get an app summary.",
      "warning",
    );
    return;
  }

  const headers = [
    "App Name",
    "VMs",
    "Total vCPUs",
    "Total Memory (GB)",
    "Matched VMs",
    "No-Match VMs",
    "Scale-Out Candidates",
  ];
  // Only when a row is outside the CPU and memory totals, so a compute-only export
  // is unchanged.
  const anyOutside = summary.some((s) => s.outsideTotals.length);
  if (anyOutside) headers.push("Not in CPU/Memory Totals");
  const csvContent = [
    headers.map(escapeCsvCell).join(","),
    ...summary.map((s) =>
      [
        s.app,
        s.vms,
        s.vcpus,
        Math.round(s.memory * 100) / 100,
        s.matched,
        s.noMatch,
        // Blank, not 0, when no VM in the app carried both a median and a peak:
        // 0 would read as "judged, none found".
        s.scaleOutEvaluated ? s.scaleOut : "",
        ...(anyOutside
          ? [describeServiceCounts(countServiceRows(s.outsideTotals))]
          : []),
      ]
        .map(escapeCsvCell)
        .join(","),
    ),
  ].join("\n");

  downloadCsv(csvContent, exportFilename("app_summary", "csv"));
}

// ─── App Portfolio handoff ────────────────────────────────────────────────────
// The dedicated App Portfolio page (app-portfolio.html) renders an
// application-centric dashboard and an executive Excel from a generated result
// set. There is no backend: the data is handed over in-browser via postMessage
// (primary, same-origin, no size cap) with a localStorage copy as a cold-open
// fallback. Shown only when the results carry at least one named app.
// PORTFOLIO_STORAGE_KEY is defined in app-core.js (shared with portfolio.js).

// Which tool page this run originated on — drives the portfolio's About sheet
// and provider inference. Derived from the filename, falling back to the
// selected providers.
function currentSourcePage() {
  const file = (location.pathname.split("/").pop() || "").toLowerCase();
  if (file.includes("multicloud")) return "multicloud";
  if (file.includes("aws")) return "aws";
  if (file.includes("azure")) return "azure";
  if (file.includes("gcp")) return "gcp";
  return selectedProviders.length > 1
    ? "multicloud"
    : selectedProviders[0] || "aws";
}

// Assembles the handoff payload (see the portfolio page's data contract).
// Everything is plain, structured-cloneable data so it survives postMessage.
function buildPortfolioPayload() {
  if (!processedResults || !processedResults.length) return null;
  const keys = Object.keys(processedResults[0]);
  const dataDates = {};
  const priceDates = {};
  ["AWS", "AZURE", "GCP"].forEach((p) => {
    if (window[`${p}_DATA_DATE`]) dataDates[p] = window[`${p}_DATA_DATE`];
    if (window[`${p}_PRICE_DATE`]) priceDates[p] = window[`${p}_PRICE_DATE`];
  });
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    sourcePage: currentSourcePage(),
    providers: selectedProviders.slice(),
    columnHeaders: columnHeaders.slice(),
    dataDates,
    priceDates,
    hasOptimized: keys.some((k) => k.includes("Optimized Instance")),
    hasLikeToLike: keys.some((k) => k.includes("Like-to-Like Instance")),
    // Copied to a plain top-level field, not left as `results.priceSavings`:
    // the array-level property survives postMessage's structured clone, but
    // NOT the JSON.stringify localStorage fallback two lines below this
    // function's own comment — JSON.stringify silently drops a non-index own
    // property on an array. A plain object field survives both paths.
    priceSavings: processedResults.priceSavings || {},
    results: processedResults,
  };
}

// Opens the App Portfolio page and hands it the current results.
function openAppPortfolio() {
  const payload = buildPortfolioPayload();
  if (!payload) {
    showToast(
      "Generate recommendations first, then open the App Portfolio.",
      "warning",
    );
    return;
  }

  // Best-effort localStorage copy for cold opens / reloads. postMessage is the
  // primary channel and has no practical cap, so very large estates skip the
  // copy (localStorage is ~5 MB) rather than throwing.
  try {
    const serialized = JSON.stringify(payload);
    if (serialized.length <= 4 * 1024 * 1024) {
      localStorage.setItem(PORTFOLIO_STORAGE_KEY, serialized);
    } else {
      localStorage.removeItem(PORTFOLIO_STORAGE_KEY);
    }
  } catch (e) {
    console.warn("Portfolio localStorage copy skipped:", e);
  }

  const child = window.open("app-portfolio.html");
  if (!child) {
    showToast(
      "The App Portfolio page was blocked by a popup blocker. Allow popups for this site and try again.",
      "warning",
    );
    return;
  }

  // Deliver the payload as soon as the child announces it's ready. postMessage
  // is same-origin (CSP-safe) and uncapped, so it carries large estates the
  // localStorage copy couldn't.
  let readyTimeout = null;
  const onReady = (event) => {
    if (event.origin !== location.origin) return;
    if (event.source !== child) return;
    if (!event.data || event.data.type !== "portfolio-ready") return;
    child.postMessage({ type: "portfolio-data", payload }, location.origin);
    window.removeEventListener("message", onReady);
    clearTimeout(readyTimeout);
  };
  window.addEventListener("message", onReady);
  // Don't leak the listener if the child never announces readiness (popup
  // blocked mid-load, tab closed, page error). The localStorage copy still
  // lets the opened page load its data on its own.
  readyTimeout = setTimeout(() => {
    window.removeEventListener("message", onReady);
  }, 15000);
}

// Shows the "Open App Portfolio" button (with app count) only when results
// carry at least one named app; hidden otherwise.
function updateAppPortfolioButton(results) {
  const btn = document.getElementById("openAppPortfolioBtn");
  if (!btn) return;
  const named = getAppSummary(results).length;
  if (named > 0) {
    btn.textContent = `📊 Open App Portfolio (${named})`;
    btn.title = `Open an interactive, per-application dashboard for ${named} app(s) — with an executive Excel export`;
    btn.classList.remove("hidden");
  } else {
    btn.classList.add("hidden");
  }
  updateAnalysisGroupVisibility();
}

// Public calculators, linked bare: no query string, so nothing from the
// inventory travels with the visit.
const CALCULATOR_LINKS = {
  aws: ["AWS", "https://calculator.aws/#/"],
  azure: ["Azure", "https://azure.microsoft.com/pricing/calculator/"],
  gcp: ["Google Cloud", "https://cloud.google.com/products/calculator"],
};

// A single-provider page names itself on <body>; multicloud names none, so it
// offers all three. The steps panels' links carry no URL of their own.
function renderCalculatorLinks() {
  document.querySelectorAll("a[data-calculator]").forEach((a) => {
    const link = CALCULATOR_LINKS[a.getAttribute("data-calculator")];
    if (link) a.setAttribute("href", link[1]);
  });
  const el = document.getElementById("calculatorLinks");
  if (!el) return;
  const own = document.body.getAttribute("data-provider");
  el.innerHTML = (own ? [own] : Object.keys(CALCULATOR_LINKS))
    .map((provider) => {
      const [name, url] = CALCULATOR_LINKS[provider];
      return `<a class="btn btn-secondary" href="${url}" target="_blank" rel="noopener noreferrer">Open ${name} calculator ↗</a>`;
    })
    .join("");
}

// AWS Pricing Calculator Bulk Template download
// Generates a CSV matching the EC2 Instances BulkUpload Template format.
// type = 'l2l' | 'optimized' — always one type per file to avoid double-counting.
// If omitted and only one type exists, that type is used automatically.
function downloadAWSBulkTemplate(type) {
  if (!processedResults || processedResults.length === 0) {
    showToast(
      "No results to download. Please generate recommendations first.",
      "warning",
    );
    return;
  }

  const sampleRow = processedResults[0];
  const hasL2L = Object.keys(sampleRow).some((k) =>
    k.includes("AWS Like-to-Like Instance"),
  );
  const hasOpt = Object.keys(sampleRow).some((k) =>
    k.includes("AWS Optimized Instance"),
  );

  if (!hasL2L && !hasOpt) {
    showToast(
      "No AWS recommendations found. Please select AWS as a provider and regenerate.",
      "warning",
    );
    return;
  }

  // Resolve which type to use for this file
  const useL2L = type === "l2l" || (!type && hasL2L);
  const useOpt = type === "optimized" || (!type && !hasL2L && hasOpt);

  if (!useL2L && !useOpt) {
    showToast("Unknown bulk template type. Use 'l2l' or 'optimized'.", "error");
    return;
  }

  const bulkHeaders = [
    "Group",
    "Description",
    "AWS Region",
    "Operating System",
    "Instance Type",
    "Tenancy",
    "Number of Instances",
    "Assumed Usage",
    "Usage Type",
    "Purchasing Options",
    "Storage Type",
    "Storage amount per Instance (GB)",
    "Provisioning IOPS per instance (gp3, io1, io2)",
    "EBS Throughput per Instance (Mbps)",
    "Snapshot Frequency",
    "EBS Snapshot amount per Instance (GB/snapshot)",
  ];

  const osSelector = /** @type {HTMLInputElement | null} */ (
    document.querySelector('input[name="targetOS"]:checked')
  );
  const pageOS = osSelector ? osSelector.value : "Linux";

  const rows = [];

  let notCompute = 0;
  resultsInPreviewOrder(processedResults).forEach((row) => {
    // The bulk template is an EC2 VM list, so other resources are left out and counted.
    if (!isComputeRow(row)) {
      notCompute++;
      return;
    }
    const vmName = row["VM Name"] || row["Server Name"] || "VM";
    const region = row["AWS Region"] || "";
    const env = row["ENV"] || row["Environment"] || "Default";
    const sanitize = (s) => guardFormula(String(s).replace(/[><&]/g, ""));

    // Per-row OS overrides the page-level default
    const rowOS = (row["OS"] || row["Operating System"] || pageOS).trim();
    const templateOS = rowOS.toLowerCase().includes("windows")
      ? "Windows Server"
      : "Linux";

    // Provisioned disk when the upload carried it; blank otherwise so the
    // calculator applies its own default (Storage Type also left blank — the
    // importer parses it strictly and a guessed value would break the row).
    // Math.ceil: the importer wants integer GB and a passthrough must never
    // under-provision, so any present positive disk floors at 1 GB. Absent or
    // non-positive stays blank ("0" would read as "no volume" to the importer).
    const diskGb = parseFloat(row["Disk (GB)"]);
    const provisionedDiskGb =
      Number.isFinite(diskGb) && diskGb > 0 ? Math.ceil(diskGb) : 0;
    const storageAmount =
      provisionedDiskGb > 0 ? String(provisionedDiskGb) : "";

    const buildRow = (instanceType) => {
      if (
        !instanceType ||
        instanceType === "Missing data" ||
        instanceType === "Error" ||
        instanceType === "No utilization data"
      ) {
        return null;
      }
      return [
        sanitize(env), // Group
        sanitize(vmName), // Description — just the VM name, no type label
        region, // AWS Region
        templateOS, // Operating System (per-row)
        instanceType, // Instance Type
        "Shared Instances", // Tenancy
        "1", // Number of Instances
        "", // Assumed Usage (blank = Always On)
        "Always On", // Usage Type
        "On-Demand", // Purchasing Options
        "", // Storage Type — see above
        storageAmount, // Storage amount per Instance (GB)
        "", // Provisioning IOPS
        "", // EBS Throughput
        "", // Snapshot Frequency
        "", // EBS Snapshot amount
      ];
    };

    if (useL2L) {
      const r = buildRow(row["AWS Like-to-Like Instance"]);
      if (r) rows.push(r);
    } else {
      const r = buildRow(row["AWS Optimized Instance"]);
      if (r) rows.push(r);
    }
  });

  if (notCompute > 0) {
    showToast(
      `${notCompute} row${notCompute === 1 ? " that is" : "s that are"} not compute ${notCompute === 1 ? "was" : "were"} left out of the bulk template.`,
      "info",
    );
  }

  if (rows.length === 0) {
    showToast(
      "No valid AWS instance recommendations to export. Check that your results contain successful matches.",
      "warning",
    );
    return;
  }

  const escapeCell = (v) => {
    const safe = guardFormula(v);
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };

  const csvContent = [
    bulkHeaders.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(",")),
  ].join("\n");

  const suffix = useL2L ? "like_to_like" : "optimized";
  // No BOM: this file is fed to the AWS Pricing Calculator's bulk import, not
  // opened in Excel, and a BOM would corrupt the first header it reads
  downloadCsv(
    csvContent,
    exportFilename(`aws_pricing_calculator_bulk_${suffix}`, "csv"),
    { bom: false },
  );
}

// Enhanced usage statistics management
function freshUsageStatistics() {
  return {
    toolUses: 0,
    totalVMs: 0,
    lastUpdated: new Date().toISOString(),
    gravitonRecommendations: 0,
    intelRecommendations: 0,
    averageCostSavings: 0,
  };
}

let usageStats = freshUsageStatistics();

// Load usage statistics from localStorage
function loadUsageStatistics() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.stats);
    if (stored) {
      const parsed = JSON.parse(stored);
      // Spreading a string or array would inject character/index keys.
      if (isPlainObject(parsed)) {
        const merged = { ...usageStats, ...parsed };
        // A counter that is not a finite number would turn `+=` into string
        // concatenation ("5" + 3 is "53") or NaN, so it reverts to its default.
        for (const key of Object.keys(usageStats)) {
          if (typeof usageStats[key] !== "number") continue;
          const n = Number(merged[key]);
          merged[key] =
            typeof merged[key] === "number" && Number.isFinite(n)
              ? n
              : usageStats[key];
        }
        usageStats = merged;
      }
      updateUsageCounters();
    }
  } catch (e) {
    console.error("Error loading statistics:", e);
  }
}

// Enhanced save usage statistics
function saveUsageStatistics() {
  try {
    usageStats.lastUpdated = new Date().toISOString();

    localStorage.setItem(STORAGE_KEYS.stats, JSON.stringify(usageStats));
  } catch (e) {
    console.error("Error saving statistics:", e);
  }
}

// Enhanced update usage statistics
function updateUsageStatistics(vmCount) {
  usageStats.toolUses++;
  usageStats.totalVMs += vmCount;

  updateUsageCounters();
  saveUsageStatistics();
}

function updateUsageCounters() {
  const toolUsageElement = document.getElementById("toolUsageCount");
  const totalVMsElement = document.getElementById("totalVMsProcessed");

  if (toolUsageElement)
    toolUsageElement.textContent = String(usageStats.toolUses);
  if (totalVMsElement)
    totalVMsElement.textContent = String(usageStats.totalVMs);
}
