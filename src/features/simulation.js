// What-if simulation: re-runs the last Generate run's own rows and options under a
// changed growth, region, architecture or provider, and diffs it against that run
// with scenario-compare's diff and table. The simulated rows live only in this
// call: they are never assigned to processedResults, pinned, stored or exported,
// which is what keeps them from leaving the page as a real recommendation.

const SIMULATION_MAX_GROWTH = 500;
const SIMULATION_ARCHITECTURES = { x86: "x86 only", ARM: "ARM only" };
// The exclude-type values that remove ARM machines (the *-specific.js lists).
const SIMULATION_ARM_EXCLUDES = [
  ...new Set(Providers.all().map((p) => p.armExcludeType)),
];

// Bumped to abandon a run in flight.
let simulationSeq = 0;

// ─── Pure: the what-if ─────────────────────────────────────────────────────────

// "" reads as 0; anything that is not a number from 0 to the maximum is null.
function parseSimulationGrowth(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return 0;
  const n = Number(trimmed);
  return n >= 0 && n <= SIMULATION_MAX_GROWTH ? n : null;
}

// vCPUs round up: the engine reads CPU Count with parseInt, which would cut a
// grown 4.4 back to 4 and drop the growth.
function growCpu(cpu, percent) {
  return Math.ceil((cpu * (100 + percent)) / 100 - 1e-9);
}

function growMemory(memory, percent) {
  return Math.ceil(memory * (100 + percent) - 1e-7) / 100;
}

// Read the way the factory reads them, so a blank or unusable size stays as it is
// and gets the same No-Match reason as in the actual run.
function growSimulationRow(row, whatIf) {
  const copy = { ...row };
  const cpu = parseInt(row["CPU Count"]) || 0;
  const memory = parseFloat(row["Memory (GB)"]) || 0;
  if (whatIf.cpuGrowth && cpu > 0) {
    copy["CPU Count"] = growCpu(cpu, whatIf.cpuGrowth);
  }
  if (whatIf.memoryGrowth && memory > 0) {
    copy["Memory (GB)"] = growMemory(memory, whatIf.memoryGrowth);
  }
  return copy;
}

// The rows, providers and engine options of the simulated run. Every setting the
// what-if does not name is the actual run's, not whatever the page shows now.
function buildSimulation(run, whatIf) {
  const providers = whatIf.provider ? [whatIf.provider] : run.providers.slice();
  const rows = run.rows.map((row) => {
    const copy = growSimulationRow(row, whatIf);
    providers.forEach((p) => {
      if (whatIf.regions[p]) {
        copy[InstanceSelectorFactory.getProviderRegionColumn(p)] =
          whatIf.regions[p];
      }
    });
    return copy;
  });

  const options = { ...run.options };
  // Cloud-to-cloud rows are sized from this map, not from their own columns.
  if (options.derivedSpecs) {
    options.derivedSpecs = Object.fromEntries(
      Object.entries(options.derivedSpecs).map(([type, spec]) => [
        type,
        {
          cpu: growCpu(spec.cpu, whatIf.cpuGrowth),
          memory: growMemory(spec.memory, whatIf.memoryGrowth),
        },
      ]),
    );
  }
  if (whatIf.architecture) options.architectureOnly = whatIf.architecture;
  // Left in place, these would turn an ARM what-if into all No-Match.
  if (whatIf.architecture === "ARM") {
    options.excludeGraviton = false;
    options.excludeTypes = (options.excludeTypes || []).filter(
      (e) => !SIMULATION_ARM_EXCLUDES.includes(e.type),
    );
    options.restrictProcessorManufacturers = false;
    Providers.filters("processors").forEach((f) => (options[f.option] = []));
  }
  return { rows, providers, options };
}

function simulationGrowthText(whatIf) {
  if (!whatIf.cpuGrowth && !whatIf.memoryGrowth) return "no growth assumed";
  return `assumed growth +${whatIf.cpuGrowth}% vCPU, +${whatIf.memoryGrowth}% memory`;
}

// Every assumption behind a simulated figure, one sentence each.
function simulationAssumptions(run, whatIf) {
  const label = Providers.label;
  const out = [];
  out.push(
    whatIf.cpuGrowth || whatIf.memoryGrowth
      ? `Growth assumption: every machine needs ${whatIf.cpuGrowth}% more vCPU and ${whatIf.memoryGrowth}% more memory than it has (vCPUs rounded up to a whole number), with its utilization readings unchanged. It is a figure you entered, not a forecast.`
      : "Growth assumption: none.",
  );
  if (whatIf.provider) {
    out.push(
      `Provider: every machine sized on ${label(whatIf.provider)} only.`,
    );
    if (!run.providers.includes(whatIf.provider)) {
      out.push(
        `Exclude-type ticks for ${label(whatIf.provider)} were not part of the actual run and are not applied.`,
      );
    }
  }
  Object.entries(whatIf.regions).forEach(([p, region]) => {
    out.push(`Region: every machine placed in ${label(p)} ${region}.`);
  });
  if (whatIf.architecture) {
    out.push(
      `Architecture: ${SIMULATION_ARCHITECTURES[whatIf.architecture]}. This does not check that the software runs on it.` +
        (whatIf.architecture === "ARM"
          ? " The actual run's processor filters and ARM exclusions are lifted."
          : ""),
    );
    if (run.rows.some(isDatabaseRow)) {
      out.push(
        "Database rows: the architecture restriction applies where the compute catalogue gives a class's processor. Where it lists none of an engine's classes, the restriction is not applied and the row's reason says so.",
      );
    }
  }
  out.push("Every other setting is the actual run's.");
  return out;
}

// One provider's recommendation columns of the actual run beside one simulated
// provider's, under a shared name so the pairwise diff can compare them.
function projectSimulation(results, from, label) {
  return results.map((row) => {
    const out = { "VM Name": row["VM Name"] };
    // The totals need the first two to count a node pool as its nodes; the pairing
    // needs the cluster to tell same-named pools apart.
    for (const column of [
      RESOURCE_TYPE_COLUMN,
      NODE_COUNT_COLUMN,
      CLUSTER_NAME_COLUMN,
    ]) {
      if (column in row) out[column] = row[column];
    }
    ["Like-to-Like", "Optimized"].forEach((kind) => {
      if (!(`${from} ${kind} Instance` in row)) return;
      ["Instance", "vCPUs", "Memory (GiB)"].forEach((field) => {
        out[`${label} ${kind} ${field}`] = row[`${from} ${kind} ${field}`];
      });
    });
    return out;
  });
}

// The comparisons to show: one over the shared columns, or, when the provider
// changed, one per provider of the actual run.
function compareSimulation(run, actual, simulated, whatIf) {
  const to = whatIf.provider.toUpperCase();
  const swapped =
    whatIf.provider &&
    !(run.providers.length === 1 && run.providers[0] === whatIf.provider);
  if (!swapped) {
    return [diffScenarios({ results: actual }, { results: simulated })];
  }
  return run.providers.map((p) => {
    const from = p.toUpperCase();
    const label = from === to ? from : `${from} → ${to}`;
    return diffScenarios(
      { results: projectSimulation(actual, from, label) },
      { results: projectSimulation(simulated, to, label) },
    );
  });
}

// vCPU and memory totals per recommendation column, over the machines matched in
// BOTH runs, so a change in the match rate cannot pass for a change in size.
function simulationTotals(diff) {
  return diff.cols.map((col) => {
    const total = { col, machines: 0, a: [0, 0], b: [0, 0] };
    const fields = [
      col.replace(/Instance$/, "vCPUs"),
      col.replace(/Instance$/, "Memory (GiB)"),
    ];
    diff.pairs.forEach(({ ra, rb }) => {
      if (isNoMatchValue(ra[col]) || isNoMatchValue(rb[col])) return;
      const a = fields.map((f) => Number(ra[f]));
      const b = fields.map((f) => Number(rb[f]));
      if (![...a, ...b].every(Number.isFinite)) return;
      const nodes = machineCount(ra);
      total.machines += nodes;
      fields.forEach((_, i) => {
        total.a[i] += a[i] * nodes;
        total.b[i] += b[i] * nodes;
      });
    });
    return total;
  });
}

// ─── Run ───────────────────────────────────────────────────────────────────────

// Loads every region the simulated run asks for and refuses to run without one:
// the engine would otherwise size on its built-in sample data. Returns how many
// rows name a region that is not in the data at all, which the actual run also
// sized on sample data.
async function loadSimulationRegions(plan, whatIf) {
  let unknown = 0;
  for (const provider of plan.providers) {
    const column = InstanceSelectorFactory.getProviderRegionColumn(provider);
    const selector = InstanceSelectorFactory.createSelector(provider);
    const seen = new Map();
    for (const row of plan.rows) {
      const raw = String(row[column] || "").trim();
      if (!raw) continue;
      if (!seen.has(raw)) seen.set(raw, resolveRegion(provider, raw));
      const found = seen.get(raw);
      if (found.status === "unknown") {
        if (raw === whatIf.regions[provider]) {
          throw new Error(`Region ${raw} is not in the data`);
        }
        unknown++;
      } else if (!window[found.key]) {
        await selector.ensureRegionScriptLoaded(found.key);
        if (!window[found.key])
          throw new Error(`Region ${raw} did not load its data`);
      }
    }
  }
  return unknown;
}

function readSimulationForm() {
  const value = (id) =>
    /** @type {HTMLInputElement | null} */ (document.getElementById(id))
      ?.value || "";
  const provider = value("simProvider");
  const regions = {};
  getPageProviders().forEach((p) => {
    const region = value(`simRegion_${p}`);
    if (region) regions[p] = region;
  });
  return {
    cpuText: value("simCpuGrowth"),
    memoryText: value("simMemoryGrowth"),
    architecture: value("simArchitecture"),
    provider,
    regions,
  };
}

// The what-if the form asks for, or the reason it cannot run.
function simulationWhatIf(run, form) {
  const cpuGrowth = parseSimulationGrowth(form.cpuText);
  const memoryGrowth = parseSimulationGrowth(form.memoryText);
  if (cpuGrowth === null || memoryGrowth === null) {
    return {
      error: `Growth must be a number from 0 to ${SIMULATION_MAX_GROWTH} percent.`,
    };
  }
  const provider = getPageProviders().includes(form.provider)
    ? form.provider
    : "";
  const architecture = Object.prototype.hasOwnProperty.call(
    SIMULATION_ARCHITECTURES,
    form.architecture,
  )
    ? form.architecture
    : "";
  const providers = provider ? [provider] : run.providers;
  const regions = {};
  providers.forEach((p) => {
    if (form.regions[p]) regions[p] = form.regions[p];
  });
  // No region maps from one cloud to another, so none is guessed.
  if (
    provider &&
    !run.providers.includes(provider) &&
    !Object.prototype.hasOwnProperty.call(regions, provider)
  ) {
    return {
      error: `Choose the ${Providers.label(provider)} region to simulate.`,
    };
  }
  const sameProvider =
    !provider || (run.providers.length === 1 && run.providers[0] === provider);
  if (
    sameProvider &&
    !cpuGrowth &&
    !memoryGrowth &&
    !architecture &&
    !Object.keys(regions).length
  ) {
    return { error: "Change growth, region, architecture or provider first." };
  }
  return {
    whatIf: { cpuGrowth, memoryGrowth, architecture, provider, regions },
  };
}

async function runSimulation() {
  const actual = processedResults;
  const run = actual && actual.runInput;
  if (!run) {
    showToast("Generate recommendations first, then simulate.", "warning");
    return;
  }
  if (window._resultsIngestToken !== window._ingestToken) {
    showToast(
      "The inventory changed since these results were generated. Generate again, then simulate.",
      "warning",
    );
    return;
  }
  const checked = simulationWhatIf(run, readSimulationForm());
  if (!checked.whatIf) {
    showToast(checked.error, "warning");
    return;
  }
  const { whatIf } = checked;
  if (whatIf.provider && !allDataReady([whatIf.provider])) {
    showToast("Instance data is still loading. Try again shortly.", "warning");
    return;
  }

  const seq = ++simulationSeq;
  setSimulationStatus("Simulating…");
  try {
    const plan = buildSimulation(run, whatIf);
    const unknownRegions = await loadSimulationRegions(plan, whatIf);
    if (seq !== simulationSeq || processedResults !== actual) return;
    const simulated = await runRecommendationBatch(
      plan.rows,
      plan.providers,
      plan.options,
      // Its own selectors: a region loaded here must not become one that a later
      // actual run can fuzzy-match.
      { onProgress: () => {}, selectorCache: {} },
    );
    // A newer simulation, a Clear or a new actual run supersedes this one.
    if (seq !== simulationSeq || processedResults !== actual) return;
    renderSimulation(run, actual, simulated, whatIf, unknownRegions);
  } catch (error) {
    console.error("Simulation failed:", error);
    if (seq !== simulationSeq) return;
    setSimulationStatus("Simulation failed.");
    showToast(`The simulation could not run: ${error.message}`, "error");
  }
}

// ─── UI ────────────────────────────────────────────────────────────────────────

function setSimulationStatus(text) {
  const status = document.getElementById("simulationStatus");
  if (status) status.textContent = text;
}

function simulationOptions(entries, selected) {
  return entries
    .map(
      ([value, label]) =>
        `<option value="${sEsc(value)}"${value === selected ? " selected" : ""}>${sEsc(label)}</option>`,
    )
    .join("");
}

function simulationRegionControls(run, form) {
  const provider = form.provider;
  const providers = provider ? [provider] : run.providers;
  return providers
    .map((p) => {
      const keys = window[`${p.toUpperCase()}_REGION_KEYS`];
      if (!Array.isArray(keys)) return "";
      const none = run.providers.includes(p)
        ? "Each machine's own"
        : "Choose a region";
      const entries = keys
        .map((k) => formatRegionKey(p, k))
        .sort()
        .map((r) => [r, r]);
      return `<label>${sEsc(Providers.label(p))} region
        <select id="simRegion_${sEsc(p)}" class="scenario-name-input">${simulationOptions([["", none], ...entries], form.regions[p] || "")}</select></label>`;
    })
    .join("");
}

function onSimulationProviderChange() {
  const run = processedResults && processedResults.runInput;
  const holder = document.getElementById("simRegions");
  if (run && holder) {
    holder.innerHTML = simulationRegionControls(run, readSimulationForm());
  }
}

// Called after every Generate: the controls keep what was typed, the comparison
// is dropped because it was against the previous run.
function updateSimulation() {
  const section = document.getElementById("simulationSection");
  if (!section) return;
  const run = processedResults && processedResults.runInput;
  if (!run) return;
  simulationSeq++;
  const form = readSimulationForm();
  const page = getPageProviders();
  const providerControl =
    page.length > 1
      ? `<label>Provider
          <select id="simProvider" class="scenario-name-input"${actionAttrs("change", "onSimulationProviderChange")}>${simulationOptions(
            [
              ["", "As the actual run"],
              ...page.map((p) => [p, `${Providers.label(p)} only`]),
            ],
            form.provider,
          )}</select></label>`
      : "";
  const growth = (id, label, text) =>
    `<label>${label} growth % <input id="${id}" class="scenario-name-input" type="number" min="0" max="${SIMULATION_MAX_GROWTH}" step="any" placeholder="0" value="${sEsc(text)}" /></label>`;
  section.innerHTML = `
    <div class="scenario-bar">
      <span class="scenario-title">🧪 What-if simulation</span>
      ${growth("simCpuGrowth", "vCPU", form.cpuText)}
      ${growth("simMemoryGrowth", "Memory", form.memoryText)}
      <label>Architecture
        <select id="simArchitecture" class="scenario-name-input">${simulationOptions(
          [
            ["", "As the actual run"],
            ...Object.entries(SIMULATION_ARCHITECTURES),
          ],
          form.architecture,
        )}</select></label>
      ${providerControl}
      <span id="simRegions" class="scenario-slots">${simulationRegionControls(run, form)}</span>
      <button type="button" class="btn btn-secondary"${actionAttrs("click", "runSimulation")}>Simulate</button>
      <button type="button" class="btn btn-secondary"${actionAttrs("click", "clearSimulation")}>Clear</button>
    </div>
    <div id="simulationResult"></div>
    <div id="simulationStatus" class="sr-only" role="status" aria-live="polite"></div>`;
  section.classList.remove("hidden");
}

function clearSimulation() {
  simulationSeq++;
  const result = document.getElementById("simulationResult");
  if (result) result.innerHTML = "";
  setSimulationStatus("");
}

function simulationComparisonHtml(diff, growthText) {
  const kpi = (value, label) =>
    `<div class="scenario-kpi"><b>${value}</b><span>${sEsc(label)} (${sEsc(growthText)})</span></div>`;
  if (!diff.cols.length) {
    return `<div class="scenario-note">No recommendation column is common to the actual and simulated runs.</div>`;
  }
  const summary = `
    <div class="scenario-summary">
      ${kpi(`${diff.summary.changedRows} of ${diff.pairedRows}`, "machines differ in the simulation")}
      ${kpi(`${diff.summary.matchRateA}% → ${diff.summary.matchRateB}%`, "match rate, actual → simulated")}
      ${kpi(diff.summary.newlyMatched, "picks newly matched")}
      ${kpi(diff.summary.newlyUnmatched, "picks newly unmatched")}
    </div>`;
  const totals = simulationTotals(diff)
    .map(
      (t) =>
        `<tr><th scope="row">${sEsc(t.col)}</th><td>${t.machines}</td><td>${t.a[0]} → ${t.b[0]}</td><td>${Math.round(t.a[1] * 100) / 100} → ${Math.round(t.b[1] * 100) / 100}</td></tr>`,
    )
    .join("");
  const totalsTable = `
    <div class="scenario-scroll"><table class="scenario-table">
      <caption>Totals, actual → simulated (${sEsc(growthText)})</caption>
      <thead><tr><th scope="col">Recommendation</th><th scope="col">Machines matched in both</th><th scope="col">vCPUs</th><th scope="col">Memory (GiB)</th></tr></thead>
      <tbody>${totals}</tbody></table></div>`;
  const note = diff.note
    ? `<div class="scenario-note">${sEsc(diff.note)}</div>`
    : "";
  const body = diff.changedRows.length
    ? scenarioChangedTable(
        diff.cols,
        diff.changedRows,
        (col) => `${col}: actual → simulated (${growthText})`,
      )
    : `<div class="scenario-note">No recommendation differs in the simulation (${sEsc(growthText)}).</div>`;
  return summary + totalsTable + note + body;
}

function renderSimulation(run, actual, simulated, whatIf, unknownRegions) {
  const result = document.getElementById("simulationResult");
  if (!result) return;
  const growthText = simulationGrowthText(whatIf);
  const assumptions = simulationAssumptions(run, whatIf);
  if (unknownRegions) {
    assumptions.push(
      `${unknownRegions} region value(s) are not in the data; those machines are sized on built-in sample data, as in the actual run.`,
    );
  }
  result.innerHTML = `
    <div class="scenario-result">
      <div class="alert alert-warning"><div><strong>Simulated, not a recommendation.</strong> Downloads, snapshots, pins and reports still describe the actual run only.
        <ul>${assumptions.map((a) => `<li>${sEsc(a)}</li>`).join("")}</ul>
      </div></div>
      ${compareSimulation(run, actual, simulated, whatIf)
        .map((diff) => simulationComparisonHtml(diff, growthText))
        .join("")}
    </div>`;
  setSimulationStatus(`Simulation ready: ${growthText}.`);
}
