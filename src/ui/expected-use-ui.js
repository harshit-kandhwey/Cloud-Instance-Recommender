// The expected-use override editor: page-only UI over expected-use.js, drawn into
// #expectedUsePanel. It changes what the upload check asks about and no run.

const EXPECTED_USE_RESET_LABEL = "Reset expected use";
const EXPECTED_USE_SIDE_LABELS = { min: "lower limit", max: "upper limit" };

let expectedUseResetArmed = false;
// The application rows as typed, so adding or removing one keeps the others' text.
let expectedUseAppRows = [];

// Blank inherits and is left out; "off" is stored as null.
function expectedUseLimitText(value) {
  if (value === undefined) return "";
  return value === null ? "off" : String(value);
}

function expectedUseInputHtml(id, label, value) {
  return `<div class="policy-field"><label for="${id}">${escapeHtml(label)}</label><input type="text" id="${id}" class="form-control" autocomplete="off" value="${escapeHtml(value)}"${actionAttrs("input", "markExpectedUseEdited")} aria-describedby="expectedUseStatus" /></div>`;
}

function expectedUseEnvClasses() {
  return sizingPolicyVocabulary().envClasses;
}

function expectedUseEnvName(envClass) {
  return envClass.charAt(0).toUpperCase() + envClass.slice(1);
}

function expectedUseAppRowsHtml() {
  if (!expectedUseAppRows.length) {
    return '<p class="inl-9e383735">No application overrides.</p>';
  }
  return expectedUseAppRows
    .map(
      (row, i) =>
        `<div class="policy-grid">${expectedUseInputHtml(`eu-app-${i}-name`, `Application ${i + 1}`, row.name)}${["min", "max"].map((side) => expectedUseInputHtml(`eu-app-${i}-${side}`, `Application ${i + 1} ${EXPECTED_USE_SIDE_LABELS[side]}`, row[side])).join("")}<button type="button" class="btn btn-secondary" aria-label="Remove application ${i + 1}"${actionAttrs("click", "removeExpectedUseApp", [i])}>Remove</button></div>`,
    )
    .join("");
}

function expectedUseSourceText(found) {
  if (!found.readable) {
    return "Browser storage cannot be read, so these are the shipped limits and a change cannot be saved.";
  }
  if (found.problems.length) {
    return `The saved limits could not be used in full: ${found.problems.join("; ")}. The upload check uses what is shown here. Save or reset to replace them.`;
  }
  return found.saved
    ? "Showing the limits saved for this page."
    : "Showing the shipped limits; nothing is saved for this page.";
}

function showExpectedUseSource(found) {
  const el = document.getElementById("expectedUseSource");
  if (!el) return;
  el.textContent = expectedUseSourceText(found);
  el.style.color =
    !found.readable || found.problems.length
      ? "var(--red-strong)"
      : "var(--text-soft)";
}

function renderExpectedUsePanel() {
  const host = document.getElementById("expectedUsePanel");
  if (!host) return;
  expectedUseResetArmed = false;
  const found = inspectExpectedUseSettings();
  const { environment, applications } = found.settings;
  expectedUseAppRows = Object.entries(applications).map(([name, entry]) => ({
    name,
    min: expectedUseLimitText(entry.min),
    max: expectedUseLimitText(entry.max),
  }));
  const envInputs = expectedUseEnvClasses()
    .flatMap((envClass, i) =>
      ["min", "max"].map((side) =>
        expectedUseInputHtml(
          `eu-env-${i}-${side}`,
          `${expectedUseEnvName(envClass)} ${EXPECTED_USE_SIDE_LABELS[side]}`,
          expectedUseLimitText(environment[envClass]?.[side]),
        ),
      ),
    )
    .join("");
  host.innerHTML = `
    <fieldset class="policy-group"><legend>Expected use (upload check)</legend>
    <p class="inl-9e383735">When a file is loaded, machines whose p95 is outside these limits are asked about. No recommendation changes. A server's Expected Use Min or Max cell beats its application, then its environment, then its Criticality. In each box, blank inherits, <strong>off</strong> turns that limit off, or give a percentage from 0 to 100.</p>
    <p class="inl-9e383735" id="expectedUseSource"></p>
    <div class="policy-grid">${envInputs}</div>
    <div id="expectedUseApps">${expectedUseAppRowsHtml()}</div>
    <div class="inl-02efed96">
      <button type="button" class="btn btn-secondary" id="expectedUseAdd"${actionAttrs("click", "addExpectedUseApp")}>Add application</button>
      <button type="button" class="btn btn-primary"${actionAttrs("click", "saveExpectedUseFromForm")}>Save expected use</button>
      <button type="button" class="btn btn-secondary" id="expectedUseReset"${actionAttrs("click", "resetExpectedUseToDefaults")}${actionAttrs("blur", "disarmExpectedUseReset")}>${EXPECTED_USE_RESET_LABEL}</button>
    </div>
    <span class="inl-59fa21c5" id="expectedUseStatus" role="status" aria-live="polite"></span>
    </fieldset>`;
  showExpectedUseSource(found);
}

function setExpectedUseStatus(msg, ok) {
  const el = document.getElementById("expectedUseStatus");
  if (!el) return;
  el.textContent = msg || "";
  el.style.color = ok === false ? "var(--red-strong)" : "var(--good-strong)";
}

function disarmExpectedUseReset() {
  if (!expectedUseResetArmed) return;
  expectedUseResetArmed = false;
  const btn = document.getElementById("expectedUseReset");
  if (btn) btn.textContent = EXPECTED_USE_RESET_LABEL;
  setExpectedUseStatus("");
}

function markExpectedUseEdited() {
  disarmExpectedUseReset();
  setExpectedUseStatus(
    "Not saved yet: the upload check still uses what was last saved.",
    false,
  );
}

const expectedUseFieldText = (id) =>
  /** @type {HTMLInputElement | null} */ (document.getElementById(id))?.value ||
  "";

function readExpectedUseAppRows() {
  expectedUseAppRows = expectedUseAppRows.map((_row, i) => ({
    name: expectedUseFieldText(`eu-app-${i}-name`),
    min: expectedUseFieldText(`eu-app-${i}-min`),
    max: expectedUseFieldText(`eu-app-${i}-max`),
  }));
}

function redrawExpectedUseApps(focusId) {
  const host = document.getElementById("expectedUseApps");
  if (host) host.innerHTML = expectedUseAppRowsHtml();
  markExpectedUseEdited();
  document.getElementById(focusId)?.focus();
}

function addExpectedUseApp() {
  readExpectedUseAppRows();
  expectedUseAppRows.push({ name: "", min: "", max: "" });
  redrawExpectedUseApps(`eu-app-${expectedUseAppRows.length - 1}-name`);
}

function removeExpectedUseApp(index) {
  readExpectedUseAppRows();
  expectedUseAppRows.splice(index, 1);
  redrawExpectedUseApps("expectedUseAdd");
}

// One {min, max} entry from two boxes, naming each box it cannot read.
function readExpectedUseBoxes(texts, label, problems) {
  const entry = {};
  for (const side of ["min", "max"]) {
    const text = texts[side].trim();
    if (!text) continue;
    if (text.toLowerCase() === "off") {
      entry[side] = null;
      continue;
    }
    const cell = parseExpectedUseCell(text);
    if (cell.bad) {
      problems.push(
        `${label} ${EXPECTED_USE_SIDE_LABELS[side]}: "${text}" is not a number from 0 to 100, off, or blank`,
      );
    } else {
      entry[side] = cell.value;
    }
  }
  if (entry.min > entry.max && entry.max !== null) {
    problems.push(`${label}: the lower limit is above the upper limit`);
  }
  return entry;
}

// The form as settings. Criticality has no boxes, so what is in use is carried over.
function readExpectedUseForm() {
  const problems = [];
  const environment = [];
  expectedUseEnvClasses().forEach((envClass, i) => {
    const entry = readExpectedUseBoxes(
      {
        min: expectedUseFieldText(`eu-env-${i}-min`),
        max: expectedUseFieldText(`eu-env-${i}-max`),
      },
      expectedUseEnvName(envClass),
      problems,
    );
    if (Object.keys(entry).length) environment.push([envClass, entry]);
  });

  readExpectedUseAppRows();
  const applications = new Map();
  expectedUseAppRows.forEach((row, i) => {
    const label = `Application ${i + 1}`;
    if (![row.name, row.min, row.max].some((t) => t.trim())) return;
    const key = expectedUseAppKey(row.name);
    const entry = readExpectedUseBoxes(row, label, problems);
    if (!key) problems.push(`${label} needs a name`);
    else if (applications.has(key)) {
      problems.push(`${label}: "${key}" is listed twice`);
    } else if (!row.min.trim() && !row.max.trim()) {
      problems.push(`${label}: give a limit or off, or remove it`);
    }
    applications.set(key, entry);
  });

  return {
    settings: {
      v: EXPECTED_USE_VERSION,
      criticality: loadExpectedUseSettings().criticality,
      environment: Object.fromEntries(environment),
      // fromEntries, so an application named "__proto__" stays an own key.
      applications: Object.fromEntries(applications),
    },
    problems,
  };
}

function saveExpectedUseFromForm() {
  disarmExpectedUseReset();
  const { settings, problems } = readExpectedUseForm();
  const result = problems.length
    ? { ok: false, reason: "invalid", problems }
    : saveExpectedUseSettings(settings);
  if (!result.ok) {
    setExpectedUseStatus(
      result.reason === "invalid"
        ? `Not saved. Fix: ${result.problems.join("; ")}.`
        : `Not saved: ${sizingStorageFailure(result.reason)}`,
      false,
    );
    return;
  }
  showExpectedUseSource(inspectExpectedUseSettings());
  setExpectedUseStatus(
    "Saved for this page. It applies the next time a file is loaded.",
    true,
  );
  if (typeof renderStorageManagerPanel === "function") {
    renderStorageManagerPanel();
  }
}

function resetExpectedUseToDefaults() {
  if (!expectedUseResetArmed) {
    expectedUseResetArmed = true;
    const btn = document.getElementById("expectedUseReset");
    if (btn) btn.textContent = "Confirm reset";
    setExpectedUseStatus(
      "Press Confirm reset to replace this page's limits with the shipped ones.",
      false,
    );
    return;
  }
  const result = removeExpectedUseSettings();
  if (!result.ok) {
    disarmExpectedUseReset();
    setExpectedUseStatus(
      `Not reset: ${sizingStorageFailure(result.reason)}`,
      false,
    );
    return;
  }
  renderExpectedUsePanel();
  document.getElementById("expectedUseReset")?.focus();
  setExpectedUseStatus("Reset to the shipped limits.", true);
  if (typeof renderStorageManagerPanel === "function") {
    renderStorageManagerPanel();
  }
}

if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("DOMContentLoaded", renderExpectedUsePanel);
}
