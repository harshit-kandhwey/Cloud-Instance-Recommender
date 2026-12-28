// Report metadata: what a run records about itself, and that the print report and the
// workbook show that record rather than the controls as they are now.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { REPO, buildContext, makeChecker, settles } = require("../harness");

const { check, state } = makeChecker();

const { ctx, run } = buildContext();
const XLSX_EXPORT = "src/features/xlsx-export.js";
vm.runInContext(fs.readFileSync(path.join(REPO, XLSX_EXPORT), "utf8"), ctx, {
  filename: XLSX_EXPORT,
});

const value = (info, item) => (info.find(([k]) => k === item) || [])[1];

ctx.options = {
  generateLikeToLike: true,
  generateOptimized: true,
  utilizationStatistic: "p95",
  cpuBased: true,
  cpuDownsizeMax: 30,
  cpuUpsizeMin: 70,
  memoryBased: false,
  currentGenerationOnly: true,
  restrictProcessorManufacturers: false,
  selectedProcessorManufacturers: ["Intel"],
  restrictMainFamilies: true,
  selectedMainFamilies: ["m", "r"],
  excludeTypes: [{ provider: "aws", type: "Graviton" }],
  ruleDefaultEnv: "Dev",
  userRules: [{}, {}],
};
ctx.rows = [
  { "AWS Region": "us-east-1" },
  { "AWS Region": "eu-west-1" },
  { "AWS Region": "us-east-1" },
];
ctx.AWS_DATA_DATE = "2026-12-01";
ctx.AWS_PRICE_DATE = "";

console.log("[what a run records]");
const info = run(`describeRun(options, ["aws"], rows, {})`);
for (const [item, expected] of [
  ["Providers", "AWS"],
  ["Recommendation types", "Like-to-Like, Optimized"],
  ["Rows", "3"],
  ["Sized against", "p95"],
  ["CPU right-sizing", "Downsize at or below 30%, upsize above 70%"],
  ["Memory right-sizing", "Off"],
  [
    "Filters",
    "current generation only: yes; families and series: m, r; excluded: AWS Graviton",
  ],
  ["Page defaults", "ENV Dev"],
  ["Custom rules", "2"],
  ["AWS regions", "us-east-1, eu-west-1"],
  ["AWS instance data as of", "2026-12-01"],
  ["AWS prices as of", "Not recorded"],
]) {
  check(
    `${item}: ${expected}`,
    value(info, item) === expected,
    value(info, item),
  );
}
const like = run(
  `describeRun({ generateLikeToLike: true }, ["aws"], rows, {})`,
);
check(
  "a like-to-like run claims no sizing basis",
  value(like, "Sized against") === undefined &&
    value(like, "Filters") === "None",
);

const unticked = run(
  `describeRun({ selectedMainFamilies: ["m"], selectedProcessorManufacturers: ["Intel"] }, ["aws"], rows, {})`,
);
check(
  "a selection whose filter is off is not reported as applied",
  value(unticked, "Filters") === "None",
  value(unticked, "Filters"),
);

console.log("[the policy a run used]");
ctx.used = run(`JSON.parse(JSON.stringify(DEFAULT_SIZING_POLICY))`);
const shipped = run(
  `describeRun({ generateOptimized: true }, ["aws"], rows, { sizingPolicy: used })`,
);
check(
  "an unchanged policy reads as the shipped defaults",
  value(shipped, "Sizing policy") === "Shipped defaults",
  value(shipped, "Sizing policy"),
);
ctx.used.memoryCeiling = "p99";
const changed = run(
  `describeRun({ generateOptimized: true }, ["aws"], rows, { sizingPolicy: used })`,
);
check(
  "a changed policy names what changed",
  value(changed, "Sizing policy") ===
    "Changed from the defaults: Memory cap p95 → p99",
  value(changed, "Sizing policy"),
);

console.log("[where it shows]");
ctx.results = [{ "VM Name": "a", "AWS Like-to-Like Instance": "m5.large" }];
check(
  "results with no record get no block",
  !run(`buildExecutiveReport(results)`).includes("About this run") &&
    run(`buildRunDetailsSheetModel(results.runInfo)`) === null,
);
run(`results.runInfo = [["AWS regions", "<img src=x>"]]`);
const html = run(`buildExecutiveReport(results)`);
check(
  "the print report shows it, escaped",
  html.includes("About this run") &&
    html.includes("&lt;img") &&
    !html.includes("<img"),
);
const model = run(`buildRunDetailsSheetModel(results.runInfo)`);
check(
  "the workbook sheet has one row per item",
  model.headers.join() === "Item,Value" &&
    model.rows.length === 1 &&
    JSON.stringify(model.rows).includes("AWS regions") &&
    JSON.stringify(model.rows).includes("<img src=x>"),
);

// A generated run carries the record on the results array and on no row.
settles(async () => {
  console.log("[a generated run]");
  run(`
    document.querySelector = () => ({ value: "like-to-like" });
    selectedProviders = ["aws"];
    csvData = [{ "CPU Count": "2", "Memory (GB)": "4", "AWS Region": "us-east-1" }];
    runRecommendationBatch = async () => [{ "AWS Like-to-Like Instance": "t3.medium" }];
    buildSourceArchitectures = async () => ({});
  `);
  await run(`processRecommendations()`);
  const recorded = run(`processedResults.runInfo`);
  check(
    "the run records its providers, rows and regions",
    !!recorded &&
      value(recorded, "Rows") === "1" &&
      value(recorded, "AWS regions") === "us-east-1",
    JSON.stringify(recorded),
  );
  check(
    "no row carries it",
    run(`Object.keys(processedResults[0]).join()`) ===
      "AWS Like-to-Like Instance",
  );

  if (state.failures) {
    console.error(`\nrun-details: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nrun-details: all checks passed");
    process.exitCode = 0;
  }
});
