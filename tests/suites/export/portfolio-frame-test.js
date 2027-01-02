// The App Portfolio's section menu is hand-written in app-portfolio.html while its
// targets are rendered by portfolio.js, so a renamed id would leave a dead link.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const { REPO, PROFILES, stripNonMarkup } = require("../harness");

const els = {};
const fakeEl = (id) => {
  if (els[id]) return els[id];
  const classes = new Set(id === "pfRail" ? ["hidden"] : []);
  return (els[id] = {
    id,
    innerHTML: "",
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
  });
};
const sandbox = {
  console: { log: () => {}, warn: () => {}, error: () => {} },
  setTimeout,
  clearTimeout,
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  location: { origin: "https://x.test", pathname: "/app-portfolio.html" },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
};
sandbox.window = sandbox;
sandbox.window.opener = null;
sandbox.window.addEventListener = () => {};
sandbox.window.removeEventListener = () => {};
sandbox.document = {
  readyState: "complete",
  documentElement: { dataset: {} },
  getElementById: fakeEl,
  addEventListener: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
  head: { appendChild() {} },
  body: { appendChild() {} },
};
const ctx = vm.createContext(sandbox);
for (const rel of [
  ...PROFILES,
  "src/shared/storage-keys.js",
  "src/core/engine/resource-type.js",
  "src/core/rules/rule-engine.js",
  "src/shared/app-core.js",
  "src/features/xlsx-writer.js",
  "src/features/portfolio.js",
]) {
  vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
    filename: rel,
  });
}

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.error(`  FAIL: ${name}${detail ? " — " + detail : ""}`);
  }
}

const page = stripNonMarkup(
  fs.readFileSync(path.join(REPO, "app-portfolio.html"), "utf8"),
);
const rail = (page.match(/<nav\s+id="pfRail"[\s\S]*?<\/nav>/) || [""])[0];
const targets = [...rail.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);

vm.runInContext("renderPortfolio()", ctx);
check(
  "the menu stays hidden with no data",
  fakeEl("pfRail").classList.contains("hidden"),
);

vm.runInContext(
  `receivePortfolio({ providers: ["aws"], results: [{ "VM Name": "a", "App Name": "A", "CPU Count": "2", "Memory (GB)": "4" }] })`,
  ctx,
);
const html = fakeEl("portfolioContent").innerHTML;

check(
  "the menu shows with the dashboard",
  !fakeEl("pfRail").classList.contains("hidden"),
);
check("the menu has its four links", targets.length === 4, targets.join(", "));
const dead = targets.filter((id) => !html.includes(`id="${id}"`));
check(
  "every section-menu link has a target in the dashboard",
  dead.length === 0,
  `dead: ${dead.join(", ")}`,
);
const buttons = [...html.matchAll(/popovertarget="([^"]+)"/g)].map((m) => m[1]);
const popovers = [...html.matchAll(/<div popover id="([^"]+)"/g)].map(
  (m) => m[1],
);
check(
  "each menu section has a help button opening its own popover",
  JSON.stringify(buttons.sort()) ===
    JSON.stringify(targets.map((id) => `help-${id}`).sort()) &&
    JSON.stringify(popovers.sort()) === JSON.stringify(buttons),
  `buttons ${buttons.join(", ")} / popovers ${popovers.join(", ")}`,
);

process.exitCode = failures ? 1 : 0;
