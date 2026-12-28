// App Portfolio page controller.
//
// Receives a generated result set handed off from a tool page — postMessage is
// the primary channel (same-origin, no size cap, CSP-safe), with a localStorage
// copy as a cold-open / reload fallback — then renders an application-centric
// dashboard and builds an executive Excel workbook on demand.
//
// Sections: handoff receiver · analytics engine (pure) · tabbed dashboard UI ·
// executive Excel export (neutral sheet-data model + a thin SheetJS writer).

// PORTFOLIO_STORAGE_KEY, isNoMatchValue, and getInstanceColumns are defined in
// app-core.js (loaded before this file on app-portfolio.html) and shared with
// the tool-page exports, so there's a single source of truth.

// The most recently received handoff payload, or null until data arrives.
let portfolioData = null;

// The analytics model derived from portfolioData (see buildPortfolioModel).
let portfolioModel = null;

// ─── Handoff receiver ─────────────────────────────────────────────────────────
function initPortfolioHandoff() {
  window.addEventListener("message", onPortfolioMessage);

  // Announce readiness to the opener (the tool page). It replies with a
  // `portfolio-data` message carrying the full payload. Guarded: a cold open
  // via the nav link has no opener — the localStorage fallback covers that.
  try {
    if (window.opener) {
      window.opener.postMessage({ type: "portfolio-ready" }, location.origin);
    }
  } catch (e) {
    /* opener gone or cross-origin — fall through to localStorage */
  }

  // Immediate localStorage read (normal handoff writes a fresh copy just before
  // opening this page; also covers reloads and cold nav visits).
  loadPortfolioFromStorage();

  // Late fallback: for large estates the writer skips the localStorage copy and
  // relies on postMessage. If nothing has arrived shortly after load, try the
  // store once more before settling on the empty state.
  setTimeout(() => {
    if (!portfolioData) loadPortfolioFromStorage();
  }, 500);

  renderPortfolio();
}

function onPortfolioMessage(event) {
  if (event.origin !== location.origin) return;
  // The handoff always comes from the opener (the tool page). Reject anything
  // else even on the same origin (defense in depth).
  if (event.source !== window.opener) return;
  const msg = event.data || {};
  if (msg.type === "portfolio-data" && msg.payload) {
    receivePortfolio(msg.payload);
  }
}

// The stored copy exists so a reload or a cold open still shows the last hand-off. It
// holds the uploaded columns, so it is not kept indefinitely: a copy older than this, or
// one whose date cannot be read, is removed instead of shown.
const PORTFOLIO_COPY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// A date this far in the future is a wrong clock or a hand-edited copy, not a fresh one.
const PORTFOLIO_COPY_CLOCK_SKEW_MS = 5 * 60 * 1000;

function portfolioCopyIsFresh(payload, now = Date.now()) {
  const at =
    payload && typeof payload.generatedAt === "string"
      ? Date.parse(payload.generatedAt)
      : NaN;
  if (Number.isNaN(at)) return false;
  const age = now - at;
  return (
    age >= -PORTFOLIO_COPY_CLOCK_SKEW_MS && age <= PORTFOLIO_COPY_MAX_AGE_MS
  );
}

function loadPortfolioFromStorage() {
  if (portfolioData) return;
  try {
    const raw = localStorage.getItem(PORTFOLIO_STORAGE_KEY);
    if (!raw) return;
    let stored;
    try {
      stored = JSON.parse(raw);
    } catch (e) {
      // A copy that cannot be read can still hold uploaded columns, and would never
      // reach the freshness check, so it goes the same way as an expired one.
      console.warn(
        "Portfolio localStorage copy is unreadable, removing it:",
        e,
      );
      localStorage.removeItem(PORTFOLIO_STORAGE_KEY);
      return;
    }
    if (!portfolioCopyIsFresh(stored)) {
      localStorage.removeItem(PORTFOLIO_STORAGE_KEY);
      return;
    }
    receivePortfolio(stored);
  } catch (e) {
    console.warn("Portfolio localStorage read failed:", e);
  }
}

// A payload from storage or another window is not trusted: only numeric pct and rows
// survive, so the KPI tiles can never carry markup. defineProperty, not assignment, so
// a provider key of "__proto__" stays a key.
function cleanPriceSavings(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [provider, s] of Object.entries(raw)) {
    if (!isPlainObject(s)) continue;
    if (!Number.isFinite(s.pct) || !Number.isFinite(s.rows)) continue;
    Object.defineProperty(out, provider, {
      value: { pct: s.pct, rows: s.rows },
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return out;
}

// Accepts a handoff payload, ignoring anything that isn't a non-empty result
// set. Idempotent: a postMessage delivery that duplicates the localStorage copy
// simply re-renders the same data.
function receivePortfolio(payload) {
  if (!payload || !Array.isArray(payload.results)) return;
  // The payload arrives from storage or another window, so its shape is not
  // trusted: a row that is not an object would throw the model builder, and
  // providers must be a list of names.
  const results = payload.results.filter(isPlainObject);
  if (!results.length) return;
  results.priceSavings = cleanPriceSavings(payload.results.priceSavings);
  payload = {
    ...payload,
    // Absent is not empty: with no top-level field the model must still reach the
    // array property a direct in-page call carries.
    priceSavings: isPlainObject(payload.priceSavings)
      ? cleanPriceSavings(payload.priceSavings)
      : results.priceSavings,
    results,
    providers: Array.isArray(payload.providers)
      ? payload.providers.filter((p) => typeof p === "string")
      : [],
  };
  portfolioData = payload;
  portfolioModel = buildPortfolioModel(payload);
  window._portfolioPayload = payload; // handy for later commits / debugging
  window._portfolioModel = portfolioModel;
  renderPortfolio();
}

// ─── Analytics engine (pure) ──────────────────────────────────────────────────
// buildPortfolioModel(payload) turns a handoff payload into an
// application-centric model that the UI and the Excel export both consume.
// Everything here is side-effect-free and unit-tested (portfolio-test.js).
// isNoMatchValue / getInstanceColumns come from app-core.js (shared).

// Result columns prefix each provider's recommendations in upper case.
const PORTFOLIO_PROVIDER_LABELS = { aws: "AWS", azure: "AZURE", gcp: "GCP" };

function appNameOf(row) {
  return String(row["App Name"] || "").trim();
}

function toNum(v, asInt) {
  const n = asInt ? parseInt(v, 10) : parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

// Keys are cells from the uploaded file. On a plain object "constructor" would
// read an inherited function and "__proto__" would set the prototype, so the
// count is read from own properties only and written with defineProperty.
function tally(map, key, n = 1) {
  const current = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : 0;
  Object.defineProperty(map, key, {
    value: current + n,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

// Recommended-instance family prefix, per provider naming:
//   AWS   m6g.xlarge    → m6g   (before the ".")
//   AZURE d4psv6        → D     (leading letters, upper-cased)
//   GCP   e2-standard-4 → e2    (before the first "-")
function extractFamily(provider, instanceType) {
  if (!instanceType || isNoMatchValue(instanceType)) return null;
  const s = String(instanceType).trim();
  if (!s) return null;
  if (provider === "aws") return s.split(".")[0] || null;
  if (provider === "gcp") return s.split("-")[0] || null;
  if (provider === "azure") {
    const m = s.replace(/^standard[_-]/i, "").match(/^[a-zA-Z]+/);
    return m ? m[0].toUpperCase() : null;
  }
  return s;
}

function normEnv(v) {
  const s = String(v || "").trim();
  if (!s) return "Unspecified";
  const l = s.toLowerCase();
  if (l.startsWith("prod")) return "Production";
  if (l.startsWith("stag")) return "Staging";
  if (l.startsWith("dev")) return "Dev";
  if (l.startsWith("test")) return "Test";
  return s;
}
function normOS(v) {
  const s = String(v || "").trim();
  if (!s) return "Unspecified";
  const l = s.toLowerCase();
  if (l.includes("windows")) return "Windows";
  if (l.includes("linux")) return "Linux";
  if (l.includes("mac")) return "macOS";
  return s;
}
function normWorkload(v) {
  return String(v || "").trim() || "Unspecified";
}
// Compliance cells may carry multiple tags ("PCI, HIPAA"); returns them upper-cased.
function complianceTags(v) {
  return String(v || "")
    .split(",")
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean);
}

// Aggregates one app's VMs (app === "" is the Unassigned data-hygiene bucket).
function computeAppStats(app, rows, meta) {
  const stats = {
    app,
    vms: rows.length,
    // Machines in the CPU and memory totals, and the rows left out of them by kind.
    machines: 0,
    services: countServiceRows(rows),
    outsideTotals: countServiceRows(rows.filter((r) => !machineCount(r))),
    vcpus: 0,
    memory: 0,
    avgVcpus: 0,
    avgMemory: 0,
    envMix: {},
    osMix: {},
    workloadMix: {},
    shapeMix: {},
    compliance: {},
    hasCompliance: false,
    regions: /** @type {string[]} */ ([]),
    multiRegion: false,
    families: {},
    matched: 0,
    noMatch: 0,
    matchRate: 0,
    noMatchReasons: /** @type {{ reason: string, count: number }[]} */ ([]),
    rightSizing: /** @type {any} */ (null),
    // Scale-out advisory. `scaleOutEvaluated` counts the VMs that carried both a
    // median and a peak, so "none" is never reported for rows that could not be judged.
    scaleOut: /** @type {any[]} */ ([]),
    scaleOutEvaluated: 0,
    rows,
  };

  const regionSet = new Set();
  const reasonCounts = {};
  const familyAcc = {};
  const rsAcc = {};
  meta.providers.forEach((p) => {
    familyAcc[p] = {};
    if (meta.hasOptimized) rsAcc[p] = { downsize: 0, upsize: 0, same: 0 };
  });

  rows.forEach((row) => {
    const scaleOut = classifyScaleOut(row);
    if (scaleOut.evaluated) stats.scaleOutEvaluated++;
    if (scaleOut.candidate) {
      stats.scaleOut.push({
        vm: String(row["VM Name"] || "").trim(),
        reasons: scaleOut.reasons,
      });
    }
    const machines = machineCount(row);
    stats.machines += machines;
    stats.vcpus += toNum(row["CPU Count"], true) * machines;
    stats.memory += toNum(row["Memory (GB)"], false) * machines;
    tally(stats.envMix, normEnv(row["ENV"]));
    tally(stats.osMix, normOS(row["OS"]));
    tally(stats.workloadMix, normWorkload(row["Workload"]));
    // Workload SHAPE from the CPU/RAM ratio (classifyWorkloadShape, shared from
    // app-core.js). Rows without a valid CPU and memory pair classify to null and
    // are simply left out — they carry no shape to attribute.
    const shape =
      machines && typeof classifyWorkloadShape === "function"
        ? classifyWorkloadShape(row["CPU Count"], row["Memory (GB)"])
        : null;
    if (shape) tally(stats.shapeMix, shape.shape);
    complianceTags(row["Compliance"]).forEach((t) => {
      tally(stats.compliance, t);
      stats.hasCompliance = true;
    });
    meta.regionCols.forEach((rc) => {
      const rv = String(row[rc] || "").trim();
      if (rv) regionSet.add(rv);
    });

    const hasMatch = meta.instCols.some((c) => !isNoMatchValue(row[c]));
    if (hasMatch) stats.matched++;
    else stats.noMatch++;

    meta.reasonCols.forEach((rc) => {
      const reason = String(row[rc] || "").trim();
      if (reason) tally(reasonCounts, reason);
    });

    meta.providers.forEach((p) => {
      const col = meta.familyCol[p];
      if (col) {
        const fam = extractFamily(p, row[col]);
        if (fam) tally(familyAcc[p], fam);
      }
      if (meta.hasOptimized && rsAcc[p]) {
        const optInst = meta.optInstCol[p] ? row[meta.optInstCol[p]] : "";
        if (optInst && !isNoMatchValue(optInst)) {
          // vCPU-based (the optimization strategy is vCPU-driven: N/2, N, N+1)
          const optV = toNum(row[meta.optVcpuCol[p]], true);
          const inV = toNum(row["CPU Count"], true);
          if (optV && inV) {
            if (optV < inV) rsAcc[p].downsize++;
            else if (optV > inV) rsAcc[p].upsize++;
            else rsAcc[p].same++;
          }
        }
      }
    });
  });

  stats.families = familyAcc;
  stats.regions = [...regionSet].sort();
  stats.multiRegion = regionSet.size > 1;
  stats.memory = Math.round(stats.memory * 100) / 100;
  stats.matchRate = stats.vms
    ? Math.round((stats.matched / stats.vms) * 100)
    : 0;
  stats.avgVcpus = stats.machines
    ? Math.round((stats.vcpus / stats.machines) * 100) / 100
    : 0;
  stats.avgMemory = stats.machines
    ? Math.round((stats.memory / stats.machines) * 100) / 100
    : 0;
  stats.noMatchReasons = Object.entries(reasonCounts)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);
  if (meta.hasOptimized) stats.rightSizing = rsAcc;

  return stats;
}

// Turns a handoff payload into the full application-centric model.
function buildPortfolioModel(payload) {
  const results = (payload && payload.results) || [];
  const providers = (payload && payload.providers) || [];
  const keys = results.length ? Object.keys(results[0]) : [];

  const hasOptimized = keys.some((k) => k.includes("Optimized Instance"));
  const hasLikeToLike = keys.some((k) => k.includes("Like-to-Like Instance"));
  const regionCols = ["AWS Region", "Azure Region", "GCP Region"].filter((c) =>
    keys.includes(c),
  );
  const reasonCols = keys.filter((k) => k.includes("No Match Reason"));

  // Representative recommendation column per provider (Optimized preferred),
  // plus the Optimized instance/vCPU columns used for right-sizing.
  const familyCol = {};
  const optInstCol = {};
  const optVcpuCol = {};
  providers.forEach((p) => {
    const P = PORTFOLIO_PROVIDER_LABELS[p] || String(p).toUpperCase();
    const opt = `${P} Optimized Instance`;
    const l2l = `${P} Like-to-Like Instance`;
    familyCol[p] = keys.includes(opt) ? opt : keys.includes(l2l) ? l2l : null;
    optInstCol[p] = keys.includes(opt) ? opt : null;
    const optV = `${P} Optimized vCPUs`;
    optVcpuCol[p] = keys.includes(optV) ? optV : null;
  });

  const meta = {
    instCols: getInstanceColumns(results),
    providers,
    hasOptimized,
    hasLikeToLike,
    regionCols,
    reasonCols,
    familyCol,
    optInstCol,
    optVcpuCol,
    // Read from the payload's own plain field, not results.priceSavings — the
    // handoff (downloads.js) copies it there specifically because a cold-open
    // via the localStorage/JSON.stringify fallback drops a non-index array
    // property. Falls back to the array property for a direct in-page call.
    priceSavings:
      (payload && payload.priceSavings) || results.priceSavings || {},
  };

  // Group VMs by app; blank App Name → the Unassigned bucket.
  const byApp = new Map();
  const unassignedRows = [];
  results.forEach((row) => {
    const app = appNameOf(row);
    if (!app) return void unassignedRows.push(row);
    if (!byApp.has(app)) byApp.set(app, []);
    byApp.get(app).push(row);
  });

  const apps = [...byApp.entries()]
    .map(([app, rows]) => computeAppStats(app, rows, meta))
    .sort((a, b) => a.app.localeCompare(b.app));
  const unassigned = unassignedRows.length
    ? computeAppStats("", unassignedRows, meta)
    : null;

  // Estate totals (named apps + Unassigned).
  const allStats = unassigned ? [...apps, unassigned] : apps;
  const estate = {
    apps: apps.length,
    vms: results.length,
    services: countServiceRows(results),
    outsideTotals: countServiceRows(results.filter((r) => !machineCount(r))),
    vcpus: allStats.reduce((s, a) => s + a.vcpus, 0),
    memory: Math.round(allStats.reduce((s, a) => s + a.memory, 0) * 100) / 100,
    matched: allStats.reduce((s, a) => s + a.matched, 0),
    noMatch: 0,
    matchRate: 0,
    priceSavings: meta.priceSavings,
  };
  estate.noMatch = estate.vms - estate.matched;
  estate.matchRate = estate.vms
    ? Math.round((estate.matched / estate.vms) * 100)
    : 0;

  // Estate-level distribution aggregates (named apps + Unassigned), so the
  // Overview charts read one already-summed source instead of re-walking rows.
  // ENV / OS are per-VM tallies, so their totals reconcile to estate.vms.
  estate.envMix = {};
  estate.osMix = {};
  estate.shapeMix = {};
  allStats.forEach((a) => {
    Object.entries(a.envMix).forEach(([k, n]) => tally(estate.envMix, k, n));
    Object.entries(a.osMix).forEach(([k, n]) => tally(estate.osMix, k, n));
    Object.entries(a.shapeMix).forEach(([k, n]) =>
      tally(estate.shapeMix, k, n),
    );
  });
  // Right-sizing verdict distribution per provider, summed across every app —
  // only when the run carried Optimized picks (otherwise there is no verdict).
  estate.rightSizing = null;
  if (hasOptimized) {
    estate.rightSizing = {};
    providers.forEach((p) => {
      estate.rightSizing[p] = { downsize: 0, same: 0, upsize: 0 };
    });
    allStats.forEach((a) => {
      if (!a.rightSizing) return;
      providers.forEach((p) => {
        const rs = a.rightSizing[p];
        if (!rs) return;
        estate.rightSizing[p].downsize += rs.downsize;
        estate.rightSizing[p].same += rs.same;
        estate.rightSizing[p].upsize += rs.upsize;
      });
    });
  }

  // Rankings / callouts (named apps only).
  const bySize = [...apps].sort(
    (a, b) => b.vcpus - a.vcpus || b.memory - a.memory,
  );
  const worstMatchRate = [...apps]
    .filter((a) => a.noMatch > 0)
    .sort((a, b) => a.matchRate - b.matchRate || b.noMatch - a.noMatch);
  const complianceSensitive = apps.filter((a) => a.hasCompliance);

  // Workload totals across the estate.
  const workloadTotals = {};
  allStats.forEach((a) =>
    Object.entries(a.workloadMix).forEach(([k, n]) =>
      tally(workloadTotals, k, n),
    ),
  );

  return {
    meta: {
      sourcePage: (payload && payload.sourcePage) || "",
      providers,
      generatedAt: (payload && payload.generatedAt) || "",
      dataDates: (payload && payload.dataDates) || {},
      priceDates: (payload && payload.priceDates) || {},
      hasOptimized,
      hasLikeToLike,
      columnHeaders: (payload && payload.columnHeaders) || [],
      instCols: meta.instCols,
    },
    estate,
    apps,
    unassigned,
    rankings: { bySize, worstMatchRate, complianceSensitive },
    workloadTotals,
  };
}

// ─── Render (tabbed dashboard) ────────────────────────────────────────────────
// Overview tab (KPIs + sortable/searchable app table + callouts) plus one tab
// per app (and an Unassigned tab). Pure CSS/DOM, theme-aware via portfolio.css.
// Interactions go through the delegated dispatcher (actionAttrs); the CSP forbids
// inline handlers and inline styles.

// Guaranteed-safe HTML escaping. Prefers app-core.js#escapeHtml, but never
// degrades to raw output if that global is somehow absent — every rendered
// field originates from an uploaded CSV and is injected via innerHTML.
function pfEscapeHtml(str) {
  return String(str).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
}
const esc = (v) =>
  typeof escapeHtml === "function" ? escapeHtml(String(v)) : pfEscapeHtml(v);

// Overview table sort/filter/expand state (persists across re-renders).
const overviewState = {
  sort: "vcpus",
  dir: "desc",
  filter: "",
  // Structured filters beyond the name search: apps with at least one
  // unmatched VM, and compliance-sensitive apps.
  noMatchOnly: false,
  complianceOnly: false,
  expanded: new Set(),
};

// Pure: the apps that pass the current filters (name substring AND the two
// structured toggles). Kept apart from the DOM render so it can be unit-tested.
function portfolioFilterApps(apps, state) {
  const q = (state.filter || "").trim().toLowerCase();
  return apps.filter((a) => {
    if (q && !a.app.toLowerCase().includes(q)) return false;
    if (state.noMatchOnly && !(a.noMatch > 0)) return false;
    if (state.complianceOnly && !a.hasCompliance) return false;
    return true;
  });
}

// Fixed hues for well-known categories; other keys cycle a palette. These stay
// literal (like the provider brand colors) and are saturated enough for both themes.
const PF_ENV_COLORS = {
  Production: "#dc2626",
  Staging: "#d97706",
  Dev: "#2563eb",
  Test: "#7c3aed",
  Unspecified: "#94a3b8",
};
const PF_OS_COLORS = {
  Linux: "#f59e0b",
  Windows: "#2563eb",
  macOS: "#64748b",
  Unspecified: "#94a3b8",
};
const PF_PALETTE = [
  "#667eea",
  "#4ecdc4",
  "#f59e0b",
  "#dc2626",
  "#7c3aed",
  "#0ea5e9",
  "#15803d",
  "#db2777",
  "#64748b",
  "#b45309",
];
// Keys are cells from the uploaded file: an inherited name ("constructor") must
// not read as an existing colour.
const pfHas = (map, key) => Object.prototype.hasOwnProperty.call(map, key);
const _pfKeyColors = new Map();
function pfKeyColor(key) {
  if (!_pfKeyColors.has(key)) {
    _pfKeyColors.set(key, PF_PALETTE[_pfKeyColors.size % PF_PALETTE.length]);
  }
  return _pfKeyColors.get(key);
}
const pfEnvColor = (k) =>
  pfHas(PF_ENV_COLORS, k) ? PF_ENV_COLORS[k] : pfKeyColor(k);
const pfOsColor = (k) =>
  pfHas(PF_OS_COLORS, k) ? PF_OS_COLORS[k] : pfKeyColor(k);

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function kpiTile(icon, value, label) {
  return `<div class="counter-card"><div class="counter-number">${esc(value)}</div><div class="counter-title">${icon} ${esc(label)}</div></div>`;
}

// A proportional stacked bar + legend from a {key: count} map.
function pfBar(counts, colorFn) {
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total) return '<span class="pf-muted">—</span>';
  const segs = entries
    .map(
      ([k, n]) =>
        `<span class="pf-bar-seg" ${dataStyleAttr({ width: `${((n / total) * 100).toFixed(2)}%`, background: colorFn(k) })} title="${esc(k)}: ${n}"></span>`,
    )
    .join("");
  const legend = entries
    .map(
      ([k, n]) =>
        `<span class="pf-legend-item"><span class="pf-swatch" ${dataStyleAttr({ background: colorFn(k) })}></span>${esc(k)} <b>${n}</b></span>`,
    )
    .join("");
  return `<div class="pf-bar">${segs}</div><div class="pf-legend">${legend}</div>`;
}

function pfChips(items, cls) {
  return items
    .map((t) => `<span class="pf-chip ${cls || ""}">${esc(t)}</span>`)
    .join(" ");
}

function matchBadge(rate) {
  const cls =
    rate >= 90 ? "pf-chip-ok" : rate >= 50 ? "pf-chip-warn" : "pf-chip-danger";
  return `<span class="pf-chip ${cls}">${rate}%</span>`;
}

function vmMatchCell(row) {
  const matched = portfolioModel.meta.instCols.some(
    (c) => !isNoMatchValue(row[c]),
  );
  return matched
    ? '<span class="pf-chip pf-chip-ok">✓ matched</span>'
    : '<span class="pf-chip pf-chip-danger">✗ no match</span>';
}

// ─── Estate distribution charts (Overview) ───────────────────────────────────
// Inline-SVG doughnuts + a diverging right-sizing bar over the estate-level
// aggregates buildPortfolioModel precomputes. No charting library — the same
// rationale as charts.js: a tight CSP allows same-origin scripts and none of
// this needs one. Segment fills are the shared categorical hues (pfEnvColor /
// pfOsColor — literal and theme-stable, matching the per-app bars); every text
// mark wears a theme text token, never a segment colour, and identity is carried
// by an always-present legend so it is never colour-alone.

// A part-to-whole doughnut for a {key: count} map. A 2px surface gap separates
// adjacent arcs; the total sits in the hole as the hero figure; a legend below
// keys every colour. Returns a muted dash when there is nothing to plot.
function pfDoughnut(counts, colorFn, opts) {
  opts = opts || {};
  const entries = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  if (!total) return '<span class="pf-muted">—</span>';

  const size = 132;
  const sw = 18;
  const r = (size - sw) / 2;
  const c = size / 2;
  const circ = 2 * Math.PI * r;
  // A 2px arc gap reads as a surface-coloured separator; a lone segment is a
  // full unbroken ring (there is nothing to separate it from).
  const gap = entries.length > 1 ? 2 : 0;

  let offset = 0;
  const arcs = entries
    .map(([k, n]) => {
      const frac = n / total;
      const len = Math.max(frac * circ - gap, 0.01);
      // Per-circle rotate(-90) starts each arc at 12 o'clock and keeps the
      // centre text upright (no counter-rotation needed).
      const arc = `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${colorFn(k)}" stroke-width="${sw}" stroke-linecap="butt" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${c} ${c})"></circle>`;
      offset += frac * circ;
      return arc;
    })
    .join("");

  const legend = entries
    .map(
      ([k, n]) =>
        `<span class="pf-legend-item"><span class="pf-swatch" ${dataStyleAttr({ background: colorFn(k) })}></span>${esc(k)} <b>${n}</b> <span class="pf-muted">${Math.round((n / total) * 100)}%</span></span>`,
    )
    .join("");

  const aria =
    opts.ariaLabel ||
    `${opts.centerLabel || "Total"} ${total}: ` +
      entries
        .map(([k, n]) => `${k} ${n} (${Math.round((n / total) * 100)}%)`)
        .join(", ");

  return `<figure class="pf-doughnut-fig" role="img" aria-label="${esc(aria)}">
    <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="pf-doughnut" aria-hidden="true" focusable="false">
      ${arcs}
      <text class="inl-56fcee84" x="${c}" y="${c - 3}" text-anchor="middle">${total}</text>
      <text class="inl-088f15fb" x="${c}" y="${c + 16}" text-anchor="middle">${esc(opts.centerLabel || "")}</text>
    </svg>
    <figcaption class="pf-legend pf-doughnut-legend">${legend}</figcaption>
  </figure>`;
}

// The estate right-sizing verdict distribution: a diverging stacked bar per
// provider — Downsized (good) · Same (neutral) · Upsized (caution) — read from
// the aggregated Optimized-vs-current counts. Empty when the run had no
// Optimized picks (there is no verdict to show).
const PF_RIGHTSIZE_SEGS = [
  {
    key: "downsize",
    label: "Downsized",
    color: "var(--good-strong)",
    sym: "▼",
  },
  { key: "same", label: "Same", color: "var(--chart-context)", sym: "=" },
  { key: "upsize", label: "Upsized", color: "var(--amber-strong)", sym: "▲" },
];
function pfEstateRightSizing(m) {
  const rs = m.estate.rightSizing;
  if (!rs) return "";
  const provs = m.meta.providers.filter((p) => {
    const v = rs[p];
    return v && v.downsize + v.same + v.upsize > 0;
  });
  if (!provs.length) return "";

  const rows = provs
    .map((p) => {
      const v = rs[p];
      const total = v.downsize + v.same + v.upsize;
      const segs = PF_RIGHTSIZE_SEGS.map((s) =>
        v[s.key] > 0
          ? `<span class="pf-bar-seg" ${dataStyleAttr({ width: `${((v[s.key] / total) * 100).toFixed(2)}%`, background: s.color })} title="${s.label}: ${v[s.key]}"></span>`
          : "",
      ).join("");
      const aria = PF_RIGHTSIZE_SEGS.map((s) => `${s.label} ${v[s.key]}`).join(
        ", ",
      );
      // p comes from the handoff payload's providers list, sanitized only to a
      // string type by receivePortfolio — not restricted to a known provider name.
      return `<div class="pf-fam"><span class="pf-fam-prov">${esc(PORTFOLIO_PROVIDER_LABELS[p] || p.toUpperCase())}</span><div class="pf-bar" role="img" aria-label="${esc((PORTFOLIO_PROVIDER_LABELS[p] || p.toUpperCase()) + " right-sizing — " + aria)}">${segs}</div></div>`;
    })
    .join("");

  const legend = PF_RIGHTSIZE_SEGS.map(
    (s) =>
      `<span class="pf-legend-item"><span class="pf-swatch" ${dataStyleAttr({ background: s.color })}></span>${s.sym} ${s.label}</span>`,
  ).join("");

  return `<div class="pf-chart-card"><h4>📐 Right-sizing verdict</h4>${rows}<div class="pf-legend">${legend}</div><small class="pf-note">Optimized vs. current vCPUs, across every application.</small></div>`;
}

// Workload-shape rollup (Phase D3): the estate's VMs classified by CPU/RAM ratio
// (classifyWorkloadShape) into compute-optimized / general / memory-optimized,
// with the estate's overall RAM-per-vCPU as the supporting figure. The three
// shapes are an ordered spectrum, so the hues run cool→neutral→warm rather than
// arbitrary categoricals; general keeps the neutral gray as the midpoint.
const PF_SHAPE_META = {
  compute: { label: "Compute-optimized", color: "#0284c7" },
  general: { label: "General", color: "#64748b" },
  memory: { label: "Memory-optimized", color: "#7c3aed" },
};
function renderEstateShape(m) {
  const sm = m.estate.shapeMix || {};
  const order = ["compute", "general", "memory"].filter((k) => sm[k] > 0);
  if (!order.length) return "";
  const labeled = {};
  const colorByLabel = {};
  order.forEach((k) => {
    labeled[PF_SHAPE_META[k].label] = sm[k];
    colorByLabel[PF_SHAPE_META[k].label] = PF_SHAPE_META[k].color;
  });
  const ratio = m.estate.vcpus ? m.estate.memory / m.estate.vcpus : 0;
  return `<div class="pf-chart-card"><h4>🧮 Workload shape</h4>${pfDoughnut(
    labeled,
    (l) => colorByLabel[l] || "#94a3b8",
    { centerLabel: "VMs" },
  )}<small class="pf-note">≈ ${fmtNum(Math.round(ratio * 100) / 100)} GB per vCPU across the estate — compute ≤ 2.5, memory ≥ 6.</small></div>`;
}

// The Overview distribution block: ENV + OS composition doughnuts, the
// workload-shape rollup, and the right-sizing verdict bar. Returns "" when none
// of them has anything to draw, so the section vanishes rather than showing
// empty frames.
function renderEstateCharts(m) {
  const cards = [];
  if (Object.values(m.estate.envMix).some((n) => n > 0)) {
    cards.push(
      `<div class="pf-chart-card"><h4>🌐 Environment mix</h4>${pfDoughnut(m.estate.envMix, pfEnvColor, { centerLabel: "VMs" })}</div>`,
    );
  }
  if (Object.values(m.estate.osMix).some((n) => n > 0)) {
    cards.push(
      `<div class="pf-chart-card"><h4>💽 Operating system mix</h4>${pfDoughnut(m.estate.osMix, pfOsColor, { centerLabel: "VMs" })}</div>`,
    );
  }
  const shape = renderEstateShape(m);
  if (shape) cards.push(shape);
  const rs = pfEstateRightSizing(m);
  if (rs) cards.push(rs);
  if (!cards.length) return "";
  return `<div class="pf-section"><div class="pf-section-head"><h3>Estate distribution</h3></div><div class="pf-charts">${cards.join("")}</div></div>`;
}

function renderPortfolio() {
  const empty = document.getElementById("portfolioEmpty");
  const content = document.getElementById("portfolioContent");
  if (!content) return;

  if (!portfolioModel) {
    if (empty) empty.classList.remove("hidden");
    content.classList.add("hidden");
    return;
  }
  if (empty) empty.classList.add("hidden");
  content.classList.remove("hidden");

  const m = portfolioModel;
  const providers = (m.meta.providers || []).map((p) => p.toUpperCase());
  const generatedAt = m.meta.generatedAt
    ? new Date(m.meta.generatedAt).toLocaleString()
    : "";

  const tabs = [
    `<button class="pf-tab active" role="tab" aria-selected="true" aria-controls="pf-panel-overview" id="pf-tab-overview" data-tab="overview"${actionAttrs("click", "switchPortfolioTab", ["overview"])}>📊 Overview</button>`,
    ...m.apps.map(
      (a, i) =>
        `<button class="pf-tab" role="tab" aria-selected="false" aria-controls="pf-panel-app-${i}" id="pf-tab-app-${i}" data-tab="app-${i}"${actionAttrs("click", "switchPortfolioTab", ["app-" + i])}>${esc(a.app)}</button>`,
    ),
  ];
  if (m.unassigned) {
    tabs.push(
      `<button class="pf-tab" role="tab" aria-selected="false" aria-controls="pf-panel-unassigned" id="pf-tab-unassigned" data-tab="unassigned"${actionAttrs("click", "switchPortfolioTab", ["unassigned"])}>❓ Unassigned</button>`,
    );
  }

  const panels = [
    `<div class="pf-panel active" id="pf-panel-overview" role="tabpanel" aria-labelledby="pf-tab-overview">${renderOverview(m)}</div>`,
    ...m.apps.map(
      (a, i) =>
        `<div class="pf-panel" id="pf-panel-app-${i}" role="tabpanel" aria-labelledby="pf-tab-app-${i}">${renderAppPanel(a, m, i)}</div>`,
    ),
  ];
  if (m.unassigned) {
    panels.push(
      `<div class="pf-panel" id="pf-panel-unassigned" role="tabpanel" aria-labelledby="pf-tab-unassigned">${renderAppPanel(m.unassigned, m, "unassigned")}</div>`,
    );
  }

  content.innerHTML = `
    <div class="pf-toolbar">
      <div class="pf-meta">
        Generated from <strong>${esc(m.meta.sourcePage || "a tool page")}</strong>${
          providers.length
            ? ` · <strong>${esc(providers.join(", "))}</strong>`
            : ""
        }${generatedAt ? ` · ${esc(generatedAt)}` : ""}
      </div>
      <button class="btn btn-primary" id="pfExportBtn"${actionAttrs("click", "exportPortfolioWorkbook")}>
        ⬇️ Download Executive Excel
      </button>
    </div>
    <div class="pf-tabs" role="tablist">${tabs.join("")}</div>
    ${panels.join("")}
  `;

  renderAppTableBody();
  updateSortIndicators();
}

function switchPortfolioTab(tab) {
  document.querySelectorAll(".pf-tab").forEach((t) => {
    const active = t.getAttribute("data-tab") === tab;
    t.classList.toggle("active", active);
    t.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".pf-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `pf-panel-${tab}`);
  });
}

// ── Overview ──────────────────────────────────────────────────────────────────
function ariaSortFor(key) {
  if (key !== overviewState.sort) return "none";
  return overviewState.dir === "asc" ? "ascending" : "descending";
}
function sortableTh(label, key) {
  return `<th class="pf-th-sort" scope="col" tabindex="0" data-sort="${key}" aria-sort="${ariaSortFor(key)}"${actionAttrs("click", "sortPortfolioApps", [key])}${actionAttrs("keydown", "sortPortfolioApps", [key], { keys: ["Enter", " "], prevent: true })} title="Sort by ${esc(label)}"><span>${esc(label)}</span><span class="pf-sort-ind" data-ind="${key}"></span></th>`;
}

// Says what the CPU and memory totals leave out; empty when they cover every row.
function serviceNote(stat) {
  if (!describeServiceCounts(stat.services)) return "";
  const outside = describeServiceCounts(stat.outsideTotals);
  return `<p class="pf-note">CPU and memory totals cover compute rows and node pools, a pool counted as its Node Count of nodes.${outside ? ` Not in them: ${esc(outside)}.` : ""}</p>`;
}

// One aggregate relative-savings tile per provider that has one, appended after
// the fixed KPI set. Not `kpiTile()` — needs a title attribute carrying the
// disclaimer, which the shared helper's 3-arg signature has no room for.
function priceSavingsKpiTiles(priceSavings, services = "") {
  const scope = services ? ", compute rows only" : "";
  return Object.entries(priceSavings || {})
    .map(([provider, s]) => {
      const label =
        s.pct === 0
          ? "same ranked cost"
          : s.pct > 0
            ? `~${s.pct}% lower ranked cost`
            : `~${Math.abs(s.pct)}% higher ranked cost`;
      return `<div class="counter-card" title="Relative ranking only, not a quote — use ${esc(provider)}'s own pricing calculator for actual cost">
        <div class="counter-number">${esc(label)}</div>
        <div class="counter-title">💲 ${esc(provider)} Optimized vs Like-to-Like (${esc(String(s.rows))} row${s.rows === 1 ? "" : "s"}${scope})</div>
      </div>`;
    })
    .join("");
}

function renderOverview(m) {
  const est = m.estate;
  const kpis = `<div class="pf-kpis">
    ${kpiTile("🧩", est.apps, "Applications")}
    ${kpiTile("🖥️", est.vms, describeServiceCounts(est.services) ? "Resources" : "VMs")}
    ${kpiTile("⚙️", est.vcpus, "vCPUs")}
    ${kpiTile("💾", fmtNum(est.memory), "Memory (GB)")}
    ${kpiTile("✅", est.matchRate + "%", "Match rate")}
    ${priceSavingsKpiTiles(est.priceSavings, describeServiceCounts(est.services))}
  </div>${serviceNote(est)}`;

  const table = `<div class="pf-section">
    <div class="pf-section-head">
      <h3>Applications</h3>
      <div class="pf-filters">
        <input class="pf-search form-control" type="search" placeholder="Filter applications…"
          value="${esc(overviewState.filter)}"${actionAttrs("input", "filterPortfolioApps", [{ $: "value" }])}
          aria-label="Filter applications by name" />
        <label class="pf-filter-toggle"><input type="checkbox" ${overviewState.noMatchOnly ? "checked" : ""}
         ${actionAttrs("change", "togglePortfolioFilter", ["noMatchOnly", { $: "checked" }])} /> No-match only</label>
        <label class="pf-filter-toggle"><input type="checkbox" ${overviewState.complianceOnly ? "checked" : ""}
         ${actionAttrs("change", "togglePortfolioFilter", ["complianceOnly", { $: "checked" }])} /> Compliance only</label>
      </div>
    </div>
    <div class="pf-scroll">
      <table class="pf-table" id="pf-app-table">
        <thead><tr>
          ${sortableTh("App", "app")}
          ${sortableTh("VMs", "vms")}
          ${sortableTh("vCPUs", "vcpus")}
          ${sortableTh("Memory (GB)", "memory")}
          <th>ENV mix</th>
          ${sortableTh("Match %", "matchRate")}
          <th>Regions</th>
          <th>Compliance</th>
        </tr></thead>
        <tbody id="pf-app-tbody"></tbody>
      </table>
    </div>
    <div class="pf-count" id="pf-app-count"></div>
  </div>`;

  return kpis + renderEstateCharts(m) + table + renderCallouts(m);
}

function sortApps(apps) {
  const { sort, dir } = overviewState;
  const mul = dir === "asc" ? 1 : -1;
  return [...apps].sort((a, b) => {
    if (sort === "app") return mul * String(a.app).localeCompare(String(b.app));
    return mul * ((a[sort] || 0) - (b[sort] || 0));
  });
}

function renderAppTableBody() {
  const tbody = document.getElementById("pf-app-tbody");
  if (!tbody || !portfolioModel) return;
  const apps = sortApps(
    portfolioFilterApps(portfolioModel.apps, overviewState),
  );
  // Filter/sort return the same app objects, reordered — look up each one's
  // original index from a map built once rather than an indexOf per row.
  const indexOfApp = new Map(portfolioModel.apps.map((a, idx) => [a, idx]));

  tbody.innerHTML =
    apps
      .map((a) => {
        const i = indexOfApp.get(a);
        const open = overviewState.expanded.has(i);
        const regionCell = a.regions.length
          ? a.multiRegion
            ? `${a.regions.length} ✳`
            : String(a.regions.length)
          : "—";
        const compCell = a.hasCompliance
          ? pfChips(Object.keys(a.compliance), "pf-chip-danger")
          : "—";
        const main = `<tr class="pf-app-row"${actionAttrs("click", "togglePortfolioAppRow", [i])}>
          <td><button type="button" class="pf-row-toggle" data-row="${i}" aria-expanded="${open}" aria-controls="pf-detail-${i}"${actionAttrs("click", "togglePortfolioAppRow", [i], { stop: true })}><span class="pf-caret" aria-hidden="true">${open ? "▾" : "▸"}</span> ${esc(a.app)}</button></td>
          <td>${a.vms}</td>
          <td>${a.vcpus}</td>
          <td>${fmtNum(a.memory)}</td>
          <td>${pfBar(a.envMix, pfEnvColor)}</td>
          <td>${matchBadge(a.matchRate)}</td>
          <td title="${esc(a.regions.join(", "))}">${regionCell}</td>
          <td>${compCell}</td>
        </tr>`;
        const detail = open
          ? `<tr class="pf-detail-row" id="pf-detail-${i}"><td colspan="8">${renderAppExpand(a, i)}</td></tr>`
          : "";
        return main + detail;
      })
      .join("") ||
    `<tr><td colspan="8" class="pf-muted">${
      overviewState.filter ||
      overviewState.noMatchOnly ||
      overviewState.complianceOnly
        ? "No applications match the current filters."
        : "No applications."
    }</td></tr>`;

  const count = document.getElementById("pf-app-count");
  if (count) {
    count.textContent = `Showing ${apps.length} of ${portfolioModel.apps.length} application(s)`;
  }
}

function renderAppExpand(a, i) {
  const rows = a.rows
    .slice(0, 50)
    .map(
      (r) => `<tr>
        <td>${esc(r["VM Name"] || "—")}</td>
        <td>${esc(r["CPU Count"] || "")}</td>
        <td>${esc(r["Memory (GB)"] || "")}</td>
        <td>${esc(r["ENV"] || "—")}</td>
        <td>${vmMatchCell(r)}</td>
      </tr>`,
    )
    .join("");
  const more =
    a.rows.length > 50
      ? `<div class="pf-muted">+${a.rows.length - 50} more — open the ${esc(a.app)} tab for the full list.</div>`
      : "";
  return `<div class="pf-expand">
    <button class="btn btn-secondary pf-mini-btn"${actionAttrs("click", "switchPortfolioTab", ["app-" + i], { stop: true })}>Open ${esc(a.app)} tab →</button>
    <div class="pf-scroll"><table class="pf-table pf-table-sm">
      <thead><tr><th>VM</th><th>CPU</th><th>Mem (GB)</th><th>ENV</th><th>Match</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${more}
  </div>`;
}

// Estate-level rollup: the apps with the most candidates. Silent when no VM in the
// estate carried both a median and a peak.
function renderScaleOutCallout(m) {
  const all = m.unassigned ? [...m.apps, m.unassigned] : m.apps;
  if (!all.some((a) => a.scaleOutEvaluated)) return "";
  const ranked = all
    .filter((a) => a.scaleOut.length)
    .sort((x, y) => y.scaleOut.length - x.scaleOut.length)
    .slice(0, 5);
  const body = ranked.length
    ? `<ul class="pf-list">${ranked
        .map(
          (a) =>
            `<li>${esc(a.app || "Unassigned")} — <b>${a.scaleOut.length}</b> of ${a.scaleOutEvaluated} judged</li>`,
        )
        .join("")}</ul>`
    : '<div class="pf-muted">None</div>';
  return `<div class="pf-card">
      <h4>↔️ Scale-out candidates</h4>
      ${body}
    </div>`;
}

function renderCallouts(m) {
  const list = (arr, fmt) =>
    arr.length
      ? `<ul class="pf-list">${arr.map(fmt).join("")}</ul>`
      : '<div class="pf-muted">None</div>';
  return `<div class="pf-callouts">
    <div class="pf-card">
      <h4>🏔️ Biggest applications</h4>
      ${list(m.rankings.bySize.slice(0, 5), (a) => `<li>${esc(a.app)} — <b>${a.vcpus}</b> vCPUs · ${fmtNum(a.memory)} GB</li>`)}
    </div>
    <div class="pf-card">
      <h4>⚠️ Worst match rate</h4>
      ${list(m.rankings.worstMatchRate.slice(0, 5), (a) => `<li>${esc(a.app)} — <b>${a.matchRate}%</b> (${a.noMatch} no-match)</li>`)}
    </div>
    <div class="pf-card">
      <h4>🔒 Compliance-sensitive</h4>
      ${list(m.rankings.complianceSensitive, (a) => `<li>${esc(a.app)} — ${pfChips(Object.keys(a.compliance), "pf-chip-danger")}</li>`)}
    </div>
    ${renderScaleOutCallout(m)}
    <div class="pf-card">
      <h4>❓ Unassigned VMs</h4>
      ${
        m.unassigned
          ? `<div><b>${m.unassigned.vms}</b> VM(s) with no App Name — <a href="#"${actionAttrs("click", "switchPortfolioTab", ["unassigned"], { prevent: true })}>review</a>.</div>`
          : '<div class="pf-muted">None — every VM has an App Name 🎉</div>'
      }
    </div>
  </div>`;
}

// Interaction handlers (called from inline attributes).
function filterPortfolioApps(v) {
  overviewState.filter = v || "";
  renderAppTableBody();
}
function togglePortfolioFilter(key, val) {
  if (key === "noMatchOnly" || key === "complianceOnly") {
    overviewState[key] = !!val;
    renderAppTableBody();
  }
}
function sortPortfolioApps(key) {
  if (overviewState.sort === key) {
    overviewState.dir = overviewState.dir === "asc" ? "desc" : "asc";
  } else {
    overviewState.sort = key;
    overviewState.dir = key === "app" ? "asc" : "desc";
  }
  renderAppTableBody();
  updateSortIndicators();
}
function togglePortfolioAppRow(i) {
  if (overviewState.expanded.has(i)) overviewState.expanded.delete(i);
  else overviewState.expanded.add(i);
  renderAppTableBody();
  // The toggle button was replaced by the re-render — restore focus so
  // keyboard users stay anchored to the row they just expanded/collapsed.
  const toggle = /** @type {HTMLElement | null} */ (
    document.querySelector(`.pf-row-toggle[data-row="${i}"]`)
  );
  if (toggle) toggle.focus();
}
function updateSortIndicators() {
  document.querySelectorAll(".pf-th-sort").forEach((th) => {
    th.setAttribute("aria-sort", ariaSortFor(th.getAttribute("data-sort")));
  });
  document.querySelectorAll(".pf-sort-ind").forEach((s) => {
    const key = s.getAttribute("data-ind");
    s.textContent =
      key === overviewState.sort
        ? overviewState.dir === "asc"
          ? " ▲"
          : " ▼"
        : "";
  });
}

// ── Per-app panel ─────────────────────────────────────────────────────────────
function renderAppPanel(a, m, idx) {
  const title = a.app || "Unassigned (no App Name)";
  const kpis = `<div class="pf-kpis">
    ${kpiTile("🖥️", a.vms, describeServiceCounts(a.services) ? "Resources" : "VMs")}
    ${kpiTile("⚙️", a.vcpus, `vCPUs (avg ${fmtNum(a.avgVcpus)})`)}
    ${kpiTile("💾", fmtNum(a.memory), `Memory GB (avg ${fmtNum(a.avgMemory)})`)}
    ${kpiTile("✅", a.matchRate + "%", `Matched ${a.matched}/${a.vms}`)}
  </div>${serviceNote(a)}`;

  const mixes = `<div class="pf-mixes">
    <div class="pf-mix"><h4>ENV</h4>${pfBar(a.envMix, pfEnvColor)}</div>
    <div class="pf-mix"><h4>OS</h4>${pfBar(a.osMix, pfOsColor)}</div>
    <div class="pf-mix"><h4>Workload</h4>${pfBar(a.workloadMix, pfKeyColor)}
      <small class="pf-note">Reflects the Workload column in the results; app-inherited workloads aren't shown.</small>
    </div>
  </div>`;

  const compliance = a.hasCompliance
    ? `<div class="pf-block"><h4>🔒 Compliance</h4>${pfChips(
        Object.entries(a.compliance).map(([k, n]) => `${k} ×${n}`),
        "pf-chip-danger",
      )}</div>`
    : "";
  const regions = `<div class="pf-block"><h4>🌍 Regions ${
    a.multiRegion
      ? '<span class="pf-chip pf-chip-warn">multi-region</span>'
      : ""
  }</h4>${a.regions.length ? pfChips(a.regions, "pf-chip-info") : '<span class="pf-muted">—</span>'}</div>`;

  const blocks =
    compliance +
    regions +
    renderFamilies(a, m) +
    renderHealth(a) +
    renderRightSizing(a, m) +
    renderScaleOut(a);

  return `<div class="pf-app-head">
      <h3 class="inl-d7d7043c">${esc(title)}</h3>
      <button class="btn btn-secondary pf-mini-btn"${actionAttrs("click", "downloadAppCsv", [idx])} title="Download this application's VM rows as CSV">⬇️ App CSV</button>
    </div>
    ${kpis}${mixes}<div class="pf-blocks">${blocks}</div>${renderVmTable(a, m)}`;
}

function renderFamilies(a, m) {
  const provs = m.meta.providers.filter(
    (p) => a.families[p] && Object.keys(a.families[p]).length,
  );
  if (!provs.length) return "";
  const blocks = provs
    .map((p) => {
      const chips = pfChips(
        Object.entries(a.families[p])
          .sort((x, y) => y[1] - x[1])
          .map(([f, n]) => `${f} ×${n}`),
      );
      // Same untrusted providers list as pfEstateRightSizing/renderRightSizing.
      return `<div class="pf-fam"><span class="pf-fam-prov">${esc(PORTFOLIO_PROVIDER_LABELS[p] || p.toUpperCase())}</span> ${chips}</div>`;
    })
    .join("");
  return `<div class="pf-block"><h4>🧬 Recommended families</h4>${blocks}</div>`;
}

// Guidance with its reasoning, not an action. Shown only when at least one VM could be
// judged: an app whose VMs carry no median and peak says nothing rather than "none".
function renderScaleOut(a) {
  if (!a.scaleOutEvaluated) return "";
  const shown = a.scaleOut.slice(0, 5);
  const list = shown.length
    ? `<ul class="pf-list">${shown
        .map(
          (c) =>
            `<li>${esc(c.vm || "(unnamed VM)")} — ${esc(c.reasons.join("; "))}</li>`,
        )
        .join("")}</ul>${
        a.scaleOut.length > shown.length
          ? `<small class="pf-note">…and ${a.scaleOut.length - shown.length} more</small>`
          : ""
      }`
    : '<div class="pf-muted">None of the VMs with a median and a peak look like candidates.</div>';
  return `<div class="pf-block"><h4>↔️ Scale-out candidates — ${a.scaleOut.length}/${a.scaleOutEvaluated} judged</h4>${list}<small class="pf-note">Guidance, not an action: a low median with a high peak can suit a smaller base instance behind a load balancer. This tool sizes instances; it does not configure autoscaling.</small></div>`;
}

function renderHealth(a) {
  const reasons = a.noMatchReasons.slice(0, 5);
  const rlist = reasons.length
    ? `<ul class="pf-list">${reasons.map((r) => `<li>${esc(r.reason)} <b>×${r.count}</b></li>`).join("")}</ul>`
    : '<div class="pf-muted">All VMs matched 🎉</div>';
  return `<div class="pf-block"><h4>🩺 Match health — ${a.matched}/${a.vms} (${a.matchRate}%)</h4>${rlist}</div>`;
}

function renderRightSizing(a, m) {
  if (!a.rightSizing) return "";
  const provs = m.meta.providers.filter((p) => a.rightSizing[p]);
  if (!provs.length) return "";
  const blocks = provs
    .map((p) => {
      const rs = a.rightSizing[p];
      // p comes from the handoff payload's providers list, sanitized only to a
      // string type by receivePortfolio — not restricted to a known provider name.
      return `<div class="pf-fam"><span class="pf-fam-prov">${esc(PORTFOLIO_PROVIDER_LABELS[p] || p.toUpperCase())}</span> <span class="pf-chip pf-chip-ok">▼ ${rs.downsize}</span> <span class="pf-chip">= ${rs.same}</span> <span class="pf-chip pf-chip-warn">▲ ${rs.upsize}</span></div>`;
    })
    .join("");
  return `<div class="pf-block"><h4>📐 Right-sizing (Optimized, by vCPU)</h4>${blocks}<small class="pf-note">▼ downsize · = same · ▲ upsize vs. current vCPUs</small></div>`;
}

// All result columns (input order first, then the provider outputs), scrollable.
function vmDetailColumns(m, appStat) {
  const sample =
    (appStat && appStat.rows && appStat.rows[0]) ||
    (portfolioData && portfolioData.results && portfolioData.results[0]) ||
    {};
  const keys = Object.keys(sample);
  const headers = (m.meta.columnHeaders || []).filter((h) => keys.includes(h));
  const rest = keys.filter((k) => !headers.includes(k));
  return [...headers, ...rest];
}

function renderVmTable(a, m) {
  const cols = vmDetailColumns(m, a);
  // A display-only advisory column: blank for a row that could not be judged, so
  // "no advisory" is never shown for a VM without a median and a peak.
  const withAdvisory = a.scaleOutEvaluated > 0;
  const head =
    cols.map((c) => `<th>${esc(c)}</th>`).join("") +
    (withAdvisory ? "<th>Scale-out advisory</th>" : "");
  const advisoryCell = (r) => {
    const s = classifyScaleOut(r);
    return `<td>${esc(s.candidate ? s.reasons.join("; ") : s.evaluated ? "No" : "")}</td>`;
  };
  const body = a.rows
    .map(
      (r) =>
        `<tr>${cols.map((c) => `<td>${esc(r[c] ?? "")}</td>`).join("")}${withAdvisory ? advisoryCell(r) : ""}</tr>`,
    )
    .join("");
  return `<div class="pf-block"><h4>📋 VM detail (${a.vms})</h4><div class="pf-scroll"><table class="pf-table pf-table-sm"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></div>`;
}

// ─── Per-app CSV export ───────────────────────────────────────────────────────
// One application's VM rows, every result column, hardened against CSV injection
// through the same escapeCsvCell the other exports use (shared from app-core.js).
// Pure builder + a thin DOM/download wrapper, mirroring downloads.js.
function buildAppCsv(appStat, cols) {
  const line = (arr) => arr.map(escapeCsvCell).join(",");
  return [
    line(cols),
    ...appStat.rows.map((r) => line(cols.map((c) => r[c] ?? ""))),
  ].join("\n");
}

function downloadAppCsv(idx) {
  if (!portfolioModel) return;
  const a =
    idx === "unassigned" ? portfolioModel.unassigned : portfolioModel.apps[idx];
  if (!a || !a.rows || !a.rows.length) {
    if (typeof showToast === "function") {
      showToast("No VM rows to export for this application.", "warning");
    }
    return;
  }
  const cols = vmDetailColumns(portfolioModel, a);
  const base = String(a.app || "unassigned")
    .replace(/[^a-z0-9_-]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  downloadCsv(
    buildAppCsv(a, cols),
    exportFilename(`portfolio_${base || "app"}`, "csv"),
  );
}

// ─── Executive Excel export ───────────────────────────────────────────────────
// A neutral sheet-data model (buildPortfolioWorkbookModel) is turned into an
// .xlsx by a thin writer (writeWorkbook). Styling is applied only when the
// xlsx-js-style fork is the active library; the plain SheetJS community build
// still produces a well-structured (unstyled) workbook. The model builder and
// the sheet-name sanitizer are pure and unit-tested; the write step is a thin
// adapter over the vendored library.

// A1 helpers (pure — the writer uses XLSX.utils, these keep the model library-free).
function a1col(c) {
  let s = "";
  c += 1;
  while (c) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - 1) / 26);
  }
  return s;
}
function a1(r, c) {
  return a1col(c) + (r + 1);
}

// Cell factories for the neutral model.
function num(v, z) {
  return { v: typeof v === "number" ? v : 0, t: "n", z: z || "#,##0" };
}
function pct(v) {
  return { v: typeof v === "number" ? v : 0, t: "n", z: "0%" };
}
// Applies a semantic style key to every cell in a row (wrapping primitives).
function styleRow(cells, styleKey) {
  return cells.map((c) => {
    if (c === null || c === undefined) return { v: "", s: styleKey };
    if (typeof c === "object") return Object.assign({}, c, { s: styleKey });
    return { v: c, s: styleKey };
  });
}

// Excel sheet-name rules: ≤31 chars, none of : \ / ? * [ ], no leading/trailing
// apostrophe. We also drop interior apostrophes so quoted HYPERLINK targets are safe.
function sanitizeSheetName(name) {
  let s = String(name == null ? "" : name)
    .replace(/[:\\/?*\[\]']/g, "_")
    .trim();
  if (s.length > 31) s = s.slice(0, 31);
  s = s.replace(/^_+|_+$/g, "").trim();
  return s || "Sheet";
}
// De-dupes case-insensitively (Excel treats sheet names case-insensitively),
// appending " (2)", " (3)"… and keeping the result ≤31 chars.
function uniqueSheetName(base, used) {
  let name = base;
  let n = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${n})`;
    name = base.slice(0, 31 - suffix.length) + suffix;
    n++;
  }
  used.add(name.toLowerCase());
  return name;
}

// All result columns (input order first, then provider outputs) for detail
// tables. Scans every VM across every app so a column that only appears on
// later rows isn't dropped.
function wbDetailColumns(model) {
  const present = new Set();
  [...(model.apps || []), model.unassigned]
    .filter(Boolean)
    .forEach((stat) =>
      (stat.rows || []).forEach((row) =>
        Object.keys(row || {}).forEach((k) => present.add(k)),
      ),
    );
  const headers = (model.meta.columnHeaders || []).filter((h) =>
    present.has(h),
  );
  const rest = [...present].filter((k) => !headers.includes(k));
  return [...headers, ...rest];
}

// One app's sheet: title, back-link, KPI block, then the per-VM detail table.
function buildAppSheet(stat, sheetName, title, detailCols) {
  const rows = [];
  rows.push([{ v: title, s: "title" }]);
  rows.push([
    {
      v: "← Back to Contents",
      s: "link",
      l: { Target: "#'Contents'!A1", Tooltip: "Contents" },
    },
  ]);
  rows.push([]);
  const kpi = (k, v) => rows.push([{ v: k, s: "kpiKey" }, v]);
  kpi("VMs", num(stat.vms));
  const outside = describeServiceCounts(stat.outsideTotals);
  if (outside) kpi("Not in CPU/Memory totals", outside);
  kpi("vCPUs (total)", num(stat.vcpus));
  kpi("vCPUs (avg)", num(stat.avgVcpus, "#,##0.00"));
  kpi("Memory GB (total)", num(stat.memory, "#,##0.00"));
  kpi("Memory GB (avg)", num(stat.avgMemory, "#,##0.00"));
  kpi("Match rate", pct(stat.matchRate / 100));
  kpi("Matched / No-Match", `${stat.matched} / ${stat.noMatch}`);
  kpi("Distinct regions", num(stat.regions.length));
  kpi("Multi-region", stat.multiRegion ? "Yes" : "No");
  kpi("Compliance", Object.keys(stat.compliance).join(", ") || "—");
  kpi("Regions", stat.regions.join(", ") || "—");
  if (stat.noMatchReasons.length) {
    kpi(
      "Top no-match reason",
      `${stat.noMatchReasons[0].reason} (×${stat.noMatchReasons[0].count})`,
    );
  }
  rows.push([]);
  const detailHeaderIdx = rows.length;
  rows.push(styleRow(detailCols, "header"));
  stat.rows.forEach((r) =>
    rows.push(detailCols.map((c) => (r[c] == null ? "" : String(r[c])))),
  );

  const lastCol = Math.max(detailCols.length, 2) - 1;
  const cols = detailCols.map((c, i) => ({
    wch: i === 0 ? 22 : Math.min(Math.max(String(c).length + 2, 10), 28),
  }));
  return {
    name: sheetName,
    rows,
    cols,
    merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: lastCol } }],
    autofilter: `${a1(detailHeaderIdx, 0)}:${a1(detailHeaderIdx + stat.rows.length, lastCol)}`,
  };
}

function buildAboutSheet(meta, providers) {
  const rows = [];
  rows.push([{ v: "About this workbook", s: "title" }]);
  rows.push([]);
  const kv = (k, v) => rows.push([{ v: k, s: "kpiKey" }, v]);
  kv("Generated at", meta.generatedAt || "—");
  kv("Source page", meta.sourcePage || "—");
  kv("Providers", providers.join(", ") || "—");
  ["AWS", "AZURE", "GCP"].forEach((P) => {
    if (meta.dataDates && meta.dataDates[P])
      kv(`${P} data date`, meta.dataDates[P]);
    const priced = meta.priceDates && meta.priceDates[P];
    if (priced && priced !== meta.dataDates?.[P]) kv(`${P} price date`, priced);
  });
  kv("Pricing", "Intentionally excluded from this tool's outputs.");
  rows.push([]);
  rows.push([{ v: "Column legend", s: "sectionHead" }]);
  [
    "App Name — the application each VM belongs to (drives this workbook's grouping).",
    "{P} Like-to-Like Instance — same-or-larger match for the current size.",
    "{P} Optimized Instance — utilization-based, right-sized match.",
    "{P} Rules Applied — rule-engine adjustments that shaped the pick.",
    "{P} No Match Reason — why a VM received no recommendation.",
  ].forEach((t) => rows.push([t]));
  rows.push([]);
  rows.push([{ v: "Notes", s: "sectionHead" }]);
  [
    "Workload mix reflects the Workload column in the results; app-inherited workloads aren't shown.",
    "Right-sizing counts compare each Optimized vCPU count to the current vCPUs.",
    "All data is processed in your browser; nothing is uploaded anywhere.",
  ].forEach((t) => rows.push([t]));
  return { name: "About", rows, cols: [{ wch: 26 }, { wch: 64 }] };
}

// Turns the analytics model into the neutral workbook model (pure, unit-tested).
function buildPortfolioWorkbookModel(model) {
  const meta = model.meta;
  const providers = (meta.providers || []).map((p) => p.toUpperCase());
  const est = model.estate;
  const detailCols = wbDetailColumns(model);

  // Final, unique sheet names (reserve the fixed names first so apps can't collide).
  const FIXED = {
    summary: "Portfolio Summary",
    contents: "Contents",
    unassigned: "Unassigned",
    about: "About",
  };
  const used = new Set(Object.values(FIXED).map((n) => n.toLowerCase()));
  const appSheetNames = model.apps.map((a) =>
    uniqueSheetName(sanitizeSheetName(a.app || "App"), used),
  );

  const allStats = model.unassigned
    ? [...model.apps, model.unassigned]
    : model.apps;
  const sumMix = (key, b) => allStats.reduce((s, a) => s + (a[key][b] || 0), 0);
  const regionUnion = new Set();
  const compUnion = new Set();
  allStats.forEach((a) => {
    a.regions.forEach((r) => regionUnion.add(r));
    Object.keys(a.compliance).forEach((c) => compUnion.add(c));
  });

  const sheets = [];

  // 1. Portfolio Summary
  const sumHeader = [
    "Application",
    "VMs",
    "vCPUs",
    "Memory (GB)",
    "Matched",
    "No-Match",
    "Match %",
    "Distinct Regions",
    "Multi-region",
    "Compliance",
    "Production",
    "Windows",
    "Linux",
  ];
  const sumRows = [];
  sumRows.push([{ v: "App Portfolio — Executive Summary", s: "title" }]);
  sumRows.push([
    {
      v: `Generated from ${meta.sourcePage || "a tool page"}${
        providers.length ? ` · ${providers.join(", ")}` : ""
      }${meta.generatedAt ? ` · ${meta.generatedAt}` : ""} · pricing excluded`,
      s: "subtitle",
    },
  ]);
  sumRows.push([]);
  const sumHeaderIdx = sumRows.length;
  sumRows.push(styleRow(sumHeader, "header"));
  // Named apps plus the Unassigned bucket, so the visible rows reconcile to the
  // estate TOTAL below (which counts unassigned VMs too).
  const summaryStats = model.unassigned
    ? [
        ...model.apps,
        Object.assign({}, model.unassigned, {
          app: "Unassigned (no App Name)",
        }),
      ]
    : model.apps;
  summaryStats.forEach((a, i) => {
    const row = [
      a.app,
      num(a.vms),
      num(a.vcpus),
      num(a.memory, "#,##0.00"),
      num(a.matched),
      num(a.noMatch),
      pct(a.matchRate / 100),
      num(a.regions.length),
      a.multiRegion ? "Yes" : "No",
      Object.keys(a.compliance).join(", ") || "—",
      num(a.envMix.Production || 0),
      num(a.osMix.Windows || 0),
      num(a.osMix.Linux || 0),
    ];
    sumRows.push(i % 2 ? styleRow(row, "band") : row);
  });
  sumRows.push(
    styleRow(
      [
        "TOTAL (estate)",
        num(est.vms),
        num(est.vcpus),
        num(est.memory, "#,##0.00"),
        num(est.matched),
        num(est.noMatch),
        pct(est.matchRate / 100),
        num(regionUnion.size),
        "",
        [...compUnion].join(", ") || "—",
        num(sumMix("envMix", "Production")),
        num(sumMix("osMix", "Windows")),
        num(sumMix("osMix", "Linux")),
      ],
      "total",
    ),
  );
  sheets.push({
    name: FIXED.summary,
    rows: sumRows,
    cols: [28, 7, 8, 12, 8, 9, 8, 15, 11, 20, 11, 9, 7].map((w) => ({
      wch: w,
    })),
    merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: sumHeader.length - 1 } }],
    autofilter: `${a1(sumHeaderIdx, 0)}:${a1(sumHeaderIdx + summaryStats.length, sumHeader.length - 1)}`,
  });

  // 2. Contents (hyperlinks to every sheet)
  const cRows = [];
  cRows.push([{ v: "Contents", s: "title" }]);
  cRows.push([]);
  cRows.push(styleRow(["Sheet", "VMs"], "header"));
  const linkTo = (name, text, vms) =>
    cRows.push([
      { v: text, s: "link", l: { Target: `#'${name}'!A1`, Tooltip: text } },
      vms === "" ? "" : num(vms),
    ]);
  linkTo(FIXED.summary, "Portfolio Summary", "");
  model.apps.forEach((a, i) => linkTo(appSheetNames[i], a.app, a.vms));
  if (model.unassigned)
    linkTo(FIXED.unassigned, "Unassigned (no App Name)", model.unassigned.vms);
  linkTo(FIXED.about, "About", "");
  sheets.push({
    name: FIXED.contents,
    rows: cRows,
    cols: [{ wch: 40 }, { wch: 8 }],
  });

  // 3. One sheet per app
  model.apps.forEach((a, i) =>
    sheets.push(buildAppSheet(a, appSheetNames[i], a.app, detailCols)),
  );

  // 4. Unassigned
  if (model.unassigned)
    sheets.push(
      buildAppSheet(
        model.unassigned,
        FIXED.unassigned,
        "Unassigned (no App Name)",
        detailCols,
      ),
    );

  // 5. About
  sheets.push(buildAboutSheet(meta, providers));

  return { sheets };
}

// Concrete cell styles — applied only when the styling fork is active.
const PF_XLSX_STYLES = {
  title: { font: { bold: true, sz: 16, color: { rgb: "1F2A5A" } } },
  subtitle: { font: { sz: 10, italic: true, color: { rgb: "5B6B8C" } } },
  header: {
    font: { bold: true, color: { rgb: "FFFFFF" } },
    fill: { fgColor: { rgb: "4C63D2" } },
    alignment: { horizontal: "left", vertical: "center" },
  },
  total: { font: { bold: true }, fill: { fgColor: { rgb: "E8EBFF" } } },
  band: { fill: { fgColor: { rgb: "F4F6FF" } } },
  kpiKey: { font: { bold: true, color: { rgb: "5B2D8C" } } },
  sectionHead: { font: { bold: true, sz: 12, color: { rgb: "2C3E8C" } } },
  link: { font: { color: { rgb: "1A56DB" }, underline: true } },
};

function toWsCell(cell, styled) {
  if (cell === null || cell === undefined) return { t: "s", v: "" };
  if (typeof cell !== "object") {
    return { t: typeof cell === "number" ? "n" : "s", v: cell };
  }
  const ws = { v: cell.v == null ? "" : cell.v };
  ws.t = cell.t || (typeof cell.v === "number" ? "n" : "s");
  if (cell.z) ws.z = cell.z;
  if (cell.l) ws.l = cell.l;
  if (styled && cell.s && PF_XLSX_STYLES[cell.s]) ws.s = PF_XLSX_STYLES[cell.s];
  return ws;
}

// Thin adapter: neutral model → SheetJS workbook. Sheet names are already
// final/unique from the builder, so they're used verbatim.
function writeWorkbook(wbModel, styled) {
  const XLSX = window._xlsxWriter || window.XLSX;
  const wb = XLSX.utils.book_new();
  wbModel.sheets.forEach((sheet) => {
    const ws = {};
    let maxR = 0;
    let maxC = 0;
    (sheet.rows || []).forEach((row, r) => {
      (row || []).forEach((c, ci) => {
        ws[XLSX.utils.encode_cell({ r, c: ci })] = toWsCell(c, styled);
        if (ci > maxC) maxC = ci;
      });
      if (r > maxR) maxR = r;
    });
    ws["!ref"] = XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: maxR, c: maxC },
    });
    if (sheet.cols) ws["!cols"] = sheet.cols;
    if (sheet.merges) ws["!merges"] = sheet.merges;
    if (sheet.autofilter) ws["!autofilter"] = { ref: sheet.autofilter };
    XLSX.utils.book_append_sheet(wb, ws, sheet.name);
  });
  return wb;
}

// Lazy-loads the spreadsheet engine on first export: the styling fork if it's
// vendored, else the plain community build already used for uploads.
// "js/vendor/..." is relative to the PAGE (app-portfolio.html, repo root),
// not to this module's own location — track wherever the page actually sits.
let _pfXlsxPromise = null;
function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve(undefined);
    s.onerror = () => {
      s.remove();
      reject(new Error("failed to load " + src));
    };
    document.head.appendChild(s);
  });
}
function ensurePortfolioXlsx() {
  if (_pfXlsxPromise) return _pfXlsxPromise;
  // Reuse an engine that can already style (the fork sets style_version) — e.g.
  // the results export loaded it earlier. Mirrors ensureResultsXlsx in
  // xlsx-export.js; both loaders collapse into one when the fork is dropped
  // (see ROADMAP § 3.10).
  if (window.XLSX && window.XLSX.style_version != null) {
    window._xlsxWriter = window.XLSX;
    _pfXlsxPromise = Promise.resolve({ styled: true });
    return _pfXlsxPromise;
  }
  // Capture the engine this path loaded — see the note in xlsx-export.js: an
  // .xlsx upload replaces window.XLSX with the full build, which cannot style.
  _pfXlsxPromise = loadScriptOnce("js/vendor/xlsx-js-style.min.js")
    .then(() => {
      window._xlsxWriter = window.XLSX;
      return { styled: true };
    })
    .catch(() =>
      loadScriptOnce("js/vendor/xlsx.full.min.js").then(() => {
        window._xlsxWriter = window.XLSX;
        return { styled: false };
      }),
    )
    .catch((err) => {
      // Both engines failed to load — clear the cached rejection so a later
      // export attempt retries instead of failing instantly forever.
      _pfXlsxPromise = null;
      throw err;
    });
  return _pfXlsxPromise;
}

function exportPortfolioWorkbook() {
  if (!portfolioModel) return;
  const btn = document.getElementById("pfExportBtn");
  const restore = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Building…";
  }
  ensurePortfolioXlsx()
    .then((info) => {
      const XLSXW = window._xlsxWriter || window.XLSX;
      if (!XLSXW) throw new Error("spreadsheet engine unavailable");
      const wb = writeWorkbook(
        buildPortfolioWorkbookModel(portfolioModel),
        !!info.styled,
      );
      const fname = exportFilename("app_portfolio", "xlsx");
      XLSXW.writeFile(wb, fname);
    })
    .catch((e) => {
      console.error("Portfolio Excel export failed:", e);
      showToast(
        "Sorry — building the Excel workbook failed: " +
          (e && e.message ? e.message : e),
        "error",
      );
    })
    .finally(() => {
      if (btn) {
        btn.disabled = false;
        btn.textContent = restore;
      }
    });
}

// defer guarantees the DOM is parsed, but guard in case the load method changes.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPortfolioHandoff);
} else {
  initPortfolioHandoff();
}
