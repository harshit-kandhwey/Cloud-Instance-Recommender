// End-to-end: a mixed file runs through the real worker under the shipped CSP. A worker
// that cannot load the module would fall back to the main thread with only a warning,
// so warnings count as failures here.

const { expect } = require("@playwright/test");
const { test } = require("./helpers");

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
  await expect(page.locator("#resultsStatsSection")).toContainText(
    "Not compute",
  );
  const row = (name) => preview.locator("tbody tr", { hasText: name });
  await expect(row("workers")).toContainText("per-node pod limits");
  await expect(row("orders")).toContainText("Not sized: DB Engine is blank");
  await expect(row("mystery")).toContainText('"queue" is not recognised');
  await expect(preview.locator("thead")).toContainText("Pool vCPUs");
  expect(workers.some((url) => url.includes("recommendation-worker"))).toBe(
    true,
  );
  expect(errors).toEqual([]);
});

// The database files load only on demand, by injected script, and reach the worker by
// message; neither can be shown without a browser.
test("a database row is sized from data fetched on demand", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
  });
  const loaded = [];
  page.on("request", (r) => loaded.push(r.url()));
  await page.goto("/multicloud.html");
  for (const id of ["aws", "azure", "gcp"]) await page.check(`#${id}`);
  await page.locator("#csvFile").setInputFiles({
    name: "db.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "VM Name,Resource Type,DB Engine,CPU Count,Memory (GB),AWS Region,Azure Region,GCP Region",
        "orders,database,PostgreSQL,4,16,us-east-1,eastus,us-central1",
      ].join("\n"),
    ),
  });
  expect(loaded.some((url) => url.includes("database-data.js"))).toBe(false);
  await page.getByRole("button", { name: "No, single instance" }).click();
  await page
    .locator("#main")
    .getByRole("button", { name: /Generate Recommendations/ })
    .click();

  const row = page.locator("#resultsPreviewSection tbody tr", {
    hasText: "orders",
  });
  await expect(row).toContainText("db-custom-4-16384");
  await expect(row).toContainText(/db\.[a-z0-9]+\.xlarge/);
  await expect(row).toContainText(/Standard_[DE]4/);
  expect(loaded.filter((url) => url.includes("database-data.js"))).toHaveLength(
    3,
  );
  expect(errors).toEqual([]);
});
