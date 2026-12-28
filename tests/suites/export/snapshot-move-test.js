// Where fleet snapshots live (src/features/fleet-snapshots.js) and how the panel
// drives it. The store is a fake that keeps SnapshotDB's refusals and can fail at
// each step, because the hazard is losing a snapshot: the localStorage key may only
// go once every entry has been read back identical. The real adapter is driven in a
// browser by tests/e2e/snapshot-db.spec.js and snapshot-move.spec.js.
const {
  buildEngineContext,
  makeChecker,
  fakeLocalStorage,
  settles,
} = require("../harness");

const { check, state } = makeChecker();

const FAKE_DB = `
var fake = {
  records: [], fail: {}, calls: [], mangle: null, after: {}, slow: false,
  gate: async function (op) {
    fake.calls.push(op);
    for (let i = 0; i < (fake.slow ? 20 : 1); i++) await null;
    const f = fake.fail[op];
    return typeof f === "function" ? f() : f;
  },
};
var copy = (v) => JSON.parse(JSON.stringify(v));
var no = (reason) => ({ ok: false, reason: reason });
var SnapshotDB = {
  async list() {
    const why = await fake.gate("list");
    if (why) return no(why);
    return { ok: true, entries: copy(fake.records.filter(FleetSnapshots.isCurrent)) };
  },
  async get(id) {
    const why = await fake.gate("get");
    if (why) return no(why);
    const found = fake.records.find((r) => r.id === id);
    return found && FleetSnapshots.isCurrent(found)
      ? { ok: true, entry: copy(found) }
      : no("missing");
  },
  async save(entry) {
    const stored = copy(entry);
    const why = await fake.gate("save");
    if (why) return no(why);
    if (!FleetSnapshots.isCurrent(stored) ||
        FleetSnapshots.normaliseName(stored.name).name !== stored.name)
      return no("invalid");
    if (fake.records.some((r) => FleetSnapshots.isCurrent(r) && r.name === stored.name))
      return no("duplicate");
    if (fake.records.some((r) => r.id === stored.id)) return no("duplicate-id");
    if (fake.mangle) fake.mangle(stored);
    fake.records.push(stored);
    if (fake.after.save) fake.after.save();
    return { ok: true };
  },
  async usage() {
    const why = await fake.gate("usage");
    if (why) return no(why);
    const count = fake.records.filter(FleetSnapshots.isCurrent).length;
    return { ok: true, count: count, unread: fake.records.length - count,
      bytes: fake.records.length ? JSON.stringify(fake.records).length : 0 };
  },
  async remove(id) {
    const why = await fake.gate("remove");
    if (why) return no(why);
    fake.records = fake.records.filter((r) => r.id !== id);
    return { ok: true };
  },
  async clear() {
    const why = await fake.gate("clear");
    if (why) return no(why);
    fake.records = [];
    return { ok: true };
  },
};`;

/** @param {{ database?: boolean, locks?: boolean }} [options] */
function setup({ database = true, locks = true } = {}) {
  const { ctx, load, run } = buildEngineContext({
    scripts: [
      "src/shared/storage-keys.js",
      "src/shared/storage-manager.js",
      "src/core/engine/resource-type.js",
      "src/shared/app-core.js",
      "src/core/rules/rule-engine.js",
      "src/core/rules/sizing-policy.js",
      "src/features/scenario-compare.js",
      "src/features/fleet-snapshots.js",
    ],
    label: "snapshot-move",
  });
  const store = fakeLocalStorage();
  ctx.localStorage = store;
  const requested = [];
  if (database) {
    ctx.indexedDB = {};
    run(FAKE_DB);
  }
  if (locks) {
    ctx.navigator = {
      locks: {
        request: (name, work) => {
          requested.push(name);
          return work();
        },
      },
    };
  }
  const els = {};
  for (const id of [
    "storageManagerPanel",
    "storageManagerStatus",
    "fleetSnapshotsPanel",
    "fleetSnapshotName",
  ]) {
    els[id] = { id, innerHTML: "", textContent: "", value: "" };
  }
  ctx.document = {
    addEventListener() {},
    getElementById: (id) => els[id] || null,
  };
  ctx.loadManualVMs = () => {};
  ctx.freshUsageStatistics = () => ({});
  load("src/ui/storage-manager-ui.js");
  const KEY = run("STORAGE_KEYS.fleetSnapshots");
  const t = {
    ctx,
    run,
    store,
    els,
    requested,
    KEY,
    put: (value) =>
      store.setItem(
        KEY,
        typeof value === "string" ? value : JSON.stringify(value),
      ),
    raw: () => store.getItem(KEY),
    db: () => (database ? JSON.parse(run("JSON.stringify(fake.records)")) : []),
    seed: (records) => {
      ctx.__seed = JSON.stringify(records);
      run("fake.records = JSON.parse(__seed)");
    },
    list: () => run("FleetSnapshots.list()"),
    names: async () => (await t.list()).entries.map((e) => e.name),
    panel: () => els.fleetSnapshotsPanel.innerHTML,
    render: () => run("renderFleetSnapshotsPanel()"),
  };
  return t;
}

const entry = (id, name, extra) => ({
  v: 1,
  id,
  name,
  takenAt: "2026-10-01T00:00:00.000Z",
  providers: ["aws"],
  rules: [{ id: "r1" }],
  rows: [{ "VM Name": `${id}-vm`, CPU: 4 }],
  ...extra,
});
const A = entry("a", "Alpha");
const B = entry("b", "Beta", { sizingPolicy: null });
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

const click = (selector, id, ref) => ({
  target: {
    closest: (sel) =>
      sel === selector
        ? {
            getAttribute: (n) =>
              n === "data-snapshot-ref" ? (ref ?? null) : id,
          }
        : null,
  },
});
const submit = () => ({
  preventDefault() {},
  target: { matches: (sel) => sel === "#fleetSnapshotForm" },
});
const clearClick = (action, id) => ({
  target: {
    closest: (sel) =>
      sel === "[data-storage-action]"
        ? {
            getAttribute: (n) => (n === "data-storage-action" ? action : id),
          }
        : null,
  },
});
async function clearTwice(t, action, id) {
  await t.run("handleStoragePanelClick")(clearClick(action, id));
  await t.run("handleStoragePanelClick")(clearClick(action, id));
}

// Failing until the end is reached: an await that never settles must not pass.
process.exitCode = 1;
settles(async () => {
  console.log("[the move]");
  {
    const t = setup();
    t.put([A, B]);
    const held = await t.list();
    check(
      "every entry is copied unchanged, in order, and then the key is removed",
      same(t.db(), [A, B]) && t.raw() === null,
      JSON.stringify({ db: t.db(), raw: t.raw() }),
    );
    check(
      "the moved entries are listed once each, from the database",
      held.ok && held.store === "database" && same(held.entries, [A, B]),
      JSON.stringify(held),
    );
  }

  /** @param {string} label @param {{ value: any, arrange?: (t: any) => void, listed?: string[], stored?: (t: any) => boolean }} options */
  const keeps = async (label, { value, arrange, listed, stored }) => {
    const t = setup();
    t.put(value);
    if (arrange) arrange(t);
    const before = t.raw();
    const held = await t.list();
    check(
      `the key stays byte for byte when ${label}`,
      t.raw() === before,
      String(t.raw()),
    );
    if (listed) {
      const names = held.entries.map((e) => e.name);
      check(
        `and the list is right when ${label}`,
        same(names, listed),
        JSON.stringify(names),
      );
    }
    if (stored) check(`and the database is right when ${label}`, stored(t));
    return { t, held };
  };

  await keeps("the stored copy reads back different", {
    value: [A],
    arrange: (t) => t.run("fake.mangle = (e) => { e.rows[0].CPU = 8; }"),
  });
  await keeps("the stored copy has lost a field", {
    value: [B],
    arrange: (t) => t.run("fake.mangle = (e) => { delete e.sizingPolicy; }"),
  });
  await keeps("the database has no room for the second entry", {
    value: [A, B],
    arrange: (t) =>
      t.run("fake.fail.save = () => fake.records.length ? 'quota' : undefined"),
    listed: ["Alpha", "Beta"],
  });
  await keeps("the read back fails", {
    value: [A],
    arrange: (t) => {
      t.run("fake.fail.get = () => fake.records.length ? 'failed' : undefined");
    },
    listed: ["Alpha"],
  });
  await keeps("the database cannot be asked whether it has the entry", {
    value: [A],
    arrange: (t) => t.run("fake.fail.get = 'failed'"),
    listed: ["Alpha"],
    stored: (t) => t.db().length === 0,
  });
  {
    const t = setup();
    t.put([A, B]);
    t.run(
      "globalThis.__gets = 0; fake.fail.get = () => (__gets++, 'unavailable')",
    );
    await t.list();
    check(
      "a database that stops answering is asked once, not once per entry",
      t.run("__gets") === 1 && same(JSON.parse(t.raw()), [A, B]),
      String(t.run("__gets")),
    );
  }
  await keeps("the text is not JSON", { value: "{broken", listed: [] });
  await keeps("the text is not a list", { value: '{"v":1}', listed: [] });
  await keeps("an entry is from another version", {
    value: [A, { ...B, v: 3 }],
    listed: ["Alpha"],
    stored: (t) => same(t.db(), [A]),
  });
  await keeps("an element is junk", { value: [A, "junk"], listed: ["Alpha"] });
  await keeps("a name was altered by hand", {
    value: [{ ...A, name: " Alpha " }, B],
    listed: ["Beta", " Alpha "],
  });
  await keeps("another entry already has the name", {
    value: [A],
    arrange: (t) => t.seed([entry("z", "Alpha")]),
    listed: ["Alpha", "Alpha"],
    stored: (t) => same(t.db(), [entry("z", "Alpha")]),
  });
  await keeps("a different entry already has the id", {
    value: [A],
    arrange: (t) => t.seed([entry("a", "Other")]),
    listed: ["Other", "Alpha"],
    stored: (t) => same(t.db(), [entry("a", "Other")]),
  });
  await keeps("another tab writes during the move", {
    value: [A],
    arrange: (t) => {
      t.ctx.__write = () => t.put([A, B]);
      t.run("fake.after.save = () => { fake.after.save = null; __write(); }");
      // The baseline is what the other tab left, not what the move first read.
      t.raw = () => JSON.stringify([A, B]);
    },
  });
  {
    const t = setup();
    t.put([A]);
    t.ctx.__write = () => t.put([A, B]);
    t.run("fake.after.save = () => { fake.after.save = null; __write(); }");
    await t.list();
    check(
      "the other tab's snapshot survives the move it interrupted",
      t.raw() !== null && JSON.parse(t.raw()).length === 2,
      String(t.raw()),
    );
    await t.list();
    check(
      "and the next list moves it and removes the key",
      same(t.db(), [A, B]) && t.raw() === null,
      JSON.stringify(t.db()),
    );
  }
  {
    const t = setup();
    t.seed([A]);
    t.put([A, B]);
    await t.list();
    check(
      "an interrupted move treats an identical entry as done and finishes",
      same(t.db(), [A, B]) && t.raw() === null,
      JSON.stringify({ db: t.db(), raw: t.raw() }),
    );
  }
  {
    // A database that hands back the same data with its fields in another order.
    const t = setup();
    const { v, id, ...rest } = A;
    t.seed([{ ...rest, id, v }]);
    t.put([A]);
    await t.list();
    check("field order does not make a copy look different", t.raw() === null);
  }

  console.log("[save]");
  {
    const t = setup();
    const saved = await t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    check(
      "a save goes to the database, not the key",
      saved.ok && same(t.db(), [A]) && t.raw() === null,
      JSON.stringify(saved),
    );
  }
  {
    const t = setup();
    t.put([{ ...A, name: " Alpha " }]);
    t.run("fake.fail.save = 'invalid'");
    const dup = await t.run(
      `FleetSnapshots.save(${JSON.stringify(entry("n", " Alpha "))})`,
    );
    check(
      "a name held only by an entry still in the key is refused",
      dup.reason === "duplicate",
      JSON.stringify(dup),
    );
  }
  {
    const t = setup();
    t.run("fake.fail.list = 'unavailable'");
    const saved = await t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    check(
      "when the database cannot be opened, a save goes to the key and says so",
      saved.ok && saved.fallback && same(JSON.parse(t.raw()), [A]),
      JSON.stringify(saved),
    );
    t.run("fake.fail.list = undefined");
    await t.list();
    check(
      "and the next list moves it across",
      same(t.db(), [A]) && t.raw() === null,
    );
  }
  for (const [op, reason] of [
    ["list", "newer-version"],
    ["list", "failed"],
    ["save", "quota"],
  ]) {
    const t = setup();
    t.run(`fake.fail.${op} = '${reason}'`);
    const saved = await t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    check(
      `a ${reason} refusal is reported and nothing is written to the key`,
      !saved.ok && saved.reason === reason && t.raw() === null,
      JSON.stringify(saved),
    );
  }

  {
    const t = setup({ database: false });
    t.put("{broken");
    const saved = await t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    check(
      "a save never writes over text it cannot read",
      saved.reason === "unreadable" && t.raw() === "{broken",
      JSON.stringify(saved),
    );
    t.put([A, { id: "old", name: "No version", rows: [] }, "junk"]);
    await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete takes only its own element out of the key",
      same(JSON.parse(t.raw()), [
        { id: "old", name: "No version", rows: [] },
        "junk",
      ]),
      String(t.raw()),
    );
  }

  console.log("[remove]");
  {
    const t = setup();
    // A third element the move cannot take keeps the whole key in place.
    t.put([A, B, "junk"]);
    await t.list();
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete during an unfinished move is not undone by the next list",
      removed.ok && same(await t.names(), ["Beta"]) && same(t.db(), [B]),
      JSON.stringify(await t.names()),
    );
  }
  {
    const t = setup();
    t.seed([entry("a", "Other")]);
    t.put([A]);
    await t.run('FleetSnapshots.remove("a")');
    check(
      "one delete removes one of two different entries that share an id",
      t.raw() !== null && JSON.parse(t.raw()).length === 1,
      String(t.raw()),
    );
  }
  {
    const t = setup();
    t.seed([A]);
    t.run("fake.fail.remove = 'failed'");
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete the database refuses is reported and the entry remains",
      !removed.ok && same(t.db(), [A]),
      JSON.stringify(removed),
    );
    t.run("fake.fail.remove = undefined; fake.fail.get = 'unavailable'");
    const blind = await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete with the database unreachable does not claim success",
      !blind.ok && same(t.db(), [A]),
      JSON.stringify(blind),
    );
  }
  {
    const t = setup();
    t.put([A, B]);
    t.run("fake.slow = true");
    const listing = t.list();
    const removing = t.run('FleetSnapshots.remove("a")');
    await Promise.all([listing, removing]);
    check(
      "a delete made while the move runs stays deleted",
      same(await t.names(), ["Beta"]) && same(t.db(), [B]),
      JSON.stringify(t.db()),
    );
    check(
      "each operation takes the cross-tab lock",
      t.requested.length >= 3 &&
        t.requested.every((n) => n === "cir-fleet-snapshots"),
      JSON.stringify(t.requested),
    );
  }
  {
    const t = setup();
    t.run("fake.fail.get = 'failed'");
    t.seed([A]);
    t.put([A]);
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete that cannot see the database copy keeps both and says it failed",
      !removed.ok && same(t.db(), [A]) && same(JSON.parse(t.raw()), [A]),
      JSON.stringify([removed, t.raw()]),
    );
  }
  for (const reason of ["newer-version", "failed"]) {
    const t = setup();
    t.run(`fake.fail.get = '${reason}'`);
    t.put([A]);
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      `a ${reason} database does not make a snapshot look local-only`,
      !removed.ok && removed.reason === reason && t.raw() !== null,
      JSON.stringify(removed),
    );
  }

  console.log("[deleting while the database will not open]");
  const down = (t, reason = "unavailable") =>
    t.run(
      `["list", "get", "save", "remove", "clear"].forEach((op) => { fake.fail[op] = '${reason}'; })`,
    );
  const up = (t) => t.run("fake.fail = {}");
  const RECORD = "cloudInstanceRecommenderSnapshotDeletes";
  const record = (t) => t.store.getItem(RECORD);
  const removeOf = (t, e) =>
    t.run(
      `FleetSnapshots.remove("${e.id}", FleetSnapshots.refOf(${JSON.stringify(e)}))`,
    );
  for (const reason of ["unavailable", "blocked", "quota"]) {
    const t = setup();
    t.put([A, B]);
    down(t, reason);
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      `a ${reason} database does not stop a local snapshot being deleted`,
      removed.ok && same(JSON.parse(t.raw()), [B]) && record(t) !== null,
      JSON.stringify([removed, t.raw(), record(t)]),
    );
  }
  for (const copyInDatabase of [true, false]) {
    const label = copyInDatabase ? "with" : "without";
    const t = setup();
    t.seed(copyInDatabase ? [A, B] : [B]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    up(t);
    const names = await t.names();
    check(
      `the database recovers ${label} a copy: the snapshot stays deleted`,
      same(names, ["Beta"]) && same(t.db(), [B]) && t.raw() === null,
      JSON.stringify([names, t.db(), t.raw()]),
    );
    check(
      `and the record is gone once it is ${label} a copy no longer needed`,
      record(t) === null,
      String(record(t)),
    );
  }
  {
    const t = setup();
    t.seed([A, B]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    up(t);
    // Another tab damages the record while the database is being read.
    t.run(
      `const realGet = SnapshotDB.get;
      SnapshotDB.get = async (id) => {
        localStorage.setItem("${RECORD}", "{damaged");
        return realGet.call(SnapshotDB, id);
      };`,
    );
    await t.names();
    check(
      "a record that turns unreadable during a delete is not written over",
      record(t) === "{damaged",
      String(record(t)),
    );
  }
  {
    // The content under the id differs: it is another snapshot.
    const Other = entry("a", "Other");
    const t = setup();
    t.seed([Other]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    up(t);
    check(
      "recovery never removes a different snapshot under the same id",
      same(await t.names(), ["Other"]) &&
        same(t.db(), [Other]) &&
        record(t) === null,
      JSON.stringify([t.db(), record(t)]),
    );
  }
  {
    const Other = entry("a", "Other");
    const t = setup();
    t.put([Other, A]);
    down(t);
    await removeOf(t, A);
    check(
      "one press removes one of two local entries sharing an id",
      same(JSON.parse(t.raw()), [Other]),
      t.raw(),
    );
    await t.run('FleetSnapshots.remove("a")');
    check(
      "and a press naming only the id removes the other",
      t.raw() === "[]" && JSON.parse(record(t)).deleted.length === 2,
      String(record(t)),
    );
  }
  {
    const t = setup();
    t.put([A, B]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    const again = await t.run('FleetSnapshots.remove("a")');
    check(
      "a second tab deleting the same row is told it is deleted",
      again.ok && same(JSON.parse(t.raw()), [B]),
      JSON.stringify(again),
    );
    const unknown = await t.run('FleetSnapshots.remove("zz")');
    check(
      "a snapshot neither held locally nor recorded is not claimed deleted",
      !unknown.ok,
      JSON.stringify(unknown),
    );
  }
  {
    // A tab whose database works, or an old tab writing the copy back.
    const t = setup();
    t.seed([A]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    t.put([A, B]);
    check(
      "a copy written back is not listed while the database is shut",
      same(await t.names(), ["Beta"]),
      JSON.stringify(await t.names()),
    );
    up(t);
    check(
      "and is removed, not moved, when it opens",
      same(await t.names(), ["Beta"]) && same(t.db(), [B]) && t.raw() === null,
      JSON.stringify([t.db(), t.raw()]),
    );
  }
  {
    // The new snapshot reuses the deleted one's name before the database is back.
    const t = setup();
    t.seed([A]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    const C = entry("c", "Alpha");
    await t.run(`FleetSnapshots.save(${JSON.stringify(C)})`);
    up(t);
    await t.list();
    check(
      "the deletion is applied before the move, so a reused name moves across",
      same(t.db(), [C]) && t.raw() === null,
      JSON.stringify([t.db(), t.raw()]),
    );
  }
  {
    const t = setup();
    t.seed([A]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    up(t);
    t.run("fake.fail.remove = 'failed'");
    check(
      "a deletion that cannot be applied yet keeps the snapshot off the list",
      same(await t.names(), []) && record(t) !== null,
      JSON.stringify([await t.names(), record(t)]),
    );
    t.run("fake.fail.remove = undefined");
    await t.list();
    check(
      "and is applied on a later list",
      t.db().length === 0 && record(t) === null,
      JSON.stringify([t.db(), record(t)]),
    );
  }
  {
    const Other = entry("a", "Other");
    const t = setup();
    t.seed([A]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    up(t);
    t.run("fake.fail.remove = 'failed'");
    t.put([Other]);
    await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete takes the listed entry, not a hidden deleted one under its id",
      t.raw() === "[]" || t.raw() === null,
      JSON.stringify([t.db(), t.raw()]),
    );
  }
  {
    const t = setup({ locks: false });
    t.seed([A]);
    t.put([A]);
    down(t);
    await t.run('FleetSnapshots.remove("a")');
    up(t);
    await t.list();
    check(
      "without Web Locks the deletion is still applied",
      t.db().length === 0 && record(t) === null,
      JSON.stringify([t.db(), record(t)]),
    );
  }
  for (const [label, text] of [
    ["damaged", "{broken"],
    ["from a newer version", '{"v":2,"deleted":[]}'],
    ["not a list", '{"v":1,"deleted":{}}'],
  ]) {
    const t = setup();
    t.put([A]);
    t.store.setItem(RECORD, text);
    down(t);
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      `a record that is ${label} is not written over, and nothing is deleted`,
      !removed.ok && same(JSON.parse(t.raw()), [A]) && record(t) === text,
      JSON.stringify([removed, t.raw(), record(t)]),
    );
  }
  {
    const t = setup();
    t.put([A]);
    const set = t.store.setItem.bind(t.store);
    t.store.setItem = (key, value) => {
      if (key === RECORD) throw new Error("blocked");
      set(key, value);
    };
    down(t);
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "a deletion that cannot be recorded leaves the snapshot in place",
      !removed.ok && same(JSON.parse(t.raw() || "[]"), [A]),
      JSON.stringify([removed, t.raw()]),
    );
  }
  {
    // A full store takes the record only once the snapshot has left it.
    const t = setup();
    t.put([A, B]);
    const set = t.store.setItem.bind(t.store);
    const room = t.raw().length;
    t.store.setItem = (key, value) => {
      const held = key === RECORD ? (t.raw() || "").length : 0;
      if (held + value.length > room) {
        throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
      }
      set(key, value);
    };
    down(t);
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "a full store still lets a snapshot be deleted",
      removed.ok && same(JSON.parse(t.raw()), [B]) && record(t) !== null,
      JSON.stringify([removed, t.raw()]),
    );
  }
  {
    const t = setup();
    t.put([A]);
    down(t);
    t.ctx.localStorage = {
      getItem() {
        throw new Error("blocked");
      },
    };
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "storage that cannot be read is not claimed deleted",
      !removed.ok,
      JSON.stringify(removed),
    );
  }
  {
    const t = setup();
    t.put([A]);
    down(t);
    await t.render();
    const press = () =>
      t.run("handleFleetSnapshotDelete")(click("[data-snapshot-delete]", "a"));
    await press();
    await press();
    check(
      "the panel reports the deletion",
      t.panel().includes("Snapshot deleted.") && !t.panel().includes("Alpha"),
      t.panel().slice(-500),
    );
    t.run("renderStorageManagerPanel()");
    check(
      "the storage panel lists the record and what clearing it does",
      t.els.storageManagerPanel.innerHTML.includes(RECORD) &&
        t.els.storageManagerPanel.innerHTML.includes(
          "can bring deleted snapshots back",
        ),
    );
  }

  console.log("[clearing while the database will not open]");
  {
    const t = setup();
    t.seed([A, B]);
    t.put([A, "junk"]);
    down(t);
    await clearTwice(t, "clear", "fleetSnapshots");
    check(
      "clearing the row removes the local copies and says the database kept its own",
      t.raw() === null &&
        t.els.storageManagerStatus.textContent.includes("could not be opened"),
      JSON.stringify([t.raw(), t.els.storageManagerStatus.textContent]),
    );
    up(t);
    check(
      "recovery removes only what was cleared",
      same(await t.names(), ["Beta"]) && same(t.db(), [B]),
      JSON.stringify(t.db()),
    );
  }
  {
    const t = setup();
    t.seed([A]);
    t.put([A]);
    t.store.setItem(t.run("STORAGE_KEYS.theme"), "dark");
    down(t);
    await clearTwice(t, "clear-all", null);
    check(
      "clear all keeps the record of deletions, and says so",
      t.raw() === null &&
        t.store.getItem(t.run("STORAGE_KEYS.theme")) === null &&
        record(t) !== null &&
        t.els.storageManagerStatus.textContent.includes("stay deleted"),
      JSON.stringify([record(t), t.els.storageManagerStatus.textContent]),
    );
    up(t);
    await t.list();
    check(
      "so the cleared snapshot does not return",
      t.db().length === 0 && record(t) === null,
      JSON.stringify(t.db()),
    );
  }
  for (const [label, action, id] of [
    ["the snapshot row", "clear", "fleetSnapshots"],
    ["everything", "clear-all", null],
  ]) {
    const t = setup();
    // Damaged, so no later list can tidy it away: only the clear does.
    t.store.setItem(RECORD, "{broken");
    await clearTwice(t, action, id);
    check(
      `a clear of ${label} that empties the database drops the record too`,
      record(t) === null,
      String(record(t)),
    );
  }
  {
    const t = setup();
    t.put([A]);
    t.store.setItem(RECORD, "{broken");
    down(t);
    await clearTwice(t, "clear", "fleetSnapshots");
    check(
      "a row clear that cannot be recorded removes nothing",
      same(JSON.parse(t.raw() || "[]"), [A]) &&
        t.els.storageManagerStatus.textContent.includes(
          "No snapshot was removed",
        ),
      JSON.stringify([t.raw(), t.els.storageManagerStatus.textContent]),
    );
  }

  console.log("[without Web Locks]");
  {
    const t = setup({ locks: false });
    t.put([A, B]);
    const held = await t.list();
    await t.render();
    check(
      "nothing is moved, and both are listed from local storage",
      t.db().length === 0 &&
        same(JSON.parse(t.raw()), [A, B]) &&
        same(held.entries, [A, B]) &&
        t.panel().includes("cannot coordinate tabs"),
      JSON.stringify([t.db(), held]),
    );
    const removed = await t.run('FleetSnapshots.remove("a")');
    check(
      "a delete takes the local copy and nothing brings it back",
      removed.ok && same(await t.names(), ["Beta"]) && t.db().length === 0,
      JSON.stringify([removed, t.db()]),
    );
    const C = entry("c", "Gamma");
    const saved = await t.run(`FleetSnapshots.save(${JSON.stringify(C)})`);
    check(
      "a new save still goes to the database",
      saved.ok && same(t.db(), [C]) && same(JSON.parse(t.raw()), [B]),
      JSON.stringify([saved, t.db(), t.raw()]),
    );
  }

  console.log("[two entries under one id]");
  {
    const t = setup();
    const Other = entry("a", "Other");
    t.seed([Other]);
    t.put([A]);
    await t.render();
    const refs = [
      ...t
        .panel()
        .matchAll(/data-snapshot-delete="a" data-snapshot-ref="([^"]+)"/g),
    ].map((m) => m[1]);
    check(
      "each row carries its own reference",
      refs.length === 2 && refs[0] !== refs[1],
      JSON.stringify(refs),
    );
    const [otherRef, alphaRef] = refs;
    for (const [name, ref] of [
      ["Other", otherRef],
      ["Alpha", alphaRef],
    ]) {
      const made = await t.run(`FleetSnapshots.exportEntry("a", "${ref}")`);
      check(
        `exporting ${name}'s row exports ${name}`,
        made.ok && JSON.parse(made.text).name === name,
        JSON.stringify(made).slice(0, 200),
      );
    }
    const press = () =>
      t.run("handleFleetSnapshotDelete")(
        click("[data-snapshot-delete]", "a", alphaRef),
      );
    await press();
    check(
      "arming one row does not arm the other",
      t.panel().split("Confirm delete").length === 2,
      t.panel().slice(-900),
    );
    await press();
    check(
      "deleting the local row removes it and leaves the database's",
      same(t.db(), [Other]) && t.raw() === null,
      JSON.stringify([t.db(), t.raw()]),
    );
    t.put([A]);
    const removed = await t.run(`FleetSnapshots.remove("a", "${otherRef}")`);
    check(
      "deleting the database row leaves the local one",
      removed.ok && t.db().length === 0 && same(JSON.parse(t.raw()), [A]),
      JSON.stringify([t.db(), t.raw()]),
    );
    const again = await t.run(`FleetSnapshots.remove("a", "${otherRef}")`);
    check(
      "a delete of an entry already gone removes no other",
      again.ok && same(JSON.parse(t.raw()), [A]),
      JSON.stringify([again, t.raw()]),
    );
  }
  {
    // The same id and name, different content: only the content tells them apart.
    const t = setup();
    const changed = { ...A, rows: [{ "VM Name": "a-vm", CPU: 8 }] };
    t.seed([changed]);
    t.put([A]);
    await t.run(
      `FleetSnapshots.remove("a", FleetSnapshots.refOf(${JSON.stringify(A)}))`,
    );
    check(
      "a row differing only in content is deleted as itself",
      same(t.db(), [changed]) && t.raw() === "[]",
      JSON.stringify([t.db(), t.raw()]),
    );
    const { v, ...rest } = A;
    check(
      "the reference ignores field order",
      t.run(`FleetSnapshots.refOf(${JSON.stringify({ ...rest, v })})`) ===
        t.run(`FleetSnapshots.refOf(${JSON.stringify(A)})`),
    );
  }
  {
    const t = setup({ database: false });
    const Other = entry("a", "Other");
    t.put([Other, A]);
    await t.run(
      `FleetSnapshots.remove("a", FleetSnapshots.refOf(${JSON.stringify(A)}))`,
    );
    check(
      "without a database too, only the named row goes",
      same(JSON.parse(t.raw()), [Other]),
      t.raw(),
    );
  }

  console.log("[a key that cannot be read beside a database that can]");
  {
    const t = setup();
    t.seed([A]);
    t.ctx.localStorage = {
      getItem() {
        throw new Error("blocked");
      },
    };
    const held = await t.list();
    await t.render();
    check(
      "the list is partial: the database entries and a failure",
      held.ok === false && same(held.entries, [A]),
      JSON.stringify(held),
    );
    check(
      "and the panel says local storage was not read",
      t.panel().includes("Alpha") &&
        t.panel().includes("Local storage could not be read"),
      t.panel().slice(-600),
    );
    t.seed([]);
    await t.render();
    check(
      "an empty database then does not mean no snapshots",
      !t.panel().includes("No snapshots saved"),
      t.panel().slice(-600),
    );
    const saved = await t.run(`FleetSnapshots.save(${JSON.stringify(B)})`);
    check(
      "a save still reaches the database",
      saved.ok && same(t.db(), [B]),
      JSON.stringify(saved),
    );
    const removed = await t.run(`FleetSnapshots.remove("${B.id}")`);
    check(
      "a delete is refused while the key may hold a copy",
      removed.ok === false && same(t.db(), [B]),
      JSON.stringify(removed),
    );
    const written = [];
    t.ctx.localStorage.setItem = (key, value) => written.push(value);
    t.run("fake.fail.list = 'unavailable'; fake.fail.save = 'unavailable'");
    const local = await t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    check(
      "and the key is not written over without being read",
      local.ok === false && written.length === 0,
      JSON.stringify([local, written.length]),
    );
  }

  console.log("[a database that fails, or is not there]");
  for (const reason of ["unavailable", "newer-version", "failed"]) {
    const t = setup();
    t.run(`fake.fail.list = '${reason}'`);
    const held = await t.list();
    await t.render();
    check(
      `a list that fails as ${reason} is shown as storage unavailable, never as empty`,
      held.ok === false &&
        t.panel().includes("Storage unavailable") &&
        !t.panel().includes("No snapshots saved"),
      t.panel().slice(-500),
    );
  }
  {
    const t = setup();
    t.put([A]);
    t.run("fake.fail.list = 'unavailable'");
    await t.render();
    check(
      "a failed list still shows what the key holds, and does not move it",
      t.panel().includes("Alpha") &&
        t.panel().includes("Storage unavailable. The snapshot database") &&
        t.raw() !== null,
      t.panel().slice(-500),
    );
    const made = await t.run('FleetSnapshots.exportEntry("zz")');
    check(
      "an entry not found in a failed list is unavailable, not missing",
      made.reason === "unavailable",
      JSON.stringify(made),
    );
  }
  {
    const t = setup();
    t.run("SnapshotDB.list = async () => { throw new Error('boom'); }");
    const held = await t.list();
    check(
      "a list that throws resolves to a failure",
      held.ok === false && held.entries.length === 0,
      JSON.stringify(held),
    );
  }
  {
    const t = setup({ database: false });
    await t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    await t.render();
    check(
      "without a database the key is used, and the panel says so",
      same(JSON.parse(t.raw()), [A]) &&
        t.panel().includes("no snapshot database") &&
        t.panel().includes("Alpha"),
      t.panel().slice(-500),
    );
    t.put("{broken");
    await t.render();
    check(
      "unreadable text in the key is not reported as no snapshots",
      t.panel().includes("cannot read") &&
        !t.panel().includes("No snapshots saved"),
      t.panel().slice(-500),
    );
    t.ctx.localStorage = {
      getItem() {
        throw new Error("blocked");
      },
    };
    await t.render();
    check(
      "a key that cannot be read at all is storage unavailable",
      t.panel().includes("Storage unavailable") &&
        !t.panel().includes("No snapshots saved"),
      t.panel().slice(-500),
    );
  }
  {
    const t = setup();
    await t.render();
    check(
      "an empty database that reads fine says there are no snapshots",
      t.panel().includes("No snapshots saved."),
      t.panel().slice(-300),
    );
    t.put([{ ...A, name: " Alpha " }]);
    await t.render();
    check(
      "entries left behind are counted on the panel",
      t.panel().includes("1 of these could not be moved"),
      t.panel().slice(-500),
    );
  }

  console.log("[clearing]");
  for (const [label, action, id] of [
    ["the snapshot row", "clear", "fleetSnapshots"],
    ["everything", "clear-all", null],
  ]) {
    const t = setup();
    t.seed([A]);
    t.put(["junk"]);
    await clearTwice(t, action, id);
    check(
      `clearing ${label} empties the database and the key`,
      t.db().length === 0 &&
        t.raw() === null &&
        /cleared\.$/i.test(t.els.storageManagerStatus.textContent),
      t.els.storageManagerStatus.textContent,
    );
  }
  {
    const t = setup();
    t.seed([A]);
    t.put([B, "junk"]);
    t.run("fake.fail.clear = 'failed'; fake.fail.save = 'quota'");
    const before = t.raw();
    await clearTwice(t, "clear", "fleetSnapshots");
    check(
      "a snapshot clear the database refuses keeps the key and reports it",
      t.raw() === before &&
        t.els.storageManagerStatus.textContent.includes(
          "No snapshot was removed",
        ),
      t.els.storageManagerStatus.textContent,
    );
    t.store.setItem(t.run("STORAGE_KEYS.theme"), "dark");
    await clearTwice(t, "clear-all", null);
    check(
      "clear all still clears the other data and reports the database",
      t.store.getItem(t.run("STORAGE_KEYS.theme")) === null &&
        t.els.storageManagerStatus.textContent.includes("may remain"),
      t.els.storageManagerStatus.textContent,
    );
  }
  {
    const t = setup();
    t.put([A, B]);
    t.run("fake.slow = true");
    const listing = t.list();
    await Promise.all([listing, clearTwice(t, "clear-all", null)]);
    check(
      "a clear made while the move runs leaves nothing behind",
      t.db().length === 0 && t.raw() === null,
      JSON.stringify(t.db()),
    );
  }

  console.log("[the storage panel counts the database]");
  const fleetRow = (t) =>
    t.els.storageManagerPanel.innerHTML
      .split("<tr>")
      .find((r) => r.includes(t.KEY)) || "";
  const clearable = (row) =>
    /data-storage-id="fleetSnapshots">Clear</.test(row);
  const measured = async (t) => {
    await t.run("refreshSnapshotUsage()");
    return fleetRow(t);
  };
  {
    const t = setup();
    t.run("renderStorageManagerPanel()");
    check(
      "before the database is read the row is not shown as empty, and can be cleared",
      fleetRow(t).includes("reading the database") && clearable(fleetRow(t)),
      fleetRow(t),
    );
    const none = await measured(t);
    check(
      "an empty database and no key is empty, with nothing to clear",
      none.includes("<td>empty</td>") && !clearable(none),
      none,
    );
    t.seed([A, B]);
    const two = await measured(t);
    const bytes = t.run("snapshotDbUsage.bytes");
    check(
      "snapshots in the database are counted and sized",
      two.includes("<td>2 in the database</td>") &&
        two.includes(t.run(`formatStorageBytes(${bytes})`)) &&
        clearable(two) &&
        t.els.storageManagerPanel.innerHTML.includes("in 2 snapshots"),
      two,
    );
    t.seed([entry("f", "Future", { v: 3 })]);
    const other = await measured(t);
    check(
      "a record of another version is counted, since a clear removes it",
      other.includes("1 from another version") && clearable(other),
      other,
    );
    t.seed([A]);
    t.put([B]);
    check(
      "and entries under the key are named beside them",
      (await measured(t)).includes("and some in local storage"),
      fleetRow(t),
    );
    t.run("fake.fail.usage = 'failed'");
    t.put([]);
    const failed = await measured(t);
    check(
      "a database that cannot be read is said so, never shown as empty",
      failed.includes("database not readable") &&
        clearable(failed) &&
        t.els.storageManagerPanel.innerHTML.includes("not counted"),
      failed,
    );
    t.els.storageManagerStatus.textContent = "Cleared.";
    await measured(t);
    check(
      "a repaint keeps the status line",
      t.els.storageManagerStatus.textContent === "Cleared.",
    );
  }

  console.log("[other tabs]");
  const withChannel = () => {
    const t = setup();
    const posted = [];
    const listeners = [];
    t.ctx.BroadcastChannel = class {
      postMessage(message) {
        posted.push(message);
      }
      addEventListener(type, listener) {
        listeners.push(listener);
      }
    };
    return { t, posted, listeners };
  };
  {
    const { t, posted } = withChannel();
    const save = () => t.run(`FleetSnapshots.save(${JSON.stringify(A)})`);
    await save();
    check("a save tells other tabs", posted.length === 1);
    await save();
    check("a refused save does not", posted.length === 1);
    await t.run(`FleetSnapshots.remove("a")`);
    check("a delete tells them", posted.length === 2);
    await t.run("FleetSnapshots.clear(() => {})");
    check("a clear tells them", posted.length === 3);
    t.run("fake.fail.clear = 'failed'");
    await t.run("FleetSnapshots.clear(() => {})");
    check("a failed clear does not", posted.length === 3);
  }
  {
    const { t, listeners } = withChannel();
    t.run("FleetSnapshots.onRemoteChange(refreshFromOtherTab)");
    await t.run("renderFleetSnapshotsPanel('Kept line.')");
    t.run("renderStorageManagerPanel()");
    t.seed([A]);
    listeners.forEach((l) => l());
    for (let i = 0; i < 200; i++) await null;
    await t.list();
    check(
      "a change in another tab repaints the list and keeps the status line",
      t.panel().includes("Alpha") && t.panel().includes("Kept line."),
      t.panel().slice(-600),
    );
    check(
      "and the storage panel's count",
      fleetRow(t).includes("1 in the database"),
      fleetRow(t),
    );
  }
  {
    const { t, listeners } = withChannel();
    t.run("FleetSnapshots.onRemoteChange(refreshFromOtherTab)");
    await t.run("renderFleetSnapshotsPanel()");
    const field = {
      value: "East",
      selectionStart: 2,
      selectionEnd: 3,
      focused: 0,
      caret: "",
      focus() {
        this.focused++;
      },
      setSelectionRange(from, to) {
        this.caret = `${from}-${to}`;
      },
      hasAttribute: () => false,
    };
    t.ctx.document.activeElement = field;
    const find = t.ctx.document.getElementById;
    t.ctx.document.getElementById = (id) =>
      id === "fleetSnapshotImportName" ? field : find(id);
    listeners.forEach((l) => l());
    field.value = "East-prod";
    for (let i = 0; i < 200; i++) await null;
    await t.list();
    check(
      "text typed while another tab's change loads is kept",
      field.value === "East-prod",
      field.value,
    );
    check(
      "and the caret stays in the name being typed",
      field.focused === 1 && field.caret === "2-3",
      `${field.focused} ${field.caret}`,
    );
  }
  {
    const t = setup();
    const seen = [];
    t.ctx.loadManualVMs = () => seen.push("manual");
    t.ctx.freshUsageStatistics = () => (seen.push("stats"), {});
    t.ctx.loadUsageStatistics = () => {};
    t.ctx.updateUsageCounters = () => {};
    const from = (key) => {
      seen.length = 0;
      t.run("handleStorageFromOtherTab")({ key });
      return seen.join();
    };
    let refreshed = 0;
    t.ctx.refreshFromOtherTab = () => refreshed++;
    from(t.run("STORAGE_KEYS.fleetSnapshots"));
    from(t.run("STORAGE_KEYS.snapshotDeletes"));
    from(t.run("STORAGE_KEYS.theme"));
    check(
      "a snapshot saved or deleted elsewhere repaints the list, and only then",
      refreshed === 2,
      String(refreshed),
    );
    check(
      "a manual-VM change elsewhere reloads the copy held here",
      from(t.run("STORAGE_KEYS.manualVMs")) === "manual",
    );
    check(
      "a statistics change reloads the counters",
      from(t.run("STORAGE_KEYS.stats")) === "stats",
    );
    check("another key reloads neither", from("unrelated") === "");
    check("a wholesale clear reloads both", from(null) === "manual,stats");
    t.ctx.window._manualEditIndex = 1;
    from(t.run("STORAGE_KEYS.manualVMs"));
    check(
      "a row under edit is dropped from editing",
      t.ctx.window._manualEditIndex === null,
    );
  }

  console.log("[an export this tool would refuse to import says so]");
  {
    const t = setup();
    t.ctx.TextEncoder = TextEncoder;
    const rows = (n) => Array.from({ length: n }, () => ({ CPU: 1 }));
    const cap = t.run("FleetSnapshots.MAX_IMPORT_ROWS");
    // Three bytes a character: over the byte cap with far fewer characters.
    const wide = "\u20ac".repeat(
      Math.ceil(t.run("FleetSnapshots.MAX_IMPORT_CHARS") / 3) + 1,
    );
    t.seed([
      entry("ok", "Fits", { rows: rows(cap) }),
      entry("n", "Rows", { rows: rows(cap + 1) }),
      entry("w", "Wide", { rows: [{ Note: wide }] }),
    ]);
    const over = async (id) =>
      (await t.run(`FleetSnapshots.exportEntry("${id}")`)).overCap;
    check("at the row cap it is fine", (await over("ok")) === undefined);
    check("one row over is flagged", (await over("n")) === "too-many-rows");
    check("bytes over are flagged", (await over("w")) === "too-large");
    t.ctx.downloadJson = () => {};
    await t.run("handleFleetSnapshotDelete")(
      click("[data-snapshot-export]", "n"),
    );
    check(
      "and the panel says it cannot be imported again",
      t.panel().includes("cannot be imported again"),
      t.panel().slice(0, 1500),
    );
  }

  console.log("[overlapping clicks and late answers]");
  {
    const t = setup();
    t.seed([A]);
    t.run("fake.slow = true");
    const press = () =>
      t.run("handleFleetSnapshotDelete")(click("[data-snapshot-delete]", "a"));
    await Promise.all([press(), press()]);
    check(
      "a second click before Confirm delete is painted deletes nothing",
      same(t.db(), [A]) && t.panel().includes("Confirm delete"),
      t.run("JSON.stringify(fake.calls)"),
    );
    await press();
    check("the next click confirms", t.db().length === 0);
  }
  const rowsSetup = () => {
    const t = setup();
    t.run("processedResults = [{ 'VM Name': 'a' }]");
    t.run("fake.slow = true");
    return t;
  };
  {
    const t = rowsSetup();
    t.els.fleetSnapshotName.value = "Once";
    const handle = t.run("handleFleetSnapshotSubmit");
    const first = handle(submit());
    const second = handle(submit());
    await Promise.all([first, second]);
    check(
      "a second Save before the first finishes is ignored",
      t.run("fake.calls.filter((c) => c === 'save').length") === 1 &&
        t.panel().includes("Saved &quot;Once&quot;."),
      t.panel().slice(-600),
    );
    await handle(submit());
    check(
      "and the next one is taken once it has",
      t.panel().includes("already exists"),
      t.panel().slice(-600),
    );
  }
  {
    const t = rowsSetup();
    t.els.fleetSnapshotName.value = "Then";
    const saving = t.run("handleFleetSnapshotSubmit")(submit());
    t.run("processedResults = [{ 'VM Name': 'later' }]");
    await saving;
    check(
      "a save holds the run that was on screen at the click",
      t.db()[0].rows[0]["VM Name"] === "a",
      JSON.stringify(t.db()),
    );
    const id = t.db()[0].id;
    const comparing = t.run("handleFleetSnapshotDelete")(
      click("[data-snapshot-compare]", id),
    );
    t.run("processedResults = [{ 'VM Name': 'even-later' }]");
    await comparing;
    check(
      "a comparison uses the run that was on screen at the click",
      t.panel().includes("Added: later"),
      t.panel().slice(-700),
    );
  }
  {
    const t = setup();
    t.seed([A]);
    t.run("fake.slow = true");
    const press = () =>
      t.run("handleFleetSnapshotDelete")(click("[data-snapshot-delete]", "a"));
    await press();
    const first = press();
    const second = press();
    const third = press();
    await Promise.all([first, second, third]);
    check(
      "clicks during a delete do not arm or delete again",
      t.run("fake.calls.filter((c) => c === 'remove').length") === 1 &&
        t.run("fleetPendingDelete") === null,
      t.run("JSON.stringify(fake.calls)"),
    );
  }

  if (state.failures > 0) {
    console.log(`\n${state.failures} check(s) failed`);
  } else {
    console.log("snapshot-move-test: all checks passed");
    process.exitCode = 0;
  }
});
