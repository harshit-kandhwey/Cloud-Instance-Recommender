// The explanation columns: what each filter removed, how many candidates were left,
// why the first one is the pick, and the policy chain. The counts are checked against
// each other on real region data, so a filter that stops reporting shows as a gap.
const { buildEngineContext, makeChecker, settles } = require("../harness");

const { check, state } = makeChecker();

const SCRIPTS = [
  "src/shared/storage-keys.js",
  "src/core/rules/rule-engine.js",
  "src/core/rules/sizing-policy.js",
  "src/core/engine/base-instance-selector.js",
  "src/providers/aws/aws-instance-selector.js",
  "src/providers/azure/azure-instance-selector.js",
  "src/providers/gcp/gcp-instance-selector.js",
  "src/core/engine/resource-type.js",
  "src/core/engine/instance-selector-factory.js",
  "src/providers/aws/aws-data.js",
  "src/providers/aws/regions/us_east_1.js",
  "src/providers/azure/azure-data.js",
  "src/providers/azure/regions/eastus.js",
  "src/providers/gcp/gcp-data.js",
  "src/providers/gcp/regions/us_central1.js",
];

const { run, ctx } = buildEngineContext({
  scripts: SCRIPTS,
  label: "explanation",
});

const BASE = {
  generateLikeToLike: true,
  generateOptimized: true,
  cpuBased: true,
  memoryBased: true,
  cpuDownsizeMax: 40,
  cpuUpsizeMin: 80,
  memoryDownsizeMax: 40,
  memoryUpsizeMin: 80,
  utilizationStatistic: "avg",
};
const ROW = {
  "CPU Count": "4",
  "Memory (GB)": "16",
  "CPU Utilization": "20",
  "Memory Utilization": "90",
  "AWS Region": "us-east-1",
  "Azure Region": "East US",
  "GCP Region": "us-central1-a",
};
const PROVIDERS = ["aws", "azure", "gcp"];

async function size(row, options = {}, providers = PROVIDERS) {
  ctx.rows = [{ ...ROW, ...row }];
  ctx.opts = { ...BASE, ...options };
  ctx.providers = providers;
  const out = await run(
    `window.getInstanceRecommendationWithSelector(rows, providers, opts)`,
  );
  return out[0];
}

// "offered − everything removed after the OS pool = eligible", for one cell pair.
function funnel(row, prefix) {
  const m =
    /^(\d+) in region, (\d+) offered with \w+, (\d+) large enough, (\d+) eligible/.exec(
      row[`${prefix} Candidates`],
    );
  if (!m) return { ok: false, detail: row[`${prefix} Candidates`] };
  const [inRegion, offered, fit, eligible] = m.slice(1).map(Number);
  const stages = row[`${prefix} Exclusions`]
    .split("; ")
    .filter(Boolean)
    .map((s) => ({
      label: s.slice(0, s.lastIndexOf(": ")),
      n: Number(s.slice(s.lastIndexOf(": ") + 2)),
    }));
  const osDrop = stages
    .filter((s) => s.label.startsWith("retired or not offered"))
    .reduce((a, s) => a + s.n, 0);
  const later = stages.reduce((a, s) => a + s.n, 0) - osDrop;
  const small = stages
    .filter((s) => s.label.startsWith("smaller than "))
    .reduce((a, s) => a + s.n, 0);
  return {
    ok:
      inRegion - osDrop === offered &&
      offered - small === fit &&
      offered - later === eligible,
    labels: stages.map((s) => s.label),
    eligible,
    detail: `${row[`${prefix} Candidates`]} | ${row[`${prefix} Exclusions`]}`,
  };
}

settles(async () => {
  console.log("[the counts add up]");
  const plain = await size({ ENV: "Production", OS: "Windows" });
  for (const P of ["AWS", "AZURE", "GCP"]) {
    for (const pass of ["Like-to-Like", "Optimized"]) {
      const f = funnel(plain, `${P} ${pass}`);
      check(
        `${P} ${pass}: offered minus exclusions is eligible`,
        f.ok,
        f.detail,
      );
    }
  }

  console.log("[each provider's own filters are counted]");
  const filtered = await size(
    {},
    {
      currentGenerationOnly: true,
      excludeGraviton: true,
      excludeARM: true,
      restrictMainFamilies: true,
      selectedMainFamilies: ["m", "r"],
      selectedAzureSeries: ["D-series", "E-series"],
      selectedAzureVMFamilies: ["Standard_D"],
      selectedGCPFamilies: ["n2", "n2d"],
      selectedGCPMachineTypes: ["standard"],
      restrictProcessorManufacturers: true,
      selectedAzureProcessors: ["AMD EPYC"],
      selectedGCPProcessors: ["AMD Rome"],
    },
  );
  const EXPECTED = {
    AWS: ["Graviton excluded", "instance family/series"],
    AZURE: ["ARM excluded", "instance family/series", "processor manufacturer"],
    GCP: ["instance family/series", "processor manufacturer"],
  };
  for (const [P, labels] of Object.entries(EXPECTED)) {
    const f = funnel(filtered, `${P} Like-to-Like`);
    check(`${P}: the funnel still adds up`, f.ok, f.detail);
    check(
      `${P}: ${labels.join(", ")} are named`,
      labels.every((l) => f.labels.includes(l)),
      f.detail,
    );
  }

  console.log("[base filters are counted once each]");
  const listed = await size(
    { Exclude: "m5", "Include Only": "m5, m6i" },
    {
      restrictInstanceFamilyNames: true,
      selectedInstanceFamilyNames: ["General purpose"],
      restrictProcessorManufacturers: true,
      selectedProcessorManufacturers: ["Intel"],
    },
    ["aws"],
  );
  const f = funnel(listed, "AWS Like-to-Like");
  check("the funnel adds up with every base filter on", f.ok, f.detail);
  check(
    "each base filter is named",
    [
      "instance-family name",
      "processor manufacturer",
      "exclude list",
      "include-only list",
    ].every((l) => f.labels.includes(l)),
    f.detail,
  );

  console.log("[no match]");
  const none = await size(
    {},
    {
      restrictInstanceFamilyNames: true,
      selectedInstanceFamilyNames: ["t2"],
    },
    ["aws"],
  );
  const gone = funnel(none, "AWS Like-to-Like");
  check(
    "an unmatched row reports 0 eligible and what removed them",
    gone.ok &&
      gone.eligible === 0 &&
      gone.labels.includes("instance-family name"),
    gone.detail,
  );
  check(
    "its reason says no match",
    none["AWS Like-to-Like Reason"] ===
      "No match: No instances meet filtering requirements",
    none["AWS Like-to-Like Reason"],
  );

  console.log("[an optimized-only miss says why]");
  {
    const row = await size(
      { "CPU Count": "9000" },
      { generateLikeToLike: false },
      ["aws"],
    );
    const why = String(row["AWS No Match Reason"]);
    check(
      "No Match Reason is the cause, not the strategy",
      !why.includes("Strategy") && why.includes("to 4500vCPU/"),
      why,
    );
  }

  console.log("[the reason for the pick]");
  const general = await size({}, {}, ["aws"]);
  check(
    "a general workload takes the cheapest eligible size",
    /^Cheapest eligible size \(\d+ eligible\)$/.test(
      general["AWS Like-to-Like Reason"],
    ),
    general["AWS Like-to-Like Reason"],
  );
  const database = await size({ Workload: "Database" }, {}, ["aws"]);
  check(
    "a workload preference is named, with the cheaper size it passed over",
    database["AWS Like-to-Like Reason"].startsWith(
      "Cheapest close-fit size in the database-preferred families",
    ) && database["AWS Like-to-Like Reason"].includes("passed over"),
    database["AWS Like-to-Like Reason"],
  );
  check(
    "the optimized reason states how each dimension was sized",
    general["AWS Optimized Reason"].startsWith(
      "CPU 4 → 2 vCPU (20% is at or below 40%), memory 16 → 17 GiB (90% is above 80%). ",
    ),
    general["AWS Optimized Reason"],
  );
  const half = await size(
    { "CPU Utilization": "60", "Memory Utilization": "" },
    {},
    ["aws"],
  );
  check(
    "a kept dimension says whether it was in band or unread",
    half["AWS Optimized Reason"].startsWith(
      "CPU 4 → 4 vCPU (60% is within 40-80%), memory 16 → 16 GiB (no reading). ",
    ),
    half["AWS Optimized Reason"],
  );
  const noUtil = await size(
    { "CPU Utilization": "", "Memory Utilization": "" },
    {},
    ["aws"],
  );
  check(
    "a row with no utilization says it was not sized",
    noUtil["AWS Optimized Reason"] ===
      "Not sized: no CPU/Memory utilization data" &&
      noUtil["AWS Optimized Candidates"] === "",
    noUtil["AWS Optimized Reason"],
  );
  const missing = await size({ "CPU Count": "" }, {}, ["aws"]);
  check(
    "a row with no size says why it was not sized",
    missing["AWS Like-to-Like Reason"] ===
      "Not sized: CPU Count is 0 or missing",
    missing["AWS Like-to-Like Reason"],
  );

  console.log("[sample data is named]");
  const sample = await size({ "AWS Region": "eu-west-1" }, {}, ["aws"]);
  check(
    "a region that did not load says its picks come from sample data",
    sample["AWS Like-to-Like Candidates"].endsWith(
      "(sample data: the region's data did not load)",
    ),
    sample["AWS Like-to-Like Candidates"],
  );

  console.log("[the policy chain]");
  ctx.policy = run("JSON.parse(JSON.stringify(DEFAULT_SIZING_POLICY))");
  const policy = await size(
    { ENV: "Dev", Criticality: "Critical", Workload: "Database" },
    { utilizationStatistic: "policy", sizingPolicy: ctx.policy },
    ["aws"],
  );
  check(
    "each step of the choice is listed, then what was read",
    policy["Policy Chain"] ===
      "Criticality critical → p99; Workload database → p95; higher is p99; ENV dev cap avg → CPU avg; memory cap p95 → memory avg. Read: Average",
    policy["Policy Chain"],
  );
  check(
    "a run without the policy has no chain column",
    !("Policy Chain" in general),
  );

  console.log("[nothing internal reaches a row]");
  const unreserved = Object.keys(policy).filter(
    (k) => !(k in ROW) && !["ENV", "Criticality", "Workload"].includes(k),
  );
  ctx.names = unreserved;
  const open = run("names.filter((n) => !isEngineOutputColumn(n))");
  check(
    "every column the run wrote is reserved",
    unreserved.includes("AWS Optimized Exclusions") && open.length === 0,
    open.join(" | "),
  );
  check(
    "no explanation carries a price",
    Object.entries(plain)
      .filter(([k]) => /(Candidates|Exclusions|Reason)$/.test(k))
      .every(([, v]) => !/\$|price|\d\.\d{3}/i.test(v)),
  );

  if (state.failures) {
    console.error(`\nexplanation: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\nexplanation: all checks passed");
    process.exitCode = 0;
  }
});
