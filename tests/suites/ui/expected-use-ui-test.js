// The expected-use override editor (expected-use-ui.js): what it draws, what a save
// stores, what it refuses, and the two-step reset. Driven through the real storage
// functions; real clicks and focus are the e2e spec's job.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { REPO, buildContext, makeChecker } = require("../harness");

const { check, state } = makeChecker();
const KEY = "cloudInstanceRecommenderExpectedUse";

// The harness does not parse markup, so the boxes' values are read out of what was
// rendered and put on the elements, as a browser would.
function fill(t) {
  const html =
    t.elements.expectedUsePanel.innerHTML +
    (t.elements.expectedUseApps?.innerHTML || "");
  for (const m of html.matchAll(
    /<input type="text" id="([^"]+)"[^>]*? value="([^"]*)"/g,
  )) {
    t.ctx.document.getElementById(m[1]).value = m[2];
  }
}

function setup(seedStorage) {
  const t = buildContext({ seedStorage });
  vm.runInContext(
    fs.readFileSync(path.join(REPO, "src/shared/storage-manager.js"), "utf8"),
    t.ctx,
    { filename: "storage-manager.js" },
  );
  t.ctx.renderExpectedUsePanel();
  fill(t);
  return t;
}

const box = (t, id) => t.ctx.document.getElementById(id);
const type = (t, id, value) => (box(t, id).value = value);
const status = (t) => box(t, "expectedUseStatus").textContent;
const source = (t) => box(t, "expectedUseSource").textContent;
const html = (t) => t.elements.expectedUsePanel.innerHTML;
const plain = (v) => JSON.stringify(v);
const entry = (t) => {
  const store = JSON.parse(t.store.get(KEY) || "{}");
  return store[t.run("sizingPolicyPageKey()")];
};
function addApp(t, name, min, max) {
  t.ctx.addExpectedUseApp();
  const n = t.run("expectedUseAppRows.length") - 1;
  type(t, `eu-app-${n}-name`, name);
  type(t, `eu-app-${n}-min`, min);
  type(t, `eu-app-${n}-max`, max);
}
// Elements outlive a redraw in the harness, so a redrawn list is read back in.
function removeApp(t, index) {
  t.ctx.removeExpectedUseApp(index);
  fill(t);
}

console.log("[shipped limits]");
{
  const t = setup();
  check(
    "one lower and upper box per ENV class, each labelled",
    t.run("expectedUseEnvClasses()").length === 3 &&
      t
        .run("expectedUseEnvClasses()")
        .every((_c, i) =>
          ["min", "max"].every((s) =>
            html(t).includes(`<label for="eu-env-${i}-${s}">`),
          ),
        ),
  );
  check(
    "Dev's lower limit shows off and the rest inherit",
    box(t, "eu-env-2-min").value === "off" &&
      box(t, "eu-env-2-max").value === "" &&
      box(t, "eu-env-0-min").value === "",
  );
  check("the source says nothing is saved", /nothing is saved/.test(source(t)));
  t.ctx.saveExpectedUseFromForm();
  check(
    "saving them unchanged stores exactly the shipped record",
    plain(entry(t)) === plain(t.run("DEFAULT_EXPECTED_USE")),
    plain(entry(t)),
  );
}

console.log("[a save stores what was typed, and the check follows it]");
{
  const t = setup();
  type(t, "eu-env-0-max", "70%");
  type(t, "eu-env-2-min", "");
  addApp(t, " Billing ", "OFF", "95");
  addApp(t, "__proto__", "", "40");
  addApp(t, "", "", "");
  t.ctx.saveExpectedUseFromForm();
  check("the save succeeds", /^Saved/.test(status(t)), status(t));
  const saved = entry(t);
  check(
    "environment holds only the boxes with a value",
    plain(saved.environment) === plain({ production: { max: 70 } }),
    plain(saved.environment),
  );
  check(
    "applications are keyed folded, off is null, a blank row is dropped",
    plain(Object.entries(saved.applications)) ===
      plain([
        ["billing", { min: null, max: 95 }],
        ["__proto__", { max: 40 }],
      ]),
    plain(saved.applications),
  );
  const use = t.run(
    "resolveExpectedUse({ env: 'Production', criticality: 'High', app: 'BILLING' }, loadExpectedUseSettings())",
  );
  check(
    "a run of the check reads the application over the environment",
    use.min === null && use.max === 95,
    plain(use),
  );

  // A browser rebuilds the list with the panel; the harness keeps the old element.
  t.elements.expectedUseApps.innerHTML = "";
  t.ctx.renderExpectedUsePanel();
  fill(t);
  check(
    "a redraw shows what was saved",
    box(t, "eu-env-0-max").value === "70" &&
      box(t, "eu-app-0-name").value === "billing" &&
      box(t, "eu-app-0-min").value === "off",
  );
  removeApp(t, 0);
  t.ctx.saveExpectedUseFromForm();
  check(
    "a removed application is gone and the other is kept",
    plain(Object.keys(entry(t).applications)) === plain(["__proto__"]),
    plain(entry(t).applications),
  );
}

console.log("[what cannot be read is refused, and nothing is written]");
/** @type {[string, string[][], Record<string, string>, string][]} */
const REFUSALS = [
  ["a word", [["a", "x", ""]], {}, "Application 1 lower limit"],
  ["over 100", [], { "eu-env-1-max": "101" }, "Staging upper limit"],
  [
    "lower above upper",
    [["a", "60", "50"]],
    {},
    "Application 1: the lower limit is above the upper limit",
  ],
  ["no name", [["", "5", ""]], {}, "Application 1 needs a name"],
  ["no limit", [["a", "", ""]], {}, "Application 1: give a limit"],
  [
    "the same application twice",
    [
      ["Web", "5", ""],
      ["web ", "", "50"],
    ],
    {},
    'Application 2: "web" is listed twice',
  ],
];
for (const [name, apps, env, expected] of REFUSALS) {
  const t = setup();
  for (const [app, min, max] of apps) addApp(t, app, min, max);
  for (const [id, value] of Object.entries(env)) type(t, id, value);
  t.ctx.saveExpectedUseFromForm();
  check(
    `${name} is named and not saved`,
    status(t).includes(expected) && !t.store.has(KEY),
    status(t),
  );
}

console.log("[typed names cannot leave their box]");
{
  const t = setup();
  addApp(t, '"><img src=x>', "5", "");
  t.ctx.addExpectedUseApp();
  check(
    "a name is escaped into its value",
    !box(t, "expectedUseApps").innerHTML.includes("<img") &&
      box(t, "expectedUseApps").innerHTML.includes("&lt;img"),
  );
}

console.log("[a stored entry that cannot be used in full is said]");
{
  const page = setup().run("sizingPolicyPageKey()");
  const t = setup({
    [KEY]: plain({ [page]: { v: 1, environment: { qa: { max: 5 } } } }),
  });
  check(
    "the source names it",
    /could not be used in full.*"qa"/.test(source(t)),
    source(t),
  );
  const corrupt = setup({ [KEY]: "{nope" });
  check(
    "a corrupted store is said too",
    /cannot be read/.test(source(corrupt)),
    source(corrupt),
  );
}

console.log("[reset is two-step]");
{
  const t = setup();
  type(t, "eu-env-0-max", "70");
  t.ctx.saveExpectedUseFromForm();
  t.ctx.resetExpectedUseToDefaults();
  check("the first press changes nothing", entry(t)?.environment.production);
  t.ctx.disarmExpectedUseReset();
  t.ctx.resetExpectedUseToDefaults();
  check("leaving the button disarms it", entry(t)?.environment.production);
  t.ctx.resetExpectedUseToDefaults();
  check(
    "the second press drops this page's entry",
    entry(t) === undefined && /^Reset/.test(status(t)),
    status(t),
  );
}

console.log("[every tool page carries the panel]");
for (const page of ["aws", "azure", "gcp", "multicloud"]) {
  const source = fs.readFileSync(path.join(REPO, `${page}.html`), "utf8");
  check(
    `${page}.html has one #expectedUsePanel and loads the editor`,
    (source.match(/\sid="expectedUsePanel"/g) || []).length === 1 &&
      source.includes('src="src/ui/expected-use-ui.js"'),
  );
}

process.exitCode = state.failures ? 1 : 0;
