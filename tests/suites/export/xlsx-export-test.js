// Results .xlsx export verification (src/features/xlsx-export.js):
//   - resultsColToA1 column-letter math
//   - resultsCellType numeric detection (bounded, string fallback)
//   - buildResultsSheetModel: headers/rows/col-widths/autofilter range
//   - write smoke via the vendored writer: header style applied, numeric cells
//     typed, and a write→read round-trip preserves data
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { REPO } = require("../harness");

const toasts = [];
const sandbox = {
  Blob,
  TextEncoder,
  console: { log: () => {}, warn: () => {}, error: () => {} },
  setTimeout,
  clearTimeout,
  document: {
    createElement: () => ({}),
    head: { appendChild: () => {} },
    getElementById: () => null,
  },
  showToast: (msg, kind) => toasts.push({ msg, kind }),
};
sandbox.window = sandbox;
const ctx = vm.createContext(sandbox);
const load = (rel) =>
  vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
    filename: rel,
  });
const run = (expr) =>
  vm.runInContext(expr, ctx, { filename: "xlsx-export-test" });

load("src/features/xlsx-writer.js");
load("src/features/xlsx-export.js");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.log(`  FAIL: ${name}${detail ? "\n        " + detail : ""}`);
  }
}

// ── Column-letter math ──────────────────────────────────────────────────────
check(
  "resultsColToA1 A/Z/AA/AB/AZ/BA",
  run('[0,25,26,27,51,52].map(resultsColToA1).join(",")') === "A,Z,AA,AB,AZ,BA",
  run('[0,25,26,27,51,52].map(resultsColToA1).join(",")'),
);

// ── Numeric detection ───────────────────────────────────────────────────────
const ct = (v) => run(`JSON.stringify(resultsCellType(${JSON.stringify(v)}))`);
check("cell type: empty string → text", ct("") === '{"t":"s","v":""}', ct(""));
check(
  "cell type: integer string → number",
  ct("16") === '{"t":"n","v":16}',
  ct("16"),
);
check(
  "cell type: decimal string → number",
  ct("3.5") === '{"t":"n","v":3.5}',
  ct("3.5"),
);
check(
  "cell type: negative → number",
  ct("-4") === '{"t":"n","v":-4}',
  ct("-4"),
);
check(
  "cell type: instance name → text",
  ct("m6g.xlarge") === '{"t":"s","v":"m6g.xlarge"}',
  ct("m6g.xlarge"),
);
check(
  "cell type: 16-digit id stays text (precision guard)",
  ct("1234567890123456") === '{"t":"s","v":"1234567890123456"}',
  ct("1234567890123456"),
);
check("cell type: number value → number", ct(8) === '{"t":"n","v":8}', ct(8));
check(
  "cell type: NaN → text (not an invalid numeric cell)",
  run("JSON.stringify(resultsCellType(NaN))") === '{"t":"s","v":"NaN"}',
  run("JSON.stringify(resultsCellType(NaN))"),
);
check(
  "cell type: Infinity → text",
  run("JSON.stringify(resultsCellType(Infinity))") ===
    '{"t":"s","v":"Infinity"}',
  run("JSON.stringify(resultsCellType(Infinity))"),
);
check(
  "cell type: zero-padded integer stays text — a leading zero is an identifier, not a number",
  ct("0001") === '{"t":"s","v":"0001"}',
  ct("0001"),
);
check(
  "cell type: bare zero is still a number",
  ct("0") === '{"t":"n","v":0}',
  ct("0"),
);
check(
  "cell type: a decimal below one (0.5) is still a number, not mistaken for zero-padded",
  ct("0.5") === '{"t":"n","v":0.5}',
  ct("0.5"),
);
check(
  "cell type: zero-padded decimal (00.5) stays text",
  ct("00.5") === '{"t":"s","v":"00.5"}',
  ct("00.5"),
);

// ── Sheet model ─────────────────────────────────────────────────────────────
run(
  `__r = [
    { "VM Name": "web-01", CPU: "4", "AWS Instance": "m6g.large" },
    { "VM Name": "db-server-01", CPU: "16", "AWS Instance": "No Match" }
  ];
   __m = buildResultsSheetModel(__r);`,
);
check(
  "model headers preserve input column order",
  run('__m.headers.join("|")') === "VM Name|CPU|AWS Instance",
  run('__m.headers.join("|")'),
);
check(
  "model rows carry values in column order",
  run('__m.rows[1].join("|")') === "db-server-01|16|No Match",
  run('__m.rows[1].join("|")'),
);
check(
  "col widths fit the widest cell (clamped)",
  run("__m.cols[0].wch") === "db-server-01".length + 2 &&
    run("__m.cols[1].wch") === 8,
  run("JSON.stringify(__m.cols)"),
);
check(
  "autofilter spans header + all data rows",
  run("__m.autofilter") === "A1:C3",
  run("__m.autofilter"),
);
check(
  "empty results → no columns, degenerate filter",
  run("buildResultsSheetModel([]).headers.length") === 0 &&
    run("buildResultsSheetModel([]).autofilter") === "A1:A1",
);

// ── Write smoke (vendored writer) ───────────────────────────────────────────
console.log("[xlsx write smoke — vendored writer]");
load("js/vendor/write-excel-file.min.js");
load("js/vendor/xlsx.full.min.js");
// Builds real bytes, then reads them back into __wb with the upload parser.
const writeAndRead = async (sheetsExpr) => {
  const blob = await run(
    `buildXlsx(writeXlsxFile, ${sheetsExpr}, { header: XLSX_HEADER_STYLE }).toBlob()`,
  );
  sandbox.__b64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
  run('__wb = XLSX.read(__b64, { type: "base64", cellStyles: true });');
};

async function writeChecks() {
  await writeAndRead("buildResultsSheets(__m)");
  check(
    "single sheet named Recommendations",
    run('__wb.SheetNames.join("|")') === "Recommendations",
    run('__wb.SheetNames.join("|")'),
  );
  check(
    "header cell A1 carries the fill style",
    run('__wb.Sheets["Recommendations"]["A1"].s.fgColor.rgb') === "4C63D2",
    run('JSON.stringify(__wb.Sheets["Recommendations"]["A1"].s)'),
  );
  check(
    "numeric CPU cell is typed as a number",
    run('((__wb.Sheets["Recommendations"] || {})["B3"] || {}).t') === "n" &&
      run('((__wb.Sheets["Recommendations"] || {})["B3"] || {}).v') === 16,
  );
  run(
    "__back = XLSX.utils.sheet_to_json(__wb.Sheets.Recommendations, { header: 1 });",
  );
  check(
    "round-trip read preserves the header row",
    run('(__back[0] || []).join(",")') === "VM Name,CPU,AWS Instance",
    run("JSON.stringify(__back[0])"),
  );
  check(
    "round-trip read preserves a numeric value as a number",
    run("(__back[2] || [])[1]") === 16,
    run("JSON.stringify(__back[2])"),
  );
  await writeAndRead("buildResultsSheets(buildResultsSheetModel([]))");
  check(
    "an empty model writes a sheet with no filter",
    run('__wb.Sheets.Recommendations["!autofilter"]') === undefined,
  );
}

// ── Alternative-strategy sheets ─────────────────────────────────────────────
// A run carrying the alternative columns gets one sheet per strategy, each a
// focused view (identity columns + one pick column per provider).
console.log("[per-strategy sheets]");
run(
  `__ra = [
    { "VM Name": "web-01", "CPU Count": "4", "Memory (GB)": "16",
      "AWS Like-to-Like Instance": "m6g.xlarge",
      "AWS Most Cost Optimized": "m6g.xlarge (4/16)",
      "AWS Workload Based": "r6g.xlarge (4/32)",
      "AWS Newest Generation": "m8g.xlarge (4/16)",
      "AWS Best Network": "m5.large (4/8)" },
    { "VM Name": "db-01", "CPU Count": "8", "Memory (GB)": "32",
      "AWS Like-to-Like Instance": "No Match",
      "AWS Most Cost Optimized": "",
      "AWS Workload Based": "",
      "AWS Newest Generation": "",
      "AWS Best Network": "" }
  ];`,
);
check(
  "STRATEGY_SHEET_NAMES (the real export list) includes Best Network",
  run("STRATEGY_SHEET_NAMES.includes('Best Network')"),
  run("JSON.stringify(STRATEGY_SHEET_NAMES)"),
);
check(
  "buildStrategySheetModel projects identity + the one strategy column",
  run(
    '__sm = buildStrategySheetModel(__ra, "Most Cost Optimized"); __sm.headers.join("|")',
  ) === "VM Name|CPU Count|Memory (GB)|AWS Most Cost Optimized",
  run('__sm.headers.join("|")'),
);
check(
  "the strategy sheet carries the per-row pick",
  run('(((__sm || {}).rows || [])[0] || []).join("|")') ===
    "web-01|4|16|m6g.xlarge (4/16)",
  run("JSON.stringify((__sm || {}).rows)"),
);
check(
  "a run with no alternative columns yields no strategy model",
  run(
    'buildStrategySheetModel([{ "VM Name": "x" }], "Most Cost Optimized")',
  ) === null,
);
async function strategyChecks() {
  await writeAndRead(
    `buildResultsSheets(buildResultsSheetModel(__ra), STRATEGY_SHEET_NAMES
     .map((name) => ({ name, model: buildStrategySheetModel(__ra, name) }))
     .filter((s) => s.model))`,
  );
  run("__wb2 = __wb;");
  check(
    "the workbook adds one sheet per strategy after Recommendations, sourced from the real STRATEGY_SHEET_NAMES list",
    run('__wb2.SheetNames.join("|")') ===
      "Recommendations|Most Cost Optimized|Workload Based|Newest Generation|Best Network",
    run('__wb2.SheetNames.join("|")'),
  );
  check(
    "the Best Network sheet holds its pick cell",
    run('((__wb2.Sheets["Best Network"] || {})["D2"] || {}).v') ===
      "m5.large (4/8)",
    run('JSON.stringify(__wb2.Sheets["Best Network"])'),
  );
  check(
    "a strategy sheet holds its pick cell",
    run('((__wb2.Sheets["Workload Based"] || {})["D2"] || {}).v') ===
      "r6g.xlarge (4/32)",
    run(
      '__wb2.Sheets["Workload Based"]["D2"] && __wb2.Sheets["Workload Based"]["D2"].v',
    ),
  );
}

// ── downloadResultsXlsx: the null guard matches downloads.js/scenario-compare.js ──
// A stale flow can leave processedResults explicitly null (not just undefined);
// the original guard only tested `.length`, which throws on null instead of
// toasting.
toasts.length = 0;
run("processedResults = null;");
run("downloadResultsXlsx();");
check(
  "a null processedResults toasts instead of throwing",
  toasts.length === 1 && /No results to download/.test(toasts[0].msg),
  JSON.stringify(toasts),
);

// A build that never settles must not pass by letting the process drain.
process.exitCode = 1;
writeChecks()
  .then(strategyChecks)
  .catch((e) => check("the write checks ran", false, String(e && e.stack)))
  .then(() => {
    // process.exitCode, not process.exit(): exit() can truncate buffered stdout
    // when it is a pipe (the CI case), dropping the FAIL: lines the run just wrote.
    if (failures) {
      console.log(`\n${failures} check(s) failed`);
      process.exitCode = 1;
    } else {
      process.exitCode = 0;
      console.log("xlsx-export-test: all checks passed");
    }
  });
