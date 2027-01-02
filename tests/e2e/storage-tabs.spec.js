// Two tabs on the same stores, and what only a real browser can show: IndexedDB
// sizing, BroadcastChannel, the storage event, and a snapshot file over the old 4 MB.

const { expect } = require("@playwright/test");
const { test } = require("./helpers");

const PANEL = "#fleetSnapshotsPanel";
const DB_ROW = "cloudInstanceRecommenderFleetSnapshots";
const MANUAL_KEY = "cloudInstanceRecommenderManualVMs";

// Any tab's console errors fail the test; a CSP refusal is reported there.
let errors = [];
test.beforeEach(({ context }) => {
  errors = [];
  context.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  context.on("weberror", (e) => errors.push(String(e.error())));
});
test.afterEach(() => expect(errors).toEqual([]));

const save = (page, name) =>
  page.evaluate(async (n) => {
    const built = FleetSnapshots.build({
      name: n,
      rows: [{ "VM Name": "ü-vm", CPU: 4 }],
    });
    return (await FleetSnapshots.save(built.entry)).ok;
  }, name);

const fleetRow = (page) =>
  page.locator("#storageManagerPanel tr", { hasText: DB_ROW });

async function twoTabs(page, context) {
  await page.goto("/aws.html");
  const other = await context.newPage();
  await other.goto("/aws.html");
  await expect(other.locator(PANEL)).toContainText("No snapshots saved.");
  return other;
}

test("a save, a delete and a clear show in the other tab without a reload", async ({
  page,
  context,
}) => {
  const other = await twoTabs(page, context);
  await expect(fleetRow(other)).toContainText("empty");

  expect(await save(page, "Alpha")).toBe(true);
  await expect(other.locator(`${PANEL} li`)).toContainText("Alpha");
  await expect(fleetRow(other)).toContainText("1 in the database");

  await page.evaluate(async () => {
    const [entry] = (await FleetSnapshots.list()).entries;
    await FleetSnapshots.remove(entry.id);
  });
  await expect(other.locator(PANEL)).toContainText("No snapshots saved.");
  await expect(fleetRow(other)).toContainText("empty");

  await save(page, "Beta");
  await expect(other.locator(`${PANEL} li`)).toContainText("Beta");
  await page.reload();
  const storage = page.locator("#storageManagerPanel");
  await storage.getByRole("button", { name: "Clear all app data" }).click();
  await storage.getByRole("button", { name: "Confirm clear all" }).click();
  await expect(other.locator(PANEL)).toContainText("No snapshots saved.");
});

test("the panel's database figure is the entries' size as UTF-8 JSON", async ({
  page,
}) => {
  await page.goto("/aws.html");
  await save(page, "Alpha");
  await save(page, "Beta");
  const [usage, expected] = await page.evaluate(async () => [
    await FleetSnapshots.usage(),
    (await FleetSnapshots.list()).entries.reduce(
      (n, e) => n + new TextEncoder().encode(JSON.stringify(e)).length,
      0,
    ),
  ]);
  expect(usage).toEqual({ ok: true, count: 2, unread: 0, bytes: expected });
  await page.reload();
  await expect(fleetRow(page)).toContainText("2 in the database");
  await expect(fleetRow(page)).toContainText(`${expected} B`);
});

test("manual VMs added in two tabs are both kept, and a clear stays cleared", async ({
  page,
  context,
}) => {
  const other = await twoTabs(page, context);
  const add = async (tab, name) => {
    await tab.locator("#manual_0").fill(name);
    await tab.locator("#manual_1").fill("4");
    await tab.locator("#manual_2").fill("16");
    await tab.getByRole("button", { name: "Add VM" }).click();
  };
  const names = (tab) =>
    tab.evaluate(
      (k) =>
        JSON.parse(localStorage.getItem(k) || "[]").map((v) => v["VM Name"]),
      MANUAL_KEY,
    );
  for (const tab of [page, other]) {
    await tab.locator('[data-on-click="toggleManualEntry"]').click();
  }
  await other.locator("#manual_0").fill("half-typed");
  await add(page, "one");
  await expect(other.locator("#manualEntrySection")).toContainText("one");
  await expect(other.locator("#manual_0")).toHaveValue("half-typed");
  await add(other, "two");
  expect(await names(page)).toEqual(["one", "two"]);

  await page.reload();
  const storage = page.locator("#storageManagerPanel");
  await storage.getByRole("button", { name: "Clear all app data" }).click();
  await storage.getByRole("button", { name: "Confirm clear all" }).click();
  await expect(other.locator("#manualEntrySection")).toContainText(
    "No VMs added yet",
  );
  await add(other, "three");
  expect(await names(page)).toEqual(["three"]);
});

test("a snapshot file over the old 4 MB cap is imported", async ({ page }) => {
  await page.goto("/aws.html");
  const file = JSON.stringify({
    format: "cir-fleet-snapshot",
    v: 1,
    name: "Large",
    takenAt: "2026-10-01T00:00:00.000Z",
    rows: Array.from({ length: 3000 }, (_, i) => ({
      "VM Name": `vm-${i}`,
      Note: "x".repeat(3000),
    })),
  });
  expect(file.length).toBeGreaterThan(8 * 1048576);
  await page.setInputFiles("#fleetSnapshotImportFile", {
    name: "large.json",
    mimeType: "application/json",
    buffer: Buffer.from(file),
  });
  await expect(page.locator("#fleetSnapshotStatus")).toContainText(
    'Imported "Large".',
  );
  await expect(fleetRow(page)).toContainText("MB");
});
