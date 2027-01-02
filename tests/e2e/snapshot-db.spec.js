// End-to-end: the IndexedDB snapshot adapter (src/features/snapshot-db.js). The Node
// harness has no IndexedDB, so it is driven here in a real browser.

const { expect } = require("@playwright/test");
const { test } = require("./helpers");

async function loadAdapter(page) {
  await page.goto("/aws.html");
  await page.evaluate(() => {
    /** @type {any} */ (window).makeEntry = (name, id, extra) => ({
      ...FleetSnapshots.build({
        name,
        id,
        rows: [{ "VM Name": "web-01", vCPU: 4 }],
        providers: ["aws"],
        rules: [{ id: "r1" }],
      }).entry,
      ...extra,
    });
  });
}

const names = (page) =>
  page.evaluate(async () => {
    const listed = await SnapshotDB.list();
    return listed.ok ? listed.entries.map((e) => e.name) : listed.reason;
  });

test("entries round-trip unchanged, in save order, across a reload", async ({
  page,
}) => {
  await loadAdapter(page);
  const made = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    const first = w.makeEntry("Zed", "z9");
    const second = w.makeEntry("Alpha", "a1");
    const results = [
      await SnapshotDB.save(first),
      await SnapshotDB.save(second),
    ];
    return { first, second, results };
  });
  expect(made.results).toEqual([{ ok: true }, { ok: true }]);

  await loadAdapter(page);
  const read = await page.evaluate(async () => ({
    listed: await SnapshotDB.list(),
    one: await SnapshotDB.get("a1"),
    none: await SnapshotDB.get("nope"),
  }));
  expect(read.listed).toEqual({
    ok: true,
    entries: [made.first, made.second],
  });
  expect(read.one).toEqual({ ok: true, entry: made.second });
  expect(read.none).toMatchObject({ ok: false, reason: "missing" });
});

test("an entry changed after save was called is stored as it was", async ({
  page,
}) => {
  await loadAdapter(page);
  const stored = await page.evaluate(async () => {
    const entry = /** @type {any} */ (window).makeEntry("Base", "b");
    const saving = SnapshotDB.save(entry);
    entry.rows[0].vCPU = 99;
    await saving;
    return (await SnapshotDB.get("b")).entry.rows[0].vCPU;
  });
  expect(stored).toBe(4);
});

test("a taken name or id is refused and the first entry stays", async ({
  page,
}) => {
  await loadAdapter(page);
  const result = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    await SnapshotDB.save(w.makeEntry("Base", "one"));
    return {
      name: await SnapshotDB.save(w.makeEntry("Base", "two")),
      id: await SnapshotDB.save(w.makeEntry("Other", "one")),
      listed: await SnapshotDB.list(),
    };
  });
  expect(result.name).toMatchObject({ ok: false, reason: "duplicate" });
  expect(result.id).toMatchObject({ ok: false, reason: "duplicate-id" });
  expect(result.listed.entries.map((e) => [e.id, e.name])).toEqual([
    ["one", "Base"],
  ]);
});

test("saves of one name from two tabs at once store it once", async ({
  page,
  context,
}) => {
  await loadAdapter(page);
  const other = await context.newPage();
  await loadAdapter(other);
  const race = (tab, prefix) =>
    tab.evaluate(async (p) => {
      const w = /** @type {any} */ (window);
      const all = await Promise.all(
        [1, 2, 3, 4, 5].map((n) =>
          SnapshotDB.save(w.makeEntry("Base", `${p}${n}`)),
        ),
      );
      return all.filter((r) => r.ok).length;
    }, prefix);
  const [a, b] = await Promise.all([race(page, "a"), race(other, "b")]);
  expect(a + b).toBe(1);
  expect(await names(page)).toEqual(["Base"]);
});

test("an entry that is not the current shape is refused", async ({ page }) => {
  await loadAdapter(page);
  const reasons = await page.evaluate(async () => {
    const make = (extra) =>
      /** @type {any} */ (window).makeEntry("Base", "b", extra);
    const bad = {
      version: make({ v: 3 }),
      noId: make({ id: undefined }),
      noRows: make({ rows: undefined }),
      empty: make({ name: "" }),
      untrimmed: make({ name: " Base " }),
      long: make({ name: "x".repeat(61) }),
      uncloneable: make({ rows: [() => 1] }),
      nothing: null,
    };
    const out = {};
    for (const [key, entry] of Object.entries(bad)) {
      out[key] = (await SnapshotDB.save(entry)).reason;
    }
    return out;
  });
  expect(reasons).toEqual({
    version: "invalid",
    noId: "invalid",
    noRows: "invalid",
    empty: "invalid",
    untrimmed: "invalid",
    long: "invalid",
    uncloneable: "invalid",
    nothing: "invalid",
  });
  expect(await names(page)).toEqual([]);
});

test("remove takes one entry and leaves another version alone", async ({
  page,
}) => {
  await loadAdapter(page);
  const result = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    await SnapshotDB.save(w.makeEntry("Keep", "keep"));
    await SnapshotDB.save(w.makeEntry("Drop", "drop"));
    // Written straight to the store, as a newer build would.
    const db = await new Promise((resolve) => {
      const request = indexedDB.open(SnapshotDB.DB_NAME);
      request.onsuccess = () => resolve(request.result);
    });
    const count = () =>
      new Promise((resolve) => {
        const request = db
          .transaction(SnapshotDB.STORE)
          .objectStore(SnapshotDB.STORE)
          .count();
        request.onsuccess = () => resolve(request.result);
      });
    await new Promise((resolve) => {
      const tx = db.transaction(SnapshotDB.STORE, "readwrite");
      tx.objectStore(SnapshotDB.STORE).add({
        v: 3,
        id: "future",
        name: "Future",
        rows: [],
      });
      tx.oncomplete = resolve;
    });
    const removed = [
      await SnapshotDB.remove("drop"),
      await SnapshotDB.remove("future"),
      await SnapshotDB.remove(undefined),
    ];
    const listed = (await SnapshotDB.list()).entries.map((e) => e.name);
    const got = (await SnapshotDB.get("future")).reason;
    const records = await count();
    const sameName = await SnapshotDB.save(w.makeEntry("Future", "mine"));
    const cleared = await SnapshotDB.clear();
    const left = await count();
    db.close();
    return { removed, listed, got, records, sameName, cleared, left };
  });
  expect(result).toEqual({
    removed: [{ ok: true }, { ok: true }, { ok: true }],
    listed: ["Keep"],
    got: "missing",
    records: 2,
    sameName: { ok: true },
    cleared: { ok: true },
    left: 0,
  });
});

test("every call closes its connection", async ({ page }) => {
  await loadAdapter(page);
  const outcome = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    await SnapshotDB.save(w.makeEntry("Base", "b"));
    await SnapshotDB.save(w.makeEntry("Other", "b"));
    await SnapshotDB.list();
    return new Promise((resolve) => {
      const request = indexedDB.deleteDatabase(SnapshotDB.DB_NAME);
      request.onsuccess = () => resolve("deleted");
      request.onblocked = () => resolve("blocked");
    });
  });
  expect(outcome).toBe("deleted");
});

const everyCall = () =>
  Promise.all([
    SnapshotDB.list(),
    SnapshotDB.get("b"),
    SnapshotDB.save(/** @type {any} */ (window).makeEntry("Base", "b")),
    SnapshotDB.remove("b"),
    SnapshotDB.clear(),
  ]);

test("a missing or refusing IndexedDB is reported by every call", async ({
  page,
}) => {
  await loadAdapter(page);
  await page.evaluate(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("no", "SecurityError");
    };
  });
  const refused = await page.evaluate(everyCall);
  await page.evaluate(() => {
    Object.defineProperty(window, "indexedDB", { value: undefined });
  });
  const missing = await page.evaluate(everyCall);
  for (const result of [...refused, ...missing]) {
    expect(result).toMatchObject({ ok: false, reason: "unavailable" });
    expect(result).not.toHaveProperty("entries");
  }
});

test("a database from a newer build is reported and not touched", async ({
  page,
}) => {
  await loadAdapter(page);
  const result = await page.evaluate(async () => {
    await new Promise((resolve) => {
      const request = indexedDB.open(SnapshotDB.DB_NAME, 99);
      request.onupgradeneeded = () => request.result.createObjectStore("later");
      request.onsuccess = () => {
        request.result.close();
        resolve(undefined);
      };
    });
    const listed = await SnapshotDB.list();
    const databases = await indexedDB.databases();
    return {
      listed,
      version: databases.find((d) => d.name === SnapshotDB.DB_NAME)?.version,
    };
  });
  expect(result.listed).toMatchObject({ ok: false, reason: "newer-version" });
  expect(result.version).toBe(99);
});

test("an open that is blocked or never answers is reported", async ({
  page,
}) => {
  await page.clock.install();
  await loadAdapter(page);
  await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    // The storage panels open the database on load; queued behind them, these wait
    // them out so only this test's two requests are counted.
    await FleetSnapshots.list();
    await FleetSnapshots.usage();
    w.requests = [];
    IDBFactory.prototype.open = () => {
      const request = /** @type {any} */ ({});
      w.requests.push(request);
      return request;
    };
    w.blocked = SnapshotDB.list();
    w.requests[0].onblocked();
    w.silent = SnapshotDB.list();
  });
  await page.clock.fastForward(11000);
  const result = await page.evaluate(async () => {
    const w = /** @type {any} */ (window);
    const answers = [await w.blocked, await w.silent];
    // Each request succeeds late; the unused connection has to be closed.
    let closed = 0;
    for (const request of w.requests) {
      request.result = { close: () => closed++ };
      request.onsuccess();
    }
    return { answers, closed };
  });
  expect(result.answers[0]).toMatchObject({ ok: false, reason: "blocked" });
  expect(result.answers[1]).toMatchObject({
    ok: false,
    reason: "unavailable",
    detail: "TimeoutError",
  });
  expect(result.closed).toBe(2);
});

test("a save that does not commit is not reported as saved", async ({
  page,
}) => {
  await loadAdapter(page);
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      request.addEventListener("success", () => this.transaction.abort());
      return request;
    };
  });
  const result = await page.evaluate(() =>
    SnapshotDB.save(/** @type {any} */ (window).makeEntry("Base", "b")),
  );
  expect(result).toMatchObject({ ok: false, reason: "failed" });
  expect(await names(page)).toEqual([]);
});

test("a quota error raised by the write itself is reported as quota", async ({
  page,
}) => {
  await loadAdapter(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.add = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  const result = await page.evaluate(() =>
    SnapshotDB.save(/** @type {any} */ (window).makeEntry("Base", "b")),
  );
  expect(result).toMatchObject({ ok: false, reason: "quota" });
});

test("a full origin refuses the save and keeps what was there", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "the quota override is a CDP call");
  await loadAdapter(page);
  // Set before the database exists: Chromium does not apply it to one already in use.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Storage.overrideQuotaForOrigin", {
    origin: new URL(page.url()).origin,
    quotaSize: 1048576,
  });
  await page.evaluate(() =>
    SnapshotDB.save(/** @type {any} */ (window).makeEntry("Small", "s")),
  );
  const result = await page.evaluate(() => {
    // Random text, so compression cannot shrink it under any quota.
    const bytes = new Uint8Array(65536);
    const notes = Array.from({ length: 64 }, () =>
      String.fromCharCode(...crypto.getRandomValues(bytes)),
    );
    return SnapshotDB.save(
      /** @type {any} */ (window).makeEntry("Big", "big", {
        rows: notes.map((n) => ({ Notes: n })),
      }),
    );
  });
  expect(result).toMatchObject({ ok: false, reason: "quota" });
  expect(await names(page)).toEqual(["Small"]);
});
