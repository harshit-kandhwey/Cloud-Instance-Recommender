// The sizing policy editor: the page-only UI over sizing-policy.js. Rendered from JS
// into #sizingPolicyPanel so the four tool pages cannot drift, and every option comes
// from the policy vocabulary, so it cannot offer a value the engine does not read.

// Reset is two-step in place: the first press arms the button, the second resets.
let sizingResetArmed = false;
// The form differs from what a run reads; cancelling a reset must say so again.
let sizingFormUnsaved = false;
const SIZING_UNSAVED_TEXT =
  "Not saved yet: a run still uses the policy last saved.";

const SIZING_RESET_LABEL = "Reset to shipped defaults";
const SIZING_VETO_LABELS = {
  peakMin: "Peak at or above (%)",
  p95Max: "p95 above (%)",
};

function sizingStatisticLabel(statistic) {
  return (
    (typeof UTILIZATION_STATISTICS !== "undefined" &&
      UTILIZATION_STATISTICS[statistic]?.label) ||
    statistic
  );
}

// One entry per editable cell. Drawing and reading the form both walk this list, so a
// cell cannot be shown and then left out of the save.
function sizingPolicyFields() {
  const vocab = sizingPolicyVocabulary();
  const cells = (group, keys) =>
    keys.map((key, i) => ({ id: `sp-${group}-${i}`, group, key }));
  return [
    ...cells("criticality", vocab.criticality),
    ...cells("workload", vocab.workload),
    ...cells("envCeiling", vocab.envClasses),
    { id: "sp-memoryCeiling", group: "memoryCeiling", key: "" },
    ...cells("veto", SIZING_VETO_KEYS),
  ];
}

// Vocabulary keys are lower case; initialisms read wrong with only a first capital.
const SIZING_NAME_WORDS = {
  sql: "SQL",
  "sql server": "SQL server",
  mssql: "MSSQL",
  sqlserver: "SQLServer",
  nosql: "NoSQL",
  ml: "ML",
  ai: "AI",
  "ml/ai": "ML/AI",
  gpu: "GPU",
  hpc: "HPC",
  sap: "SAP",
  "ci/cd": "CI/CD",
};
const sizingName = (key) =>
  Object.prototype.hasOwnProperty.call(SIZING_NAME_WORDS, key)
    ? SIZING_NAME_WORDS[key]
    : key.charAt(0).toUpperCase() + key.slice(1);

function sizingFieldLabel(field) {
  if (field.group === "memoryCeiling") return "Memory held at or below";
  if (field.group === "veto") {
    return SIZING_VETO_LABELS[field.key] || field.key;
  }
  const name = sizingName(field.key);
  if (field.group !== "envCeiling") return name;
  return `${name} (${RuleEngine.RECOGNIZED.envClasses[field.key].join(", ")})`;
}

// A SQL Server name follows Database when unlisted, so it needs a choice of its own.
function sizingFollowsDatabase(field) {
  return (
    field.group === "workload" && RuleEngine.SQL_WORKLOADS.includes(field.key)
  );
}

// What a policy puts in one cell. Drawing and filling the form both ask here.
function sizingFieldValue(field, policy) {
  if (field.group === "veto") return String(policy.veto[field.key]);
  if (field.group === "memoryCeiling") return policy.memoryCeiling;
  if (Object.prototype.hasOwnProperty.call(policy[field.group], field.key)) {
    return policy[field.group][field.key];
  }
  // A workload the policy does not list raises nothing, which is what the lowest
  // statistic does too.
  return sizingFollowsDatabase(field) ? "" : SIZING_STATISTIC_LADDER[0];
}

function sizingFieldHtml(field, policy) {
  const label = `<label for="${field.id}">${escapeHtml(sizingFieldLabel(field))}</label>`;
  const edited =
    actionAttrs("input", "markSizingPolicyEdited") +
    ' aria-describedby="sizingPolicyStatus"';
  const current = sizingFieldValue(field, policy);
  if (field.group === "veto") {
    return `<div class="policy-field">${label}<input type="number" id="${field.id}" class="form-control" min="1" max="100" step="any" value="${escapeHtml(current)}"${edited} /></div>`;
  }
  const inherit = sizingFollowsDatabase(field)
    ? `<option value=""${current === "" ? " selected" : ""}>Same as Database</option>`
    : "";
  const options = SIZING_STATISTIC_LADDER.map(
    (s) =>
      `<option value="${s}"${s === current ? " selected" : ""}>${escapeHtml(sizingStatisticLabel(s))}</option>`,
  ).join("");
  return `<div class="policy-field">${label}<select id="${field.id}" class="form-control"${edited}>${inherit}${options}</select></div>`;
}

// What the values on screen are, in words. Anything stored but not used is named.
function sizingPolicySourceText(found) {
  if (!found.readable) {
    return "Browser storage cannot be read, so these are the shipped defaults and a change cannot be saved.";
  }
  if (found.problems.length) {
    return `The saved policy could not be used in full: ${found.problems.join("; ")}. What it covers shows the shipped defaults, which a run uses too. Save or reset to replace it.`;
  }
  return found.saved
    ? "Showing the policy saved for this page."
    : "Showing the shipped defaults; nothing is saved for this page.";
}

function showSizingPolicySource(found) {
  const el = document.getElementById("sizingPolicySource");
  if (!el) return;
  el.textContent = sizingPolicySourceText(found);
  el.style.color =
    !found.readable || found.problems.length
      ? "var(--red-strong)"
      : "var(--text-soft)";
}

function sizingChoiceText({ cpu, memory }) {
  return `CPU ${sizingStatisticLabel(cpu)}, memory ${sizingStatisticLabel(memory)}`;
}

// What each ENV and Criticality would be sized on with the values on screen. A cell
// that differs from the stored policy also says what a run uses now.
function renderSizingPolicyPreview() {
  const host = document.getElementById("sizingPolicyPreview");
  if (!host) return;
  const draft = normalizeSizingPolicy(readSizingPolicyForm()).value;
  const saved = loadSizingPolicy();
  const workload =
    /** @type {HTMLSelectElement | null} */ (
      document.getElementById("sp-previewWorkload")
    )?.value || "";
  const vocab = sizingPolicyVocabulary();
  const title = (name) => name.charAt(0).toUpperCase() + name.slice(1);
  let changed = false;
  const cell = (criticality, envClass) => {
    const row = {
      env: RuleEngine.RECOGNIZED.envClasses[envClass][0],
      criticality,
      workload,
    };
    const next = sizingChoiceText(resolvePolicyStatistic(row, draft));
    const now = sizingChoiceText(resolvePolicyStatistic(row, saved));
    if (next === now) return `<td>${escapeHtml(next)}</td>`;
    changed = true;
    return `<td>${escapeHtml(next)}<span class="policy-preview-now">a run uses ${escapeHtml(now)}</span></td>`;
  };
  const head = vocab.envClasses
    .map((e) => `<th scope="col">${escapeHtml(title(e))}</th>`)
    .join("");
  const body = vocab.criticality
    .map(
      (c) =>
        `<tr><th scope="row">${escapeHtml(title(c))}</th>${vocab.envClasses.map((e) => cell(c, e)).join("")}</tr>`,
    )
    .join("");
  const note = changed
    ? "Includes unsaved selections. Where a cell also says what a run uses, that applies until you save."
    : "These are also what a run uses now.";
  host.innerHTML = `<p class="inl-9e383735">${note}</p><table class="policy-preview"><thead><tr><th scope="col">Criticality</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function sizingPreviewHtml() {
  const options = sizingPolicyVocabulary()
    .workload.map(
      (w) =>
        `<option value="${escapeHtml(w)}">${escapeHtml(sizingName(w))}</option>`,
    )
    .join("");
  return `<fieldset class="policy-group"><legend>Preview</legend><p class="inl-9e383735">The statistic a row would be sized on with the selections above, saved or not. A row with no reading for it falls back, and its <strong>Sized On</strong> says so.</p><div class="policy-field"><label for="sp-previewWorkload">Preview for workload</label><select id="sp-previewWorkload" class="form-control"${actionAttrs("change", "renderSizingPolicyPreview")}><option value="">None given</option>${options}</select></div><div id="sizingPolicyPreview"></div></fieldset>`;
}

function renderSizingPolicyPanel() {
  const host = document.getElementById("sizingPolicyPanel");
  if (!host) return;
  sizingResetArmed = false;
  // A redraw shows what is stored, so nothing on screen is unsaved.
  sizingFormUnsaved = false;
  const found = inspectSizingPolicy();
  const fields = sizingPolicyFields();
  const grid = (list) =>
    `<div class="policy-grid">${list.map((f) => sizingFieldHtml(f, found.policy)).join("")}</div>`;
  // Most workloads raise nothing, so only those that do are shown until asked.
  const idle = (f) =>
    f.group === "workload" &&
    ["", SIZING_STATISTIC_LADDER[0]].includes(
      String(sizingFieldValue(f, found.policy)),
    );
  const group = (name, legend, help) => {
    const own = fields.filter((f) => f.group === name);
    const rest = own.filter(idle);
    const more = rest.length
      ? `<details class="policy-more"><summary>${rest.length} more that raise nothing of their own</summary>${grid(rest)}</details>`
      : "";
    return `<fieldset class="policy-group" id="sp-group-${name}"><legend>${legend}</legend><p class="inl-9e383735">${help}</p>${grid(own.filter((f) => !idle(f)))}${more}</fieldset>`;
  };

  host.innerHTML = `
    <p class="inl-9e383735">Which utilization statistic each row is sized on when <strong>Size against</strong> is set to the per-row policy. Criticality and Workload each name one, the higher wins, then the row's ENV caps it. Changes apply once saved, on the next Generate.</p>
    <p class="inl-9e383735" id="sizingPolicySource"></p>
    ${sizingPacksHtml()}
    ${group("criticality", "By Criticality", "A blank or unrecognised Criticality counts as medium.")}
    ${group("workload", "Workload minimum", `${escapeHtml(sizingStatisticLabel(SIZING_STATISTIC_LADDER[0]))} raises nothing.`)}
    ${group("envCeiling", "ENV cap", "A blank or unrecognised ENV is capped like production.")}
    ${sizingAdvancedToggleHtml()}
    ${group("memoryCeiling", "Memory", "Memory is rarely bursty, so it can be held below CPU.")}
    ${group("veto", "Safety veto", "Holds a downsize for review when that dimension's readings reach these.")}
    ${sizingPreviewHtml()}
    <div class="inl-02efed96">
      <button type="button" class="btn btn-primary"${actionAttrs("click", "saveSizingPolicyFromForm")}>Save policy</button>
      <button type="button" class="btn btn-secondary" id="sizingPolicyReset"${actionAttrs("click", "resetSizingPolicyToDefaults")}${actionAttrs("blur", "disarmSizingPolicyReset")}>${SIZING_RESET_LABEL}</button>
      <button type="button" class="btn btn-secondary"${actionAttrs("click", "exportSizingPolicy")}>Export policy</button>
      <button type="button" class="btn btn-secondary"${actionAttrs("click", "pickSizingPolicyFile")}>Import policy</button>
      <input type="file" id="sizingPolicyImportFile" accept=".json,application/json" hidden${actionAttrs("change", "handleSizingPolicyImportFile", [], { self: true })} />
    </div>
    <span class="inl-59fa21c5" id="sizingPolicyStatus" role="status" aria-live="polite"></span>`;
  showSizingPolicySource(found);
  showSizingAdvanced(sizingAdvancedDiffers(found.policy), found.policy);
  renderSizingPolicyPreview();
}

function sizingPacksHtml() {
  const options = SIZING_POLICY_PACKS.map(
    (p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`,
  ).join("");
  return `<fieldset class="policy-group"><legend>Policy packs</legend><div class="policy-field"><label for="sp-pack">Start from a pack</label><select id="sp-pack" class="form-control" aria-describedby="sizingPolicyPackText"${actionAttrs("change", "showSizingPackText")}>${options}</select></div><p class="inl-9e383735" id="sizingPolicyPackText">${escapeHtml(SIZING_POLICY_PACKS[0].text)}</p><button type="button" class="btn btn-secondary"${actionAttrs("click", "applySizingPolicyPack")}>Load into form</button></fieldset>`;
}

function selectedSizingPack() {
  const id = /** @type {HTMLSelectElement | null} */ (
    document.getElementById("sp-pack")
  )?.value;
  return SIZING_POLICY_PACKS.find((p) => p.id === id) || SIZING_POLICY_PACKS[0];
}

function showSizingPackText() {
  const el = document.getElementById("sizingPolicyPackText");
  if (el) el.textContent = selectedSizingPack().text;
}

// Fills the form; only Save stores it.
function applySizingPolicyPack() {
  const pack = selectedSizingPack();
  disarmSizingPolicyReset();
  fillSizingPolicyForm(pack.policy());
  setSizingPolicyStatus(
    `Loaded "${pack.name}" into the form, not saved yet: check the preview, then press Save policy.`,
    false,
  );
}

function sizingAdvancedToggleHtml() {
  const what = SIZING_ADVANCED_CONTROLS.map((c) => c.label).join(", ");
  return `<p class="inl-9e383735"><label><input type="checkbox" id="sizingPolicyAdvanced"${actionAttrs("change", "toggleSizingAdvanced")} /> Show advanced settings (${escapeHtml(what)})</label> <span id="sizingPolicyAdvancedNote"></span></p>`;
}

function sizingAdvancedDiffers(policy) {
  return SIZING_ADVANCED_CONTROLS.some(
    ({ group }) =>
      JSON.stringify(policy[group]) !==
      JSON.stringify(DEFAULT_SIZING_POLICY[group]),
  );
}

// Hiding never changes a value, so a hidden setting that is not the shipped one is said.
function showSizingAdvanced(show, policy) {
  const box = /** @type {HTMLInputElement | null} */ (
    document.getElementById("sizingPolicyAdvanced")
  );
  if (box) box.checked = show;
  for (const { group } of SIZING_ADVANCED_CONTROLS) {
    const el = document.getElementById(`sp-group-${group}`);
    if (el) el.hidden = !show;
  }
  const note = document.getElementById("sizingPolicyAdvancedNote");
  if (note) {
    note.textContent =
      !show && sizingAdvancedDiffers(policy)
        ? "Hidden settings differ from the shipped defaults and still apply."
        : "";
  }
}

function toggleSizingAdvanced() {
  const box = /** @type {HTMLInputElement | null} */ (
    document.getElementById("sizingPolicyAdvanced")
  );
  showSizingAdvanced(Boolean(box?.checked), readSizingPolicyForm());
}

function setSizingPolicyStatus(msg, ok) {
  const el = document.getElementById("sizingPolicyStatus");
  if (!el) return;
  el.textContent = msg || "";
  el.style.color = ok === false ? "var(--red-strong)" : "var(--good-strong)";
}

function disarmSizingPolicyReset() {
  if (!sizingResetArmed) return;
  sizingResetArmed = false;
  const btn = document.getElementById("sizingPolicyReset");
  if (btn) btn.textContent = SIZING_RESET_LABEL;
  setSizingPolicyStatus(sizingFormUnsaved ? SIZING_UNSAVED_TEXT : "", false);
}

// A run reads the stored policy, not the form, so an unsaved edit is said.
function markSizingPolicyEdited() {
  sizingFormUnsaved = true;
  disarmSizingPolicyReset();
  setSizingPolicyStatus(SIZING_UNSAVED_TEXT, false);
  renderSizingPolicyPreview();
}

function readSizingPolicyForm() {
  const policy = {
    v: SIZING_POLICY_VERSION,
    criticality: {},
    workload: {},
    envCeiling: {},
    memoryCeiling: "",
    veto: {},
  };
  for (const { id, group, key } of sizingPolicyFields()) {
    const el = /** @type {HTMLInputElement | null} */ (
      document.getElementById(id)
    );
    const value = el ? el.value : "";
    if (group === "memoryCeiling") {
      policy.memoryCeiling = value;
    } else if (group === "veto") {
      // Blank stays blank: Number("") is 0, and the message would name a value
      // nobody typed.
      policy.veto[key] = value.trim() === "" ? value : Number(value);
    } else if (
      group !== "workload" ||
      (value !== "" && RuleEngine.SQL_WORKLOADS.includes(key)) ||
      (value !== SIZING_STATISTIC_LADDER[0] &&
        !RuleEngine.SQL_WORKLOADS.includes(key)) ||
      // A shipped minimum is restored on load unless it is overridden explicitly.
      Object.prototype.hasOwnProperty.call(DEFAULT_SIZING_POLICY.workload, key)
    ) {
      // Left unlisted otherwise, so saving the defaults stores exactly the defaults.
      policy[group][key] = value;
    }
  }
  return policy;
}

// Marks the threshold boxes a rejected save names, and returns the problems in the
// words the form uses.
function showSizingPolicyProblems(problems) {
  let first = null;
  for (const field of sizingPolicyFields()) {
    if (field.group !== "veto") continue;
    const el = document.getElementById(field.id);
    if (!el) continue;
    const bad = problems.some((p) => p.startsWith(`veto.${field.key}:`));
    el.setAttribute("aria-invalid", String(bad));
    if (bad && !first) first = el;
  }
  if (first) {
    // A hidden box cannot take focus.
    showSizingAdvanced(true, readSizingPolicyForm());
    first.focus();
  }
  return problems.map((p) =>
    SIZING_VETO_KEYS.reduce(
      (text, k) => text.replace(`veto.${k}`, SIZING_VETO_LABELS[k] || k),
      p,
    ),
  );
}

function sizingStorageFailure(reason) {
  return reason === "quota"
    ? "browser storage is full. Clear stored data in Browser Storage, then try again."
    : "browser storage is unavailable.";
}

function saveSizingPolicyFromForm() {
  disarmSizingPolicyReset();
  const result = saveSizingPolicy(readSizingPolicyForm());
  const problems = showSizingPolicyProblems(result.problems);
  if (!result.ok) {
    setSizingPolicyStatus(
      result.reason === "invalid"
        ? `Not saved. Fix: ${problems.join("; ")}.`
        : `Not saved: ${sizingStorageFailure(result.reason)}`,
      false,
    );
    return;
  }
  // The fields are not redrawn, so keyboard focus stays on Save.
  sizingFormUnsaved = false;
  showSizingPolicySource(inspectSizingPolicy());
  renderSizingPolicyPreview();
  setSizingPolicyStatus(
    "Saved for this page. It applies on the next Generate with Size against set to the per-row policy.",
    true,
  );
  if (typeof renderStorageManagerPanel === "function") {
    renderStorageManagerPanel();
  }
}

function resetSizingPolicyToDefaults() {
  if (!sizingResetArmed) {
    sizingResetArmed = true;
    const btn = document.getElementById("sizingPolicyReset");
    if (btn) btn.textContent = "Confirm reset";
    setSizingPolicyStatus(
      "Press Confirm reset to replace this page's policy with the shipped defaults.",
      false,
    );
    return;
  }
  const result = removeSizingPolicy();
  if (!result.ok) {
    disarmSizingPolicyReset();
    setSizingPolicyStatus(
      `Not reset: ${sizingStorageFailure(result.reason)}`,
      false,
    );
    return;
  }
  // Redraw first (it rebuilds the status element), then report on the new one.
  renderSizingPolicyPanel();
  document.getElementById("sizingPolicyReset")?.focus();
  setSizingPolicyStatus("Reset to the shipped defaults.", true);
  if (typeof renderStorageManagerPanel === "function") {
    renderStorageManagerPanel();
  }
}

// Puts a whole policy on the form. Nothing is stored: that stays Save's job.
function fillSizingPolicyForm(policy) {
  for (const field of sizingPolicyFields()) {
    const el = /** @type {HTMLInputElement | null} */ (
      document.getElementById(field.id)
    );
    if (!el) continue;
    el.value = sizingFieldValue(field, policy);
    if (field.group === "veto") el.setAttribute("aria-invalid", "false");
  }
  sizingFormUnsaved = true;
  const box = /** @type {HTMLInputElement | null} */ (
    document.getElementById("sizingPolicyAdvanced")
  );
  showSizingAdvanced(
    Boolean(box?.checked) || sizingAdvancedDiffers(policy),
    policy,
  );
  renderSizingPolicyPreview();
}

// The file holds the policy a run uses, never the unsaved form.
function exportSizingPolicy() {
  disarmSizingPolicyReset();
  const found = inspectSizingPolicy();
  if (!found.readable) {
    setSizingPolicyStatus(
      "Not exported: browser storage cannot be read, so the saved policy is unknown.",
      false,
    );
    return;
  }
  const page = sizingPolicyPageKey();
  const blob = new Blob(
    [JSON.stringify(buildSizingPolicyFile(page, found.policy), null, 2)],
    { type: "application/json" },
  );
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = exportFilename(`sizing_policy_${page}`, "json");
  a.click();
  window.URL.revokeObjectURL(url);
  let what = found.saved
    ? "the saved policy"
    : "the shipped defaults (nothing is saved for this page)";
  if (found.problems.length) what = "the policy a run uses";
  const unsaved = sizingFormUnsaved
    ? " Unsaved selections are not in the file."
    : "";
  setSizingPolicyStatus(`Exported ${what}.${unsaved}`, true);
}

function pickSizingPolicyFile() {
  document.getElementById("sizingPolicyImportFile")?.click();
}

function refuseSizingPolicyImport(reason) {
  disarmSizingPolicyReset();
  setSizingPolicyStatus(
    `Import refused: ${String(reason).slice(0, 300)}. Nothing was changed.`,
    false,
  );
}

// A slower read of an earlier pick must not replace what a later one put there.
let sizingImportSeq = 0;

function handleSizingPolicyImportFile(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  // Cleared so picking the same file again fires the change event.
  input.value = "";
  const seq = ++sizingImportSeq;
  if (file.size > SIZING_POLICY_FILE_MAX_BYTES) {
    refuseSizingPolicyImport("the file is larger than 64 KB");
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (seq === sizingImportSeq) {
      applySizingPolicyFile(String(reader.result || ""));
    }
  };
  reader.onerror = () => {
    if (seq === sizingImportSeq) {
      refuseSizingPolicyImport("the file could not be read");
    }
  };
  reader.readAsText(file);
}

function applySizingPolicyFile(text) {
  const parsed = parseSizingPolicyFile(text);
  if (!parsed.ok) {
    refuseSizingPolicyImport(parsed.reason);
    return;
  }
  disarmSizingPolicyReset();
  fillSizingPolicyForm(parsed.policy);
  const from =
    parsed.page && parsed.page !== sizingPolicyPageKey()
      ? ` It was exported from the ${parsed.page} page.`
      : "";
  setSizingPolicyStatus(
    `Imported into the form, not saved yet: check the preview, then press Save policy.${from}`,
    false,
  );
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("DOMContentLoaded", renderSizingPolicyPanel);
}
