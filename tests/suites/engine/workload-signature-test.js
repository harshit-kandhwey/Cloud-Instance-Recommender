// Workload signatures: a shape named only when the file carries both a typical and a
// high reading, with the readings it came from beside it.
const fs = require("fs");
const path = require("path");
const {
  REPO,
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
    "src/core/engine/resource-type.js",
    "src/core/engine/instance-selector-factory.js",
  ],
  label: "signature",
});

const signature = (cells) => {
  ctx.row = cells;
  return run("describeWorkloadSignature(row)");
};
const cpu = (values) =>
  Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k === "avg" ? "CPU Utilization" : `CPU Utilization ${k}`,
      String(v),
    ]),
  );

console.log("[shapes, at their boundaries]");
for (const [values, expected] of [
  [{ avg: 5, Peak: 20 }, "CPU: Idle (Average 5%, Peak 20%)"],
  [{ avg: 5, Peak: 21 }, "CPU: Steady (Average 5%, Peak 21%)"],
  [{ avg: 20, Peak: 80 }, "CPU: Bursty (Average 20%, Peak 80%)"],
  [{ avg: 21, Peak: 80 }, "CPU: Variable (Average 21%, Peak 80%)"],
  [{ avg: 70, Peak: 90 }, "CPU: Busy (Average 70%, Peak 90%)"],
  [{ avg: 30, Peak: 70 }, "CPU: Variable (Average 30%, Peak 70%)"],
  [{ avg: 31, Peak: 70 }, "CPU: Steady (Average 31%, Peak 70%)"],
  [{ avg: 50, p50: 10, p95: 90 }, "CPU: Bursty (p50 10%, p95 90%)"],
  [{ avg: 10, p95: 50, p99: 85 }, "CPU: Bursty (Average 10%, p99 85%)"],
]) {
  const got = signature(cpu(values));
  check(expected, got === expected, got);
}

console.log("[a reading of 0 is a reading]");
for (const [values, expected] of [
  [{ p50: 0, Peak: 95 }, "CPU: Bursty (p50 0%, Peak 95%)"],
  [{ avg: 0, Peak: 0 }, "CPU: Idle (Average 0%, Peak 0%)"],
]) {
  const got = signature(cpu(values));
  check(expected, got === expected, got);
}

console.log("[when it cannot be known]");
for (const [values, expected] of [
  [{}, ""],
  [{ avg: 40 }, "CPU: not determined (no p95, p99 or Peak)"],
  [{ Peak: 90 }, "CPU: not determined (no p50 or Average)"],
  [
    { avg: 60, Peak: 40 },
    "CPU: not determined, the readings contradict (Average 60%, Peak 40%)",
  ],
  [{ avg: "", Peak: 250 }, ""],
]) {
  const got = signature(cpu(values));
  check(expected || "blank", got === expected, got);
}
const both = signature({
  ...cpu({ avg: 10, Peak: 90 }),
  "Memory Utilization": "55",
  "Memory Utilization p95": "60",
});
check(
  "each dimension is described on its own",
  both ===
    "CPU: Bursty (Average 10%, Peak 90%); Memory: Steady (Average 55%, p95 60%)",
  both,
);

console.log("[agreement with the scale-out advisory]");
const core = fs.readFileSync(path.join(REPO, "src/shared/app-core.js"), "utf8");
const figure = (name) =>
  Number(new RegExp(`const ${name} = (\\d+);`).exec(core)?.[1]);
check(
  "Bursty uses the advisory's two figures",
  figure("SCALE_OUT_IDLE_P50_MAX") === run("SIGNATURE_IDLE_MAX") &&
    figure("SCALE_OUT_PEAK_MIN") === run("SIGNATURE_BURST_MIN"),
);

// A run writes the column, under a reserved name, on optimized runs only.
settles(async () => {
  run(`
    window._prewarmedSelectors = { aws: {
      initialize: async function () {},
      getLikeToLikeInstance: function () { return { instanceType: "x", alternatives: {} }; },
      getOptimizedInstance: function () { return { instanceType: "x", vCpus: 1, memory: 1, alternatives: {} }; },
    } };
  `);
  ctx.rows = [
    {
      "CPU Count": "2",
      "Memory (GB)": "4",
      "AWS Region": "us-east-1",
      "Workload Signature": "uploaded",
      ...cpu({ avg: 5, Peak: 10 }),
    },
  ];
  const sized = (optimized) =>
    run(
      `window.getInstanceRecommendationWithSelector(rows, ["aws"], { generateOptimized: ${optimized} })`,
    );
  const on = (await sized(true))[0];
  check(
    "an optimized run writes this run's signature, not the uploaded one",
    on["Workload Signature"] === "CPU: Idle (Average 5%, Peak 10%)",
    on["Workload Signature"],
  );
  const off = (await sized(false))[0];
  check(
    "a like-to-like run has no signature column",
    !("Workload Signature" in off),
  );

  const { ctx: page, run: inPage } = buildContext();
  page.results = [{ "VM Name": "a", "Workload Signature": "CPU: Idle" }];
  inPage("showResultsPreview(results)");
  check(
    "the table shows it",
    page._previewState.displayCols.includes("Workload Signature"),
  );

  if (state.failures) {
    console.error(`\nworkload-signature: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nworkload-signature: all checks passed");
    process.exitCode = 0;
  }
});
