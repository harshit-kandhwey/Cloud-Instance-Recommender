// guide-anchors suite: every link to a place in the user guide lands on an element.
// A browser follows a dead anchor silently to the top of the page, so nothing else
// notices one. Covers the guide's own links and the ones the tool pages and renderers
// make into it.
const fs = require("fs");
const path = require("path");
const { REPO, makeChecker } = require("../harness");

const { check, state } = makeChecker();
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const guide = read("user-guide.html");
const ids = new Set([...guide.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

const own = [...guide.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
const ownDead = own.filter((h) => !ids.has(h));
check(
  "the guide's own links all land",
  own.length >= 45 && ownDead.length === 0,
  `${own.length} links, dead: ${ownDead.join(" ")}`,
);

const sources = fs
  .readdirSync(REPO)
  .filter((f) => f.endsWith(".html") && f !== "user-guide.html")
  .concat("src/features/portfolio.js");
const into = sources.flatMap((f) =>
  [...read(f).matchAll(/user-guide\.html#([A-Za-z0-9_-]+)/g)].map((m) => ({
    f,
    h: m[1],
  })),
);
const intoDead = into.filter((l) => !ids.has(l.h));
check(
  "links from the other pages all land",
  into.length >= 30 && intoDead.length === 0,
  `${into.length} links, dead: ${intoDead.map((l) => `${l.f}#${l.h}`).join(" ")}`,
);

process.exitCode = state.failures ? 1 : 0;
