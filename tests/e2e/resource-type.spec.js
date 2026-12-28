// End-to-end: a mixed file runs through the real worker under the shipped CSP. A worker
// that cannot load the module would fall back to the main thread with only a warning,
// so warnings count as failures here.

const { test, expect } = require("@playwright/test");

const CSV = [
  "VM Name,Resource Type,Node Count,CPU Count,Memory (GB),AWS Region",
  "web-01,,,2,4,us-east-1",
  "workers,kubernetes,3,4,16,us-east-1",
  "orders,database,,4,16,us-east-1",
  "mystery,queue,,4,16,us-east-1",
].join("\n");

test("a node pool is sized and other services are listed as not sized", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  const workers = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  await page.goto("/aws.html");
  await page.locator("#csvFile").setInputFiles({
    name: "mixed.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CSV),
  });
  await expect(page.locator("#inputHygieneSection")).toContainText(
    "What are these resources?",
  );
  await page.getByRole("button", { name: "Leave them unsized" }).click();
  await page
    .locator("#main")
    .getByRole("button", { name: /Generate Recommendations/ })
    .click();

  const preview = page.locator("#resultsPreviewSection");
  await expect(preview).toContainText("Not compute");
  const row = (name) => preview.locator("tbody tr", { hasText: name });
  await expect(row("workers")).toContainText("per-node pod limits");
  await expect(row("orders")).toContainText("Not sized: database rows");
  await expect(row("mystery")).toContainText('"queue" is not recognised');
  await expect(preview.locator("thead")).toContainText("Pool vCPUs");
  expect(workers.some((url) => url.includes("recommendation-worker"))).toBe(
    true,
  );
  expect(errors).toEqual([]);
});
