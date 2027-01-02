// The what-if simulation in a real browser: the form's actions are dispatched,
// the recommendation worker sizes the simulated rows, the CSP holds, and the
// actual results and their download are the same before and after.
const path = require("path");
const { expect } = require("@playwright/test");
const { test } = require("./helpers");

const fixture = (name) => path.join(__dirname, "fixtures", name);

function watchErrors(page) {
  const errors = [];
  page.on(
    "console",
    (m) =>
      (m.type() === "error" || /\[Worker\]/.test(m.text())) &&
      errors.push(m.text()),
  );
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

async function generate(page, url, file, providers = []) {
  await page.goto(url);
  await page.setInputFiles("#csvFile", fixture(file));
  // multicloud.html sizes only the clouds that are ticked.
  for (const id of providers) await page.check(`#${id}`);
  await page.click("button.generate-btn");
  await expect(page.locator("#downloadSection")).toBeVisible({
    timeout: 30000,
  });
}

test("aws.html: growth simulation leaves the actual run alone", async ({
  page,
}) => {
  const errors = watchErrors(page);
  await generate(page, "/aws.html", "aws-sample.csv");
  const snapshot = () =>
    page.evaluate(() =>
      JSON.stringify([processedResults, Object.entries(localStorage)]),
    );
  const before = await snapshot();

  await expect(page.locator("#simProvider")).toHaveCount(0);
  await page.fill("#simCpuGrowth", "100");
  await page.click('button:has-text("Simulate")');
  const result = page.locator("#simulationResult");
  await expect(result).toContainText("Simulated, not a recommendation");
  await expect(result).toContainText("100% more vCPU and 0% more memory");
  await expect(result.locator("caption")).toContainText(
    "assumed growth +100% vCPU",
  );
  expect(await snapshot()).toBe(before);

  await page.emulateMedia({ media: "print" });
  await expect(page.locator("#simulationSection")).toBeHidden();
  await expect(page.locator("#downloadSection")).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  await expect(result).toBeVisible();

  await page.click('#simulationSection button:has-text("Clear")');
  await expect(result).toBeEmpty();
  expect(errors).toEqual([]);
});

test("multicloud.html: ARM and provider what-ifs", async ({ page }) => {
  const errors = watchErrors(page);
  await generate(page, "/multicloud.html", "multicloud-sample.csv", ["aws"]);

  await page.selectOption("#simProvider", "gcp");
  await expect(page.locator("#simRegion_gcp")).toBeVisible();
  await expect(page.locator("#simRegion_aws")).toHaveCount(0);
  await page.selectOption("#simRegion_gcp", "europe-west4");
  await page.selectOption("#simArchitecture", "ARM");
  await page.click('button:has-text("Simulate")');

  const result = page.locator("#simulationResult");
  await expect(result).toContainText("Architecture: ARM only", {
    timeout: 30000,
  });
  await expect(result).toContainText("GCP europe-west4");
  expect(errors).toEqual([]);
});
