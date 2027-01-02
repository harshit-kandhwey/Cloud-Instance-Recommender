// Shared helpers for the end-to-end specs: the CSV export flow, a minimal CSV
// parser, and a provider-agnostic "was this row actually sized?" check.

const { expect, test: base } = require("@playwright/test");

// The control specs work on the whole page at once, so they turn the steps off
// before the app starts; steps.spec.js covers the stepping itself.
const test = base.extend({
  page: async ({ page }, use) => {
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () =>
        document.body.classList.remove("stepped"),
      );
    });
    await use(page);
  },
});

// A recommendation cell that means "the engine did NOT size a box" — the
// sample-data / no-match / error sentinels the factory writes, plus blank.
// Anything else is a real instance (AWS m6g.xlarge, Azure d4sv5, GCP
// n2-standard-4 — too varied per provider for one positive regex, so we assert
// the negative instead: not one of these, and not empty).
const NOT_SIZED =
  /^(?:no data available|missing data|error|n\/a|no match.*|[—-]|)$/i;

function expectSized(cell) {
  expect(cell, `expected a sized instance, got "${cell}"`).toBeTruthy();
  expect(cell).not.toMatch(NOT_SIZED);
}

// Minimal RFC-4180-ish CSV parse — quoted fields, doubled quotes, embedded
// commas/newlines; strips a leading BOM. Returns row objects keyed by header.
function parseCsv(text) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip a leading UTF-8 BOM (no literal BOM/escape a formatter could silently drop)
  const rows = [];
  let field = "";
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  const header = rows.shift();
  if (!header) return []; // empty export: report cleanly, not crash on header.map
  return rows
    .filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

// From a generated page: open the CSV menu (Results is pre-checked), download,
// and return the parsed rows plus the suggested filename.
async function exportResultsCsv(page) {
  await page.click("#csvMenuBtn");
  const downloadPromise = page.waitForEvent("download");
  await page.click(".csv-menu-go");
  const download = await downloadPromise;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString("utf8");
  return { filename: download.suggestedFilename(), rows: parseCsv(csv) };
}

// Adds CSS through a constructed stylesheet rather than a <style> element: the
// shipped CSP has no 'unsafe-inline', so an injected <style> would be refused.
async function injectCss(target, css) {
  await target.evaluate((text) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, css);
}

module.exports = {
  test,
  NOT_SIZED,
  expectSized,
  parseCsv,
  exportResultsCsv,
  injectCss,
};
