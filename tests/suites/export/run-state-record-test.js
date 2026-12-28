// A snapshot's rules and a pinned scenario's filters and providers describe the run
// that produced the results, not the controls as they stand when the user saves or pins.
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
const run = (expr) => vm.runInContext(expr, ctx, { filename: "run-state" });
const json = (expr) => run(`JSON.stringify(${expr})`);

const rule = (token) => ({
  id: token,
  dimension: "env",
  equals: "production",
  action: "exclude",
  tokens: [token],
});

(async () => {
  try {
    ctx.localStorage = fakeLocalStorage();
    const els = { fleetSnapshotName: { value: "Baseline" } };
    const byId = ctx.document.getElementById;
    ctx.document.getElementById = (id) => els[id] || byId(id);
    ctx.document.querySelector = (selector) =>
      selector.includes("recommendationType")
        ? { value: "like-to-like" }
        : null;
    ctx.buildSourceArchitectures = async () => ({});
    ctx.runRecommendationBatch = async () => [{ "VM Name": "web-01" }];
    // The real one reads the page's controls, which this context does not have.
    let filter = "at-run";
    ctx.capturePresetConfig = () => ({ texts: { filter }, providers: ["aws"] });

    ctx.__rules = [rule("r5")];
    run("saveUserRules(__rules)");
    run("csvData = [{ 'VM Name': 'web-01' }]; selectedProviders = ['aws'];");
    const pending = run("processRecommendations()");
    // Everything moves while the run is in flight, and stays moved.
    filter = "later";
    ctx.__rules = [rule("t3")];
    run("saveUserRules(__rules)");
    run("selectedProviders = ['gcp'];");
    await pending;

    await run("handleFleetSnapshotSubmit")({
      preventDefault() {},
      target: { matches: (s) => s === "#fleetSnapshotForm" },
    });
    const saved = (await run("FleetSnapshots.list()")).entries[0];
    check(
      "a snapshot holds the rules the run applied",
      saved?.rules.length === 1 && saved.rules[0].tokens[0] === "r5",
      JSON.stringify(saved?.rules),
    );

    run("var __pin = makeScenario('one');");
    check(
      "a pin holds the filters the run used",
      run("__pin.config?.texts.filter") === "at-run",
      json("__pin.config"),
    );
    check(
      "and the providers the run used",
      json("__pin.providers") === '["aws"]',
      json("__pin.providers"),
    );

    // A second Generate while one is running: the older batch may finish last.
    const release = [];
    ctx.runRecommendationBatch = (rows) =>
      new Promise((resolve) =>
        release.push(() => resolve([{ "VM Name": rows[0]["VM Name"] }])),
      );
    const status = { hidden: false };
    els.processingStatus = {
      classList: {
        add: () => (status.hidden = true),
        remove: () => (status.hidden = false),
      },
    };
    run("csvData = [{ 'VM Name': 'older' }]; selectedProviders = ['aws'];");
    const older = run("processRecommendations()");
    run("csvData = [{ 'VM Name': 'newer' }];");
    const newer = run("processRecommendations()");
    while (release.length < 2) await new Promise((r) => setTimeout(r, 5));
    release[0]();
    await older;
    check(
      "a superseded run leaves the newer one's progress showing",
      status.hidden === false,
    );
    release[1]();
    await newer;
    run("csvData = [{ 'VM Name': 'older' }];");
    const slow = run("processRecommendations()");
    run("csvData = [{ 'VM Name': 'newest' }];");
    const fast = run("processRecommendations()");
    while (release.length < 4) await new Promise((r) => setTimeout(r, 5));
    release[3]();
    await fast;
    release[2]();
    await slow;
    check(
      "the run started last is the one shown, whichever finishes last",
      run("processedResults[0]['VM Name']") === "newest",
      json("processedResults"),
    );
  } catch (e) {
    check("the suite ran to completion", false, e.stack || String(e));
  }
  if (state.failures) process.exit(1);
  console.log("run-state-record-test: all checks passed");
  process.exit(0);
})();
