// Styled .xlsx export of the results grid (companion to the CSV download).
//
// The same rows/columns as downloadResults(), written as a workbook with a styled
// header row, autofilter, and auto column widths. Only the header row is styled —
// data cells stay plain so large exports stay small and fast.
//
// The sheet-model builder and cell-type detection are pure and unit-tested;
// xlsx-writer.js does the writing.

// 0-based column index → A1 column letters (0→A, 26→AA).
function resultsColToA1(c) {
  let s = "";
  let n = c;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

// Excel treats clean integer/decimal strings as numbers so they sort and
// filter numerically. Bounded digit count avoids float-precision loss on long
// id-like values; leaves anything else (instance names, regions, …) as text.
function resultsCellType(v) {
  if (v === null || v === undefined || v === "") return { t: "s", v: "" };
  // NaN/Infinity aren't valid OOXML numeric cells — keep them as text.
  if (typeof v === "number")
    return Number.isFinite(v) ? { t: "n", v } : { t: "s", v: String(v) };
  const s = String(v);
  // Reject zero-padded integers ("0001") — they're identifiers, not numbers.
  if (/^-?(0|0\.\d+|[1-9]\d{0,14}(\.\d+)?)$/.test(s))
    return { t: "n", v: Number(s) };
  return { t: "s", v: s };
}

// Pure neutral model: header row + raw data rows + column widths + filter ref.
function buildResultsSheetModel(results) {
  const headers = results && results.length ? Object.keys(results[0]) : [];
  const rows = (results || []).map((r) => headers.map((h) => r[h] ?? ""));
  const cols = headers.map((h, c) => {
    let max = String(h).length;
    for (let i = 0; i < rows.length; i++) {
      const len = String(rows[i][c] ?? "").length;
      if (len > max) max = len;
    }
    return { wch: Math.min(60, Math.max(8, max + 2)) };
  });
  const lastCol = headers.length ? resultsColToA1(headers.length - 1) : "A";
  const autofilter = `A1:${lastCol}${rows.length + 1}`;
  return { headers, rows, cols, autofilter };
}

// The alternative-strategy sheets, in order. Each is a focused view: the VM
// identity/size columns plus every provider's pick for that one strategy.
const STRATEGY_SHEET_NAMES = [
  "Most Cost Optimized",
  "Workload Based",
  "Newest Generation",
  "Best Network",
];

// Identity/size columns to lead each strategy sheet (those actually present).
function strategyIdColumns(results) {
  const keys = results && results.length ? Object.keys(results[0]) : [];
  return [
    "Cluster Name",
    "VM Name",
    "App Name",
    "Node Count",
    "CPU Count",
    "Memory (GB)",
    "Current Instance Type",
  ].filter((c) => keys.includes(c));
}

// Providers that carry alternative columns, in first-seen order.
function providersWithAlternatives(results) {
  const keys = results && results.length ? Object.keys(results[0]) : [];
  const provs = [];
  keys.forEach((k) => {
    const m = k.match(/^(.*) Most Cost Optimized$/);
    if (m && !provs.includes(m[1])) provs.push(m[1]);
  });
  return provs;
}

// Pure: a per-strategy sheet model (identity columns + one pick column per
// provider). null when the run carries no alternative columns.
function buildStrategySheetModel(results, strategy) {
  const provs = providersWithAlternatives(results);
  if (!provs.length) return null;
  const keys = Object.keys(results[0]);
  const cols = [
    ...strategyIdColumns(results),
    ...provs.map((p) => `${p} ${strategy}`),
  ].filter((c) => keys.includes(c));
  const projected = results.map((r) => {
    const o = {};
    cols.forEach((c) => (o[c] = r[c] ?? ""));
    return o;
  });
  return buildResultsSheetModel(projected);
}

// Pure: the run's own details as a sheet; null when the run did not record them.
function buildRunDetailsSheetModel(runInfo) {
  if (!runInfo) return null;
  return buildResultsSheetModel(
    runInfo.map(([item, value]) => ({ Item: item, Value: value })),
  );
}

// Results model → the writer's neutral sheet.
function sheetFromResultsModel(name, model) {
  return {
    name,
    rows: [
      model.headers.map((h) => ({ v: String(h), s: "header" })),
      ...model.rows.map((row) => row.map(resultsCellType)),
    ],
    cols: model.cols,
    autofilter: model.headers.length ? model.autofilter : null,
  };
}

// The main sheet, then one sheet per entry of extraSheets = [{ name, model }].
function buildResultsSheets(model, extraSheets, mainName = "Recommendations") {
  return [
    sheetFromResultsModel(mainName, model),
    ...(extraSheets || []).map((s) => sheetFromResultsModel(s.name, s.model)),
  ];
}

const SERVICE_SHEET_NAMES = {
  compute: "Recommendations",
  database: "Database",
  kubernetes: "Kubernetes",
  storage: "Storage",
  serverless: "Serverless",
  "": "Unrecognised type",
};

// One sheet per kind of resource, compute first. A compute-only run is one
// "Recommendations" sheet of every row.
function buildServiceSheets(results) {
  if (!hasServiceRows(results)) {
    return [
      { name: "Recommendations", model: buildResultsSheetModel(results) },
    ];
  }
  return Object.entries(SERVICE_SHEET_NAMES)
    .map(([type, name]) => ({
      name,
      rows: results.filter((row) => resourceTypeOf(row) === type),
    }))
    .filter(({ rows }) => rows.length)
    .map(({ name, rows }) => ({ name, model: buildResultsSheetModel(rows) }));
}

function downloadResultsXlsx() {
  if (
    typeof processedResults === "undefined" ||
    !processedResults ||
    !processedResults.length
  ) {
    showToast(
      "No results to download. Please generate recommendations first.",
      "warning",
    );
    return;
  }
  const btn = document.getElementById("downloadResultsXlsxBtn");
  const restore = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Building…";
  }
  Promise.resolve()
    .then(() => {
      const ordered = resultsInPreviewOrder(processedResults);
      // The alternative picks are machine picks, so only sized rows are listed.
      const sized = ordered.filter(
        (row) => !isDatabaseRow(row) && !unsizedServiceReason(row),
      );
      const strategySheets = STRATEGY_SHEET_NAMES.map((name) => {
        const model = buildStrategySheetModel(sized, name);
        return model ? { name, model } : null;
      }).filter(Boolean);
      const [main, ...others] = buildServiceSheets(ordered);
      const extraSheets = [...others, ...strategySheets];
      const details = buildRunDetailsSheetModel(processedResults.runInfo);
      if (details) extraSheets.push({ name: "Run Details", model: details });
      return downloadXlsx(
        buildResultsSheets(main.model, extraSheets, main.name),
        { header: XLSX_HEADER_STYLE },
        exportFilename("instance_recommendations", "xlsx"),
      );
    })
    .catch((e) => {
      console.error("Results Excel export failed:", e);
      showToast(
        "Sorry — building the Excel file failed: " +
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
