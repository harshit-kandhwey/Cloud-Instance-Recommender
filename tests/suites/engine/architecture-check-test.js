// The architecture columns: whether a pick runs what the source machine runs, said
// only from what the upload or the catalogue states. Anything else reads Unknown.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { REPO, buildContext, makeChecker, settles } = require("../harness");

const { check, state } = makeChecker();

const L2L = "AWS Like-to-Like Architecture";
const OPT = "AWS Optimized Architecture";

// An AWS page whose only region holds exactly the records given, parsed by the real
// selector so the flag travels the path a shipped record takes.
function withPool(records) {
  const { ctx } = buildContext();
  ctx.__records = records;
  vm.runInContext(
    `{
      const sel = InstanceSelectorFactory.createSelector("aws");
      sel.instanceData = { "us-east-1": sel.parseData(__records, "us-east-1") };
      sel.initialize = async () => {};
      window._prewarmedSelectors = { aws: sel };
    }`,
    ctx,
  );
  return ctx;
}

const record = (type, price, extra) => ({
  instanceFamily: type.split(".")[0],
  instanceFamilyName: "General purpose",
  processorManufacturer: "Intel",
  currentGeneration: 1,
  vCpus: 4,
  memorySizeInGiB: 16,
  onDemandLinuxHr: price,
  onDemandWindowsHr: price,
  ...extra,
});
const X86 = { "m6i.xlarge": record("m6i.xlarge", 0.2, { isGraviton: 0 }) };
const ARM = {
  "m6g.xlarge": record("m6g.xlarge", 0.1, {
    isGraviton: 1,
    processorManufacturer: "AWS",
  }),
};
const SILENT = { "q1.xlarge": record("q1.xlarge", 0.1, {}) };

const row = (extra) => ({
  "VM Name": "a",
  "CPU Count": "4",
  "Memory (GB)": "16",
  "AWS Region": "us-east-1",
  ...extra,
});

async function cell(pool, extra, options = {}) {
  const ctx = withPool(pool);
  const [result] = await ctx.getInstanceRecommendationWithSelector(
    [row(extra)],
    ["aws"],
    options,
  );
  return result[L2L];
}

const TYPES = { "m5.xlarge": "x86", "m6g.large": "ARM" };
const DIFF_X86 =
  "Different architecture: source x86, pick ARM; x86 builds will not run natively";
const DIFF_ARM =
  "Different architecture: source ARM, pick x86; ARM builds will not run natively";

settles(async () => {
  console.log("[the verdict table]");
  const cases = [
    [
      "nothing stated",
      X86,
      {},
      "Unknown: source architecture not stated (pick is x86)",
    ],
    [
      "nothing stated, Arm pick",
      ARM,
      {},
      "Unknown: source architecture not stated (pick is ARM)",
    ],
    [
      "stated x86_64, x86 pick",
      X86,
      { "CPU Architecture": "x86_64" },
      "Same architecture (x86)",
    ],
    [
      "stated aarch64, Arm pick",
      ARM,
      { "CPU Architecture": " AArch64 " },
      "Same architecture (ARM)",
    ],
    ["stated amd64, Arm pick", ARM, { "CPU Architecture": "amd64" }, DIFF_X86],
    ["stated arm64, x86 pick", X86, { "CPU Architecture": "arm64" }, DIFF_ARM],
    [
      "a value that is not an architecture",
      X86,
      { "CPU Architecture": "3-tier" },
      "Unknown: CPU Architecture value not recognised (pick is x86)",
    ],
    [
      "a near miss is not read as one",
      X86,
      { "CPU Architecture": "x86 or arm64" },
      "Unknown: CPU Architecture value not recognised (pick is x86)",
    ],
    [
      "source type resolved",
      X86,
      { "Current Instance Type": "M5.xlarge" },
      "Same architecture (x86)",
    ],
    [
      "source type on Arm",
      X86,
      { "Current Instance Type": "m6g.large" },
      DIFF_ARM,
    ],
    [
      "source type unresolved",
      X86,
      { "Current Instance Type": "zz9.mega" },
      "Unknown: Current Instance Type not resolved (pick is x86)",
    ],
    [
      "an inherited key is not a type",
      X86,
      { "Current Instance Type": "constructor" },
      "Unknown: Current Instance Type not resolved (pick is x86)",
    ],
    [
      "column and type disagree",
      X86,
      { "CPU Architecture": "x86", "Current Instance Type": "m6g.large" },
      "Unknown: CPU Architecture and Current Instance Type disagree (pick is x86)",
    ],
    [
      "column stands when the type is unresolved",
      X86,
      { "CPU Architecture": "x86", "Current Instance Type": "zz9.mega" },
      "Same architecture (x86)",
    ],
    [
      "a record with no flag is not x86",
      SILENT,
      { "CPU Architecture": "x86" },
      "Unknown: pick architecture not in data",
    ],
    [
      "neither side known",
      SILENT,
      {},
      "Unknown: source architecture not stated (pick architecture not in data)",
    ],
    [
      "an OS string states nothing",
      X86,
      { OS: "Ubuntu arm64" },
      "Unknown: source architecture not stated (pick is x86)",
    ],
  ];
  for (const [name, pool, extra, want] of cases) {
    const got = await cell(pool, extra, { sourceArchitectures: TYPES });
    check(name, got === want, got);
  }

  console.log("[every row carries the cells, and the pick is unchanged]");
  {
    const ctx = withPool(X86);
    const results = await ctx.getInstanceRecommendationWithSelector(
      [
        row({ "CPU Architecture": "arm64", "CPU Utilization": "50" }),
        row({}),
        row({ "CPU Count": "" }),
        row({ "CPU Count": "512" }),
      ],
      ["aws"],
      { generateOptimized: true, cpuBased: true },
    );
    const [sized, noUtil, missing, noMatch] = results;
    check(
      "a source that differs does not move the pick",
      sized["AWS Like-to-Like Instance"] === "m6i.xlarge",
    );
    check(
      "the optimized pick is judged too",
      sized[OPT] === DIFF_ARM,
      sized[OPT],
    );
    check("no utilization data: N/A", noUtil[OPT] === "N/A", noUtil[OPT]);
    check(
      "missing size: N/A",
      missing[L2L] === "N/A" && missing[OPT] === "N/A",
      `${missing[L2L]} / ${missing[OPT]}`,
    );
    check("no match: N/A", noMatch[L2L] === "N/A", noMatch[L2L]);
    check(
      "both columns are reserved engine names",
      ctx.isEngineOutputColumn(L2L) &&
        ctx.isEngineOutputColumn("GCP Optimized Architecture"),
    );
    ctx.showResultsPreview(results);
    const cols = vm.runInContext("window._previewState.displayCols", ctx);
    check(
      "the preview shows each cell after its pick's memory",
      cols.indexOf(L2L) === cols.indexOf("AWS Like-to-Like Memory (GiB)") + 1 &&
        cols.indexOf(OPT) === cols.indexOf("AWS Optimized Memory (GiB)") + 1,
      JSON.stringify(cols),
    );
  }

  console.log("[an uploaded column is mapped by its qualified names only]");
  {
    const { ctx } = buildContext();
    const mapped = (header) =>
      vm.runInContext(
        `autoMatchHeaders(["VM Name","CPU Count","Memory (GB)",${JSON.stringify(header)}]).mapping[${JSON.stringify(header)}]`,
        ctx,
      );
    for (const header of [
      "CPU Architecture",
      "cpu_arch",
      "Processor Architecture",
    ]) {
      check(
        `"${header}" maps`,
        mapped(header) === "CPU Architecture",
        String(mapped(header)),
      );
    }
    check(
      'a bare "Architecture" is not claimed',
      mapped("Architecture") !== "CPU Architecture",
    );
  }

  console.log(
    "[the source types are looked up without touching shared selectors]",
  );
  {
    const { ctx } = buildContext();
    const factory = vm.runInContext("InstanceSelectorFactory", ctx);
    const realCreate = factory.createSelector;
    factory.createSelector = (provider) => {
      if (provider !== "aws") throw new Error("not on this page");
      const sel = realCreate.call(factory, provider);
      sel.initialize = async () => {
        sel.instanceData = {
          "us-east-1": sel.parseData(
            { ...X86, ...ARM, ...SILENT },
            "us-east-1",
          ),
        };
      };
      return sel;
    };
    const map = await ctx.buildSourceArchitectures(
      [
        "M6G.xlarge",
        "m6i.xlarge",
        "q1.xlarge",
        "zz9.mega",
        "Standard_D4s_v5",
        "",
      ].map((t) => ({ "Current Instance Type": t })),
    );
    check(
      "only types whose record states an architecture are mapped",
      JSON.stringify(map) ===
        JSON.stringify({ "m6g.xlarge": "ARM", "m6i.xlarge": "x86" }),
      JSON.stringify(map),
    );
    check(
      "no shared selector is created",
      !ctx.window._prewarmedSelectors?.aws,
    );
  }

  console.log("[a lookup that never loads does not hold the run]");
  {
    const { ctx } = buildContext();
    const factory = vm.runInContext("InstanceSelectorFactory", ctx);
    factory.createSelector = () => ({
      initialize: () => new Promise(() => {}),
    });
    ctx.setTimeout = (fn) => setImmediate(fn);
    ctx.clearTimeout = () => {};
    const map = await Promise.race([
      ctx.buildSourceArchitectures([{ "Current Instance Type": "m6g.xlarge" }]),
      new Promise((resolve) => setTimeout(() => resolve("held"), 2000)),
    ]);
    check(
      "it gives up and leaves the type unresolved",
      JSON.stringify(map) === "{}",
      JSON.stringify(map),
    );
  }

  console.log("[a page run hands the looked-up types to the batch]");
  {
    const { ctx } = buildContext();
    let looked, sent;
    ctx.buildSourceArchitectures = async (rows) => {
      looked = rows.map((r) => r["Current Instance Type"]);
      return TYPES;
    };
    ctx.runRecommendationBatch = async (rows, providers, options) => {
      sent = options.sourceArchitectures;
      return [];
    };
    ctx.document.querySelector = () => ({ value: "like-to-like" });
    vm.runInContext(
      `selectedProviders = ["aws"]; csvData = [{ "Current Instance Type": "m6g.large" }];`,
      ctx,
    );
    await ctx.processRecommendations();
    check(
      "the run's own rows are looked up",
      looked?.[0] === "m6g.large",
      String(looked),
    );
    check("the batch receives the map", sent === TYPES, JSON.stringify(sent));
  }

  console.log(
    "[every shipped record states its architecture, and agrees with its maker]",
  );
  for (const [provider, fields] of Object.entries({
    aws: { flag: "isGraviton", maker: "processorManufacturer", arm: "AWS" },
    azure: { flag: "isARM", maker: "processorArchitecture", arm: "ARM" },
    gcp: { flag: "isARM", maker: "cpuPlatform", arm: "ARM" },
  })) {
    const { flag, maker, arm } = fields;
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(
      fs.readFileSync(
        path.join(REPO, `src/providers/${provider}/${provider}-data.js`),
        "utf8",
      ),
      sandbox,
    );
    const records = Object.values(
      sandbox.window[`${provider.toUpperCase()}_SPECS`],
    ).flatMap((category) => Object.entries(category));
    const bad = records.filter(
      ([, r]) =>
        ![0, 1].includes(r[flag]) || (r[flag] === 1) !== (r[maker] === arm),
    );
    check(
      `${provider}: ${records.length} records consistent`,
      records.length > 100 && bad.length === 0,
      bad
        .slice(0, 3)
        .map(([n]) => n)
        .join(", "),
    );
  }

  if (state.failures) {
    console.error(`\n${state.failures} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll architecture checks passed");
});
