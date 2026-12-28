// What-if simulation (src/features/simulation.js): the simulated run is the actual
// run plus the named changes, it never reaches the results, a pin, storage or a
// download, it refuses to size on sample data, and it states its growth assumption.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { REPO, buildContext, makeChecker, settles } = require("../harness");

const { check, state } = makeChecker();

const L2L = "AWS Like-to-Like Instance";
const ARCH = "AWS Like-to-Like Architecture";

const DATA = ["aws", "azure", "gcp"].map(
  (p) => `src/providers/${p}/${p}-data.js`,
);

const ROWS = [
  {
    "VM Name": "web1",
    "CPU Count": "4",
    "Memory (GB)": "16",
    "AWS Region": "us-east-1",
  },
  {
    "VM Name": "db1",
    "CPU Count": "8",
    "Memory (GB)": "64",
    "AWS Region": "us-east-1",
  },
];

async function actualRun({ providers = ["aws"], rows = ROWS } = {}) {
  const built = buildContext({ dataScripts: DATA });
  const { ctx } = built;
  for (const rel of [
    "src/features/scenario-compare.js",
    "src/features/simulation.js",
  ]) {
    vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
      filename: rel,
    });
  }
  ctx.document.querySelector = () => ({ value: "like-to-like" });
  ctx.__rows = rows;
  ctx.__providers = providers;
  built.run(
    "csvData = __rows; columnHeaders = Object.keys(__rows[0]); selectedProviders = __providers;",
  );
  await ctx.processRecommendations();
  return built;
}

const form = (built, values) =>
  Object.entries(values).forEach(([id, value]) => {
    built.ctx.document.getElementById(id).value = value;
  });

const html = (built) =>
  built.ctx.document.getElementById("simulationResult").innerHTML;

const whatIf = (over) => ({
  cpuGrowth: 0,
  memoryGrowth: 0,
  architecture: "",
  provider: "",
  regions: {},
  ...over,
});

settles(async () => {
  console.log("[the what-if]");
  {
    const { ctx, run } = await actualRun();
    check("vCPU growth rounds up, not down", ctx.growCpu(4, 10) === 5);
    check("an exact vCPU result is not pushed up", ctx.growCpu(4, 25) === 5);
    check("memory grows by the percentage", ctx.growMemory(16, 10) === 17.6);
    check(
      "growth text",
      ctx.parseSimulationGrowth("") === 0 &&
        ctx.parseSimulationGrowth("abc") === null &&
        ctx.parseSimulationGrowth("-1") === null &&
        ctx.parseSimulationGrowth("501") === null &&
        ctx.parseSimulationGrowth("12.5") === 12.5,
    );
    const blank = ctx.growSimulationRow(
      { "CPU Count": "", "Memory (GB)": "-4" },
      whatIf({ cpuGrowth: 50, memoryGrowth: 50 }),
    );
    check(
      "an unusable size is left for the engine to refuse",
      blank["CPU Count"] === "" && blank["Memory (GB)"] === "-4",
    );

    const plan = ctx.buildSimulation(
      {
        providers: ["aws"],
        rows: [{ "CPU Count": "4" }],
        options: {
          derivedSpecs: { "m5.large": { cpu: 2, memory: 8 } },
          excludeGraviton: true,
          excludeTypes: [
            { provider: "aws", type: "Graviton" },
            { provider: "aws", type: "Nitro" },
          ],
        },
      },
      whatIf({ cpuGrowth: 100, memoryGrowth: 100, architecture: "ARM" }),
    );
    check(
      "a type-derived size grows too",
      plan.options.derivedSpecs["m5.large"].cpu === 4 &&
        plan.options.derivedSpecs["m5.large"].memory === 16,
    );
    check(
      "ARM only lifts the ARM exclusions and keeps the rest",
      plan.options.excludeGraviton === false &&
        plan.options.excludeTypes.length === 1 &&
        plan.options.excludeTypes[0].type === "Nitro",
    );
    check(
      "a run records what it ran on",
      run("processedResults.runInput.rows.length") === 2,
    );
  }

  console.log("[a row that is not a VM stays unsized under a what-if]");
  {
    const rows = [
      ...ROWS,
      { ...ROWS[0], "VM Name": "orders", "Resource Type": "database" },
    ];
    const built = await actualRun({ rows });
    const actual = built.run("processedResults");
    const run = actual.runInput;
    const plan = built.ctx.buildSimulation(run, whatIf({ cpuGrowth: 100 }));
    const simulated = await built.ctx.runRecommendationBatch(
      plan.rows,
      plan.providers,
      plan.options,
    );
    const [diff] = built.ctx.compareSimulation(
      run,
      actual,
      simulated,
      whatIf({ cpuGrowth: 100 }),
    );
    const totals = built.ctx.simulationTotals(diff);
    check(
      "it is not sized and its cores are in no total",
      simulated[2][L2L] === "Not sized" &&
        totals.length > 0 &&
        totals.every((total) => total.machines === 2),
      JSON.stringify([simulated[2][L2L], totals]),
    );
    const said = (input, what) =>
      built.ctx
        .simulationAssumptions(input, whatIf(what))
        .some((line) => line.startsWith("Database rows: "));
    check(
      "an architecture what-if says how far it reaches database rows",
      said(run, { architecture: "x86" }) &&
        !said(run, { cpuGrowth: 100 }) &&
        !said({ ...run, rows: ROWS }, { architecture: "x86" }),
    );
  }

  console.log("[the counts under a restricted architecture still add up]");
  {
    const built = await actualRun();
    const run = built.run("processedResults").runInput;
    const plan = built.ctx.buildSimulation(
      run,
      whatIf({ architecture: "x86" }),
    );
    const [row] = await built.ctx.runRecommendationBatch(
      plan.rows,
      plan.providers,
      plan.options,
    );
    const counts = String(row["AWS Like-to-Like Candidates"]);
    const number = (word) =>
      Number(counts.match(new RegExp(`(\\d+) ${word}`))?.[1]);
    const removed = String(row["AWS Like-to-Like Exclusions"])
      .split("; ")
      .filter((s) => s && !s.startsWith("retired "))
      .reduce((sum, s) => sum + Number(s.split(": ").pop()), 0);
    check(
      "offered less the exclusions is what was eligible",
      number("offered") - removed === number("eligible"),
      `${counts} | ${row["AWS Like-to-Like Exclusions"]}`,
    );
  }

  console.log("[a superseded simulation is not sized]");
  for (const [cleared, expected] of [
    [false, 1],
    [true, 0],
  ]) {
    const built = await actualRun();
    let sized = 0;
    built.ctx.loadSimulationRegions = async () => {
      if (cleared) built.ctx.clearSimulation();
      return [];
    };
    built.ctx.runRecommendationBatch = async () => {
      sized++;
      return [];
    };
    built.ctx.renderSimulation = () => {};
    form(built, { simCpuGrowth: "10" });
    await built.ctx.runSimulation();
    check(
      cleared ? "nothing is submitted after a Clear" : "and one is without it",
      sized === expected,
      String(sized),
    );
  }

  console.log("[a node pool is totalled as its nodes]");
  for (const provider of ["", "azure"]) {
    const rows = [
      {
        ...ROWS[0],
        "VM Name": "pool",
        "Resource Type": "kubernetes",
        "Node Count": "100",
      },
      { ...ROWS[0], "VM Name": "one" },
    ];
    const built = await actualRun({ rows });
    const actual = built.run("processedResults");
    const run = actual.runInput;
    const what = whatIf({
      cpuGrowth: 100,
      provider,
      regions: provider ? { azure: "eastus" } : {},
    });
    const plan = built.ctx.buildSimulation(run, what);
    const simulated = await built.ctx.runRecommendationBatch(
      plan.rows,
      plan.providers,
      plan.options,
    );
    const [diff] = built.ctx.compareSimulation(run, actual, simulated, what);
    const [total] = built.ctx.simulationTotals(diff);
    const [pool, one] = actual.map((r) => Number(r["AWS Like-to-Like vCPUs"]));
    check(
      `100 nodes and one VM${provider ? " on another cloud" : ""}`,
      total.machines === 101 && total.a[0] === 100 * pool + one,
      JSON.stringify([total, pool, one]),
    );
  }

  console.log("[same-named pools keep their cluster across a provider swap]");
  {
    const pool = (cluster, cpu) => ({
      ...ROWS[0],
      "VM Name": "default",
      "CPU Count": cpu,
      "Resource Type": "kubernetes",
      "Node Count": "3",
      "Cluster Name": cluster,
    });
    const built = await actualRun({
      rows: [pool("east", "4"), pool("west", "16")],
    });
    const actual = built.run("processedResults");
    const run = actual.runInput;
    const what = whatIf({ provider: "azure", regions: { azure: "eastus" } });
    const plan = built.ctx.buildSimulation(run, what);
    const simulated = await built.ctx.runRecommendationBatch(
      plan.rows,
      plan.providers,
      plan.options,
    );
    const reversed = simulated.slice().reverse();
    const [diff] = built.ctx.compareSimulation(run, actual, reversed, what);
    check(
      "each cluster is compared with itself",
      diff.pairs.length === 2 &&
        diff.pairs.map(({ rb }) => rb["Cluster Name"]).join() === "east,west",
      JSON.stringify(
        diff.pairs.map((p) => [p.ra["Cluster Name"], p.rb["Cluster Name"]]),
      ),
    );
  }

  console.log("[the actual run is left alone]");
  {
    const built = await actualRun();
    const { ctx, run, store, downloads, toasts } = built;
    const results = run("processedResults");
    const before = JSON.stringify(results);
    const input = JSON.stringify(results.runInput);
    const stored = JSON.stringify([...store]);
    const shared = () =>
      Object.keys(
        ctx.window._prewarmedSelectors.aws?.instanceData || {},
      ).join();
    const regionsBefore = shared();

    form(built, { simCpuGrowth: "100", simRegion_aws: "eu-west-1" });
    await ctx.runSimulation();

    check(
      "a comparison is shown",
      html(built).includes("Simulated, not a recommendation"),
      JSON.stringify(toasts),
    );
    check(
      "the results are the same array with the same content",
      run("processedResults") === results && JSON.stringify(results) === before,
    );
    check(
      "the run's input is not rewritten",
      JSON.stringify(results.runInput) === input,
    );
    check("nothing is stored", JSON.stringify([...store]) === stored);
    check("nothing is downloaded", downloads.length === 0);
    check("nothing is pinned", run("scenarios.length") === 0);
    check(
      "the shared selectors gain no region",
      shared() === regionsBefore,
      shared(),
    );
    ctx.pinScenario("p");
    check(
      "a pin afterwards holds the actual run",
      run("scenarios[0].results") === results,
    );
    check(
      "the growth assumption is in the banner",
      html(built).includes("100% more vCPU and 0% more memory"),
    );
    const shown = html(built);
    const labelled = shown.split("assumed growth +100% vCPU, +0% memory");
    check(
      "every figure's label repeats it",
      // four tiles, the totals caption and the one changed-rows heading
      labelled.length - 1 === 6,
      String(labelled.length - 1),
    );
    check(
      "the region was loaded, not sample data",
      !!ctx.window.eu_west_1 && built.loaderErrors.length === 0,
    );
  }

  console.log("[the figures follow the what-if]");
  {
    const built = await actualRun();
    const { ctx, run } = built;
    let seen = [];
    ctx.renderSimulation = (runInput, actual, simulated) => {
      seen = simulated;
    };
    form(built, { simCpuGrowth: "100", simMemoryGrowth: "100" });
    await ctx.runSimulation();
    const actual = run("processedResults");
    check(
      "doubling growth doubles a like-to-like pick",
      actual[0]["AWS Like-to-Like vCPUs"] === 4 &&
        seen[0]["AWS Like-to-Like vCPUs"] === 8,
      `${actual[0][L2L]} → ${seen[0][L2L]}`,
    );
    const totals = ctx.simulationTotals(
      ctx.diffScenarios({ results: actual }, { results: seen }),
    )[0];
    check(
      "totals cover the machines matched in both",
      totals.machines === 2 && totals.a[0] === 12 && totals.b[0] === 24,
      JSON.stringify(totals),
    );

    // Both directions: the cheapest pick may already be ARM, or already x86.
    for (const arch of ["ARM", "x86"]) {
      form(built, {
        simCpuGrowth: "",
        simMemoryGrowth: "",
        simArchitecture: arch,
      });
      await ctx.runSimulation();
      check(
        `${arch} only picks ${arch}`,
        seen.every((r) => r[ARCH].includes(`pick is ${arch}`)),
        seen.map((r) => r[ARCH]).join(" / "),
      );
    }
  }

  console.log("[provider]");
  {
    const built = await actualRun();
    const { ctx, run, toasts } = built;
    form(built, { simProvider: "azure" });
    ctx.onSimulationProviderChange();
    const controls = ctx.document.getElementById("simRegions").innerHTML;
    check(
      "choosing a provider offers that provider's regions only",
      controls.includes('id="simRegion_azure"') &&
        !controls.includes('id="simRegion_aws"'),
      controls.slice(0, 200),
    );
    await ctx.runSimulation();
    check(
      "a cloud outside the run needs a chosen region",
      html(built) === "" &&
        toasts.at(-1)?.message === "Choose the Azure region to simulate.",
      JSON.stringify(toasts.at(-1)),
    );
    form(built, { simRegion_azure: "eastus" });
    await ctx.runSimulation();
    check(
      "the actual provider is compared with the simulated one",
      html(built).includes("AWS → AZURE Like-to-Like Instance") &&
        /<span class="scenario-b">[a-z]+\d[a-z0-9]*</.test(html(built)),
      html(built).slice(-600),
    );
    check(
      "without growth, that is said",
      html(built).includes("Growth assumption: none.") &&
        html(built).includes("no growth assumed"),
    );
    check(
      "the provider selection is untouched",
      run("selectedProviders[0]") === "aws",
    );
    ctx.clearSimulation();
    check("Clear drops the comparison", html(built) === "");
  }

  console.log("[refusals]");
  {
    const built = await actualRun();
    const { ctx, toasts } = built;
    await ctx.runSimulation();
    check(
      "nothing changed is not a simulation",
      html(built) === "" && /Change growth/.test(toasts.at(-1)?.message),
    );
    form(built, { simCpuGrowth: "ten" });
    await ctx.runSimulation();
    check(
      "an unreadable growth figure is not read as zero",
      /Growth must be/.test(toasts.at(-1)?.message),
    );
    form(built, { simCpuGrowth: "10" });
    ctx.window._ingestToken = (ctx.window._ingestToken || 0) + 1;
    ctx.window._resultsIngestToken = ctx.window._ingestToken - 1;
    await ctx.runSimulation();
    check(
      "a replaced inventory is refused",
      html(built) === "" && /inventory changed/.test(toasts.at(-1)?.message),
    );
    ctx.window._resultsIngestToken = ctx.window._ingestToken;

    form(built, { simRegion_aws: "eu-west-2" });
    ctx.document.head.appendChild = (script) =>
      setTimeout(() => script.onerror(), 0);
    await ctx.runSimulation();
    check(
      "a region that does not load stops the simulation",
      html(built) === "" && /could not run/.test(toasts.at(-1)?.message),
      JSON.stringify(toasts.at(-1)),
    );
  }

  console.log("[superseded runs]");
  {
    const built = await actualRun();
    const { ctx } = built;
    form(built, { simCpuGrowth: "10" });
    const pending = ctx.runSimulation();
    ctx.clearSimulation();
    await pending;
    check("a cleared simulation does not appear later", html(built) === "");

    ctx.runRecommendationBatch = async () => {
      built.run("processedResults = processedResults.slice()");
      return [];
    };
    await ctx.runSimulation();
    check("nor one overtaken by a new actual run", html(built) === "");
  }

  console.log("[the worker is given the simulated region's data]");
  {
    const built = await actualRun();
    const { ctx } = built;
    ctx.window._regionValidation = {
      aws: { "us-east-1": { status: "exact", key: "us_east_1" } },
    };
    const payload = await ctx.collectRegionDataForWorker(
      ["aws"],
      [{ "AWS Region": "ap-south-1" }],
    );
    check(
      "a region the upload's validation never saw is sent",
      !!payload.regionData.ap_south_1,
      Object.keys(payload.regionData).join(),
    );
  }

  console.log("[every offered region resolves to its own data]");
  {
    const { ctx } = await actualRun();
    for (const provider of ["aws", "azure", "gcp"]) {
      const keys = ctx.window[`${provider.toUpperCase()}_REGION_KEYS`];
      const wrong = keys.filter(
        (k) =>
          ctx.resolveRegion(provider, ctx.formatRegionKey(provider, k)).key !==
          k,
      );
      check(
        `${provider}: ${keys.length} region choices`,
        keys.length > 0 && wrong.length === 0,
        wrong.join(),
      );
    }
  }

  if (state.failures) process.exit(1);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
