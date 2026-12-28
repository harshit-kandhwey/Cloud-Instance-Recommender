// run-all.js and syntax-check.js run their children in parallel, so this drives
// copies of both over throwaway fixtures: a failing, crashing or hanging suite
// must still fail the run, and the serial suites must still run alone.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { makeChecker } = require("../harness");

const { check, state } = makeChecker();
const TESTS = path.resolve(__dirname, "..", "..");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cir-runner-"));
const tests = path.join(root, "tests");

function write(rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function copy(name) {
  write(`tests/${name}`, fs.readFileSync(path.join(TESTS, name), "utf8"));
}
function run(script, env = {}) {
  return spawnSync(process.execPath, [path.join(tests, script)], {
    encoding: "utf8",
    timeout: 90000,
    env: {
      ...process.env,
      CIR_TEST_JOBS: "4",
      CIR_TEST_TIMEOUT_MS: "8000",
      ...env,
    },
  });
}

// Each half of a pair passes only while the other is running beside it.
const meet = (me, other) => `
const fs = require("fs"), path = require("path");
const at = (n) => path.join(__dirname, "..", n);
fs.writeFileSync(at("${me}.here"), "");
const end = Date.now() + 6000;
const wait = setInterval(() => {
  if (fs.existsSync(at("${other}.here"))) { clearInterval(wait); return; }
  if (Date.now() > end) process.exit(1);
}, 20);
`;
// Slow enough that a serial suite sharing the pool would start before it ends.
const slow = `
setTimeout(() => require("fs").writeFileSync(
  require("path").join(__dirname, "..", "slow.done"), ""), 1500);
`;
const alone = `
const fs = require("fs"), path = require("path");
process.exit(fs.existsSync(path.join(__dirname, "..", "slow.done")) ? 0 : 1);
`;

try {
  copy("run-all.js");
  copy("pool.js");
  copy("syntax-check.js");
  write(
    "tests/golden/golden-run.js",
    `require("fs").writeFileSync(require("path").join(process.argv[3], "a.csv"), "x\\n");`,
  );
  write("tests/golden/goldens/a.csv", "x\n");
  write(
    "tests/serial.json",
    JSON.stringify({ suites: { "x/alone-test.js": "fixture" } }),
  );
  write("tests/suites/x/a-test.js", meet("a", "b"));
  write("tests/suites/x/b-test.js", meet("b", "a"));
  write("tests/suites/x/slow-test.js", slow);
  write("tests/suites/x/alone-test.js", alone);

  console.log("[a clean run]");
  let res = run("run-all.js");
  check(
    "parallel suites overlap and the serial one runs after them",
    res.status === 0 && /All 4 suites \+ goldens passed/.test(res.stdout),
    res.stdout + res.stderr,
  );
  check(
    "results print in name order, serial suites last",
    res.stdout.match(/x\/\S+-test\.js/g)?.join() ===
      "x/a-test.js,x/b-test.js,x/slow-test.js,x/alone-test.js",
    res.stdout,
  );

  console.log("[failing, crashing and hanging suites]");
  write(
    "tests/suites/x/fails-test.js",
    `console.log("why-it-failed"); process.exit(1);`,
  );
  write("tests/suites/x/throws-test.js", `throw new Error("boom-thrown");`);
  write(
    "tests/suites/x/killed-test.js",
    `process.kill(process.pid, "SIGKILL");`,
  );
  write("tests/suites/x/hangs-test.js", `setInterval(() => {}, 1000);`);
  // The child outlives its suite and keeps the output pipe open.
  write(
    "tests/suites/x/orphan-test.js",
    `require("child_process").spawn(process.execPath,
      ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
    process.exit(0);`,
  );
  const started = Date.now();
  res = run("run-all.js");
  const took = Date.now() - started;
  const bad = ["fails", "hangs", "killed", "orphan", "throws"];
  check("the run fails", res.status === 1, `status=${res.status}`);
  check(
    "exactly the broken suites are named as failures",
    res.stderr.includes(
      `5 failure(s): ${bad.map((n) => `x/${n}-test.js`).join(", ")}`,
    ),
    res.stderr,
  );
  check("a failing suite's output is shown", /why-it-failed/.test(res.stdout));
  check("a crash's stack is shown", /boom-thrown/.test(res.stderr));
  check(
    "a hang is reported as a timeout",
    /FAIL {2}x\/hangs-test\.js .*timed out after 8000ms/.test(res.stdout),
    res.stdout,
  );
  check("an orphan holding the pipe cannot stall the run", took < 25000);

  console.log("[a suite that never settles]");
  const harness = JSON.stringify(path.join(__dirname, "..", "harness.js"));
  const settled = (body) =>
    spawnSync(
      process.execPath,
      ["-e", `require(${harness}).settles(async () => { ${body} });`],
      { encoding: "utf8", timeout: 30000 },
    );
  const hung = settled("await new Promise(() => {});");
  check(
    "it fails, and says why",
    hung.status === 1 && /ended before its last step/.test(hung.stderr),
    `${hung.status} ${hung.stderr}`,
  );
  check("a suite that finishes passes", settled("await 1;").status === 0);
  const suites = path.join(__dirname, "..");
  const unguarded = fs
    .readdirSync(suites, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      fs.readdirSync(path.join(suites, d.name)).map((f) => `${d.name}/${f}`),
    )
    .filter(
      (f) =>
        f.endsWith("-test.js") &&
        /^ *\(async\b/m.test(fs.readFileSync(path.join(suites, f), "utf8")),
    );
  check(
    "no suite starts async work without settles",
    unguarded.length === 0,
    unguarded.join(", "),
  );

  console.log("[golden and manifest faults]");
  for (const n of bad) fs.rmSync(path.join(tests, `suites/x/${n}-test.js`));
  write("tests/golden/goldens/a.csv", "different\n");
  res = run("run-all.js");
  check(
    "a golden mismatch fails the run",
    res.status === 1 && /FAIL {2}golden a\.csv/.test(res.stdout),
    res.stdout,
  );
  write("tests/golden/golden-run.js", `process.exit(1);`);
  res = run("run-all.js");
  check(
    "a golden run that dies fails the run",
    res.status === 1 && /golden-run/.test(res.stderr),
    res.stderr,
  );
  res = run("run-all.js", { CIR_TEST_JOBS: "0" });
  check(
    "a job count below 1 is refused rather than running nothing",
    res.status === 1 && /CIR_TEST_JOBS/.test(res.stderr),
    res.stderr,
  );
  write("tests/serial.json", JSON.stringify({ suites: { "x/gone.js": "" } }));
  res = run("run-all.js");
  check(
    "serial.json naming no suite is an error",
    res.status === 2 && /x\/gone\.js/.test(res.stderr),
    res.stderr,
  );

  console.log("[syntax-check]");
  for (const dir of ["js", "src", "scripts"]) write(`${dir}/ok.js`, "1;\n");
  res = run("syntax-check.js");
  check("clean files pass", res.status === 0, res.stderr);
  write("src/broken.js", "const = ;\n");
  res = run("syntax-check.js");
  check(
    "one broken file among many fails the check and is named",
    res.status === 1 && /SYNTAX FAIL: src.broken\.js/.test(res.stderr),
    res.stderr,
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

process.exit(state.failures ? 1 : 0);
