// Every shipped PNG still starts with the full signature. It contains a CR LF pair on
// purpose, so a line-ending rewrite, which leaves the file unreadable, is caught here.
const fs = require("fs");
const path = require("path");
const { REPO, makeChecker } = require("../harness");

const { check, state } = makeChecker();
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FOLDERS = [
  "docs/images",
  "logos",
  "tests/visual/__screenshots__",
  "public",
];

for (const folder of FOLDERS) {
  const images = fs
    .readdirSync(path.join(REPO, folder))
    .filter((f) => f.endsWith(".png"));
  const broken = images.filter(
    (f) =>
      !fs
        .readFileSync(path.join(REPO, folder, f))
        .subarray(0, SIGNATURE.length)
        .equals(SIGNATURE),
  );
  check(
    `${folder}: every PNG has an intact signature`,
    images.length > 0 && broken.length === 0,
    images.length ? broken.join(", ") : "no PNG found",
  );
}

process.exitCode = state.failures ? 1 : 0;
