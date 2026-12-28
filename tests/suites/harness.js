// Shared test contexts. Centralised because forked copies drift (buildContext had
// been five copies, some grown a real classList.toggle / scrollIntoView /
// localStorage), letting a suite pass or fail on which copy it held rather than on
// the code under test.
//   - buildContext:       full simulated-DOM harness — loads the whole app into a
//                         vm with a fake page, for the ingest/UI suites.
//   - buildEngineContext: minimal DOM-free vm for the pure-engine suites (they
//                         compute over injected data, no page).
// Not named *-test.js, so run-all.js does not pick it up as a suite.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const {
  engineScripts,
  PROFILES,
  PROVIDER_APP,
} = require("../../scripts/pages/page-modules.js");

const REPO = path.resolve(__dirname, "..", "..");

// The engine comes from the pages' own manifest; the UI modules are the subset
// the suites drive.
const APP_SCRIPTS = [
  ...engineScripts(),
  "src/shared/app-core.js",
  "src/ui/ui-shell.js",
  "src/features/expected-use.js",
  "src/features/ingest.js",
  "src/features/manual-entry.js",
  "src/ui/form-controls.js",
  "src/core/engine/generate.js",
  "src/ui/user-rules-ui.js",
  "src/ui/sizing-policy-packs.js",
  "src/ui/sizing-policy-ui.js",
  "src/ui/expected-use-ui.js",
  "src/features/preview.js",
  "src/ui/charts.js",
  "src/features/downloads.js",
  ...Object.values(PROVIDER_APP).flat(),
];

/**
 * @param {object} [options]
 * @param {string[]} [options.missingElements] ids getElementById should return
 *   null for, to model a page that lacks that placeholder
 * @param {object} [options.seedStorage] initial localStorage contents
 * @param {string} [options.dataScript] provider data file (decides page providers)
 * @param {string[]} [options.dataScripts] several provider data files, for a
 *   multicloud page; overrides dataScript when given
 * @param {boolean} [options.storageThrows] model a browser where localStorage
 *   throws (private mode), so a suite can prove the flow survives it
 * @param {Function} [options.worker] a Worker class to expose on the sandbox, so
 *   a suite can model the recommendation worker (e.g. one that stalls). Omitted
 *   by default, exactly as before, so the app takes its no-Worker fallback path.
 * @param {boolean} [options.captureToasts] when true (the default) showToast is
 *   replaced by a capture into the returned `toasts` array; set false to keep the
 *   app's real showToast, for a suite that tests toast RENDERING into #toastStack
 *   (escaping, stacking, auto-dismiss) rather than just the messages emitted.
 */
function buildContext({
  missingElements = [],
  seedStorage = {},
  dataScript = "src/providers/aws/aws-data.js",
  dataScripts,
  storageThrows = false,
  worker,
  captureToasts = true,
} = {}) {
  const scripts = dataScripts || [dataScript];
  const elements = {};
  const toasts = [];
  // Scripts the app asked to inject (via document.head.appendChild) — a suite
  // asserts here that, e.g., the xlsx vendor bundle loads only on demand.
  const requested = [];
  // Faults thrown while running an injected script (a missing/renamed region
  // file). requested[] records the ATTEMPT, so without this a broken lazy-load
  // would pass every prefetch check and only resurface later as "0 instances";
  // a suite asserts loaderErrors stays empty.
  const loaderErrors = [];
  // Blobs handed to URL.createObjectURL, i.e. files the app tried to download.
  // A download suite asserts filename + content against these instead of hitting
  // a real disk. name is filled in when the <a> is clicked (see createElement).
  const downloads = [];
  const alerts = [];
  // A REAL store. Suites that assert what survives an upload need one; a stub
  // that forgets would let those assertions pass without testing anything.
  /** @type {Map<string | symbol, string>} */
  const store = new Map(Object.entries(seedStorage));
  // A plain-object VIEW over the same store, for suites written against the
  // `storage["key"]` idiom (read, write, `in`, delete) — every op forwards to
  // the Map, so it and localStorage never fall out of sync.
  const storage = new Proxy(
    {},
    {
      get: (_t, k) => (store.has(k) ? store.get(k) : undefined),
      set: (_t, k, v) => (store.set(k, String(v)), true),
      has: (_t, k) => store.has(k),
      deleteProperty: (_t, k) => (store.delete(k), true),
      // Enumeration traps too, so Object.keys / for…in / spread / JSON.stringify
      // over the view report what the Map actually holds — without these a suite
      // that enumerates instead of indexing sees zero keys and passes falsely.
      ownKeys: () => [...store.keys()],
      getOwnPropertyDescriptor: (_t, k) =>
        store.has(k)
          ? {
              value: store.get(k),
              enumerable: true,
              configurable: true,
              writable: true,
            }
          : undefined,
    },
  );
  const absent = new Set(missingElements);

  function fakeElement(id) {
    if (!elements[id]) {
      elements[id] = {
        id,
        innerHTML: "",
        className: "",
        textContent: "",
        title: "",
        style: {},
        value: "",
        checked: false,
        focused: false,
        // How many times focus() ran — a suite that re-renders an input asserts
        // focus was restored, and exactly once per (debounced) render.
        focusCount: 0,
        classes: new Set(["hidden"]),
        attrs: {},
        // Real elements always expose a dataset; a stub without one throws the
        // moment any code reads el.dataset.foo (e.g. the utilization hint).
        dataset: {},
        classList: {
          add: (c) => elements[id].classes.add(c),
          remove: (c) => elements[id].classes.delete(c),
          // A real toggle: a no-op one silently breaks any panel that opens and
          // closes, and the test would never notice.
          toggle: (c) =>
            elements[id].classes.has(c)
              ? elements[id].classes.delete(c)
              : elements[id].classes.add(c),
          contains: (c) => elements[id].classes.has(c),
        },
        focus: () => {
          elements[id].focused = true;
          elements[id].focusCount++;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelectorAll: () => [],
        querySelector: () => null,
        setSelectionRange: () => {},
        scrollIntoView: () => {},
        // Container ops the render paths call on a panel element. No-ops: a
        // suite asserts against innerHTML/classes, not a live child list.
        appendChild: () => {},
        removeChild: () => {},
        remove: () => {},
        // Attributes are remembered, for the same reason classList.toggle and
        // localStorage are real: a set that cannot be read back is a stub that
        // would let an attribute assertion pass without ever testing anything.
        // Named `attrs` to match the context accessibility-affordances-test
        // builds for the pages.
        setAttribute: (name, value) => {
          elements[id].attrs[name] = String(value);
        },
        getAttribute: (name) =>
          name in elements[id].attrs ? elements[id].attrs[name] : null,
      };
    }
    return elements[id];
  }

  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: storageThrows
      ? {
          getItem: () => {
            throw new Error("private mode");
          },
          setItem: () => {
            throw new Error("private mode");
          },
          // A real private-mode/quota-blocked browser throws on removeItem too,
          // so any clear-a-key path stays exercised under storageThrows.
          removeItem: () => {
            throw new Error("private mode");
          },
        }
      : {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
          removeItem: (k) => store.delete(k),
        },
    // Capture alerts/confirm rather than needing a real window. confirm returns
    // true so a "really delete?" path proceeds; a suite that needs the other
    // branch overrides ctx.confirm.
    alerts,
    alert: (m) => alerts.push(m),
    confirm: () => true,
    // The CSV branch of ingestFile goes through FileReader, which Node has not
    FileReader: class {
      /** @type {any} */
      onload = null;
      readAsText(file) {
        Promise.resolve(file.text()).then((t) => {
          this.onload && this.onload({ target: { result: t } });
        });
      }
    },
    // A download's payload: the export code wraps its CSV/xlsx bytes in a Blob.
    // parts.join("") keeps the exact content so a suite can assert what was in
    // the file (BOM, header row, escaped cells) without touching a disk.
    Blob: class {
      constructor(parts, options) {
        this.content = (parts || []).join("");
        this.type = (options && options.type) || "";
      }
    },
    // createObjectURL records the Blob as a download; the <a>.click() below fills
    // in its name. revokeObjectURL is a no-op. This is real download plumbing:
    // several export suites assert filename + content against `downloads`.
    URL: {
      createObjectURL: (blob) => {
        downloads.push({ blob });
        return "blob:x";
      },
      revokeObjectURL: () => {},
    },
  };
  // A Worker only when a suite asks for one; otherwise absent, so the app takes
  // its no-Worker main-thread path exactly as before this option existed.
  if (worker) sandbox.Worker = worker;
  sandbox.window = sandbox;
  sandbox.document = {
    // An <a> download node captures its filename when clicked, matched to the
    // Blob URL.createObjectURL just recorded; every other element is inert.
    createElement: (tag) => {
      const el = {
        tag,
        style: {},
        setAttribute: (name, value) => {
          el[name] = String(value);
        },
        click() {
          if (this.tag === "a" && downloads.length) {
            downloads[downloads.length - 1].name = this.download;
          }
        },
      };
      return el;
    },
    getElementById: (id) => (absent.has(id) ? null : fakeElement(id)),
    querySelector: () => null,
    querySelectorAll: (sel) =>
      sel === "script[src]" ? scripts.map((s) => ({ src: s })) : [],
    addEventListener: () => {},
    removeEventListener: () => {},
    head: {
      appendChild(script) {
        if (script.tag !== "script") return;
        requested.push(script.src);
        setTimeout(() => {
          try {
            const code = fs.readFileSync(path.join(REPO, script.src), "utf8");
            vm.runInContext(code, ctx, { filename: script.src });
            script.onload && script.onload();
          } catch (e) {
            // Record the fault, not just surface it to onerror: requested.push
            // already ran, so a missing/renamed region file would otherwise pass
            // every prefetch check and only reappear as "0 instances" later.
            loaderErrors.push(`${script.src}: ${e.message}`);
            script.onerror && script.onerror(e);
          }
        }, 0);
      },
    },
    body: { appendChild: () => {}, removeChild: () => {} },
  };

  const ctx = vm.createContext(sandbox);
  const load = (rel) =>
    vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
      filename: rel,
    });
  for (const s of scripts) load(s);
  for (const f of APP_SCRIPTS) load(f);

  // Evaluate an expression/statement IN the context — the only way to reach the
  // module-scoped `let`s and top-level functions app-core.js declares (ctx.foo is
  // a different, stale binding). Suites use it to seed globals and call internals.
  const run = (expr) =>
    vm.runInContext(expr, ctx, { filename: "harness-eval" });

  // Capture toasts instead of rendering them — unless a suite opts out to test
  // the real showToast's DOM rendering.
  if (captureToasts) {
    ctx.showToast = (message, type) => toasts.push({ message, type });
  }

  return {
    ctx,
    run,
    elements,
    toasts,
    store,
    storage,
    requested,
    alerts,
    downloads,
    loaderErrors,
  };
}

/**
 * A minimal, DOM-free vm context for the pure-engine suites. These load only the
 * engine files they name and compute over data the suite injects on the context
 * — there is no page, so none of buildContext's DOM/localStorage/data machinery
 * applies. Returns { ctx, load, run }:
 *   - ctx:  the contextified sandbox; assign fixtures with `ctx.foo = …` and read
 *           globals the loaded code defines as `ctx.RuleEngine`, etc.
 *   - load: run another app file into the same context later (filename = the
 *           repo-relative path, so its BASENAME drives V8 coverage attribution —
 *           the same basename the suite would have used loading it directly).
 *   - run:  evaluate an expression string in the context and return its value.
 *
 * @param {object} [options]
 * @param {string[]} [options.scripts] repo-relative app files to load up front
 * @param {string} [options.label] filename for `run` evals (stack readability only)
 */
function buildEngineContext({ scripts = [], label = "engine-eval" } = {}) {
  const sandbox = { console: { log() {}, warn() {}, error() {} } };
  sandbox.window = sandbox;
  // Under StrykerJS, expose `process` inside the sandbox. Stryker instruments
  // source with mutation switching that reads the active mutant off
  // `globalThis` + `process.env.__STRYKER_ACTIVE_MUTANT__`; a vm sandbox has no
  // `process`, so without this every mutant would silently run the ORIGINAL code
  // and "survive" (a false 0% score). Gated on the env var Stryker sets per
  // mutant so normal runs are byte-for-byte unaffected. Engine code never reads
  // `process`, so it is otherwise inert.
  if (process.env.__STRYKER_ACTIVE_MUTANT__ !== undefined) {
    sandbox.process = process;
  }
  const ctx = vm.createContext(sandbox);
  const load = (rel) =>
    vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
      filename: rel,
    });
  const run = (expr) => vm.runInContext(expr, ctx, { filename: label });
  // Every engine module asks the provider registry, so it is always there first.
  for (const s of new Set([...PROFILES, ...scripts])) load(s);
  return { ctx, load, run };
}

// An async suite whose promise never settles empties the event loop and exits 0,
// which the runner would count as passed. Every async suite runs its body here.
function settles(main) {
  let done = false;
  process.on("exit", () => {
    if (done || process.exitCode) return;
    console.error("  FAIL: the suite ended before its last step");
    process.exitCode = 1;
  });
  return main().then(() => {
    done = true;
  });
}

function makeChecker() {
  const state = { failures: 0 };
  const check = (name, cond, detail) => {
    if (cond) console.log(`  ok: ${name}`);
    else {
      state.failures++;
      console.error(`  FAIL: ${name}${detail ? " — " + detail : ""}`);
    }
  };
  return { check, state };
}

// The module-scoped `let` bindings in app-core.js shadow the sandbox's own
// properties inside a vm context, so they can only be read by evaluating their
// name IN the context — ctx.csvData is a different, stale thing.
const rowsOf = (ctx) => vm.runInContext("csvData", ctx);
const headersOf = (ctx) => vm.runInContext("columnHeaders", ctx);
const parse = (ctx, text) =>
  vm.runInContext(`parseCSV(${JSON.stringify(text)})`, ctx);

// Answer an open mapping panel the way a user would: pick the source column for
// each canonical, then confirm. Each select is keyed by the canonical's POSITION
// and carries the source header's INDEX as its value, not its name — so a suite
// that hard-codes either drifts the moment the panel changes. Shared, because it
// was written twice and the two copies had already begun to differ.
function confirmMapping(ctx, choices) {
  const pending = ctx.window._pendingIngest;
  const canonicals = ctx.pageCanonicals();
  for (const [canonical, source] of Object.entries(choices)) {
    // Both lookups return -1 on a miss, and getElementById here fabricates any
    // id it is asked for — so a typo would quietly drive a phantom "colmap_-1"
    // and the suite would go green having mapped nothing. Refuse instead: a
    // shared helper that absorbs its caller's mistakes hides the very mismatch
    // the caller is testing for.
    const canonicalIndex = canonicals.indexOf(canonical);
    if (canonicalIndex === -1) {
      throw new Error(
        `confirmMapping: no such canonical column "${canonical}"`,
      );
    }
    const sourceIndex = pending.headers.indexOf(source);
    if (sourceIndex === -1) {
      throw new Error(`confirmMapping: no such source header "${source}"`);
    }
    ctx.document.getElementById(`colmap_${canonicalIndex}`).value =
      String(sourceIndex);
  }
  ctx.applyColumnMapping();
}

// A localStorage stand-in that throws a QuotaExceededError once the stored
// code units would pass `limitUnits`, the way a browser does at its quota.
// Lets quota-pressure paths run without a real browser.
function fakeLocalStorage({ limitUnits = Infinity } = {}) {
  const map = new Map();
  const units = () =>
    [...map].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      const next = units() - (map.has(k) ? map.get(k).length + k.length : 0);
      if (next + k.length + String(v).length > limitUnits) {
        const e = new Error("quota exceeded");
        e.name = "QuotaExceededError";
        throw e;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    keys: () => [...map.keys()],
  };
}

// A page's markup only, read once left to right as a browser reads it, so a
// comment opener inside a script (or a tag inside a comment) is just text.
// An unclosed comment or element runs to the end of the file.
function stripNonMarkup(html, { keepRawText = false } = {}) {
  const open = /<!--|<(script|style)(?=[\s/>])/gi;
  let out = "";
  let from = 0;
  let m;
  while ((m = open.exec(html))) {
    const close = m[1]
      ? new RegExp(`</${m[1]}(?=[\\s/>])[^>]*>`, "gi")
      : /--!?>/g;
    // "<!-->" is already a whole comment, hence +2 rather than the opener's length.
    close.lastIndex = m.index + (m[1] ? m[0].length : 2);
    const end = close.exec(html) ? close.lastIndex : html.length;
    out += html.slice(from, m.index);
    if (keepRawText && m[1]) out += html.slice(m.index, end);
    from = open.lastIndex = end;
  }
  return out + html.slice(from);
}

module.exports = {
  REPO,
  settles,
  stripNonMarkup,
  buildContext,
  buildEngineContext,
  PROFILES,
  makeChecker,
  rowsOf,
  headersOf,
  parse,
  confirmMapping,
  fakeLocalStorage,
};
