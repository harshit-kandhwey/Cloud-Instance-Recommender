// Writes the module lists declared in page-modules.js into the files that must
// spell them out. Committed output rather than a runtime loader: the pages keep
// plain <script> tags, so the preload scanner, `defer` order, the CSP and offline
// use are untouched.
//
//   node scripts/pages/sync-page-modules.js           # rewrite stale blocks
//   node scripts/pages/sync-page-modules.js --check   # list them; exit 1 if any
"use strict";
const fs = require("fs");
const path = require("path");
const modules = require("./page-modules.js");

const REPO = path.resolve(__dirname, "..", "..");
const WORKER = "src/core/engine/recommendation-worker.js";

// Matches the repo's prettier width: a longer tag must be written the way
// prettier would rewrite it, or formatting and this tool undo each other.
const WIDTH = 80;

/**
 * @param {string} src
 * @param {string} indent
 */
function scriptTag(src, indent) {
  const line = `${indent}<script defer src="${src}"></script>`;
  if (line.length <= WIDTH) return [line];
  return [
    `${indent}<script`,
    `${indent}  defer`,
    `${indent}  src="${src}"`,
    `${indent}></script>`,
  ];
}

/** Every generated file, and how to render its block at a given indent. */
function targets() {
  /** @type {Record<string, (indent: string) => string[]>} */
  const out = {};
  for (const page of Object.keys(modules.PAGES)) {
    out[page] = (indent) =>
      modules.pageScripts(page).flatMap((s) => scriptTag(s, indent));
  }
  out["sw.js"] = (indent) =>
    modules.precacheScripts().map((s) => `${indent}"${s}",`);
  out[WORKER] = (indent) =>
    modules
      .engineScripts()
      .map(
        (s) =>
          `${indent}"${path.posix.relative(path.posix.dirname(WORKER), s)}",`,
      );
  return out;
}

/**
 * Replaces what sits between the two marker lines, keeping the file's line
 * endings. Throws unless there is exactly one marker pair, so a lost marker can
 * never read as "up to date".
 *
 * @param {string} text
 * @param {(indent: string) => string[]} block
 * @param {string} name for the error
 */
function render(text, block, name) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  const find = (/** @type {string} */ which) =>
    lines.flatMap((l, i) =>
      new RegExp(`^\\s*(<!--|//) page-modules:${which}\\b`).test(l) ? [i] : [],
    );
  const starts = find("start");
  const ends = find("end");
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
    throw new Error(
      `${name}: expected one page-modules:start line followed by one page-modules:end line`,
    );
  }
  const indent = lines[starts[0]].slice(0, lines[starts[0]].search(/\S/));
  lines.splice(starts[0] + 1, ends[0] - starts[0] - 1, ...block(indent));
  return lines.join(eol);
}

/**
 * @param {string} [root]
 * @param {string[]} [argv]
 * @returns {string[]} the files that were stale
 */
function main(root = REPO, argv = process.argv.slice(2)) {
  const check = argv.includes("--check");
  // Render everything before writing anything: a bad marker leaves no file half-synced.
  const stale = Object.entries(targets()).flatMap(([name, block]) => {
    const file = path.join(root, name);
    const text = fs.readFileSync(file, "utf8");
    const next = render(text, block, name);
    return next === text ? [] : [{ name, file, next }];
  });
  for (const { name, file, next } of stale) {
    if (!check) fs.writeFileSync(file, next);
    console.log(`${check ? "stale" : "updated"}: ${name}`);
  }
  if (check && stale.length) process.exitCode = 1;
  return stale.map((s) => s.name);
}

if (require.main === module) main();

module.exports = { scriptTag, targets, render, main };
