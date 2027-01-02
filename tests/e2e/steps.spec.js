// The tool pages show one step at a time, with a side menu that can fold away.

const { test, expect } = require("@playwright/test");
const { AxeBuilder } = require("@axe-core/playwright");

const CSV =
  "VM Name,CPU Count,Memory (GB),Region\nweb-01,4,16,us-east-1\ndb-01,8,32,us-east-1";

const current = (page) => page.locator('.step[aria-current="step"]');

for (const name of ["aws", "azure", "gcp", "multicloud"]) {
  test(`${name}.html moves through its steps`, async ({ page }) => {
    await page.goto(`/${name}.html`);
    await expect(current(page)).toContainText("Upload");
    await expect(page.locator("#sec-type")).toBeHidden();

    // With no file the run only warns, so the step stays.
    await page.locator("#_stickyGenerateBar button").click();
    await expect(current(page)).toContainText("Upload");

    await page.getByRole("button", { name: "Next: Options" }).click();
    await expect(page.locator("#sec-type")).toBeVisible();
    await expect(page.locator("#sec-upload")).toBeHidden();
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.locator("#sec-upload")).toBeVisible();

    await page.locator('.rail a[href="#storageSection"]').click();
    await expect(page.locator("#storageSection")).toBeVisible();
    await expect(current(page)).toContainText("History and storage");
  });
}

test("a run with a file loaded lands on the results step", async ({ page }) => {
  await page.goto("/aws.html");
  await page.setInputFiles("#csvFile", {
    name: "fleet.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CSV),
  });
  await expect(page.locator("#fileStatus")).toContainText("2 rows");
  await page.locator("#_stickyGenerateBar button").click();
  await expect(current(page)).toContainText("Results");
  await expect(page.locator(".kpis")).toBeVisible();
});

test("the side menu folds and comes back", async ({ page }) => {
  await page.goto("/aws.html");
  await page.getByRole("button", { name: "Hide menu" }).click();
  await expect(page.locator(".rail-part").first()).toBeHidden();
  await page.getByRole("button", { name: "Show menu" }).click();
  await expect(page.locator(".rail-part").first()).toBeVisible();
});

test("each step has no axe violations", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "axe runs on Chromium only");
  await page.goto("/aws.html");
  for (let i = 0; i < 4; i++) {
    await page.locator(".step").nth(i).click();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${i + 1}: ${v.id}`)).toEqual([]);
  }
});
