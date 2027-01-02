// End-to-end: the expected-use override editor in a real browser, under the shipped CSP.

const { expect } = require("@playwright/test");
const { test } = require("./helpers");

const KEY = "cloudInstanceRecommenderExpectedUse";
const header = '#sizingPolicySection [data-section-id="sizing-policy"]';

for (const name of ["aws", "azure", "gcp", "multicloud"]) {
  test(`${name}: override, save, reload and reset`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
    });
    await page.goto(`/${name}.html`);
    await page.locator(header).focus();
    await page.keyboard.press("Enter");

    const panel = page.locator("#expectedUsePanel");
    const production = panel.getByLabel("Production upper limit");
    await production.fill("70");
    await expect(page.locator("#expectedUseStatus")).toContainText(
      "Not saved yet",
    );
    await panel.getByRole("button", { name: "Add application" }).press("Enter");
    const app = panel.getByLabel("Application 1", { exact: true });
    await expect(app).toBeFocused();
    await app.fill("Billing");
    await panel.getByLabel("Application 1 upper limit").fill("95");
    await panel.getByRole("button", { name: "Add application" }).click();
    await expect(app).toHaveValue("Billing");
    await panel.getByRole("button", { name: "Remove application 2" }).click();
    await panel.getByRole("button", { name: "Save expected use" }).click();
    await expect(page.locator("#expectedUseStatus")).toContainText("Saved");

    await page.reload();
    await expect(production).toHaveValue("70");
    await expect(app).toHaveValue("billing");
    const saved = await page.evaluate((k) => localStorage.getItem(k), KEY);
    expect(JSON.parse(String(saved))[name].applications).toEqual({
      billing: { max: 95 },
    });

    const reset = page.locator("#expectedUseReset");
    await reset.focus();
    await page.keyboard.press("Enter");
    await expect(reset).toHaveText("Confirm reset");
    await page.keyboard.press("Enter");
    await expect(production).toHaveValue("");
    await expect(reset).toBeFocused();
    expect(errors).toEqual([]);
  });
}

test("a partly unusable saved policy is said when a run uses it", async ({
  page,
}) => {
  await page.goto("/aws.html");
  await page.evaluate(() =>
    localStorage.setItem(
      "cloudInstanceRecommenderSizingPolicies",
      JSON.stringify({ aws: { v: 1, memoryCeiling: "zz" } }),
    ),
  );
  await page.reload();
  await page.locator("#csvFile").setInputFiles({
    name: "vms.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "VM Name,CPU Count,Memory (GB),CPU Utilization,Memory Utilization,AWS Region\nweb-01,8,32,20,20,us-east-1\n",
    ),
  });
  await page.locator("#utilizationStatistic").selectOption("policy", {
    force: true,
  });
  await page.evaluate(() =>
    /** @type {any} */ (window).generateRecommendations(),
  );
  await expect(page.locator("#toastStack")).toContainText(
    "could not be used in full",
  );
  await expect(page.locator("#resultsPreviewSection")).toContainText(
    "saved policy not used in full",
  );
});
