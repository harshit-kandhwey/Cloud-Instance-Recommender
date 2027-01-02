// The user guide shows one chapter at a time without losing any of its content.

const { test, expect } = require("@playwright/test");

const shown = (page) => page.locator(".guide-page.guide-current");

test("every contents link opens the chapter that holds it", async ({
  page,
}) => {
  await page.goto("/user-guide.html");
  const links = await page
    .locator('.side a[href^="#"]')
    .evaluateAll((a) => a.map((x) => x.getAttribute("href") || ""));
  expect(links.length).toBeGreaterThan(60);
  const marked = page.locator('.side a[aria-current="page"]');
  for (const href of links) {
    await page.evaluate((h) => (location.hash = h), href);
    await expect(marked).toHaveAttribute("href", href);
    await expect(marked).toHaveCount(1);
    await expect(marked).toBeVisible();
    await expect(shown(page)).toHaveCount(1);
    // Some anchors are empty, so the check is which chapter holds them.
    await expect(shown(page).locator(href)).toHaveCount(1);
    await expect(shown(page).locator("h2")).toHaveCount(1);
  }
});

test("a subsection link scrolls to it within its chapter", async ({ page }) => {
  await page.goto("/user-guide.html#data-tips");
  await expect(shown(page).locator("#data")).toBeAttached();
  await expect(page.locator("#data-tips h3")).toBeInViewport();
  await expect(page.locator("#data")).not.toBeInViewport();
  const group = page.locator(".side details.toc-group:has([aria-current])");
  await expect(group).toHaveAttribute("open", "");
  // An anchor the tree does not list marks the entry it sits under.
  await page.evaluate(() => (location.hash = "#rule-1c"));
  await expect(page.locator('.side a[aria-current="page"]')).toHaveAttribute(
    "href",
    "#rules-core",
  );
  await expect(page.locator("#rule-1c")).toBeInViewport();
});

test("a chapter lists its own subsections", async ({ page }) => {
  await page.goto("/user-guide.html#output");
  const listed = shown(page).locator(".guide-onthispage a");
  await expect(listed).toHaveText([/^7\.1 /, /^7\.2 /, /^7\.3 /]);
  await listed.last().click();
  await expect(
    page.locator("#status-values-for-recommendation-columns"),
  ).toBeInViewport();
  // What's New's neighbours are pages of their own, not parts of it.
  await page.evaluate(() => (location.hash = "#whats-new"));
  await expect(shown(page).locator("#whats-new")).toBeVisible();
  await expect(shown(page).locator(".guide-onthispage")).toHaveCount(0);
});

test("chapters turn, and the whole guide can be shown", async ({ page }) => {
  await page.goto("/user-guide.html#intro");
  await expect(page.locator("#start")).toBeHidden();
  await shown(page).locator(".guide-next").click();
  await expect(page.locator("#start")).toBeVisible();
  await shown(page).locator(".guide-prev").click();
  await expect(page.locator("#intro")).toBeVisible();

  await page.getByRole("button", { name: "Show whole guide" }).click();
  await expect(page.locator("#start")).toBeVisible();
  await expect(page.locator("#faq")).toBeVisible();
});

test("a question opens to its answer", async ({ page }) => {
  await page.goto("/user-guide.html#general");
  const question = page.locator(".guide-faq").first();
  await expect(question.locator("p")).toBeHidden();
  await question.locator("summary").click();
  await expect(question.locator("p")).toBeVisible();
});

test("the contents tree numbers the headings in order", async ({ page }) => {
  await page.goto("/user-guide.html");
  const tree = await page.evaluate(() => {
    const clean = (e) => e.textContent.replace(/\s+/g, " ").trim();
    return {
      entries: [...document.querySelectorAll('.side a[href^="#"]')].map(clean),
      headings: [...document.querySelectorAll(".content :is(h2, h3)")].map(
        clean,
      ),
    };
  });
  expect(tree.entries).toHaveLength(tree.headings.length);
  let chapter = 0;
  let topic = 0;
  tree.entries.forEach((entry, i) => {
    const number = /^(\d+)(?:\.(\d+))?\.? /.exec(entry);
    if (!number) {
      // Only What's New, ahead of chapter 1, goes unnumbered.
      expect(chapter, entry).toBe(0);
    } else if (number[2]) {
      topic += 1;
      expect(`${number[1]}.${number[2]}`, entry).toBe(`${chapter}.${topic}`);
    } else {
      chapter += 1;
      topic = 0;
      expect(Number(number[1]), entry).toBe(chapter);
    }
    // "13. FAQ" is the tree's short name; a heading may carry a badge.
    if (!entry.endsWith("FAQ"))
      expect(tree.headings[i].startsWith(entry), entry).toBe(true);
  });
  expect(chapter).toBe(14);
});

test("splitting the guide into pages loses no text", async ({
  page,
  browser,
  baseURL,
}) => {
  const text = (p) =>
    p.evaluate(() => {
      const copy = /** @type {HTMLElement} */ (
        document.querySelector(".content")?.cloneNode(true)
      );
      copy.querySelectorAll("nav").forEach((n) => n.remove());
      return (copy.textContent || "").replace(/\s+/g, "");
    });
  const plain = await browser.newContext({ javaScriptEnabled: false, baseURL });
  const unsplit = await plain.newPage();
  await unsplit.goto("/user-guide.html");
  await page.goto("/user-guide.html");
  await expect(page.locator("body.guide-paged")).toHaveCount(1);
  expect(await text(page)).toBe(await text(unsplit));
  await plain.close();
});

test("in the whole guide, a contents link scrolls to its section", async ({
  page,
}) => {
  await page.goto("/user-guide.html");
  await page.getByRole("button", { name: "Show whole guide" }).click();
  await expect(page.locator(".guide-onthispage").first()).toBeHidden();
  await page.evaluate(() => (location.hash = "#export"));
  // The page follows the address a moment after the browser's own jump.
  await expect(page.locator('.side a[aria-current="page"]')).toHaveAttribute(
    "href",
    "#export",
  );
  await expect(page.locator("#export")).toBeInViewport();
  // Again without that jump, which would hide a handler sending the view to the top.
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await expect(page.locator("#export")).toBeInViewport();
});

test("the skip link keeps the chapter on screen", async ({ page }) => {
  await page.goto("/user-guide.html#faq");
  await page.evaluate(() => (location.hash = "#main"));
  await expect(shown(page).locator("#faq")).toBeVisible();
});

test("printing opens the folded answers, then folds them again", async ({
  page,
}) => {
  await page.goto("/user-guide.html");
  const closed = page.locator(".guide-faq:not([open])");
  const total = await page.locator(".guide-faq").count();
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  await expect(closed).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await expect(closed).toHaveCount(total);
});
