// How busy a machine is expected to be, given its Criticality. Read only by the upload
// check, which asks about a p95 outside these limits and changes nothing. Kept apart
// from the sizing policy so editing it never makes two runs look differently sized.
//
// Each side resolves on its own, most specific first: the row's Expected Use Min/Max
// cell, then its application, then its environment class, then its Criticality. In the
// application and environment layers an absent side inherits and null turns it off.

const EXPECTED_USE_VERSION = 1;
const EXPECTED_USE_SIDES = ["min", "max"];

// Percent; "below min" and "above max" are both strict.
const DEFAULT_EXPECTED_USE = Object.freeze({
  v: EXPECTED_USE_VERSION,
  criticality: Object.freeze({
    critical: Object.freeze({ min: 10, max: 85 }),
    high: Object.freeze({ min: 10, max: 85 }),
    medium: Object.freeze({ min: 5, max: 90 }),
    low: Object.freeze({ min: null, max: 85 }),
  }),
  // "dev" is the engine's class for Dev, Test and QA, which idle by design.
  environment: Object.freeze({ dev: Object.freeze({ min: null }) }),
  applications: Object.freeze({}),
});

const isExpectedUseLimit = (v) =>
  v === null || (typeof v === "number" && v >= 0 && v <= 100);

// The key an application is matched on, the same folding the app→workload map uses.
const expectedUseAppKey = (name) =>
  String(name == null ? "" : name)
    .trim()
    .toLowerCase();

// One {min, max} entry over `base`. A bad side keeps the base's and is named.
function readExpectedUseEntry(given, base, label, problems) {
  const entry = { ...base };
  if (!isPlainObject(given)) {
    problems.push(`${label} must be an object`);
    return entry;
  }
  for (const side of Object.keys(given)) {
    if (!EXPECTED_USE_SIDES.includes(side)) {
      problems.push(`${label}: "${side}" is not min or max`);
    } else if (!isExpectedUseLimit(given[side])) {
      // Parsed JSON can carry its own toString, which String() would call.
      const bad = given[side];
      const shown = bad && typeof bad === "object" ? "an object" : String(bad);
      problems.push(
        `${label}.${side}: "${shown}" must be a number from 0 to 100, or null for off`,
      );
    } else {
      entry[side] = given[side];
    }
  }
  if (
    typeof entry.min === "number" &&
    typeof entry.max === "number" &&
    entry.min > entry.max
  ) {
    problems.push(`${label}: min is above max`);
  }
  return entry;
}

// Validates stored or edited settings into a ValidationResult whose value is always
// usable. Another version is dropped for the defaults. A given `environment` or
// `applications` map replaces the default one whole, so removing an entry sticks;
// `criticality` is filled side by side from the defaults.
function normalizeExpectedUseSettings(raw) {
  /** @type {string[]} */
  const problems = [];
  const vocab = sizingPolicyVocabulary();
  const value = JSON.parse(JSON.stringify(DEFAULT_EXPECTED_USE));
  if (raw === undefined || raw === null) {
    return new ValidationResult(value, problems);
  }
  if (!isPlainObject(raw) || raw.v !== EXPECTED_USE_VERSION) {
    problems.push("these expected-use settings are not a supported version");
    return new ValidationResult(value, problems);
  }

  const readMap = (name, keyOf, apply) => {
    const given = raw[name];
    if (given === undefined) return;
    if (!isPlainObject(given)) {
      problems.push(`${name} must be an object`);
      return;
    }
    const entries = new Map();
    for (const k of Object.keys(given)) {
      const key = keyOf(k);
      if (!key) problems.push(`${name}: "${k}" is not recognised`);
      else if (entries.has(key)) {
        problems.push(`${name}: "${key}" is given twice`);
      } else entries.set(key, given[k]);
    }
    apply(entries);
  };
  const oneOf = (allowed) => (k) => (allowed.includes(k) ? k : "");
  // fromEntries, so an application literally named "__proto__" stays an own key.
  const replace = (name) => (entries) => {
    value[name] = Object.fromEntries(
      [...entries].map(([k, v]) => [
        k,
        readExpectedUseEntry(v, {}, `${name}.${k}`, problems),
      ]),
    );
  };

  readMap("criticality", oneOf(vocab.criticality), (entries) => {
    for (const [k, v] of entries) {
      value.criticality[k] = readExpectedUseEntry(
        v,
        value.criticality[k],
        `criticality.${k}`,
        problems,
      );
    }
  });
  readMap("environment", oneOf(vocab.envClasses), replace("environment"));
  readMap("applications", expectedUseAppKey, replace("applications"));
  return new ValidationResult(value, problems);
}

// A per-server cell: blank inherits, a number from 0 to 100 (an optional "%") applies,
// anything else is unusable and is reported rather than read as something near it.
function parseExpectedUseCell(raw) {
  const text = String(raw == null ? "" : raw).trim();
  if (!text) return { value: undefined, bad: false };
  const match = /^(\d+(?:\.\d+)?)\s*%?$/.exec(text);
  const n = match ? Number(match[1]) : NaN;
  return n >= 0 && n <= 100
    ? { value: n, bad: false }
    : { value: undefined, bad: true };
}

// The limits for one row: { criticality, min, max, unusable }. `row` carries raw
// strings { env, criticality, app, min, max }; `settings` is a normalised value. A
// blank or unrecognised Criticality gives a null criticality and no limits. A side
// whose cell is unusable is null, not inherited: the user meant to say otherwise.
function resolveExpectedUse(row, settings) {
  /** @type {string[]} */
  const unusable = [];
  const server = {};
  for (const side of EXPECTED_USE_SIDES) {
    const cell = parseExpectedUseCell(row[side]);
    if (cell.bad) unusable.push(side);
    server[side] = cell.bad ? null : cell.value;
  }

  const own = (map, key) =>
    Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  const critKey = String(row.criticality == null ? "" : row.criticality)
    .trim()
    .toLowerCase();
  const byCriticality = own(settings.criticality, critKey);
  const layers = byCriticality
    ? [
        server,
        own(settings.applications, expectedUseAppKey(row.app)),
        own(settings.environment, sizingEnvClass(row.env) || ""),
        byCriticality,
      ]
    : [];

  const limit = (side) => {
    for (const layer of layers) {
      if (layer && layer[side] !== undefined) return layer[side];
    }
    return null;
  };
  let min = limit("min");
  let max = limit("max");
  // Layers can cross (an application's min above the Criticality's max).
  if (min !== null && max !== null && min > max) {
    unusable.push("crossed");
    min = null;
    max = null;
  }
  return {
    criticality: byCriticality ? critKey : null,
    min,
    max,
    unusable,
  };
}

// ─── Storage (page-only) ────────────────────────────────────────────────────
// One entry per tool page, like the sizing policy.
function loadExpectedUseSettings() {
  try {
    const store = readStoredObject(STORAGE_KEYS.expectedUse);
    const page = sizingPolicyPageKey();
    return normalizeExpectedUseSettings(
      Object.prototype.hasOwnProperty.call(store, page)
        ? store[page]
        : undefined,
    ).value;
  } catch {
    return normalizeExpectedUseSettings(undefined).value;
  }
}

// Returns { ok, reason, problems }. Settings that fail validation are not saved.
function saveExpectedUseSettings(settings) {
  const checked = normalizeExpectedUseSettings(settings);
  if (!settings || !checked.ok) {
    return { ok: false, reason: "invalid", problems: checked.problems };
  }
  try {
    const store = readStoredObject(STORAGE_KEYS.expectedUse);
    // defineProperty: assigning to "__proto__" would store nothing and report success.
    Object.defineProperty(store, sizingPolicyPageKey(), {
      value: checked.value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return {
      ...AppStorage.write("expectedUse", JSON.stringify(store)),
      problems: [],
    };
  } catch {
    return { ok: false, reason: "unavailable", problems: [] };
  }
}
