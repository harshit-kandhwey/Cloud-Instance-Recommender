// Managed databases (4.0 step 25): a row is sized only when it names an engine, a SQL
// Server edition and an availability; the pick is the cheapest class that holds it, and
// what cannot be sized says why. Runs on the shipped data through the engine's entry.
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
const { engineScripts } = require("../../../scripts/pages/page-modules.js");

const { check, state } = makeChecker();
const json = (v) => JSON.stringify(v);

const PROVIDERS = ["aws", "azure", "gcp"];
const REGIONS = { aws: "us_east_1", azure: "eastus", gcp: "us_central1" };

const base = {
  "Resource Type": "database",
  "DB Engine": "",
  "DB Edition": "",
  "High Availability": "",
  "Storage (GB)": "",
  "CPU Count": "4",
  "Memory (GB)": "32",
  "CPU Utilization": "20",
  "Memory Utilization": "10",
  "AWS Region": "us-east-1",
  "Azure Region": "eastus",
  "GCP Region": "us-central1",
};
const row = (name, extra) => ({ ...base, "VM Name": name, ...extra });

const OPTIONS = {
  generateLikeToLike: true,
  generateOptimized: true,
  cpuBased: true,
  memoryBased: true,
  cpuDownsizeMax: 40,
  cpuUpsizeMin: 80,
  memoryDownsizeMax: 40,
  memoryUpsizeMin: 80,
};

function engine() {
  const built = buildEngineContext({
    scripts: [
      ...PROVIDERS.map((p) => `src/providers/${p}/${p}-data.js`),
      ...PROVIDERS.map((p) => `src/providers/${p}/database/database-data.js`),
      ...engineScripts(),
      ...PROVIDERS.map((p) => `src/providers/${p}/regions/${REGIONS[p]}.js`),
    ],
  });
  return built;
}

settles(async () => {
  const { ctx, run } = engine();

  // ── what a row asks for ───────────────────────────────────────────────────────
  const read = (extra) => {
    ctx.row = {
      "DB Engine": "mysql",
      "High Availability": "no",
      ...extra,
    };
    return JSON.parse(run("JSON.stringify(readDatabaseRequest(row))"));
  };
  check(
    "an unknown engine, an inherited name included, is not sized",
    ["Oracle", "constructor", "__proto__", ""].every(
      (v) => read({ "DB Engine": v }).why,
    ),
  );
  check(
    "SQL Server needs a known edition",
    read({ "DB Engine": "SQL Server" }).why.includes("DB Edition is blank") &&
      read({ "DB Engine": "mssql", "DB Edition": "Developer" }).why &&
      read({ "DB Engine": "mssql", "DB Edition": "Web" }).edition === "web",
  );
  check(
    "availability is never assumed",
    read({ "High Availability": "" }).why === "High Availability is blank" &&
      read({ "High Availability": "maybe" }).why.includes("maybe") &&
      read({ "High Availability": "Yes" }).ha === true,
  );
  check(
    "a grouped storage figure is not read as its first group",
    read({ "Storage (GB)": "20,000" }).storageGB === 20000 &&
      read({ "Disk (GB)": "500" }).storageGB === 500 &&
      read({ "Storage (GB)": "1,02" }).why &&
      read({ "Storage (GB)": "-5" }).why,
  );

  // ── the run ───────────────────────────────────────────────────────────────────
  ctx.rows = [
    row("pg", { "DB Engine": "PostgreSQL", "High Availability": "Yes" }),
    row("big", {
      "DB Engine": "mysql",
      "High Availability": "No",
      "Storage (GB)": "900,000",
    }),
    row("web", {
      "DB Engine": "SQL Server",
      "DB Edition": "Web",
      "High Availability": "No",
    }),
    row("ms", {
      "DB Engine": "SQL Server",
      "DB Edition": "Standard",
      "High Availability": "Yes",
    }),
    row("blank", { "DB Engine": "mysql" }),
    row("nowhere", {
      "DB Engine": "mysql",
      "High Availability": "No",
      "AWS Region": "moon-base-1",
      "Azure Region": "moonbase",
      "GCP Region": "moon-base1",
    }),
    row("vm", { "Resource Type": "", "CPU Utilization": "20" }),
  ];
  ctx.options = OPTIONS;
  const results = await run(
    `getInstanceRecommendationWithSelector(rows, ${json(PROVIDERS)}, options)`,
  );
  const [pg, big, web, ms, blank, nowhere, compute] = results;

  // The shipped classes, so the check follows a data refresh.
  const cheapest = (P, offer, ha, cpu, memory) =>
    run(`(() => {
      const d = ${P}_DATABASE;
      const list = d.offers["${offer}"].regions["${REGIONS[P.toLowerCase()]}"]["${ha}"];
      return d.lists[list].map((i) => d.classes[i]).find((c) => c[1] >= ${cpu} && c[2] >= ${memory})[0];
    })()`);
  for (const P of ["AWS", "AZURE"]) {
    check(
      `${P}: the pick is the first class in price order that holds the row`,
      pg[`${P} Like-to-Like Instance`] ===
        cheapest(P, "postgresql", "ha", 4, 32) &&
        pg[`${P} Optimized Instance`] ===
          cheapest(P, "postgresql", "ha", 2, 32),
      json(pg),
    );
  }
  check(
    "no burstable class is picked",
    results.every(
      (r) =>
        !/^db\.t\d|^Standard_B/.test(r["AWS Like-to-Like Instance"]) &&
        !/^Standard_B/.test(r["AZURE Like-to-Like Instance"]),
    ),
  );
  check(
    "a custom size keeps within the published memory per vCPU",
    pg["GCP Like-to-Like Instance"] === "db-custom-6-32768" &&
      pg["GCP Like-to-Like vCPUs"] === 6,
    json(pg),
  );
  check(
    "optimized resizes CPU only",
    pg["AWS Optimized Memory (GiB)"] >= 32 &&
      pg["Sized On"].startsWith("CPU") &&
      !/mem/i.test(pg["Sized On"]) &&
      pg["AWS Optimized Reason"].includes("4 → 2 vCPU"),
    json(pg),
  );
  check(
    "storage over the maximum is no match, and says so",
    PROVIDERS.every(
      (p) =>
        big[`${p.toUpperCase()} Like-to-Like Instance`] ===
          "No data available" &&
        /over the \d+ GB maximum/.test(
          big[`${p.toUpperCase()} No Match Reason`],
        ),
    ),
    json(big),
  );
  check(
    "an engine a provider does not support names why",
    web["AZURE No Match Reason"].includes("no tier matched") &&
      web["GCP No Match Reason"].includes("cannot be relied on") &&
      ms["GCP Like-to-Like Instance"] === "No data available",
    json(web),
  );
  check(
    "SQL Server Standard with availability is sized where it is sold",
    ms["AWS Like-to-Like Instance"].startsWith("db.") &&
      ms["AZURE Like-to-Like Instance"].startsWith("GP_Gen5_"),
    json(ms),
  );
  check(
    "a blank availability leaves the row unsized on every provider",
    PROVIDERS.every(
      (p) =>
        blank[`${p.toUpperCase()} Optimized Instance`] === "Not sized" &&
        blank[`${p.toUpperCase()} No Match Reason`].includes(
          "High Availability is blank",
        ),
    ),
    json(blank),
  );
  check(
    "an unrecognised region is named as that, not as not offering the engine",
    PROVIDERS.every(
      (p) =>
        nowhere[`${p.toUpperCase()} Like-to-Like Instance`] ===
          "No data available" &&
        /^Region "moon.*" is not recognised$/.test(
          nowhere[`${p.toUpperCase()} No Match Reason`],
        ),
    ),
    json(nowhere),
  );
  check(
    "a database row carries the note on what is not checked",
    pg["Service Note"].includes("IOPS") && compute["Service Note"] === "",
  );
  check(
    "every row has the same columns",
    new Set(results.map((r) => Object.keys(r).sort().join("|"))).size === 1,
  );
  check(
    "only the VM is in the savings figure",
    PROVIDERS.every((p) => results.priceSavings[p.toUpperCase()]?.rows === 1),
    json(results.priceSavings),
  );
  check(
    "and in the right-sizing totals",
    (() => {
      vm.runInContext(
        fs.readFileSync(path.join(REPO, "src/shared/app-core.js"), "utf8"),
        ctx,
      );
      ctx.results = results;
      const totals = run("computeSizingSavings(results)");
      return (
        totals.length === PROVIDERS.length && totals.every((s) => s.rows === 1)
      );
    })(),
  );

  // ── a database row that throws ────────────────────────────────────────────────
  ctx.rows = [
    row("pg", {
      "DB Engine": "PostgreSQL",
      "High Availability": "No",
      ENV: "prod",
    }),
    row("vm", { "Resource Type": "", ENV: "prod" }),
  ];
  ctx.options = {
    ...OPTIONS,
    userRules: [
      { dimension: "env", equals: "prod", action: "Exclude", tokens: "m5" },
    ],
  };
  run("var realSizeDatabaseRow = sizeDatabaseRow");
  run('sizeDatabaseRow = () => { throw new Error("boom"); }');
  const thrown = await run(
    `getInstanceRecommendationWithSelector(rows, ${json(PROVIDERS)}, options)`,
  );
  run("sizeDatabaseRow = realSizeDatabaseRow");
  check(
    "a database row that throws is marked, and the rows after it are sized",
    thrown.length === 2 &&
      thrown[0]["AWS No Match Reason"] === "Error: boom" &&
      thrown[1]["AWS Like-to-Like Instance"] !== "Error",
    json(thrown),
  );
  check(
    "and it names no user rule, which a VM row does",
    !String(thrown[0]["AWS Rules Applied"] || "").includes("m5") &&
      String(thrown[1]["AWS Rules Applied"]).includes("m5"),
    json(thrown.map((r) => r["AWS Rules Applied"])),
  );

  // ── processor and architecture restrictions ───────────────────────────────────
  const pgRow = row("pg", {
    "DB Engine": "PostgreSQL",
    "High Availability": "No",
  });
  const sized = async (extra, rows = [pgRow]) => {
    ctx.rows = rows;
    ctx.options = { ...OPTIONS, ...extra };
    return run(
      `getInstanceRecommendationWithSelector(rows, ${json(PROVIDERS)}, options)`,
    );
  };
  const spec = (name) =>
    ctx.AWS_SPECS.compute[String(name).replace(/^db\./, "")];
  const azureSpec = (name) =>
    ctx.AZURE_SPECS.compute[
      String(name)
        .replace(/^Standard_/, "")
        .replace(/_/g, "")
        .toLowerCase()
    ];
  const [free] = await sized({});
  check(
    "unrestricted, the fixture's AWS pick is a Graviton class",
    spec(free["AWS Like-to-Like Instance"]).isGraviton === 1,
    json(free),
  );
  for (const [what, extra] of [
    ["the Graviton tick", { excludeGraviton: true }],
    [
      "an ARM exclude token",
      { excludeTypes: [{ provider: "aws", type: "Graviton" }] },
    ],
    ["an x86 what-if", { architectureOnly: "x86" }],
  ]) {
    const [r] = await sized(extra);
    check(
      `${what} keeps ARM classes out of a database pick`,
      ["Like-to-Like", "Optimized"].every(
        (pass) => spec(r[`AWS ${pass} Instance`]).isGraviton === 0,
      ),
      json(r),
    );
  }
  const prodRow = (extra) => [{ ...pgRow, ENV: "prod", ...extra }];
  const noArmRule = {
    userRules: [
      {
        dimension: "env",
        equals: "prod",
        action: "Exclude",
        tokens: "Graviton",
      },
    ],
  };
  const [ruled] = await sized(noArmRule, prodRow({}));
  check(
    "a user rule does not change a database pick",
    ["Like-to-Like", "Optimized"].every(
      (pass) => ruled[`AWS ${pass} Instance`] === free[`AWS ${pass} Instance`],
    ),
    json(ruled),
  );
  const [columned] = await sized(noArmRule, prodRow({ Exclude: "Graviton" }));
  check(
    "while the row's own Exclude column still does",
    spec(columned["AWS Like-to-Like Instance"]).isGraviton === 0,
    json(columned),
  );
  const [intel] = await sized({
    restrictProcessorManufacturers: true,
    selectedProcessorManufacturers: ["Intel"],
    selectedAzureProcessors: ["Intel"],
    selectedGCPProcessors: ["Intel"],
  });
  check(
    "a processor filter picks a class of that processor",
    spec(intel["AWS Like-to-Like Instance"]).processorManufacturer ===
      "Intel" &&
      azureSpec(intel["AZURE Like-to-Like Instance"]).processorArchitecture ===
        "Intel",
    json(intel),
  );
  check(
    "a custom size says the filter was not applied, a checked class does not",
    intel["GCP Like-to-Like Reason"].includes(
      "Not applied: processor manufacturer",
    ) &&
      !intel["AWS Like-to-Like Reason"].includes("Not applied") &&
      !free["GCP Like-to-Like Reason"].includes("Not applied"),
    json(intel),
  );
  const [arm, armSql] = await sized({ architectureOnly: "ARM" }, [
    pgRow,
    row("ms", {
      "DB Engine": "SQL Server",
      "DB Edition": "Standard",
      "High Availability": "No",
    }),
  ]);
  check(
    "no class of the architecture is no match, naming the restriction",
    spec(arm["AWS Like-to-Like Instance"]).isGraviton === 1 &&
      arm["AZURE No Match Reason"].includes(
        "known to meet the restriction: ARM only",
      ),
    json(arm),
  );
  check(
    "a tier named after no compute type is kept and says so",
    armSql["AZURE Like-to-Like Instance"].startsWith("GP_Gen5_") &&
      armSql["AZURE Like-to-Like Reason"].includes("Not applied: ARM only"),
    json(armSql),
  );
  ctx.data = {
    format: 1,
    classes: [
      ["db.unlisted.large", 4, 32],
      ["db.m5.2xlarge", 8, 32],
      ["db.unlisted.xlarge", 8, 64],
    ],
    lists: [[0, 1], [0], [1, 2]],
    offers: {
      mysql: {
        maxStorage: 100,
        regions: { a: { single: 0 }, b: { single: 1 }, c: { single: 2 } },
      },
    },
  };
  const unlisted = (region, memory = 32) =>
    JSON.parse(
      run(`JSON.stringify(sizeDatabase(data,
        { region: "${region}", engine: "mysql", edition: "", ha: false, storageGB: 0 }, 4, ${memory},
        databaseRestriction(new AWSInstanceSelector(), { architectureOnly: "x86" })))`),
    );
  check(
    "an unlisted class is left out where others can be checked",
    unlisted("a").name === "db.m5.2xlarge" &&
      unlisted("c", 64).why.includes("known to meet the restriction"),
    json([unlisted("a"), unlisted("c", 64)]),
  );
  check(
    "and taken, saying so, where none can",
    unlisted("b").name === "db.unlisted.large" &&
      unlisted("b").note.includes("Not applied: x86 only"),
    json(unlisted("b")),
  );

  // CSV headers come from the first row, so a database must not reshape them.
  for (const [what, cpuUtil] of [
    ["a sized database", "20"],
    ["one without utilization", ""],
  ]) {
    const rows = [
      { ...pgRow, "CPU Utilization": cpuUtil },
      row("vm", { "Resource Type": "", "CPU Utilization": "20" }),
    ];
    const [db, machine] = await sized({ ruleTrace: true }, rows);
    const passColumns = (r) =>
      Object.keys(r).filter((k) => /(Like-to-Like|Optimized) /.test(k));
    check(
      `${what} writes a debug run's pick columns in a VM's order`,
      "AWS Like-to-Like Trace" in db &&
        passColumns(db).join() === passColumns(machine).join(),
      json([passColumns(db), passColumns(machine)]),
    );
  }

  // Without the data file nothing is guessed.
  run("delete window.AWS_DATABASE");
  ctx.rows = [row("pg", { "DB Engine": "mysql", "High Availability": "No" })];
  const [noData] = await run(
    `getInstanceRecommendationWithSelector(rows, ["aws"], options)`,
  );
  check(
    "a run without the data says it is not loaded",
    noData["AWS No Match Reason"].includes("not loaded"),
    json(noData),
  );

  // ── blank availability can be left unanswered ─────────────────────────────────
  {
    const app = buildContext();
    app.run(`ingestRows(["VM Name", "Resource Type", "DB Engine", "CPU Count", "Memory (GB)"], [
      { "VM Name": "a", "Resource Type": "database", "DB Engine": "mysql", "CPU Count": "2", "Memory (GB)": "8" },
    ])`);
    const section = app.elements.inputHygieneSection;
    const asked = section.innerHTML.includes(
      'data-on-click="keepAvailabilityBlank"',
    );
    app.run("keepAvailabilityBlank()");
    check(
      "leaving them unanswered stops the question and changes no row",
      asked &&
        !section.innerHTML.includes("highly available?") &&
        !app.run(`csvData[0]["High Availability"]`) &&
        app.toasts.some((t) => t.message.includes("not sized")),
      section.innerHTML,
    );
  }

  // ── the upload asks once about blank availability ─────────────────────────────
  {
    const { run: page, elements, ctx: app } = buildContext();
    page(`ingestRows(["VM Name", "Resource Type", "DB Engine", "CPU Count", "Memory (GB)"], [
      { "VM Name": "a", "Resource Type": "database", "DB Engine": "mysql", "CPU Count": "2", "Memory (GB)": "8" },
      { "VM Name": "b", "Resource Type": "", "DB Engine": "", "CPU Count": "2", "Memory (GB)": "8" },
    ])`);
    const html = elements.inputHygieneSection.innerHTML;
    check(
      "the question offers both answers",
      html.includes("highly available?") &&
        html.includes("Yes, highly available") &&
        html.includes("No, single instance"),
      html,
    );
    page(`answerAvailability("No")`);
    check(
      "the answer lands on database rows only",
      page(`csvData[0]["High Availability"]`) === "No" &&
        !page(`csvData[1]["High Availability"]`) &&
        app.window._inputHygiene.blankAvailability.length === 0,
      json(page("csvData")),
    );
    page(`convertMemoryToGb()`);
    check(
      "and survives the file being re-derived",
      page(`csvData[0]["High Availability"]`) === "No",
      json(page("csvData")),
    );
  }

  // The preview and the exports read their headers from the first row, here a VM.
  {
    const { run: page } = buildContext();
    page(`ingestRows(["VM Name", "Resource Type", "DB Engine", "CPU Count", "Memory (GB)"], [
      { "VM Name": "v", "Resource Type": "", "DB Engine": "", "CPU Count": "2", "Memory (GB)": "8" },
      { "VM Name": "d", "Resource Type": "database", "DB Engine": "mysql", "CPU Count": "2", "Memory (GB)": "8" },
    ])`);
    page(`answerAvailability("Yes")`);
    check(
      "the answer's column reaches a first row that is not a database",
      page(`csvData[0]["High Availability"]`) === "" &&
        page(`csvData[1]["High Availability"]`) === "Yes",
      json(page("csvData")),
    );
    page(`convertMemoryToGb()`);
    check(
      "and still does after the file is re-derived",
      page(`csvData[0]["High Availability"]`) === "",
      json(page("csvData")),
    );
  }

  if (state.failures) {
    console.error(`\ndatabase: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\ndatabase: all checks passed");
  }
});
