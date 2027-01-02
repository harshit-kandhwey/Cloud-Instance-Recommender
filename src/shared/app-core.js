// App core: shared state, column-mapping tables, data readiness, region
// validation, and the data watcher. Loads first — later modules reference these
// globals at runtime.

let csvData = [];
let columnHeaders = [];
let selectedProviders = [];
let processedResults = null;

// The toString tag, not instanceof, so an object made in another realm counts.
function isPlainObject(v) {
  return Object.prototype.toString.call(v) === "[object Object]";
}

// A persisted JSON object, or {} when the key is absent, unparseable, or holds
// anything else. A stored string, array or number is truthy, so `|| {}` alone
// returns it, and writing a key onto it is dropped while the save reports success.
function readStoredObject(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "null");
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Enhanced exclude types data - now references provider-specific data
/** @type {Record<string, string[]>} */
const excludeTypesData = Object.fromEntries(
  Providers.ids().map((id) => [id, []]), // filled from {id}-specific.js
);

// Instance families data - now references provider-specific data
/** @type {Record<string, string[]>} */
const familyData = Object.fromEntries(Providers.ids().map((id) => [id, []]));

// Hardcoded column mappings
const COLUMN_MAPPINGS = {
  cpu: "CPU Count",
  memory: "Memory (GB)",
  cpuUtilization: "CPU Utilization",
  memoryUtilization: "Memory Utilization",
  // Percentile/peak utilization, optional and additive. An average undersizes a
  // bursty VM (20% avg / 85% p95 is not a downsize). Which statistic drives
  // sizing is a per-run choice (see UTILIZATION_STATISTICS).
  cpuUtilizationP90: "CPU Utilization p90",
  memoryUtilizationP90: "Memory Utilization p90",
  cpuUtilizationP95: "CPU Utilization p95",
  memoryUtilizationP95: "Memory Utilization p95",
  cpuUtilizationP99: "CPU Utilization p99",
  memoryUtilizationP99: "Memory Utilization p99",
  // The median is mapped but is NOT a sizing statistic: it sits below the average
  // for a bursty VM, so sizing on it would under-provision. Reserved for the
  // scale-out advisory, which reads it next to Peak.
  cpuUtilizationP50: "CPU Utilization p50",
  memoryUtilizationP50: "Memory Utilization p50",
  cpuUtilizationPeak: "CPU Utilization Peak",
  memoryUtilizationPeak: "Memory Utilization Peak",
  // Absent or blank means compute (resource-type.js).
  resourceType: "Resource Type",
  // Node pools only: how many nodes, and which cluster a pool name belongs to.
  nodeCount: "Node Count",
  clusterName: "Cluster Name",
  // Database rows only.
  dbEngine: "DB Engine",
  dbEdition: "DB Edition",
  highAvailability: "High Availability",
  vmName: "VM Name",
  appName: "App Name",
  // Provisioned disk, carried into outputs and the AWS bulk template's storage
  // field. Optional; nothing is derived from it (no effect on selection).
  disk: "Disk (GB)",
  // Current running size (m5.xlarge, Standard_D4s_v3, n2-standard-4). Carried
  // through untouched; nothing derived from it by default. In cloud-to-cloud
  // mode a row with no CPU/Memory derives its specs from this column.
  currentInstance: "Current Instance Type",
  // What the source machine runs (x86 or ARM). Read only by the architecture
  // columns; nothing sizes or filters on it.
  cpuArchitecture: "CPU Architecture",
  // Per-server limits for the upload check on use against Criticality. Read only
  // there; nothing sizes on them.
  expectedUseMin: "Expected Use Min",
  expectedUseMax: "Expected Use Max",
  ...Object.fromEntries(
    Providers.all().map((p) => [p.regionKey, p.regionColumn]),
  ),
  // These 7 fields are canonicals so each gets a synonym match and a manual-mapping
  // row: a field missing from this table is read literally by rule-engine callers,
  // and a header named anything but the exact string would silently fall through to
  // that rule's default with no warning. ENV/OS keep the alt-name fallback callers
  // hardcode (COLUMN_SYNONYMS below); Workload/Compliance/Exclude/Include Only are
  // exact-match only, and manually mappable via "Edit mapping". Min Gen is
  // per-provider like Region — pageCanonicals() filters it the same way.
  env: "ENV",
  os: "OS",
  workload: "Workload",
  compliance: "Compliance",
  criticality: "Criticality",
  ...Object.fromEntries(
    Providers.all().map((p) => [p.minGenKey, p.minGenColumn]),
  ),
  exclude: "Exclude",
  includeOnly: "Include Only",
};

// Header synonyms for auto-matching uploaded columns to the canonical names
// above. Keys are canonical names; values are normalized candidates
// (lowercased, non-alphanumerics stripped). A canonical with no entry here
// still auto-matches an EXACT (case-insensitive) header. ENV/OS deliberately
// have NO synonym entry despite the runtime's own "Environment"/"Operating
// System" fallback reads: adding one would make a file carrying BOTH names
// (a real, tested case — see input-hygiene-test.js) ambiguous and force a
// manual pick, losing the hygiene check's deliberate dual-column typo scan.
// Workload/Compliance/Exclude/Include Only/Min Gen have no alt-name
// convention at all, so exact match is all they ever needed.
const COLUMN_SYNONYMS = {
  "CPU Count": [
    "vcpu",
    "vcpus",
    "cpu",
    "cpus",
    "cores",
    "corecount",
    "cpucores",
    "numcpu",
    "numcpus",
    "processors",
    "processorcount",
  ],
  "Memory (GB)": [
    "ram",
    "ramgb",
    "mem",
    "memgb",
    "memory",
    "memorygb",
    "memorygib",
    "memorysize",
    "memorysizegb",
    "memorysizegib",
    // MB/MiB variants (common in RVTools-style exports) — values are
    // auto-converted to GB on ingest, see detectMemoryUnit()
    "memorymb",
    "memorymib",
    "memmb",
    "memmib",
    "rammb",
    "memorysizemb",
    "memorysizemib",
  ],
  // Qualified forms only: a bare "Priority" or "Tier" names other things in real
  // inventories (ticket priority, storage tier) and would map silently.
  Criticality: [
    "businesscriticality",
    "criticalitylevel",
    "criticalityrating",
    "servicecriticality",
    "applicationcriticality",
  ],
  "CPU Utilization": [
    "cpuutil",
    "cpuutilization",
    "cpupct",
    "cpupercent",
    "cpuusage",
    "avgcpu",
    "cpuavg",
    "meancpu",
    "cpumean",
  ],
  "CPU Utilization p90": [
    "cpup90",
    "p90cpu",
    "cpu90",
    "90cpu",
    "cpup90util",
    "cpupercentile90",
    "cpu90thpercentile",
  ],
  "CPU Utilization p95": [
    "cpup95",
    "p95cpu",
    "cpu95",
    "95cpu",
    "cpup95util",
    "cpupercentile95",
    "cpu95thpercentile",
  ],
  "CPU Utilization p99": [
    "cpup99",
    "p99cpu",
    "cpu99",
    "99cpu",
    "cpup99util",
    "cpupercentile99",
    "cpu99thpercentile",
  ],
  "CPU Utilization p50": [
    "cpup50",
    "p50cpu",
    "cpu50",
    "50cpu",
    "cpup50util",
    "cpupercentile50",
    "cpu50thpercentile",
    "cpumedian",
    "mediancpu",
  ],
  // "maxcpu" used to be a synonym for the AVERAGE column, so a peak reading
  // drove sizing while being labelled an average. It belongs here.
  "CPU Utilization Peak": [
    "maxcpu",
    "cpumax",
    "peakcpu",
    "cpupeak",
    "cpumaximum",
    "maxcpuutil",
    "cpumaxutil",
  ],
  "Memory Utilization": [
    "memutil",
    "memoryutil",
    "memutilization",
    "memoryutilization",
    "mempct",
    "memorypercent",
    "memusage",
    "memoryusage",
    "avgmemory",
    "memavg",
    "ramutil",
    "meanmemory",
    "memorymean",
  ],
  "Memory Utilization p90": [
    "memp90",
    "memoryp90",
    "p90memory",
    "p90mem",
    "memory90",
    "mem90",
    "memorypercentile90",
  ],
  "Memory Utilization p95": [
    "memp95",
    "memoryp95",
    "p95memory",
    "p95mem",
    "memory95",
    "mem95",
    "memorypercentile95",
  ],
  "Memory Utilization p99": [
    "memp99",
    "memoryp99",
    "p99memory",
    "p99mem",
    "memory99",
    "mem99",
    "memorypercentile99",
  ],
  "Memory Utilization p50": [
    "memp50",
    "memoryp50",
    "p50memory",
    "p50mem",
    "memory50",
    "mem50",
    "memorypercentile50",
    "memmedian",
    "memorymedian",
    "medianmemory",
  ],
  "Memory Utilization Peak": [
    "maxmemory",
    "memorymax",
    "memmax",
    "peakmemory",
    "memorypeak",
    "mempeak",
    "maxmemoryutil",
  ],
  // MB/MiB variants convert to GB on ingest as memory does (RVTools reports
  // "Provisioned MiB"; treating it as GB overstates disk 1024x).
  //
  // Bare generic words ("storage", "provisioned", "capacity") are excluded: no
  // other canonical shares them, so they'd match silently without tripping the
  // ambiguous-column review, sending an unrelated "Capacity" column into the AWS
  // export's storage field. Only disk-qualified forms and bare "disk" are kept.
  "Disk (GB)": [
    "disk",
    "diskgb",
    "diskgib",
    "disksize",
    "disksizegb",
    "storagegb",
    "storagesize",
    "provisionedgb",
    "provisionedstorage",
    "totaldisk",
    "totaldiskgb",
    "totalstorage",
    "capacitygb",
    "diskmb",
    "diskmib",
    "disksizemb",
    "disksizemib",
    "storagemb",
    "storagemib",
    "provisionedmb",
    "provisionedmib",
    "capacitymb",
    "capacitymib",
  ],
  "VM Name": [
    "vmname",
    // "vm" is RVTools' name for the guest. Without it a vInfo sheet matched only
    // "Host" (the ESXi box), so every guest took its hypervisor's name. With both
    // present the match is ambiguous and the file stops to ask, unless a preset settles it.
    "vm",
    "servername",
    "hostname",
    "host",
    "name",
    "server",
    "machinename",
    "computername",
    "instancename",
  ],
  // Optional grouping column — VMs sharing an app can inherit a workload from
  // the app→workload map. Unusual headers (Business Unit, Portfolio, …) won't
  // auto-match, but can be mapped to "App Name" by hand in the mapping panel.
  "App Name": [
    "appname",
    "application",
    "applicationname",
    "app",
    "appid",
    "service",
    "servicename",
  ],
  // Qualified forms only: a bare "Architecture" often names an application's design.
  "CPU Architecture": ["cpuarch", "processorarchitecture"],
  // Deliberately narrow: a bare "Size"/"Type"/"SKU" means too many things in an
  // inventory export to claim as the current instance; map those by hand.
  "Current Instance Type": [
    "currentinstancetype",
    "currentinstance",
    "currentsize",
    "currenttype",
    "currentvmsize",
    "instancetype",
    "vmsize",
    "machinetype",
    "existinginstancetype",
    "sourceinstancetype",
  ],
  ...Object.fromEntries(
    Providers.all().map((p) => [p.regionColumn, p.regionSynonyms]),
  ),
};

// Matched on the header itself only, never a near spelling: exports from other tools
// use similar names for something else.
const EXACT_HEADER_CANONICALS = new Set([
  COLUMN_MAPPINGS.resourceType,
  COLUMN_MAPPINGS.dbEngine,
  COLUMN_MAPPINGS.dbEdition,
  COLUMN_MAPPINGS.highAvailability,
]);

// The fields eligible for auto-matching and the mapping panel. Uploaded
// columns outside this list (ENV, OS, Workload, Compliance, Min Gen,
// Exclude, anything custom) always pass through literally.
const MAPPABLE_CANONICALS = Object.values(COLUMN_MAPPINGS);
const REQUIRED_CANONICALS = [COLUMN_MAPPINGS.cpu, COLUMN_MAPPINGS.memory];

// Optional mappable canonical grouping VMs by application; never required,
// synonyms auto-match. When present, VMs inherit a workload from the app→workload
// map (resolveRowWorkload in the factory). Workload precedence: row's Workload
// cell > app→workload map > page default > built-in "General".
const APP_NAME_CANONICAL = COLUMN_MAPPINGS.appName;

// Workload vocabulary offered in the app→workload panel (matches the sample
// CSV's Workload values and the rule engine's WORKLOAD_FAMILIES keys).
const APP_WORKLOAD_OPTIONS = [
  "General",
  "Database",
  "Web Server",
  "Cache",
  "ML/AI",
  "Batch",
  "HPC",
  "SAP",
];

// A canonical-set filter shared by Region and Min Gen below: both are
// per-provider columns (AWS Region / AWS Min Gen, etc.), so a page only
// offers a mapping row for its OWN provider(s)' column — no Azure/GCP Region
// row on the AWS page, etc. Columns of other providers pass through
// untouched, just never shown here.
function keepOnlyThisPagesProviderColumns(getColumnForProvider) {
  const allCols = new Set(Providers.ids().map(getColumnForProvider));
  const pageCols = new Set(getPageProviders().map(getColumnForProvider));
  return (c) => !allCols.has(c) || pageCols.has(c);
}

// The canonicals relevant on the current page: all provider-agnostic fields
// plus only the Region/Min Gen columns of providers this page loads.
function pageCanonicals() {
  const keepRegion = keepOnlyThisPagesProviderColumns((p) =>
    InstanceSelectorFactory.getProviderRegionColumn(p),
  );
  const keepMinGen = keepOnlyThisPagesProviderColumns((p) =>
    InstanceSelectorFactory.getProviderMinGenColumn(p),
  );
  return MAPPABLE_CANONICALS.filter((c) => keepRegion(c) && keepMinGen(c));
}

// ─── Data readiness + queue-and-auto-start ────────────────────────────────────
// Each provider manifest (js/{p}/{p}-data.js) sets window.{PROVIDER}_DATA_READY
// = true last. READY = region key list known; instance data is lazy-loaded per
// region on demand (base-instance-selector _injectRegionScript). A Generate click
// before the manifest loads is queued and auto-run once data is ready.

/** @type {Record<string, string>} */
const DATA_READY_FLAGS = Object.fromEntries(
  Providers.ids().map((id) => [id, `${Providers.prefix(id)}_DATA_READY`]),
);
let _generateQueued = false;
const DATA_POLL_MS = 500;
const DATA_LOAD_GIVE_UP_TICKS = 60; // 30 seconds

// Cached pre-warmed selector instances — shared with instance-selector-factory.js via window
window._prewarmedSelectors = window._prewarmedSelectors || {};

function getPageProviders() {
  const scripts = Array.from(
    /** @type {NodeListOf<HTMLScriptElement>} */ (
      document.querySelectorAll("script[src]")
    ),
  ).map((s) => s.src);
  return Object.keys(DATA_READY_FLAGS).filter((p) =>
    scripts.some((s) => s.includes(`${p}-data.js`)),
  );
}

function allDataReady(providers = getPageProviders()) {
  return providers.every((p) => window[DATA_READY_FLAGS[p]] === true);
}

// A single persistent status pill for "region data still loading", dismissed by
// code (hideDataToast) — deliberately NOT the transient toast stack below, which
// stacks and expires by timer/user.
function showDataToast(msg) {
  let toast = /** @type {HTMLElement | null} */ (
    document.getElementById("dataToast")
  );
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "dataToast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.style.cssText = [
      "position:fixed",
      "bottom:24px",
      "left:50%",
      "transform:translateX(-50%)",
      "background:#1e293b",
      "color:#fff",
      "padding:10px 20px",
      "border-radius:8px",
      "font-size:0.88rem",
      "font-weight:500",
      "z-index:9999",
      "box-shadow:0 4px 12px rgba(0,0,0,0.3)",
      "transition:opacity 0.4s",
    ].join(";");
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.opacity = "1";
}

function hideDataToast() {
  const toast = document.getElementById("dataToast");
  if (toast) {
    toast.style.opacity = "0";
    setTimeout(() => toast.remove(), 400);
  }
}

// ─── Toasts ───────────────────────────────────────────────────────────────────
// Replaces window.alert: alert() is unstyled, ignores the theme, blocks the page.
// Rendered as innerHTML into #toastStack, an aria-live region so a screen reader
// announces each message.

const TOAST_TONES = {
  info: { icon: "ℹ️", color: "var(--primary)" },
  success: { icon: "✓", color: "var(--good-strong)" },
  warning: { icon: "⚠", color: "var(--amber-strong)" },
  error: { icon: "✗", color: "var(--red-strong)" },
};

const _toasts = [];
let _toastSeq = 0;

function renderToasts() {
  const stack = document.getElementById("toastStack");
  if (!stack) return;

  if (!_toasts.length) {
    stack.innerHTML = "";
    stack.classList.add("hidden");
    return;
  }

  stack.innerHTML = _toasts
    .map((toast) => {
      const tone = TOAST_TONES[toast.type] || TOAST_TONES.info;
      return `
        <div${dataStyleAttr({ display: "flex", "align-items": "flex-start", gap: "10px", padding: "12px 14px", background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border-soft)", "border-left": `4px solid ${tone.color}`, "border-radius": "8px", "box-shadow": "0 4px 14px rgba(0,0,0,0.18)", "font-size": "0.9rem", "line-height": "1.4" })}>
          <span aria-hidden="true">${tone.icon}</span>
          <span class="inl-7623f055">${escapeHtml(toast.message)}</span>
          <button class="inl-dec8f300" type="button"${actionAttrs("click", "dismissToast", [toast.id])} aria-label="Dismiss notification">×</button>
        </div>`;
    })
    .join("");
  stack.classList.remove("hidden");
}

// type: info | success | warning | error. duration 0 keeps it until dismissed.
function showToast(message, type = "info", duration = 6000) {
  const id = ++_toastSeq;
  _toasts.push({ id, message: String(message), type });
  renderToasts();
  if (duration > 0) {
    setTimeout(() => dismissToast(id), duration);
  }
  return id;
}

function dismissToast(id) {
  const index = _toasts.findIndex((t) => t.id === Number(id));
  if (index === -1) return;
  _toasts.splice(index, 1);
  renderToasts();
}
window.dismissToast = dismissToast;

let _watcherStarted = false;
let _preWarmStarted = false;

// Caches a selector instance per provider once its manifest is ready.
// Region data is no longer preloaded here — it is lazy-loaded on demand;
// prefetchCsvRegions() warms the regions an uploaded CSV actually uses.
function preWarmSelectors() {
  for (const provider of getPageProviders()) {
    if (!window[DATA_READY_FLAGS[provider]]) continue;
    if (window._prewarmedSelectors[provider]) continue;
    try {
      window._prewarmedSelectors[provider] =
        InstanceSelectorFactory.createSelector(provider);
    } catch (e) {
      console.warn(`[PreWarm] ${provider} failed:`, e);
    }
  }
}

// Fire-and-forget prefetch of the CSV's region files so data is usually parsed
// before Generate. Correctness never depends on it — loadRegionData lazy-loads
// any missing region. Skips regions validateCsvRegions() marked unknown.
function prefetchCsvRegions() {
  if (!csvData || !csvData.length) return;
  for (const provider of getPageProviders()) {
    if (window[DATA_READY_FLAGS[provider]] !== true) continue;
    try {
      const selector =
        window._prewarmedSelectors[provider] ||
        InstanceSelectorFactory.createSelector(provider);
      window._prewarmedSelectors[provider] = selector;
      const regionColumn =
        InstanceSelectorFactory.getProviderRegionColumn(provider);
      const regions = selector.extractUniqueRegions(csvData, regionColumn);
      const validation =
        window._regionValidation && window._regionValidation[provider];
      const toLoad = [...regions].filter(
        (r) => !validation || validation[r]?.status !== "unknown",
      );
      if (toLoad.length) {
        selector.loadInstanceData(toLoad).catch((e) => {
          console.warn(`[Prefetch] ${provider} failed:`, e);
        });
      }
    } catch (e) {
      console.warn(`[Prefetch] ${provider} failed:`, e);
    }
  }
}

// ─── Region validation (shown after CSV upload) ───────────────────────────────
// Resolves one raw CSV region string against a provider's manifest key list.
// exact  → provider-normalized key is in the manifest
// fuzzy  → unique manifest key found via _resolveManifestKey (e.g. AZ suffix)
// unknown→ no safe match; generation will fall back to built-in sample data
function resolveRegion(provider, raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { status: "unknown", key: null };
  try {
    const selector =
      window._prewarmedSelectors[provider] ||
      InstanceSelectorFactory.createSelector(provider);
    window._prewarmedSelectors[provider] = selector;
    const normalized = selector.normalizeRegionForJS(trimmed);

    const keys = window[`${provider.toUpperCase()}_REGION_KEYS`];
    if (!Array.isArray(keys)) {
      // Monolithic (pre-split) data file: no manifest, so validate against the
      // region globals already parsed onto window (avoids false-flagging during
      // a data-update window).
      return window[normalized]
        ? { status: "exact", key: normalized }
        : { status: "unknown", key: null };
    }

    if (keys.includes(normalized)) return { status: "exact", key: normalized };
    const resolved = selector.resolveManifestKey(normalized);
    return resolved
      ? { status: "fuzzy", key: resolved }
      : { status: "unknown", key: null };
  } catch {
    return { status: "unknown", key: null };
  }
}

// A manifest's region key as the user would write it.
function formatRegionKey(provider, key) {
  return Providers.find(provider).regionName(key);
}

// Validates every region string in the uploaded CSV against ALL page
// providers (multicloud checkboxes can change after upload) and renders the
// chip panel. Result is kept on window._regionValidation for later steps.
function validateCsvRegions() {
  const section = document.getElementById("regionValidationSection");
  window._regionValidation = null;
  if (!csvData || !csvData.length) {
    if (section) section.classList.add("hidden");
    return;
  }

  const validation = {};
  let hasAny = false;
  for (const provider of getPageProviders()) {
    if (window[DATA_READY_FLAGS[provider]] !== true) continue;
    const regionColumn =
      InstanceSelectorFactory.getProviderRegionColumn(provider);
    if (!columnHeaders.includes(regionColumn)) continue;
    const regions = new Set();
    csvData.forEach((row) => {
      const r = (row[regionColumn] || "").trim();
      if (r) regions.add(r);
    });
    if (!regions.size) continue;
    // Null-prototype accumulator: CSV region names are keys, so a cell
    // normalizing to "__proto__" would otherwise hit the prototype setter and
    // drop the region. Matches the repo's untrusted-key stance (safeMapGet /
    // RESERVED_PRESET_NAMES).
    validation[provider] = Object.create(null);
    for (const raw of regions) {
      validation[provider][raw] = resolveRegion(provider, raw);
    }
    hasAny = true;
  }

  window._regionValidation = hasAny ? validation : null;
  renderRegionValidation(validation, section);
}

function renderRegionValidation(validation, section) {
  if (!section) return;
  const providers = Object.keys(validation);
  if (!providers.length) {
    section.classList.add("hidden");
    return;
  }

  const CHIP_STYLES = {
    exact: { background: "var(--success-bg)", color: "var(--success-text)" },
    fuzzy: { background: "var(--warning-bg)", color: "var(--warning-text)" },
    unknown: { background: "var(--danger-bg)", color: "var(--danger-text)" },
  };
  const chipBase = {
    display: "inline-block",
    padding: "2px 10px",
    margin: "2px 6px 2px 0",
    "border-radius": "12px",
    "font-size": "12px",
    "font-weight": "500",
  };

  let unknownCount = 0;
  const rows = providers
    .map((provider) => {
      const chips = Object.entries(validation[provider])
        .map(([raw, res]) => {
          let label;
          if (res.status === "exact") {
            label = `${escapeHtml(raw)} ✓`;
          } else if (res.status === "fuzzy") {
            label = `${escapeHtml(raw)} → ${escapeHtml(formatRegionKey(provider, res.key))}`;
          } else {
            unknownCount++;
            label = `${escapeHtml(raw)} ✗`;
          }
          return `<span${dataStyleAttr({ ...chipBase, ...CHIP_STYLES[res.status] })} title="${
            res.status === "unknown"
              ? "Region not recognized — rows using it will get sample data"
              : res.status === "fuzzy"
                ? "Resolved to the closest matching region"
                : "Region recognized"
          }">${label}</span>`;
        })
        .join("");
      return `<p class="inl-eb1458a5"><strong>${Providers.label(provider)}:</strong> ${chips}</p>`;
    })
    .join("");

  const warning = unknownCount
    ? `<p class="inl-cd48d0ef">${unknownCount} region name(s) not recognized — rows using them will get built-in sample data, not real instance data.</p>`
    : "";

  section.innerHTML = `
    <div class="stats-info">
      <p><strong>Region Check:</strong></p>
      ${rows}
      ${warning}
    </div>
  `;
  section.classList.remove("hidden");
}

function startPreWarm() {
  if (_preWarmStarted) return;
  _preWarmStarted = true;
  preWarmSelectors(); // fire-and-forget
}

// Watches for all provider data files to finish loading, then auto-fires any
// queued generate request. Only one watcher ever runs at a time.
function watchForDataThenRun(providers = getPageProviders()) {
  if (_watcherStarted) return;
  _watcherStarted = true;

  function onDataReady() {
    _watcherStarted = false;
    hideDataToast();
    startPreWarm();
    // Covers a CSV uploaded before the manifests finished loading
    validateCsvRegions();
    prefetchCsvRegions();
    if (_generateQueued) {
      _generateQueued = false;
      generateRecommendations();
    }
  }

  if (allDataReady(providers)) {
    onDataReady();
    return;
  }

  // Without a limit a manifest that never loads (a failed script, an offline first
  // visit) leaves "still loading" on screen forever and the queued run never
  // starts, with nothing to say why.
  let ticks = 0;
  const timer = setInterval(() => {
    if (!allDataReady(providers)) {
      if (++ticks < DATA_LOAD_GIVE_UP_TICKS) return;
      clearInterval(timer);
      _watcherStarted = false;
      _generateQueued = false;
      hideDataToast();
      showToast(
        "The instance data did not finish loading. Reload the page to try again.",
        "error",
        0,
      );
      return;
    }
    clearInterval(timer);
    onDataReady();
  }, DATA_POLL_MS);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Data-driven styles (a computed width or colour) are set through the CSS object model by
// page-actions.js, because a style attribute in inserted markup is blocked by the CSP.
function dataStyleAttr(decls) {
  return ' data-style="' + escapeHtml(JSON.stringify(decls)) + '"';
}

// Clamped so a printed share never contradicts its counts: no 100% with a remainder, no 0% with a member.
function _matchRatePct(matched, total) {
  if (!total) return 0;
  let pct = Math.round((matched / total) * 100);
  if (pct === 100 && matched < total) pct = 99;
  if (pct === 0 && matched > 0) pct = 1;
  return pct;
}

// Part-to-whole donut for a {key: count} map, shared by the results charts and App Portfolio; keys may be file text, so every one is escaped.
function pfDoughnut(counts, colorFn, opts) {
  opts = opts || {};
  const entries = Object.entries(counts).filter(([, n]) => n > 0);
  if (!opts.keepOrder) entries.sort((a, b) => b[1] - a[1]);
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

  // A floor keeps a one-in-hundreds slice visible; when floors add up to more than
  // the ring holds, every arc gives way so none wraps onto another.
  const floored = entries.map(([, n]) =>
    Math.max((n / total) * circ - gap, 1.5),
  );
  const fit = Math.min(
    1,
    (circ - gap * entries.length) / floored.reduce((s, l) => s + l, 0),
  );
  let offset = 0;
  const arcs = entries
    .map(([k], i) => {
      const len = floored[i] * fit;
      // Per-circle rotate(-90) starts each arc at 12 o'clock and keeps the
      // centre text upright (no counter-rotation needed).
      const arc = `<circle cx="${c}" cy="${c}" r="${r}" fill="none"${dataStyleAttr({ stroke: colorFn(k) })} stroke-width="${sw}" stroke-linecap="butt" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${c} ${c})"></circle>`;
      offset += len + gap;
      return arc;
    })
    .join("");

  const legend = entries
    .map(
      ([k, n]) =>
        `<span class="pf-legend-item"><span class="pf-swatch" ${dataStyleAttr({ background: colorFn(k) })}></span>${escapeHtml(k)} <b>${n}</b> <span class="pf-muted">${_matchRatePct(n, total)}%</span></span>`,
    )
    .join("");

  const aria =
    opts.ariaLabel ||
    `${opts.centerLabel || "Total"} ${total}: ` +
      entries
        .map(([k, n]) => `${k} ${n} (${_matchRatePct(n, total)}%)`)
        .join(", ");

  // A table cell takes the ring small, without the total in its hole.
  const mini = opts.mini ? " pf-mini" : "";
  return `<figure class="pf-doughnut-fig${mini}" role="img" aria-label="${escapeHtml(aria)}">
    <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="pf-doughnut" aria-hidden="true" focusable="false">
      ${arcs}
      <text class="inl-56fcee84" x="${c}" y="${c - 3}" text-anchor="middle">${total}</text>
      <text class="inl-088f15fb" x="${c}" y="${c + 16}" text-anchor="middle">${escapeHtml(opts.centerLabel || "")}</text>
    </svg>
    <figcaption class="pf-legend pf-doughnut-legend">${legend}</figcaption>
  </figure>`;
}

function actionAttrs(type, fn, args, opts) {
  var o = opts || {};
  var list = (args || []).slice();
  if (o.self) list.unshift({ $: "this" });
  var t = "-" + type;
  var out = " data-on" + t + '="' + escapeHtml(fn) + '"';
  if (list.length)
    out += " data-args" + t + '="' + escapeHtml(JSON.stringify(list)) + '"';
  if (o.then) out += " data-then" + t + '="' + escapeHtml(o.then) + '"';
  if (o.stop) out += " data-stop" + t;
  if (o.prevent) out += " data-prevent" + t;
  if (o.keys)
    out += " data-keys" + t + '="' + escapeHtml(JSON.stringify(o.keys)) + '"';
  return out;
}

// ─── Export filenames ─────────────────────────────────────────────────────────
// Downloads named `<base>_<YYYY-MM-DD>.<ext>` (LOCAL date, so an evening export in
// a UTC+ zone isn't labelled tomorrow) so a folder sorts/dedupes. Sample
// templates are inputs and keep fixed names.
function exportDateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function exportFilename(base, extension) {
  return `${base}_${exportDateStamp()}.${extension}`;
}

// Shared CSV cell escaping (quotes + formula-injection hardening). One guard for
// the preview, result/no-match downloads, and scenario export so they can't drift.
// A plain negative number opens with the "-" the guard watches for but can't be a
// formula, and prefixing it makes Excel import it as TEXT (breaking sums). Every
// input column is spread into each result row, so a user's negative column reaches
// the file. Exempt only a complete numeric literal: "-1+1", "-cmd", "-1e5", bare
// "-" stay hardened.
const CSV_FORMULA_START = /^[=+\-@|\t\r]/;
const CSV_PLAIN_NUMBER = /^-\d+(\.\d+)?$/;
// The one formula guard every export path uses (CSV, clipboard, AWS bulk template):
// a cell a spreadsheet would execute is prefixed with an apostrophe. Quoting and
// separators are each path's own concern; the decision lives only here.
function guardFormula(val) {
  const s = String(val == null ? "" : val);
  return CSV_FORMULA_START.test(s) && !CSV_PLAIN_NUMBER.test(s) ? `'${s}` : s;
}

function escapeCsvCell(val) {
  const safe = guardFormula(val);
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// Byte-order mark. Excel assumes the local ANSI codepage without one, so "München"
// or "日本" opens as mojibake — the top CSV-export complaint. Other tools ignore it.
const UTF8_BOM = "﻿";

// The one place a CSV becomes a download, so exports can't drift on encoding or
// object-URL cleanup. bom:false for files a PROGRAM reads (the AWS Pricing
// Calculator's bulk import): a BOM turns the first header into "﻿Service Name".
function downloadCsv(csvContent, filename, { bom = true } = {}) {
  const blob = new Blob([(bom ? UTF8_BOM : "") + csvContent], {
    type: "text/csv;charset=utf-8;",
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.style.display = "none";
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoking synchronously after click() intermittently kills the download in
  // Firefox/WebKit (blob not fully read yet); defer it. One choke point fixes all.
  setTimeout(() => window.URL.revokeObjectURL(url), 0);
}

// The one place a JSON document becomes a download. Same deferred revoke as
// downloadCsv, and no BOM: a program reads this file back.
function downloadJson(text, filename) {
  const blob = new Blob([text], { type: "application/json;charset=utf-8;" });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.style.display = "none";
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => window.URL.revokeObjectURL(url), 0);
}

// ─── Shared result-set primitives ─────────────────────────────────────────────
// Defined here (loaded first) so the stats bar, preview table, CSV/no-match/app
// exports, and the Portfolio page agree on "no match" and which columns are
// recommendations.

// Sentinel values a recommendation cell holds when nothing matched.
const NO_MATCH_VALUES = new Set([
  "No data available",
  "Missing data",
  "Error",
  "No utilization data",
  "Not sized",
]);
function isNoMatchValue(v) {
  return !v || NO_MATCH_VALUES.has(String(v)) || String(v).startsWith("No ");
}

// The recommendation ("instance") columns present in a result set — derived
// from the results so it handles L2L-only, optimized-only, and any provider
// combination.
function getInstanceColumns(results) {
  if (!results || !results.length) return [];
  return Object.keys(results[0]).filter(
    (k) =>
      k.includes("Like-to-Like Instance") || k.includes("Optimized Instance"),
  );
}

// A row is "no match" when it has recommendation columns and EVERY one is a
// no-match placeholder. One definition so the red highlight, no-match filter,
// no-match export, and relax suggestion agree on which rows are unmatched.
function rowIsAllNoMatch(row, instanceCols) {
  return (
    instanceCols.length > 0 && instanceCols.every((c) => isNoMatchValue(row[c]))
  );
}

// How a result set scored, by the SAME predicate as the red highlight / no-match
// view / export: matched = not all-no-match. One definition — "match rate" appears
// in the stats bar and the scenario comparison and must not disagree.
// rate is null when there are no recommendation columns (0% would read as
// "nothing matched").
function matchStats(results) {
  const total = results && results.length ? results.length : 0;
  const cols = getInstanceColumns(results || []);
  if (!total || !cols.length) {
    return { matched: 0, total, rate: null, hasRecommendations: !!cols.length };
  }
  const matched = results.filter((r) => !rowIsAllNoMatch(r, cols)).length;
  return {
    matched,
    total,
    rate: Math.round((matched / total) * 100),
    hasRecommendations: true,
  };
}

// Sorts rows by one column, numerically when both values parse as numbers.
// Mutates and returns `rows` — callers pass a copy when they need one.
function sortResultRows(rows, column, direction) {
  return rows.sort((a, b) => {
    const av = a[column] ?? "";
    const bv = b[column] ?? "";
    const an = parseFloat(av);
    const bn = parseFloat(bv);
    if (!isNaN(an) && !isNaN(bn)) return (an - bn) * direction;
    return String(av).localeCompare(String(bv)) * direction;
  });
}

// Result set in the preview's current SORT order (so a download matches the
// on-screen arrangement) but never narrowed by the search FILTER — a download is
// always the complete set. (The preview count line flags an active filter.)
function resultsInPreviewOrder(results) {
  const state = typeof window !== "undefined" && window._previewState;
  if (!state || state.sortCol === null || !results || !results.length) {
    return results;
  }
  const column = state.displayCols && state.displayCols[state.sortCol];
  if (!column || !(column in results[0])) return results;
  return sortResultRows([...results], column, state.sortDir);
}

// ─── Sizing savings ───────────────────────────────────────────────────────────
// What optimized sizing bought, per provider. Never aggregated across providers:
// the same VM appears once per provider, so a total would count each saving 2-3x.
// Baseline is the like-for-like recommendation when the run produced one (what
// you'd have deployed); on an optimized-only run it's the VM's current size,
// labelled as such.
function computeSizingSavings(results) {
  if (!results || !results.length) return [];
  const keys = Object.keys(results[0]);
  const providers = keys
    .filter((k) => k.endsWith(" Optimized Instance"))
    .map((k) => k.replace(" Optimized Instance", ""));

  const savings = [];
  providers.forEach((provider) => {
    const optInstance = `${provider} Optimized Instance`;
    const optCpu = `${provider} Optimized vCPUs`;
    const optMem = `${provider} Optimized Memory (GiB)`;
    const baseInstance = `${provider} Like-to-Like Instance`;
    const baseCpu = `${provider} Like-to-Like vCPUs`;
    const baseMem = `${provider} Like-to-Like Memory (GiB)`;
    const againstLikeForLike = keys.includes(baseCpu);

    let vcpus = 0;
    let memory = 0;
    // Absolute before/after totals alongside the net delta (a before→after chart
    // needs both endpoints). Summed over the same rows/baseline, so
    // beforeVcpus − afterVcpus === vcpus.
    let beforeVcpus = 0;
    let afterVcpus = 0;
    let beforeMemory = 0;
    let afterMemory = 0;
    let rows = 0;

    results.forEach((row) => {
      // A row that is no machine, such as a database, is not in these totals.
      if (!machineCount(row) || isNoMatchValue(row[optInstance])) return;
      const toCpu = parseFloat(row[optCpu]);
      const toMem = parseFloat(row[optMem]);

      let fromCpu;
      let fromMem;
      if (againstLikeForLike) {
        // Only compare rows the like-for-like pass also matched
        if (isNoMatchValue(row[baseInstance])) return;
        fromCpu = parseFloat(row[baseCpu]);
        fromMem = parseFloat(row[baseMem]);
      } else {
        fromCpu = parseFloat(row[COLUMN_MAPPINGS.cpu]);
        fromMem = parseFloat(row[COLUMN_MAPPINGS.memory]);
      }

      if ([toCpu, toMem, fromCpu, fromMem].some((n) => isNaN(n))) return;
      // A node pool's figures are per node.
      const machines = machineCount(row);
      vcpus += (fromCpu - toCpu) * machines;
      memory += (fromMem - toMem) * machines;
      beforeVcpus += fromCpu * machines;
      afterVcpus += toCpu * machines;
      beforeMemory += fromMem * machines;
      afterMemory += toMem * machines;
      rows++;
    });

    if (rows > 0 && (vcpus !== 0 || memory !== 0)) {
      const round = (n) => Math.round(n * 10) / 10;
      // Round endpoints first, then derive the delta from them — rounding
      // vcpus/memory independently can disagree with beforeX - afterX by 0.1.
      const bv = round(beforeVcpus);
      const av = round(afterVcpus);
      const bm = round(beforeMemory);
      const am = round(afterMemory);
      savings.push({
        provider,
        vcpus: round(bv - av),
        memory: round(bm - am),
        beforeVcpus: bv,
        afterVcpus: av,
        beforeMemory: bm,
        afterMemory: am,
        rows,
        baseline: againstLikeForLike ? "like-for-like" : "current size",
      });
    }
  });

  return savings;
}

// ─── Fit / headroom ───────────────────────────────────────────────────────────
// Spare capacity a like-for-like recommendation leaves over the requested size.
// Fixed vCPU:RAM ratios force extra capacity on one axis when the workload's ratio
// differs; that excess is the headroom, and a large one flags over-provisioning
// (14 vCPU / 8 GB lands on a 32 GB box: 300% memory headroom because nothing
// smaller had the cores).
//
// Only meaningful for like-for-like (requirement = requested CPU/Memory). The
// optimized recommendation is sized against utilization and shown by the vCPU
// diff, not here. Returns null when the numbers aren't both present.
//
// Compared as the ENGINE compares (instance GiB vs requested GB directly, the ~7%
// unit gap below the flag threshold) so the flag never contradicts the match.
function computeFitHeadroom(row, provider) {
  const reqCpu = parseFloat(row[COLUMN_MAPPINGS.cpu]);
  const reqMem = parseFloat(row[COLUMN_MAPPINGS.memory]);
  const instCpu = parseFloat(row[`${provider} Like-to-Like vCPUs`]);
  const instMem = parseFloat(row[`${provider} Like-to-Like Memory (GiB)`]);
  if ([reqCpu, reqMem, instCpu, instMem].some((n) => isNaN(n))) return null;
  if (reqCpu <= 0 || reqMem <= 0) return null;

  const cpu = (instCpu - reqCpu) / reqCpu;
  const mem = (instMem - reqMem) / reqMem;
  // Report the worse (larger) of the two axes as the headroom that flags
  // over-provisioning; the tighter axis is the binding fit.
  const worst = Math.max(cpu, mem);
  return {
    cpu,
    mem,
    worst,
    axis: cpu >= mem ? "vCPU" : "memory",
    reqCpu,
    reqMem,
    instCpu,
    instMem,
  };
}

// Workload shape — memory-per-vCPU ratio of the SOURCE VM, bucketed the way the
// instance families are, so a recommendation can say WHY a family fits: high RAM
// per core → memory-optimized (r/E/M), lean RAM → compute-optimized (c/F/C2), rest
// general. Provider-agnostic (reads only CPU Count / Memory (GB)) so the Portfolio
// shape rollup classifies the same rows from the same numbers. Returns null when
// either figure is missing/non-positive.
//
// Inclusive boundaries pinned by the suite: <=2.5 GB/vCPU compute, >=6 memory,
// bracketing the ~4 GB/vCPU general band.
const WORKLOAD_SHAPE_COMPUTE_MAX = 2.5;
const WORKLOAD_SHAPE_MEMORY_MIN = 6;
function classifyWorkloadShape(cpu, mem) {
  // Strict conversion, not parseFloat: parseFloat("4junk")===4 and
  // parseFloat("Infinity")===Infinity both pass a bare isNaN. Number() rejects
  // trailing garbage, Number.isFinite rejects Infinity.
  const c = Number(cpu);
  const m = Number(mem);
  if (!Number.isFinite(c) || !Number.isFinite(m) || c <= 0 || m <= 0)
    return null;
  const ratio = m / c;
  const shape =
    ratio <= WORKLOAD_SHAPE_COMPUTE_MAX
      ? "compute"
      : ratio >= WORKLOAD_SHAPE_MEMORY_MIN
        ? "memory"
        : "general";
  return { shape, ratio };
}

// Scale-out advisory. A VM idle at its median that still spikes near saturation is a
// horizontal-scaling candidate: a smaller base instance behind a load balancer, not a
// permanently larger box. Needs two points of the distribution (the median and the
// peak), so a row without both is NOT evaluated, which is different from "not a
// candidate". Documented defaults, not tuned constants.
const SCALE_OUT_IDLE_P50_MAX = 20;
const SCALE_OUT_PEAK_MIN = 80;
const SCALE_OUT_DIMENSIONS = [
  {
    label: "CPU",
    p50: COLUMN_MAPPINGS.cpuUtilizationP50,
    peak: COLUMN_MAPPINGS.cpuUtilizationPeak,
  },
  {
    label: "Memory",
    p50: COLUMN_MAPPINGS.memoryUtilizationP50,
    peak: COLUMN_MAPPINGS.memoryUtilizationPeak,
  },
];
// Returns { evaluated, candidate, reasons }. A reading is a number above 0 and at
// most 100, read from the row's own columns only. The advisory is guidance with its
// reasoning, never an action: it names no autoscaling group because the tool sizes
// instances and configures nothing.
function classifyScaleOut(row) {
  if (!isComputeRow(row)) {
    return { candidate: false, evaluated: false, reasons: [] };
  }
  const reasons = [];
  let evaluated = false;
  const reading = (col) => {
    if (!row || !Object.prototype.hasOwnProperty.call(row, col)) return 0;
    // parseFloat, like the sizing resolver, so a cell such as "85%" is the same reading to both.
    const n = parseFloat(row[col]);
    return Number.isFinite(n) && n > 0 && n <= 100 ? n : 0;
  };
  for (const dim of SCALE_OUT_DIMENSIONS) {
    const p50 = reading(dim.p50);
    const peak = reading(dim.peak);
    if (!p50 || !peak) continue;
    evaluated = true;
    if (p50 <= SCALE_OUT_IDLE_P50_MAX && peak >= SCALE_OUT_PEAK_MIN) {
      reasons.push(`${dim.label}: low p50 (${p50}%), high Peak (${peak}%)`);
    }
  }
  return { evaluated, candidate: reasons.length > 0, reasons };
}

// ─── Nearest-miss "relax" suggestion ──────────────────────────────────────────
// The engine records per unmatched row which soft-filter group blocked the
// otherwise-fitting instance ("Nearest Miss"). This picks the ONE filter that,
// switched off, rescues the most rows. Each label maps to its checkbox + panel
// toggle (both in form-controls.js).
const RELAX_CONTROLS = {
  "current-generation only": {
    id: "currentGenerationOnly",
    toggle: "toggleCurrentGenerationFilter",
  },
  "instance-family name": {
    id: "restrictInstanceFamilyNames",
    toggle: "toggleInstanceFamilyNameFilter",
  },
  "processor manufacturer": {
    id: "restrictProcessorManufacturers",
    toggle: "toggleProcessorManufacturerFilter",
  },
  "instance family/series": {
    id: "restrictMainFamilies",
    toggle: "toggleMainFamiliesFilter",
  },
  "exclude types": { id: "excludeTypes", toggle: "toggleExcludeTypes" },
};

// The label is text parsed from a result cell, and an input column can carry a
// cell like it through to the results, so an inherited name must not match.
const hasRelaxControl = (label) =>
  Object.prototype.hasOwnProperty.call(RELAX_CONTROLS, label);

// "m7i.large (2 vCPU / 8 GB) — relax: current-generation only, exclude types"
// → ["current-generation only", "exclude types"]. The format is ours (see
// formatNearestMiss in instance-selector-factory.js), so parsing it back is safe.
function parseRelaxLabels(cell) {
  const parts = String(cell || "").split(" — relax: ");
  if (parts.length < 2) return [];
  return parts[1]
    .split(", ")
    .map((s) => s.trim())
    .filter(Boolean);
}

// The single filter change rescuing the most fully-unmatched rows, or null.
// A row counts toward a label only when SOME provider's miss is blocked by that
// label ALONE — relaxing one of two blockers wouldn't rescue it.
function computeRelaxSuggestion(results) {
  if (!results || !results.length) return null;
  const instanceCols = getInstanceColumns(results);
  const missCols = Object.keys(results[0]).filter((k) =>
    k.includes("Nearest Miss"),
  );
  if (!instanceCols.length || !missCols.length) return null;

  const unmatched = results.filter((row) => rowIsAllNoMatch(row, instanceCols));
  if (!unmatched.length) return null;

  const rescues = new Map();
  unmatched.forEach((row) => {
    const rescuers = new Set();
    missCols.forEach((col) => {
      const labels = parseRelaxLabels(row[col]);
      if (labels.length === 1) rescuers.add(labels[0]);
    });
    rescuers.forEach((label) =>
      rescues.set(label, (rescues.get(label) || 0) + 1),
    );
  });

  /** @type {{ label: string, count: number } | null} */
  let best = null;
  for (const [label, count] of rescues) {
    if (hasRelaxControl(label) && (!best || count > best.count)) {
      best = { label, count };
    }
  }
  if (!best) return null;

  return {
    label: best.label,
    rescues: best.count,
    unmatched: unmatched.length,
    control: RELAX_CONTROLS[best.label],
  };
}

// localStorage key for the App Portfolio handoff copy (written by
// downloads.js#openAppPortfolio, read by portfolio.js).
const PORTFOLIO_STORAGE_KEY = STORAGE_KEYS.portfolioData;

// ─── Price date ───────────────────────────────────────────────────────────────
// A specs-only refresh advances the data date and keeps the prices. "" while the
// two agree, so the price date is mentioned only when it says something new.
function priceDateLabel() {
  const loaded = Providers.all()
    .map((p) => [
      p.label,
      Providers.data(p.id, "DATA_DATE"),
      Providers.data(p.id, "PRICE_DATE"),
    ])
    .filter(([, data]) => data);
  if (loaded.every(([, data, price]) => !price || price === data)) return "";
  const dates = loaded.map(([name, data, price]) => [name, price || data]);
  return new Set(dates.map(([, date]) => date)).size === 1
    ? dates[0][1]
    : dates.map(([name, date]) => `${name} ${date}`).join(" · ");
}

// Read from the rows, not the results array: the App Portfolio's stored copy drops
// array properties. The factory ends "Sized On" with the mark.
const POLICY_NOT_USED_MARK = "saved policy not used in full";
const POLICY_NOT_USED_TEXT =
  "The saved sizing policy could not be used in full for this run, so shipped defaults stood in for part of it.";

function ranWithoutSavedPolicy(results) {
  return (results || []).some((row) =>
    String(row?.["Sized On"] || "").endsWith(POLICY_NOT_USED_MARK),
  );
}
