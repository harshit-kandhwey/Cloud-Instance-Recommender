// Named snapshots of a generation run's per-VM outputs. A snapshot
// holds the result rows, the providers the run used, the user rules it applied and
// the sizing policy it sized on (absent in entries saved before it was recorded).
// Each result row carries the input columns of its VM as well as the recommendation,
// so a snapshot and its exported file hold the uploaded columns too.
// priceSavings is attached to the results array, not to a row,
// so copying rows cannot carry it, and nothing here reads that array property
// (CLAUDE rule 7). Entries are versioned: an unknown version is ignored on read,
// not migrated (CLAUDE rule 6), and left in storage untouched by a save or delete.
// Entries are kept in the database (snapshot-db.js), or under the localStorage key
// where the browser has none. Entries found under the key are moved across, and the
// key is removed only when every one of them has been read back identical. Without
// Web Locks nothing is moved: another tab's delete could not be kept out of a move.
// A snapshot file is read back through the same build and save as a captured
// run, after the checks in parseImport: nothing reaches storage by another route.
// A delete made while the database will not open removes the local copy and records
// the entry's id and content digest; the record is applied before any move, so a
// database copy cannot bring the snapshot back.
const FleetSnapshots = (() => {
  const SCHEMA_VERSION = 1;
  // Written when a row is not compute, so an older cached page keeps the entry without
  // reading a database or a node pool as a VM.
  const SERVICE_SCHEMA_VERSION = 2;
  const isReadableVersion = (v) =>
    v === SCHEMA_VERSION || v === SERVICE_SCHEMA_VERSION;
  const versionFor = (rows) =>
    hasServiceRows(rows) ? SERVICE_SCHEMA_VERSION : SCHEMA_VERSION;
  const MAX_NAME_LENGTH = 60;
  const DELETES_VERSION = 1;

  function readRaw() {
    try {
      return localStorage.getItem(STORAGE_KEYS.fleetSnapshots);
    } catch {
      return null;
    }
  }

  // null: the text is there but is not a list, so nothing about it may be assumed.
  function asList(raw) {
    if (raw === null) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  const isCurrent = (e) =>
    e !== null &&
    typeof e === "object" &&
    isReadableVersion(e.v) &&
    typeof e.id === "string" &&
    typeof e.name === "string" &&
    Array.isArray(e.rows);

  // Written by another build under a version this one cannot read. It is never shown
  // or trusted, but a save or delete here must not destroy it.
  const isOtherVersion = (e) =>
    e !== null &&
    typeof e === "object" &&
    e.v !== undefined &&
    !isReadableVersion(e.v);

  // What a write keeps: the readable entries and the other-version ones, in stored order.
  // Anything else is malformed and is dropped.
  function keptEntries(stored) {
    return stored.filter((e) => isCurrent(e) || isOtherVersion(e));
  }

  // Another tab can write between this one's read and its write, and a blind write would
  // drop that tab's snapshot. The stored text is read again just before the write; if it
  // moved, the change is rebuilt from the new list once, and a second move is refused.
  function writeFrom(build) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const raw = readRaw();
      // A key that cannot be read is not an empty one: nothing is deleted or written over.
      if (readLocal().failed) return { ok: false, reason: "unavailable" };
      const built = build(asList(raw));
      if (!built.ok) return built;
      if (readRaw() !== raw) continue;
      const result = AppStorage.write(
        "fleetSnapshots",
        JSON.stringify(built.list),
      );
      return result.ok ? { ok: true } : { ok: false, reason: result.reason };
    }
    return { ok: false, reason: "changed" };
  }

  function normaliseName(name) {
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (trimmed.length === 0) return { error: "empty" };
    if (trimmed.length > MAX_NAME_LENGTH) return { error: "too-long" };
    return { name: trimmed };
  }

  /**
   * @param {{ name: string, rows: any[], providers?: string[], rules?: any[], sizingPolicy?: unknown, takenAt?: string, id?: string }} input
   * @returns {{ ok: true, entry: any } | { ok: false, reason: string }}
   */
  function build({ name, rows, providers, rules, sizingPolicy, takenAt, id }) {
    const checked = normaliseName(name);
    if (checked.error) return { ok: false, reason: checked.error };
    if (!Array.isArray(rows)) return { ok: false, reason: "no-rows" };
    const entry = {
      v: versionFor(rows),
      id:
        id ||
        `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      name: checked.name,
      takenAt: takenAt || new Date().toISOString(),
      providers: Array.isArray(providers) ? providers.slice() : [],
      rules: Array.isArray(rules) ? JSON.parse(JSON.stringify(rules)) : [],
      rows: JSON.parse(JSON.stringify(rows)),
    };
    const policy = readSizingPolicyRecord(sizingPolicy);
    if (policy !== undefined) entry.sizingPolicy = policy;
    return { ok: true, entry };
  }

  // ── Where snapshots live ───────────────────────────────────────────────
  const LOCK_NAME = "cir-fleet-snapshots";
  const LOCAL_UNREAD = "local-unreadable";
  let queue = Promise.resolve();

  const webLocks = () =>
    typeof navigator === "undefined" ? undefined : navigator.locks;

  // One storage operation at a time, across tabs where the browser has Web Locks, so
  // a move cannot copy an entry back after a delete or a clear.
  function exclusive(work) {
    const locks = webLocks();
    const done = queue.then(() =>
      locks ? locks.request(LOCK_NAME, work) : work(),
    );
    queue = done.then(
      () => {},
      () => {},
    );
    return done;
  }

  // Tells other tabs that the list they show is out of date. It carries no data.
  let channel;
  function tabs() {
    if (channel === undefined) {
      channel =
        typeof BroadcastChannel === "function"
          ? new BroadcastChannel(LOCK_NAME)
          : null;
    }
    return channel;
  }

  async function announced(pending) {
    const result = await pending;
    if (result.ok) tabs()?.postMessage("changed");
    return result;
  }

  /** @param {() => void} listener called when another tab saved, deleted or cleared */
  function onRemoteChange(listener) {
    tabs()?.addEventListener("message", () => listener());
  }

  /** @returns {Promise<any>} */
  function usage() {
    return guarded(async () =>
      usesDatabase()
        ? SnapshotDB.usage()
        : { ok: false, reason: "no-database" },
    );
  }

  const guarded = (work, onThrow = {}) =>
    exclusive(work).catch(() => ({ ok: false, reason: "failed", ...onThrow }));

  function usesDatabase() {
    try {
      return typeof indexedDB !== "undefined" && indexedDB !== null;
    } catch {
      return false;
    }
  }

  // What the localStorage key holds: the readable entries, and how much else is there.
  function readLocal() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEYS.fleetSnapshots);
    } catch {
      return { failed: true, entries: [], unread: 0 };
    }
    const stored = asList(raw);
    if (stored === null) return { failed: false, entries: [], unread: 1 };
    const entries = stored.filter(isCurrent);
    return { failed: false, entries, unread: stored.length - entries.length };
  }

  function sameData(a, b) {
    if (a === b) return true;
    if (a === null || b === null) return false;
    if (typeof a !== "object" || typeof b !== "object") return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (k) =>
          Object.prototype.hasOwnProperty.call(b, k) && sameData(a[k], b[k]),
      )
    );
  }

  // Failures that every later entry would meet too, each after its own timeout.
  const DATABASE_DOWN = ["unavailable", "blocked", "newer-version"];
  // The database could not be opened. A newer version's database is not one of these:
  // the reload that gets that version can delete from it.
  const WONT_OPEN = ["unavailable", "blocked", "quota"];
  const notCopied = (reason) => (DATABASE_DOWN.includes(reason) ? null : false);

  // True only once the database has handed back exactly this entry. An identical one
  // already there is an interrupted move's work and counts as done. null: stop moving.
  async function isCopied(entry) {
    if (!isCurrent(entry)) return false;
    let found = await SnapshotDB.get(entry.id);
    if (!found.ok) {
      if (found.reason !== "missing") return notCopied(found.reason);
      const saved = await SnapshotDB.save(entry);
      if (!saved.ok) return notCopied(saved.reason);
      found = await SnapshotDB.get(entry.id);
    }
    if (!found.ok) return notCopied(found.reason);
    return sameData(found.entry, entry);
  }

  // Deletions the database has not had yet. A record that is damaged or of another
  // version is neither applied nor written over.
  function readDeletes() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEYS.snapshotDeletes);
    } catch {
      return { readable: false, marks: [] };
    }
    if (raw === null) return { readable: true, marks: [] };
    try {
      const record = JSON.parse(raw);
      if (record.v !== DELETES_VERSION || !Array.isArray(record.deleted)) {
        return { readable: false, marks: [] };
      }
      const marks = record.deleted.filter(
        (m) => typeof m?.id === "string" && typeof m.ref === "string",
      );
      return { readable: true, marks };
    } catch {
      return { readable: false, marks: [] };
    }
  }

  function writeDeletes(marks) {
    if (marks.length === 0) {
      AppStorage.clear("snapshotDeletes");
      return { ok: true };
    }
    return AppStorage.write(
      "snapshotDeletes",
      JSON.stringify({ v: DELETES_VERSION, deleted: marks }),
    );
  }

  const sameMark = (a, b) => a.id === b.id && a.ref === b.ref;

  // The digest is only worked out for an entry whose id is on record.
  const isMarked = (e, marks) =>
    marks.some((m) => m.id === e.id && m.ref === refOf(e));

  function noteDeletes(entries) {
    if (entries.length === 0) return { ok: true };
    const { readable, marks } = readDeletes();
    if (!readable) return { ok: false, reason: "unreadable" };
    const added = entries
      .map((e) => ({ id: e.id, ref: refOf(e) }))
      .filter((mark) => !marks.some((m) => sameMark(m, mark)));
    return writeDeletes([...marks, ...added]);
  }

  // Takes copies out of the key and records them: both happen or neither. The copies
  // go first, so a full quota has room for the record.
  function forgetLocal(entries, drop) {
    const before = readRaw();
    const dropped = drop();
    if (!dropped.ok) return dropped;
    const noted = noteDeletes(entries);
    if (!noted.ok && before !== null) {
      AppStorage.write("fleetSnapshots", before);
    }
    return noted;
  }

  // A mark is dropped only once neither store holds the snapshot it names. A different
  // entry under the same id is left alone.
  async function applyDeletes() {
    for (const mark of readDeletes().marks) {
      const named = (e) => e.id === mark.id && refOf(e) === mark.ref;
      if (!removeLocal(mark.id, named).ok) continue;
      const found = await SnapshotDB.get(mark.id);
      if (!found.ok && found.reason !== "missing") continue;
      if (found.ok && named(found.entry)) {
        const removed = await SnapshotDB.remove(mark.id);
        if (!removed.ok) continue;
      }
      // Read again: another delete may have been recorded during the await.
      const left = readDeletes();
      // A record that became unreadable during the await is left as it is.
      if (left.readable) {
        writeDeletes(left.marks.filter((m) => !sameMark(m, mark)));
      }
    }
  }

  async function move() {
    const raw = readRaw();
    const stored = raw === null ? null : asList(raw);
    if (stored === null) return;
    let all = true;
    for (const entry of stored) {
      const copied = await isCopied(entry);
      if (copied !== true) all = false;
      if (copied === null) break;
    }
    // Text that changed meanwhile holds something that was not checked.
    if (all && readRaw() === raw) AppStorage.clear("fleetSnapshots");
  }

  async function collect() {
    if (!usesDatabase()) {
      const { failed, entries, unread } = readLocal();
      return failed
        ? { ok: false, reason: "unreadable", entries, unread }
        : { ok: true, store: "local", entries, unread, kept: 0 };
    }
    const movable = Boolean(webLocks());
    let listed = await SnapshotDB.list();
    // Before the move, which would otherwise meet a deleted entry's name or id.
    if (listed.ok && readDeletes().marks.length) {
      await applyDeletes();
      listed = await SnapshotDB.list();
    }
    if (movable && listed.ok && readRaw() !== null) {
      await move();
      listed = await SnapshotDB.list();
    }
    const local = readLocal();
    const { failed, unread } = local;
    // A deletion that could not be applied yet still keeps its snapshot off the list.
    const { marks } = readDeletes();
    const live = (e) => !isMarked(e, marks);
    const entries = local.entries.filter(live);
    if (!listed.ok) {
      return { ok: false, reason: listed.reason, entries, unread };
    }
    const stored = listed.entries.filter(live);
    if (failed) {
      return { ok: false, reason: LOCAL_UNREAD, entries: stored, unread };
    }
    // What the move could not confirm stays under the key and stays on show.
    const kept = entries.filter((e) => !stored.some((d) => sameData(d, e)));
    return {
      ok: true,
      store: "database",
      entries: [...stored, ...kept],
      unread,
      kept: kept.length,
      movable,
    };
  }

  /**
   * A failed result still carries whatever localStorage holds, which is not the
   * whole list, so an empty one does not mean there are no snapshots.
   * @returns {Promise<any>}
   */
  function list() {
    return guarded(collect, { entries: [], unread: 0 });
  }

  function saveLocal(entry) {
    return writeFrom((stored) => {
      // Text that is not a list may be damaged snapshots: it is not written over.
      if (stored === null) return { ok: false, reason: "unreadable" };
      return stored.filter(isCurrent).some((e) => e.name === entry.name)
        ? { ok: false, reason: "duplicate" }
        : { ok: true, list: [...keptEntries(stored), entry] };
    });
  }

  /** @returns {Promise<any>} */
  function save(entry) {
    // Copied before the first await.
    const copy = JSON.parse(JSON.stringify(entry));
    const saving = guarded(async () => {
      if (!usesDatabase()) return saveLocal(copy);
      const held = await collect();
      if (held.entries.some((e) => e.name === copy.name)) {
        return { ok: false, reason: "duplicate" };
      }
      // An unreadable key says nothing against the database, which did answer.
      const saved =
        held.ok || held.reason === LOCAL_UNREAD
          ? await SnapshotDB.save(copy)
          : held;
      if (saved.ok) return { ok: true };
      // Only a database that cannot be opened sends a save to localStorage; the next
      // move brings it across.
      if (saved.reason !== "unavailable") {
        return { ok: false, reason: saved.reason };
      }
      const local = saveLocal(copy);
      return local.ok ? { ok: true, fallback: true } : local;
    });
    return announced(saving);
  }

  // Rewrites the key only when it holds a matching entry.
  function removeLocal(id, matches) {
    const hit = (e) => isCurrent(e) && e.id === id && matches(e);
    // Everything but the match is written back, unreadable elements included.
    const written = writeFrom((stored) =>
      stored !== null && stored.some(hit)
        ? { ok: true, list: stored.filter((e) => !hit(e)) }
        : { ok: false, reason: "absent" },
    );
    return written.reason === "absent" ? { ok: true } : written;
  }

  // Tells apart two listed entries that share an id: a digest of the whole content,
  // independent of field order.
  function refOf(entry) {
    const text = JSON.stringify(entry, (key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, value[k]]),
          )
        : value,
    );
    let a = 0x811c9dc5;
    let b = 0x01000193;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193);
      b = Math.imul(b ^ c, 0x85ebca6b);
    }
    return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${text.length.toString(36)}`;
  }

  const isEntry = (e, id, ref) =>
    e.id === id && (ref === undefined || refOf(e) === ref);

  // The database may hold a copy that cannot be reached, so the delete is recorded.
  // Only an entry held locally can be named; for any other the failure stands.
  function removeWhileClosed(id, ref, failure) {
    const local = readLocal();
    if (local.failed) return failure;
    const target = local.entries.find((e) => isEntry(e, id, ref));
    if (!target) {
      // Already deleted here, for instance from another tab.
      const recorded = readDeletes().marks.some(
        (m) => m.id === id && (ref === undefined || m.ref === ref),
      );
      return recorded ? { ok: true } : failure;
    }
    return forgetLocal([target], () =>
      removeLocal(id, (e) => sameData(e, target)),
    );
  }

  /**
   * @param {string} id
   * @param {string} [ref] refOf the listed entry, where another may share its id
   * @returns {Promise<any>}
   */
  function remove(id, ref) {
    const removing = guarded(async () => {
      const wanted = (e) => isEntry(e, id, ref);
      if (!usesDatabase()) return removeLocal(id, wanted);
      const found = await SnapshotDB.get(id);
      // Past a failure to open, only "missing" shows no copy would reappear.
      if (!found.ok && found.reason !== "missing") {
        return WONT_OPEN.includes(found.reason)
          ? removeWhileClosed(id, ref, found)
          : found;
      }
      // An entry already recorded as deleted is not the one on the list.
      if (
        !found.ok ||
        !wanted(found.entry) ||
        isMarked(found.entry, readDeletes().marks)
      ) {
        return removeLocal(id, wanted);
      }
      // The key's copy goes first, or the next move would bring the entry back. A
      // different entry under the same id stays: one press deletes one snapshot.
      const local = removeLocal(id, (e) => sameData(e, found.entry));
      if (!local.ok) return local;
      const removed = await SnapshotDB.remove(id);
      return removed.ok ? { ok: true } : removed;
    });
    return announced(removing);
  }

  function clearClosed() {
    const local = readLocal();
    if (local.failed) return false;
    return forgetLocal(local.entries, () => {
      AppStorage.clear("fleetSnapshots");
      return { ok: true };
    }).ok;
  }

  /**
   * Clears the database and hands the outcome to the caller, which clears the
   * localStorage keys in the same turn so no move can run in between. Where the
   * database will not open, the local copies are still removed and recorded, and
   * the result says localCleared.
   * @param {(databaseCleared: boolean) => void} clearLocal
   * @returns {Promise<any>}
   */
  function clear(clearLocal) {
    const clearing = exclusive(async () => {
      /** @type {any} */
      const cleared = usesDatabase() ? await SnapshotDB.clear() : { ok: true };
      const localCleared =
        !cleared.ok && WONT_OPEN.includes(cleared.reason) && clearClosed();
      clearLocal(cleared.ok);
      return { ...cleared, localCleared };
    });
    return announced(clearing).then((result) => {
      if (result.localCleared) tabs()?.postMessage("changed");
      return result;
    });
  }

  // Same fleet means the same VM names. Below this share of the larger side, the two
  // runs are different estates and a diff between them would pair unrelated VMs.
  const MIN_OVERLAP = 0.9;

  // Drift is between VMs: other resources are left out of both sides and counted.
  function compareFleet(entry, freshResults) {
    const then = entry.rows.filter(isComputeRow);
    const now = freshResults.filter(isComputeRow);
    const skipped =
      entry.rows.length - then.length + (freshResults.length - now.length);
    if (skipped && !then.length && !now.length) {
      return { ok: false, reason: "no-vms" };
    }
    const before = scenarioRowKeys(then);
    const after = scenarioRowKeys(now);
    if (before === null || after === null) {
      return { ok: false, reason: "not-keyed" };
    }
    const afterSet = new Set(after);
    const beforeSet = new Set(before);
    const shared = before.filter((n) => afterSet.has(n));
    const larger = Math.max(before.length, after.length);
    const overlap = larger === 0 ? 0 : shared.length / larger;
    const added = after.filter((n) => !beforeSet.has(n));
    const removed = before.filter((n) => !afterSet.has(n));
    if (overlap < MIN_OVERLAP) {
      return { ok: false, reason: "low-overlap", overlap, added, removed };
    }
    return {
      ok: true,
      overlap,
      added,
      removed,
      ...(skipped ? { skipped } : {}),
    };
  }

  // ── Snapshot file ──────────────────────────────────────────────────────
  const FILE_FORMAT = "cir-fleet-snapshot";
  // Text longer than this is refused before JSON.parse allocates for it. A run of all
  // three providers with the explanation columns measures about 6.4 KB a VM, so the
  // row cap is about 122 MB, or 160 MB with 60 extra uploaded columns. Without a
  // database the localStorage quota refuses far below this.
  const MAX_IMPORT_CHARS = 192 * 1048576;
  const MAX_IMPORT_ROWS = 20000;
  const MAX_IMPORT_RULES = 500;
  const MAX_PROVIDERS = 8;
  const MAX_PROVIDER_LENGTH = 32;
  // Keys that would write to an object's prototype if a later copy used plain assignment.
  const POISON_KEYS = ["__proto__", "constructor", "prototype"];

  /** @param {string} name */
  function fileSlug(name) {
    const slug = String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40);
    return slug || "snapshot";
  }

  // Why this tool would refuse the file it just wrote, or undefined.
  function overImportCaps(rowCount, text) {
    if (rowCount > MAX_IMPORT_ROWS) return "too-many-rows";
    // The import checks the file's bytes, at most three per UTF-16 unit.
    if (text.length * 3 <= MAX_IMPORT_CHARS) return undefined;
    return new TextEncoder().encode(text).length > MAX_IMPORT_CHARS
      ? "too-large"
      : undefined;
  }

  /**
   * The text and file name for one stored snapshot. The id is not exported: an import
   * is a new snapshot and gets its own.
   * @param {string} id
   * @param {string} [ref] as for remove
   * @returns {Promise<any>}
   */
  async function exportEntry(id, ref) {
    const held = await list();
    const entry = held.entries.find((e) => isEntry(e, id, ref));
    if (!entry) {
      return { ok: false, reason: held.ok ? "missing" : "unavailable" };
    }
    const text = JSON.stringify({
      format: FILE_FORMAT,
      v: versionFor(entry.rows),
      exportedAt: new Date().toISOString(),
      name: entry.name,
      takenAt: entry.takenAt,
      providers: entry.providers,
      rules: entry.rules,
      sizingPolicy: readSizingPolicyRecord(entry.sizingPolicy),
      rows: entry.rows,
    });
    return {
      ok: true,
      text,
      filename: `fleet_snapshot_${fileSlug(entry.name)}.json`,
      overCap: overImportCaps(entry.rows.length, text),
    };
  }

  // Far past what a rule holds: deeper nesting would overflow the walk, so it is refused.
  const MAX_RULE_DEPTH = 32;

  /**
   * @param {any} value
   * @param {number} [depth]
   * @returns {boolean}
   */
  function hasPoisonKey(value, depth = 0) {
    if (value === null || typeof value !== "object") return false;
    if (depth > MAX_RULE_DEPTH) return true;
    if (Array.isArray(value))
      return value.some((v) => hasPoisonKey(v, depth + 1));
    return Object.keys(value).some(
      (k) => POISON_KEYS.includes(k) || hasPoisonKey(value[k], depth + 1),
    );
  }

  // Control characters are removed from a name; everything else is kept as typed. A
  // leading = + - @ is not rewritten here: the formula guard sits on every export path,
  // and the panel escapes the name as HTML.
  /** @param {unknown} name */
  function cleanName(name) {
    return typeof name === "string"
      ? name
          .replace(/[\u0000-\u001f\u007f]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  }

  /**
   * Validates a snapshot file's text without touching storage. Anything that is not
   * exactly the shape this build writes is refused with a reason; nothing is repaired.
   * @param {unknown} text
   * @returns {{ ok: true, name: string, takenAt: string, providers: string[], rules: any[], sizingPolicy: any, rows: any[] } | { ok: false, reason: string }}
   */
  function parseImport(text) {
    if (typeof text !== "string") return { ok: false, reason: "not-json" };
    if (text.length > MAX_IMPORT_CHARS)
      return { ok: false, reason: "too-large" };
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      return { ok: false, reason: "not-json" };
    }
    if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
      return { ok: false, reason: "not-snapshot" };
    }
    if (doc.format !== FILE_FORMAT)
      return { ok: false, reason: "not-snapshot" };
    if (!isReadableVersion(doc.v)) return { ok: false, reason: "version" };
    if (!Array.isArray(doc.rows) || doc.rows.length === 0) {
      return { ok: false, reason: "no-rows" };
    }
    if (doc.rows.length > MAX_IMPORT_ROWS)
      return { ok: false, reason: "too-many-rows" };
    for (const row of doc.rows) {
      if (row === null || typeof row !== "object" || Array.isArray(row)) {
        return { ok: false, reason: "bad-row" };
      }
      for (const key of Object.keys(row)) {
        const cell = row[key];
        const plain =
          cell === null ||
          typeof cell === "string" ||
          typeof cell === "number" ||
          typeof cell === "boolean";
        if (POISON_KEYS.includes(key) || !plain)
          return { ok: false, reason: "bad-row" };
      }
    }
    const providers = doc.providers === undefined ? [] : doc.providers;
    if (
      !Array.isArray(providers) ||
      providers.length > MAX_PROVIDERS ||
      providers.some(
        (p) => typeof p !== "string" || p.length > MAX_PROVIDER_LENGTH,
      )
    ) {
      return { ok: false, reason: "bad-providers" };
    }
    const rules = doc.rules === undefined ? [] : doc.rules;
    if (
      !Array.isArray(rules) ||
      rules.length > MAX_IMPORT_RULES ||
      rules.some(
        (r) => r === null || typeof r !== "object" || Array.isArray(r),
      ) ||
      hasPoisonKey(rules)
    ) {
      return { ok: false, reason: "bad-rules" };
    }
    // Absent is a file written before the policy was recorded; present must be whole.
    const sizingPolicy = readSizingPolicyRecord(doc.sizingPolicy);
    if (doc.sizingPolicy !== undefined && sizingPolicy === undefined) {
      return { ok: false, reason: "bad-policy" };
    }
    if (
      typeof doc.takenAt !== "string" ||
      Number.isNaN(Date.parse(doc.takenAt))
    ) {
      return { ok: false, reason: "bad-date" };
    }
    const name = cleanName(doc.name);
    if (!name) return { ok: false, reason: "empty" };
    return {
      ok: true,
      name,
      takenAt: doc.takenAt,
      providers,
      rules,
      sizingPolicy,
      rows: doc.rows,
    };
  }

  // The first free "name (2)", "name (3)", ... within the name length limit.
  /** @param {string} name */
  async function suggestName(name) {
    const taken = new Set((await list()).entries.map((e) => e.name));
    for (let n = 2; n < 1000; n++) {
      const suffix = ` (${n})`;
      const candidate =
        name.slice(0, MAX_NAME_LENGTH - suffix.length).trimEnd() + suffix;
      if (!taken.has(candidate)) return candidate;
    }
    return name.slice(0, MAX_NAME_LENGTH);
  }

  /**
   * Reads a snapshot file into storage through build + save, the same door as a
   * captured run. A name that already exists is a refusal that carries a suggested
   * rename; it is never an overwrite.
   * @param {string} text
   * @param {{ name?: string }} [options] a rename chosen by the user
   * @returns {Promise<any>} { ok, entry, fallback } or { ok: false, reason, name, suggestion }
   */
  async function importText(text, options = {}) {
    const parsed = parseImport(text);
    if (!parsed.ok) return parsed;
    const name =
      options.name === undefined ? parsed.name : cleanName(options.name);
    const built = build({
      name,
      rows: parsed.rows,
      providers: parsed.providers,
      rules: parsed.rules,
      sizingPolicy: parsed.sizingPolicy,
      takenAt: parsed.takenAt,
    });
    if (!built.ok) return built;
    const saved = await save(built.entry);
    if (!saved.ok) {
      return saved.reason === "duplicate"
        ? {
            ok: false,
            reason: "duplicate",
            name: built.entry.name,
            suggestion: await suggestName(built.entry.name),
          }
        : saved;
    }
    return { ok: true, entry: built.entry, fallback: saved.fallback };
  }

  return Object.freeze({
    SCHEMA_VERSION,
    MIN_OVERLAP,
    MAX_IMPORT_CHARS,
    MAX_IMPORT_ROWS,
    isCurrent,
    normaliseName,
    build,
    usesDatabase,
    refOf,
    isEntry,
    list,
    save,
    remove,
    clear,
    usage,
    onRemoteChange,
    compareFleet,
    exportEntry,
    parseImport,
    importText,
  });
})();
