// End-to-end: the calculator links are rendered by script at page load and leave
// the site, so only a real browser shows that the wiring runs and the CSP lets
// the navigation through.

const { expect } = require("@playwright/test");
const { test } = require("./helpers");

const URLS = {
  aws: "https://calculator.aws/#/",
  azure: "https://azure.microsoft.com/pricing/calculator/",
  gcp: "https://cloud.google.com/products/calculator",
};

for (const name of ["aws", "azure", "gcp", "multicloud"]) {
  test(`${name}: each calculator link opens its provider's calculator`, async ({
    page,
    context,
  }) => {
    const expected = name === "multicloud" ? Object.values(URLS) : [URLS[name]];
    // Stubbed so the spec never touches the network.
    await context.route(/^https:\/\//, (route) =>
      route.fulfill({ contentType: "text/html", body: "<p>stub</p>" }),
    );
    await page.goto(`/${name}.html`);
    const links = page.locator("#calculatorLinks a");
    await expect(links).toHaveCount(expected.length);
    const steps = await page
      .locator("a[data-calculator]")
      .evaluateAll((all) => all.map((a) => a.getAttribute("href")));
    expect(steps.length).toBeGreaterThan(0);
    expect([...new Set(steps)].sort()).toEqual([...expected].sort());
    // A run with both types rewrites the AWS bulk row; the link must survive it.
    await page.evaluate(() =>
      window.updateDownloadButtons([
        { "AWS Like-to-Like Instance": "a", "AWS Optimized Instance": "b" },
      ]),
    );
    await expect(links).toHaveCount(expected.length);
    // The section stays hidden until a run; the links do not depend on one.
    await page.evaluate(() =>
      document.getElementById("downloadSection")?.classList.remove("hidden"),
    );
    for (const [index, url] of expected.entries()) {
      const popupPromise = page.waitForEvent("popup");
      await links.nth(index).click();
      const popup = await popupPromise;
      await popup.waitForURL(url);
      expect(await popup.evaluate(() => window.opener)).toBeNull();
      expect(await popup.evaluate(() => document.referrer)).toBe("");
      await popup.close();
    }
  });
}
