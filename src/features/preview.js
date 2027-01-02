// Results preview: stats bar, sortable/searchable preview table, and
// download button arrangement.

// ─── Generation stats bar ─────────────────────────────────────────────────────
// isNoMatchValue / getInstanceColumns (app-core.js) and escapeCsvCell (app-core.js,
// with downloadCsv/exportFilename) are shared so the stats bar, exports, and the
// Portfolio page use one definition and quote/formula-harden cells identically.

// The fit/headroom flag trailing a like-for-like instance name: spare capacity the
// match leaves over the requested size (computeFitHeadroom). Display-only — never
// reaches a download, so the CSV schema/goldens are untouched. Shown only for a
// like-for-like cell, and only once worst-axis headroom is worth flagging: below
// 25% is a tight fit and stays unmarked (also hides the ~7% GiB-vs-GB rounding).
// 100%+ (≥2× the requirement on some axis) is drawn stronger.
const FIT_FLAG_MIN = 0.25;
const FIT_FLAG_STRONG = 1.0;
function _fitBadgeHtml(row, col) {
  // One anchored mechanism: the flag is for a like-for-like Instance column whose
  // provider is exactly the prefix. An Optimized column never matches (its
  // rightsizing is the vCPU diff), and the provider can't be mis-derived.
  const m = /^(.*) Like-to-Like Instance$/.exec(col);
  if (!m) return "";
  if (typeof computeFitHeadroom !== "function") return "";
  const provider = m[1];
  const h = computeFitHeadroom(row, provider);
  if (!h || h.worst < FIT_FLAG_MIN) return "";

  const pct = Math.round(h.worst * 100);
  const strong = h.worst >= FIT_FLAG_STRONG;
  const color = strong ? "var(--amber-deep)" : "var(--amber-strong)";
  const weight = strong ? { "font-weight": "700" } : {};
  const provided = h.axis === "vCPU" ? `${h.instCpu} vCPU` : `${h.instMem} GiB`;
  const required = h.axis === "vCPU" ? `${h.reqCpu} vCPU` : `${h.reqMem} GB`;
  const label = `Over-provisioned: provides ${provided} against ${required} required — ${pct}% ${h.axis} headroom`;
  return ` <span title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${dataStyleAttr({ "font-size": "0.78em", color: color, ...weight, "white-space": "nowrap" })}>▲${pct}%</span>`;
}

// The right-sizing verdict trailing an OPTIMIZED instance name: did the
// utilization-based pick shrink, grow, or match the size the VM runs on today?
// Display-only, never reaches a download. Shown ONLY on an Optimized cell (the
// like-for-like pick is sized to MEET the requirement, so its over-provisioning is
// the fit flag's job). Silent on "same size" — only an actual resize is marked.
// vCPU is the headline axis and decides whenever it differs; memory breaks the tie
// with a 10% tolerance, which also absorbs the ~7% GiB-vs-GB rounding.
const RIGHTSIZE_MEM_TOLERANCE = 0.1;
// What an Optimized pick does to the size the machine runs on today. Null when either
// size is unknown; `down` is null for the same size.
function _sizeVerdict(row, provider) {
  // Strict conversion + finite-and-positive on ALL four capacities, not just the
  // source: a bare isNaN would wave through 0/negative/Infinity, so a recommended
  // 0 vCPU would render as "Downsized". A verdict only makes sense between two real
  // sizes.
  const srcCpu = Number(row[COLUMN_MAPPINGS.cpu]);
  const srcMem = Number(row[COLUMN_MAPPINGS.memory]);
  const recCpu = Number(row[`${provider} Optimized vCPUs`]);
  const recMem = Number(row[`${provider} Optimized Memory (GiB)`]);
  if (
    ![srcCpu, srcMem, recCpu, recMem].every((n) => Number.isFinite(n) && n > 0)
  )
    return null;

  // vCPU first; memory only breaks a vCPU tie, and only past the tolerance.
  let down;
  if (recCpu !== srcCpu) down = recCpu < srcCpu;
  else if (recMem < srcMem * (1 - RIGHTSIZE_MEM_TOLERANCE)) down = true;
  else if (recMem > srcMem * (1 + RIGHTSIZE_MEM_TOLERANCE)) down = false;
  else down = null; // same size
  return { down, srcCpu, srcMem, recCpu, recMem };
}

function _rightsizeVerdictHtml(row, col) {
  const m = /^(.*) Optimized Instance$/.exec(col);
  if (!m) return "";
  const v = _sizeVerdict(row, m[1]);
  if (!v || v.down === null) return "";
  const { down, srcCpu, srcMem, recCpu, recMem } = v;

  const color = down ? "var(--good-strong)" : "var(--amber-strong)";
  const arrow = down ? "▼" : "▲";
  const word = down ? "Downsized" : "Upsized";
  const label = `${word}: optimized to ${recCpu} vCPU / ${recMem} GiB from the provisioned ${srcCpu} vCPU / ${srcMem} GB`;
  return ` <span title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${dataStyleAttr({ "font-size": "0.78em", color: color, "font-weight": "600", "white-space": "nowrap" })}>${arrow} ${word}</span>`;
}

// The workload-shape flag trailing the provisioned Memory (GB) cell: RAM per vCPU,
// bucketed into compute/general/memory (classifyWorkloadShape). Explains WHY a
// skewed row lands on a c- or r-family — the ratio the engine's family preference
// acts on, made visible. Display-only. Silent on the general band (a badge on most
// rows is noise, and "general" explains nothing), so only the two skewed shapes are
// marked. Colours are the contrast-checked CPU/memory label tokens (indigo/teal), a
// neutral classification, never the verdict's good/amber meaning.
function _workloadShapeHtml(row) {
  if (typeof classifyWorkloadShape !== "function") return "";
  if (!machineCount(row)) return "";
  const s = classifyWorkloadShape(
    row[COLUMN_MAPPINGS.cpu],
    row[COLUMN_MAPPINGS.memory],
  );
  if (!s || s.shape === "general") return "";

  const memory = s.shape === "memory";
  const color = memory ? "var(--util-label-mem)" : "var(--util-label-cpu)";
  const word = memory ? "Memory-optimized" : "Compute-optimized";
  const perCpu = Math.round(s.ratio * 10) / 10;
  const label = `${word} shape: ${perCpu} GB RAM per vCPU — steers this row toward a ${memory ? "memory" : "compute"}-optimized family`;
  return ` <span title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${dataStyleAttr({ "font-size": "0.78em", color: color, "font-weight": "600", "white-space": "nowrap" })}>${word}</span>`;
}

// The stats bar describes the whole result set, so it doesn't change on filter or
// re-sort — but it was rebuilt on every keystroke/sort click, rescanning every row.
// Cached against the results array itself (replaced, never mutated, per run), so a
// new run always recomputes.
let _statsCache = { results: null, html: "" };

function _buildStatsHtml(results) {
  if (_statsCache.results === results) return _statsCache.html;

  const allKeys = Object.keys(results[0] || {});

  // The SAME predicate as the red highlight / no-match view / export. The stats
  // bar used to re-derive it inline and disagreed in one case: with no
  // recommendation columns, `some(...)` over an empty list is false, so every row
  // counted "no match" while the no-match view kept none — a contradiction.
  const stats = matchStats(results);
  const hasRecommendations = stats.hasRecommendations;
  const matchedRows = stats.matched;
  const rulesCounts = {};

  results.forEach((row) => {
    allKeys
      .filter((k) => k.includes("Rules Applied"))
      .forEach((rc) => {
        String(row[rc] || "")
          .split("|")
          .map((r) => r.trim())
          .filter(Boolean)
          .forEach((rule) => {
            const id =
              rule.match(/^([0-9]+[a-z]+|OS|MinGen|Workload|⚠)/i)?.[1] ||
              rule.substring(0, 6);
            rulesCounts[id] = (rulesCounts[id] || 0) + 1;
          });
      });
  });

  const noMatchRows = hasRecommendations ? stats.total - matchedRows : 0;
  const pct = stats.rate ?? 0;

  // Distinct applications, when the results carry an App Name column
  const appCount = allKeys.includes("App Name")
    ? new Set(
        results.map((r) => String(r["App Name"] || "").trim()).filter(Boolean),
      ).size
    : 0;

  // What optimizing bought, per provider. Upsizing is reported as plainly as
  // downsizing — a stat that only shows a win isn't a stat.
  const savingsChips = computeSizingSavings(results)
    .map((s) => {
      const parts = [];
      if (s.vcpus !== 0)
        parts.push(`${s.vcpus > 0 ? "−" : "+"}${Math.abs(s.vcpus)} vCPU`);
      if (s.memory !== 0)
        parts.push(`${s.memory > 0 ? "−" : "+"}${Math.abs(s.memory)} GB`);
      const saving = s.vcpus >= 0 && s.memory >= 0;
      const color = saving ? "var(--good-strong)" : "var(--amber-strong)";
      return `<div class="kpi"${dataStyleAttr({ color: color })} title="Optimized sizing across ${s.rows} matched row(s), compared with the ${s.baseline} recommendation"><strong>${parts.join(" · ")}</strong> ${escapeHtml(s.provider)} sizing change</div>`;
    })
    .join("");

  const rulesSummary = Object.entries(rulesCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${escapeHtml(k)}(${v})`)
    .join(" · ");

  // Relative-only price comparison (the no-pricing rule, narrowed 2026-09-14 — see
  // CANONICAL-SOURCES.md). `results.priceSavings` is attached to the ARRAY by
  // instance-selector-factory.js, never to a row, so this is the only place that
  // reads it — no export or column-derivation code touches it. Never a bare
  // percentage: always paired with which providers and how many rows it covers,
  // and the disclaimer belongs next to it, not assumed understood.
  const priceEntries = Object.entries(results.priceSavings || {});
  const serviceCounts = countServiceRows(results);
  const services = describeServiceCounts(serviceCounts);
  const serviceChip = services
    ? `<span>Not compute: <strong>${escapeHtml(services)}</strong></span>`
    : "";
  const priceScope = services ? ", compute rows only" : "";
  const priceSummary = priceEntries.length
    ? `<p class="kpi-note" title="Relative ranking only, not a quote — use your provider's pricing calculator for actual cost">${priceEntries
        .map(
          ([provider, s]) =>
            `${escapeHtml(provider)} Optimized ranks <strong>${s.pct === 0 ? "the same as" : s.pct > 0 ? "~" + s.pct + "% lower than" : "~" + Math.abs(s.pct) + "% higher than"}</strong> Like-to-Like (${s.rows} row${s.rows === 1 ? "" : "s"}${priceScope})`,
        )
        .join(" · ")}</p>`
    : "";

  // Data freshness
  const dates = [
    ...Providers.ids().map((id) => Providers.data(id, "DATA_DATE")),
  ]
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i);
  const freshnessNote = dates.length
    ? `<span class="inl-0fe8a2e1">· Data as of ${escapeHtml(dates.join(" / "))}${priceDateLabel() ? ` · prices as of ${escapeHtml(priceDateLabel())}` : ""}</span>`
    : "";

  // The ring's arc length is the match rate; pathLength makes the dash a percentage.
  const ring = `<svg class="kpi-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" /><circle class="kpi-arc" cx="18" cy="18" r="15" pathLength="100" stroke-dasharray="${pct} 100" transform="rotate(-90 18 18)" /></svg>`;
  const detail = [
    serviceChip,
    rulesSummary ? `<span>Rules fired: ${rulesSummary}</span>` : "",
    freshnessNote,
  ].join("");

  const html = `
    <div class="kpi-head">Generation complete</div>
    <div class="kpis">
      <div class="kpi"><strong>${results.length}</strong> rows</div>
      ${
        hasRecommendations
          ? `<div class="kpi kpi-good">${ring}<strong>${matchedRows}</strong> matched (${pct}%)</div>
      <div class="kpi${noMatchRows > 0 ? " kpi-bad" : ""}"><strong>${noMatchRows}</strong> no match</div>`
          : `<div class="kpi" title="These results carry no Like-to-Like or Optimized Instance column, so there is no match rate to report">No recommendation columns</div>`
      }
      ${appCount > 0 ? `<div class="kpi"><strong>${appCount}</strong> apps</div>` : ""}
      ${savingsChips}
    </div>
    ${priceSummary}
    <div class="kpi-detail">${detail}</div>`;

  _statsCache = { results, html };
  return html;
}

// ─── Show in-browser results preview ──────────────────────────────────────────
// Page sizes offered above the results table. "All" is Infinity — one page that
// holds every row — so the same pagination math covers "show everything" without
// a special case at every use.
const PAGE_SIZE_OPTIONS = [25, 50, 100, Infinity];
const DEFAULT_PAGE_SIZE = 25;
const pageSizeLabel = (size) => (size === Infinity ? "All" : String(size));

// The first rows read left to right, today's machine to the recommended one. A summary of
// the table below, so it takes the same rows: a filter or sort applies to both.
const MOVES_SHOWN = 8;
function _buildMovesHtml(rows) {
  const keys = Object.keys(rows[0] || {});
  const providers = [];
  keys.forEach((k) => {
    const m = /^(.*) (?:Like-to-Like|Optimized) Instance$/.exec(k);
    if (m && !providers.includes(m[1])) providers.push(m[1]);
  });
  if (!providers.length) return "";

  const items = rows.slice(0, MOVES_SHOWN).map((row, i) => {
    const size = [
      row[COLUMN_MAPPINGS.cpu] && `${row[COLUMN_MAPPINGS.cpu]} vCPU`,
      row[COLUMN_MAPPINGS.memory] && `${row[COLUMN_MAPPINGS.memory]} GB`,
    ]
      .filter(Boolean)
      .join(" · ");
    const now = row["Current Instance Type"] || size || "—";
    const next = providers.map((p) => {
      const optimized = row[`${p} Optimized Instance`];
      const instance = optimized || row[`${p} Like-to-Like Instance`] || "—";
      const v = optimized ? _sizeVerdict(row, p) : null;
      const word = !v
        ? ""
        : v.down === null
          ? "Same size"
          : v.down
            ? "Downsized"
            : "Upsized";
      const kind = v && v.down !== null ? (v.down ? " down" : " up") : "";
      return (
        `<span class="move-next">` +
        (providers.length > 1
          ? `<span class="move-provider">${escapeHtml(p)}</span> `
          : "") +
        `<strong>${escapeHtml(instance)}</strong>` +
        (word ? ` <span class="move-tag${kind}">${word}</span>` : "") +
        `</span>`
      );
    });
    return (
      `<li class="move">` +
      `<span class="move-name">${escapeHtml(row[COLUMN_MAPPINGS.vmName] || `Row ${i + 1}`)}</span>` +
      `<span class="move-now">${escapeHtml(now)}</span>` +
      `<span class="move-arrow" aria-hidden="true">→</span>` +
      `<span class="move-targets">${next.join("")}</span>` +
      `</li>`
    );
  });

  const scope =
    rows.length > MOVES_SHOWN
      ? `The first ${MOVES_SHOWN} rows of this page. The table below has them all.`
      : "Each row reads from now to next.";
  return `<div class="moves"><p class="moves-title">Now to next</p><p class="moves-note">${scope}</p><ul>${items.join("")}</ul></div>`;
}

function showResultsPreview(results) {
  const container = document.getElementById("resultsPreviewSection");
  if (!container || !results || results.length === 0) return;

  const allKeys = Object.keys(results[0] || {});
  const instanceCols = allKeys.filter(
    (k) =>
      k.includes("Like-to-Like Instance") || k.includes("Optimized Instance"),
  );
  const rulesCols = allKeys.filter((k) => k.includes("Rules Applied"));
  const reasonCols = allKeys.filter((k) => k.includes("No Match Reason"));
  // Present only on a debug run (?debug).
  const prefixes = Providers.ids().map(Providers.prefix).join("|");
  const traceColumn = new RegExp(
    `^(${prefixes}) (Like-to-Like|Optimized) Trace$`,
  );
  const traceCols = allKeys.filter((k) => traceColumn.test(k));
  const inputCols = [
    "VM Name",
    "CPU Count",
    "Memory (GB)",
    "Disk (GB)",
    "ENV",
    "OS",
    "Workload",
    "Compliance",
    "Criticality",
    // Last input column, so it lands immediately left of the recommended instances
    // — the point is to read one against the other.
    "Current Instance Type",
    // Which utilization statistic sized each row (optimized runs only). In the
    // download already; must render too, or a fallback-sized row looks arbitrary.
    // displayCols is an explicit allow-list — any new row-level column names here.
    "Sized On",
    // The shape of the row's readings, beside the statistic that sized it.
    "Workload Signature",
    // Per-row policy runs only: a row whose downsize the safety veto held. Named here
    // or it won't render.
    "Review Flag",
    // Cross-provider family-class summary, multi-cloud runs only. In the download
    // already; must be named here or it won't render.
    "Family Equivalence",
    // Cloud-to-cloud: the source instance type a row's size was derived from, that
    // mode only. In the download already; named here so it renders.
    "Sized From",
    // The tighter custom shape suggested when the standard pick over-provisions,
    // where a provider sells one. Named here or it won't render.
    ...Providers.all().flatMap((p) => p.customFitColumn || []),
  ].filter((c) => allKeys.includes(c));
  // Service columns are shown only when a row is something other than compute.
  if (allKeys.includes(RESOURCE_TYPE_COLUMN) && hasServiceRows(results)) {
    inputCols.unshift(
      ...[
        RESOURCE_TYPE_COLUMN,
        CLUSTER_NAME_COLUMN,
        NODE_COUNT_COLUMN,
        DB_ENGINE_COLUMN,
        DB_EDITION_COLUMN,
        DB_HA_COLUMN,
      ].filter((c) => allKeys.includes(c)),
    );
    inputCols.push(
      ...["Pool vCPUs", "Pool Memory (GB)", "Service Note"].filter((c) =>
        allKeys.includes(c),
      ),
    );
  }

  const displayCols = [...inputCols];
  instanceCols.forEach((instCol) => {
    displayCols.push(instCol);
    const vCpuCol = instCol.replace("Instance", "vCPUs");
    const memCol = instCol.replace("Instance", "Memory (GiB)");
    if (allKeys.includes(vCpuCol)) displayCols.push(vCpuCol);
    if (allKeys.includes(memCol)) displayCols.push(memCol);
    for (const pool of ["Pool vCPUs", "Pool Memory (GiB)"]) {
      const poolCol = instCol.replace("Instance", pool);
      if (allKeys.includes(poolCol)) displayCols.push(poolCol);
    }
    const archCol = instCol.replace("Instance", "Architecture");
    if (allKeys.includes(archCol)) displayCols.push(archCol);
    // Optimized passes only; a Like-to-Like column name matches none of these.
    for (const impact of ["CPU Reduction %", "Memory Reduction %", "Impact"]) {
      const col = instCol.replace("Instance", impact);
      if (allKeys.includes(col)) displayCols.push(col);
    }
  });
  // Alternative-strategy columns (Top-N alternatives), grouped per provider.
  // Present only on runs that produced them; users can hide them like any column.
  const altSuffixes = [
    "Most Cost Optimized",
    "Workload Based",
    "Newest Generation",
    "Best Network",
  ];
  const altProviders = [];
  allKeys.forEach((k) => {
    const m = k.match(/^(.*) Most Cost Optimized$/);
    if (m && !altProviders.includes(m[1])) altProviders.push(m[1]);
  });
  altProviders.forEach((p) => {
    altSuffixes.forEach((s) => {
      const col = `${p} ${s}`;
      if (allKeys.includes(col) && !displayCols.includes(col)) {
        displayCols.push(col);
      }
    });
  });
  rulesCols.forEach((r) => {
    if (!displayCols.includes(r)) displayCols.push(r);
  });
  reasonCols.forEach((r) => {
    if (!displayCols.includes(r)) displayCols.push(r);
  });
  displayCols.push(...traceCols);

  // Store state for sort + search filter + pagination + no-match-only view +
  // per-column filters (keyed by column NAME, so they survive a column moving)
  window._previewState = {
    results,
    displayCols,
    sortCol: null,
    sortDir: 1,
    filter: "",
    page: 0,
    pageSize: DEFAULT_PAGE_SIZE,
    noMatchOnly: false,
    columnFilters: {},
    // Columns the user has hidden from view (by name). Display-only: filtering and
    // sorting still see every column, and downloads still carry every column.
    hiddenCols: new Set(),
    colsMenuOpen: false,
  };
  _renderPreviewTable(container, results, displayCols, null, 1);

  // Scroll so the download button stays at the top of the viewport; the preview
  // flows below. (Anchoring on the preview pushed the button off-screen.)
  const scrollAnchor = document.getElementById("downloadSection") || container;
  scrollAnchor.scrollIntoView({ behavior: "smooth", block: "start" });
}

// The one definition of "what the preview is showing": the no-match-only toggle +
// text filter (case-insensitive substring across visible columns), then sort. Table
// and clipboard both go through this, so they can't drift. Always returns a NEW
// array; `results` is never reordered.
function filterAndSortRows(
  results,
  displayCols,
  filter,
  sortCol,
  sortDir,
  noMatchOnly = false,
  columnFilters = {},
) {
  const needle = String(filter || "")
    .trim()
    .toLowerCase();
  const instanceCols = noMatchOnly ? getInstanceColumns(results) : [];
  // Per-column needles: a row must match EVERY active one (AND), each against its
  // own column — narrower than the global filter (matches ANY column).
  const colNeedles = Object.entries(columnFilters)
    .map(([col, v]) => [col, String(v).trim().toLowerCase()])
    .filter(([, v]) => v !== "");
  const rows = results.filter((row) => {
    if (noMatchOnly && !rowIsAllNoMatch(row, instanceCols)) return false;
    if (
      needle &&
      !displayCols.some((c) =>
        String(row[c] ?? "")
          .toLowerCase()
          .includes(needle),
      )
    )
      return false;
    for (const [col, v] of colNeedles) {
      if (
        !String(row[col] ?? "")
          .toLowerCase()
          .includes(v)
      )
        return false;
    }
    return true;
  });
  if (sortCol !== null && sortCol !== undefined) {
    sortResultRows(rows, displayCols[sortCol], sortDir);
  }
  return rows;
}

function _renderPreviewTable(
  container,
  results,
  displayCols,
  sortCol,
  sortDir,
  {
    filter = "",
    restoreFocus = false,
    page = 0,
    pageSize = DEFAULT_PAGE_SIZE,
    noMatchOnly = false,
    columnFilters = {},
    hiddenCols = new Set(),
    colsMenuOpen = false,
  } = {},
) {
  const hidden = hiddenCols instanceof Set ? hiddenCols : new Set(hiddenCols);
  // The columns actually rendered and copied. Hidden columns still filter, sort and
  // download — only absent from the on-screen table and clipboard, like a filtered row.
  const visibleCols = displayCols.filter((c) => !hidden.has(c));
  const isNoMatch = isNoMatchValue;
  const isRulesCol = (c) => c.includes("Rules Applied");
  const isReasonCol = (c) => c.includes("No Match Reason");
  // A RECOMMENDED instance, and only that. Matching any "Instance" column also
  // swallowed the input "Current Instance Type" (a real instance name, never a
  // no-match placeholder), making "every instance column is a no match" almost never
  // true — silently disabling the red highlight and formatting input as an outcome.
  const isInstanceCol = (c) =>
    c.includes("Like-to-Like Instance") || c.includes("Optimized Instance");
  const isVcpuCol = (c) => c.includes("vCPUs");
  const isMemCol = (c) => c.includes("Memory (GiB)");

  const rows = filterAndSortRows(
    results,
    displayCols,
    filter,
    sortCol,
    sortDir,
    noMatchOnly,
    columnFilters,
  );
  // Only for the wording below; the filtering itself is the helper's job.
  const needle = String(filter || "")
    .trim()
    .toLowerCase();
  const colFilterActive = Object.values(columnFilters).some(
    (v) => String(v).trim() !== "",
  );
  // Any narrowing is "filtered" for the count wording and the whole-set download
  // reminder.
  const filtered = !!needle || noMatchOnly || colFilterActive;
  // Instance columns once, so the row highlight uses the SAME predicate as the
  // no-match-only filter — a red row is exactly a row the filter keeps.
  const instanceCols = getInstanceColumns(results);

  // Build L2L vCPU map per provider for diff view
  const l2lVcpuColMap = {};
  displayCols.forEach((c) => {
    if (c.includes("Like-to-Like vCPUs")) {
      const provider = c.replace(" Like-to-Like vCPUs", "");
      l2lVcpuColMap[`${provider} Optimized vCPUs`] = c;
    }
  });

  function rulesHtml(val) {
    if (!val) return '<span class="inl-ad85eba4">—</span>';
    return val
      .split("|")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const colour = p.startsWith("⚠") ? "#d97706" : "#1a56db";
        return `<span${dataStyleAttr({ display: "inline-block", margin: "1px 2px", padding: "1px 6px", "border-radius": "10px", background: colour + "1a", border: "1px solid " + colour + "55", color: colour, "font-size": "0.78em", "white-space": "nowrap" })}>${escapeHtml(p)}</span>`;
      })
      .join(" ");
  }

  // Pagination is applied AFTER filter + sort, so a page is a window onto the rows
  // the user is looking at. Clipboard and downloads ignore it (whole filtered/sorted
  // set), so a page never silently narrows what leaves the tool.
  const totalRows = rows.length;
  const pageCount =
    pageSize === Infinity ? 1 : Math.max(1, Math.ceil(totalRows / pageSize));
  // Clamp: a filter can shrink the row set beneath the current page.
  const pageIndex = Math.min(Math.max(0, page), pageCount - 1);
  const pageStart = pageSize === Infinity ? 0 : pageIndex * pageSize;
  const pageEnd =
    pageSize === Infinity
      ? totalRows
      : Math.min(pageStart + pageSize, totalRows);
  const previewRows = rows.slice(pageStart, pageEnd);

  const sortArrow = (i) => {
    if (sortCol !== i) return `<span class="inl-f98e5c8c">⇅</span>`;
    return sortDir === 1
      ? `<span class="inl-ee820015">▲</span>`
      : `<span class="inl-ee820015">▼</span>`;
  };

  const rangeLabel = `${pageStart + 1}–${pageEnd} of ${totalRows}`;
  const rowNoun = noMatchOnly ? "unmatched rows" : "matching rows";
  const countLabel = filtered
    ? totalRows === 0
      ? `no ${rowNoun} (${results.length} total)`
      : `${rangeLabel} ${rowNoun} (${results.length} total)`
    : `${rangeLabel} rows`;

  const pageSizeSelect = `
    <label class="inl-3f2c0da8">Rows
      <select class="inl-3a32899f" id="previewPageSize" aria-label="Rows per page"${actionAttrs("change", "_previewSetPageSize", [{ $: "value" }])}
       >
        ${PAGE_SIZE_OPTIONS.map(
          (s) =>
            `<option value="${s === Infinity ? "all" : s}"${s === pageSize ? " selected" : ""}>${pageSizeLabel(s)}</option>`,
        ).join("")}
      </select>
    </label>`;

  // A native <details> disclosure — no click-outside JS, CSP-safe. Open state is
  // tracked so a re-render after a toggle doesn't snap it shut. Each checkbox
  // carries the column's INDEX, never its name.
  const hiddenCount = displayCols.length - visibleCols.length;
  const columnsMenu = `
    <details class="inl-87db2275" id="previewColsMenu"${colsMenuOpen ? " open" : ""}>
      <summary class="inl-8182ead2">Columns${hiddenCount ? ` (${hiddenCount} hidden)` : ""}</summary>
      <div class="inl-03e7ae88">
        ${displayCols
          .map(
            (c, i) =>
              `<label class="inl-8b99e677">
                <input type="checkbox" id="previewColToggle_${i}"${hidden.has(c) ? "" : " checked"}${actionAttrs("change", "_previewToggleColumn", [i, { $: "checked" }])} aria-label="Show column ${escapeHtml(c)}" />
                ${escapeHtml(c)}
              </label>`,
          )
          .join("")}
      </div>
    </details>`;

  // Only shown when there's more than one page. The ids let a page turn hand focus
  // back to the pressed button — deliberately NOT prefixed "previewPage" (would
  // collide with the rows-per-page select when the focus restore tests for nav-ness).
  const navBtn = (label, target, disabled, aria, id) =>
    `<button type="button" id="${id}"${actionAttrs("click", "_previewGoToPage", [target])}${disabled ? " disabled" : ""} aria-label="${aria}"
      ${dataStyleAttr({ padding: "4px 9px", border: "1px solid var(--border-slate)", "border-radius": "6px", "font-size": "12px", background: "var(--surface-alt)", color: "var(--text-body)", cursor: disabled ? "default" : "pointer", opacity: disabled ? "0.45" : "1", "white-space": "nowrap" })}>${label}</button>`;
  const paginationNav =
    pageCount > 1
      ? `<div class="inl-72b39352">
          ${navBtn("‹ Prev", pageIndex - 1, pageIndex === 0, "Previous page", "previewNavPrev")}
          <span class="inl-3f2c0da8">Page ${pageIndex + 1} of ${pageCount}</span>
          ${navBtn("Next ›", pageIndex + 1, pageIndex >= pageCount - 1, "Next page", "previewNavNext")}
        </div>`
      : "";

  // The summary has its own place above the charts where the page offers one.
  const summary = document.getElementById("resultsStatsSection");
  let html = "";
  if (summary) {
    summary.innerHTML = _buildStatsHtml(results);
    summary.classList.remove("hidden");
  } else html = _buildStatsHtml(results);
  html += _buildMovesHtml(previewRows);
  html += `
    <div class="inl-5fd9db3d">
      <p class="inl-7beecbb1">Results Preview (${countLabel})</p>
      <span class="inl-6b6f9f12">
        ${pageSizeSelect}
        ${columnsMenu}
        <label class="inl-41528f40">
          <input type="checkbox" id="previewNoMatchOnly"${noMatchOnly ? " checked" : ""}${actionAttrs("change", "_previewToggleNoMatch", [{ $: "checked" }])} aria-label="Show only rows with no matching instance" />
          No-match only
        </label>
        <input class="inl-da860153" id="previewSearch" type="text" placeholder="Filter rows…" aria-label="Filter preview rows"
         ${actionAttrs("input", "_previewFilterChanged", [{ $: "value" }])}
          />
        <button class="inl-87a378ac" type="button"${actionAttrs("click", "copyPreviewToClipboard")}
          title="Copy every matching row (all ${rows.length}, not just this page) as tab-separated text, ready to paste into a spreadsheet"
         >Copy</button>
      </span>
    </div>
    ${paginationNav}
    <div class="inl-553ef2e1">
      <table class="inl-98c1aa9e" id="_previewTable">
        <thead>
          <tr class="inl-6df5ed6c">
            <th class="inl-a2bdb3c1"></th>
            ${displayCols
              .map((c, i) =>
                hidden.has(c)
                  ? ""
                  : `<th class="inl-e3934feb" scope="col" id="previewSortTh_${i}" tabindex="0" aria-sort="${sortCol === i ? (sortDir === 1 ? "ascending" : "descending") : "none"}"${actionAttrs("click", "_sortPreview", [i])}${actionAttrs("keydown", "_sortPreview", [i], { keys: ["Enter", " "], prevent: true })}>${escapeHtml(c)}${sortArrow(i)}</th>`,
              )
              .join("")}
          </tr>
          <tr class="inl-82fb5ad3">
            <th class="inl-04b437d1">${
              colFilterActive
                ? `<button class="inl-7fa47d10" type="button"${actionAttrs("click", "_previewClearColumnFilters")} title="Clear all column filters" aria-label="Clear all column filters">✕</button>`
                : ""
            }</th>
            ${displayCols
              .map((c, i) =>
                hidden.has(c)
                  ? ""
                  : `<th class="inl-b785aed8"><input class="inl-56b469dc" type="text" id="colfilter_${i}" aria-label="Filter by ${escapeHtml(c)}" placeholder="filter…"${actionAttrs("input", "_previewColumnFilterChanged", [i, { $: "value" }])} /></th>`,
              )
              .join("")}
          </tr>
        </thead>
        <tbody>`;

  previewRows.forEach((row, ri) => {
    // Absolute position in the filtered/sorted set, not on the page — so "Copied
    // row 47" stays true on page 2 and zebra striping doesn't flip at a page boundary.
    const absoluteRow = pageStart + ri + 1;
    const allNoMatch = rowIsAllNoMatch(row, instanceCols);
    const bg = allNoMatch
      ? "var(--danger-bg-soft)"
      : absoluteRow % 2 === 1
        ? "var(--surface)"
        : "var(--surface-alt-2)";
    // Tab-separated like the table-level copy, so a single row also pastes across
    // cells. Visible columns only, matching what's on screen.
    const rowTsv = buildPreviewTsv([row], visibleCols).split("\n")[1];

    html += `<tr${dataStyleAttr({ background: bg })}>`;
    // Copy button
    html += `<td class="inl-add0a10e">
      <button class="inl-c10f30bd"${actionAttrs("click", "copyTextToClipboard", [rowTsv, `Copied row ${absoluteRow} to the clipboard`])}
        title="Copy this row" aria-label="Copy row ${absoluteRow}"
       >⎘</button>
    </td>`;

    displayCols.forEach((col) => {
      if (hidden.has(col)) return;
      const val = row[col] ?? "";
      let cellContent;

      if (isRulesCol(col)) {
        cellContent = rulesHtml(String(val));
      } else if (isReasonCol(col)) {
        cellContent = val
          ? `<span class="inl-559ae1c3">${escapeHtml(String(val))}</span>`
          : '<span class="inl-ad85eba4">—</span>';
      } else if (isInstanceCol(col)) {
        const bad = isNoMatch(val);
        const color = bad ? "var(--red-strong)" : "var(--ok-strong)";
        // A matched like-for-like cell trails its fit/headroom flag; a no-match cell
        // never does. The two trailing badges are mutually exclusive (fit only on
        // Like-to-Like, verdict only on Optimized), so at most one is non-empty.
        const fit = bad ? "" : _fitBadgeHtml(row, col);
        const verdict = bad ? "" : _rightsizeVerdictHtml(row, col);
        cellContent = val
          ? `<strong${dataStyleAttr({ color: color })}>${escapeHtml(String(val))}</strong>${fit}${verdict}`
          : '<span class="inl-ad85eba4">—</span>';
      } else if (isVcpuCol(col) && l2lVcpuColMap[col]) {
        // Diff view: compare Optimized vCPUs to Like-to-Like vCPUs
        const l2lVal = parseFloat(row[l2lVcpuColMap[col]]);
        const optVal = parseFloat(val);
        let diffStyle = {};
        if (!isNaN(l2lVal) && !isNaN(optVal) && l2lVal > 0) {
          if (optVal < l2lVal)
            diffStyle = { color: "var(--good-strong)", "font-weight": "600" };
          else if (optVal > l2lVal)
            diffStyle = { color: "var(--amber-strong)", "font-weight": "600" };
        }
        cellContent =
          val !== "" && val !== undefined
            ? `<span${dataStyleAttr(diffStyle)}>${escapeHtml(String(val))}</span>`
            : '<span class="inl-ad85eba4">—</span>';
      } else if (col === COLUMN_MAPPINGS.memory) {
        // The provisioned-memory input cell trails the workload-shape flag — it's
        // the numerator of the RAM-per-vCPU ratio the flag reports.
        const shape = _workloadShapeHtml(row);
        cellContent =
          val !== "" && val !== undefined
            ? `${escapeHtml(String(val))}${shape}`
            : '<span class="inl-ad85eba4">—</span>';
      } else {
        cellContent =
          val !== "" && val !== undefined
            ? escapeHtml(String(val))
            : '<span class="inl-ad85eba4">—</span>';
      }
      html += `<td class="inl-ad974039">${cellContent}</td>`;
    });
    html += `</tr>`;
  });

  if (previewRows.length === 0 && filtered) {
    const emptyMsg =
      noMatchOnly && !needle && !colFilterActive
        ? "No unmatched rows — every row found an instance."
        : needle && !noMatchOnly && !colFilterActive
          ? `No rows match "${escapeHtml(needle)}"`
          : "No rows match the current filters.";
    html += `<tr><td class="inl-4ed3b064" colspan="${visibleCols.length + 1}">${emptyMsg}</td></tr>`;
  }

  html += `</tbody></table></div>`;
  // A filter narrows only the preview; downloads always carry every row. Say so
  // whenever a filter is active, including below 20 rows where the count line alone
  // would hide the difference.
  if (filtered) {
    html += `<p class="inl-ed27cab0">Showing ${rows.length} of ${results.length} rows${noMatchOnly ? " (no-match only)" : ""}. Downloads always contain the full ${results.length}-row dataset, in the sort order shown.</p>`;
  } else if (pageCount > 1) {
    html += `<p class="inl-ed27cab0">Download the CSV for the full ${results.length}-row dataset in a single file.</p>`;
  }
  html += `<p class="inl-9658db4a">Click any column header to sort · <span class="inl-16bd8c6c">Green Optimized vCPUs</span> = rightsized down · <span class="inl-f8e319cf">Amber</span> = rightsized up · <span class="inl-f8e319cf">▲%</span> on a like-for-like match = over-provisioned by that much on its worst axis · Red rows = no match</p>`;

  container.innerHTML = html;
  container.classList.remove("hidden");

  // `toggle` does not bubble, so a delegated listener never sees it: the Columns menu is
  // wired directly after each render. The state setter does not re-render, so the event
  // a freshly rendered open menu fires cannot loop.
  const colsMenu = /** @type {HTMLDetailsElement | null} */ (
    document.getElementById("previewColsMenu")
  );
  if (colsMenu && typeof colsMenu.addEventListener === "function") {
    colsMenu.addEventListener("toggle", () =>
      window._previewColsMenuState(colsMenu.open),
    );
  }

  // Repopulate every filter input via the DOM (never as an HTML attribute — a value
  // with a quote would break it) and restore focus + cursor so a mid-typing
  // re-render doesn't eat keystrokes.
  const searchInput = document.getElementById("previewSearch");
  if (searchInput) searchInput.value = filter || "";
  displayCols.forEach((col, i) => {
    const inp = document.getElementById(`colfilter_${i}`);
    if (inp) inp.value = columnFilters[col] || "";
  });

  if (restoreFocus) {
    // A column-filter keystroke restores that column's input; anything else the
    // global search. The active column is keyed by NAME, found even if it shifted.
    const activeCol = window._previewActiveColFilter;
    if (activeCol) {
      const idx = displayCols.indexOf(activeCol.col);
      const inp = idx >= 0 ? document.getElementById(`colfilter_${idx}`) : null;
      if (inp) {
        inp.focus();
        if (inp.setSelectionRange && activeCol.pos != null)
          inp.setSelectionRange(activeCol.pos, activeCol.pos);
      }
    } else if (searchInput) {
      searchInput.focus();
      const pos =
        window._previewCursorPos != null
          ? window._previewCursorPos
          : (filter || "").length;
      window._previewCursorPos = null;
      if (searchInput.setSelectionRange)
        searchInput.setSelectionRange(pos, pos);
    }
  }

  // Every other view-changing interaction (page turn, rows-per-page, no-match
  // toggle, column show/hide, sort) replaces the node the user was on, dropping a
  // keyboard user to the body. Each handler records the control to refocus; the ids
  // above are stable across the re-render.
  const focusId = window._previewFocusId;
  if (focusId) {
    window._previewFocusId = null;
    let target = document.getElementById(focusId);
    if (
      (!target || target.disabled) &&
      (focusId === "previewNavNext" || focusId === "previewNavPrev")
    ) {
      // The button just became disabled (reached the first/last page). Fall back to
      // its partner, then rows-per-page — somewhere beside where the user was.
      const partner =
        focusId === "previewNavNext" ? "previewNavPrev" : "previewNavNext";
      target = document.getElementById(partner);
      if (!target || target.disabled)
        target = document.getElementById("previewPageSize");
    }
    if (target && typeof target.focus === "function") target.focus();
  }
}

// The results on screen describe the providers AND rows loaded when Generate ran.
// Change either afterwards and nothing re-runs, so the table and downloads go on
// describing something the user no longer has. The data half matters more now that
// four one-click ways to load rows exist (upload, paste, sample, manual entry).
function updateStaleResultsNotice() {
  const notice = document.getElementById("resultsStaleNotice");
  if (!notice) return;

  const ranWith = window._resultsProviders;
  const hasResults =
    typeof processedResults !== "undefined" &&
    processedResults &&
    processedResults.length > 0;
  if (!hasResults) {
    notice.classList.add("hidden");
    notice.innerHTML = "";
    return;
  }

  const providersChanged =
    Array.isArray(ranWith) &&
    (ranWith.length !== selectedProviders.length ||
      ranWith.some((p) => !selectedProviders.includes(p)));

  // A counter bumped by every ingest. Comparing row counts would miss a file
  // replaced by one of the same length — the case a user is least likely to notice.
  const dataChanged =
    typeof window._resultsIngestToken === "number" &&
    window._resultsIngestToken !== window._ingestToken;

  if (!providersChanged && !dataChanged) {
    notice.classList.add("hidden");
    notice.innerHTML = "";
    return;
  }

  const reason = dataChanged
    ? "were generated from data you have since replaced"
    : `were generated for <strong>${escapeHtml(
        (ranWith || []).map(Providers.label).join(", "),
      )}</strong>, which is no longer what you have selected`;

  notice.className = "alert alert-warning";
  notice.innerHTML = `⚠ These results ${reason}. Click Generate to update them — the table and every download still describe the old run.`;
  notice.classList.remove("hidden");
}

// Tab-separated, because that is what a spreadsheet expects from the clipboard:
// paste lands in cells without an import step. Commas would arrive as one column.
function buildPreviewTsv(rows, displayCols) {
  const cell = (v) => {
    const s = String(v ?? "")
      .replace(/[\t\r\n]+/g, " ")
      .trim();
    // The clipboard lands in a spreadsheet like a CSV, and a VM named `=cmd|'…'!A1`
    // from an uploaded file must not execute just because it was copied.
    return guardFormula(s);
  };
  return [
    displayCols.map(cell).join("\t"),
    ...rows.map((row) => displayCols.map((c) => cell(row[c])).join("\t")),
  ].join("\n");
}

// One clipboard path for both copy buttons, so neither fails silently.
// navigator.clipboard needs a secure context (a file:// page has none), so fall
// back to the selection-based copy.
function copyTextToClipboard(text, successMessage) {
  const done = () => showToast(successMessage, "success", 3000);
  const failed = () =>
    showToast("Could not copy to the clipboard", "warning", 4000);

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => {
      if (copyViaTextarea(text)) done();
      else failed();
    });
    return;
  }
  if (copyViaTextarea(text)) done();
  else failed();
}
window.copyTextToClipboard = copyTextToClipboard;

// Copies every row the filter matches (not just the rendered page) in the preview's
// sort order, so the clipboard agrees with the screen like the exports do.
function copyPreviewToClipboard() {
  const state = window._previewState;
  if (!state || !state.results || !state.results.length) return;

  // Same helper the table renders from, so the two can't disagree — including the
  // no-match-only view and per-column filters.
  const rows = filterAndSortRows(
    state.results,
    state.displayCols,
    state.filter,
    state.sortCol,
    state.sortDir,
    state.noMatchOnly,
    state.columnFilters,
  );

  // Visible columns only, matching the on-screen table. Downloads carry every column
  // — hidden is a viewing choice.
  const hidden =
    state.hiddenCols instanceof Set
      ? state.hiddenCols
      : new Set(state.hiddenCols || []);
  const visibleCols = state.displayCols.filter((c) => !hidden.has(c));

  copyTextToClipboard(
    buildPreviewTsv(rows, visibleCols),
    `Copied ${rows.length} row(s) to the clipboard`,
  );
}
window.copyPreviewToClipboard = copyPreviewToClipboard;

function copyViaTextarea(text) {
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

// Offers the single filter change that rescues the most unmatched rows, so the user
// needn't read the Nearest Miss column by hand.
function updateRelaxSuggestion(results) {
  const panel = document.getElementById("relaxSuggestion");
  if (!panel) return;

  const suggestion = computeRelaxSuggestion(results);
  window._relaxSuggestion = suggestion;

  if (!suggestion) {
    panel.classList.add("hidden");
    panel.innerHTML = "";
    return;
  }

  const { label, rescues, unmatched } = suggestion;
  panel.className = "alert alert-info";
  panel.innerHTML = `
    <strong>${rescues}</strong> of the ${unmatched} unmatched row(s) would match if you relaxed one filter: <strong>${escapeHtml(label)}</strong>.
    <button type="button" class="btn btn-secondary inl-f4db7799"${actionAttrs("click", "applyRelaxSuggestion")}>Relax it and regenerate</button>`;
  panel.classList.remove("hidden");
}

// Turns the filter off and re-runs. Regenerating (not patching results in place)
// keeps one source of truth: results always come from the current filters.
function applyRelaxSuggestion() {
  const suggestion = window._relaxSuggestion;
  if (!suggestion) return;

  const checkbox = document.getElementById(suggestion.control.id);
  if (!checkbox) {
    // The page doesn't render this filter's control. Say so rather than making
    // the button do nothing at all when clicked.
    showToast(
      `Can't relax "${suggestion.label}" from this page — turn the filter off manually and regenerate.`,
      "warning",
    );
    return;
  }
  checkbox.checked = false;

  // Let the control's own handler hide its sub-panel, so the form doesn't keep
  // showing options for a filter that is now off
  const handler = /** @type {any} */ (window)[suggestion.control.toggle];
  if (typeof handler === "function") handler();

  showToast(`Relaxed "${suggestion.label}" — regenerating…`, "info", 4000);
  generateRecommendations();
}
window.applyRelaxSuggestion = applyRelaxSuggestion;

// One re-render, reading every view option from _previewState. A new option is
// added to the state and the render, never to five call sites, so no interaction
// forgets to pass one. `restoreFocus` is the only per-call concern (a filter
// keystroke restores the caret, a page turn doesn't).
function _rerenderPreview(restoreFocus = false) {
  const s = window._previewState;
  if (!s) return;
  const container = document.getElementById("resultsPreviewSection");
  if (!container) return;
  _renderPreviewTable(
    container,
    s.results,
    s.displayCols,
    s.sortCol,
    s.sortDir,
    {
      filter: s.filter,
      page: s.page,
      pageSize: s.pageSize,
      noMatchOnly: s.noMatchOnly,
      columnFilters: s.columnFilters,
      hiddenCols: s.hiddenCols,
      colsMenuOpen: s.colsMenuOpen,
      restoreFocus,
    },
  );
}

window._sortPreview = function (colIdx) {
  const s = window._previewState;
  if (!s) return;
  s.sortDir = s.sortCol === colIdx ? -s.sortDir : 1;
  s.sortCol = colIdx;
  // Re-sorting reorders the whole set, so page 3 would show different rows; go to
  // the top.
  s.page = 0;
  window._previewFocusId = `previewSortTh_${colIdx}`;
  _rerenderPreview();
};

// Rows-per-page selector. "all" → Infinity (one page holds everything).
window._previewSetPageSize = function (value) {
  const s = window._previewState;
  if (!s) return;
  s.pageSize =
    value === "all" ? Infinity : parseInt(value, 10) || DEFAULT_PAGE_SIZE;
  s.page = 0;
  window._previewFocusId = "previewPageSize";
  _rerenderPreview();
};

// Page navigation. The render clamps the index, so an out-of-range target is
// harmless — but keep the stored page in range too, or a later re-render reads a
// stale value.
window._previewGoToPage = function (index) {
  const s = window._previewState;
  if (!s) return;
  // Which button the user pressed, from the direction of travel, so focus returns
  // to it and a keyboard user can page through with repeated Enter.
  window._previewFocusId = index > s.page ? "previewNavNext" : "previewNavPrev";
  s.page = Math.max(0, index);
  _rerenderPreview();
};

// Restrict to rows with no matching instance — exactly the red-highlighted rows.
// Changes which rows exist, so start at the first page.
window._previewToggleNoMatch = function (checked) {
  const s = window._previewState;
  if (!s) return;
  s.noMatchOnly = !!checked;
  s.page = 0;
  window._previewFocusId = "previewNoMatchOnly";
  _rerenderPreview();
};

// Per-column filter, keyed by column NAME so it survives a column moving. An empty
// value removes the entry (keeps colFilterActive a simple truthiness check).
// Debounced and focus-restored like the global search.
window._previewColumnFilterChanged = function (colIdx, value) {
  const s = window._previewState;
  if (!s) return;
  const col = s.displayCols[colIdx];
  if (col == null) return;
  if (String(value).trim() === "") delete s.columnFilters[col];
  else s.columnFilters[col] = value;
  s.page = 0;
  clearTimeout(window._previewFilterTimer);
  window._previewFilterTimer = setTimeout(() => {
    const live = /** @type {HTMLInputElement | null} */ (
      document.getElementById(`colfilter_${colIdx}`)
    );
    window._previewActiveColFilter = {
      col,
      pos: live && live.selectionStart != null ? live.selectionStart : null,
    };
    _rerenderPreview(true);
    window._previewActiveColFilter = null;
  }, 150);
};

window._previewClearColumnFilters = function () {
  const s = window._previewState;
  if (!s) return;
  s.columnFilters = {};
  s.page = 0;
  // The ✕ button disappears once there's nothing to clear, so it can't take focus
  // back; the row filter is the nearest thing that stays.
  window._previewFocusId = "previewSearch";
  _rerenderPreview();
};

// Show or hide a column by its index in displayCols. Hiding also drops that column's
// filter, so no filter narrows the table from a hidden column. The last visible
// column can't be hidden (an empty table has no header to bring it back).
window._previewToggleColumn = function (colIdx, visible) {
  const s = window._previewState;
  if (!s) return;
  const col = s.displayCols[colIdx];
  if (col == null) return;
  if (!(s.hiddenCols instanceof Set))
    s.hiddenCols = new Set(s.hiddenCols || []);
  window._previewFocusId = `previewColToggle_${colIdx}`;
  if (visible) {
    s.hiddenCols.delete(col);
  } else {
    const visibleCount = s.displayCols.length - s.hiddenCols.size;
    if (visibleCount <= 1) {
      // Refuse to hide the last one; the re-render restores its checkbox.
      _rerenderPreview();
      return;
    }
    s.hiddenCols.add(col);
    // Dropping this column's filter WIDENS the row set, so the current page would
    // index the old narrower one — reset it, as every view-changing handler does.
    // Only when a filter was actually there: hiding an unfiltered column changes no
    // rows, and paging the user back for a cosmetic change would be its own bug.
    if (Object.prototype.hasOwnProperty.call(s.columnFilters, col)) {
      delete s.columnFilters[col];
      s.page = 0;
    }
  }
  _rerenderPreview();
};

// Remember whether the column menu is open, so a re-render after a toggle doesn't
// snap it shut. Pure state — no re-render, or the ontoggle event would loop.
window._previewColsMenuState = function (open) {
  const s = window._previewState;
  if (s) s.colsMenuOpen = !!open;
};

// Debounced global search-filter handler for the preview table
window._previewFilterChanged = function (value) {
  const s = window._previewState;
  if (!s) return;
  s.filter = value;
  // A new filter changes which rows exist, so the current page no longer means
  // anything; start at the first page of the new set.
  s.page = 0;
  clearTimeout(window._previewFilterTimer);
  window._previewFilterTimer = setTimeout(() => {
    const liveInput = /** @type {HTMLInputElement | null} */ (
      document.getElementById("previewSearch")
    );
    window._previewCursorPos =
      liveInput && liveInput.selectionStart != null
        ? liveInput.selectionStart
        : null;
    _rerenderPreview(true);
  }, 150);
};

// ─── AWS Pricing Calculator bulk-template button(s) ───────────────────────────
// #downloadBtnsRow holds the bulk-template button(s) in the "AWS Pricing Calculator"
// group (aws.html only). After a run with both L2L + Optimized types, split into one
// template per type to avoid double-counting in the calculator.

function updateDownloadButtons(results) {
  const row = document.getElementById("downloadBtnsRow");
  if (!row || !results || results.length === 0) return;

  const keys = Object.keys(results[0]);
  const hasL2L = keys.some((k) => k.includes("Like-to-Like Instance"));
  const hasOpt = keys.some((k) => k.includes("Optimized Instance"));

  // A provider's calculator import is offered only when its results are alone.
  const present = Providers.all().filter((profile) => {
    const column = new RegExp(`^${Providers.prefix(profile.id)}\\s`, "i");
    return keys.some((k) => column.test(k));
  });
  if (present.length !== 1) return;
  present[0].renderImportButtons?.(row, hasL2L && hasOpt);
}
