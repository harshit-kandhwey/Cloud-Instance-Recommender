// The "Open calculator" links beside the exports. The URLs are pinned whole: an
// added query string is how inventory data would start leaving the browser.
const fs = require("fs");
const path = require("path");
const { buildContext, makeChecker, REPO } = require("../harness");

const { check, state } = makeChecker();

const URLS = {
  aws: "https://calculator.aws/#/",
  azure: "https://azure.microsoft.com/pricing/calculator/",
  gcp: "https://cloud.google.com/products/calculator",
};

function render(provider) {
  const { ctx, elements } = buildContext();
  ctx.document.body = { getAttribute: () => provider };
  ctx.renderCalculatorLinks();
  return elements.calculatorLinks.innerHTML;
}

const anchors = (html) => html.match(/<a\s[^>]*>/g) || [];
const attr = (tag, name) =>
  (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];

for (const page of ["aws", "azure", "gcp", "multicloud"]) {
  console.log(`[${page}]`);
  const multi = page === "multicloud";
  const tags = anchors(render(multi ? null : page));
  const hrefs = tags.map((tag) => attr(tag, "href"));
  const expected = multi ? Object.values(URLS) : [URLS[page]];
  check(
    "links exactly its own providers' calculators, with nothing appended",
    hrefs.join(" ") === expected.join(" "),
    hrefs.join(" "),
  );
  check(
    "every link opens a new tab with no opener and no referrer",
    tags.length > 0 &&
      tags.every(
        (tag) =>
          attr(tag, "target") === "_blank" &&
          attr(tag, "rel") === "noopener noreferrer",
      ),
    tags.join(" "),
  );
}

console.log("[every tool page has the placeholder]");
for (const page of ["aws", "azure", "gcp", "multicloud"]) {
  const html = fs.readFileSync(path.join(REPO, `${page}.html`), "utf8");
  check(
    `${page}.html carries one #calculatorLinks`,
    (html.match(/\sid="calculatorLinks"/g) || []).length === 1,
  );
}

console.log("[no calculator URL is written by hand on a tool page]");
const HOSTS =
  /href="[^"]*(calculator\.aws|pricing\/calculator|products\/calculator)[^"]*"/;
for (const page of ["aws", "azure", "gcp", "multicloud"]) {
  const html = fs.readFileSync(path.join(REPO, `${page}.html`), "utf8");
  const keys = [...html.matchAll(/\sdata-calculator="([^"]*)"/g)].map(
    (m) => m[1],
  );
  const own = page === "multicloud" ? Object.keys(URLS) : [page];
  check(
    `${page}.html: each steps link names its provider and carries no URL`,
    !HOSTS.test(html) &&
      keys.length > 0 &&
      [...new Set(keys)].sort().join() === own.sort().join(),
    keys.join(),
  );
}

{
  const { ctx } = buildContext();
  ctx.document.body = { getAttribute: () => null };
  const steps = ["aws", "azure", "gcp"].map((key) => {
    const set = {};
    return {
      set,
      getAttribute: () => key,
      setAttribute: (name, value) => (set[name] = value),
    };
  });
  ctx.document.querySelectorAll = (selector) =>
    selector === "a[data-calculator]" ? steps : [];
  ctx.renderCalculatorLinks();
  check(
    "a steps link takes its provider's URL",
    steps.map((s) => s.set.href).join(" ") === Object.values(URLS).join(" "),
    steps.map((s) => s.set.href).join(" "),
  );
}

{
  const guide = fs.readFileSync(path.join(REPO, "user-guide.html"), "utf8");
  const found = [...guide.matchAll(/href="([^"]*calculator[^"]*)"/g)]
    .map((m) => m[1])
    .filter((url) => url.startsWith("http"));
  check(
    "the user guide's calculator links are the canonical ones",
    found.length >= 3 &&
      found.every((url) => Object.values(URLS).includes(url)),
    found.join(" "),
  );
}

process.exitCode = state.failures ? 1 : 0;
