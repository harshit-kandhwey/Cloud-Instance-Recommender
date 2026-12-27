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

process.exitCode = state.failures ? 1 : 0;
