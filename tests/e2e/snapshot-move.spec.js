// End-to-end: moving fleet snapshots from localStorage into IndexedDB with the real
// adapter and a real browser's structured clone, reload, tabs and failing opens.
// The failure paths one by one are in tests/suites/export/snapshot-move-test.js.

const { expect } = require("@playwright/test");
const { test } = require("./helpers");

const KEY = "cloudInstanceRecommenderFleetSnapshots";
const PANEL = "#fleetSnapshotsPanel";

const entry = (id, name, extra) => ({
  v: 1,
  id,
  name,
  takenAt: "2026-10-01T00:00:00.000Z",
  providers: ["aws"],
  rules: [{ id: "r1", nested: { list: [1, null, "x"] } }],
  sizingPolicy: null,
  rows: [{ "VM Name": `${id}-vm`, CPU: 4, Note: "ü ✓" }],
  ...extra,
});
const A = entry("a", "Alpha");
const B = entry("b", "Beta");

const seed = (page, list) =>
  page.evaluate(
    ([k, v]) => localStorage.setItem(k, v),
    [KEY, JSON.stringify(list)],
  );
const stored = (page) => page.evaluate((k) => localStorage.getItem(k), KEY);
const inDatabase = (page) =>
  page.evaluate(async () => (await SnapshotDB.list()).entries);
const rows = (page) => page.locator(`${PANEL} li`);

test("snapshots saved by the earlier version are moved, unchanged, on load", async ({
  page,
}) => {
  await page.goto("/aws.html");
  await seed(page, [A, B]);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect.poll(() => stored(page)).toBeNull();
  expect(await inDatabase(page)).toEqual([A, B]);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
});

test("an interrupted move finishes without duplicating", async ({ page }) => {
  await page.goto("/aws.html");
  await expect(page.locator(PANEL)).toContainText("No snapshots saved.");
  await page.evaluate((e) => SnapshotDB.save(e), A);
  await seed(page, [A, B]);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect.poll(() => stored(page)).toBeNull();
  expect(await inDatabase(page)).toEqual([A, B]);
});

test("two tabs moving at once lose and duplicate nothing", async ({
  page,
  context,
}) => {
  await page.goto("/aws.html");
  await seed(page, [A, B]);
  const other = await context.newPage();
  await Promise.all([page.reload(), other.goto("/azure.html")]);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(other)).toHaveCount(2);
  await expect.poll(() => stored(page)).toBeNull();
  expect(await inDatabase(page)).toEqual([A, B]);
});

test("a name being typed keeps focus and caret when the list arrives", async ({
  page,
}) => {
  // Holds the first list read back until the name has been typed.
  await page.addInitScript(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    const held = new Promise((resolve) => {
      Reflect.set(window, "releaseList", resolve);
    });
    navigator.locks.request = (name, work) =>
      held.then(() => request(name, work));
  });
  await page.goto("/aws.html");
  const input = page.locator("#fleetSnapshotName");
  await input.fill("Quarter");
  await input.evaluate((el) =>
    /** @type {HTMLInputElement} */ (el).setSelectionRange(2, 2),
  );
  await expect(page.locator(PANEL)).toContainText("Reading saved snapshots");
  await page.evaluate(() => Reflect.get(window, "releaseList")());
  await expect(page.locator(PANEL)).toContainText("No snapshots saved.");
  await expect(input).toBeFocused();
  await page.keyboard.type("x");
  await expect(input).toHaveValue("Quxarter");
});

test("without Web Locks snapshots stay in local storage, and delete for good", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "locks", { value: undefined });
  });
  await page.goto("/aws.html");
  await seed(page, [A, B]);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator(PANEL)).toContainText("cannot coordinate tabs");
  expect(await inDatabase(page)).toEqual([]);
  const alpha = rows(page).filter({ hasText: "Alpha" });
  await alpha.getByRole("button", { name: "Delete", exact: true }).click();
  await alpha.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.locator(PANEL)).toContainText("Snapshot deleted.");
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Beta");
});

test("entries the database refuses stay in local storage and on show", async ({
  page,
}) => {
  await page.goto("/aws.html");
  const list = [A, entry("p", " Padded "), entry("f", "Future", { v: 3 })];
  await seed(page, list);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.locator(PANEL)).toContainText("1 of these could not be");
  await expect(page.locator(PANEL)).toContainText("cannot read");
  expect(await stored(page)).toBe(JSON.stringify(list));

  // Deleting the moved one also takes it out of the key, so it stays deleted.
  const alpha = rows(page).filter({ hasText: "Alpha" });
  await alpha.getByRole("button", { name: "Delete", exact: true }).click();
  await alpha.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.locator(PANEL)).toContainText("Snapshot deleted.");
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("Padded");
});

test("a database from a newer version reads as unavailable, not as empty", async ({
  page,
}) => {
  await page.goto("/aws.html");
  await expect(page.locator(PANEL)).toContainText("No snapshots saved.");
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open(SnapshotDB.DB_NAME, 99);
        request.onsuccess = () => {
          request.result.close();
          resolve(null);
        };
      }),
  );
  await seed(page, []);
  await page.reload();
  await expect(page.locator(PANEL)).toContainText("Storage unavailable");
  await expect(page.locator(PANEL)).not.toContainText("No snapshots saved");
});

test("a database that will not open keeps what local storage holds", async ({
  page,
}) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("denied", "SecurityError");
    };
  });
  await page.goto("/aws.html");
  await seed(page, [A]);
  await page.reload();
  await expect(page.locator(PANEL)).toContainText("Storage unavailable");
  await expect(rows(page)).toContainText("Alpha");
  expect(await stored(page)).toBe(JSON.stringify([A]));
});

// The database refuses to open only while the session flag is set.
const shutDatabase = (page) =>
  page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (sessionStorage.getItem("shut")) {
        throw new DOMException("denied", "SecurityError");
      }
      return open.apply(this, args);
    };
  });
const shut = (page, on) =>
  page.evaluate((value) => {
    if (value) sessionStorage.setItem("shut", "1");
    else sessionStorage.removeItem("shut");
  }, on);

for (const [label, action] of [
  ["its own button", "button"],
  ["the snapshot row", "row"],
  ["all app data", "all"],
]) {
  test(`a snapshot deleted with ${label} while the database is shut stays deleted`, async ({
    page,
  }) => {
    await shutDatabase(page);
    await page.goto("/aws.html");
    await expect(page.locator(PANEL)).toContainText("No snapshots saved.");
    // A database copy the shut session cannot see, as an interrupted move leaves.
    await page.evaluate((e) => SnapshotDB.save(e), A);
    await seed(page, [A]);
    await shut(page, true);
    await page.reload();
    await expect(rows(page)).toContainText("Alpha");

    if (action === "button") {
      const alpha = rows(page).filter({ hasText: "Alpha" });
      await alpha.getByRole("button", { name: "Delete", exact: true }).click();
      await alpha.getByRole("button", { name: "Confirm delete" }).click();
      await expect(page.locator(PANEL)).toContainText("Snapshot deleted.");
    } else {
      const panel = page.locator("#storageManagerPanel");
      const scope =
        action === "row"
          ? panel.locator("tr", { has: page.getByText(KEY, { exact: true }) })
          : panel;
      const first = action === "row" ? "Clear" : "Clear all app data";
      const second = action === "row" ? "Confirm clear" : "Confirm clear all";
      await scope.getByRole("button", { name: first, exact: true }).click();
      await scope.getByRole("button", { name: second, exact: true }).click();
      await expect(page.locator("#storageManagerStatus")).toContainText(
        "snapshot",
      );
    }
    expect(await stored(page)).toBe(action === "button" ? "[]" : null);

    await shut(page, false);
    await page.reload();
    await expect(page.locator(PANEL)).toContainText("No snapshots saved.");
    expect(await inDatabase(page)).toEqual([]);
  });
}

test("without IndexedDB snapshots stay in local storage and the panel says so", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined });
  });
  await page.goto("/aws.html");
  await seed(page, [A]);
  await page.reload();
  await expect(page.locator(PANEL)).toContainText("no snapshot database");
  await expect(rows(page)).toContainText("Alpha");
  expect(await stored(page)).toBe(JSON.stringify([A]));
});

for (const [label, action] of [
  ["the snapshot row", "row"],
  ["all app data", "all"],
]) {
  test(`clearing ${label} removes the snapshots in the database`, async ({
    page,
  }) => {
    await page.goto("/aws.html");
    await seed(page, [A]);
    await page.reload();
    await expect(rows(page)).toContainText("Alpha");

    const panel = page.locator("#storageManagerPanel");
    const scope =
      action === "row" ? panel.locator("tr", { hasText: KEY }) : panel;
    const first = action === "row" ? "Clear" : "Clear all app data";
    const second = action === "row" ? "Confirm clear" : "Confirm clear all";
    await scope.getByRole("button", { name: first, exact: true }).click();
    await scope.getByRole("button", { name: second, exact: true }).click();

    await expect(page.locator("#storageManagerStatus")).toContainText(
      "leared.",
    );
    await expect(page.locator(PANEL)).toContainText("No snapshots saved.");
    expect(await inDatabase(page)).toEqual([]);
  });
}
