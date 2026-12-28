// Recommendation worker end-to-end: simulates the worker
// (importScripts shim + postMessage protocol) and the hooked main-thread
// fallback, comparing both against the golden multicloud output.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { REPO, PROFILES, settles } = require("../harness");
const GOLD = path.join(__dirname, "..", "..", "golden", "goldens");

// The SAME rows golden-run.js uses — this suite compares its output against
// that runner's golden, so any drift between the two copies would show up as a
// golden mismatch that has nothing to do with the worker under test.
const SAMPLE_CSV = `VM Name,App Name,CPU Count,Memory (GB),CPU Utilization,Memory Utilization,AWS Region,Azure Region,GCP Region,ENV,OS,Workload,Compliance,AWS Min Gen,Azure Min Gen,GCP Min Gen
web-server-01,Storefront,4,16,45,60,us-east-1,East US,us-central1-a,Production,Linux,Web Server,,,,
db-server-02,Billing,8,32,70,80,us-west-2,West US 2,us-west1-b,Production,Windows,Database,PCI,,,
app-server-03,Billing,2,8,35,45,eu-west-1,North Europe,europe-west1-c,Dev,Linux,General,,,,
cache-server-04,Storefront,2,4,25,30,us-east-1,East US,us-central1-a,Staging,Linux,Cache,,,,
api-server-05,Storefront,4,8,65,55,us-west-1,West US,us-west1-b,Production,Linux,Web Server,,6,4,n4
microservice-06,Analytics,1,2,15,20,us-east-1,East US,us-central1-a,Dev,Linux,General,,,,
worker-node-07,Analytics,8,16,85,75,us-west-2,West US 2,us-west1-b,Production,Linux,ML/AI,HIPAA,7,5,n4
frontend-08,Storefront,2,4,40,50,eu-west-1,North Europe,europe-west1-c,Staging,Windows,Web Server,,,,`;

function parseSample() {
  const lines = SAMPLE_CSV.trim().split("\n");
  const headers = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const values = line.split(",").map((v) => v.trim());
    const row = {};
    headers.forEach((h, i) => (row[h] = values[i] || ""));
    return row;
  });
}

function escapeCell(val) {
  const s = String(val == null ? "" : val);
  const safe = /^[=+\-@|\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
function toCsv(results) {
  const headers = Object.keys(results[0]);
  return [
    headers.map(escapeCell).join(","),
    ...results.map((row) =>
      headers.map((h) => escapeCell(row[h] ?? "")).join(","),
    ),
  ].join("\n");
}

const OPTIONS = {
  generateLikeToLike: true,
  generateOptimized: true,
  cpuBased: true,
  memoryBased: true,
  cpuDownsizeMax: 40,
  cpuUpsizeMin: 80,
  memoryDownsizeMax: 40,
  memoryUpsizeMin: 80,
  currentGenerationOnly: false,
  restrictInstanceFamilyNames: false,
  selectedInstanceFamilyNames: [],
  restrictProcessorManufacturers: false,
  selectedProcessorManufacturers: [],
  restrictMainFamilies: false,
  selectedMainFamilies: [],
  excludeTypes: [],
  excludeGraviton: false,
  selectedAzureSeries: [],
  selectedAzureProcessors: [],
  selectedAzureVMFamilies: [],
  selectedGCPFamilies: [],
  selectedGCPProcessors: [],
  selectedGCPMachineTypes: [],
};
const PROVIDERS = ["aws", "azure", "gcp"];

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.error(`  FAIL: ${name}${detail ? " — " + detail : ""}`);
  }
}

// ── Data context: manifests + only the regions the CSV needs ────────────────
const REGION_FILES = {
  aws: ["us_east_1", "us_west_2", "eu_west_1", "us_west_1"],
  azure: ["eastus", "westus2", "northeurope", "westus"],
  gcp: ["us_central1", "us_west1", "europe_west1"],
};
const dataCtx = vm.createContext({ window: {} });
dataCtx.window = dataCtx;
const flags = {};
const regionData = {};
for (const p of PROVIDERS) {
  vm.runInContext(
    fs.readFileSync(path.join(REPO, `src/providers/${p}/${p}-data.js`), "utf8"),
    dataCtx,
  );
  const prefix = p.toUpperCase();
  flags[`${prefix}_DATA_READY`] = true;
  flags[`${prefix}_REGION_KEYS`] = dataCtx[`${prefix}_REGION_KEYS`];
  flags[`${prefix}_DATA_DATE`] = dataCtx[`${prefix}_DATA_DATE`];
  // The specs half. regionData below is the region globals verbatim, which carry
  // prices only — so without this the worker's loader has nothing to merge and
  // drops every instance. Mirrors collectRegionDataForWorker in generate.js; the
  // structural check at the end of this file is what keeps the two in step.
  flags[`${prefix}_SPECS`] = dataCtx[`${prefix}_SPECS`];
  for (const key of REGION_FILES[p]) {
    vm.runInContext(
      fs.readFileSync(
        path.join(REPO, `src/providers/${p}/regions/${key}.js`),
        "utf8",
      ),
      dataCtx,
    );
    regionData[key] = dataCtx[key];
  }
}

// REGION_FILES is hand-coupled to the regions SAMPLE_CSV references. If the
// sample later gains a region not listed here, the worker would silently load
// incomplete data and fall back to sample rows — surfacing only as a golden
// mismatch with no pointer to the cause. Fail loudly instead: every listed key
// must resolve to real data, and the count of distinct sample regions per
// provider must match the list. (A new sample region that shares a normalized
// key with an existing one would trip the count check — update the list then.)
const SAMPLE_REGION_COL = {
  aws: "AWS Region",
  azure: "Azure Region",
  gcp: "GCP Region",
};
for (const p of PROVIDERS) {
  for (const key of REGION_FILES[p]) {
    if (!regionData[key]) {
      throw new Error(`REGION_FILES[${p}] key "${key}" loaded no data`);
    }
  }
  const distinct = new Set(
    parseSample()
      .map((r) => r[SAMPLE_REGION_COL[p]])
      .filter(Boolean),
  );
  if (distinct.size !== REGION_FILES[p].length) {
    throw new Error(
      `SAMPLE_CSV references ${distinct.size} distinct ${p} regions but ` +
        `REGION_FILES lists ${REGION_FILES[p].length} — add the missing region file(s).`,
    );
  }
}

// ── Worker sandbox with importScripts shim ──────────────────────────────────
const posted = [];
const workerSandbox = {
  console: { log: () => {}, warn: () => {}, error: () => {} },
  setTimeout,
  // A real worker structured-clones outbound messages; clone here too so a result
  // carrying a value browser postMessage could not clone fails in the test rather
  // than passing against a shared reference the real page would never receive.
  postMessage: (m) => posted.push(structuredClone(m)),
  importScripts: (...files) => {
    for (const f of files) {
      // Resolved relative to the worker's OWN location (src/core/engine/),
      // matching real importScripts semantics — not the page's location.
      const full = path.join(REPO, "src/core/engine", f);
      vm.runInContext(fs.readFileSync(full, "utf8"), workerCtx, {
        filename: full,
      });
    }
  },
};
workerSandbox.self = workerSandbox;
const workerCtx = vm.createContext(workerSandbox);

vm.runInContext(
  fs.readFileSync(
    path.join(REPO, "src/core/engine/recommendation-worker.js"),
    "utf8",
  ),
  workerCtx,
  { filename: "recommendation-worker.js" },
);

settles(async () => {
  console.log("[worker protocol]");
  check(
    "onmessage handler registered",
    typeof workerCtx.onmessage === "function",
  );
  // window shim: factory assigns window.getInstanceRecommendationWithSelector;
  // reachable as a global only if self.window = self worked
  check(
    "window shim set",
    typeof workerCtx.getInstanceRecommendationWithSelector === "function",
  );

  // ── Region-identity invariant: the worker preserves the region SET ──────────
  // The setup count check above (distinct sample regions === REGION_FILES length)
  // is necessary but not sufficient: equal counts can hide a mismatched key. The
  // stronger invariant is set equality between (a) the region keys the worker's
  // OWN selector derives from the raw sample-CSV region strings and (b) the region
  // data files the worker was handed. Crucially the normalization is read LIVE off
  // InstanceSelectorFactory — the exact factory the worker importScripts — not a
  // copy in the test, so a change to any provider's normalizeRegionForJS (the
  // hyphen→underscore, the Azure display-name map, the GCP zone-strip) surfaces
  // here as a real diff instead of drifting silently. This was deferred from 3.10
  // (round 9) precisely because a naive raw compare fails — "us-east-1" the sample
  // uses is not "us_east_1" the file is keyed by until normalizeRegionForJS runs.
  const sampleRows = parseSample();
  for (const p of PROVIDERS) {
    const selector = workerCtx.InstanceSelectorFactory.createSelector(p);
    const derived = new Set(
      sampleRows
        .map((r) => r[SAMPLE_REGION_COL[p]])
        .filter(Boolean)
        .map((region) => selector.normalizeRegionForJS(region)),
    );
    const loaded = new Set(REGION_FILES[p]);
    const equal =
      derived.size === loaded.size && [...derived].every((k) => loaded.has(k));
    check(
      `${p}: worker region-set identity (live-normalized sample === loaded files)`,
      equal,
      `derived={${[...derived].sort().join(",")}} loaded={${[...loaded].sort().join(",")}}`,
    );
  }

  // The worker gets copies, not references. structuredClone is the algorithm
  // postMessage actually uses — more faithful than a JSON round-trip, which would
  // stringify Dates and drop undefined/functions, exercising a different shape
  // than a real worker receives.
  const clonedMsg = structuredClone({
    type: "run",
    csvData: parseSample(),
    providers: PROVIDERS,
    options: OPTIONS,
    regionData,
    flags,
  });
  await workerCtx.onmessage({ data: clonedMsg });

  // Wait for the async handler's postMessage(result)
  for (let i = 0; i < 100 && !posted.some((m) => m.type === "result"); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }

  const progress = posted.filter((m) => m.type === "progress");
  const result = posted.find((m) => m.type === "result");
  const errorMsg = posted.find((m) => m.type === "error");
  check("no error message", !errorMsg, errorMsg && errorMsg.message);
  check("result posted", !!result);
  check(
    "final progress is 8/8",
    progress.length > 0 &&
      progress[progress.length - 1].done === 8 &&
      progress[progress.length - 1].total === 8,
    JSON.stringify(progress),
  );

  const golden = fs.readFileSync(
    path.join(GOLD, "multicloud-both.csv"),
    "utf8",
  );
  // Guard result before serializing: if the worker posted an error or the poll
  // timed out, result is undefined and toCsv(result.results) would throw, aborting
  // the IIFE before the fallback checks below ever run — losing their granular
  // pass/fail. A missing result should be one clean failure, not a crash. Guard
  // .results.length too: toCsv dereferences results[0], so an empty results array
  // crashes the same way a missing message would.
  check(
    "worker output matches golden",
    !!result?.results?.length && toCsv(result.results) === golden,
  );

  console.log("[main-thread fallback with hooks]");
  const mainCtx = vm.createContext({
    window: {},
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout,
  });
  mainCtx.window = mainCtx;
  for (const p of PROVIDERS) {
    vm.runInContext(
      fs.readFileSync(
        path.join(REPO, `src/providers/${p}/${p}-data.js`),
        "utf8",
      ),
      mainCtx,
    );
    for (const key of REGION_FILES[p]) {
      vm.runInContext(
        fs.readFileSync(
          path.join(REPO, `src/providers/${p}/regions/${key}.js`),
          "utf8",
        ),
        mainCtx,
      );
    }
  }
  for (const f of [
    ...PROFILES,
    "src/core/rules/rule-engine.js",
    // Mirrors the worker's importScripts order (recommendation-worker.js): the
    // factory reads user-rules' _matchUserRules / normalizeUserRules, so the
    // fallback context must load it too or a userRules run would ReferenceError.
    "src/shared/storage-keys.js",
    "src/core/rules/user-rules.js",
    "src/core/rules/sizing-policy.js",
    "src/core/engine/base-instance-selector.js",
    "src/providers/aws/aws-instance-selector.js",
    "src/providers/azure/azure-instance-selector.js",
    "src/providers/gcp/gcp-instance-selector.js",
    "src/core/engine/resource-type.js",
    "src/core/engine/instance-selector-factory.js",
  ]) {
    vm.runInContext(fs.readFileSync(path.join(REPO, f), "utf8"), mainCtx, {
      filename: f,
    });
  }
  const calls = [];
  const results2 = await mainCtx.getInstanceRecommendationWithSelector(
    parseSample(),
    PROVIDERS,
    OPTIONS,
    { onProgress: (d, t) => calls.push([d, t]), yieldEvery: 3 },
  );
  check(
    "fallback progress at 3,6,8",
    JSON.stringify(calls) === "[[3,8],[6,8],[8,8]]",
    JSON.stringify(calls),
  );
  check(
    "fallback output matches golden",
    !!results2?.length && toCsv(results2) === golden,
  );

  // ── options.userRules across the worker boundary ────────────────────────────
  // userRules is the one field 3.12 adds that crosses postMessage as an options
  // member (Include Only rides inside csvData; user rules do not). The main-thread
  // factory path is covered by engine/user-rules-test.js, but nothing proved a
  // rule set SURVIVES structuredClone and EVALUATES inside the worker — the plain
  // objects clone fine, and the worker importScripts user-rules.js, but that end
  // to end path was untested. Drive it through the real onmessage: an includeOnly
  // rule on Workload=database must restrict the pick to its family AND name itself
  // in Rules Applied, from inside the worker.
  console.log("[options.userRules over the worker boundary]");
  const before = posted.length;
  const userRulesMsg = structuredClone({
    type: "run",
    csvData: [
      {
        "VM Name": "db-ur",
        "CPU Count": "4",
        "Memory (GB)": "16",
        "AWS Region": "us-east-1",
        Workload: "Database",
      },
    ],
    providers: ["aws"],
    options: {
      ...OPTIONS,
      userRules: [
        {
          dimension: "workload",
          equals: "database",
          action: "includeOnly",
          tokens: ["r5"],
        },
      ],
    },
    regionData,
    flags,
  });
  await workerCtx.onmessage({ data: userRulesMsg });
  for (
    let i = 0;
    i < 100 && !posted.slice(before).some((m) => m.type === "result");
    i++
  ) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const urResult = posted.slice(before).find((m) => m.type === "result");
  const urRow = urResult && urResult.results && urResult.results[0];

  // ── options.sizingPolicy across the worker boundary ─────────────────────────
  // The page snapshots the stored policy into the options because the worker cannot
  // read localStorage. Prove it survives structuredClone and is evaluated inside the
  // worker: a Dev VM with a policy that lets Dev reach p99 must size on p99.
  console.log("[options.sizingPolicy over the worker boundary]");
  const beforePolicy = posted.length;
  await workerCtx.onmessage({
    data: structuredClone({
      type: "run",
      csvData: [
        {
          "VM Name": "pol",
          "CPU Count": "8",
          "Memory (GB)": "32",
          "AWS Region": "us-east-1",
          ENV: "Dev",
          Criticality: "Critical",
          "CPU Utilization": "20",
          "CPU Utilization p99": "95",
        },
      ],
      providers: ["aws"],
      options: {
        ...OPTIONS,
        utilizationStatistic: "policy",
        sizingPolicy: {
          v: 1,
          envCeiling: { production: "peak", staging: "p95", dev: "p99" },
        },
      },
      regionData,
      flags,
    }),
  });
  for (
    let i = 0;
    i < 100 && !posted.slice(beforePolicy).some((m) => m.type === "result");
    i++
  ) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const polResult = posted.slice(beforePolicy).find((m) => m.type === "result");
  const polRow = polResult && polResult.results && polResult.results[0];
  check(
    "the policy chose the statistic inside the worker, and the row says why",
    !!polRow && /policy: dev \+ critical → p99/.test(polRow["Sized On"] || ""),
    polRow && polRow["Sized On"],
  );
  // structuredClone stands in for postMessage, which the fake above does not do.
  const sent = polResult && structuredClone(polResult.results);
  check(
    "the policy the worker sized on comes back on the results array",
    sent?.sizingPolicy?.envCeiling?.dev === "p99" &&
      sent.sizingPolicy.memoryCeiling === "p95",
    JSON.stringify(sent?.sizingPolicy),
  );
  check(
    "a run that did not ask for the policy records that none was used",
    !!urResult && structuredClone(urResult.results).sizingPolicy === null,
  );
  check(
    "the user rule steered the worker pick to its allow-list family",
    !!urRow && /^r5/.test(urRow["AWS Like-to-Like Instance"] || ""),
    urRow && urRow["AWS Like-to-Like Instance"],
  );
  check(
    "the fired user rule is named in Rules Applied, from inside the worker",
    !!urRow &&
      /User: Workload=database → include only r5/.test(
        urRow["AWS Rules Applied"] || "",
      ),
    urRow && urRow["AWS Rules Applied"],
  );

  // options.cloudToCloud + options.derivedSpecs cross the boundary as options
  // members (plain data). A spec-less row naming a Current Instance Type must be
  // SIZED inside the worker from the derived specs, not returned as Missing data —
  // proving the flag and the map both survive the clone and drive the factory.
  console.log("[options.cloudToCloud + derivedSpecs over the worker boundary]");
  const beforeC2c = posted.length;
  const c2cMsg = structuredClone({
    type: "run",
    csvData: [
      {
        "VM Name": "c2c",
        "AWS Region": "us-east-1",
        "Current Instance Type": "m5.xlarge",
      },
    ],
    providers: ["aws"],
    options: {
      ...OPTIONS,
      cloudToCloud: true,
      derivedSpecs: { "m5.xlarge": { cpu: 4, memory: 16 } },
    },
    regionData,
    flags,
  });
  await workerCtx.onmessage({ data: c2cMsg });
  for (
    let i = 0;
    i < 100 && !posted.slice(beforeC2c).some((m) => m.type === "result");
    i++
  ) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const c2cResult = posted.slice(beforeC2c).find((m) => m.type === "result");
  const c2cRow = c2cResult && c2cResult.results && c2cResult.results[0];
  check(
    "the spec-less row was sized inside the worker from its Current Instance Type",
    !!c2cRow &&
      !!c2cRow["AWS Like-to-Like Instance"] &&
      !["Missing data", "No data available"].includes(
        c2cRow["AWS Like-to-Like Instance"],
      ),
    c2cRow && c2cRow["AWS Like-to-Like Instance"],
  );
  check(
    "Sized From crossed back naming the source type, from inside the worker",
    !!c2cRow && c2cRow["Sized From"] === "m5.xlarge",
    c2cRow && c2cRow["Sized From"],
  );

  // ── The payload the real page builds carries the specs half ────────────────
  // This suite hand-assembles the flags object because it has no DOM to run
  // collectRegionDataForWorker in — which makes it a COPY of production code, and a
  // copy that drifts proves only that the copy is self-consistent. The failure it
  // would hide is total and silent: the worker installs the region globals, finds no
  // specs blob to merge, reads undefined vCPUs, and every row comes back
  // "No data available" while the main-thread fallback answers them correctly.
  {
    const genSrc = fs.readFileSync(
      path.join(REPO, "src", "core", "engine", "generate.js"),
      "utf8",
    );
    const fn = (genSrc.match(
      /async function collectRegionDataForWorker\([\s\S]*?\n\}/,
    ) || [""])[0];
    check(
      "collectRegionDataForWorker was found to inspect",
      fn.length > 200,
      `${fn.length} chars`,
    );
    check(
      "collectRegionDataForWorker forwards {P}_SPECS to the worker",
      /flags\[`\$\{prefix\}_SPECS`\]\s*=\s*window\[`\$\{prefix\}_SPECS`\]/.test(
        fn,
      ),
      fn.includes("_SPECS")
        ? "mentions _SPECS but does not assign the window global to it"
        : "no _SPECS",
    );
  }

  process.exitCode = failures ? 1 : 0;
}).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
