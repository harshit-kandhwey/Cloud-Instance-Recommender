// Use against Criticality (4.x): the upload check asks about a p95 outside what the
// row's Criticality, or an override, expects. Per server beats per application beats
// per environment beats the Criticality default, each side on its own. It asks and
// never corrects, and what cannot be judged is counted or named, not guessed.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { REPO, buildContext, makeChecker, parse } = require("../harness");

const { check, state } = makeChecker();

const KEY = "cloudInstanceRecommenderExpectedUse";

const open = (options) => {
  const built = buildContext(options);
  vm.runInContext(
    fs.readFileSync(path.join(REPO, "src/shared/storage-manager.js"), "utf8"),
    built.ctx,
    { filename: "storage-manager.js" },
  );
  const json = (code) =>
    JSON.parse(vm.runInContext(`JSON.stringify(${code})`, built.ctx));
  return { ...built, json };
};
const { ctx, json } = open();
const find = (rows, settings) => {
  ctx.__rows = rows;
  ctx.__settings = settings;
  return json(
    "findExpectedUseMismatch(__rows, normalizeExpectedUseSettings(__settings).value)",
  );
};
const brief = (found) =>
  found.outside
    .map(
      (q) =>
        `${q.criticality} ${q.dimension} ${q.side} ${q.limit}@${q.rowNumbers.join("+")}`,
    )
    .join("; ");
const vmRow = (criticality, cpu, extra = {}) => ({
  Criticality: criticality,
  "CPU Utilization p95": String(cpu),
  ...extra,
});

console.log("[the default limits are strict, per Criticality]");
for (const [criticality, p95, expected] of [
  ["Critical", 10, ""],
  ["Critical", 9.9, "critical CPU below 10@2"],
  ["Critical", 85, ""],
  ["Critical", 85.1, "critical CPU above 85@2"],
  ["High", 9, "high CPU below 10@2"],
  ["High", 86, "high CPU above 85@2"],
  ["Medium", 5, ""],
  ["Medium", 4, "medium CPU below 5@2"],
  ["Medium", 90, ""],
  ["Medium", 91, "medium CPU above 90@2"],
  ["Low", 0.5, ""],
  ["low", 86, "low CPU above 85@2"],
]) {
  const got = brief(find([vmRow(criticality, p95)]));
  check(`${criticality} at ${p95}`, got === expected, got);
}

console.log("[CPU and memory are judged apart]");
{
  const got = brief(
    find([vmRow("High", 50, { "Memory Utilization p95": "95" })]),
  );
  check("only memory is asked about", got === "high Memory above 85@2", got);
}

console.log("[what is never flagged]");
{
  const got = find([
    vmRow("", 1),
    vmRow("Mission", 99),
    vmRow("constructor", 99),
    vmRow("__proto__", 99),
    vmRow("Critical", ""),
    vmRow("Critical", 0),
    vmRow("Critical", "n/a"),
    { "CPU Utilization p95": "99" },
  ]);
  check(
    "blank or unrecognised Criticality and absent readings are silent",
    !got.outside.length && !got.unusable.length && !got.averageOnly.length,
    JSON.stringify(got),
  );
}

console.log("[Dev, Test and QA are not asked about idling]");
for (const env of ["Dev", "development", "Test", "testing", "QA"]) {
  const got = brief(
    find([vmRow("Critical", 1, { ENV: env }), vmRow("High", 99, { ENV: env })]),
  );
  check(env, got === "high CPU above 85@3", got);
}
{
  const got = brief(
    find([
      vmRow("Critical", 1, { Environment: "QA" }),
      vmRow("Critical", 1, { ENV: "Staging" }),
      vmRow("Critical", 1, { ENV: "sandbox" }),
    ]),
  );
  check(
    "the Environment column counts; staging and unknown keep the question",
    got === "critical CPU below 10@3+4",
    got,
  );
}

console.log("[override order: server, application, environment, default]");
{
  const settings = {
    v: 1,
    environment: { production: { min: 20, max: 70 } },
    applications: { " Billing ": { min: 30, max: 60 } },
  };
  const at = (extra, p95 = 65) =>
    brief(
      find([vmRow("Critical", p95, { ENV: "Production", ...extra })], settings),
    );
  check("environment beats the default", at({}, 75).includes("above 70"));
  check(
    "application beats environment",
    at({ "App Name": "billing" }) === "critical CPU above 60@2",
    at({ "App Name": "billing" }),
  );
  check(
    "server beats application",
    at({ "App Name": "Billing", "Expected Use Max": "90%" }) === "",
  );
  check(
    "a server Min leaves the Max to the application",
    at({ "App Name": "Billing", "Expected Use Min": "0" }) ===
      "critical CPU above 60@2",
  );
  check(
    "a server value applies over an environment that is off",
    brief(find([vmRow("Low", 8, { ENV: "Dev", "Expected Use Min": "25" })])) ===
      "low CPU below 25@2",
  );
}
{
  const got = brief(
    find([vmRow("Critical", 1, { ENV: "Dev" })], {
      v: 1,
      environment: {},
    }),
  );
  check(
    "removing the Dev default turns the question back on",
    got === "critical CPU below 10@2",
    got,
  );
  const off = brief(
    find([vmRow("Critical", 99, { "App Name": "a" })], {
      v: 1,
      applications: { a: { max: null } },
    }),
  );
  check("null turns a side off", off === "", off);
}

console.log("[stored limits that cannot be used are said at the check]");
{
  const app = open();
  const found = () =>
    app.json("analyzeInputHygiene([{ 'VM Name': 'a' }]).unusedUseLimits");
  check("nothing stored, nothing said", found().length === 0);
  app.ctx.localStorage.setItem(KEY, "{broken");
  check("an unreadable record is named", found().length === 1, found().join());
  vm.runInContext(
    "csvData = [{ 'VM Name': 'a' }]; columnHeaders = ['VM Name']; reportInputHygiene();",
    app.ctx,
  );
  const panel = app.ctx.document.getElementById("inputHygieneSection");
  check(
    "and the panel says so",
    panel.innerHTML.includes("Saved expected-use limits were not used in full"),
    panel.innerHTML.slice(0, 300),
  );
}

console.log("[an unusable value is named, never guessed]");
for (const bad of ["high", "101", "-1", "1e1", "50-60", "NaN"]) {
  const got = find([vmRow("Critical", 99, { "Expected Use Max": bad })]);
  check(
    `Max "${bad}" is reported and that side is not checked`,
    !got.outside.length &&
      got.unusable.length === 1 &&
      got.unusable[0].kind === "max",
    JSON.stringify(got),
  );
}
{
  const got = find([vmRow("Critical", 1, { "Expected Use Max": "x" })]);
  check(
    "the other side is still checked",
    brief(got) === "critical CPU below 10@2",
    brief(got),
  );
  const unknown = find([vmRow("", 1, { "Expected Use Min": "x" })]);
  check(
    "it is reported even without a Criticality",
    unknown.unusable[0]?.kind === "min",
    JSON.stringify(unknown),
  );
  const crossed = find([vmRow("Critical", 87, { "Expected Use Min": "90" })]);
  check(
    "a lower limit above the upper limit is reported, not applied",
    !crossed.outside.length && crossed.unusable[0]?.kind === "crossed",
    JSON.stringify(crossed),
  );
}

console.log("[average only is counted, not judged]");
{
  const got = find([
    { Criticality: "High", "CPU Utilization": "99" },
    { Criticality: "High", "Memory Utilization": "1" },
    { Criticality: "High", "CPU Utilization": "1", "CPU Utilization p99": "2" },
    vmRow("High", 50, { "Memory Utilization": "99" }),
    { "CPU Utilization": "99" },
    { Criticality: "High" },
  ]);
  check(
    "the rows with a Criticality, an average and no p95",
    got.averageOnly.join(",") === "2,3,4" && !got.outside.length,
    JSON.stringify(got),
  );
}

console.log("[settings are validated]");
{
  const bad = json(
    `normalizeExpectedUseSettings({ v: 1,
      criticality: { critical: { max: 120 }, urgent: {}, low: { min: 90 } },
      environment: { qa: { min: 1 } },
      applications: { A: { min: 1 }, a: { mid: 2 } } })`,
  );
  check(
    "each bad cell is named",
    bad.problems.length === 5 &&
      ["critical.max", '"urgent"', "min is above max", '"qa"', "twice"].every(
        (text) => bad.problems.join("|").includes(text),
      ),
    bad.problems.join(" | "),
  );
  check(
    "a bad cell keeps its default",
    bad.value.criticality.critical.max === 85 &&
      bad.value.criticality.critical.min === 10,
    JSON.stringify(bad.value.criticality),
  );
  // Parsed, as a stored record is: an own toString that is not a function.
  const hostile = json(
    `normalizeExpectedUseSettings(JSON.parse('{"v":1,"applications":{"a":{"max":{"toString":0}},"b":{"max":[{"toString":0}]},"c":{"max":40}}}'))`,
  );
  check(
    "a limit that cannot be printed is named, and the good ones stay",
    hostile.problems.length === 2 && hostile.value.applications.c.max === 40,
    JSON.stringify(hostile),
  );
  const crossed = json(
    "normalizeExpectedUseSettings({ v: 1, criticality: { low: { min: 90 } } })",
  );
  check(
    "a crossed pair is named and the defaults stay in force",
    crossed.problems.length === 1 &&
      crossed.value.criticality.low.min === null &&
      crossed.value.criticality.low.max === 85,
    JSON.stringify(crossed.value.criticality.low),
  );
  const old = json(
    "normalizeExpectedUseSettings({ v: 2, criticality: { low: { max: 1 } } })",
  );
  check(
    "another version is dropped for the defaults",
    old.problems.length === 1 && old.value.criticality.low.max === 85,
    JSON.stringify(old),
  );
}

console.log("[settings are stored per page, apart from the sizing policy]");
{
  const app = open();
  // Parsed, because "__proto__" in an object literal sets a prototype, not a key.
  const saved = app.json(
    `saveExpectedUseSettings(JSON.parse('{"v":1,"applications":{"__proto__":{"max":40},"Web":{"min":1}}}'))`,
  );
  check("a valid record saves", saved.ok, JSON.stringify(saved));
  check(
    "it reads back, an app named __proto__ included",
    app.run(`Object.keys(loadExpectedUseSettings().applications).join()`) ===
      "__proto__,web",
    app.run(`Object.keys(loadExpectedUseSettings().applications).join()`),
  );
  check(
    "the sizing policy store is untouched",
    app.run("localStorage.getItem(STORAGE_KEYS.sizingPolicies)") === null,
  );
  const page = app.run("sizingPolicyPageKey()");
  check(
    "the entry is under this page and versioned",
    JSON.parse(app.storage[KEY])[page]?.v === 1,
    app.storage[KEY],
  );
  const before = app.storage[KEY];
  for (const invalid of [
    "undefined",
    "{ v: 1, criticality: { low: { max: 200 } } }",
    "{ criticality: {} }",
  ]) {
    const result = app.json(`saveExpectedUseSettings(${invalid})`);
    check(
      `${invalid} is refused and nothing changes`,
      !result.ok && app.storage[KEY] === before,
      JSON.stringify(result),
    );
  }
}

console.log("[the panel asks, and the data is left alone]");
{
  const app = open({
    seedStorage: {
      [KEY]: JSON.stringify({
        index: { v: 1, applications: { crm: { max: 50 } } },
      }),
    },
  });
  parse(
    app.ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,Criticality,Application,expected use max,CPU Utilization p95
a,4,16,us-east-1,Critical,,,3
b,4,16,us-east-1,High,CRM,,60
c,4,16,us-east-1,High,CRM,95,60
d,4,16,us-east-1,High,,lots,60`,
  );
  const html = app.elements.inputHygieneSection.innerHTML;
  check(
    "it asks, naming the Criticality, dimension and limit",
    html.includes("Does this use fit the Criticality?") &&
      html.includes("Critical: CPU p95 is below 10% — 1 row (2)") &&
      html.includes("High: CPU p95 is above 50% — 1 row (3)"),
    html,
  );
  check(
    "the unusable cell is listed with its row",
    html.includes("Expected Use Max is not a number from 0 to 100") &&
      html.includes("1 row (5)"),
    html,
  );
  check(
    "nothing is changed",
    app.run(
      'csvData.map((r) => r.Criticality + "/" + r["CPU Utilization p95"]).join()',
    ) === "Critical/3,High/60,High/60,High/60",
  );
}
{
  const app = open();
  parse(
    app.ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,Criticality,CPU Utilization
a,4,16,us-east-1,High,99`,
  );
  const panel = app.elements.inputHygieneSection;
  check(
    "an average-only file says how many rows were not checked",
    !panel.classes.has("hidden") &&
      panel.innerHTML.includes("1 row has an average but no p95 reading") &&
      panel.innerHTML.includes("could not be checked"),
    panel.innerHTML,
  );
}

{
  const app = open();
  parse(
    app.ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,Criticality,CPU Utilization p95
a,4,16,us-east-1,High,99`,
  );
  const panel = app.elements.inputHygieneSection;
  check(
    "a mismatch alone, which no other check sees, still shows the panel",
    !panel.classes.has("hidden") &&
      panel.innerHTML.includes("High: CPU p95 is above 85%") &&
      panel.innerHTML.includes("worth confirming"),
    panel.innerHTML,
  );
}

process.exitCode = state.failures ? 1 : 0;
