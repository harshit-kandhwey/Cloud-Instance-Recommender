// Storage panel: lists the app's own localStorage keys with their
// measured size and lets the user clear one or all of them. Renders into
// #storageManagerPanel and does nothing on a page that lacks it.
//
// Controls carry data attributes and share one delegated listener, never inline
// handlers. Clearing is two-step in place: the first press arms the button, the
// second performs the clear. confirm() is banned in this codebase.

let storagePendingClear = null;
let storageBusy = false;

function formatStorageBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

function storageClearLabel(id) {
  return storagePendingClear === id ? "Confirm clear" : "Clear";
}

// What the snapshot database holds; null until it has been read.
let snapshotDbUsage = null;

// The snapshot row covers the localStorage key and the database together.
function snapshotRowCells(item) {
  const local = item.present ? formatStorageBytes(item.bytes) : "";
  const unmeasured = (state) => ({
    state: item.present ? `stored; ${state}` : state,
    size: local || "not measured",
    clearable: true,
  });
  if (snapshotDbUsage === null) return unmeasured("reading the database");
  if (!snapshotDbUsage.ok) return unmeasured("database not readable");
  const { count, unread, bytes } = snapshotDbUsage;
  if (count + unread === 0) {
    return {
      state: item.present ? "stored" : "empty",
      size: formatStorageBytes(item.bytes),
      clearable: item.present,
    };
  }
  const parts = [`${count} in the database`];
  if (unread) parts.push(`${unread} from another version`);
  if (item.present) parts.push("and some in local storage");
  return {
    state: parts.join(", "),
    size: formatStorageBytes(item.bytes + bytes),
    clearable: true,
  };
}

function storedState(id) {
  return id === "snapshotDeletes"
    ? "stored; clearing it can bring deleted snapshots back"
    : "stored";
}

function renderStorageRows(usage) {
  return usage.items
    .map((item) => {
      const id = escapeHtml(item.id);
      const cells =
        item.id === "fleetSnapshots" && snapshotsInDatabase()
          ? snapshotRowCells(item)
          : {
              state: item.present ? storedState(item.id) : "empty",
              size: formatStorageBytes(item.bytes),
              clearable: item.present,
            };
      const disabled = cells.clearable ? "" : " disabled";
      return `<tr>
          <th scope="row"><code>${escapeHtml(item.key)}</code></th>
          <td>${cells.state}</td>
          <td>${cells.size}</td>
          <td><button type="button" class="btn btn-secondary" data-storage-action="clear" data-storage-id="${id}"${disabled}>${storageClearLabel(item.id)}</button></td>
        </tr>`;
    })
    .join("");
}

function snapshotsInDatabase() {
  return typeof FleetSnapshots !== "undefined" && FleetSnapshots.usesDatabase();
}

function snapshotDbSentence() {
  if (!snapshotsInDatabase()) return "";
  if (snapshotDbUsage === null) return " The snapshot database is being read.";
  if (!snapshotDbUsage.ok) {
    return " The snapshot database could not be read, so what it holds is not counted.";
  }
  const total = snapshotDbUsage.count + snapshotDbUsage.unread;
  return ` The snapshot database holds another ${formatStorageBytes(snapshotDbUsage.bytes)} in ${total} snapshot${total === 1 ? "" : "s"}, measured as JSON; the space the browser uses on disk can differ.`;
}

// Re-reads the database and repaints, keeping the status line and the focused button.
async function refreshSnapshotUsage() {
  if (!snapshotsInDatabase()) return;
  if (!document.getElementById("storageManagerPanel")) return;
  snapshotDbUsage = await FleetSnapshots.usage();
  repaintStoragePanel();
}

function repaintStoragePanel() {
  const said = document.getElementById("storageManagerStatus")?.textContent;
  const focused = document.activeElement;
  const action = focused?.getAttribute?.("data-storage-action");
  const id = focused?.getAttribute?.("data-storage-id");
  renderStorageManagerPanel();
  const status = document.getElementById("storageManagerStatus");
  if (status && said) status.textContent = said;
  if (!action) return;
  const which = id ? `[data-storage-id="${id}"]` : "";
  /** @type {HTMLElement | null} */ (
    document.querySelector(`[data-storage-action="${action}"]${which}`)
  )?.focus();
}

function renderStorageManagerPanel() {
  const host = document.getElementById("storageManagerPanel");
  if (!host) return;
  let usage;
  try {
    usage = AppStorage.usage();
  } catch {
    host.innerHTML =
      '<p role="status">Browser storage is unavailable here, so there is nothing to show or clear.</p>';
    return;
  }
  const allLabel =
    storagePendingClear === "all" ? "Confirm clear all" : "Clear all app data";
  host.innerHTML = `
        <p>This browser holds <strong>${formatStorageBytes(usage.totalBytes)}</strong> of data for this app, in local storage, measured from the keys it owns. Nothing here leaves the browser.${snapshotDbSentence()}</p>
        <div class="table-wrapper" tabindex="0" role="region" aria-label="Stored data">
          <table>
            <thead><tr><th scope="col">Key</th><th scope="col">State</th><th scope="col">Size</th><th scope="col">Action</th></tr></thead>
            <tbody>${renderStorageRows(usage)}</tbody>
          </table>
        </div>
        <p><button type="button" class="btn btn-secondary" data-storage-action="clear-all">${allLabel}</button></p>
        <p role="status" aria-live="polite" id="storageManagerStatus"></p>`;
}

function handleStoragePanelClick(event) {
  const button = event.target.closest("[data-storage-action]");
  if (!button) return;
  const action = button.getAttribute("data-storage-action");
  const target =
    action === "clear-all" ? "all" : button.getAttribute("data-storage-id");
  if (storagePendingClear !== target) {
    storagePendingClear = target;
    renderStorageManagerPanel();
    return;
  }
  if (storageBusy) return;
  // An import still reading its file would write snapshots back after the clear.
  if (fleetBusy && (target === "all" || target === "fleetSnapshots")) {
    const line = document.getElementById("storageManagerStatus");
    if (line) line.textContent = "Still working on a snapshot. Try again.";
    return;
  }
  storageBusy = true;
  storagePendingClear = null;
  return finishStorageClear(target).finally(() => {
    storageBusy = false;
  });
}

async function finishStorageClear(target) {
  let cleared;
  try {
    cleared = await applyStorageClear(target);
  } catch {
    renderStorageManagerPanel();
    const failed = document.getElementById("storageManagerStatus");
    if (failed) failed.textContent = "This browser would not clear the data.";
    return;
  }
  fleetPendingDelete = null;
  await refreshSnapshotUsage();
  renderStorageManagerPanel();
  await renderFleetSnapshotsPanel();
  const status = document.getElementById("storageManagerStatus");
  if (status) status.textContent = storageClearMessage(target, cleared);
}

function storageClearMessage(target, cleared) {
  if (cleared.ok) {
    return target === "all" ? "All app data cleared." : "Cleared.";
  }
  if (target === "all") {
    const kept =
      localStorage.getItem(STORAGE_KEYS.snapshotDeletes) === null
        ? ""
        : " The record of deleted snapshots was kept so they stay deleted.";
    return `The snapshot database could not be cleared, so snapshots in it may remain. The other app data was cleared.${kept}`;
  }
  return cleared.localCleared
    ? "The snapshot database could not be opened, so any snapshots in it remain. None are left in local storage."
    : "The snapshot database could not be cleared. No snapshot was removed.";
}

// Resolves to { ok: false } when the snapshot database kept its data.
async function applyStorageClear(target) {
  if (target !== "all" && target !== "fleetSnapshots") {
    clearStoredData(target);
    return { ok: true };
  }
  return FleetSnapshots.clear((databaseCleared) => {
    // Clearing snapshots alone keeps the local copies if the database kept its own.
    if (target !== "all" && !databaseCleared) return;
    // While the database keeps its data, the record of deletions is still needed.
    clearStoredData(target, databaseCleared ? undefined : "snapshotDeletes");
    if (databaseCleared) AppStorage.clear("snapshotDeletes");
  });
}

// Storage is cleared and the in-memory copies that would write it back are reset
// first, so a later save cannot restore the data the user just cleared.
function clearStoredData(target, keep) {
  if (target !== "all") AppStorage.clear(target);
  else
    AppStorage.OWNED_IDS.filter((id) => id !== keep).forEach(AppStorage.clear);
  if (target === "all" || target === "manualVMs") loadManualVMs();
  if (target === "all" || target === "stats") {
    usageStats = freshUsageStatistics();
    if (typeof updateUsageCounters === "function") updateUsageCounters();
  }
  // The panels that list stored data would otherwise keep showing what was just cleared
  // until the next reload.
  const touches = (key) => target === "all" || target === key;
  if (touches("userRules") && typeof renderUserRulesPanel === "function") {
    renderUserRulesPanel();
  }
  if (
    touches("sizingPolicies") &&
    typeof renderSizingPolicyPanel === "function"
  ) {
    renderSizingPolicyPanel();
  }
  if (touches("filterPresets") && typeof renderPresetsBar === "function") {
    renderPresetsBar();
  }
  if (touches("columnMaps") && typeof renderSavedMappings === "function") {
    renderSavedMappings();
  }
}

let fleetPendingDelete = null;
let fleetBusy = false;

// One snapshot action at a time: a second click before the first has finished would
// act on a list that is about to change.
function runFleetAction(work) {
  if (fleetBusy || storageBusy) {
    const line = document.getElementById("fleetSnapshotStatus");
    if (line) line.textContent = "Still working on the last action.";
    return Promise.resolve();
  }
  fleetBusy = true;
  return work().finally(() => {
    fleetBusy = false;
  });
}

const SNAPSHOT_STORE_FAILURES = {
  unavailable:
    "The snapshot database could not be opened. Only snapshots held in local storage are listed, and a new one is kept there.",
  "newer-version":
    "The snapshot database was written by a newer version of this tool. Reload the page to get it.",
};

// What the user needs to know about where the list came from.
function fleetStoreNotes(held) {
  const notes = [];
  if (held.reason === "local-unreadable") {
    notes.push(
      "Local storage could not be read, so any snapshot held there is not listed.",
    );
  } else if (!held.ok) {
    notes.push(
      `Storage unavailable. ${SNAPSHOT_STORE_FAILURES[held.reason] || "The saved snapshots could not be read. Reload the page to try again."}`,
    );
  } else if (held.store === "local") {
    notes.push(
      "This browser has no snapshot database, so snapshots are kept in local storage.",
    );
  }
  if (held.kept) {
    notes.push(
      held.movable
        ? `${held.kept} of these could not be moved to the snapshot database and stayed in local storage.`
        : `${held.kept} of these stayed in local storage: this browser cannot coordinate tabs, so they are not moved to the snapshot database.`,
    );
  }
  if (held.unread) {
    notes.push(
      `Local storage also holds ${held.unread} item${held.unread === 1 ? "" : "s"} that this version cannot read; not moved and not listed.`,
    );
  }
  return notes.map((note) => `<p>${escapeHtml(note)}</p>`).join("");
}

function fleetListHtml(held) {
  if (!held) return "<li>Reading saved snapshots...</li>";
  if (held.entries.length) return renderFleetSnapshotRows(held.entries);
  if (!held.ok) return "<li>Storage unavailable.</li>";
  return held.unread ? "" : "<li>No snapshots saved.</li>";
}

function snapshotPolicyLabel(entry) {
  const policy = readSizingPolicyRecord(entry.sizingPolicy);
  if (policy === undefined) return "not recorded";
  if (policy === null) return "not used";
  return policy.notUsed
    ? "recorded; the saved policy was not used in full"
    : "recorded";
}

function renderFleetSnapshotRows(entries) {
  // refOf hashes a whole snapshot (seconds for a large one), so only entries that
  // share an id carry it; the id alone names the rest.
  const seen = new Set();
  const shared = new Set();
  entries.forEach((e) => (seen.has(e.id) ? shared : seen).add(e.id));
  return entries
    .map((e) => {
      const id = escapeHtml(e.id);
      const ref = shared.has(e.id) ? FleetSnapshots.refOf(e) : "";
      const armed = fleetPendingDelete === (ref || e.id);
      const which = ref ? `data-snapshot-ref="${escapeHtml(ref)}"` : "";
      return `<li>
          <strong>${escapeHtml(e.name)}</strong>
          <span>${escapeHtml(String(e.rows.length))} ${hasServiceRows(e.rows) ? "rows" : "VMs"}, saved ${escapeHtml(e.takenAt)}</span>
          <span>Sizing policy: ${snapshotPolicyLabel(e)}</span>
          <button type="button" class="btn btn-secondary" data-snapshot-compare="${id}" ${which}>Compare with last run</button>
          <button type="button" class="btn btn-secondary" data-snapshot-export="${id}" ${which}>Export file</button>
          <button type="button" class="btn btn-secondary" data-snapshot-delete="${id}" ${which}>${armed ? "Confirm delete" : "Delete"}</button>
        </li>`;
    })
    .join("");
}

// What the panel last said, so a repaint caused by another tab keeps it.
let fleetShown = /** @type {(string | undefined)[]} */ ([undefined, undefined]);

/**
 * @param {string} [status]
 * @param {string} [detailHtml]
 * @param {() => (() => void)} [keep] called just before the repaint; its result just after
 */
async function renderFleetSnapshotsPanel(status, detailHtml, keep) {
  fleetShown = [status, detailHtml];
  const host = document.getElementById("fleetSnapshotsPanel");
  if (!host) return;
  // The form is usable while the first read, and any move, is still running.
  if (!host.innerHTML) writeFleetPanel(host, null, status, detailHtml);
  // Reads are answered in the order asked, so a later call paints last.
  const held = await FleetSnapshots.list();
  const restore = keep?.();
  writeFleetPanel(host, held, status, detailHtml);
  restore?.();
}

function writeFleetPanel(host, held, status, detailHtml) {
  const typed = /** @type {HTMLInputElement | null} */ (
    document.getElementById("fleetSnapshotName")
  );
  const typedValue = typed ? typed.value : "";
  // Replacing the panel drops the focus and caret of a name being typed.
  const caret =
    typed && document.activeElement === typed
      ? [typed.selectionStart, typed.selectionEnd]
      : null;
  host.innerHTML = `
        <p>Save the results of the last run as a named snapshot in this browser. A snapshot holds the per-VM results, which include the columns you uploaded, plus the providers and the rules the run used.</p>
        <form id="fleetSnapshotForm">
          <label for="fleetSnapshotName">Snapshot name</label>
          <input id="fleetSnapshotName" type="text" maxlength="60" autocomplete="off" value="${escapeHtml(typedValue)}">
          <button type="submit" class="btn btn-secondary">Save snapshot</button>
        </form>
        <p>To move a snapshot to another browser or person, export it as a file and import it there. The file is made and read on this device and is sent nowhere; it holds the same per-VM results as the snapshot, so handle it like the inventory.</p>
        <p>
          <button type="button" class="btn btn-secondary" data-snapshot-import-pick>Import snapshot file</button>
          <input id="fleetSnapshotImportFile" type="file" accept=".json,application/json" hidden>
        </p>
        <p role="status" aria-live="polite" id="fleetSnapshotStatus">${escapeHtml(status || "")}</p>
        ${detailHtml || ""}
        ${held ? fleetStoreNotes(held) : ""}
        <ul>${fleetListHtml(held)}</ul>`;
  if (!caret) return;
  const again = /** @type {HTMLInputElement | null} */ (
    document.getElementById("fleetSnapshotName")
  );
  if (!again) return;
  again.focus();
  again.setSelectionRange(caret[0], caret[1]);
}

// The listed entry a row's button names; a missing ref matches by id alone.
function fleetRowRef(button) {
  return button.getAttribute("data-snapshot-ref") || undefined;
}

function handleFleetSnapshotSubmit(event) {
  const renaming = handleFleetSnapshotImportRename(event);
  if (renaming) return renaming;
  if (!event.target.matches("#fleetSnapshotForm")) return;
  event.preventDefault();
  const name = document.getElementById("fleetSnapshotName")?.value ?? "";
  if (fleetBusy) return runFleetAction(null);
  if (typeof processedResults === "undefined" || !processedResults) {
    return renderFleetSnapshotsPanel(
      "Generate a run before saving a snapshot.",
    );
  }
  const built = FleetSnapshots.build({
    name,
    rows: processedResults,
    providers: window._resultsProviders || [],
    rules: processedResults.userRules || [],
    sizingPolicy: processedResults.sizingPolicy,
  });
  if (!built.ok) {
    const why = {
      empty: "Enter a name for the snapshot.",
      "too-long": "Keep the name to 60 characters.",
    };
    return renderFleetSnapshotsPanel(
      why[built.reason] || "The snapshot could not be built.",
    );
  }
  return runFleetAction(() => saveFleetSnapshot(built.entry));
}

const FALLBACK_NOTE =
  " It is in local storage: the snapshot database could not be opened.";

async function saveFleetSnapshot(entry) {
  const saved = await FleetSnapshots.save(entry);
  if (saved.ok) {
    const painted = renderFleetSnapshotsPanel(
      `Saved "${entry.name}".${saved.fallback ? FALLBACK_NOTE : ""}`,
    );
    refreshSnapshotUsage();
    return painted;
  }
  const why = {
    duplicate: `A snapshot named "${entry.name}" already exists.`,
    quota:
      "This browser has no room for another snapshot. Delete one or clear app data first.",
    changed:
      "Another tab changed the snapshots while this one was saving. Try again.",
    unreadable:
      "Local storage holds snapshot data this version cannot read, and it is not written over. Clear the fleet snapshots row to remove it.",
  };
  return renderFleetSnapshotsPanel(
    why[saved.reason] || "The snapshot could not be saved.",
  );
}

// Text of a file that was refused only because its name is taken; kept until the
// user picks a new name or leaves.
let fleetPendingImportText = null;
// The taken name and the suggested one, so the rename form can be shown again.
let fleetPendingImportOffer = null;

const IMPORT_REFUSALS = {
  "too-large": "That file is larger than the 192 MB this tool imports.",
  "not-json": "That file is not valid JSON.",
  "not-snapshot": "That file is not a fleet snapshot.",
  version:
    "That snapshot file was written by a different version of this tool and is not read.",
  "no-rows": "That snapshot file has no VMs in it.",
  "too-many-rows":
    "That snapshot file has more than the 20,000 VMs this tool imports.",
  "bad-row": "That snapshot file has a row this tool will not read.",
  "bad-providers":
    "That snapshot file lists providers this tool will not read.",
  "bad-rules": "That snapshot file has rules this tool will not read.",
  "bad-policy":
    "That snapshot file has a sizing policy this tool will not read.",
  "bad-date": "That snapshot file has no valid date.",
  empty: "That snapshot file has no name.",
  "too-long": "The snapshot name is longer than 60 characters.",
  quota:
    "This browser has no room for another snapshot. Delete one or clear app data first.",
  changed:
    "Another tab changed the snapshots while this one was importing. Try again.",
  unreadable:
    "Local storage holds snapshot data this version cannot read, and it is not written over. Clear the fleet snapshots row to remove it.",
};

function renderImportRenameHtml(name, suggestion) {
  return `<form id="fleetSnapshotImportForm">
          <p>A snapshot named "${escapeHtml(name)}" already exists, and the file never replaces it. Choose another name to import it as.</p>
          <label for="fleetSnapshotImportName">Import as</label>
          <input id="fleetSnapshotImportName" type="text" maxlength="60" autocomplete="off" value="${escapeHtml(suggestion)}">
          <button type="submit" class="btn btn-secondary">Import with this name</button>
        </form>`;
}

function finishFleetImport(result) {
  if (result.ok) {
    fleetPendingImportText = null;
    fleetPendingImportOffer = null;
    const painted = renderFleetSnapshotsPanel(
      `Imported "${result.entry.name}".${result.fallback ? FALLBACK_NOTE : ""}`,
    );
    refreshSnapshotUsage();
    return painted;
  }
  if (result.reason === "duplicate") {
    fleetPendingImportOffer = {
      name: result.name,
      suggestion: result.suggestion,
    };
    return renderFleetSnapshotsPanel(
      "That snapshot's name is already taken.",
      renderImportRenameHtml(result.name, result.suggestion),
    );
  }
  fleetPendingImportText = null;
  fleetPendingImportOffer = null;
  return renderFleetSnapshotsPanel(
    IMPORT_REFUSALS[result.reason] ||
      "The snapshot file could not be imported.",
  );
}

function handleFleetSnapshotImportFile(event) {
  const input = event.target;
  if (!input.matches("#fleetSnapshotImportFile")) return;
  const file = input.files && input.files[0];
  if (!file) return;
  return runFleetAction(() => importFleetFile(file));
}

function importFleetFile(file) {
  // A new choice replaces whatever an earlier refused file left for the rename form.
  fleetPendingImportText = null;
  fleetPendingImportOffer = null;
  // The file's byte size is the user-facing cap; parseImport re-checks the decoded
  // text length, which can only be smaller.
  if (file.size > FleetSnapshots.MAX_IMPORT_CHARS) {
    return renderFleetSnapshotsPanel(IMPORT_REFUSALS["too-large"]);
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      fleetPendingImportText = text;
      resolve(FleetSnapshots.importText(text).then(finishFleetImport));
    };
    reader.onerror = () =>
      resolve(renderFleetSnapshotsPanel("That file could not be read."));
    reader.readAsText(file);
  });
}

function handleFleetSnapshotImportRename(event) {
  if (!event.target.matches("#fleetSnapshotImportForm")) return false;
  event.preventDefault();
  if (fleetBusy) return runFleetAction(null);
  if (fleetPendingImportText === null) {
    return renderFleetSnapshotsPanel("Choose the file again.");
  }
  const name = document.getElementById("fleetSnapshotImportName")?.value ?? "";
  if (name.trim() === "") {
    // The typed name is empty; the file is fine, so keep it and ask again.
    const offer = fleetPendingImportOffer;
    return renderFleetSnapshotsPanel(
      "Type a name to import the file as.",
      offer ? renderImportRenameHtml(offer.name, offer.suggestion) : "",
    );
  }
  const text = fleetPendingImportText;
  return runFleetAction(() =>
    FleetSnapshots.importText(text, { name }).then(finishFleetImport),
  );
}

const EXPORT_OVER_CAP = {
  "too-many-rows":
    "It has more VMs than this tool imports, so it cannot be imported again.",
  "too-large":
    "It is larger than this tool imports, so it cannot be imported again.",
};

function handleFleetSnapshotExport(event) {
  const button = event.target.closest("[data-snapshot-export]");
  if (!button) return false;
  const id = button.getAttribute("data-snapshot-export");
  const ref = fleetRowRef(button);
  return runFleetAction(async () => {
    const made = await FleetSnapshots.exportEntry(id, ref);
    if (!made.ok) {
      return renderFleetSnapshotsPanel(
        made.reason === "missing"
          ? "That snapshot no longer exists."
          : "Storage unavailable, so the snapshot was not exported.",
      );
    }
    downloadJson(made.text, made.filename);
    const warning = made.overCap ? ` ${EXPORT_OVER_CAP[made.overCap]}` : "";
    return renderFleetSnapshotsPanel(`Exported "${made.filename}".${warning}`);
  });
}

function handleFleetSnapshotImportPick(event) {
  if (!event.target.closest("[data-snapshot-import-pick]")) return false;
  if (fleetBusy) {
    runFleetAction(null);
    return true;
  }
  const input = document.getElementById("fleetSnapshotImportFile");
  if (input) input.click();
  return true;
}

const DIFF_ROW_LIMIT = 50;

function renderSnapshotDiffHtml(diff) {
  const changedCount = diff.changedRows.length;
  const summary = `<p>${changedCount} VM${changedCount === 1 ? "" : "s"} changed, ${diff.summary.changedCells} cell${diff.summary.changedCells === 1 ? "" : "s"} across ${diff.cols.length} compared column${diff.cols.length === 1 ? "" : "s"}.${diff.note ? " " + escapeHtml(diff.note) : ""}</p>`;
  if (changedCount === 0) return `${summary}<p>No compared cell changed.</p>`;
  const body = diff.changedRows
    .slice(0, DIFF_ROW_LIMIT)
    .flatMap((row) =>
      row.cells
        .filter((cell) => cell.changed)
        .map(
          (cell) => `<tr>
            <th scope="row">${escapeHtml(row.key)}</th>
            <td>${escapeHtml(cell.col)}</td>
            <td>${escapeHtml(String(cell.a))}</td>
            <td>${escapeHtml(String(cell.b))}</td>
          </tr>`,
        ),
    )
    .join("");
  const more =
    changedCount > DIFF_ROW_LIMIT
      ? `<p>Showing the first ${DIFF_ROW_LIMIT} of ${changedCount} changed VMs.</p>`
      : "";
  return `${summary}<div class="table-wrapper" tabindex="0" role="region" aria-label="Changes since the snapshot"><table>
          <thead><tr><th scope="col">VM</th><th scope="col">Column</th><th scope="col">Last snapshot</th><th scope="col">Last run</th></tr></thead>
          <tbody>${body}</tbody>
        </table></div>${more}`;
}

const COMPARE_NAME_LIST_LIMIT = 10;

function vmList(names) {
  const shown = names.slice(0, COMPARE_NAME_LIST_LIMIT).join(", ");
  const rest = names.length - COMPARE_NAME_LIST_LIMIT;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

function fleetCompareMessage(result) {
  const pct = Math.round(result.overlap * 100);
  if (result.ok) {
    const left = result.skipped
      ? ` Rows that are not compute were not compared (${result.skipped} across both).`
      : "";
    return `Same estate (${pct}% of VMs in common): ${result.added.length} added, ${result.removed.length} removed.${left}`;
  }
  if (result.reason === "no-vms") {
    return "Neither side has compute rows, so there are no VMs to compare.";
  }
  if (result.reason === "not-keyed") {
    return "This comparison needs every VM to have a unique, non-blank VM Name.";
  }
  const parts = [
    `Different estate (${pct}% of VMs in common, below ${Math.round(FleetSnapshots.MIN_OVERLAP * 100)}%), so no comparison was made.`,
  ];
  if (result.added.length) parts.push(`Added: ${vmList(result.added)}.`);
  if (result.removed.length) parts.push(`Removed: ${vmList(result.removed)}.`);
  parts.push("Save this run as a new snapshot to keep it.");

  return parts.join(" ");
}

function handleFleetSnapshotCompare(event) {
  const button = event.target.closest("[data-snapshot-compare]");
  if (!button) return false;
  const id = button.getAttribute("data-snapshot-compare");
  if (typeof processedResults === "undefined" || !processedResults) {
    return renderFleetSnapshotsPanel("Generate a run to compare against.");
  }
  // Both taken before the read: a run that finishes meanwhile is not the one asked about.
  const results = processedResults;
  const providers = window._resultsProviders || [];
  const ref = fleetRowRef(button);
  return runFleetAction(() => compareWithSnapshot(id, ref, results, providers));
}

async function compareWithSnapshot(id, ref, results, providers) {
  const held = await FleetSnapshots.list();
  const entry = held.entries.find((e) => FleetSnapshots.isEntry(e, id, ref));
  if (!entry) {
    return renderFleetSnapshotsPanel(
      held.ok
        ? "That snapshot no longer exists."
        : "Storage unavailable, so nothing was compared.",
    );
  }
  const identity = FleetSnapshots.compareFleet(entry, results);
  const policy = compareSizingPolicies(
    entry.sizingPolicy,
    results.sizingPolicy,
    "the snapshot",
    "the last run",
  );
  const detail = identity.ok
    ? (policy ? `<p>${escapeHtml(policy.text)}</p>` : "") +
      renderSnapshotDiffHtml(
        diffScenarios(
          {
            results: entry.rows.filter(isComputeRow),
            providers: entry.providers,
            config: null,
          },
          { results: results.filter(isComputeRow), providers, config: null },
        ),
      )
    : "";
  return renderFleetSnapshotsPanel(fleetCompareMessage(identity), detail);
}

function handleFleetSnapshotDelete(event) {
  const other =
    handleFleetSnapshotCompare(event) || handleFleetSnapshotExport(event);
  if (other) return other;
  if (handleFleetSnapshotImportPick(event)) return;
  const button = event.target.closest("[data-snapshot-delete]");
  if (!button) return;
  if (fleetBusy) return runFleetAction(null);
  const id = button.getAttribute("data-snapshot-delete");
  const ref = fleetRowRef(button);
  if (fleetPendingDelete !== (ref || id)) {
    fleetPendingDelete = ref || id;
    // Busy until "Confirm delete" is painted, so a second click cannot beat it.
    return runFleetAction(() => renderFleetSnapshotsPanel());
  }
  fleetPendingDelete = null;
  return runFleetAction(async () => {
    const removed = await FleetSnapshots.remove(id, ref);
    const painted = renderFleetSnapshotsPanel(
      removed.ok ? "Snapshot deleted." : "The snapshot could not be deleted.",
    );
    refreshSnapshotUsage();
    return painted;
  });
}

// Another tab saved, deleted or cleared snapshots.
async function refreshFromOtherTab() {
  if (document.getElementById("fleetSnapshotsPanel")) {
    const renaming = () =>
      /** @type {HTMLInputElement | null} */ (
        document.getElementById("fleetSnapshotImportName")
      );
    const keep = () => {
      const name = renaming();
      const typed = name?.value;
      const focused = document.activeElement;
      const caret =
        name && focused === name
          ? [name.selectionStart, name.selectionEnd]
          : null;
      const button = ["compare", "export", "delete"].find((b) =>
        focused?.hasAttribute?.(`data-snapshot-${b}`),
      );
      const named = (el) =>
        `${el.getAttribute(`data-snapshot-${button}`)}/${el.getAttribute("data-snapshot-ref")}`;
      const was = button ? named(focused) : "";
      return () => {
        const field = renaming();
        if (field && typed !== undefined) field.value = typed;
        if (field && caret) {
          field.focus();
          field.setSelectionRange(caret[0], caret[1]);
        }
        if (!button) return;
        // Matched by value: an id from storage is not safe inside a selector.
        Array.from(
          /** @type {NodeListOf<HTMLElement>} */ (
            document.querySelectorAll(`[data-snapshot-${button}]`)
          ),
        )
          .find((el) => named(el) === was)
          ?.focus();
      };
    };
    await renderFleetSnapshotsPanel(fleetShown[0], fleetShown[1], keep);
  }
  await refreshSnapshotUsage();
}

// Another tab changed or cleared local storage. The copies held in memory are
// reloaded, or the next save here would write back what that tab removed.
function handleStorageFromOtherTab(event) {
  const touched = (id) => event.key === null || event.key === STORAGE_KEYS[id];
  if (touched("manualVMs")) reloadManualVMs();
  if (touched("stats")) {
    usageStats = freshUsageStatistics();
    loadUsageStatistics();
    updateUsageCounters();
  }
  if (document.getElementById("storageManagerPanel")) repaintStoragePanel();
  // Where there is no BroadcastChannel this is the only word of a local save or delete.
  if (touched("fleetSnapshots") || touched("snapshotDeletes")) {
    refreshFromOtherTab();
  }
}

// Repaints manual entry, keeping what is typed in the form. A row under edit is
// dropped from editing: its position may now be another VM.
function reloadManualVMs() {
  loadManualVMs();
  const editing = typeof window._manualEditIndex === "number";
  window._manualEditIndex = null;
  window._manualConfirmClear = false;
  const section = document.getElementById("manualEntrySection");
  if (!section || !section.innerHTML) return;
  const typed = Array.from(section.querySelectorAll("input"), (el) => [
    el.id,
    el.value,
  ]);
  renderManualEntry();
  typed.forEach(([id, value]) => {
    const input = /** @type {HTMLInputElement | null} */ (
      document.getElementById(id)
    );
    if (input) input.value = value;
  });
  if (editing) {
    showToast(
      "The manual VM list changed in another tab, so editing was cancelled.",
      "warning",
    );
  }
}

document.addEventListener("DOMContentLoaded", function () {
  window.addEventListener("storage", handleStorageFromOtherTab);
  if (typeof FleetSnapshots !== "undefined") {
    FleetSnapshots.onRemoteChange(refreshFromOtherTab);
  }
  const host = document.getElementById("storageManagerPanel");
  if (host) {
    host.addEventListener("click", handleStoragePanelClick);
    renderStorageManagerPanel();
  }
  const fleet = document.getElementById("fleetSnapshotsPanel");
  if (fleet) {
    fleet.addEventListener("submit", handleFleetSnapshotSubmit);
    fleet.addEventListener("click", handleFleetSnapshotDelete);
    fleet.addEventListener("change", handleFleetSnapshotImportFile);
    renderFleetSnapshotsPanel();
  }
  // Queued behind the first list, so a move has already happened when it reads.
  if (host) refreshSnapshotUsage();
});
