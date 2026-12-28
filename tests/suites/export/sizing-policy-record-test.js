// The record of the sizing policy a run used (4.0): taken from the run itself, kept on
// snapshots and pinned scenarios, read back strictly, and worded in comparisons. An
// entry without a record is "not recorded", never the shipped default.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const {
  REPO,
  buildContext,
  makeChecker,
  fakeLocalStorage,
} = require("../harness");

const { check, state } = makeChecker();
const { ctx } = buildContext();
for (const rel of [
  "src/shared/storage-manager.js",
  "src/features/scenario-compare.js",
  "src/features/fleet-snapshots.js",
  "src/ui/storage-manager-ui.js",
]) {
  vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
    filename: rel,
  });
}
const run = (expr) => vm.runInContext(expr, ctx, { filename: "policy-record" });
// Values cross the vm realm, so compare their JSON.
const json = (expr) => run(`JSON.stringify(${expr})`);

const BASE = {
  generateLikeToLike: false,
  generateOptimized: true,
  cpuBased: true,
  memoryBased: true,
  cpuDownsizeMax: 40,
  memoryDownsizeMax: 40,
  cpuUpsizeMin: 80,
  memoryUpsizeMin: 80,
};
const ROW = {
  "VM Name": "web-01",
  "CPU Count": "8",
  "Memory (GB)": "32",
  "AWS Region": "us-east-1",
  "CPU Utilization": "20",
  "Memory Utilization": "20",
};

async function sized(options) {
  ctx.__rows = [{ ...ROW }];
  ctx.__opts = { ...BASE, ...options };
  return run("getInstanceRecommendationWithSelector(__rows, ['aws'], __opts)");
}
const withPolicy = (change) =>
  `(() => { const p = new Policy(DEFAULT_SIZING_POLICY); ${change}; return p; })()`;

(async () => {
  try {
    console.log("[the run records what it sized on]");
    const used = await sized({
      utilizationStatistic: "policy",
      sizingPolicy: { v: 1, criticality: { critical: "p95" } },
    });
    check(
      "a policy run records the validated policy on the results array",
      used.sizingPolicy?.criticality.critical === "p95" &&
        used.sizingPolicy.memoryCeiling === "p95",
      JSON.stringify(used.sizingPolicy),
    );
    check(
      "no row carries it",
      used.every((r) => !JSON.stringify(r).includes("envCeiling")),
    );
    console.log("[a run on a partly unusable stored policy says so]");
    const partial = await sized({
      utilizationStatistic: "policy",
      sizingPolicy: { v: 1 },
      sizingPolicyProblems: ['memoryCeiling: "zz" is not a statistic'],
    });
    check(
      "every row's Sized On says it",
      partial[0]["Sized On"].endsWith("· saved policy not used in full"),
      partial[0]["Sized On"],
    );
    check(
      "the record names what was not used",
      partial.sizingPolicy.notUsed?.[0].startsWith("memoryCeiling"),
      JSON.stringify(partial.sizingPolicy),
    );
    check(
      "a whole policy run says nothing of the kind",
      used.sizingPolicy.notUsed === undefined &&
        !used[0]["Sized On"].includes("not used in full"),
    );
    ctx.__partial = partial;
    ctx.__used = used;
    check(
      "the print report says it, and only then",
      run("buildExecutiveReport(__partial)").includes(
        "could not be used in full",
      ) &&
        !run("buildExecutiveReport(__used)").includes(
          "could not be used in full",
        ),
    );
    ctx.__record = partial.sizingPolicy;
    ctx.__whole = used.sizingPolicy;
    check(
      "a snapshot keeps it",
      run(
        "FleetSnapshots.build({ name: 'n', rows: [], sizingPolicy: __record }).entry.sizingPolicy.notUsed.length",
      ) === 1,
    );
    check(
      "the snapshot list shows it",
      run("snapshotPolicyLabel({ sizingPolicy: __record })").includes(
        "not used in full",
      ),
    );
    const worded = run(
      "compareSizingPolicies(__record, __record, 'run A', 'run B').text",
    );
    check(
      "a comparison names the runs it applies to",
      worded.includes("not used in full for run A") &&
        worded.includes("not used in full for run B"),
      worded,
    );
    check(
      "and not the run that used its whole policy",
      !run(
        "compareSizingPolicies(__whole, __record, 'run A', 'run B').text",
      ).includes("for run A"),
    );
    check(
      "a mark that is not a list of text makes the record not recorded",
      [[], "x", [1]].every((notUsed) => {
        ctx.__bad = { ...partial.sizingPolicy, notUsed };
        return run("readSizingPolicyRecord(__bad)") === undefined;
      }),
    );
    check(
      "an imported mark is capped",
      (() => {
        ctx.__long = {
          ...partial.sizingPolicy,
          notUsed: Array(50).fill("x".repeat(1000)),
        };
        const read = run("readSizingPolicyRecord(__long)").notUsed;
        return read.length === 10 && read[0].length === 200;
      })(),
    );

    const avg = await sized({ utilizationStatistic: "avg" });
    check(
      "an average run records that none was used",
      avg.sizingPolicy === null,
    );
    const l2l = await sized({
      utilizationStatistic: "policy",
      generateLikeToLike: true,
      generateOptimized: false,
    });
    check(
      "a like-to-like-only run sized nothing on the policy",
      l2l.sizingPolicy === null,
    );

    console.log("[reading a record]");
    const read = (expr) => run(`readSizingPolicyRecord(${expr})`);
    check("absent is not recorded", read("undefined") === undefined);
    check("null is kept as not used", read("null") === null);
    check(
      "a whole policy reads back",
      read(withPolicy("p.memoryCeiling = 'p90'"))?.memoryCeiling === "p90",
    );
    for (const [name, expr] of [
      ["a version-only object", "({ v: 1 })"],
      ["another version", withPolicy("p.v = 2")],
      ["a missing field", withPolicy("delete p.memoryCeiling")],
      ["a missing veto threshold", withPolicy("delete p.veto.p95Max")],
      ["an extra field", withPolicy("p.extra = 1")],
      ["a bad statistic", withPolicy("p.envCeiling.dev = '<img>'")],
      ["text", "'p95'"],
    ]) {
      check(`${name} is not recorded, not defaulted`, read(expr) === undefined);
    }

    console.log("[snapshots]");
    ctx.localStorage = fakeLocalStorage();
    ctx.__used = used;
    ctx.__avg = avg;
    await run(
      "FleetSnapshots.save(FleetSnapshots.build({ name: 'used', rows: __used, sizingPolicy: __used.sizingPolicy }).entry)",
    );
    await run(
      "FleetSnapshots.save(FleetSnapshots.build({ name: 'avg', rows: __avg, sizingPolicy: __avg.sizingPolicy }).entry)",
    );
    await run(
      "FleetSnapshots.save(FleetSnapshots.build({ name: 'old', rows: __avg }).entry)",
    );
    ctx.__listed = (await run("FleetSnapshots.list()")).entries;
    check(
      "a snapshot stores the policy, null, or nothing",
      json(
        "__listed.map((e) => 'sizingPolicy' in e ? e.sizingPolicy && e.sizingPolicy.criticality.critical : 'absent')",
      ) === '["p95",null,"absent"]',
      json("__listed.map((e) => e.sizingPolicy)"),
    );
    check(
      "the list words the three states",
      json("__listed.map(snapshotPolicyLabel)") ===
        '["recorded","not used","not recorded"]',
    );
    run(`
      var __file = async (name) => (await FleetSnapshots.exportEntry(
        (await FleetSnapshots.list()).entries.find((e) => e.name === name).id)).text;
      var __reimport = async (name) =>
        (await FleetSnapshots.importText(await __file(name), { name: name + " again" })).entry;
    `);
    const usedFile = await run("__file('used')");
    ctx.__usedFile = usedFile;
    check(
      "a file round trip keeps the policy",
      (await run("__reimport('used')")).sizingPolicy.criticality.critical ===
        "p95",
    );
    check(
      "a file round trip keeps not used",
      (await run("__reimport('avg')")).sizingPolicy === null,
    );
    check(
      "a file without a record stays without one",
      !("sizingPolicy" in (await run("__reimport('old')"))),
    );
    const tampered = (value) =>
      run(
        `FleetSnapshots.parseImport(JSON.stringify({ ...JSON.parse(__usedFile), sizingPolicy: ${value} })).reason`,
      );
    check(
      "a partial policy in a file is refused",
      tampered("{ v: 1 }") === "bad-policy",
    );
    check(
      "a prototype key in a file's policy is refused",
      tampered(
        `JSON.parse(JSON.stringify(${withPolicy("")}).replace('"critical"', '"__proto__"'))`,
      ) === "bad-policy",
    );

    console.log("[comparison wording]");
    const compare = (a, b) =>
      run(`compareSizingPolicies(${a}, ${b}, "the snapshot", "the last run")`);
    const base = withPolicy("");
    check(
      "nothing to say when neither used one",
      compare("null", "null") === null,
    );
    check(
      "an older entry reads not recorded",
      compare("undefined", base).text ===
        "Sizing policy: not recorded for the snapshot, so it cannot be compared.",
    );
    check(
      "used against not used",
      compare("null", base).text ===
        "Sizing policy differs: the snapshot did not use one, the last run did.",
    );
    check(
      "equal policies",
      compare(base, base).text ===
        "Sizing policy: the same in the snapshot and the last run.",
    );
    check(
      "changed settings are named",
      compare(
        base,
        withPolicy("p.criticality.critical = 'p95'; p.veto.peakMin = 90"),
      ).text ===
        "Sizing policy differs (the snapshot → the last run): Criticality critical p99 → p95; Veto Peak at or above 95 → 90.",
    );

    console.log("[pinned scenarios and the comparison file]");
    ctx.__used = used;
    ctx.__avg = avg;
    run("processedResults = __used; var __a = makeScenario('one');");
    run("processedResults = __avg; var __b = makeScenario('two');");
    check(
      "a pin takes the policy from its run",
      run("__a.sizingPolicy.criticality.critical") === "p95" &&
        run("__b.sizingPolicy") === null,
    );
    const sentence = "Sizing policy differs: run B did not use one, run A did.";
    check(
      "the two-run CSV says the policy differs",
      run("buildScenarioComparisonCsv(__a, __b)").includes(sentence),
    );
    check(
      "the N-way CSV names each run held against the first",
      run("buildScenarioComparisonCsvN([__a, __a, __b])").includes(
        'run ""two"" did not use one',
      ),
    );

    const shown = (list) => {
      run(`scenarios = ${list}; renderScenarioComparison();`);
      const at = (id) => ctx.document.getElementById(id);
      return [
        at("scenarioCompareResult").innerHTML,
        at("scenarioLiveStatus").textContent,
      ];
    };
    for (const [name, list] of [
      ["two-run", "[__a, __b]"],
      ["N-way", "[__a, __a, __b]"],
    ]) {
      const [html, status] = shown(list);
      check(
        `the ${name} view shows the difference and announces it`,
        html.includes("did not use one") &&
          status.endsWith("Sizing policy differs."),
        status,
      );
    }

    console.log("[no column in common]");
    ctx.__used = used;
    ctx.__avg = avg;
    run("processedResults = __used; var __c = makeScenario('one');");
    run(
      "processedResults = [{ 'VM Name': 'web-01' }]; processedResults.sizingPolicy = null; var __d = makeScenario('two');",
    );
    for (const [name, list] of [
      ["two-run", "[__c, __d]"],
      ["N-way", "[__d, __d, __d]"],
    ]) {
      const [html, status] = shown(
        name === "two-run" ? list : "[__d, __d, __c]",
      );
      check(
        `the ${name} no-columns view still shows and announces the difference`,
        html.includes("no comparable recommendation columns") &&
          html.includes("Sizing policy differs") &&
          status.endsWith("Sizing policy differs."),
        `${html} | ${status}`,
      );
    }

    console.log("[an incomplete stored map]");
    for (const [name, change] of [
      ["no criticality entries", "p.criticality = {}"],
      ["a missing criticality", "delete p.criticality.low"],
      ["a missing workload", "delete p.workload.batch"],
      ["a missing ENV cap", "delete p.envCeiling.dev"],
    ]) {
      check(`${name} is not recorded`, read(withPolicy(change)) === undefined);
    }
    check(
      "an extra workload override is still a whole record",
      read(withPolicy("p.workload.web = 'p90'"))?.workload.web === "p90",
    );

    console.log("[the page's own run]");
    run("saveSizingPolicy({ v: 1, criticality: { critical: 'p90' } })");
    const els = {
      utilizationStatistic: { value: "policy" },
    };
    const byId = ctx.document.getElementById;
    ctx.document.getElementById = (id) => els[id] || byId(id);
    ctx.document.querySelector = (selector) =>
      selector.includes("recommendationType") ? { value: "optimized" } : null;
    run("csvData = [__rows[0]]; selectedProviders = ['aws'];");
    const pending = run("processRecommendations()");
    // The stored policy moves while the run is in flight.
    run("saveSizingPolicy({ v: 1, criticality: { critical: 'avg' } })");
    await pending;
    const toasted = [];
    ctx.showToast = (message) => toasted.push(message);
    const fallbackToasts = async (type) => {
      toasted.length = 0;
      ctx.localStorage.setItem(run("STORAGE_KEYS.sizingPolicies"), "{broken");
      ctx.document.querySelector = (selector) =>
        selector.includes("recommendationType") ? { value: type } : null;
      await run("processRecommendations()");
      return toasted.filter((m) => m.includes("could not be used in full"))
        .length;
    };
    const kept = run("processedResults");
    const onOptimized = await fallbackToasts("optimized");
    const onLikeToLike = await fallbackToasts("like-to-like");
    check(
      "the fallback is announced only on a run that sizes on the policy",
      onOptimized === 1 && onLikeToLike === 0,
      `${onOptimized} ${onLikeToLike}`,
    );
    ctx.__kept = kept;
    run("processedResults = __kept");
    check(
      "the results carry the policy the run started with",
      run("processedResults?.sizingPolicy?.criticality.critical") === "p90",
      json("processedResults?.sizingPolicy"),
    );
  } catch (e) {
    check("the suite ran to completion", false, e.stack || String(e));
  }
  if (state.failures) process.exit(1);
  console.log("sizing-policy-record-test: all checks passed");
  process.exit(0);
})();
