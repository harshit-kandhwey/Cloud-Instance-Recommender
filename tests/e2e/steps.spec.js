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
  // By keyboard: the floating button hides on Results, so focus must move on.
  await page.locator("#_stickyGenerateBar button").press("Enter");
  await expect(current(page)).toContainText("Results");
  await expect(current(page)).toBeFocused();
  await expect(page.locator(".kpis")).toBeVisible();
});

test("a refused run leaves its controls in view", async ({ page }) => {
  await page.goto("/aws.html");
  await page.setInputFiles("#csvFile", {
    name: "fleet.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(CSV),
  });
  await expect(page.locator("#fileStatus")).toContainText("2 rows");
  await page.getByRole("button", { name: "Next: Options" }).click();
  await page.evaluate(() => {
    for (const r of document.querySelectorAll('[name="recommendationType"]'))
      /** @type {HTMLInputElement} */ (r).checked = false;
  });
  await page.locator("#_stickyGenerateBar button").click();
  await expect(page.getByText("select a recommendation type")).toBeVisible();
  await expect(current(page)).toContainText("Options");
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

test("a link to a section opens the step that holds it", async ({ page }) => {
  await page.goto("/gcp.html#storageSection");
  await expect(page.locator("#storageSection")).toBeVisible();
  await expect(current(page)).toContainText("History and storage");

  await page.evaluate(() => (location.hash = "#sec-type"));
  await expect(page.locator("#sec-type")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#storageSection")).toBeVisible();
});

test("the floating button stays on screen in a short window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto("/aws.html");
  const box = await page.locator("#_stickyGenerateBar button").boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(0);
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1024);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(600);
});

test("a wide printout uses the whole page", async ({ page }) => {
  await page.setViewportSize({ width: 1047, height: 740 });
  await page.goto("/aws.html");
  await page.emulateMedia({ media: "print" });
  const box = await page.locator("#main").boundingBox();
  expect(box?.width).toBeGreaterThan(600);
});

test("the home page does not scroll sideways on a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/index.html");
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(over).toBe(0);
});

test("moving to the next step keeps keyboard focus", async ({ page }) => {
  await page.goto("/aws.html");
  await page.getByRole("button", { name: "Next: Options" }).press("Enter");
  await expect(page.locator('.step[aria-current="step"]')).toBeFocused();
});

test("no section title runs under its help button", async ({ page }) => {
  for (const width of [1200, 1280, 1440, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/aws.html");
    const clash = await page.evaluate(
      () =>
        [...document.querySelectorAll(".upload-stage .section")].filter((s) => {
          const title = document.createRange();
          title.selectNodeContents(
            /** @type {Node} */ (s.querySelector(".section-title")),
          );
          const help = s.querySelector(".help-btn")?.getBoundingClientRect();
          return [...title.getClientRects()].some(
            (r) => help && r.right > help.left && r.top < help.bottom,
          );
        }).length,
    );
    expect(clash, `${width}px`).toBe(0);
    const template = page.locator("#sec-template");
    const title = await template.locator(".section-title").boundingBox();
    const help = await template.locator(".help-btn").boundingBox();
    const arrow = await template.locator(".toggle-icon").boundingBox();
    expect(arrow?.x, `arrow at ${width}px`).toBeGreaterThan(
      (help?.x ?? 0) + (help?.width ?? 0) - 1,
    );
    if (width >= 1280)
      expect(title?.height, `one line at ${width}px`).toBeLessThan(40);
  }
});

test("opening the sample template moves nothing above or beside it", async ({
  page,
}) => {
  await page.goto("/aws.html");
  const boxes = async () => {
    const upload = await page.locator("#sec-upload").boundingBox();
    const template = await page.locator("#sec-template").boundingBox();
    return [
      upload?.x,
      upload?.width,
      template?.x,
      template?.y,
      template?.width,
    ];
  };
  const closed = await boxes();
  await page.locator("#sec-template .section-header").click();
  await expect(page.locator("#sampleGallery")).toBeVisible();
  expect(await boxes()).toEqual(closed);
});

test("the first paint is already laid out as the finished page", async ({
  page,
}) => {
  const where = async () => {
    const upload = await page.locator("#sec-upload").boundingBox();
    await expect(page.locator("#sec-type")).toBeHidden();
    return [upload?.x, upload?.y];
  };
  // Only the head's blocking scripts run, as when the page is first drawn.
  await page.route("**/*.js", (route) =>
    /theme-init|storage-keys/.test(route.request().url())
      ? route.continue()
      : route.abort(),
  );
  await page.goto("/aws.html");
  const early = await where();
  await page.unroute("**/*.js");
  await page.reload();
  await expect(page.locator(".steps")).toBeVisible();
  expect(await where()).toEqual(early);
});
