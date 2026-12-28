// Impact columns: how much smaller or larger the Optimized pick is than the machine
// today. Blank where there is no pick, because 0 would read as "no change".
const {
  buildContext,
  buildEngineContext,
  makeChecker,
  settles,
} = require("../harness");

const { check, state } = makeChecker();

const { run, ctx } = buildEngineContext({
  scripts: [
    "src/shared/storage-keys.js",
    "src/core/rules/rule-engine.js",
    "src/core/engine/base-instance-selector.js",
    "src/providers/aws/aws-instance-selector.js",
    "src/core/engine/resource-type.js",
    "src/core/engine/instance-selector-factory.js",
  ],
  label: "impact",
});

const COLS = [
  "AWS Optimized CPU Reduction %",
  "AWS Optimized Memory Reduction %",
  "AWS Optimized Impact",
];

async function size(pick, row = {}) {
  ctx.pick = pick;
  run(`
    window._prewarmedSelectors = { aws: {
      initialize: async function () {},
      getLikeToLikeInstance: function () { return { instanceType: "x", vCpus: 4, memory: 16, alternatives: {} }; },
      getOptimizedInstance: function () { return { ...pick, alternatives: {} }; },
    } };
  `);
  ctx.rows = [
    {
      "CPU Count": "4",
      "Memory (GB)": "16",
      "CPU Utilization": "50",
      "AWS Region": "us-east-1",
      ...row,
    },
  ];
  const out = await run(
    `window.getInstanceRecommendationWithSelector(rows, ["aws"], { generateOptimized: true })`,
  );
  return out[0];
}
const cells = (row) => COLS.map((c) => row[c]).join(" | ");

settles(async () => {
  console.log("[figures and category]");
  for (const [vCpus, memory, expected] of [
    [2, 8, "50 | 50 | Reduction"],
    [4, 8, "0 | 50 | Reduction"],
    [8, 32, "-100 | -100 | Increase"],
    [4, 32, "0 | -100 | Increase"],
    [2, 32, "50 | -100 | Mixed"],
    [4, 16, "0 | 0 | No change"],
    [3, 15, "25 | 6.3 | Reduction"],
  ]) {
    const row = await size({ instanceType: "p", vCpus, memory });
    check(
      `${vCpus} vCPU / ${memory} GiB reads ${expected}`,
      cells(row) === expected,
      cells(row),
    );
  }

  console.log("[no pick, no figure]");
  const none = await size({
    instanceType: "No data available",
    vCpus: 0,
    memory: 0,
  });
  check("an unmatched row is blank", cells(none) === " |  | ", cells(none));
  const unread = await size(
    { instanceType: "p", vCpus: 2, memory: 8 },
    { "CPU Utilization": "" },
  );
  check(
    "a row with no utilization is blank",
    cells(unread) === " |  | ",
    cells(unread),
  );
  const missing = await size(
    { instanceType: "p", vCpus: 2, memory: 8 },
    { "CPU Count": "" },
  );
  check(
    "a row with no size is blank",
    cells(missing) === " |  | ",
    cells(missing),
  );

  console.log("[the table]");
  const { ctx: page, run: inPage } = buildContext();
  page.results = [
    {
      "VM Name": "a",
      "AWS Optimized Instance": "m5.large",
      "AWS Optimized CPU Reduction %": 50,
      "AWS Optimized Memory Reduction %": 50,
      "AWS Optimized Impact": "Reduction",
    },
  ];
  inPage("showResultsPreview(results)");
  const shown = page._previewState.displayCols.join();
  check(
    "all three are shown",
    COLS.every((c) => shown.includes(c)),
    shown,
  );

  if (state.failures) {
    console.error(`\nimpact-columns: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nimpact-columns: all checks passed");
    process.exitCode = 0;
  }
});
