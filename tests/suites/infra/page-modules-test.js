// The module lists are declared once, in scripts/pages/page-modules.js, and
// written out by sync-page-modules.js. This suite fails when a written copy
// drifts, or when a page loads something the manifest does not know about.
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const { REPO, makeChecker } = require("../harness");
const modules = require("../../../scripts/pages/page-modules");
const sync = require("../../../scripts/pages/sync-page-modules");

const { check, state } = makeChecker();
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const WORKER = "src/core/engine/recommendation-worker.js";

// Either quote style and a leading "./" load the same file. Comments, including the
// malformed "<!" kind, are consumed in the same pass as tags, as a browser reads them.
const srcScriptsIn = (html) =>
  [
    ...html.matchAll(
      /<!--[\s\S]*?-->|<![^>]*>|<script\b[^>]*?\ssrc=(["'])(?:\.\/)?(src\/[^"']+)\1/g,
    ),
  ]
    .map((m) => m[2])
    .filter(Boolean);
const srcScripts = (page) => srcScriptsIn(read(page));

check(
  "a malformed comment ends at its first >, so the tag after it still loads",
  srcScriptsIn(`<!<!-- ><script src="src/a.js"></script> -->`).join() ===
    "src/a.js",
);
check(
  "a tag inside a comment does not count",
  srcScriptsIn(`<!-- <script src="src/a.js"></script> -->`).length === 0,
);

console.log("[a tag is seen however its path is written]");
check(
  "single quotes and a leading ./ count",
  srcScriptsIn(
    `<script src='src/a.js'></script><script defer src="./src/b.js"></script>`,
  ).join() === "src/a.js,src/b.js",
);

console.log("[every generated block matches the manifest]");
{
  const targets = sync.targets();
  check(
    "the four tool pages, the service worker and the worker are generated",
    Object.keys(targets).sort().join() ===
      [...Object.keys(modules.PAGES), "sw.js", WORKER].sort().join(),
    Object.keys(targets).join(", "),
  );
  for (const [name, block] of Object.entries(targets)) {
    const text = read(name);
    check(
      `${name} is in sync (node scripts/pages/sync-page-modules.js)`,
      sync.render(text, block, name) === text,
    );
  }
}

// The sync check above cannot see a tag written outside the markers.
console.log("[each tool page loads exactly the declared scripts, in order]");
for (const page of Object.keys(modules.PAGES)) {
  const want = [
    ...modules.BOOT,
    ...(modules.PAGE_BOOT[page] || []),
    ...modules.pageScripts(page),
  ];
  const got = srcScripts(page);
  check(
    `${page} matches`,
    got.join("|") === want.join("|"),
    `missing: [${want.filter((s) => !got.includes(s))}] extra: [${got.filter((s) => !want.includes(s))}]`,
  );
}

console.log("[what the worker and the service worker actually receive]");
{
  const imported = [];
  const sandbox = {
    importScripts: (...files) => imported.push(...files),
  };
  sandbox.self = sandbox;
  vm.runInNewContext(read(WORKER), sandbox);
  const resolved = imported.map((f) =>
    path.posix.join(path.posix.dirname(WORKER), f),
  );
  check(
    "the worker imports the engine modules in order",
    resolved.join("|") === modules.engineScripts().join("|"),
    resolved.join(", "),
  );

  const sw = { self: { addEventListener: () => {} } };
  const precache = vm.runInNewContext(`${read("sw.js")}\n;PRECACHE`, sw);
  const pages = fs.readdirSync(REPO).filter((f) => f.endsWith(".html"));
  const loaded = [...new Set(pages.flatMap(srcScripts))];
  const uncached = loaded.filter((s) => !precache.includes(s));
  check(
    "every module any page loads is precached",
    loaded.length > modules.engineScripts().length && uncached.length === 0,
    `swept ${loaded.length}; uncached: ${uncached.join(", ")}`,
  );
  const absent = modules
    .precacheScripts()
    .filter((s) => !fs.existsSync(path.join(REPO, s)));
  check("every declared module exists", absent.length === 0, absent.join(", "));
}

console.log("[the writer]");
{
  const block = (indent) => [`${indent}new`];
  const marked = (eol) =>
    [
      "a",
      "  // page-modules:start",
      "  old",
      "  // page-modules:end",
      "b",
    ].join(eol);
  for (const eol of ["\n", "\r\n"]) {
    check(
      `keeps ${JSON.stringify(eol)} endings and the marker indent`,
      sync.render(marked(eol), block, "x") ===
        marked(eol).replace("  old", "  new"),
    );
  }
  const throws = (text) => {
    try {
      sync.render(text, block, "x");
      return false;
    } catch (e) {
      return /page-modules:start/.test(String(e));
    }
  };
  check("a file without markers is an error", throws("a\nb"));
  check("a lost end marker is an error", throws("// page-modules:start\nb"));
  check(
    "a second marker pair is an error",
    throws(`${marked("\n")}\n${marked("\n")}`),
  );
  check(
    "markers in the wrong order are an error",
    throws("// page-modules:end\n// page-modules:start"),
  );

  check(
    "an unknown page is an error",
    (() => {
      try {
        modules.pageScripts("nope.html");
        return false;
      } catch {
        return true;
      }
    })(),
  );

  const long = `src/core/${"x".repeat(60)}.js`;
  check(
    "a tag past the print width is wrapped the way prettier writes it",
    sync.scriptTag(long, "    ").join("\n") ===
      `    <script\n      defer\n      src="${long}"\n    ></script>`,
  );

  // main() against a throwaway copy of the generated files, one of them stale.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "page-modules-"));
  const names = Object.keys(sync.targets());
  for (const name of names) {
    fs.mkdirSync(path.dirname(path.join(tmp, name)), { recursive: true });
    fs.writeFileSync(path.join(tmp, name), read(name));
  }
  const staleFile = path.join(tmp, "aws.html");
  const broken = read("aws.html").replace(
    /[ \t]*<script defer src="src\/shared\/app-core\.js"><\/script>\r?\n/,
    "",
  );
  check("the planted edit took", broken !== read("aws.html"));
  fs.writeFileSync(staleFile, broken);

  const log = console.log;
  console.log = () => {};
  const exitCode = process.exitCode;
  const checked = sync.main(tmp, ["--check"]);
  const failedCheck = process.exitCode;
  process.exitCode = exitCode;
  const untouched = fs.readFileSync(staleFile, "utf8") === broken;
  const written = sync.main(tmp, []);
  const again = sync.main(tmp, []);
  console.log = log;

  check(
    "--check names the stale file, fails, and writes nothing",
    checked.join() === "aws.html" && failedCheck === 1 && untouched,
    checked.join(),
  );
  check(
    "a plain run restores it, and a second run changes nothing",
    written.join() === "aws.html" &&
      fs.readFileSync(staleFile, "utf8") === read("aws.html") &&
      again.length === 0,
    written.join(),
  );
  fs.rmSync(tmp, { recursive: true, force: true });
}

process.exitCode = state.failures ? 1 : 0;
