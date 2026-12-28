// Kubernetes node pools (4.0 step 26): one node is sized as a VM with a floor and no
// burstable types, and the node count is carried into totals, never changed.
const {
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
  "src/core/engine/resource-type.js",
  "src/core/engine/base-instance-selector.js",
  "src/providers/aws/aws-instance-selector.js",
  "src/core/engine/instance-selector-factory.js",
  "src/shared/app-core.js",
];

// Real selector and rules over a catalogue small enough to reason about, price order.
const CATALOGUE = `
  const machine = (instanceType, vCpus, memory, price) => ({
    instanceType, vCpus, memory, price, generation: 1.0, processor: "Intel",
    familyName: "General purpose", originalData: {},
    family: instanceType.split(".")[0],
  });
  const selector = new AWSInstanceSelector();
  selector.initialize = async () => {};
  selector.instanceData["us-east-1"] = [
    machine("t3.micro", 2, 1, 0.01),
    machine("m5.small-node", 1, 4, 0.02),
    machine("t3.medium", 2, 4, 0.04),
    machine("c5.large", 2, 4, 0.08),
    machine("m5.large", 2, 8, 0.09),
    machine("m5.xlarge", 4, 16, 0.19),
    machine("t3.2xlarge", 8, 64, 0.2),
  ];
  window._prewarmedSelectors = { aws: selector };
`;

const row = (name, extra) => ({
  "VM Name": name,
  "CPU Count": "1",
  "Memory (GB)": "2",
  "AWS Region": "us-east-1",
  ...extra,
});
const pool = (name, count, extra = {}) =>
  row(name, {
    "Resource Type": "kubernetes",
    "Node Count": count,
    ...extra,
  });

settles(async () => {
  const { ctx, run } = buildEngineContext({ scripts: ENGINE_SCRIPTS });
  run(CATALOGUE);
  const size = async (rows) => {
    ctx.rows = rows;
    return run(`getInstanceRecommendationWithSelector(rows, ["aws"], {
      generateLikeToLike: true, generateOptimized: true,
      utilizationStatistic: "avg", cpuBased: true, memoryBased: true,
      cpuDownsizeMax: 40, cpuUpsizeMin: 80,
      memoryDownsizeMax: 40, memoryUpsizeMin: 80,
    })`);
  };

  // ── the floor and the burstable exclusion ─────────────────────────────────────
  {
    const [vmRow, node] = await size([
      row("vm", { "Resource Type": "" }),
      pool("pool", "3"),
    ]);
    check(
      "a VM of the same size may take a one-vCPU type",
      vmRow["AWS Like-to-Like Instance"] === "m5.small-node",
      vmRow["AWS Like-to-Like Instance"],
    );
    check(
      "a node is at least 2 vCPU / 4 GiB and never burstable",
      node["AWS Like-to-Like Instance"] === "c5.large",
      node["AWS Like-to-Like Instance"],
    );
    check(
      "the alternatives keep to the same pool of types",
      !/t3\.|small-node/.test(
        json([
          node["AWS Most Cost Optimized"],
          node["AWS Best Network"],
          node["AWS Newest Generation"],
        ]),
      ),
      json(node),
    );
    check(
      "pool totals multiply by the node count",
      node["Pool vCPUs"] === 3 &&
        node["Pool Memory (GB)"] === 6 &&
        node["AWS Like-to-Like Pool vCPUs"] === 6 &&
        node["AWS Like-to-Like Pool Memory (GiB)"] === 12,
      json(node),
    );
    check(
      "the row says what cannot be checked",
      node["Service Note"].includes("per-node pod limits are not checked") &&
        vmRow["Service Note"] === "" &&
        vmRow["Pool vCPUs"] === "",
    );
  }
  {
    const [node] = await size([
      pool("pool", "2", {
        "CPU Count": "2",
        "Memory (GB)": "4",
        "CPU Utilization": "5",
        "Memory Utilization": "5",
      }),
    ]);
    check(
      "an optimized target below the floor is raised to it",
      node["AWS Optimized Instance"] === "c5.large" &&
        node["AWS Optimized Pool vCPUs"] === 4,
      json(node),
    );
  }
  {
    const [miss] = await size([
      pool("pool", "2", { "CPU Count": "8", "Memory (GB)": "32" }),
    ]);
    check(
      "a nearest miss never names a burstable type for a node",
      miss["AWS Like-to-Like Instance"] === "No data available" &&
        miss["AWS Nearest Miss"] === "" &&
        miss["AWS Like-to-Like Pool vCPUs"] === "",
      json(miss),
    );
  }

  // ── the node count is never assumed ───────────────────────────────────────────
  {
    const bad = ["", "0", "2.5", "-1", "three", "1e3"];
    const results = await size(bad.map((c, i) => pool(`p${i}`, c)));
    check(
      "a blank or non-whole Node Count is not sized and the reason says so",
      results.every(
        (r) =>
          r["AWS Like-to-Like Instance"] === "Not sized" &&
          r["AWS No Match Reason"].includes("Node Count") &&
          r["Pool vCPUs"] === "" &&
          r["Service Note"] === "",
      ),
      json(results.map((r) => r["AWS No Match Reason"])),
    );
  }

  // ── what stays about compute rows ─────────────────────────────────────────────
  {
    const busy = { "CPU Count": "4", "Memory (GB)": "16" };
    const idle = { ...busy, "CPU Utilization": "5", "Memory Utilization": "5" };
    const mixed = await size([row("vm", idle), pool("pool", "10", idle)]);
    check(
      "the savings percentage covers compute rows only",
      mixed.priceSavings.AWS.rows === 1,
      json(mixed.priceSavings),
    );
    ctx.results = mixed;
    const [saved] = run(`computeSizingSavings(results)`);
    check(
      "vCPU savings count every node of a pool",
      saved.beforeVcpus === 44 && saved.afterVcpus === 22,
      json(saved),
    );
    const plain = await size([row("vm", idle)]);
    check(
      "a run without a node pool has no pool columns",
      !Object.keys(plain[0]).some((k) => /Pool|Service Note/.test(k)),
      json(Object.keys(plain[0])),
    );
  }

  // ── the upload and the preview ────────────────────────────────────────────────
  {
    const { run: page, ctx: app } = buildContext();
    page(`ingestRows(
      ["Resource Type", "Cluster Name", "VM Name", "Node Count", "CPU Count", "Memory (GB)"],
      [["a", "default", "3"], ["b", "default", "3"], ["b", "default", ""]].map(
        ([cluster, name, count]) => ({
          "Resource Type": "kubernetes", "Cluster Name": cluster, "VM Name": name,
          "Node Count": count, "CPU Count": "4", "Memory (GB)": "16",
        }),
      ),
    )`);
    const report = app.window._inputHygiene;
    check(
      "pools of one name in two clusters are not duplicates, in one cluster are",
      report.duplicates.length === 1 &&
        json(report.duplicates[0].rowNumbers) === json([3, 4]),
      json(report.duplicates),
    );
    check(
      "the upload names the row with no Node Count",
      report.issues.some(
        (i) => i.label.startsWith("Node Count") && json(i.rowNumbers) === "[4]",
      ),
      json(report.issues),
    );

    app.shown = [
      {
        "Resource Type": "kubernetes",
        "Cluster Name": "a",
        "Node Count": "3",
        "Pool vCPUs": 12,
        "Service Note": "n",
        "AWS Like-to-Like Instance": "m5.xlarge",
        "AWS Like-to-Like Pool vCPUs": 12,
      },
    ];
    page(`showResultsPreview(shown)`);
    const cols = page(`window._previewState.displayCols`);
    check(
      "the preview shows the pool shape and totals",
      [
        "Cluster Name",
        "Node Count",
        "Pool vCPUs",
        "AWS Like-to-Like Pool vCPUs",
        "Service Note",
      ].every((c) => cols.includes(c)),
      json(cols),
    );
  }

  // ── what the explanation says about a pool ────────────────────────────────────
  {
    const [node] = await size([pool("pool", "3", { "CPU Utilization": "10" })]);
    const exclusions = node["AWS Like-to-Like Exclusions"];
    check(
      "burstable types are counted as the pool's own rule, not as the OS's",
      exclusions.includes("not for a node pool (burstable): 3") &&
        !exclusions.includes("retired or not offered"),
      exclusions,
    );
    check(
      "the optimized reason says the floor raised the target",
      node["AWS Optimized Reason"].includes("Node floor applied: 2 vCPU"),
      node["AWS Optimized Reason"],
    );
  }

  if (state.failures) {
    console.error(`\nnode-pool: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nnode-pool: all checks passed");
  }
});
