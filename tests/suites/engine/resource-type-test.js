// Resource Type (4.0 step 24): a row is sized as a VM only when it says it is one (or
// says nothing). Every other row keeps the result schema, is not sized, says why, and
// stays out of the figures that describe VMs.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const {
  REPO,
  buildContext,
  buildEngineContext,
  makeChecker,
  settles,
} = require("../harness");

const { check, state } = makeChecker();
const json = (v) => JSON.stringify(v);

const ENGINE_SCRIPTS = [
  "src/shared/storage-keys.js",
  "src/core/rules/rule-engine.js",
  "src/core/rules/user-rules.js",
  "src/core/engine/resource-type.js",
  "src/core/engine/base-instance-selector.js",
  "src/providers/aws/aws-instance-selector.js",
  "src/core/engine/instance-selector-factory.js",
  "src/shared/app-core.js",
];

const STUB_SELECTOR = `
  window._prewarmedSelectors = { aws: {
    initialize: async function () {},
    getLikeToLikeInstance: function () { return { instanceType: "m5.large", familyName: "General purpose", vCpus: 2, memory: 8, price: 0.2, alternatives: {}, rulesApplied: "" }; },
    getOptimizedInstance: function () { return { instanceType: "t3.small", familyName: "General purpose", vCpus: 2, memory: 2, price: 0.1, alternatives: {}, rulesApplied: "" }; },
  } };
`;

const vmRow = (name, extra = {}) => ({
  "VM Name": name,
  "Resource Type": "",
  "CPU Count": "4",
  "Memory (GB)": "16",
  "CPU Utilization": "10",
  "AWS Region": "us-east-1",
  ...extra,
});

// ── the reader ──────────────────────────────────────────────────────────────────
{
  const { ctx, run } = buildEngineContext({
    scripts: ["src/core/engine/resource-type.js"],
  });
  const typeOf = (value) => {
    ctx.row = { "Resource Type": value };
    return run("resourceTypeOf(row)");
  };
  check(
    "blank, absent, compute and vm are compute",
    typeOf("") === "compute" &&
      run("resourceTypeOf({})") === "compute" &&
      typeOf(" Compute ") === "compute" &&
      typeOf("VM") === "compute",
  );
  check(
    "the four services are recognised",
    ["Database", "kubernetes", "STORAGE", "serverless"].every(
      (v) => typeOf(v) === v.toLowerCase(),
    ),
  );
  check(
    "an unknown value, an inherited name included, is never compute",
    ["Virtual Machine", "constructor", "__proto__", "db"].every(
      (v) => typeOf(v) === "",
    ),
  );
}

const APP_SCRIPTS_FOR = (ctx) => (rel) =>
  vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
    filename: rel,
  });

settles(async () => {
  // ── the run ───────────────────────────────────────────────────────────────────
  const { ctx, run } = buildEngineContext({ scripts: ENGINE_SCRIPTS });
  run(STUB_SELECTOR);
  ctx.rows = [
    vmRow("app"),
    vmRow("db", { "Resource Type": "database" }),
    vmRow("odd", { "Resource Type": "Virtual Machine" }),
  ];
  ctx.options = {
    generateLikeToLike: true,
    generateOptimized: true,
    utilizationStatistic: "avg",
    userRules: [
      {
        id: "r1",
        enabled: true,
        when: { dimension: "os", value: "" },
        action: "exclude",
        tokens: ["t2"],
      },
    ],
  };
  run(`normalizeUserRules = (rules) => rules`);
  run(
    `_matchUserRules = () => ({ excludeTokens: ["t2"], includeOnlyTokens: [], fired: ["USER-RULE"] })`,
  );
  const results = await run(
    `getInstanceRecommendationWithSelector(rows, ["aws"], options)`,
  );
  const [compute, database, odd] = results;
  check(
    "the compute row is sized as before",
    compute["AWS Like-to-Like Instance"] === "m5.large" &&
      compute["AWS Optimized Instance"] === "t3.small" &&
      compute["AWS Rules Applied"] === "USER-RULE",
    json(compute),
  );
  check(
    "a database row is not sized, in either pass",
    database["AWS Like-to-Like Instance"] === "Not sized" &&
      database["AWS Optimized Instance"] === "Not sized" &&
      database["AWS No Match Reason"].includes("DB Engine is blank"),
    json(database),
  );
  check(
    "it carries no sizing basis and no rule label",
    database["Sized On"] === "" && database["AWS Rules Applied"] === "",
    json(database),
  );
  check(
    "an unrecognised type is not sized and the reason names it",
    odd["AWS Like-to-Like Instance"] === "Not sized" &&
      odd["AWS No Match Reason"].includes('"Virtual Machine"'),
    json(odd),
  );
  check(
    "every row has the same columns",
    new Set(results.map((r) => Object.keys(r).sort().join("|"))).size === 1,
  );
  check(
    "only the compute row is in the savings figure",
    results.priceSavings.AWS.rows === 1,
    json(results.priceSavings),
  );
  check("Not sized counts as no match", run(`isNoMatchValue("Not sized")`));

  // ── the upload ────────────────────────────────────────────────────────────────
  {
    const { run: page, elements, ctx: app } = buildContext();
    const headers = (h) =>
      page(`autoMatchHeaders(${json(h)}).mapping["${h[0]}"]`);
    check(
      "the column is matched on its own header",
      headers(["resource type", "CPU Count", "Memory (GB)"]) ===
        "Resource Type",
    );
    check(
      "and on no near spelling",
      headers(["ResourceType", "CPU Count", "Memory (GB)"]) === undefined,
    );
    check(
      "a mapping saved before the column existed is not replayed",
      page(
        `readSavedMapping({ v: 2, mapping: { A: "VM Name" }, units: {} })`,
      ) === null,
    );

    page(
      `applyIngest(["Resource Type", "CPU Count"], [{ "Resource Type": "database", "CPU Count": "2" }], { "CPU Count": "CPU Count" })`,
    );
    check(
      "a Resource Type column the user unmapped is not read",
      page(`resourceTypeOf(csvData[0])`) === "compute" &&
        page(`csvData[0]["Resource Type (not used)"]`) === "database",
      json(page("csvData")),
    );

    page(`ingestRows(["VM Name", "Resource Type", "CPU Count", "Memory (GB)"], [
      { "VM Name": "a", "Resource Type": "", "CPU Count": "2", "Memory (GB)": "4" },
      { "VM Name": "a", "Resource Type": "database", "CPU Count": "", "Memory (GB)": "" },
      { "VM Name": "b", "Resource Type": "<img src=x>", "CPU Count": "2", "Memory (GB)": "4" },
    ])`);
    let report = app.window._inputHygiene;
    check(
      "a row that is not compute is not reported for CPU or memory",
      report.issues.every((i) => !/CPU count|Memory is/.test(i.label)),
      json(report.issues),
    );
    check(
      "a database sharing a VM's name is not a duplicate of it",
      report.duplicates.length === 0,
      json(report.duplicates),
    );
    const html = elements.inputHygieneSection.innerHTML;
    check(
      "the unknown value is asked about, escaped, by index",
      html.includes("What are these resources?") &&
        !html.includes("<img") &&
        html.includes("treatResourceTypeAsCompute"),
      html.slice(0, 300),
    );

    const token = app.window._ingestToken;
    page(`treatResourceTypeAsCompute(0)`);
    check(
      "the answer is written to the rows and the source rows",
      page(`csvData[2]["Resource Type"]`) === "compute" &&
        app.window._lastIngest.rows[2]["Resource Type"] === "compute" &&
        app.window._ingestToken === token + 1,
    );
    check(
      "and the question goes away",
      app.window._inputHygiene.unknownResourceTypes.length === 0,
    );

    page(`keepResourceTypesUnsized()`);
    page(`ingestRows(["Resource Type", "CPU Count", "Memory (GB)"], [
      { "Resource Type": "queue", "CPU Count": "2", "Memory (GB)": "4" },
    ])`);
    report = app.window._inputHygiene;
    check(
      "a dismissal does not carry to the next file",
      report.unknownResourceTypes.length === 1,
    );
  }

  // ── what describes VMs ────────────────────────────────────────────────────────
  {
    const { run: page, ctx: app, toasts, downloads } = buildContext();
    const load = APP_SCRIPTS_FOR(app);
    app.addEventListener = () => {};
    load("src/features/xlsx-writer.js");
    load("src/features/portfolio.js");
    load("src/features/xlsx-export.js");
    load("src/features/scenario-compare.js");
    load("src/features/fleet-snapshots.js");

    const resultRow = (name, type, instance) => ({
      "VM Name": name,
      "App Name": "shop",
      "Resource Type": type,
      "CPU Count": "8",
      "Memory (GB)": "32",
      "CPU Utilization p50": "5",
      "CPU Utilization Peak": "95",
      "AWS Region": "us-east-1",
      "AWS Like-to-Like Instance": instance,
    });
    app.mixed = [
      resultRow("web", "", "m5.2xlarge"),
      resultRow("orders", "database", "Not sized"),
    ];

    const [summary] = page(`getAppSummary(mixed)`);
    check(
      "the app rollup totals count compute rows only",
      summary.vms === 2 && summary.vcpus === 8 && summary.memory === 32,
      json(summary),
    );
    page(`processedResults = mixed; downloadAppSummary()`);
    const csv = downloads.at(-1).blob.content;
    check(
      "and the export names what is outside them",
      csv.includes("Not in CPU/Memory Totals") && csv.includes("database 1"),
      csv,
    );
    page(`downloadAWSBulkTemplate("l2l")`);
    const bulk = downloads.at(-1).blob.content;
    check(
      "the calculator template leaves them out and says how many",
      bulk.includes("web") &&
        !bulk.includes("orders") &&
        toasts.some((t) => t.message.startsWith("1 row that is not compute")),
      json(toasts),
    );

    app.partly = [
      resultRow("web", "", "m5.2xlarge"),
      resultRow("lost", "", "No data available"),
    ];
    const before = toasts.length;
    page(`processedResults = partly; downloadAWSBulkTemplate("l2l")`);
    const partlyCsv = downloads.at(-1).blob.content;
    check(
      "the calculator template leaves unmatched rows out and says how many",
      partlyCsv.includes("web") &&
        !partlyCsv.includes("lost") &&
        !partlyCsv.includes("No data available") &&
        toasts
          .slice(before)
          .some((t) => t.message.startsWith("1 row with no matching AWS")),
      partlyCsv + json(toasts.slice(before)),
    );
    page(`processedResults = mixed`);

    const model = page(
      `buildPortfolioModel({ results: mixed, providers: ["aws"] })`,
    );
    check(
      "the portfolio totals count compute rows only",
      model.estate.vcpus === 8 &&
        model.estate.memory === 32 &&
        model.estate.services.database === 1 &&
        model.apps[0].avgVcpus === 8,
      json(model.estate),
    );
    check(
      "a row that is not compute gets no scale-out advice",
      page(`classifyScaleOut(mixed[1]).evaluated`) === false &&
        page(`classifyScaleOut(mixed[0]).candidate`) === true,
    );

    const sheets = page(`buildServiceSheets(mixed).map((s) => s.name)`);
    check(
      "the workbook has one sheet per kind",
      json(sheets) === json(["Recommendations", "Database"]),
      json(sheets),
    );
    check(
      "and a compute-only run has the one sheet it had",
      json(page(`buildServiceSheets([mixed[0]]).map((s) => s.name)`)) ===
        json(["Recommendations"]),
    );

    app.mixed.priceSavings = { AWS: { pct: 10, rows: 1 } };
    const stats = page(`_buildStatsHtml(mixed)`);
    check(
      "the stats bar counts what is not compute and scopes the savings figure",
      stats.includes("Not compute: <strong>database 1</strong>") &&
        stats.includes("(1 row, compute rows only)"),
      stats,
    );
    const shown = (rows) => {
      app.shownRows = rows;
      page(`showResultsPreview(shownRows)`);
      return page(`window._previewState.displayCols`).includes("Resource Type");
    };
    check(
      "the preview shows the column only when a row is not compute",
      shown(app.mixed) === true && shown([app.mixed[0]]) === false,
    );

    const version = (rows) =>
      page(`FleetSnapshots.build({ name: "n", rows: ${json(rows)} }).entry.v`);
    check(
      "a snapshot of VMs stays version 1, one with anything else is version 2",
      version([app.mixed[0]]) === 1 && version(app.mixed) === 2,
    );
    check(
      "a version 2 entry is read back",
      page(
        `FleetSnapshots.isCurrent(FleetSnapshots.build({ name: "n", rows: mixed }).entry)`,
      ),
    );
    check(
      "a version 2 file is accepted",
      page(
        `FleetSnapshots.parseImport(JSON.stringify({ format: "cir-fleet-snapshot", v: 2, name: "n", takenAt: "2026-12-28T00:00:00.000Z", rows: mixed })).ok`,
      ),
    );
    const drift = page(
      `FleetSnapshots.compareFleet({ rows: mixed }, [mixed[0]])`,
    );
    check(
      "drift compares VMs and counts what it left out",
      drift.ok && drift.removed.length === 0 && drift.skipped === 1,
      json(drift),
    );
    check(
      "with no VMs on either side there is nothing to compare",
      page(`FleetSnapshots.compareFleet({ rows: [mixed[1]] }, [mixed[1]])`)
        .reason === "no-vms",
    );
  }

  if (state.failures) {
    console.error(`\nresource-type: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nresource-type: all checks passed");
  }
});
