// The core (engine, features, UI, shared) asks the provider registry what differs
// between clouds and names none itself. This scan fails on a provider name in core
// code; what may stay is listed below with its reason and its exact line count.
const fs = require("fs");
const path = require("path");
const { REPO, makeChecker } = require("../harness");

const { check, state } = makeChecker();

const CORE = ["src/core", "src/features", "src/ui", "src/shared"];
const PROVIDER_NAME = /aws|azure|gcp|amazon|google/i;

// [pattern, lines it must match, why it stays]
const ALLOWED = {
  "src/core/rules/rule-engine.js": [
    [
      /"(aws nitro enclaves|azure trusted launch)"/,
      6,
      "Compliance values users type, save and upload; the rule applies where the profile has the hook",
    ],
    [/if \(requiresAwsNitro\) \{/, 1, "the variable holding that value"],
  ],
  "src/features/ingest.js": [
    [
      /^const csvContent = `VM Name,.*AWS Region,Azure Region,GCP Region,/,
      1,
      "the sample CSV's header row",
    ],
    [/^compliance: "(AWS Nitro|Azure Trusted)/, 2, "sample dataset values"],
    [/^minGen: \{ aws: "6" \}/, 1, "sample dataset value"],
    [/Google Sheets/, 1, "the spreadsheet product, in paste help"],
    [/AWS Application Discovery Service/, 1, "an import preset for that tool"],
    [/re: \/amazon/, 2, "Amazon Linux end-of-life names (an OS)"],
    [/Min Gen is native per provider: AWS Min Gen/, 1, "mapping help text"],
  ],
  "src/features/presets.js": [
    [
      /^\d: \{ aws: "\d", azure: "\d", gcp: ("n\d"|null) \},$/,
      3,
      "frozen migration of the retired shared Min Gen scale",
    ],
    [
      /ruleDefaultMinGen(Aws|Azure|Gcp)|map\.(aws|azure|gcp)|Preset used the old shared Min Gen/,
      16,
      "the same migration",
    ],
    [
      /^"(azure|gcp)[A-Za-z]+_",$/,
      6,
      "frozen list of the id prefixes presets once saved by position",
    ],
  ],
  "src/features/scenario-compare.js": [
    [
      /^ruleDefaultCompliance(Nitro|TrustedLaunch): "Compliance:/,
      2,
      "labels of the compliance controls",
    ],
  ],
  "src/shared/app-core.js": [[/^"avgcpu",$/, 1, "a CPU column synonym"]],
  "src/shared/page-actions.js": [
    [
      /^"download(AWS|Azure|GCP)[A-Za-z]+",$/,
      4,
      "the dispatch allow-list spells every callable name, by design",
    ],
  ],
};

// Code lines only, trimmed. Only whole-line comments are dropped: cutting a
// trailing one needs a parser, and a wrong cut would hide code, while a name in a
// trailing comment merely fails here and is moved above its line. The worker's
// generated import list is page-modules-test's to check.
function codeLines(source) {
  const out = [];
  let inBlock = false;
  let generated = false;
  source.split(/\r?\n/).forEach((raw, i) => {
    let line = raw.trim();
    if (/^\/\/ page-modules:start\b/.test(line)) generated = true;
    if (/^\/\/ page-modules:end\b/.test(line)) generated = false;
    if (generated) return;
    if (inBlock || line.startsWith("/*")) {
      const close = line.indexOf("*/", inBlock ? 0 : 2);
      inBlock = close === -1;
      if (inBlock) return;
      line = line.slice(close + 2).trim();
    }
    if (line && !line.startsWith("//")) out.push({ number: i + 1, line });
  });
  return out;
}

/** What breaks the boundary in one file, and allow-list entries that drifted. */
function findings(file, source) {
  const entries = ALLOWED[file] || [];
  const used = entries.map(() => 0);
  const problems = [];
  for (const { number, line } of codeLines(source)) {
    if (!PROVIDER_NAME.test(line)) continue;
    const i = entries.findIndex(([pattern]) => pattern.test(line));
    if (i === -1) problems.push(`${file}:${number}: ${line.slice(0, 90)}`);
    else used[i]++;
  }
  entries.forEach(([pattern, count], i) => {
    if (used[i] !== count) {
      problems.push(
        `${file}: ${pattern} is allowed ${count} line(s), matched ${used[i]}`,
      );
    }
  });
  return problems;
}

const walk = (dir) =>
  fs
    .readdirSync(path.join(REPO, dir), { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? walk(`${dir}/${e.name}`)
        : e.name.endsWith(".js")
          ? [`${dir}/${e.name}`]
          : [],
    );

console.log("[the core names no provider]");
{
  const files = CORE.flatMap(walk);
  check(
    "the sweep reads the engine, features, UI and shared modules",
    files.length > 30 &&
      files.includes("src/core/rules/rule-engine.js") &&
      files.includes("src/ui/multicloud-page.js") &&
      Object.keys(ALLOWED).every((f) => files.includes(f)),
    String(files.length),
  );
  const problems = files.flatMap((f) =>
    findings(f, fs.readFileSync(path.join(REPO, f), "utf8")),
  );
  check(
    "no provider name outside the listed lines (declare it in the provider's profile)",
    problems.length === 0,
    `\n    ${problems.join("\n    ")}`,
  );
}

console.log("[the scan sees what it is for]");
{
  const caught = (source) => findings("src/core/x.js", source).length;
  for (const [name, source] of [
    ["a comparison", 'if (provider === "aws") return 1;'],
    ["a lookup table key", "const t = { gcp: 1 };"],
    ["an identifier", "getSelectedAzureSeries();"],
    ["code after a URL", 'const u = "https://x.test"; go("azure");'],
    ["code after a block comment", '/* a */ go("gcp");'],
    ["code closing a block comment", '/*\n a\n */ go("gcp");'],
    ["a line starting with *", 'const n = 2\n* rate("aws");'],
  ]) {
    check(`${name} is caught`, caught(source) === 1);
  }
  check(
    "whole-line comments are not code",
    caught("// aws\n/** azure\n * gcp\n */\n/* aws */") === 0,
  );
  check(
    "a listed line that changes or disappears is reported",
    findings("src/shared/app-core.js", "").length === 1,
  );
}

process.exitCode = state.failures ? 1 : 0;
