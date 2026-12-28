// Styled .xlsx export of the results grid (companion to the CSV download).
//
// The same rows/columns as downloadResults(), written as a single-sheet
// workbook with a styled header row, autofilter, and auto column widths.
// Only the header row is styled — data cells stay plain so large exports
// stay small and fast. The spreadsheet engine is lazy-loaded on first click:
// the xlsx-js-style fork if available (enables the header fill/bold), else the
// plain community build already vendored for uploads (valid, unstyled).
//
// The sheet-model builder and cell-type detection are pure and unit-tested;
// the write step is a thin adapter over SheetJS.

const RESULTS_XLSX_HEADER_STYLE = {
  font: { bold: true, color: { rgb: "FFFFFF" } },
  fill: { fgColor: { rgb: "4C63D2" } },
  alignment: { horizontal: "left", vertical: "center" },
};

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

// A neutral sheet model → a SheetJS worksheet. Header styling applied only when
// the fork is the active engine (plain build ignores `.s`, still valid).
function sheetFromResultsModel(model, styled, XLSX) {
  const ws = {};
  const ncols = model.headers.length;

  model.headers.forEach((h, c) => {
    const cell = { t: "s", v: String(h) };
    if (styled) cell.s = RESULTS_XLSX_HEADER_STYLE;
    ws[XLSX.utils.encode_cell({ r: 0, c })] = cell;
  });
  model.rows.forEach((row, r) => {
    for (let c = 0; c < ncols; c++) {
      ws[XLSX.utils.encode_cell({ r: r + 1, c })] = resultsCellType(row[c]);
    }
  });

  ws["!ref"] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: model.rows.length, c: Math.max(0, ncols - 1) },
  });
  ws["!cols"] = model.cols;
  if (ncols) ws["!autofilter"] = { ref: model.autofilter };
  return ws;
}

// Neutral model → SheetJS workbook. The main "Recommendations" sheet, then one
// sheet per alternative strategy (extraSheets = [{ name, model }]).
function buildResultsWorkbook(
  model,
  styled,
  XLSX,
  extraSheets,
  mainName = "Recommendations",
) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    sheetFromResultsModel(model, styled, XLSX),
    mainName,
  );
  (extraSheets || []).forEach(({ name, model: m }) => {
    XLSX.utils.book_append_sheet(
      wb,
      sheetFromResultsModel(m, styled, XLSX),
      name,
    );
  });
  return wb;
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

// Lazy engine load: styling fork first, plain community build as fallback.
let _resultsXlsxPromise = null;
function loadResultsXlsxScript(src) {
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
function ensureResultsXlsx() {
  if (_resultsXlsxPromise) return _resultsXlsxPromise;
  // Reuse an already-loaded engine only if it can style (the fork sets
  // style_version). If just the plain upload build is present we still load the
  // fork, since the results export is meant to be styled.
  if (window.XLSX && window.XLSX.style_version != null) {
    window._xlsxWriter = window.XLSX;
    _resultsXlsxPromise = Promise.resolve({ styled: true });
    return _resultsXlsxPromise;
  }
  // Capture the engine this path loaded. The bare global is not stable: an
  // .xlsx UPLOAD loads the full build (the only one safe to parse with — see
  // ensureXlsxLoaded in ingest.js) and overwrites window.XLSX, which would
  // silently strip the styling from a later export.
  // "js/vendor/..." is relative to the PAGE (repo root), not to this
  // module's own location — track wherever the calling page actually sits.
  _resultsXlsxPromise = loadResultsXlsxScript("js/vendor/xlsx-js-style.min.js")
    .then(() => {
      window._xlsxWriter = window.XLSX;
      return { styled: true };
    })
    .catch(() =>
      loadResultsXlsxScript("js/vendor/xlsx.full.min.js").then(() => {
        window._xlsxWriter = window.XLSX;
        return { styled: false };
      }),
    )
    .catch((err) => {
      // Both engines failed — drop the cached rejection so a later click retries.
      _resultsXlsxPromise = null;
      throw err;
    });
  return _resultsXlsxPromise;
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
  ensureResultsXlsx()
    .then((info) => {
      const XLSXW = window._xlsxWriter || window.XLSX;
      if (!XLSXW) throw new Error("spreadsheet engine unavailable");
      const ordered = resultsInPreviewOrder(processedResults);
      // The alternative picks are machine picks, so only sized rows are listed.
      const sized = ordered.filter((row) => !unsizedServiceReason(row));
      const strategySheets = STRATEGY_SHEET_NAMES.map((name) => {
        const model = buildStrategySheetModel(sized, name);
        return model ? { name, model } : null;
      }).filter(Boolean);
      const [main, ...others] = buildServiceSheets(ordered);
      const extraSheets = [...others, ...strategySheets];
      const details = buildRunDetailsSheetModel(processedResults.runInfo);
      if (details) extraSheets.push({ name: "Run Details", model: details });
      const wb = buildResultsWorkbook(
        main.model,
        !!info.styled,
        XLSXW,
        extraSheets,
        main.name,
      );
      const fname = exportFilename("instance_recommendations", "xlsx");
      XLSXW.writeFile(wb, fname);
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
