// End-to-end: the Sizing Policy editor in a real browser, under the shipped CSP.

const { test, expect } = require("@playwright/test");

const KEY = "cloudInstanceRecommenderSizingPolicies";
const stored = (page) =>
  page.evaluate((k) => localStorage.getItem(k) ?? "null", KEY);
const header = '#sizingPolicySection [data-section-id="sizing-policy"]';

async function openPanel(page) {
  await expect(page.locator("#sizingPolicySection")).toHaveClass(/collapsed/);
  await page.locator(header).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#sizingPolicyPanel")).toBeVisible();
}

for (const name of ["aws", "azure", "gcp", "multicloud"]) {
  test(`${name}: edit, save, reload and reset`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
    });
    await page.goto(`/${name}.html`);
    await openPanel(page);

    const low = page.getByLabel("Low", { exact: true });
    const peak = page.getByLabel("Peak at or above (%)");
    await low.selectOption("peak");
    await expect(page.locator("#sizingPolicyStatus")).toContainText(
      "Not saved yet",
    );
    const lowProduction = page
      .locator(".policy-preview tr", { hasText: "Low" })
      .locator("td")
      .first();
    await expect(lowProduction).toContainText("CPU Peak, memory p95");
    await expect(lowProduction).toContainText("a run uses CPU p90, memory p90");
    await page.getByLabel("Preview for workload").selectOption("database");
    await expect(
      page.locator(".policy-preview tr", { hasText: "Medium" }),
    ).toContainText("CPU p95, memory p95");

    await peak.fill("0");
    await page.getByRole("button", { name: "Save policy" }).click();
    await expect(page.locator("#sizingPolicyStatus")).toContainText(
      "Peak at or above (%)",
    );
    await expect(peak).toBeFocused();
    expect(await stored(page)).toBe("null");

    await peak.fill("90");
    await page.getByRole("button", { name: "Save policy" }).press("Enter");
    await expect(page.locator("#sizingPolicyStatus")).toContainText("Saved");
    const saved = JSON.parse(await stored(page));
    expect(saved[name].criticality.low).toBe("peak");
    expect(saved[name].veto.peakMin).toBe(90);

    await page.reload();
    await expect(page.locator("#sizingPolicyPanel")).toBeVisible();
    await expect(low).toHaveValue("peak");
    await expect(peak).toHaveValue("90");

    const reset = page.locator("#sizingPolicyReset");
    await reset.focus();
    await page.keyboard.press("Enter");
    await expect(reset).toHaveText("Confirm reset");
    await page.keyboard.press("Tab");
    await expect(reset).toHaveText("Reset to shipped defaults");
    await reset.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(low).toHaveValue("p90");
    await expect(reset).toBeFocused();
    expect(JSON.parse(await stored(page))).toEqual({});
    expect(errors).toEqual([]);
  });
}

test("the open editor has no axe violations", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "axe runs on Chromium only");
  const { AxeBuilder } = require("@axe-core/playwright");
  await page.goto("/aws.html");
  await openPanel(page);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    // Let the 0.3s theme transition settle before reading colors.
    await page.waitForTimeout(600);
    const results = await new AxeBuilder({ page })
      .include("#sizingPolicySection")
      .analyze();
    expect(
      results.violations.map((v) => `${theme} ${v.id} (${v.nodes.length})`),
    ).toEqual([]);
  }
});
