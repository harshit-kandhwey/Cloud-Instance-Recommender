// Which engine parses an upload is a SECURITY property, not a detail. Only
// js/vendor/xlsx.full.min.js may, captured as window._xlsxParser; the Excel
// writer (xlsx-writer.js) is a separate library that never reads, and nothing
// else vendored may define window.XLSX.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { REPO } = require("../harness");

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.log(`  FAIL: ${name}${detail ? "\n        " + detail : ""}`);
  }
};
const source = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

console.log("[only the full build defines window.XLSX]");
{
  const definers = fs
    .readdirSync(path.join(REPO, "js/vendor"))
    .filter((f) => f.endsWith(".js"))
    .filter((f) => {
      const sandbox = { console: { log() {}, warn() {}, error() {} } };
      sandbox.window = sandbox;
      sandbox.self = sandbox;
      vm.runInContext(source(`js/vendor/${f}`), vm.createContext(sandbox));
      return !!sandbox.XLSX;
    });
  check(
    "no other vendored bundle can replace the parser's global",
    definers.join() === "xlsx.full.min.js",
    definers.join(", "),
  );
}

console.log("[the read path is pinned to the patched full build]");
{
  const src = source("src/features/ingest.js");
  check(
    "ensureXlsxLoaded does not accept whatever window.XLSX happens to be",
    !/if\s*\(\s*window\.XLSX\s*\)\s*return\s+Promise\.resolve\(\)/.test(src),
    "the guard short-circuits on the bare global",
  );
  check(
    "it guards on the captured parser instead",
    /if\s*\(\s*window\._xlsxParser\s*\)\s*return\s+Promise\.resolve\(\)/.test(
      src,
    ),
  );
  check(
    "the parser reference is captured from the FULL build's own load",
    /xlsx\.full\.min\.js[\s\S]*?window\._xlsxParser\s*=\s*window\.XLSX/.test(
      src,
    ),
  );
  // Lookbehind (not `[^_]\b`) so a bare call at file position 0 is still caught,
  // while `window._xlsxParser` stays excluded.
  check(
    "workbook parsing reads through the captured parser",
    /window\._xlsxParser\.read\(/.test(src) &&
      !/(?<![\w$])XLSX\.read\(/.test(src),
    "a bare XLSX.read( remains",
  );
  check(
    "sheet extraction reads through the captured parser",
    /window\._xlsxParser\.utils\.sheet_to_json\(/.test(src) &&
      !/(?<![\w$])XLSX\.utils\.sheet_to_json\(/.test(src),
    "a bare XLSX.utils.sheet_to_json( remains",
  );
}

console.log("[both exports write through the one writer]");
{
  for (const f of [
    "src/features/xlsx-export.js",
    "src/features/portfolio.js",
  ]) {
    const src = source(f);
    check(
      `${path.basename(f)} calls downloadXlsx and touches no parser global`,
      /\bdownloadXlsx\(/.test(src) && !/(?<![\w$])XLSX\s*\??\.\s*\w/.test(src),
    );
  }
}

// process.exitCode, not process.exit(): exit() can truncate buffered stdout
// when it is a pipe (the CI case), dropping the FAIL: lines the run just wrote.
process.exitCode = failures ? 1 : 0;
