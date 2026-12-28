// IndexedDB storage for fleet snapshots. The entry shape and its checks belong to
// FleetSnapshots; this only stores entries. Every call resolves to { ok: true, ... }
// or { ok: false, reason, detail } and never rejects. A failed read carries no
// entries, so it cannot be mistaken for an empty store.
const SnapshotDB = (() => {
  // Not under the localStorage key prefix: this is a database name, not a key.
  const DB_NAME = "cir-fleet-snapshots";
  const DB_VERSION = 1;
  const STORE = "snapshots";
  // An open that fires no event would otherwise leave the caller waiting for ever.
  const OPEN_TIMEOUT_MS = 10000;

  /** @returns {{ ok: false, reason: string, detail: string }} */
  const fail = (reason, error) => ({
    ok: false,
    reason,
    detail: (error && error.name) || "",
  });

  function reasonFor(error) {
    switch (error && error.name) {
      case "QuotaExceededError":
        return "quota";
      case "ConstraintError":
        return "duplicate-id";
      default:
        return "failed";
    }
  }

  function openReason(error) {
    const name = error && error.name;
    // A newer build wrote this database; the data is there and must be left alone.
    if (name === "VersionError") return "newer-version";
    return name === "QuotaExceededError" ? "quota" : "unavailable";
  }

  /** @returns {Promise<any>} */
  function open() {
    return new Promise((resolve) => {
      let settled = false;
      let timer;
      const settle = (result) => {
        if (settled) return false;
        settled = true;
        clearTimeout(timer);
        resolve(result);
        return true;
      };
      let request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        settle(fail("unavailable", e));
        return;
      }
      timer = setTimeout(
        () => settle(fail("unavailable", { name: "TimeoutError" })),
        OPEN_TIMEOUT_MS,
      );
      request.onupgradeneeded = () => {
        // Generated keys keep getAll in save order, as the stored array did.
        const store = request.result.createObjectStore(STORE, {
          autoIncrement: true,
        });
        store.createIndex("id", "id", { unique: true });
        store.createIndex("name", "name");
      };
      request.onblocked = () => settle(fail("blocked"));
      request.onerror = (event) => {
        event.preventDefault();
        settle(fail(openReason(request.error), request.error));
      };
      request.onsuccess = () => {
        // A success after a timeout or block has no owner and must not stay open.
        if (!settle({ ok: true, db: request.result })) request.result.close();
      };
    });
  }

  /**
   * Runs one transaction. Success is reported only once it commits: a request can
   * succeed and the commit still fail, for instance on quota.
   * @param {IDBTransactionMode} mode
   * @param {(store: IDBObjectStore, set: (result: any) => void) => void} work
   * @returns {Promise<any>}
   */
  async function transact(mode, work) {
    const opened = await open();
    if (!opened.ok) return opened;
    const db = opened.db;
    try {
      return await new Promise((resolve) => {
        let result = { ok: true };
        const tx = db.transaction(STORE, mode, { durability: "strict" });
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => resolve(fail(reasonFor(tx.error), tx.error));
        work(tx.objectStore(STORE), (value) => {
          result = value;
        });
      });
    } catch (e) {
      return fail(reasonFor(e), e);
    } finally {
      db.close();
    }
  }

  /** @returns {Promise<{ ok: true, entries: any[] } | { ok: false, reason: string, detail: string }>} */
  function list() {
    return transact("readonly", (store, set) => {
      const all = store.getAll();
      all.onsuccess = () =>
        set({
          ok: true,
          entries: all.result.filter(FleetSnapshots.isCurrent),
        });
    });
  }

  /**
   * @param {string} id
   * @returns {Promise<{ ok: true, entry: any } | { ok: false, reason: string, detail: string }>}
   */
  function get(id) {
    return transact("readonly", (store, set) => {
      set(fail("missing"));
      if (typeof id !== "string") return;
      const found = store.index("id").get(id);
      found.onsuccess = () => {
        if (FleetSnapshots.isCurrent(found.result)) {
          set({ ok: true, entry: found.result });
        }
      };
    });
  }

  /**
   * How much the store holds, records of other versions included, since clear()
   * removes those too. bytes is the size as UTF-8 JSON, not the browser's own
   * on-disk figure. Read by cursor, so only one record is in memory at a time.
   * @returns {Promise<{ ok: true, count: number, unread: number, bytes: number } | { ok: false, reason: string, detail: string }>}
   */
  function usage() {
    return transact("readonly", (store, set) => {
      const total = { ok: true, count: 0, unread: 0, bytes: 0 };
      set(total);
      const encoder = new TextEncoder();
      const walk = store.openCursor();
      walk.onsuccess = () => {
        const cursor = walk.result;
        if (!cursor) return;
        if (FleetSnapshots.isCurrent(cursor.value)) total.count++;
        else total.unread++;
        total.bytes += encoder.encode(JSON.stringify(cursor.value)).length;
        cursor.continue();
      };
    });
  }

  /**
   * Adds one entry. Never overwrites: a taken name or id is refused.
   * @param {any} entry as made by FleetSnapshots.build
   * @returns {Promise<{ ok: true } | { ok: false, reason: string, detail: string }>}
   */
  function save(entry) {
    // Copied before the first await, so a later change by the caller is not stored.
    let copy;
    try {
      copy = structuredClone(entry);
    } catch (e) {
      return Promise.resolve(fail("invalid", e));
    }
    if (
      !FleetSnapshots.isCurrent(copy) ||
      FleetSnapshots.normaliseName(copy.name).name !== copy.name
    ) {
      return Promise.resolve(fail("invalid"));
    }
    // The name check and the add share one transaction, so another save or another
    // tab cannot slip in between them.
    return transact("readwrite", (store, set) => {
      const sameName = store.index("name").getAll(copy.name);
      sameName.onsuccess = () => {
        if (sameName.result.some(FleetSnapshots.isCurrent)) {
          set(fail("duplicate"));
          return;
        }
        try {
          store.add(copy);
        } catch (e) {
          set(fail(reasonFor(e), e));
        }
      };
    });
  }

  /**
   * Removes a readable entry. An entry of another version is left in place.
   * @param {string} id
   * @returns {Promise<{ ok: true } | { ok: false, reason: string, detail: string }>}
   */
  function remove(id) {
    return transact("readwrite", (store) => {
      if (typeof id !== "string") return;
      const found = store.index("id").openCursor(IDBKeyRange.only(id));
      found.onsuccess = () => {
        const cursor = found.result;
        if (cursor && FleetSnapshots.isCurrent(cursor.value)) cursor.delete();
      };
    });
  }

  /**
   * Removes every record, other versions included, as clearing the localStorage key does.
   * @returns {Promise<{ ok: true } | { ok: false, reason: string, detail: string }>}
   */
  function clear() {
    return transact("readwrite", (store) => {
      store.clear();
    });
  }

  return Object.freeze({
    DB_NAME,
    DB_VERSION,
    STORE,
    OPEN_TIMEOUT_MS,
    list,
    get,
    usage,
    save,
    remove,
    clear,
  });
})();
