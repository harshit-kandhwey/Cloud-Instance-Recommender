// Syntax-checks every first-party JS file (node --check). Generated region
// data and vendored libraries are skipped — they're validated at generation
// / vendoring time and only slow this down.
const fs = require("fs");
const path = require("path");
const { jobLimit, runPool } = require("./pool");

const repoRoot = path.join(__dirname, "..");
const targets = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "regions" || entry.name === "vendor") continue;
      walk(full);
    } else if (entry.name.endsWith(".js")) {
      targets.push(full);
    }
  }
}

for (const dir of ["js", "src", "scripts", "tests"]) {
  walk(path.join(repoRoot, dir));
}
// Manifests are under js/{p}/ directly, already included by the walk above.

async function main() {
  let failed = 0;
  await runPool(
    targets.map((file) => ({ args: ["--check", file], timeoutMs: 60000 })),
    jobLimit(),
    (result, i) => {
      if (result.ok) return;
      failed++;
      console.error(
        `SYNTAX FAIL: ${path.relative(repoRoot, targets[i])} (${result.why})`,
      );
      process.stderr.write(result.stderr);
    },
  );
  console.log(
    `Checked ${targets.length} files — ${failed ? failed + " failure(s)" : "all OK"}`,
  );
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
