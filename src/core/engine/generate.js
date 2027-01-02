// Generation: option gathering, progress bar, worker-based batch runner
// with main-thread fallback, and exclusion helpers.

// Generate recommendations
function generateRecommendations() {
  // If the provider data files haven't finished parsing yet, queue this run
  // and auto-execute it the moment they are ready — no blocking, no alert.
  if (!allDataReady(selectedProviders)) {
    _generateQueued = true;
    showDataToast(
      "Instance data still loading — will start automatically when ready…",
    );
    watchForDataThenRun(selectedProviders);
    return;
  }

  // Validation
  if (csvData.length === 0) {
    showToast(
      window._pendingIngest
        ? "Please confirm the column mapping first (see the panel above)."
        : "Please upload a CSV file first.",
      "warning",
    );
    return;
  }

  if (selectedProviders.length === 0) {
    showToast("Please select at least one cloud provider.", "warning");
    return;
  }

  // Non-blocking heads-up if any selected provider has unrecognized regions
  if (window._regionValidation) {
    let unknowns = 0;
    for (const provider of selectedProviders) {
      const validation = window._regionValidation[provider];
      if (!validation) continue;
      unknowns += Object.values(validation).filter(
        (r) => r.status === "unknown",
      ).length;
    }
    if (unknowns > 0) {
      showDataToast(
        `⚠ ${unknowns} unrecognized region name(s) — those rows will use sample data`,
      );
      setTimeout(hideDataToast, 6000);
    }
  }

  // Check if modular system is available
  if (typeof getInstanceRecommendationWithSelector === "undefined") {
    showToast(
      "The instance selector system failed to load. Please reload the page.",
      "error",
    );
    return;
  }

  // Check required input columns. Normally CPU Count and Memory (GB). In
  // cloud-to-cloud mode a row may instead be sized from its Current Instance Type, so
  // a file naming only that column is valid — accept EITHER (per-row precedence, where
  // explicit CPU/Memory win, is handled in the factory). A typical inventory export
  // names just the instance type, which the old gate rejected before the mode could run.
  const cloudToCloudOn =
    document.getElementById("cloudToCloudMode")?.checked || false;
  const hasSizeColumns =
    columnHeaders.includes(COLUMN_MAPPINGS.cpu) &&
    columnHeaders.includes(COLUMN_MAPPINGS.memory);
  if (cloudToCloudOn) {
    if (!hasSizeColumns && !columnHeaders.includes("Current Instance Type")) {
      showToast(
        "Cloud-to-cloud sizing needs either CPU Count and Memory (GB) columns, or a Current Instance Type column.",
        "warning",
      );
      return;
    }
  } else {
    const missingColumns = [COLUMN_MAPPINGS.cpu, COLUMN_MAPPINGS.memory].filter(
      (col) => !columnHeaders.includes(col),
    );
    if (missingColumns.length > 0) {
      showToast(
        `Missing required columns: ${missingColumns.join(", ")}`,
        "warning",
      );
      return;
    }
  }

  const recommendationType = document.querySelector(
    'input[name="recommendationType"]:checked',
  );
  if (!recommendationType) {
    showToast("Please select a recommendation type.", "warning");
    return;
  }

  // Show processing status — progress is now driven by the batch runner
  // (worker messages, or the chunked main-thread fallback)
  const processingStatus = document.getElementById("processingStatus");
  processingStatus?.classList.remove("hidden");
  updateProgressBar(0, csvData.length);
  document.dispatchEvent?.(new Event("cir:run-start"));

  processRecommendations();
}

// The stored sizing policy for a run, or undefined when the run does not size on the
// policy. Only then is localStorage read, and the policy rides in the options because
// the worker cannot reach it.
function sizingPolicyOption() {
  const asked =
    document.getElementById("utilizationStatistic")?.value === "policy";
  return asked && typeof loadSizingPolicy === "function"
    ? loadSizingPolicy()
    : undefined;
}

// What of the stored policy this run cannot use and fills from the shipped defaults.
// Empty for a run that does not size on the policy, which reads nothing.
function sizingPolicyProblems() {
  const asked =
    document.getElementById("utilizationStatistic")?.value === "policy";
  if (!asked || typeof inspectSizingPolicy !== "function") return [];
  const found = inspectSizingPolicy();
  return found.readable ? found.problems : ["browser storage cannot be read"];
}

// The rule trace is a debugging aid, so it has no control: add ?debug to the page URL.
function ruleTraceAsked() {
  return /[?&]debug(=1)?(&|$)/.test(window.location?.search || "");
}

// What a run was asked to do, as [label, value] pairs for the report. Built from the
// run's own options and rows, never from the controls, which can change afterwards.
function describeRun(options, providers, rows, results) {
  const list = (values) => [...new Set(values.filter(Boolean))].join(", ");
  const info = [
    ["Generated", new Date().toISOString()],
    ["Providers", providers.map((p) => p.toUpperCase()).join(", ")],
    [
      "Recommendation types",
      list([
        options.generateLikeToLike && "Like-to-Like",
        options.generateOptimized && "Optimized",
      ]),
    ],
    ["Rows", String(rows.length)],
  ];

  if (options.generateOptimized) {
    const stat = UTILIZATION_STATISTICS[options.utilizationStatistic];
    const policy = results.sizingPolicy;
    if (policy) {
      const changed = sizingPolicyDifferences(DEFAULT_SIZING_POLICY, policy);
      info.push(
        ["Sized against", "Per-row sizing policy"],
        [
          "Sizing policy",
          changed.length
            ? `Changed from the defaults: ${changed.join("; ")}`
            : "Shipped defaults",
        ],
      );
    } else {
      info.push(["Sized against", stat ? stat.label : "Average"]);
    }
    for (const [name, on, down, up] of [
      [
        "CPU right-sizing",
        options.cpuBased,
        options.cpuDownsizeMax,
        options.cpuUpsizeMin,
      ],
      [
        "Memory right-sizing",
        options.memoryBased,
        options.memoryDownsizeMax,
        options.memoryUpsizeMin,
      ],
    ]) {
      info.push([
        name,
        on ? `Downsize at or below ${down}%, upsize above ${up}%` : "Off",
      ]);
    }
  }

  const only = (on, values) => (on ? list(values || []) : "");
  const families = options.restrictMainFamilies;
  const processors = options.restrictProcessorManufacturers;
  const filters = [
    ["current generation only", options.currentGenerationOnly ? "yes" : ""],
    [
      "family names",
      only(
        options.restrictInstanceFamilyNames,
        options.selectedInstanceFamilyNames,
      ),
    ],
    [
      "processors",
      only(
        processors,
        Providers.filters("processors").flatMap((f) => options[f.option] || []),
      ),
    ],
    [
      "families and series",
      only(
        families,
        Providers.filters("families").flatMap((f) => options[f.option] || []),
      ),
    ],
    [
      "excluded",
      list(
        (options.excludeTypes || []).map(
          (e) => `${e.provider.toUpperCase()} ${e.type}`,
        ),
      ),
    ],
    [
      "SQL licensing by physical core",
      options.sqlPhysicalCoreLicensing && "yes",
    ],
  ].filter(([, value]) => value);
  info.push([
    "Filters",
    filters.map(([name, value]) => `${name}: ${value}`).join("; ") || "None",
  ]);

  const defaults = [
    ["ENV", options.ruleDefaultEnv],
    ["OS", options.ruleDefaultOS],
    ["Workload", options.ruleDefaultWorkload],
    ["Compliance", options.ruleDefaultCompliance],
    ["Min Gen", options.ruleDefaultMinGen],
    ...Providers.all().map((p) => [p.minGenColumn, options[p.minGenOption]]),
  ].filter(([, value]) => value);
  info.push(
    [
      "Page defaults",
      defaults.map(([name, value]) => `${name} ${value}`).join("; ") || "None",
    ],
    ["Custom rules", String((options.userRules || []).length)],
    ["Cloud-to-cloud sizing", options.cloudToCloud ? "On" : "Off"],
  );

  for (const provider of providers) {
    const P = provider.toUpperCase();
    const column = InstanceSelectorFactory.getProviderRegionColumn(provider);
    info.push(
      [
        `${P} regions`,
        list(rows.map((row) => String(row[column] || "").trim())) ||
          "None in the file",
      ],
      [`${P} instance data as of`, window[`${P}_DATA_DATE`] || "Not recorded"],
      [`${P} prices as of`, window[`${P}_PRICE_DATE`] || "Not recorded"],
    );
    if (rows.some(isDatabaseRow)) {
      info.push([
        `${P} database data as of`,
        window[`${P}_DATABASE`]?.date || "Not loaded",
      ]);
    }
  }
  return info;
}

// Real progress bar driven by onProgress(done, total) callbacks
function updateProgressBar(done, total) {
  const progressFill = document.getElementById("progressFill");
  const progressText = document.getElementById("progressText");
  const pct = total ? Math.round((done / total) * 100) : 0;
  if (progressFill) progressFill.style.width = pct + "%";
  if (progressText) {
    progressText.textContent =
      total && done >= total
        ? "Complete!"
        : `Processing row ${done} of ${total} for ${selectedProviders.length} provider(s)… ${pct}%`;
  }
}

// Only the run started last may publish: an earlier one can finish after it.
let latestRunSeq = 0;

// Enhanced process recommendations with modular system and recommendation type control
async function processRecommendations() {
  const runSeq = ++latestRunSeq;
  // Pin what this run describes — the selection, the token, AND the rows — for its
  // whole duration. The batch below is awaited, so a mid-run upload/paste/sample/
  // manual-apply that reassigns csvData would otherwise let buildDerivedSpecs and
  // runRecommendationBatch read different arrays (mixing datasets) and stamp the
  // finished batch with the NEW token. rowsForRun is a per-row snapshot that
  // isolates the run from any in-flight change; the token is still recorded so the
  // stale-results notice can flag a later drift.
  const providersForRun = selectedProviders.slice();
  const ingestTokenForRun = window._ingestToken;
  const rowsForRun = csvData.map((row) => ({ ...row }));

  const checkedType = /** @type {HTMLInputElement | null} */ (
    document.querySelector('input[name="recommendationType"]:checked')
  );
  if (!checkedType) throw new Error("No recommendation type is selected");
  const recommendationType = checkedType.value;

  // Determine which recommendation types to generate
  const generateLikeToLike =
    recommendationType === "like-to-like" || recommendationType === "both";
  const generateOptimized =
    recommendationType === "optimized" || recommendationType === "both";

  // Read the persisted app→workload map once (used in the options spread below)
  const appWorkloadMap = loadAppWorkloadMap();

  // Likewise the rule defaults: each getter does several DOM reads, and the spread
  // below tests then reads eight fields — sixteen re-scans per generate for one
  // snapshot that can't change mid-read.
  const ruleDefaults = getRuleDefaults();

  // User-defined rules for this page (conditional per-row Exclude / Include Only).
  // Snapshotted once and passed to the worker in options.userRules; the factory
  // evaluates them per row. Empty when the user has authored none.
  const userRules = typeof loadUserRules === "function" ? loadUserRules() : [];
  // Read before the first await: a snapshot or pin describes this run, not the
  // controls as they stand when it is taken.
  const filterConfigForRun =
    typeof capturePresetConfig === "function" ? capturePresetConfig() : null;

  // Read beside the policy itself, so the two describe the same stored value.
  const policyProblems = sizingPolicyProblems();

  // Prepare options with comprehensive filtering and recommendation type control
  /** @type {any} */
  const options = {
    // **NEW: Recommendation type control**
    generateLikeToLike: generateLikeToLike,
    generateOptimized: generateOptimized,

    // Cloud-to-cloud mode: a row with no CPU/Memory is sized from its Current Instance
    // Type (specs resolved below into derivedSpecs, passed to the factory). Off by
    // default and absent without the toggle, so an ordinary run is unaffected.
    cloudToCloud: document.getElementById("cloudToCloudMode")?.checked || false,

    // Optimization strategy parameters (only used if generateOptimized is true)
    // Which utilization statistic sizes each row; "avg" is the historical
    // behaviour and the default when the control is absent.
    utilizationStatistic:
      document.getElementById("utilizationStatistic")?.value || "avg",
    // The stored sizing policy, snapshotted here like user rules, and only for a run
    // that asks for it: the worker cannot read localStorage.
    sizingPolicy: sizingPolicyOption(),
    ...(policyProblems.length ? { sizingPolicyProblems: policyProblems } : {}),
    ruleTrace: ruleTraceAsked(),
    cpuBased: document.getElementById("cpuBased")?.checked || false,
    memoryBased: document.getElementById("memoryBased")?.checked || false,
    cpuDownsizeMax: parseInt(
      document.getElementById("cpuDownsizeMax")?.value || "40",
    ),
    cpuUpsizeMin: parseInt(
      document.getElementById("cpuUpsizeMin")?.value || "80",
    ),
    memoryDownsizeMax: parseInt(
      document.getElementById("memoryDownsizeMax")?.value || "40",
    ),
    memoryUpsizeMin: parseInt(
      document.getElementById("memoryUpsizeMin")?.value || "80",
    ),

    // Comprehensive AWS filtering options (only if AWS functions are available)
    currentGenerationOnly:
      document.getElementById("currentGenerationOnly")?.checked || false,
    // SQL Server's licence floor (rule-engine.js Rule SQL) counts vCPUs unless
    // this is on, in which case it counts physical cores (AWS/Azure only —
    // GCP has no comparable field and is unaffected either way). Off by
    // default: a licensing-model choice, not a data-accuracy fix.
    sqlPhysicalCoreLicensing:
      document.getElementById("sqlPhysicalCoreLicensing")?.checked || false,
    restrictInstanceFamilyNames:
      document.getElementById("restrictInstanceFamilyNames")?.checked || false,
    selectedInstanceFamilyNames:
      typeof getSelectedInstanceFamilyNames !== "undefined"
        ? getSelectedInstanceFamilyNames()
        : [],
    restrictProcessorManufacturers:
      document.getElementById("restrictProcessorManufacturers")?.checked ||
      false,
    restrictMainFamilies:
      document.getElementById("restrictMainFamilies")?.checked || false,
    // Each provider's own processor and family selections.
    ...Object.fromEntries(
      Providers.filters().map((f) => {
        const read = /** @type {any} */ (window)[f.getter];
        return [f.option, typeof read === "function" ? read() : []];
      }),
    ),
    excludeTypes: getExcludedTypes(),

    // Legacy Graviton exclusion support (derived from exclude types)
    excludeGraviton: getExcludeGravitonSetting(),

    // Rule Engine page-level defaults (overridden per-row by CSV columns)
    ...(ruleDefaults.env ? { ruleDefaultEnv: ruleDefaults.env } : {}),
    ...(ruleDefaults.os ? { ruleDefaultOS: ruleDefaults.os } : {}),
    ...(ruleDefaults.workload
      ? { ruleDefaultWorkload: ruleDefaults.workload }
      : {}),
    ...(ruleDefaults.compliance
      ? { ruleDefaultCompliance: ruleDefaults.compliance }
      : {}),
    ...(ruleDefaults.minGen ? { ruleDefaultMinGen: ruleDefaults.minGen } : {}),
    // Per-provider MinGen (multi-cloud page). Each is native to its own cloud,
    // and overrides the shared default for that provider only.
    ...Object.fromEntries(
      Providers.all()
        .filter((p) => ruleDefaults[p.minGenKey])
        .map((p) => [p.minGenOption, ruleDefaults[p.minGenKey]]),
    ),

    // App→workload inheritance: VMs with an App Name but no Workload cell take the
    // workload assigned to their app (plain object, safe to postMessage). Omitted when empty.
    ...(Object.keys(appWorkloadMap).length ? { appWorkloadMap } : {}),

    // User-defined conditional rules (plain objects, safe to postMessage into the
    // worker). Omitted when none are authored, so an ordinary run is unaffected.
    ...(userRules.length ? { userRules } : {}),
  };

  try {
    // Cloud-to-cloud: resolve the source specs on the MAIN thread, where region
    // scripts can be injected (the worker can't fetch), and pass them as
    // options.derivedSpecs. Only spec-less rows naming a Current Instance Type need it;
    // the source provider is inferred per type and need not be a selected TARGET — the
    // point of the mode. Inside the try so a resolver failure surfaces the error toast
    // and the finally still hides the processing status.
    if (options.cloudToCloud) {
      options.derivedSpecs = await buildDerivedSpecs(rowsForRun);
    }
    options.sourceArchitectures = await buildSourceArchitectures(rowsForRun);

    // Use the modular instance selector system (worker when possible)
    const batch = await runRecommendationBatch(
      rowsForRun,
      providersForRun,
      options,
    );
    if (runSeq !== latestRunSeq) return;
    processedResults = batch;
    // Array-level like priceSavings: no row carries it.
    processedResults.runInfo = describeRun(
      options,
      providersForRun,
      rowsForRun,
      processedResults,
    );

    /** @type {any} */ (processedResults).userRules = userRules;
    /** @type {any} */ (processedResults).filterConfig = filterConfigForRun;

    // What the what-if simulation re-runs. On the array, like sizingPolicy, so it
    // is replaced with the results and reaches no row or export.
    processedResults.runInput = {
      rows: rowsForRun,
      providers: providersForRun,
      options,
    };

    // What these results describe: the selection they ran with and the ingest they ran
    // against. Both are compared with live state to warn on drift
    // (updateStaleResultsNotice) — the data half matters because loading a new
    // file/paste/sample doesn't clear the results, and a same-shape replacement looks
    // like nothing happened.
    window._resultsProviders = providersForRun;
    window._resultsIngestToken = ingestTokenForRun;
    updateStaleResultsNotice();
    const rulesSkipped = (row) =>
      isDatabaseRow(row) || Boolean(unsizedServiceReason(row));
    if (userRules.length && rowsForRun.some(rulesSkipped)) {
      showToast(
        "Your rules were not applied to database rows or to rows that are not sized.",
        "warning",
      );
    }

    // These rows were sized as Linux, which looks like any other Linux pick.
    const unclassed = rowsForRun.filter(
      (row) =>
        !rulesSkipped(row) &&
        RuleEngine.isUnclassedOS(
          row["OS"] || row["Operating System"] || options.ruleDefaultOS,
        ),
    ).length;
    if (unclassed) {
      showToast(
        `${unclassed} row${unclassed === 1 ? " has an OS" : "s have an OS"} value not recognised as Windows and ${unclassed === 1 ? "was" : "were"} sized as Linux. Check the OS column, and use "Windows" where that is meant.`,
        "warning",
        0,
      );
    }

    // Kept until dismissed: the results look like any other policy run's.
    if (policyProblems.length && options.generateOptimized) {
      showToast(
        `The saved sizing policy could not be used in full, so this run took the rest from the shipped defaults: ${policyProblems.slice(0, 3).join("; ")}. Open Sizing Policy to save or reset it.`,
        "warning",
        0,
      );
    }

    // Update usage statistics and show download section
    updateUsageStatistics(rowsForRun.length);
    document.getElementById("downloadSection")?.classList.remove("hidden");

    // Show inline results preview
    showResultsPreview(processedResults);

    // Summary charts above the table. Guarded: a page that hasn't loaded charts.js
    // loses the charts, not the results.
    if (typeof renderResultsCharts === "function")
      renderResultsCharts(processedResults);

    // Pre-build the hidden executive print report from the same run, so "Print report"
    // and Ctrl+P have it ready. Guarded like the charts.
    if (typeof renderExecutiveReport === "function")
      renderExecutiveReport(processedResults);

    // Offer the single filter change that would rescue the most unmatched rows
    updateRelaxSuggestion(processedResults);

    // AWS page: sync the calculator bulk-template button(s) with the run types
    updateDownloadButtons(processedResults);

    // CSV multiselect dropdown (Results always; No-Match / App Summary when they
    // have rows). Excel is the primary one-click download beside it.
    renderCsvMenu(processedResults);

    // "Open App Portfolio" handoff button (hidden when there's no named app)
    updateAppPortfolioButton(processedResults);

    // Reveal the scenario-comparison bar so this run can be pinned/compared
    if (typeof updateScenarioCompare === "function") updateScenarioCompare();
    if (typeof updateSimulation === "function") updateSimulation();
  } catch (error) {
    console.error("Error processing recommendations:", error);
    if (runSeq !== latestRunSeq) return;
    showToast(
      `An error occurred while processing recommendations: ${error.message}`,
      "error",
    );
  } finally {
    const processingStatus = document.getElementById("processingStatus");
    if (processingStatus && runSeq === latestRunSeq)
      processingStatus.classList.add("hidden");
  }
}

// ─── Worker-based batch runner ────────────────────────────────────────────────
// Cloud-to-cloud spec resolution (main thread). For every row with NO CPU Count and
// NO Memory (GB) but a Current Instance Type, infer the type's cloud
// (inferInstanceTypeProvider), load that provider's default region once, and reverse-
// look-up its vCPU/memory (getSpecsForInstanceType). Returns a plain
// { typeLower: { cpu, memory } } map — safe to postMessage as options.derivedSpecs.
// The source provider need not be a selected target; specs are region-independent, so
// one default region answers. A type nobody carries is absent → the factory makes it a
// No-Match naming the type.
async function buildDerivedSpecs(csvData) {
  const specs = {};
  if (
    !Array.isArray(csvData) ||
    typeof inferInstanceTypeProvider !== "function"
  )
    return specs;

  // Group the distinct spec-less source types by their inferred provider, so each
  // provider's data is loaded at most once.
  const needed = new Map();
  for (const row of csvData) {
    const cpu = parseInt(row && row["CPU Count"]) || 0;
    const memory = parseFloat(row && row["Memory (GB)"]) || 0;
    if (cpu !== 0 || memory !== 0) continue;
    const type = String((row && row["Current Instance Type"]) || "").trim();
    if (!type) continue;
    const provider = inferInstanceTypeProvider(type);
    if (!provider) continue;
    if (!needed.has(provider)) needed.set(provider, new Set());
    needed.get(provider).add(type);
  }

  // Providers whose data failed to load — their rows still become "No-Match"
  // downstream, but that must read as "couldn't check" (a toast fires below),
  // not as "this type doesn't exist" (see coding.md #1, no plausible wrong answer).
  const failedProviders = [];
  for (const [provider, types] of needed) {
    let selector;
    try {
      selector =
        (window._prewarmedSelectors && window._prewarmedSelectors[provider]) ||
        InstanceSelectorFactory.createSelector(provider);
      const def = InstanceSelectorFactory.getProviderDefaultRegion(provider);
      await selector.initialize([], [def]);
      // Cache only AFTER init succeeds, the same way collectRegionDataForWorker
      // does, so a later phase (or a provider that's also a selected target)
      // reuses the parsed region data — and a rejected initialize leaves nothing
      // cached. initialize is additive (never resets instanceData), so a reused
      // selector only gains the default region.
      window._prewarmedSelectors = window._prewarmedSelectors || {};
      window._prewarmedSelectors[provider] = selector;
    } catch (e) {
      console.warn(
        `[CloudToCloud] could not load ${provider} data for spec lookup:`,
        e,
      );
      failedProviders.push(provider);
      continue;
    }
    for (const type of types) {
      const found = selector.getSpecsForInstanceType(type);
      if (found && found.vCpus > 0 && found.memory > 0) {
        specs[type.toLowerCase()] = { cpu: found.vCpus, memory: found.memory };
      }
    }
  }
  if (failedProviders.length && typeof showToast === "function") {
    showToast(
      `Couldn't load ${failedProviders.join(", ")} data to resolve some ` +
        `Current Instance Type rows — those rows may show No-Match even ` +
        `though the type exists.`,
      "warning",
    );
  }
  return specs;
}

// The lookup only adds a column, so a script that never loads must not hold the run.
const SOURCE_LOOKUP_DEADLINE_MS = 10000;

function withSourceLookupDeadline(work) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("timed out")),
      SOURCE_LOOKUP_DEADLINE_MS,
    );
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

// { typeLower: "x86" | "ARM" } for the Current Instance Types the catalogue knows. A
// fresh selector per provider, so an ordinary run's shared selectors gain no region a
// fuzzy region match could then pick from. A provider this page cannot load is left
// out, and its rows read as not resolved.
async function buildSourceArchitectures(csvData) {
  const needed = new Map();
  for (const row of csvData || []) {
    const type = String((row && row["Current Instance Type"]) || "").trim();
    const provider = type ? inferInstanceTypeProvider(type) : "";
    if (!provider) continue;
    if (!needed.has(provider)) needed.set(provider, new Set());
    needed.get(provider).add(type);
  }

  const found = [];
  for (const [provider, types] of needed) {
    try {
      const selector = InstanceSelectorFactory.createSelector(provider);
      await withSourceLookupDeadline(
        selector.initialize(
          [],
          [InstanceSelectorFactory.getProviderDefaultRegion(provider)],
        ),
      );
      for (const type of types) {
        const architecture =
          selector.getSpecsForInstanceType(type)?.architecture;
        if (architecture) found.push([type.toLowerCase(), architecture]);
      }
    } catch (e) {
      console.warn(`[Architecture] could not load ${provider} data:`, e);
    }
  }
  return Object.fromEntries(found);
}

async function collectRegionDataForWorker(providers, rows) {
  const regionData = {};
  const flags = {};

  for (const provider of providers) {
    const prefix = provider.toUpperCase();
    flags[`${prefix}_DATA_READY`] = window[`${prefix}_DATA_READY`] === true;
    if (window[`${prefix}_REGION_KEYS`]) {
      flags[`${prefix}_REGION_KEYS`] = window[`${prefix}_REGION_KEYS`];
    }
    if (window[`${prefix}_DATA_DATE`]) {
      flags[`${prefix}_DATA_DATE`] = window[`${prefix}_DATA_DATE`];
    }
    // The specs half MUST ride along. regionData below carries the region globals
    // verbatim, and those hold prices only — the specs live once in the manifest.
    // Without this the worker's loader finds no blob to merge, every record reads
    // undefined vCPUs, isValidInstance drops all of them, and the run returns
    // "No data available" for rows the main thread would have answered.
    if (window[`${prefix}_SPECS`]) {
      flags[`${prefix}_SPECS`] = window[`${prefix}_SPECS`];
    }

    if (window[`${prefix}_DATABASE`]) {
      flags[`${prefix}_DATABASE`] = window[`${prefix}_DATABASE`];
    }

    // Resolved regions for this provider: the validation map, plus any region the
    // rows name that it lacks (a simulation moves rows). A region missing here is
    // one the worker sizes on sample data. Null prototype: region cells are keys.
    let entries = Object.assign(
      Object.create(null),
      window._regionValidation && window._regionValidation[provider],
    );
    const regionColumn =
      InstanceSelectorFactory.getProviderRegionColumn(provider);
    (rows || []).forEach((row) => {
      const raw = (row[regionColumn] || "").trim();
      if (raw && !entries[raw]) entries[raw] = resolveRegion(provider, raw);
    });
    // No regions in the CSV → the factory will use the provider default
    if (!Object.keys(entries).length) {
      const def = InstanceSelectorFactory.getProviderDefaultRegion(provider);
      entries = { [def]: resolveRegion(provider, def) };
    }

    // Not guaranteed to exist here: buildDerivedSpecs only creates it in
    // cloud-to-cloud mode, and this path also runs for an ordinary run.
    window._prewarmedSelectors = window._prewarmedSelectors || {};
    const selector =
      window._prewarmedSelectors[provider] ||
      InstanceSelectorFactory.createSelector(provider);
    window._prewarmedSelectors[provider] = selector;

    for (const resolution of Object.values(entries)) {
      if (!resolution || !resolution.key || resolution.status === "unknown") {
        continue; // worker will use its sample-data fallback for these rows
      }
      if (!window[resolution.key]) {
        try {
          await selector.ensureRegionScriptLoaded(resolution.key);
        } catch (e) {
          console.warn(`[Worker] could not load region ${resolution.key}:`, e);
        }
      }
      if (window[resolution.key]) {
        regionData[resolution.key] = window[resolution.key];
      }
    }
  }

  return { regionData, flags };
}

// Runs the batch in a Web Worker (real progress, UI stays responsive); on any worker
// failure (file:// pages, CSP oddities, runtime errors) falls back ONCE to the chunked
// main-thread path with the same progress reporting.
//
// "src/core/engine/..." is relative to the PAGE (repo root), not to this
// module's own location — the Worker() constructor resolves its URL against
// the document, same as a <script src>, so this must track wherever the
// calling page actually sits.
async function runRecommendationBatch(
  rows,
  providers,
  options,
  {
    onProgress = updateProgressBar,
    selectorCache = /** @type {object | undefined} */ (undefined),
  } = {},
) {
  await loadDatabaseData(rows, providers);

  let worker = null;
  try {
    if (typeof Worker !== "undefined") {
      worker = new Worker("src/core/engine/recommendation-worker.js");
    }
  } catch (e) {
    console.warn("[Worker] construction failed — using main thread:", e);
  }

  if (worker) {
    try {
      const payload = await collectRegionDataForWorker(providers, rows);
      // Watchdog: any worker message counts as liveness (progress arrives at least
      // every yieldEvery rows). Prolonged silence → reject → the catch terminates the
      // worker and runs the main-thread fallback.
      const watchdogMs = window._workerWatchdogMs || 20000;
      const results = await new Promise((resolve, reject) => {
        let watchdog = null;
        const armWatchdog = () => {
          clearTimeout(watchdog);
          watchdog = setTimeout(
            () =>
              reject(
                new Error(
                  `Worker sent no messages for ${watchdogMs}ms — assuming it stalled`,
                ),
              ),
            watchdogMs,
          );
        };
        armWatchdog();
        worker.onmessage = (event) => {
          const msg = event.data || {};
          if (msg.type === "progress") {
            armWatchdog();
            onProgress(msg.done, msg.total);
          } else if (msg.type === "result") {
            clearTimeout(watchdog);
            resolve(msg.results);
          } else if (msg.type === "error") {
            clearTimeout(watchdog);
            reject(new Error(msg.message));
          }
        };
        worker.onerror = (event) => {
          clearTimeout(watchdog);
          reject(new Error(event.message || "Worker error"));
        };
        worker.postMessage({
          type: "run",
          csvData: rows,
          providers: providers,
          options: options,
          regionData: payload.regionData,
          flags: payload.flags,
        });
      });
      return results;
    } catch (e) {
      console.warn("[Worker] failed — falling back to main thread:", e);
      onProgress(0, rows.length);
    } finally {
      worker.terminate();
    }
  }

  return await getInstanceRecommendationWithSelector(rows, providers, options, {
    onProgress,
    selectorCache,
    yieldEvery: 25,
  });
}

// The excludeGraviton option, read by one provider's selector only, so only that
// provider's tick may set it; each ARM tick already filters through excludeTypes.
function getExcludeGravitonSetting() {
  return Providers.all().some(
    (p) =>
      p.readsExcludeGraviton &&
      document.getElementById(`exclude_${p.id}_${p.armExcludeType}`)?.checked,
  );
}

// Get comprehensive excluded types (including Graviton, Mac, Nitro)
function getExcludedTypes() {
  const excludedTypes = [];

  selectedProviders.forEach((provider) => {
    const checkboxes = document.querySelectorAll(
      `input[id^="exclude_${provider}_"]:checked`,
    );
    checkboxes.forEach((checkbox) => {
      excludedTypes.push({
        provider: provider,
        type: /** @type {HTMLInputElement} */ (checkbox).value,
      });
    });
  });

  return excludedTypes;
}
