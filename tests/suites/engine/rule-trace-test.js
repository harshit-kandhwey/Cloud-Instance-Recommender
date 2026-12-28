// The rule trace: written only on a debug run (?debug), in the order things ran, and
// shown in the table only when the run wrote it.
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
    "src/providers/aws/aws-data.js",
    "src/providers/aws/regions/us_east_1.js",
  ],
  label: "rule-trace",
});

async function size(options) {
  ctx.rows = [
    {
      "CPU Count": "4",
      "Memory (GB)": "16",
      "AWS Region": "us-east-1",
      ENV: "Production",
      Workload: "Database",
    },
  ];
  ctx.opts = options;
  const out = await run(
    `window.getInstanceRecommendationWithSelector(rows, ["aws"], opts)`,
  );
  return out[0];
}

settles(async () => {
  console.log("[off by default]");
  const plain = await size({});
  check(
    "an ordinary run has no trace column",
    !Object.keys(plain).some((k) => k.endsWith(" Trace")),
  );

  console.log("[debug run]");
  const row = await size({ ruleTrace: true });
  const trace = row["AWS Like-to-Like Trace"] || "";
  const steps = trace.split(" > ");
  check(
    "it starts from the region and names the pick first in the order",
    /^\d+ in region$/.test(steps[0]) &&
      steps.at(-1).startsWith(`order: ${row["AWS Like-to-Like Instance"]}, `),
    trace,
  );
  const at = (start) => steps.findIndex((s) => s.startsWith(start));
  check(
    "filters come before rules, rules in the order they ran",
    at("smaller than ") > 0 &&
      at("1a: ") > at("smaller than ") &&
      at("1b: ") > at("1a: ") &&
      at("Workload: database preference") > at("1b: "),
    trace,
  );
  check(
    "a rule that removed nothing is still traced, and is not an exclusion",
    trace.includes("Workload: database preference") &&
      !row["AWS Like-to-Like Exclusions"].includes("Workload:"),
    row["AWS Like-to-Like Exclusions"],
  );
  check("no price in the trace", !/\$|price|\d\.\d{3}/i.test(trace), trace);

  console.log("[the URL switch and the table]");
  const { ctx: page, run: inPage } = buildContext();
  const asked = (search) => {
    page.location = { search, pathname: "/aws.html" };
    return inPage("ruleTraceAsked()");
  };
  check(
    "?debug and ?debug=1 ask for it, alone or with other parameters",
    asked("?debug") && asked("?debug=1") && asked("?a=2&debug"),
  );
  check(
    "no parameter, debug=0 and a look-alike do not",
    !asked("") && !asked("?debug=0") && !asked("?nodebug"),
  );
  const shown = (extra) => {
    page.results = [
      { "VM Name": "a", "AWS Like-to-Like Instance": "m5.large", ...extra },
    ];
    inPage("showResultsPreview(results)");
    return page._previewState.displayCols;
  };
  check(
    "the table shows the trace of a debug run",
    shown({ "AWS Like-to-Like Trace": "x" }).includes("AWS Like-to-Like Trace"),
  );
  check(
    "an uploaded column that only ends in Trace is not shown as one",
    !shown({ "Stack Trace": "x" }).includes("Stack Trace"),
  );

  if (state.failures) {
    console.error(`\nrule-trace: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nrule-trace: all checks passed");
    process.exitCode = 0;
  }
});
