// The sizing policy editor (sizing-policy-ui.js): what it draws, what a save stores,
// what a rejected or failed save says, and the two-step reset. Driven through the
// real storage functions; real clicks and keyboard access are the e2e spec's job.
const fs = require("fs");
const path = require("path");
const { REPO, buildContext, makeChecker } = require("../harness");

const { check, state } = makeChecker();
const KEY = "cloudInstanceRecommenderSizingPolicies";

// The harness does not parse markup, so the form's values are read out of what was
// rendered and put on the elements, as a browser would.
function fill(t) {
  const html = t.elements.sizingPolicyPanel.innerHTML;
  for (const m of html.matchAll(/<select id="([^"]+)"[^>]*>(.*?)<\/select>/g)) {
    const selected = m[2].match(/<option value="([^"]+)" selected>/);
    t.ctx.document.getElementById(m[1]).value = selected ? selected[1] : "";
  }
  for (const m of html.matchAll(
    /<input type="number" id="([^"]+)"[^>]*value="([^"]*)"/g,
  )) {
    t.ctx.document.getElementById(m[1]).value = m[2];
  }
}

function setup(options) {
  const t = buildContext(options);
  t.ctx.renderSizingPolicyPanel();
  fill(t);
  return t;
}

const field = (t, group, key) => {
  const found = t
    .run("sizingPolicyFields()")
    .find((f) => f.group === group && f.key === key);
  return t.ctx.document.getElementById(found.id);
};
const html = (t) => t.elements.sizingPolicyPanel.innerHTML;
const status = (t) => t.elements.sizingPolicyStatus.textContent;
const source = (t) => t.elements.sizingPolicySource.textContent;
const stored = (t) => JSON.parse(t.store.get(KEY) || "null");
const plain = (v) => JSON.stringify(v);

console.log("[every option comes from the policy vocabulary]");
{
  const t = setup();
  const vocab = t.run("sizingPolicyVocabulary()");
  const fields = t.run("sizingPolicyFields()");
  const keys = (group) =>
    fields.filter((f) => f.group === group).map((f) => f.key);
  for (const [group, expected] of [
    ["criticality", vocab.criticality],
    ["workload", vocab.workload],
    ["envCeiling", vocab.envClasses],
    ["veto", t.run("SIZING_VETO_KEYS")],
  ]) {
    check(
      `${group} has one control per vocabulary entry`,
      expected.length > 0 && plain(keys(group)) === plain(expected),
      plain(keys(group)),
    );
  }
  check(
    "every control is drawn with a label",
    fields.every(
      (f) =>
        html(t).includes(`id="${f.id}"`) &&
        html(t).includes(`<label for="${f.id}">`),
    ),
  );
  const ladder = t.run("SIZING_STATISTIC_LADDER");
  const first = html(t).match(
    /<select id="sp-criticality-0"[^>]*>(.*?)<\/select>/,
  )[1];
  check(
    "a select offers the statistic ladder and nothing else",
    plain([...first.matchAll(/value="([^"]+)"/g)].map((m) => m[1])) ===
      plain(ladder),
    first,
  );
  // A vocabulary entry with no shipped value would draw as the first statistic.
  const defaults = t.run("DEFAULT_SIZING_POLICY");
  check(
    "every Criticality and ENV class has a shipped value",
    vocab.criticality.every((k) => defaults.criticality[k]) &&
      vocab.envClasses.every((k) => defaults.envCeiling[k]),
  );
  check(
    "the shipped values are the ones selected",
    field(t, "criticality", "critical").value === "p99" &&
      field(t, "workload", "database").value === "p95" &&
      field(t, "workload", "general").value === "avg" &&
      field(t, "memoryCeiling", "").value === "p95" &&
      field(t, "veto", "peakMin").value === "95",
  );
  check(
    "it says nothing is saved",
    /shipped defaults; nothing is saved/.test(source(t)),
    source(t),
  );
}

console.log("[the import button opens the file picker]");
{
  const t = setup();
  let opened = 0;
  t.ctx.document.getElementById("sizingPolicyImportFile").click = () =>
    opened++;
  const wired = html(t).includes('data-on-click="pickSizingPolicyFile"');
  t.run("pickSizingPolicyFile()");
  check("one press opens it once", wired && opened === 1, `${wired} ${opened}`);
}

console.log("[a save stores this page's policy, and only what was chosen]");
{
  const t = setup();
  t.ctx.saveSizingPolicyFromForm();
  check(
    "saving the untouched form stores exactly the defaults",
    plain(stored(t)[t.run("sizingPolicyPageKey()")]) ===
      plain(t.run("DEFAULT_SIZING_POLICY")),
    t.store.get(KEY),
  );
  check("it says it saved", /^Saved for this page/.test(status(t)), status(t));
  check("and now says so above", /policy saved for this page/.test(source(t)));

  field(t, "criticality", "low").value = "avg";
  field(t, "workload", "database").value = "avg";
  field(t, "workload", "cache").value = "p99";
  field(t, "envCeiling", "dev").value = "p90";
  field(t, "memoryCeiling", "").value = "peak";
  field(t, "veto", "p95Max").value = "70.5";
  t.ctx.saveSizingPolicyFromForm();
  const p = t.ctx.loadSizingPolicy();
  check(
    "every group round-trips",
    p.criticality.low === "avg" &&
      p.workload.cache === "p99" &&
      p.envCeiling.dev === "p90" &&
      p.memoryCeiling === "peak" &&
      p.veto.p95Max === 70.5,
    plain(p),
  );
  check(
    "removing a shipped workload minimum survives the reload",
    p.workload.database === "avg",
    plain(p.workload),
  );
}

console.log("[a rejected save says what to fix and stores nothing]");
{
  for (const bad of ["0", "101", ""]) {
    const t = setup();
    field(t, "veto", "peakMin").value = bad;
    t.ctx.saveSizingPolicyFromForm();
    check(
      `Peak "${bad}" is refused, naming the box and the value`,
      status(t).startsWith("Not saved. Fix: ") &&
        status(t).includes(`Peak at or above (%): "${bad}"`) &&
        status(t).includes("at most 100"),
      status(t),
    );
    check(`Peak "${bad}" stores nothing`, !t.store.has(KEY));
    check(
      `Peak "${bad}" marks and focuses that box alone`,
      field(t, "veto", "peakMin").attrs["aria-invalid"] === "true" &&
        field(t, "veto", "peakMin").focused &&
        field(t, "veto", "p95Max").attrs["aria-invalid"] === "false",
    );
  }
}

console.log("[a storage failure is said]");
{
  const t = setup();
  // Writes go through AppStorage on the pages; it is what tells quota from blocked.
  t.run(
    fs.readFileSync(path.join(REPO, "src/shared/storage-manager.js"), "utf8"),
  );
  t.ctx.localStorage.setItem = () => {
    throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
  };
  t.ctx.saveSizingPolicyFromForm();
  check(
    "a full store is named",
    /^Not saved: browser storage is full/.test(status(t)),
    status(t),
  );
  t.ctx.resetSizingPolicyToDefaults();
  t.ctx.resetSizingPolicyToDefaults();
  check(
    "a reset that cannot be written is not reported as done",
    /^Not reset: browser storage is full/.test(status(t)),
    status(t),
  );
}
{
  const t = setup({ storageThrows: true });
  check(
    "unreadable storage is said on open",
    /cannot be read/.test(source(t)),
    source(t),
  );
  t.ctx.saveSizingPolicyFromForm();
  check(
    "and on save",
    status(t) === "Not saved: browser storage is unavailable.",
    status(t),
  );
}

console.log("[a stored policy that is not used is named]");
{
  const bad = (value, expect, label) => {
    const t = setup({ seedStorage: { [KEY]: value } });
    check(
      label,
      /could not be used in full/.test(source(t)) && expect.test(source(t)),
      source(t),
    );
  };
  // The page key of a harness context, which has no location.
  bad('{"index":{"v":0}}', /version 0/, "an older version");
  bad(
    '{"index":{"v":1,"memoryCeiling":"p12"}}',
    /memoryCeiling: "p12"/,
    "a bad cell",
  );
  bad('{"index":7}', /not a policy/, "an entry that is not an object");
  bad("{oops", /cannot be read/, "a store that is not JSON");
}

console.log("[reset is two-step and drops only this page's policy]");
{
  const other = { v: 1, memoryCeiling: "avg" };
  const t = setup({ seedStorage: { [KEY]: JSON.stringify({ aws: other }) } });
  field(t, "memoryCeiling", "").value = "peak";
  t.ctx.saveSizingPolicyFromForm();
  const before = t.store.get(KEY);
  t.ctx.resetSizingPolicyToDefaults();
  check(
    "the first press only arms",
    t.store.get(KEY) === before &&
      t.elements.sizingPolicyReset.textContent === "Confirm reset",
  );
  t.ctx.disarmSizingPolicyReset();
  t.ctx.resetSizingPolicyToDefaults();
  check("leaving the button disarms it", t.store.get(KEY) === before);
  t.ctx.markSizingPolicyEdited();
  t.ctx.resetSizingPolicyToDefaults();
  check("so does editing a field", t.store.get(KEY) === before);
  t.ctx.resetSizingPolicyToDefaults();
  check(
    "the second press removes this page's entry and keeps the others",
    plain(stored(t)) === plain({ aws: other }),
    t.store.get(KEY),
  );
  check(
    "the panel redraws the defaults and says so",
    html(t).includes('value="95"') &&
      /nothing is saved/.test(source(t)) &&
      status(t) === "Reset to the shipped defaults.",
  );
  check("focus stays on Reset", t.elements.sizingPolicyReset.focused);
}

console.log("[cancelling a reset keeps the unsaved warning]");
{
  const t = setup();
  t.ctx.markSizingPolicyEdited();
  t.ctx.resetSizingPolicyToDefaults();
  t.ctx.disarmSizingPolicyReset();
  check("after an edit", /^Not saved yet/.test(status(t)), status(t));
  t.ctx.saveSizingPolicyFromForm();
  t.ctx.resetSizingPolicyToDefaults();
  t.ctx.disarmSizingPolicyReset();
  check("and not once saved", status(t) === "", status(t));
  t.ctx.markSizingPolicyEdited();
  t.ctx.resetSizingPolicyToDefaults();
  t.ctx.resetSizingPolicyToDefaults();
  t.ctx.resetSizingPolicyToDefaults();
  t.ctx.disarmSizingPolicyReset();
  check("nor once reset", status(t) === "", status(t));
}

console.log("[an unsaved edit is said]");
{
  const t = setup();
  t.ctx.markSizingPolicyEdited();
  check("edits are flagged", /^Not saved yet/.test(status(t)), status(t));
  check(
    "every control reports its edits",
    (html(t).match(/data-on-input="markSizingPolicyEdited"/g) || []).length ===
      t.run("sizingPolicyFields()").length,
  );
}

console.log("[the preview follows the selections, saved or not]");
{
  const t = setup();
  t.ctx.renderSizingPolicyPreview();
  const preview = () => t.elements.sizingPolicyPreview.innerHTML;
  // Cells by Criticality row, in ENV order: production, staging, dev.
  const cells = (name) =>
    [
      ...(
        preview().match(
          new RegExp(`<th scope="row">${name}</th>(.*?)</tr>`),
        )?.[1] || ""
      ).matchAll(/<td>(.*?)<\/td>/g),
    ].map((m) => m[1]);
  check(
    "one row per Criticality, one column per ENV class",
    (preview().match(/<th scope="row">/g) || []).length === 4 &&
      (preview().match(/<th scope="col">/g) || []).length === 4,
    preview(),
  );
  check(
    "the shipped policy resolves through ENV cap and memory cap",
    plain(cells("Critical")) ===
      plain([
        "CPU p99, memory p95",
        "CPU p95, memory p95",
        "CPU Average, memory Average",
      ]),
    plain(cells("Critical")),
  );
  check(
    "and says it is what a run uses",
    /also what a run uses/.test(preview()),
  );

  t.ctx.document.getElementById("sp-previewWorkload").value = "batch";
  t.ctx.renderSizingPolicyPreview();
  check(
    "a workload minimum raises the cell",
    cells("Low")[0] === "CPU Peak, memory p95",
    plain(cells("Low")),
  );

  t.ctx.document.getElementById("sp-previewWorkload").value = "";
  field(t, "criticality", "low").value = "peak";
  t.ctx.markSizingPolicyEdited();
  check(
    "an unsaved selection shows, beside what a run still uses",
    cells("Low")[0] ===
      'CPU Peak, memory p95<span class="policy-preview-now">a run uses CPU p90, memory p90</span>' &&
      /Includes unsaved selections/.test(preview()),
    plain(cells("Low")),
  );
  check("nothing was stored to show it", !t.store.has(KEY));
  t.ctx.saveSizingPolicyFromForm();
  check(
    "once saved it is the only figure",
    cells("Low")[0] === "CPU Peak, memory p95" &&
      /also what a run uses/.test(preview()),
    plain(cells("Low")),
  );
}

console.log("[export writes the policy a run uses, not the form]");
{
  const t = setup();
  t.ctx.exportSizingPolicy();
  const doc = () => JSON.parse(t.downloads.at(-1).blob.content);
  check(
    "with nothing saved it says the file holds the defaults",
    /shipped defaults \(nothing is saved/.test(status(t)) &&
      plain(doc().policy) === plain(t.run("DEFAULT_SIZING_POLICY")),
    status(t),
  );
  check(
    "the file is versioned and named for the page",
    doc().format === "cir-sizing-policy" &&
      doc().v === 1 &&
      doc().page === "index" &&
      /^sizing_policy_index_.*\.json$/.test(t.downloads.at(-1).name),
    t.downloads.at(-1).name,
  );
  field(t, "criticality", "low").value = "peak";
  t.ctx.markSizingPolicyEdited();
  t.ctx.exportSizingPolicy();
  check(
    "an unsaved selection is left out, and said",
    doc().policy.criticality.low === "p90" &&
      /Unsaved selections are not in the file/.test(status(t)),
    status(t),
  );
  t.ctx.saveSizingPolicyFromForm();
  t.ctx.exportSizingPolicy();
  check(
    "a saved policy is what is written",
    doc().policy.criticality.low === "peak" &&
      status(t) === "Exported the saved policy.",
    status(t),
  );
}
{
  const t = setup({ storageThrows: true });
  t.ctx.exportSizingPolicy();
  check(
    "unreadable storage exports nothing",
    t.downloads.length === 0 && /^Not exported/.test(status(t)),
    status(t),
  );
}

// A picked file, delivered the way the FileReader stub hands it over.
function pick(t, text, size) {
  t.ctx.FileReader = class {
    /** @type {any} */
    onload = null;
    readAsText(file) {
      this.result = file.text;
      this.onload();
    }
  };
  const input = { files: [{ text, size: size ?? text.length }], value: "x" };
  t.ctx.handleSizingPolicyImportFile(input);
  return input;
}

console.log("[a slow read of an earlier pick is dropped]");
{
  const t = setup();
  const readers = [];
  t.ctx.FileReader = class {
    readAsText() {
      readers.push(this);
    }
  };
  for (let i = 0; i < 2; i++) {
    t.ctx.handleSizingPolicyImportFile({
      files: [{ size: 2 }],
      value: "x",
    });
  }
  readers[1].result = "not json";
  readers[1].onload();
  const shown = status(t);
  readers[0].onerror();
  check("the later answer stays", status(t) === shown, status(t));
}

console.log("[an accepted file fills the form and stores nothing]");
{
  const t = setup();
  const policy = JSON.parse(plain(t.run("DEFAULT_SIZING_POLICY")));
  policy.criticality.low = "peak";
  policy.workload.database = "avg";
  policy.workload.cache = "p99";
  policy.veto.p95Max = 70.5;
  const text = plain({
    format: "cir-sizing-policy",
    v: 1,
    page: "gcp",
    policy,
  });
  const input = pick(t, text);
  check(
    "every setting lands on the form",
    field(t, "criticality", "low").value === "peak" &&
      field(t, "workload", "database").value === "avg" &&
      field(t, "workload", "cache").value === "p99" &&
      field(t, "veto", "p95Max").value === "70.5",
  );
  check(
    "nothing is stored until Save, and it says so",
    !t.store.has(KEY) && /not saved yet/.test(status(t)),
    status(t),
  );
  check("another page's file is named", /from the gcp page/.test(status(t)));
  check("the same file can be picked again", input.value === "");
  t.ctx.saveSizingPolicyFromForm();
  check(
    "Save then stores exactly the file's policy",
    plain(stored(t).index) === plain(policy),
    t.store.get(KEY),
  );
}

console.log("[a refused file says why and changes nothing]");
{
  const good = () => ({
    format: "cir-sizing-policy",
    v: 1,
    page: "aws",
    policy: {
      v: 1,
      criticality: { critical: "p99", high: "p95", medium: "p90", low: "peak" },
      workload: { database: "p95", batch: "peak" },
      envCeiling: { production: "peak", staging: "p95", dev: "avg" },
      memoryCeiling: "p95",
      veto: { peakMin: 95, p95Max: 85 },
    },
  });
  const edit = (change) => {
    const doc = good();
    change(doc);
    return JSON.stringify(doc);
  };
  const seed = {
    [KEY]: JSON.stringify({ index: { v: 1, memoryCeiling: "avg" } }),
  };
  /** @type {[string, string, RegExp][]} */
  const cases = [
    ["not JSON", "{oops", /not valid JSON/],
    ["not an object", "[1]", /not a sizing policy file/],
    [
      "another format",
      edit((d) => (d.format = "x")),
      /not a sizing policy file/,
    ],
    ["another version", edit((d) => (d.v = 2)), /different version/],
    ["an extra field", edit((d) => (d.extra = 1)), /does not read/],
    ["no policy", edit((d) => delete d.policy), /holds no policy/],
    ["an old policy", edit((d) => (d.policy.v = 0)), /version 0/],
    [
      "a misspelt field",
      edit((d) => (d.policy.memoryCieling = "p90")),
      /does not read/,
    ],
    [
      "a missing cell",
      edit((d) => delete d.policy.criticality.low),
      /missing criticality\.low/,
    ],
    [
      "a missing shipped minimum",
      edit((d) => delete d.policy.workload.batch),
      /missing workload\.batch/,
    ],
    ["a missing group", edit((d) => delete d.policy.veto), /missing veto/],
    [
      "an unknown statistic",
      edit((d) => (d.policy.envCeiling.dev = "p12")),
      /"p12" is not a statistic/,
    ],
    [
      "a prototype key",
      edit(() => {}).replace('"low":"peak"', '"low":"peak","__proto__":"p99"'),
      /"__proto__" is not a recognised/,
    ],
    [
      "an object that cannot be printed",
      edit((d) => (d.policy.memoryCeiling = { toString: 1 })),
      /"an object" is not a statistic/,
    ],
    [
      "a version that cannot be printed",
      edit((d) => (d.policy.v = { toString: 1 })),
      /version an object/,
    ],
    [
      "a threshold out of range",
      edit((d) => (d.policy.veto.peakMin = 101)),
      /veto\.peakMin/,
    ],
    ["an oversized text", " ".repeat(65 * 1024), /larger than 64 KB/],
  ];
  const t = setup({ seedStorage: seed });
  pick(
    t,
    edit(() => {}),
  );
  check("the baseline file is accepted", /^Imported/.test(status(t)));
  for (const [name, text, why] of cases) {
    const fresh = setup({ seedStorage: seed });
    const form = () =>
      plain(
        fresh
          .run("sizingPolicyFields()")
          .map((f) => fresh.ctx.document.getElementById(f.id).value),
      );
    const before = form();
    let threw = "";
    try {
      pick(fresh, text, 10);
    } catch (e) {
      threw = String(e);
    }
    check(
      `${name}: refused with the reason`,
      !threw &&
        status(fresh).startsWith("Import refused: ") &&
        status(fresh).endsWith("Nothing was changed.") &&
        why.test(status(fresh)),
      threw || status(fresh),
    );
    check(
      `${name}: form and storage untouched`,
      form() === before && fresh.store.get(KEY) === seed[KEY],
    );
  }
  const big = setup();
  let read = false;
  big.ctx.FileReader = class {
    readAsText() {
      read = true;
    }
  };
  big.ctx.handleSizingPolicyImportFile({
    files: [{ size: 65 * 1024 }],
    value: "",
  });
  check(
    "an oversized file is refused before it is read",
    !read && /larger than 64 KB/.test(status(big)),
    status(big),
  );
}

console.log("[a pack states its values, fills the form and waits for Save]");
{
  const t = setup();
  const packs = t.run("SIZING_POLICY_PACKS");
  const built = Object.fromEntries(
    packs.map((p) => [p.id, JSON.parse(plain(p.policy()))]),
  );
  check(
    "four packs, each a policy the file reader accepts whole",
    plain(Object.keys(built)) ===
      plain(["shipped", "higher", "lower", "peak"]) &&
      packs.every(
        (p) =>
          t.ctx.parseSizingPolicyFile(
            plain(t.ctx.buildSizingPolicyFile("aws", p.policy())),
          ).ok,
      ),
  );
  check(
    "shipped is the shipped policy",
    plain(built.shipped) === plain(t.run("DEFAULT_SIZING_POLICY")),
  );
  const cells = (p) => [
    ...Object.values(p.criticality),
    p.workload.database,
    p.workload.batch,
    ...Object.values(p.envCeiling),
    p.memoryCeiling,
  ];
  for (const [id, expected] of [
    ["higher", "peak p99 p95 p95 p99 peak peak p99 p90 p99"],
    ["lower", "p95 p90 avg avg p90 p99 p99 p90 avg p90"],
    ["peak", "peak peak peak peak peak peak peak peak peak peak"],
  ]) {
    check(
      `${id} sets what its text says`,
      cells(built[id]).join(" ") === expected &&
        plain(built[id].veto) === plain(built.shipped.veto),
      cells(built[id]).join(" "),
    );
  }

  const pickPack = (id) => {
    t.ctx.document.getElementById("sp-pack").value = id;
    t.ctx.showSizingPackText();
  };
  pickPack("peak");
  check(
    "choosing a pack shows its text and changes no setting",
    /set to Peak/.test(t.elements.sizingPolicyPackText.textContent) &&
      field(t, "criticality", "low").value === "p90",
    t.elements.sizingPolicyPackText.textContent,
  );
  t.ctx.applySizingPolicyPack();
  check(
    "loading it fills the form and stores nothing",
    field(t, "criticality", "low").value === "peak" &&
      field(t, "envCeiling", "dev").value === "peak" &&
      !t.store.has(KEY) &&
      /Loaded "Peak everywhere".*not saved yet/.test(status(t)),
    status(t),
  );
  t.ctx.saveSizingPolicyFromForm();
  check(
    "Save stores exactly the pack",
    plain(stored(t).index) === plain(built.peak),
    t.store.get(KEY),
  );
}

console.log("[advanced settings are hidden until asked for or in effect]");
{
  const groups = (t) =>
    t
      .run("SIZING_ADVANCED_CONTROLS")
      .map((c) => t.elements[`sp-group-${c.group}`].hidden);
  const note = (t) => t.elements.sizingPolicyAdvancedNote.textContent;
  const box = (t) => t.ctx.document.getElementById("sizingPolicyAdvanced");
  const toggle = (t, on) => {
    box(t).checked = on;
    t.ctx.toggleSizingAdvanced();
  };

  const t = setup();
  check(
    "every registered group is one the editor draws",
    t
      .run("SIZING_ADVANCED_CONTROLS")
      .every((c) => html(t).includes(`id="sp-group-${c.group}"`)),
  );
  check(
    "shipped values: hidden",
    plain(groups(t)) === plain([true, true]) && !box(t).checked,
  );
  toggle(t, true);
  check("asked for: shown", plain(groups(t)) === plain([false, false]));
  toggle(t, false);
  check(
    "hidden again, with nothing to warn of",
    plain(groups(t)) === plain([true, true]) && note(t) === "",
    note(t),
  );
  field(t, "veto", "p95Max").value = "70";
  toggle(t, false);
  check(
    "hiding a changed setting says it still applies",
    /differ from the shipped defaults and still apply/.test(note(t)),
    note(t),
  );

  field(t, "veto", "peakMin").value = "0";
  t.ctx.saveSizingPolicyFromForm();
  check(
    "a refused hidden threshold is shown before it is focused",
    plain(groups(t)) === plain([false, false]) &&
      field(t, "veto", "peakMin").focused,
  );

  const changed = setup({
    seedStorage: {
      [KEY]: JSON.stringify({ index: { v: 1, memoryCeiling: "peak" } }),
    },
  });
  check(
    "a saved setting that differs opens them",
    plain(groups(changed)) === plain([false, false]) && box(changed).checked,
  );

  const packed = setup();
  packed.ctx.document.getElementById("sp-pack").value = "higher";
  packed.ctx.applySizingPolicyPack();
  check(
    "so does a pack that changes one",
    plain(groups(packed)) === plain([false, false]),
  );
}

// A page without the panel is not an error.
{
  const t = buildContext({ missingElements: ["sizingPolicyPanel"] });
  let threw = false;
  try {
    t.ctx.renderSizingPolicyPanel();
  } catch {
    threw = true;
  }
  check("a page without the panel is left alone", !threw);
}

console.log("[a SQL Server name follows Database unless given its own]");
{
  const t = setup();
  check(
    "it starts as Same as Database",
    field(t, "workload", "mssql").value === "" &&
      html(t).includes('<option value="" selected>Same as Database</option>'),
  );
  field(t, "workload", "mssql").value = "avg";
  field(t, "workload", "sql").value = "peak";
  t.ctx.saveSizingPolicyFromForm();
  const p = t.ctx.loadSizingPolicy();
  check(
    "a choice is stored, Average included, and the others stay unlisted",
    p.workload.mssql === "avg" &&
      p.workload.sql === "peak" &&
      !("sqlserver" in p.workload),
    plain(p.workload),
  );
}

process.exitCode = state.failures ? 1 : 0;
