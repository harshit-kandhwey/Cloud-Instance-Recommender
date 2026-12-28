// Runs every suite in tests/suites/ plus the golden byte-compare.
// Plain Node, no framework: node tests/run-all.js
// Suites run in parallel, then the ones serial.json names run one at a time.
// CIR_TEST_JOBS=1 runs everything in series; CIR_TEST_TIMEOUT_MS overrides the
// per-suite limit.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { jobLimit, runPool } = require("./pool");

const suitesDir = path.join(__dirname, "suites");
const repoRoot = path.join(__dirname, "..");
const failed = [];

console.log("── Test suites ────────────────────────────────────────────");
// Suites live one level deep now, grouped by feature area (ingest/, engine/,
// …). Recurse so every *-test.js is found wherever it sits; the label keeps the
// folder so a failure line points at the right area.
function findSuites(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findSuites(full, out);
    else if (entry.name.endsWith("-test.js")) out.push(full);
  }
  return out;
}
const suites = findSuites(suitesDir)
  .map((f) => path.relative(suitesDir, f).split(path.sep).join("/"))
  .sort();

// Smoke tier: `node tests/run-all.js --smoke` (npm run test:smoke) runs only the
// critical-path subset named in tests/smoke.json — a fast local sanity pass over
// load → ingest → generate → export. The full suite is unchanged and still runs
// in CI on every PR and main; this tier is a developer convenience, not a CI
// gate. The golden compare always runs (it *is* the generate→export path).
//
// A manifest entry that names no discovered suite is a hard error, never a
// silent skip — a smoke run that quietly drops a suite it was meant to cover is
// the exact broken-guard failure the rest of this test work exists to prevent.
let activeSuites = suites;
if (process.argv.includes("--smoke")) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "smoke.json"), "utf8"),
  );
  const wanted = manifest.suites;
  // An empty or missing suites list is the same broken-guard failure this file's
  // header warns about: it would run zero suites and still report success. A
  // smoke manifest that names nothing is a manifest bug, not a valid "skip all".
  if (!Array.isArray(wanted) || wanted.length === 0) {
    console.error("smoke.json must contain a non-empty suites array");
    process.exit(2);
  }
  const known = new Set(suites);
  const missing = wanted.filter((s) => !known.has(s));
  if (missing.length) {
    console.error(
      `smoke.json lists ${missing.length} suite(s) that no longer exist: ${missing.join(", ")}`,
    );
    process.exit(2);
  }
  const want = new Set(wanted);
  activeSuites = suites.filter((s) => want.has(s));
  console.log(
    `Smoke tier — ${activeSuites.length} of ${suites.length} suites + goldens\n`,
  );
}

// serial.json names the suites that assert how long something took: a busy
// machine fails them, so nothing else runs beside them.
const serialManifest = JSON.parse(
  fs.readFileSync(path.join(__dirname, "serial.json"), "utf8"),
);
const serialNames = Object.keys(serialManifest.suites || {});
const unknownSerial = serialNames.filter((s) => !suites.includes(s));
if (unknownSerial.length) {
  console.error(
    `serial.json lists ${unknownSerial.length} suite(s) that do not exist: ${unknownSerial.join(", ")}`,
  );
  process.exit(2);
}

const timeoutMs = Number(process.env.CIR_TEST_TIMEOUT_MS) || 120000;
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cir-golden-"));
const suiteJob = (suite) => ({
  args: [path.join(suitesDir, suite)],
  timeoutMs,
});
const goldenJob = {
  args: [
    "--max-old-space-size=4096",
    path.join(__dirname, "golden", "golden-run.js"),
    repoRoot,
    outDir,
  ],
  timeoutMs: 300000,
};

const report = (suite, result) => {
  console.log(
    `${result.ok ? "PASS" : "FAIL"}  ${suite}  (${result.ms}ms)${result.ok ? "" : `  ${result.why}`}`,
  );
  if (!result.ok) {
    failed.push(suite);
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
  }
};

function compareGoldens(golden) {
  console.log("── Golden outputs ─────────────────────────────────────────");
  if (!golden.ok) {
    report("golden-run", golden);
    return;
  }
  const goldensDir = path.join(__dirname, "golden", "goldens");
  for (const file of fs.readdirSync(goldensDir)) {
    const expected = fs.readFileSync(path.join(goldensDir, file), "utf8");
    const actualPath = path.join(outDir, file);
    const actual = fs.existsSync(actualPath)
      ? fs.readFileSync(actualPath, "utf8")
      : null;
    // Compare content, not checkout line-ending style
    const same =
      actual !== null &&
      actual.replace(/\r\n/g, "\n") === expected.replace(/\r\n/g, "\n");
    console.log(`${same ? "PASS" : "FAIL"}  golden ${file}`);
    if (!same) failed.push(`golden ${file}`);
  }
}

async function main() {
  const started = Date.now();
  const limit = jobLimit();
  const parallel = activeSuites.filter((s) => !serialNames.includes(s));
  const serial = activeSuites.filter((s) => serialNames.includes(s));

  // The golden run shares the pool; it starts first because it is the longest.
  const names = [null, ...parallel];
  const results = await runPool(
    [goldenJob, ...parallel.map(suiteJob)],
    limit,
    (result, i) => {
      if (names[i]) report(names[i], result);
    },
  );
  await runPool(serial.map(suiteJob), 1, (result, i) =>
    report(serial[i], result),
  );
  compareGoldens(results[0]);

  console.log("───────────────────────────────────────────────────────────");
  const took = `${((Date.now() - started) / 1000).toFixed(1)}s, ${limit} at a time`;
  if (failed.length) {
    console.error(
      `${failed.length} failure(s): ${failed.join(", ")} (${took})`,
    );
    // Not process.exit(): it can cut off failure output still in a pipe.
    process.exitCode = 1;
    return;
  }
  console.log(`All ${activeSuites.length} suites + goldens passed. (${took})`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
