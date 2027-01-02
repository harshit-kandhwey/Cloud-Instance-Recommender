// Vendored-artifact integrity:
//   - the checksums recorded in SECURITY.md match the files actually committed
//   - every vendored bundle is listed there
//
// These files are executable code shipped to every visitor, from our own origin,
// which is exactly where the CSP trusts scripts from. A bundle that changes
// without its checksum being updated in the same commit is the thing this
// catches — otherwise the table in SECURITY.md quietly becomes decoration.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const { REPO } = require("../harness");
const VENDOR_DIR = path.join(REPO, "js", "vendor");

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.error(`  FAIL: ${name}${detail ? " — " + detail : ""}`);
  }
}

const security = fs.readFileSync(
  path.join(REPO, ".github", "SECURITY.md"),
  "utf8",
);

// Only the "Artifact integrity" table counts. Scanning the whole document would
// let a stale table pass because some OTHER section happened to mention the same
// path and hash.
const integrity =
  security.match(/### Artifact integrity([\s\S]*?)(?=\n#{1,3} |$)/)?.[1] ?? "";

console.log("[the integrity table exists and is parseable]");
check("SECURITY.md has an Artifact integrity section", integrity.length > 0);

// `| js/vendor/x.min.js | <64 hex> |` — however the table happens to be padded
const recorded = new Map();
for (const m of integrity.matchAll(
  // Allow a path separator: a nested bundle records as js/vendor/<dir>/<file>.js
  /`((?:js\/vendor\/[\w./-]+\.js|assets\/fonts\/[\w.-]+\.woff2))`\s*\|\s*`([a-f0-9]{64})`/g,
)) {
  recorded.set(m[1], m[2]);
}

// Recursive: a bundle in a vendored sub-package (js/vendor/pkg/x.js) is
// executable code from the trusted origin too. A one-level readdir filtered it
// out (the dir name has no .js suffix), so a nested bundle would ship with no
// integrity record — the exact case this suite exists to catch. Node 18.17+.
const bundles = fs
  .readdirSync(VENDOR_DIR, { recursive: true })
  .map((f) => String(f).replace(/\\/g, "/"))
  .filter((f) => f.endsWith(".js"))
  .map((f) => `js/vendor/${f}`);
// Shipped fonts are binary artifacts built outside this repo, held to the same rule.
const FONT_DIR = path.join(REPO, "assets", "fonts");
const fonts = fs
  .readdirSync(FONT_DIR)
  .filter((f) => f.endsWith(".woff2"))
  .map((f) => `assets/fonts/${f}`);
const artifacts = [...bundles, ...fonts];
const present = new Set(artifacts);

console.log("[the vendor directory still holds bundles]");
check(
  "js/vendor contains at least one bundle to verify",
  bundles.length > 0,
  `no .js files under ${VENDOR_DIR} — this suite would otherwise pass vacuously`,
);

check(
  "assets/fonts contains at least one font to verify",
  fonts.length > 0,
  `no .woff2 files under ${FONT_DIR}`,
);

console.log("[the table and the directory agree, both ways]");
check(
  "every vendored bundle and font has a recorded checksum",
  artifacts.every((b) => recorded.has(b)),
  `unrecorded: ${artifacts.filter((b) => !recorded.has(b)).join(", ")}`,
);
// The reverse: a row for a file that was renamed or deleted is stale, and a
// one-way check would happily leave it there forever
const stale = [...recorded.keys()].filter((b) => !present.has(b));
check(
  "no checksum rows for bundles that no longer exist",
  stale.length === 0,
  `stale rows: ${stale.join(", ")}`,
);

// A checksum is only meaningful if every checkout produces the same bytes. With
// git's line-ending translation on (the Windows default) it does not: a bundle
// containing even one newline is rewritten on checkout, and a checksum recorded
// from that working copy matches on no other machine — which is exactly how this
// table first went wrong.
//
// Ask git for the EFFECTIVE attribute rather than pattern-matching .gitattributes.
// Several spellings satisfy this invariant (`**` vs `*`, a leading slash, `-text`,
// or `binary` — which is git's macro for `-text -diff`), and several that look
// right cover only some of the bundles. `check-attr` answers the one question that
// matters, per file: will git rewrite this file's bytes on checkout?
console.log("[git will not rewrite the bytes these checksums describe]");
let attrOut = null;
if (artifacts.length) {
  try {
    attrOut = execFileSync("git", ["check-attr", "text", "--", ...artifacts], {
      cwd: REPO,
      encoding: "utf8",
    });
  } catch (e) {
    // Two real skips: ENOENT (no git on PATH) and exit 128 "not a git
    // repository" (running outside a working tree — an exported tarball or a
    // shallow CI checkout without .git). In both, line-ending attributes simply
    // cannot be verified here. Anything else is a genuine git failure and must
    // not masquerade as "cannot verify here" — report it.
    const notARepo = /not a git repository/i.test(String(e.stderr || ""));
    if (e.code !== "ENOENT" && !notARepo) {
      check("git check-attr ran", false, String(e.message || e));
    }
    attrOut = null;
  }
}
if (attrOut === null) {
  console.log(
    "  skip: git unavailable — cannot verify line-ending attributes here",
  );
} else {
  // `path: text: unset` is the only answer that means "hands off". `unspecified`
  // leaves the file at the mercy of the local core.autocrlf setting.
  const translated = attrOut
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/:\s*text:\s*unset\s*$/.test(line))
    .map((line) => line.split(":")[0]);
  check(
    "git performs no line-ending translation on any vendored bundle or font",
    translated.length === 0,
    `still translated: ${translated.join(", ")} — mark js/vendor/** and assets/fonts/** as -text in .gitattributes, or these checksums only hold on the machine that recorded them`,
  );
}

console.log("[checksums match the committed files]");
for (const bundle of artifacts) {
  const expected = recorded.get(bundle);
  if (!expected) continue;
  const actual = crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(REPO, bundle)))
    .digest("hex");
  check(
    `${bundle} matches its recorded SHA-256`,
    actual === expected,
    `recorded ${expected}, got ${actual} — if you replaced this bundle, update the checksum in SECURITY.md in the same commit (and record the upstream URL you downloaded it from)`,
  );
}

// process.exitCode, not process.exit(): exit() can truncate buffered stdout
// when it is a pipe (the CI case), dropping the FAIL: lines the run just wrote.
process.exitCode = failures ? 1 : 0;
