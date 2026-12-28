// Sizing policy: which utilization statistic a row is sized on, chosen from its ENV,
// Criticality and Workload. Pure data plus a pure resolver; a run reads it only when
// Size against is the per-row policy. Storage is page-only and never called in the
// worker, like user rules.
//
// A statistic is chosen in three steps: Criticality and Workload each name one, the
// higher wins, then the row's ENV caps it. ENV is the dominant axis on purpose: a Dev
// database must not be sized on the figure a Production database is.

const SIZING_POLICY_VERSION = 1;

// Ascending. Sizing on a lower statistic than a VM needs under-provisions it, so
// "higher" always means "safer".
const SIZING_STATISTIC_LADDER = ["avg", "p90", "p95", "p99", "peak"];

// The shipped defaults, a documented starting point and not a tuned result: CPU is
// bursty and memory usually is not, so memory is held at p95 or below.
const DEFAULT_SIZING_POLICY = Object.freeze({
  v: SIZING_POLICY_VERSION,
  criticality: Object.freeze({
    critical: "p99",
    high: "p95",
    medium: "p90",
    low: "p90",
  }),
  workload: Object.freeze({ database: "p95", batch: "peak" }),
  envCeiling: Object.freeze({ production: "peak", staging: "p95", dev: "avg" }),
  memoryCeiling: "p95",
  // The safety veto's thresholds, in percent: a downsize is held for review when the
  // dimension's Peak reaches peakMin or its p95 is above p95Max. Starting points, like
  // the rest of the defaults.
  veto: Object.freeze({ peakMin: 95, p95Max: 85 }),
});
const SIZING_VETO_KEYS = ["peakMin", "p95Max"];

// A policy as plain data, deep-copied so no holder can edit another's. A structured
// clone (the worker message) drops the class, which normalizeSizingPolicy restores.
class Policy {
  constructor(source) {
    this.v = source.v;
    this.criticality = { ...source.criticality };
    this.workload = { ...source.workload };
    this.envCeiling = { ...source.envCeiling };
    this.memoryCeiling = source.memoryCeiling;
    this.veto = { ...source.veto };
  }
}

// A validator's outcome: the usable value, and every problem found on the way to it.
class ValidationResult {
  constructor(value, problems) {
    this.value = value;
    /** @type {string[]} */
    this.problems = problems;
  }

  get ok() {
    return this.problems.length === 0;
  }
}

function sizingStatisticRank(statistic) {
  return SIZING_STATISTIC_LADDER.indexOf(statistic);
}

function higherSizingStatistic(a, b) {
  return sizingStatisticRank(a) >= sizingStatisticRank(b) ? a : b;
}

function lowerSizingStatistic(a, b) {
  return sizingStatisticRank(a) <= sizingStatisticRank(b) ? a : b;
}

const _hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// A rejected value as a message names it. String() throws on an object whose own
// toString is not a function, which parsed JSON can hold.
const _shown = (value) =>
  value !== null && typeof value === "object" ? "an object" : String(value);

// The vocabularies a policy may name, read live from the engine so a policy can never
// offer a value the engine does not recognise. Workload keys are lower-cased names.
function sizingPolicyVocabulary() {
  const recognized =
    /** @type {{ criticality?: string[], workload?: string[], envClasses?: Record<string, string[]> }} */ (
      (typeof RuleEngine !== "undefined" && RuleEngine.RECOGNIZED) || {}
    );
  return {
    criticality: (recognized.criticality || []).slice(),
    workload: (recognized.workload || []).map((w) => String(w).toLowerCase()),
    envClasses: Object.keys(recognized.envClasses || {}),
  };
}

// Validates a stored or imported policy into a ValidationResult. An entry from
// another version, or anything that is not an object, is dropped for the default: it
// asks again rather than replaying a shape this code no longer understands. Within a
// current-version policy, each bad cell falls back to that cell's default and is named
// in `problems`, so nothing is silently reinterpreted.
function normalizeSizingPolicy(raw) {
  const problems = [];
  const fallback = () =>
    new ValidationResult(new Policy(DEFAULT_SIZING_POLICY), problems);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fallback();
  }
  if (raw.v !== SIZING_POLICY_VERSION) {
    problems.push(`policy version ${_shown(raw.v)} is not supported`);
    return fallback();
  }

  const vocab = sizingPolicyVocabulary();
  const valid = (s) => sizingStatisticRank(s) >= 0;
  const policy = new Policy(DEFAULT_SIZING_POLICY);

  const readMap = (name, allowedKeys, key) => {
    const given = raw[name];
    if (given === undefined) return;
    if (!given || typeof given !== "object" || Array.isArray(given)) {
      problems.push(`${name} must be an object`);
      return;
    }
    for (const k of Object.keys(given)) {
      if (!allowedKeys.includes(k)) {
        problems.push(`${name}: "${k}" is not a recognised ${key}`);
      } else if (!valid(given[k])) {
        problems.push(`${name}.${k}: "${_shown(given[k])}" is not a statistic`);
      } else {
        Object.defineProperty(policy[name], k, {
          value: given[k],
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    }
  };
  readMap("criticality", vocab.criticality, "criticality");
  readMap("workload", vocab.workload, "workload");
  readMap("envCeiling", vocab.envClasses, "environment");

  if (raw.memoryCeiling !== undefined) {
    if (valid(raw.memoryCeiling)) policy.memoryCeiling = raw.memoryCeiling;
    else
      problems.push(
        `memoryCeiling: "${_shown(raw.memoryCeiling)}" is not a statistic`,
      );
  }

  if (raw.veto !== undefined) {
    const given = raw.veto;
    if (!given || typeof given !== "object" || Array.isArray(given)) {
      problems.push("veto must be an object");
    } else {
      for (const k of Object.keys(given)) {
        const v = given[k];
        if (!SIZING_VETO_KEYS.includes(k)) {
          problems.push(`veto: "${k}" is not a recognised threshold`);
        } else if (typeof v !== "number" || !(v > 0 && v <= 100)) {
          problems.push(
            `veto.${k}: "${_shown(v)}" must be a number above 0 and at most 100`,
          );
        } else {
          policy.veto[k] = v;
        }
      }
    }
  }
  return new ValidationResult(policy, problems);
}

// Classes an ENV string by the engine's own grouping. Returns null for blank or
// unrecognised, which the resolver treats as the safest (highest) ceiling.
function sizingEnvClass(env) {
  const classes =
    (typeof RuleEngine !== "undefined" &&
      RuleEngine.RECOGNIZED &&
      RuleEngine.RECOGNIZED.envClasses) ||
    {};
  const value = String(env == null ? "" : env)
    .trim()
    .toLowerCase();
  if (!value) return null;
  for (const name of Object.keys(classes)) {
    if (classes[name].includes(value)) return name;
  }
  return null;
}

// Resolves the statistic for one row: { cpu, memory, reason, chain }. `row` carries the
// already-resolved env, criticality and workload strings (the caller applies the page
// defaults). A blank or unrecognised ENV is capped like Production, and a blank or
// unrecognised Criticality counts as medium: when unsure, size on the higher figure,
// never the lower. `reason` says so, so the choice is traceable.
function resolvePolicyStatistic(row, policy) {
  const p = policy || DEFAULT_SIZING_POLICY;
  const notes = [];

  const envClass = sizingEnvClass(row && row.env);
  const envUsed = envClass || "production";
  if (!envClass) notes.push("ENV not recognised, capped as production");

  const critKey = String((row && row.criticality) || "")
    .trim()
    .toLowerCase();
  const critKnown = _hasOwn(p.criticality, critKey);
  const critUsed = critKnown ? critKey : "medium";
  if (!critKnown) notes.push("Criticality not recognised, treated as medium");
  const critStat = p.criticality[critUsed];

  const wlKey = String((row && row.workload) || "")
    .trim()
    .toLowerCase();
  // A SQL Server name the policy says nothing about is a database.
  const wlListed =
    !_hasOwn(p.workload, wlKey) && RuleEngine.SQL_WORKLOADS.includes(wlKey)
      ? "database"
      : wlKey;
  const wlStat = _hasOwn(p.workload, wlListed) ? p.workload[wlListed] : null;

  const wanted = wlStat ? higherSizingStatistic(critStat, wlStat) : critStat;
  const cpu = lowerSizingStatistic(wanted, p.envCeiling[envUsed]);
  const memory = lowerSizingStatistic(cpu, p.memoryCeiling);

  const parts = [`${envUsed}`, `${critUsed}`];
  if (wlStat) parts.push(wlKey);
  const capped = cpu !== wanted ? `, capped by ${envUsed} to ${cpu}` : "";
  const reason =
    `${parts.join(" + ")} → ${wanted}${capped}` +
    (notes.length ? ` (${notes.join("; ")})` : "");
  const chain = [
    `Criticality ${critUsed} \u2192 ${critStat}`,
    wlStat
      ? `Workload ${wlKey} \u2192 ${wlStat}; higher is ${wanted}`
      : "Workload sets none",
    `ENV ${envUsed} cap ${p.envCeiling[envUsed]} \u2192 CPU ${cpu}`,
    `memory cap ${p.memoryCeiling} \u2192 memory ${memory}`,
    ...notes,
  ].join("; ");
  return { cpu, memory, reason, chain };
}

// ─── The policy file ────────────────────────────────────────────────────────
const SIZING_POLICY_FILE_FORMAT = "cir-sizing-policy";
const SIZING_POLICY_FILE_VERSION = 1;
// A policy is under 1 KB; anything past this is not one.
const SIZING_POLICY_FILE_MAX_BYTES = 64 * 1024;

function buildSizingPolicyFile(page, policy) {
  return {
    format: SIZING_POLICY_FILE_FORMAT,
    v: SIZING_POLICY_FILE_VERSION,
    page,
    policy,
  };
}

// Reads an untrusted policy file: { ok: true, policy, page } or { ok: false, reason }.
// Stricter than the stored-value reader: a file missing a setting, or carrying one
// this version does not read, is refused rather than completed from the defaults.
function parseSizingPolicyFile(text) {
  const refused = (reason) => ({ ok: false, reason });
  const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  if (text.length > SIZING_POLICY_FILE_MAX_BYTES) {
    return refused("the file is larger than 64 KB");
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return refused("the file is not valid JSON");
  }
  if (!isMap(doc) || doc.format !== SIZING_POLICY_FILE_FORMAT) {
    return refused("this is not a sizing policy file");
  }
  if (doc.v !== SIZING_POLICY_FILE_VERSION) {
    return refused("the file was written by a different version of this tool");
  }
  const envelope = Object.keys(buildSizingPolicyFile("", null));
  if (Object.keys(doc).some((k) => !envelope.includes(k))) {
    return refused("the file has a field this version does not read");
  }
  const given = doc.policy;
  if (!isMap(given)) return refused("the file holds no policy");
  const checked = normalizeSizingPolicy(given);
  if (!checked.ok) return refused(checked.problems.slice(0, 3).join("; "));

  const shipped = new Policy(DEFAULT_SIZING_POLICY);
  if (Object.keys(given).some((k) => !_hasOwn(shipped, k))) {
    return refused("the policy has a field this version does not read");
  }
  const missing = [];
  for (const [name, value] of Object.entries(shipped)) {
    if (!_hasOwn(given, name)) missing.push(name);
    else if (isMap(value)) {
      for (const k of Object.keys(value)) {
        if (!_hasOwn(given[name], k)) missing.push(`${name}.${k}`);
      }
    }
  }
  if (missing.length) {
    return refused(`the policy is incomplete, missing ${missing.join(", ")}`);
  }
  return {
    ok: true,
    policy: checked.value,
    page: typeof doc.page === "string" ? doc.page.slice(0, 64) : "",
  };
}

// ─── The record of the policy a run used ────────────────────────────────────
// Three states: a policy (the run sized on it), null (the run sized without one) and
// undefined (not recorded: made before recording, or unreadable). Reading never
// supplies a default: a cell the record lacks must not read as the shipped value.
function readSizingPolicyRecord(given) {
  if (given === null) return null;
  if (!given || typeof given !== "object" || Array.isArray(given)) {
    return undefined;
  }
  const { notUsed, ...raw } = given;
  if (
    notUsed !== undefined &&
    !(
      Array.isArray(notUsed) &&
      notUsed.length &&
      notUsed.every((n) => typeof n === "string")
    )
  ) {
    return undefined;
  }
  const exactly = (obj, keys) =>
    Boolean(obj) &&
    Object.keys(obj).length === keys.length &&
    keys.every((k) => _hasOwn(obj, k));
  // Extra workload overrides are allowed; a missing shipped cell is not.
  const covers = (name) =>
    Boolean(raw[name]) &&
    Object.keys(DEFAULT_SIZING_POLICY[name]).every((k) =>
      _hasOwn(raw[name], k),
    );
  const complete =
    exactly(raw, Object.keys(new Policy(DEFAULT_SIZING_POLICY))) &&
    exactly(raw.veto, SIZING_VETO_KEYS) &&
    ["criticality", "workload", "envCeiling"].every(covers);
  if (!complete || !normalizeSizingPolicy(raw).ok) return undefined;
  return recordSizingPolicy(new Policy(raw), notUsed || []);
}

// The policy a run sized on, marked with what of the stored one it could not use and
// took from the shipped defaults. Capped: the text can come from an imported file.
function recordSizingPolicy(policy, notUsed) {
  if (!policy || !notUsed.length) return policy;
  /** @type {Policy & { notUsed?: string[] }} */
  const record = new Policy(policy);
  record.notUsed = notUsed.slice(0, 10).map((n) => n.slice(0, 200));
  return record;
}

// Each setting two recorded policies disagree on, as "label a → b".
function sizingPolicyDifferences(a, b) {
  const cells = (p) => {
    /** @type {Map<string, string | number>} */
    const out = new Map();
    for (const [label, map] of [
      ["Criticality ", p.criticality],
      ["Workload ", p.workload],
      ["ENV cap ", p.envCeiling],
    ]) {
      for (const [k, v] of Object.entries(map)) out.set(label + k, v);
    }
    out.set("Memory cap", p.memoryCeiling);
    out.set("Veto Peak at or above", p.veto.peakMin);
    out.set("Veto p95 above", p.veto.p95Max);
    return out;
  };
  const before = cells(a);
  const after = cells(b);
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((k) => before.get(k) !== after.get(k))
    .map((k) => `${k} ${before.get(k) ?? "none"} → ${after.get(k) ?? "none"}`);
}

// What a comparison says about two runs' policies: { differs, text }, or null when
// neither run used one and there is nothing to say.
function compareSizingPolicies(rawA, rawB, nameA, nameB) {
  const a = readSizingPolicyRecord(rawA);
  const b = readSizingPolicyRecord(rawB);
  if (a === undefined || b === undefined) {
    const missing = [a === undefined && nameA, b === undefined && nameB]
      .filter(Boolean)
      .join(" or ");
    return {
      differs: false,
      text: `Sizing policy: not recorded for ${missing}, so it cannot be compared.`,
    };
  }
  if (a === null && b === null) return null;
  if (a === null || b === null) {
    const [without, withOne] = a === null ? [nameA, nameB] : [nameB, nameA];
    return {
      differs: true,
      text: `Sizing policy differs: ${without} did not use one, ${withOne} did.`,
    };
  }
  const changes = sizingPolicyDifferences(a, b);
  const partial = [a.notUsed && nameA, b.notUsed && nameB]
    .filter(Boolean)
    .map(
      (name) =>
        ` The saved policy was not used in full for ${name}; shipped defaults filled the rest.`,
    )
    .join("");
  return changes.length
    ? {
        differs: true,
        text: `Sizing policy differs (${nameA} → ${nameB}): ${changes.join("; ")}.${partial}`,
      }
    : {
        differs: false,
        text: `Sizing policy: the same in ${nameA} and ${nameB}.${partial}`,
      };
}

// ─── Storage (page-only; never called in the worker) ────────────────────────
// Scoped per page for the same reason user rules and presets are: the tool pages
// differ in what they offer. One entry per page, versioned, dropped if it is not.
function sizingPolicyPageKey() {
  return typeof userRulesPageKey === "function" ? userRulesPageKey() : "index";
}

function loadSizingPolicy() {
  return inspectSizingPolicy().policy;
}

// The policy a run on this page would use, and why it is that one, so the editor can
// say when something stored was not used. `saved`: this page has an entry. `readable`:
// storage answered. `problems`: what of the stored value was dropped for a default.
function inspectSizingPolicy() {
  const shipped = (problems, readable = true) => ({
    policy: new Policy(DEFAULT_SIZING_POLICY),
    saved: false,
    readable,
    problems,
  });
  const isMap = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  let text;
  try {
    text = localStorage.getItem(STORAGE_KEYS.sizingPolicies);
  } catch {
    return shipped([], false);
  }
  if (text === null) return shipped([]);
  let store;
  try {
    store = JSON.parse(text);
  } catch {
    store = null;
  }
  if (!isMap(store)) return shipped(["the stored policies cannot be read"]);
  const page = sizingPolicyPageKey();
  // Own entry only: the page key is a URL segment, never a safe property name.
  if (!_hasOwn(store, page)) return shipped([]);
  const checked = normalizeSizingPolicy(store[page]);
  if (!isMap(store[page])) checked.problems.push("the entry is not a policy");
  return {
    policy: checked.value,
    saved: true,
    readable: true,
    problems: checked.problems,
  };
}

// The one write of the whole per-page store.
function writeSizingPolicies(store) {
  const json = JSON.stringify(store);
  if (typeof AppStorage !== "undefined") {
    return AppStorage.write("sizingPolicies", json);
  }
  localStorage.setItem(STORAGE_KEYS.sizingPolicies, json);
  return { ok: true };
}

// Returns { ok, reason, problems }. A policy that fails validation is not saved: the
// problems are handed back so the caller can say what to fix.
function saveSizingPolicy(policy) {
  const checked = normalizeSizingPolicy(policy);
  if (!checked.ok) {
    return { ok: false, reason: "invalid", problems: checked.problems };
  }
  try {
    const store = readStoredObject(STORAGE_KEYS.sizingPolicies);
    // defineProperty, not assignment: assigning to "__proto__" sets the prototype and
    // stores nothing, so the save would report success and persist no policy.
    Object.defineProperty(store, sizingPolicyPageKey(), {
      value: checked.value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return { ...writeSizingPolicies(store), problems: [] };
  } catch {
    return { ok: false, reason: "unavailable", problems: [] };
  }
}

// Drops this page's entry, so it follows the shipped defaults again. { ok, reason }.
function removeSizingPolicy() {
  try {
    const store = readStoredObject(STORAGE_KEYS.sizingPolicies);
    delete store[sizingPolicyPageKey()];
    return writeSizingPolicies(store);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
