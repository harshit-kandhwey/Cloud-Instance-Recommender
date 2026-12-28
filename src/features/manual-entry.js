// Manual VM entry: form-based alternative to file upload, feeding the
// same ingestRows() pipeline.

// ─── Manual VM entry ──────────────────────────────────────────────────────────
// Alternative to file upload for small inventories: a form that builds rows
// with canonical headers and feeds the exact same ingestRows() pipeline, so
// region validation, workers, preview, and exports all behave identically.
let manualVMs = [];

function loadManualVMs() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.manualVMs);
    const parsed = stored ? JSON.parse(stored) : [];
    // Elements too: a null or a string in the list would throw when the table
    // reads its fields, or be copied into a row.
    manualVMs = Array.isArray(parsed) ? parsed.filter(isPlainObject) : [];
  } catch {
    manualVMs = [];
  }
}

function saveManualVMs() {
  try {
    localStorage.setItem(STORAGE_KEYS.manualVMs, JSON.stringify(manualVMs));
  } catch (e) {
    console.warn("Could not persist manual VM list:", e);
  }
}

// The row currently being edited, if any. Editing reuses the form above (see the
// "Editing a row" section for why it isn't inline in the table).
function manualEditingRow() {
  const index = window._manualEditIndex;
  return typeof index === "number" &&
    Number.isInteger(index) &&
    manualVMs[index]
    ? manualVMs[index]
    : null;
}

// Field definitions for the current page's providers. Region inputs are
// sticky: they keep the last-entered value across adds.
function manualFieldDefs() {
  const editing = manualEditingRow();
  /** @type {{ key: string, label: string, type: string, placeholder?: string, list?: string, provider?: string, value?: string, options?: string[] }[]} */
  const defs = [
    {
      key: "VM Name",
      label: "VM Name",
      type: "text",
      placeholder: "web-server-01",
    },
    {
      key: "CPU Count",
      label: "CPU Count *",
      type: "number",
      placeholder: "4",
    },
    {
      key: "Memory (GB)",
      label: "Memory (GB) *",
      type: "number",
      placeholder: "16",
    },
    {
      key: "CPU Utilization",
      label: "CPU Util %",
      type: "number",
      placeholder: "45",
    },
    {
      key: "Memory Utilization",
      label: "Mem Util %",
      type: "number",
      placeholder: "60",
    },
  ];
  window._manualRegionDefaults = window._manualRegionDefaults || {};
  for (const provider of getPageProviders()) {
    const key = InstanceSelectorFactory.getProviderRegionColumn(provider);
    defs.push({
      key,
      label: key,
      type: "text",
      list: `manualRegions_${provider}`,
      provider,
      value:
        window._manualRegionDefaults[key] ||
        InstanceSelectorFactory.getProviderDefaultRegion(provider),
    });
  }

  // After the regions so the existing field positions do not move. A closed list,
  // so a typo is unselectable; the options are the engine's own vocabulary.
  defs.push({
    key: "Criticality",
    label: "Criticality",
    type: "select",
    options: manualCriticalityOptions(),
  });
  // A node pool's own columns, last for the same reason. Blank Resource Type is a VM.
  defs.push(
    {
      key: RESOURCE_TYPE_COLUMN,
      label: "Resource Type (blank = VM)",
      type: "select",
      options: ["kubernetes", "database"],
    },
    {
      key: NODE_COUNT_COLUMN,
      label: "Node Count",
      type: "number",
      placeholder: "node pools only",
    },
    {
      key: CLUSTER_NAME_COLUMN,
      label: "Cluster Name",
      type: "text",
      placeholder: "node pools only",
    },
    {
      key: DB_ENGINE_COLUMN,
      label: "DB Engine (databases)",
      type: "select",
      options: ["PostgreSQL", "MySQL", "SQL Server"],
    },
    {
      key: DB_EDITION_COLUMN,
      label: "DB Edition (SQL Server)",
      type: "select",
      options: ["Express", "Web", "Standard", "Enterprise"],
    },
    {
      key: DB_HA_COLUMN,
      label: "High Availability (databases)",
      type: "select",
      options: ["Yes", "No"],
    },
  );

  // Editing overrides every default, including the sticky region — the point is
  // to see the row as it is, not as a new row would start.
  if (editing) {
    for (const def of defs) def.value = editing[def.key] || "";
  }
  return defs;
}

// The engine's recognised Criticality values, capitalised for display. Read live so
// the dropdown cannot offer a value the hygiene check would flag.
function manualCriticalityOptions() {
  const recognized =
    (typeof RuleEngine !== "undefined" &&
      RuleEngine.RECOGNIZED &&
      RuleEngine.RECOGNIZED.criticality) ||
    [];
  return recognized.map((v) => v.charAt(0).toUpperCase() + v.slice(1));
}

function toggleManualEntry() {
  const section = document.getElementById("manualEntrySection");
  if (!section) return;
  if (section.classList.contains("hidden")) {
    loadManualVMs();
    renderManualEntry();
    section.classList.remove("hidden");
  } else {
    section.classList.add("hidden");
  }
}

function renderManualEntry() {
  const section = document.getElementById("manualEntrySection");
  if (!section) return;
  const defs = manualFieldDefs();

  const inputs = defs
    .map((d, i) => {
      const listAttr = d.list ? ` list="${d.list}"` : "";
      const valueAttr = d.value ? ` value="${escapeHtml(d.value)}"` : "";
      const control = d.options
        ? `<select id="manual_${i}" class="form-control inl-5e7cdbf3"><option value="">—</option>${d.options
            .map(
              (o) =>
                `<option value="${escapeHtml(o)}"${o === d.value ? " selected" : ""}>${escapeHtml(o)}</option>`,
            )
            .join("")}</select>`
        : `<input id="manual_${i}" type="${d.type}"${listAttr}${valueAttr} placeholder="${escapeHtml(d.placeholder || "")}" class="form-control inl-5e7cdbf3" />`;
      return `
      <div class="inl-32bee059">
        <label class="inl-bd856761" for="manual_${i}">${escapeHtml(d.label)}</label>
        ${control}
      </div>`;
    })
    .join("");

  // Region autocomplete from the loaded manifests (best effort)
  const datalists = getPageProviders()
    .map((provider) => {
      let regions = [];
      try {
        const selector =
          window._prewarmedSelectors[provider] ||
          InstanceSelectorFactory.createSelector(provider);
        window._prewarmedSelectors[provider] = selector;
        regions = selector.getAllAvailableRegionKeys();
      } catch {
        regions = [];
      }
      return `<datalist id="manualRegions_${provider}">${regions
        .map((r) => `<option value="${escapeHtml(r)}"></option>`)
        .join("")}</datalist>`;
    })
    .join("");

  const regionCols = getPageProviders().map((p) =>
    InstanceSelectorFactory.getProviderRegionColumn(p),
  );
  const listCols = ["VM Name", "CPU Count", "Memory (GB)", ...regionCols];
  const listHtml = manualVMs.length
    ? `<div class="inl-753c7492">
        <table class="inl-1cf2b7de">
          <thead><tr>${listCols
            .map((c) => `<th class="inl-50920e1c">${escapeHtml(c)}</th>`)
            .join("")}<th></th></tr></thead>
          <tbody>${manualVMs
            .map((vm, i) => {
              const beingEdited = i === window._manualEditIndex;
              // inl-f99adf42 is the info background, which marks the row under edit.
              const rowClass = beingEdited ? ' class="inl-f99adf42"' : "";
              return `<tr${rowClass}>${listCols
                .map(
                  (c) =>
                    `<td class="inl-525a655e">${escapeHtml(vm[c] || "")}</td>`,
                )
                .join(
                  "",
                )}<td class="inl-97161940"><button class="inl-da56a434"${actionAttrs("click", "manualEditVM", [i])} aria-label="Edit VM ${i + 1}" title="Edit this row in the form above">✏️</button> <button class="inl-7cdc38ea"${actionAttrs("click", "manualRemoveVM", [i])} aria-label="Remove VM ${i + 1}" title="Remove">✕</button></td></tr>`;
            })
            .join("")}</tbody>
        </table>
      </div>`
    : `<p class="inl-7fdb9de7">No VMs added yet — fill the fields and click Add VM.</p>`;

  const editing = manualEditingRow();

  // Copies: add N near-identical VMs at once, numbered from the base name.
  const copiesField = editing
    ? ""
    : `
      <div class="inl-32bee059">
        <label class="inl-bd856761" for="manualCopies">Copies</label>
        <input id="manualCopies" type="number" min="1" max="${MANUAL_MAX_COPIES}" value="1" class="form-control inl-81e4a011" title="Add this many VMs at once, numbered from the name above" />
      </div>`;

  const formButtons = editing
    ? `<button class="btn btn-primary inl-b38eac4a"${actionAttrs("click", "manualSaveEdit")}>💾 Save changes</button>
       <button class="btn btn-secondary inl-b38eac4a"${actionAttrs("click", "manualCancelEdit")}>Cancel</button>`
    : `<button class="btn btn-secondary inl-b38eac4a"${actionAttrs("click", "manualAddVM")}>➕ Add VM</button>`;

  const clearButton = window._manualConfirmClear
    ? `<button class="btn btn-secondary inl-cf141049"${actionAttrs("click", "manualClearVMs")}>🗑️ Really remove all ${manualVMs.length}?</button>
       <button class="btn btn-secondary inl-398932ea"${actionAttrs("click", "manualCancelClear")}>Keep them</button>`
    : `<button class="btn btn-secondary inl-398932ea"${actionAttrs("click", "manualConfirmClear")}>🗑️ Clear all</button>`;

  // Apply is withheld mid-edit: it reads the saved list, so an unsaved edit would
  // ingest the row's OLD values. Save or Cancel first.
  const applyButtons =
    manualVMs.length && !editing
      ? `<button class="btn btn-primary inl-398932ea"${actionAttrs("click", "manualApplyVMs")}>✅ Use these ${manualVMs.length} VM(s)</button>
       ${clearButton}`
      : "";

  section.innerHTML = `
    <div class="stats-info">
      <p><strong>✍️ Manual VM Entry</strong></p>
      <p class="inl-1a752b01">${
        editing
          ? "Editing the highlighted row — change the fields and save."
          : "Handy for a few VMs — for large inventories use the file upload above. ENV/OS/Workload/Compliance defaults from Advanced Filtering apply to all rows."
      }</p>
      <div class="inl-c8893f69">
        ${inputs}
        ${copiesField}
        ${formButtons}
      </div>
      ${listHtml}
      ${applyButtons}
    </div>
    ${datalists}
  `;
}

// Enough to describe a cluster, few enough that a mistyped 1000 cannot lock the
// page up building rows nobody wanted.
const MANUAL_MAX_COPIES = 50;

// Reads the form. Returns null (having said why) when it does not describe a VM.
function readManualForm() {
  const defs = manualFieldDefs();
  const row = {};
  defs.forEach((d, i) => {
    const input = document.getElementById(`manual_${i}`);
    row[d.key] = input ? String(input.value || "").trim() : "";
  });

  const cpu = parseFloat(row["CPU Count"]);
  const memory = parseFloat(row["Memory (GB)"]);
  if (isNaN(cpu) || cpu <= 0 || isNaN(memory) || memory <= 0) {
    showToast(
      "Please enter a CPU Count and Memory (GB) greater than 0.",
      "warning",
    );
    return null;
  }
  const count = isNodePoolRow(row) ? readNodeCount(row) : null;
  if (count?.why) {
    showToast(`${count.why}. A node pool needs one.`, "warning");
    return null;
  }
  return { row, defs };
}

function manualAddVM() {
  const read = readManualForm();
  if (!read) return;
  const { row, defs } = read;

  const copiesInput = document.getElementById("manualCopies");
  const requested = copiesInput ? parseInt(copiesInput.value, 10) : 1;
  const copies = Math.min(
    Math.max(Number.isFinite(requested) ? requested : 1, 1),
    MANUAL_MAX_COPIES,
  );

  const base = row["VM Name"] || `vm-${manualVMs.length + 1}`;
  for (let n = 1; n <= copies; n++) {
    // A single VM keeps the name exactly as typed — suffixing a lone "web-01"
    // into "web-01-01" would be surprising.
    const name = copies === 1 ? base : `${base}-${String(n).padStart(2, "0")}`;
    manualVMs.push({ ...row, "VM Name": name });
  }
  saveManualVMs();

  // Region values stay sticky for the next add; the rest reset
  defs.forEach((d) => {
    if (d.provider) window._manualRegionDefaults[d.key] = row[d.key];
  });

  if (copies > 1) {
    showToast(
      `Added ${copies} VMs, ${base}-01 to ${base}-${String(copies).padStart(2, "0")}`,
      "success",
    );
  }

  renderManualEntry();
  const firstInput = document.getElementById("manual_0");
  if (firstInput && firstInput.focus) firstInput.focus();
}

// ─── Editing a row ───────────────────────────────────────────────────────────
// Edited in the form above (prefilled), not inline in the table, so the
// CPU/memory validation and region autocomplete live in one place, not two.

function manualEditVM(index) {
  if (!manualVMs[index]) return;
  window._manualEditIndex = index;
  renderManualEntry();
  const firstInput = document.getElementById("manual_0");
  if (firstInput && firstInput.focus) firstInput.focus();
}

function manualSaveEdit() {
  const index = window._manualEditIndex;
  if (typeof index !== "number" || !Number.isInteger(index)) return;
  if (!manualVMs[index]) return;

  const read = readManualForm();
  if (!read) return; // invalid — stay in edit mode rather than discarding it

  manualVMs[index] = read.row;
  window._manualEditIndex = null;
  saveManualVMs();
  renderManualEntry();
  showToast("Row updated", "success");
}

function manualCancelEdit() {
  window._manualEditIndex = null;
  renderManualEntry();
}

function manualRemoveVM(index) {
  // Removing the row under edit would leave the form editing a row that no
  // longer exists; removing one BEFORE it would leave it editing the wrong one.
  const editIndex = window._manualEditIndex;
  if (typeof editIndex === "number" && Number.isInteger(editIndex)) {
    if (index === editIndex) window._manualEditIndex = null;
    else if (index < editIndex) window._manualEditIndex = editIndex - 1;
  }
  manualVMs.splice(index, 1);
  saveManualVMs();
  renderManualEntry();
}

// Two-step, in place. The native confirm() blocks the page and cannot be themed;
// the rest of the app stopped using it in 3.5.
function manualConfirmClear() {
  if (!manualVMs.length) return;
  window._manualConfirmClear = true;
  renderManualEntry();
}

function manualCancelClear() {
  window._manualConfirmClear = false;
  renderManualEntry();
}

function manualClearVMs() {
  if (!manualVMs.length) return;
  manualVMs = [];
  window._manualEditIndex = null;
  window._manualConfirmClear = false;
  saveManualVMs();
  renderManualEntry();
}

// Feeds the manual list into the shared pipeline (canonical headers, so
// mapping is a no-op and everything downstream behaves like an upload)
function manualApplyVMs() {
  if (!manualVMs.length) {
    showToast("Add at least one VM first.", "warning");
    return;
  }
  // The button is withheld mid-edit, but say so rather than relying on that:
  // this reads the SAVED list, so an unsaved edit would be silently discarded.
  if (manualEditingRow()) {
    showToast(
      "Save or cancel the row you are editing first — its changes are not in the list yet.",
      "warning",
    );
    return;
  }

  // Clear prior ingest state so a leftover workbook sheet-picker can't later
  // replace these manual rows with one of its sheets.
  claimIngest();
  resetIngestState();
  window._ingestLabel = "Manual entry applied";

  const fileInput = document.getElementById("csvFile");
  if (fileInput) fileInput.value = "";
  // The node pool and database columns appear only once a row uses them, so a list of
  // VMs keeps its export as it was.
  const serviceOnly = [
    RESOURCE_TYPE_COLUMN,
    NODE_COUNT_COLUMN,
    CLUSTER_NAME_COLUMN,
    DB_ENGINE_COLUMN,
    DB_EDITION_COLUMN,
    DB_HA_COLUMN,
  ];
  const headers = manualFieldDefs()
    .map((d) => d.key)
    .filter((k) => !serviceOnly.includes(k) || manualVMs.some((vm) => vm[k]));
  ingestRows(
    headers,
    manualVMs.map((vm) => ({ ...vm })),
  );
}
