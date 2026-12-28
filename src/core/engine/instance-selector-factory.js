// Instance Selector Factory - Creates appropriate provider-specific selectors
// Provides unified interface and integration functions

class InstanceSelectorFactory {
  static createSelector(provider) {
    const profile = Providers.find(provider.toLowerCase());
    if (!profile) throw new Error(`Unsupported provider: ${provider}`);
    return profile.createSelector();
  }

  static getSupportedProviders() {
    return Providers.ids();
  }

  static getProviderRegionColumn(provider) {
    return Providers.find(provider.toLowerCase())?.regionColumn;
  }

  // A MinGen value is native to one cloud (AWS family number, Azure v-number,
  // GCP family name), so a multi-cloud sheet gives each provider its own column
  // rather than one value that would have to be translated between them.
  static getProviderMinGenColumn(provider) {
    return Providers.find(provider.toLowerCase())?.minGenColumn;
  }

  // The per-provider page-default option key that pairs with the column above.
  static getProviderMinGenOption(provider) {
    return Providers.find(provider.toLowerCase())?.minGenOption;
  }

  static getProviderDefaultRegion(provider) {
    return Providers.find(provider.toLowerCase())?.defaultRegion;
  }
}

// Formats a selector's nearestMiss object for the "Nearest Miss" column:
// "m7i.large (2 vCPU / 8 GB) — relax: current-generation only".
function formatNearestMiss(nm) {
  if (!nm || !nm.instanceType) return "";
  const base = `${nm.instanceType} (${nm.vCpus} vCPU / ${nm.memory} GB)`;
  return nm.blockedBy && nm.blockedBy.length
    ? `${base} — relax: ${nm.blockedBy.join(", ")}`
    : base;
}

// One alternative-strategy pick as a compact cell: "instanceType (vCPU/GiB)",
// or "" when the strategy has no pick (empty pool, or Workload Based with no
// workload). Never carries price — pricing stays internal.
function formatAlternative(a) {
  return a ? `${a.instanceType} (${a.vCpus}/${a.memory})` : "";
}

// The three explanation cells of one pass, plus the trace in debug mode. A pick that
// never reached the filters carries only the reason.
function writeExplanation(result, prefix, explanation, reason, trace) {
  result[`${prefix} Candidates`] = explanation?.candidates || "";
  result[`${prefix} Exclusions`] = explanation?.exclusions || "";
  result[`${prefix} Reason`] = explanation?.reason || reason || "";
  if (trace) result[`${prefix} Trace`] = explanation?.trace || "";
}

// What the Optimized pick changes against the size the row has today: a percent per
// dimension (negative is an increase) and a category. Blank without a pick, never 0.
function writeImpact(result, providerUpper, cpu, memory, pick) {
  const sized = Boolean(pick) && pick.vCpus > 0 && pick.memory > 0;
  const percent = (from, to) => Math.round(((from - to) / from) * 1000) / 10;
  result[`${providerUpper} Optimized CPU Reduction %`] = sized
    ? percent(cpu, pick.vCpus)
    : "";
  result[`${providerUpper} Optimized Memory Reduction %`] = sized
    ? percent(memory, pick.memory)
    : "";
  let impact = "";
  if (sized) {
    const smaller = pick.vCpus < cpu || pick.memory < memory;
    const larger = pick.vCpus > cpu || pick.memory > memory;
    impact =
      smaller && larger
        ? "Mixed"
        : smaller
          ? "Reduction"
          : larger
            ? "Increase"
            : "No change";
  }
  result[`${providerUpper} Optimized Impact`] = impact;
}

// Cloud-to-cloud sizing: infer a type name's provider from its separator alone, which
// each profile declares; they are disjoint, so no data lookup is needed. Returns a
// provider id or "" (an unknown type is a No-Match, never a guessed size). A name
// with no separator only says where to look: the lookup decides whether it exists.
function inferInstanceTypeProvider(type) {
  const t = String(type == null ? "" : type).trim();
  if (!t) return "";
  const all = Providers.all();
  const owner =
    all.find((p) => p.ownsTypeName(t)) ||
    all.find((p) => p.ownsBareTypeName?.(t));
  return owner ? owner.id : "";
}
window.inferInstanceTypeProvider = inferInstanceTypeProvider;

/** @type {[RegExp, string][]} */
const STATED_ARCHITECTURES = [
  [/^(x86|x86[_-]64|x64|amd64)$/i, "x86"],
  [/^(arm|arm64|aarch64)$/i, "ARM"],
];

// What the source machine runs, from the row's CPU Architecture cell or its Current
// Instance Type's catalogue record. Returns { arch } or { why }; nothing is inferred
// from an OS or a name, and two sources that disagree are unknown rather than ranked.
function resolveSourceArchitecture(row, typeArchitectures) {
  const stated = String(row["CPU Architecture"] || "").trim();
  const type = String(row["Current Instance Type"] || "").trim();
  const fromType =
    (type && safeMapGet(typeArchitectures, type.toLowerCase())) || "";
  if (stated) {
    const match = STATED_ARCHITECTURES.find(([re]) => re.test(stated));
    if (!match) return { why: "CPU Architecture value not recognised" };
    if (fromType && fromType !== match[1]) {
      return { why: "CPU Architecture and Current Instance Type disagree" };
    }
    return { arch: match[1] };
  }
  if (fromType) return { arch: fromType };
  return {
    why: type
      ? "Current Instance Type not resolved"
      : "source architecture not stated",
  };
}

// The architecture cell for one pick. It compares architectures only, so it never
// says "compatible": a matching architecture does not prove the workload will run.
function describeArchitecture(source, pick) {
  if (!pick || pick.instanceType === "No data available") return "N/A";
  const target = pick.architecture || "";
  if (!source.arch) {
    const picked = target
      ? `pick is ${target}`
      : "pick architecture not in data";
    return `Unknown: ${source.why} (${picked})`;
  }
  if (!target) return "Unknown: pick architecture not in data";
  if (source.arch === target) return `Same architecture (${target})`;
  return `Different architecture: source ${source.arch}, pick ${target}; ${source.arch} builds will not run natively`;
}

// A database row's columns for one provider, under the same names a VM's use.
function sizeDatabaseRow(
  result,
  providerUpper,
  {
    data,
    request,
    cpu,
    memory,
    util,
    options,
    generateLikeToLike,
    generateOptimized,
    restriction,
  },
) {
  const noMatch = (pick) => {
    if (!pick.name) result[`${providerUpper} No Match Reason`] = pick.why;
  };
  if (generateLikeToLike) {
    const pick = sizeDatabase(data, request, cpu, memory, restriction);
    writeDatabasePick(
      result,
      `${providerUpper} Like-to-Like`,
      pick,
      `Cheapest class holding ${cpu} vCPU / ${memory} GiB`,
      options.ruleTrace,
    );
    noMatch(pick);
  }
  if (generateOptimized) {
    const prefix = `${providerUpper} Optimized`;
    if (util.cpu > 0) {
      const target = targetCpuFor(cpu, util.cpu, options);
      const pick = sizeDatabase(data, request, target, memory, restriction);
      writeDatabasePick(
        result,
        prefix,
        pick,
        `CPU ${cpu} → ${target} vCPU at ${util.cpu}% utilization; memory is matched as it is`,
        options.ruleTrace,
        () =>
          writeImpact(
            result,
            providerUpper,
            cpu,
            memory,
            pick.name ? pick : null,
          ),
      );
      if (!generateLikeToLike) noMatch(pick);
    } else {
      writeDatabasePick(
        result,
        prefix,
        { why: "Not sized: no CPU utilization data" },
        "",
        options.ruleTrace,
        () => writeImpact(result, providerUpper, cpu, memory, null),
      );
      result[`${prefix} Instance`] = "No utilization data";
      if (!generateLikeToLike) {
        result[`${providerUpper} No Match Reason`] =
          "No CPU utilization data in CSV";
      }
    }
  }
  result[`${providerUpper} Most Cost Optimized`] = "";
  result[`${providerUpper} Workload Based`] = "";
  result[`${providerUpper} Newest Generation`] = "";
  result[`${providerUpper} Best Network`] = "";
}

// Enhanced integration function with multi-provider support.
// Optional hooks = { onProgress(done, total), yieldEvery } — when provided,
// the row loop reports progress and yields to the event loop every
// `yieldEvery` rows (used by the worker and the main-thread fallback).
window.getInstanceRecommendationWithSelector = async function (
  csvData,
  selectedProviders,
  options,
  hooks,
) {
  // Extract recommendation type preferences
  const generateLikeToLike = options.generateLikeToLike !== false; // Default to true
  const generateOptimized = options.generateOptimized === true; // Default to false

  // Create selectors for each provider
  const selectors = {};
  const initPromises = [];
  const selectorCache =
    (hooks && hooks.selectorCache) || window._prewarmedSelectors;

  for (const provider of selectedProviders) {
    try {
      // Reuse a pre-warmed selector if available — all regions already parsed in background
      const selector =
        (selectorCache && selectorCache[provider]) ||
        InstanceSelectorFactory.createSelector(provider);

      // Extract regions for this provider
      const regionColumn =
        InstanceSelectorFactory.getProviderRegionColumn(provider);
      const regions = extractUniqueRegions(csvData, regionColumn, provider);

      initPromises.push(
        selector.initialize(csvData, regions).then(() => {
          selectors[provider] = selector;
        }),
      );
    } catch (error) {
      console.error("Failed to create selector for %s:", provider, error);
    }
  }

  // Wait for all selectors to initialize
  await Promise.all(initPromises);

  const onProgress =
    hooks && typeof hooks.onProgress === "function" ? hooks.onProgress : null;
  const yieldEvery = (hooks && hooks.yieldEvery) || 25;

  // User-defined rules are normalised ONCE for the whole run; the per-row matcher
  // (_matchUserRules) trusts canonical rules. Falls back to the raw list if the
  // normaliser is unavailable (older load order); _matchUserRules is null-tolerant.
  const userRulesNorm =
    options.userRules && options.userRules.length
      ? typeof normalizeUserRules === "function"
        ? normalizeUserRules(options.userRules)
        : options.userRules
      : [];

  // The sizing policy is validated ONCE for the run. The page snapshots it into the
  // options before the worker starts; a run that asks for the policy but cannot check
  // it has no defensible statistic to fall back to, so it fails loudly instead of
  // quietly sizing every row on the average.
  const sizingPolicyForRun =
    options.utilizationStatistic === "policy"
      ? validatedSizingPolicy(options.sizingPolicy)
      : null;
  const policyProblems =
    (sizingPolicyForRun && options.sizingPolicyProblems) || [];

  // Process each row with all providers
  /** @type {any[] & { priceSavings?: any, sizingPolicy?: any }} */
  const results = [];
  // Aggregate-only relative price comparison (the no-pricing rule, narrowed 2026-09-14
  // — see ROADMAP.md's 3.17). Summed per provider from the same rows
  // computeSizingSavings already pairs (both a like-to-like AND an optimized match),
  // reading `.price` off the result objects BEFORE it is dropped below — the row
  // objects that reach `results` (and every export) never carry a price field, only
  // this array-level total does. No absolute price is ever attached to a row.
  const priceSavings = {};
  // Pool columns exist only in a run that has a node pool, on every row of it.
  const runHasNodePools = csvData.some(isNodePoolRow);
  const runHasDatabases = csvData.some(isDatabaseRow);
  for (let index = 0; index < csvData.length; index++) {
    const row = csvData[index];
    const result = withoutEngineColumns(row);

    // Which statistic sized the row. Recorded on every row so a small-looking
    // recommendation can be traced to its basis — especially a fallback, or CPU
    // and memory sized on different statistics. The key is created here to keep its
    // column position; the value is set once the row's rule inputs are known.
    if (generateOptimized) {
      result["Sized On"] = "";
      result["Workload Signature"] = "";
    }
    if (generateOptimized && sizingPolicyForRun) {
      result["Review Flag"] = "";
      result["Policy Chain"] = "";
    }

    // Per-row rule inputs: CSV column → UI page default → built-in default. These
    // four dimensions don't depend on the provider, so they (and the user-rule match
    // reading them) are resolved ONCE per row here, not per provider. Only rowMinGen
    // (native to each cloud) and the exclude-token provider mapping stay in the loop.
    const rowEnv = (
      row["ENV"] ||
      row["Environment"] ||
      options.ruleDefaultEnv ||
      ""
    ).trim();
    const rowOS = (
      row["OS"] ||
      row["Operating System"] ||
      options.ruleDefaultOS ||
      ""
    ).trim();
    const rowWorkload = resolveRowWorkload(row, options);
    const rowCompliance = (
      row["Compliance"] ||
      options.ruleDefaultCompliance ||
      ""
    ).trim();
    // Utilization is a property of the VM, not of any provider, so it is resolved
    // once per row and shared by every provider's optimized pass. Under the policy
    // each row's statistic comes from its ENV, Criticality and Workload, so this runs
    // after those are resolved.
    // A row that is not sized here keeps every column, so the schema is the same on
    // every row, and says why in each provider's reason.
    const notSized = unsizedServiceReason(row);
    const nodePool = isNodePoolRow(row);
    const database = isDatabaseRow(row) && !notSized;
    const resolved =
      options.utilizationStatistic === "policy"
        ? resolvePolicyUtilization(row, sizingPolicyForRun, {
            env: rowEnv,
            criticality: row["Criticality"],
            workload: rowWorkload,
          })
        : resolveUtilization(row, options.utilizationStatistic);
    // A database is resized on CPU alone; its memory is matched as it is.
    const util = database ? { ...resolved, memory: 0 } : resolved;
    if (generateOptimized && !notSized) {
      result["Workload Signature"] = describeWorkloadSignature(row);
      result["Sized On"] =
        describeSizedOn(util) +
        describePolicyBasis(util) +
        (policyProblems.length ? " · saved policy not used in full" : "");
    }
    if (generateOptimized && !notSized && sizingPolicyForRun) {
      result["Policy Chain"] = `${util.policyChain}. Read: ${
        describeSizedOn(util) || "no utilization reading"
      }`;
    }
    // The safety veto: a second metric that stops a downsize the sizing statistic
    // would make against a VM whose own readings show it saturating. Policy runs only.
    const veto =
      sizingPolicyForRun && !notSized
        ? evaluateDownsizeVeto(row, util, options, sizingPolicyForRun.veto)
        : null;
    if (generateOptimized && veto) result["Review Flag"] = veto.text;
    const rowUserRules =
      userRulesNorm.length && typeof _matchUserRules === "function"
        ? _matchUserRules(
            {
              env: rowEnv,
              os: rowOS,
              workload: rowWorkload,
              compliance: rowCompliance,
            },
            userRulesNorm,
          )
        : { excludeTokens: [], includeOnlyTokens: [], fired: [] };

    // Effective size for this row. Normally the provisioned CPU Count / Memory (GB).
    // In cloud-to-cloud mode, when BOTH are blank and the row names a Current Instance
    // Type whose specs were resolved on the main thread (options.derivedSpecs, keyed by
    // lowercased type), the size is DERIVED from that type. Explicit CPU/Memory ALWAYS
    // win: derivation only fills a row carrying neither, so a normal upload is
    // untouched. Resolved once per row — the derived size is a property of the VM.
    let cpu = parseInt(row["CPU Count"]) || 0;
    let memory = parseFloat(row["Memory (GB)"]) || 0;
    let sizedFrom = "";
    let c2cUnresolvedType = "";
    if (options.cloudToCloud && cpu === 0 && memory === 0) {
      const currentType = String(row["Current Instance Type"] || "").trim();
      const derived =
        currentType && options.derivedSpecs
          ? safeMapGet(options.derivedSpecs, currentType.toLowerCase())
          : "";
      if (derived && derived.cpu > 0 && derived.memory > 0) {
        cpu = derived.cpu;
        memory = derived.memory;
        sizedFrom = currentType;
      } else if (currentType) {
        // A named source type we couldn't resolve to specs — recorded so the
        // No-Match reason names it, not the generic "CPU Count is 0".
        c2cUnresolvedType = currentType;
      }
    }

    const sourceArchitecture = resolveSourceArchitecture(
      row,
      options.sourceArchitectures,
    );

    selectedProviders.forEach((provider) => {
      const selector = selectors[provider];
      if (!selector) {
        console.warn(`No selector available for ${provider}`);
        return;
      }

      // cpu / memory are resolved once per row above the provider loop (they do
      // not vary by provider, and in cloud-to-cloud mode may be derived there).
      const cpuUtil = util.cpu;
      const memoryUtil = util.memory;
      const regionColumn =
        InstanceSelectorFactory.getProviderRegionColumn(provider);
      const region = row[regionColumn] || "";

      // rowEnv/rowOS/rowWorkload/rowCompliance are resolved once per row above (they
      // don't vary by provider). MinGen is resolved per PROVIDER, most specific first:
      // this cloud's CSV column, then its page default, then the shared column/default
      // a single-provider page supplies. Each value is native to its cloud, never
      // translated.
      const rowMinGen = (
        row[InstanceSelectorFactory.getProviderMinGenColumn(provider)] ||
        options[InstanceSelectorFactory.getProviderMinGenOption(provider)] ||
        row["Min Gen"] ||
        row["MinGen"] ||
        options.ruleDefaultMinGen ||
        ""
      ).trim();

      const providerUpper = provider.toUpperCase();

      // Always initialize shared columns so schema is consistent across all rows
      result[`${providerUpper} Rules Applied`] = "";
      result[`${providerUpper} No Match Reason`] = "";
      result[`${providerUpper} Nearest Miss`] = "";
      // A tighter custom-shape suggestion, where the provider sells one. Empty on
      // every one of its rows for column consistency; filled below when warranted.
      const customFitColumn = Providers.find(provider)?.customFitColumn;
      if (customFitColumn) result[customFitColumn] = "";

      // Per-row Exclude: merge CSV "Exclude" column with page-level excludeTypes
      const rowExcludeRaw = (row["Exclude"] || "").trim();
      const rowExcludeExtra = rowExcludeRaw
        ? rowExcludeRaw
            .split(",")
            .map((t) => ({ provider, type: t.trim() }))
            .filter((e) => e.type)
        : [];
      // Per-row Include Only: the symmetric twin of Exclude — an allow-list of
      // families/types this VM may land on, applied as an intersection with run-level
      // filters (see applyFilters). Row-level only for now, so plain token strings
      // scoped to the provider being filtered.
      const rowIncludeRaw = (row["Include Only"] || "").trim();
      const rowIncludeOnly = rowIncludeRaw
        ? rowIncludeRaw
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : [];
      // User-defined rules: conditionals the user authored ("if ENV=production,
      // exclude t3"). Each matching rule contributes tokens to the row's Exclude /
      // Include Only (same machinery the CSV columns feed) and its label to Rules
      // Applied. Include Only tokens JOIN the column's allow-list (union); Exclude
      // tokens add to what's dropped. Match is hoisted above the loop; only exclude
      // tokens are re-scoped to this provider (a merged Exclude entry carries
      // { provider, type }).
      const userRuleLabels = rowUserRules.fired;
      const userExcludeExtra = rowUserRules.excludeTokens.map((t) => ({
        provider,
        type: t,
      }));
      const userIncludeOnly = rowUserRules.includeOnlyTokens;
      const mergedExclude = [
        ...(options.excludeTypes || []),
        ...rowExcludeExtra,
        ...userExcludeExtra,
      ];
      const mergedIncludeOnly = [...rowIncludeOnly, ...userIncludeOnly];
      const rowOptions = {
        ...options,
        ...(nodePool
          ? {
              nodePool: true,
              nodeFloorVCpus: NODE_FLOOR_VCPUS,
              nodeFloorMemory: NODE_FLOOR_MEMORY_GIB,
            }
          : {}),
        rowEnv,
        rowOS,
        rowWorkload,
        rowCompliance,
        rowMinGen,
        // The row's resolved utilization, so the rule engine can tell a busy Dev box
        // from an idle one. Same figures that drive the N/2 rules — a rule keyed on
        // "low utilization" and the sizing pass must not disagree on what the row read.
        // A row the veto is holding, on CPU or on memory, is not a confirmed idler. Zero is "unknown", which
        // the Dev/Test burstable preference does not treat as low, so a saturating VM is
        // not handed a credit-limited instance because its sizing statistic was an average.
        rowCpuUtil: veto && (veto.held.cpu || veto.held.memory) ? 0 : util.cpu,
        rowMemoryUtil: util.memory,
        ...(veto
          ? {
              holdCpuDownsize: veto.held.cpu,
              holdMemoryDownsize: veto.held.memory,
            }
          : {}),
        excludeTypes: mergedExclude.length
          ? mergedExclude
          : options.excludeTypes,
        includeOnlyTypes: mergedIncludeOnly.length
          ? mergedIncludeOnly
          : options.includeOnlyTypes,
      };

      // Fired user-rule labels are the row's audit of which authored rules matched
      // it, which is true whether or not a pick came back — so every outcome path
      // (a match, a missing-data row, an error row) routes through here. Applied at
      // most once: an error thrown AFTER the success-path call would otherwise
      // prepend the same labels a second time.
      let userLabelsApplied = false;
      const applyUserRuleLabels = () => {
        if (userLabelsApplied || !userRuleLabels.length) return;
        userLabelsApplied = true;
        const key = `${providerUpper} Rules Applied`;
        result[key] = [userRuleLabels.join(" | "), result[key] || ""]
          .filter(Boolean)
          .join(" | ");
      };

      // `!(x > 0)`, not `=== 0`: a negative size is a requirement every instance
      // meets, so it would silently size the row to the smallest one.
      if (notSized || !region || !(cpu > 0) || !(memory > 0)) {
        const placeholder = notSized ? "Not sized" : "Missing data";
        const noMatchReason = notSized
          ? notSized
          : !region
            ? `No ${providerUpper} region specified in CSV`
            : c2cUnresolvedType
              ? `Current Instance Type "${c2cUnresolvedType}" not recognised — provide CPU Count / Memory (GB)`
              : cpu < 0
                ? "CPU Count is negative"
                : cpu === 0
                  ? "CPU Count is 0 or missing"
                  : memory < 0
                    ? "Memory (GB) is negative"
                    : "Memory (GB) is 0 or missing";
        // An unsized row is expected, not a fault in the file.
        if (!notSized) {
          console.warn(
            `Missing data for ${provider} in row ${index + 1}: ${noMatchReason}`,
          );
        }
        result[`${providerUpper} No Match Reason`] = noMatchReason;

        if (generateLikeToLike) {
          result[`${providerUpper} Like-to-Like Instance`] = placeholder;
          result[`${providerUpper} Like-to-Like Family`] = "N/A";
          result[`${providerUpper} Like-to-Like vCPUs`] = "N/A";
          result[`${providerUpper} Like-to-Like Memory (GiB)`] = "N/A";
          result[`${providerUpper} Like-to-Like Architecture`] = "N/A";
          writeExplanation(
            result,
            `${providerUpper} Like-to-Like`,
            null,
            `Not sized: ${noMatchReason}`,
            options.ruleTrace,
          );
        }

        if (generateOptimized) {
          result[`${providerUpper} Optimized Instance`] = placeholder;
          result[`${providerUpper} Optimized Family`] = "N/A";
          result[`${providerUpper} Optimized vCPUs`] = "N/A";
          result[`${providerUpper} Optimized Memory (GiB)`] = "N/A";
          result[`${providerUpper} Optimized Architecture`] = "N/A";
          writeImpact(result, providerUpper, cpu, memory, null);
          writeExplanation(
            result,
            `${providerUpper} Optimized`,
            null,
            `Not sized: ${noMatchReason}`,
            options.ruleTrace,
          );
        }
        // Alternative-strategy columns carry the same shape on every row.
        result[`${providerUpper} Most Cost Optimized`] = "";
        result[`${providerUpper} Workload Based`] = "";
        result[`${providerUpper} Newest Generation`] = "";
        result[`${providerUpper} Best Network`] = "";
        // No rule was evaluated for a row of a service that is not sized.
        if (!notSized) applyUserRuleLabels();
        return;
      }

      try {
        if (database) {
          const normalized = selector.normalizeRegionForJS(region);
          const key = selector._resolveManifestKey(normalized);
          sizeDatabaseRow(result, providerUpper, {
            data: Providers.data(provider, "DATABASE"),
            request: {
              ...readDatabaseRequest(row),
              region: key || normalized,
              // Nothing is known about what a region absent from the list offers.
              unknownRegion:
                !key && Providers.data(provider, "REGION_KEYS") ? region : "",
            },
            cpu,
            memory,
            util,
            options: rowOptions,
            // User rules are not applied to a database, so their tokens stay out.
            restriction: databaseRestriction(selector, {
              ...rowOptions,
              excludeTypes: [
                ...(options.excludeTypes || []),
                ...rowExcludeExtra,
              ],
            }),
            generateLikeToLike,
            generateOptimized,
          });
          return;
        }

        // Where the alternative-strategy picks come from: the like-to-like
        // result (computed against the requested size) when present, else the
        // optimized result (against its target) on an optimized-only run.
        let altSource = null;
        let likeToLikeResult = null;
        if (generateLikeToLike) {
          const likeToLike = selector.getLikeToLikeInstance(
            region,
            cpu,
            memory,
            rowOptions,
          );
          // Only when it actually matched. A no-match like-to-like carries no
          // alternatives, and pinning altSource to it would suppress the ones the
          // optimized fallback can supply on a "both" run.
          altSource =
            likeToLike.instanceType === "No data available" ? null : likeToLike;
          likeToLikeResult = altSource;
          result[`${providerUpper} Like-to-Like Instance`] =
            likeToLike.instanceType;
          // The provider's own family category, from the region data — never parsed
          // back out of the instance name (Azure's family isn't a function of its
          // name: b2ms→bs, d16lsv6→dlsv6).
          result[`${providerUpper} Like-to-Like Family`] =
            likeToLike.familyName;
          result[`${providerUpper} Like-to-Like vCPUs`] = likeToLike.vCpus;
          result[`${providerUpper} Like-to-Like Memory (GiB)`] =
            likeToLike.memory;
          result[`${providerUpper} Like-to-Like Architecture`] =
            describeArchitecture(sourceArchitecture, likeToLike);
          writeExplanation(
            result,
            `${providerUpper} Like-to-Like`,
            likeToLike.explanation,
            likeToLike.reason,
            options.ruleTrace,
          );
          result[`${providerUpper} Rules Applied`] =
            likeToLike.rulesApplied || "";
          if (
            likeToLike.instanceType === "No data available" &&
            likeToLike.reason
          ) {
            result[`${providerUpper} No Match Reason`] = likeToLike.reason;
            result[`${providerUpper} Nearest Miss`] = formatNearestMiss(
              likeToLike.nearestMiss,
            );
          }
        }

        if (generateOptimized) {
          if (cpuUtil > 0 || memoryUtil > 0) {
            const optimized = selector.getOptimizedInstance(
              region,
              cpu,
              memory,
              cpuUtil,
              memoryUtil,
              rowOptions,
            );
            if (!altSource) altSource = optimized;
            result[`${providerUpper} Optimized Instance`] =
              optimized.instanceType;
            result[`${providerUpper} Optimized Family`] = optimized.familyName;
            result[`${providerUpper} Optimized vCPUs`] = optimized.vCpus;
            result[`${providerUpper} Optimized Memory (GiB)`] =
              optimized.memory;
            result[`${providerUpper} Optimized Architecture`] =
              describeArchitecture(sourceArchitecture, optimized);
            writeImpact(result, providerUpper, cpu, memory, optimized);
            writeExplanation(
              result,
              `${providerUpper} Optimized`,
              optimized.explanation,
              optimized.reason,
              options.ruleTrace,
            );

            // Aggregate-only relative price comparison — same pairing rule as
            // computeSizingSavings (app-core.js): only rows where BOTH passes
            // matched, so the two totals describe the same fleet subset. Both
            // prices are already resolved for the row's own OS (base-instance-
            // selector's `_poolForOS` remaps `.price` before either result is
            // built), so this never accidentally compares a Linux rate against
            // a Windows one. Zero/undefined prices are excluded rather than
            // treated as free, matching `isValidInstance`'s own price>0 guard.
            // Node pools stay out: the savings figure covers compute rows.
            if (
              !nodePool &&
              likeToLikeResult &&
              optimized.instanceType !== "No data available" &&
              likeToLikeResult.price > 0 &&
              optimized.price > 0
            ) {
              const bucket = (priceSavings[providerUpper] = priceSavings[
                providerUpper
              ] || {
                l2lTotal: 0,
                optTotal: 0,
                rows: 0,
              });
              bucket.l2lTotal += likeToLikeResult.price;
              bucket.optTotal += optimized.price;
              bucket.rows += 1;
            }

            if (!generateLikeToLike) {
              result[`${providerUpper} Rules Applied`] =
                optimized.rulesApplied || "";
              if (
                optimized.instanceType === "No data available" &&
                optimized.reason
              ) {
                result[`${providerUpper} No Match Reason`] = optimized.reason;
                result[`${providerUpper} Nearest Miss`] = formatNearestMiss(
                  optimized.nearestMiss,
                );
              }
            }
          } else {
            result[`${providerUpper} Optimized Instance`] =
              "No utilization data";
            result[`${providerUpper} Optimized Family`] = "N/A";
            result[`${providerUpper} Optimized vCPUs`] = "N/A";
            result[`${providerUpper} Optimized Memory (GiB)`] = "N/A";
            result[`${providerUpper} Optimized Architecture`] = "N/A";
            writeImpact(result, providerUpper, cpu, memory, null);
            writeExplanation(
              result,
              `${providerUpper} Optimized`,
              null,
              "Not sized: no CPU/Memory utilization data",
              options.ruleTrace,
            );
            if (!generateLikeToLike) {
              result[`${providerUpper} No Match Reason`] =
                "No CPU/Memory utilization data in CSV";
            }
          }
        }

        // User-defined rules that fired for this row are named in Rules Applied
        // alongside the built-in rules. Prepended here so it covers both the
        // like-to-like and optimized-only assignments above.
        applyUserRuleLabels();

        // Custom-shape suggestion: when the standard pick (altSource) over-provisions
        // past the threshold and the run doesn't exclude Custom, name the tighter
        // shape. No pricing (D8) — the judgement is vCPU/RAM headroom.
        if (
          customFitColumn &&
          typeof selector.customFitSuggestion === "function"
        ) {
          result[customFitColumn] = selector.customFitSuggestion(
            altSource,
            Math.max(cpu, rowOptions.nodeFloorVCpus || 0),
            Math.max(memory, rowOptions.nodeFloorMemory || 0),
            rowOptions,
          );
        }

        // Alternative-strategy picks (Most Cost Optimized / Workload Based /
        // Newest Generation / Best Network), from the valid pool the primary
        // pick came from.
        const alt = (altSource && altSource.alternatives) || {};
        result[`${providerUpper} Most Cost Optimized`] = formatAlternative(
          alt.cost,
        );
        result[`${providerUpper} Workload Based`] = formatAlternative(
          alt.workload,
        );
        result[`${providerUpper} Newest Generation`] = formatAlternative(
          alt.newestGen,
        );
        result[`${providerUpper} Best Network`] = formatAlternative(
          alt.bestNetwork,
        );
      } catch (error) {
        console.error(
          "Error processing %s for row %s:",
          provider,
          index + 1,
          error,
        );
        result[`${providerUpper} No Match Reason`] = `Error: ${error.message}`;

        if (generateLikeToLike) {
          result[`${providerUpper} Like-to-Like Instance`] = "Error";
          result[`${providerUpper} Like-to-Like Family`] = "Error";
          result[`${providerUpper} Like-to-Like vCPUs`] = "Error";
          result[`${providerUpper} Like-to-Like Memory (GiB)`] = "Error";
          result[`${providerUpper} Like-to-Like Architecture`] = "Error";
          writeExplanation(
            result,
            `${providerUpper} Like-to-Like`,
            null,
            `Not sized: ${error.message}`,
            options.ruleTrace,
          );
        }

        if (generateOptimized) {
          result[`${providerUpper} Optimized Instance`] = "Error";
          result[`${providerUpper} Optimized Family`] = "Error";
          result[`${providerUpper} Optimized vCPUs`] = "Error";
          result[`${providerUpper} Optimized Memory (GiB)`] = "Error";
          result[`${providerUpper} Optimized Architecture`] = "Error";
          writeImpact(result, providerUpper, cpu, memory, null);
          writeExplanation(
            result,
            `${providerUpper} Optimized`,
            null,
            `Not sized: ${error.message}`,
            options.ruleTrace,
          );
        }
        result[`${providerUpper} Most Cost Optimized`] = "Error";
        result[`${providerUpper} Workload Based`] = "Error";
        result[`${providerUpper} Newest Generation`] = "Error";
        result[`${providerUpper} Best Network`] = "Error";
        // User rules are not applied to a database, so a failed one names none.
        if (!database) applyUserRuleLabels();
      }
    });

    if (runHasNodePools || runHasDatabases) {
      result["Service Note"] = database ? DATABASE_NOTE : "";
    }

    if (runHasNodePools) {
      const count = nodePool && !notSized ? machineCount(row) : 0;
      const total = (perNode) =>
        count && Number(perNode) > 0
          ? Math.round(count * Number(perNode) * 100) / 100
          : "";
      result["Pool vCPUs"] = total(cpu);
      result["Pool Memory (GB)"] = total(memory);
      for (const provider of selectedProviders) {
        const providerUpper = provider.toUpperCase();
        if (generateLikeToLike) {
          result[`${providerUpper} Like-to-Like Pool vCPUs`] = total(
            result[`${providerUpper} Like-to-Like vCPUs`],
          );
          result[`${providerUpper} Like-to-Like Pool Memory (GiB)`] = total(
            result[`${providerUpper} Like-to-Like Memory (GiB)`],
          );
        }
        if (generateOptimized) {
          result[`${providerUpper} Optimized Pool vCPUs`] = total(
            result[`${providerUpper} Optimized vCPUs`],
          );
          result[`${providerUpper} Optimized Pool Memory (GiB)`] = total(
            result[`${providerUpper} Optimized Memory (GiB)`],
          );
        }
      }
      if (count) {
        result["Service Note"] =
          `Node count unchanged; at least ${NODE_FLOOR_VCPUS} vCPU / ${NODE_FLOOR_MEMORY_GIB} GiB per node, no burstable types. Pod requests, daemonset and kubelet reservations and per-node pod limits are not checked`;
      }
    }

    // Family Equivalence: one summary column, multi-cloud runs only — reads each
    // provider's chosen family class and says whether the clouds agree on the KIND of
    // machine. Named in preview.js's allow-list too, or it wouldn't render.
    if (selectedProviders.length > 1) {
      result["Family Equivalence"] = describeFamilyEquivalence(
        result,
        selectedProviders,
      );
    }

    // Cloud-to-cloud transparency: name the source instance type a row's size was
    // derived from (empty for a row sized on its own CPU/Memory). Added for every row
    // only when the mode is on, so the column is absent from a normal upload.
    if (options.cloudToCloud) {
      result["Sized From"] = sizedFrom;
    }

    results.push(result);

    if (
      onProgress &&
      ((index + 1) % yieldEvery === 0 || index + 1 === csvData.length)
    ) {
      onProgress(index + 1, csvData.length);
      // Yield so the environment can paint / deliver messages
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  // The policy this run sized on, null when it sized without one. Array-level like
  // priceSavings, so it reaches no row or export; a structured clone keeps it.
  results.sizingPolicy = options.generateOptimized
    ? sizingPolicyForRun &&
      recordSizingPolicy(sizingPolicyForRun, policyProblems)
    : null;

  // Finished here, once, rather than left as raw totals for a caller to divide —
  // one definition of the percentage (CANONICAL-SOURCES.md), not a formula
  // hand-copied into every place that displays it. Attached to the ARRAY, never
  // to a row: `results.priceSavings`, not `results[i].priceSavings` — so no
  // export or column-derivation code that reads a row's own keys is affected.
  results.priceSavings = {};
  for (const [providerUpper, bucket] of Object.entries(priceSavings)) {
    if (bucket.l2lTotal <= 0) continue; // avoid a divide-by-zero / Infinity%
    results.priceSavings[providerUpper] = {
      pct: Math.round(
        ((bucket.l2lTotal - bucket.optTotal) / bucket.l2lTotal) * 100,
      ),
      rows: bucket.rows,
    };
  }

  return results;
};

// The utilization statistic a run sizes against. "avg" is the default; p95/peak are
// opt-in and only do anything when the CSV carries those columns. Defined HERE, not
// app-core.js (like safeMapGet): this is the one shared module loaded in BOTH the
// worker and main thread, and app-core.js isn't in the worker's importScripts.
const UTILIZATION_STATISTICS = {
  avg: {
    label: "Average",
    cpu: "CPU Utilization",
    memory: "Memory Utilization",
  },
  p90: {
    label: "p90",
    cpu: "CPU Utilization p90",
    memory: "Memory Utilization p90",
  },
  p95: {
    label: "p95",
    cpu: "CPU Utilization p95",
    memory: "Memory Utilization p95",
  },
  p99: {
    label: "p99",
    cpu: "CPU Utilization p99",
    memory: "Memory Utilization p99",
  },
  peak: {
    label: "Peak",
    cpu: "CPU Utilization Peak",
    memory: "Memory Utilization Peak",
  },
};

// Fallback order once the requested statistic is missing for a row. Per ROW, not per
// run: a fleet export often has p95 for monitored VMs and only an average for the
// rest, and dropping those to "No utilization data" is worse than sizing on what they
// have. Preferring the HIGHER statistic first is deliberate — sizing lower under-provisions.
// Each chain lists every higher statistic (ascending) before any lower one (descending),
// so the first reading found is never lower than the requested statistic when one exists.
const UTILIZATION_FALLBACK = {
  avg: ["avg", "p90", "p95", "p99", "peak"],
  p90: ["p90", "p95", "p99", "peak", "avg"],
  p95: ["p95", "p99", "peak", "p90", "avg"],
  p99: ["p99", "peak", "p95", "p90", "avg"],
  peak: ["peak", "p99", "p95", "p90", "avg"],
};

// Reads one dimension (cpu/memory) for a row, walking its OWN fallback chain from the
// requested statistic. Returns { value, statistic, fellBack } — statistic is the one
// actually used. Values are untrusted CSV cells, hence the finite/positive test.
function resolveDimension(row, want, dim) {
  for (const key of UTILIZATION_FALLBACK[want]) {
    const value = readUtilizationReading(row, key, dim);
    if (value > 0) return { value, statistic: key, fellBack: key !== want };
  }
  return { value: 0, statistic: want, fellBack: false };
}

// One reading of one statistic and dimension, or 0 when the row has none. The single
// door for "does this row carry a usable reading": the sizing resolver and the
// upload-time checks all go through it, so they cannot disagree.
function readUtilizationReading(row, statistic, dim) {
  return readReadingCell(row, UTILIZATION_STATISTICS[statistic][dim]);
}

// The same rule by column name, for p50, which no run sizes on.
function readReadingCell(row, column) {
  // Own properties only. Every row is asked for the same column names, so an
  // INHERITED property of one would be returned for every VM — a single polluted
  // prototype re-sizing a whole fleet off a reading in nobody's upload.
  if (!Object.prototype.hasOwnProperty.call(row, column)) return 0;
  const n = parseFloat(row[column]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Resolves utilization for a row under the requested statistic. CPU and memory are
// resolved INDEPENDENTLY, each through its own fallback chain: a fleet export often
// carries an average for one dimension and a p95 for the other, and pinning both to
// whichever the CPU column satisfied would discard the memory reading — under-sizing
// the memory pass. Returns
// { cpu, memory, cpuStatistic, memoryStatistic, cpuFellBack, memoryFellBack }.
function resolveUtilization(row, requested) {
  const want = Object.prototype.hasOwnProperty.call(
    UTILIZATION_STATISTICS,
    requested,
  )
    ? requested
    : "avg";
  const cpu = resolveDimension(row, want, "cpu");
  const memory = resolveDimension(row, want, "memory");
  return {
    cpu: cpu.value,
    memory: memory.value,
    cpuStatistic: cpu.statistic,
    memoryStatistic: memory.statistic,
    cpuFellBack: cpu.fellBack,
    memoryFellBack: memory.fellBack,
  };
}

// The thresholds behind a Workload Signature, in percent. Bursty uses the figures the
// scale-out advisory uses (app-core.js, not loaded in the worker), so the two agree.
const SIGNATURE_IDLE_MAX = 20;
const SIGNATURE_BURST_MIN = 80;
const SIGNATURE_BUSY_MIN = 70;
const SIGNATURE_VARIABLE_SPREAD = 40;

// The shape of one dimension's readings: a typical figure (p50, else Average) beside
// a high one (Peak, else p99, else p95). One without the other cannot tell a steady
// machine from a bursty one, so it says what is missing instead of a shape.
function describeShape(row, dim) {
  const name = dim === "cpu" ? "CPU" : "Memory";
  // Unlike the sizing accessors, 0 counts: an idle reading is not a missing one.
  const read = (label, column) => {
    if (!Object.prototype.hasOwnProperty.call(row, column)) return null;
    const value = parseFloat(row[column]);
    return value >= 0 && value <= 100 ? { label, value } : null;
  };
  const typical =
    read("p50", `${name} Utilization p50`) ||
    read("Average", UTILIZATION_STATISTICS.avg[dim]);
  const high = ["peak", "p99", "p95"]
    .map((stat) =>
      read(
        UTILIZATION_STATISTICS[stat].label,
        UTILIZATION_STATISTICS[stat][dim],
      ),
    )
    .find(Boolean);
  if (!typical && !high) return "";
  if (!typical) return `${name}: not determined (no p50 or Average)`;
  if (!high) return `${name}: not determined (no p95, p99 or Peak)`;
  const basis = `(${typical.label} ${typical.value}%, ${high.label} ${high.value}%)`;
  if (typical.value > high.value) {
    return `${name}: not determined, the readings contradict ${basis}`;
  }
  let shape = "Steady";
  if (high.value <= SIGNATURE_IDLE_MAX) shape = "Idle";
  else if (
    typical.value <= SIGNATURE_IDLE_MAX &&
    high.value >= SIGNATURE_BURST_MIN
  )
    shape = "Bursty";
  else if (typical.value >= SIGNATURE_BUSY_MIN) shape = "Busy";
  else if (high.value - typical.value >= SIGNATURE_VARIABLE_SPREAD)
    shape = "Variable";
  return `${name}: ${shape} ${basis}`;
}

function describeWorkloadSignature(row) {
  return [describeShape(row, "cpu"), describeShape(row, "memory")]
    .filter(Boolean)
    .join("; ");
}

function validatedSizingPolicy(raw) {
  if (
    typeof normalizeSizingPolicy !== "function" ||
    typeof resolvePolicyStatistic !== "function"
  ) {
    throw new Error("The sizing policy module is not loaded.");
  }
  const checked = normalizeSizingPolicy(raw);
  if (!checked.ok) {
    throw new Error(
      `The sizing policy is not valid: ${checked.problems.join("; ")}`,
    );
  }
  return checked.value;
}

// The same shape as resolveUtilization, but each dimension asks for its own
// statistic: { cpu, memory } name the wanted statistic per dimension, and each falls
// back through its own chain exactly as an explicit run does.
function resolveUtilizationWants(row, wants) {
  const known = (stat) =>
    Object.prototype.hasOwnProperty.call(UTILIZATION_STATISTICS, stat)
      ? stat
      : "avg";
  const cpu = resolveDimension(row, known(wants.cpu), "cpu");
  const memory = resolveDimension(row, known(wants.memory), "memory");
  return {
    cpu: cpu.value,
    memory: memory.value,
    cpuStatistic: cpu.statistic,
    memoryStatistic: memory.statistic,
    cpuFellBack: cpu.fellBack,
    memoryFellBack: memory.fellBack,
  };
}

// Resolves a row's utilization under a sizing policy that sizingPolicyForRun has already
// validated once for the whole run.
function resolvePolicyUtilization(row, policy, inputs) {
  const choice = resolvePolicyStatistic(inputs, policy);
  const util = resolveUtilizationWants(row, choice);
  util.policyReason = choice.reason;
  util.policyChain = choice.chain;
  return util;
}

// Decides, per dimension, whether the sizing pass would downsize the row (the very test
// getOptimizedInstance applies) and, if so, whether the row's own Peak or p95 reading
// says it is saturating: Peak at or above thresholds.peakMin, or p95 above
// thresholds.p95Max. A held dimension keeps its current size and the row is flagged for
// manual review. A missing reading never holds a downsize: absent is not high.
function evaluateDownsizeVeto(row, util, options, thresholds) {
  const held = { cpu: false, memory: false };
  const reasons = [];
  for (const dim of ["cpu", "memory"]) {
    const enabled = dim === "cpu" ? options.cpuBased : options.memoryBased;
    const downsizeMax =
      dim === "cpu" ? options.cpuDownsizeMax : options.memoryDownsizeMax;
    const used = util[dim];
    if (!enabled || !(used > 0) || !(used <= downsizeMax)) continue;
    const peak = readUtilizationReading(row, "peak", dim);
    const p95 = readUtilizationReading(row, "p95", dim);
    const why = [];
    if (peak >= thresholds.peakMin) {
      why.push(`Peak ${peak}% reaches ${thresholds.peakMin}%`);
    }
    if (p95 > thresholds.p95Max) {
      why.push(`p95 ${p95}% is above ${thresholds.p95Max}%`);
    }
    if (!why.length) continue;
    held[dim] = true;
    reasons.push(
      `${dim === "cpu" ? "CPU" : "Memory"} downsize held for review: ${why.join("; ")}`,
    );
  }
  return { held, text: reasons.join(" | ") };
}

// What a policy run appends to the "Sized On" label: why that statistic was chosen.
function describePolicyBasis(util) {
  return util.policyReason ? ` · policy: ${util.policyReason}` : "";
}

// The "Sized On" label for a row. When both dimensions used the same statistic (the
// common case) it reads as one word: "Average"/"p95"/"Peak", plus " (fallback)" when
// the requested statistic was absent. When they diverge, or only one has a reading,
// it names each ("CPU: Average, Mem: p95"). Empty when the row carries no utilization.
function describeSizedOn(util) {
  const hasCpu = util.cpu > 0;
  const hasMem = util.memory > 0;
  if (!hasCpu && !hasMem) return "";
  const part = (stat, fellBack) =>
    UTILIZATION_STATISTICS[stat].label + (fellBack ? " (fallback)" : "");
  if (
    hasCpu &&
    hasMem &&
    util.cpuStatistic === util.memoryStatistic &&
    util.cpuFellBack === util.memoryFellBack
  ) {
    return part(util.cpuStatistic, util.cpuFellBack);
  }
  const bits = [];
  if (hasCpu) bits.push(`CPU: ${part(util.cpuStatistic, util.cpuFellBack)}`);
  if (hasMem)
    bits.push(`Mem: ${part(util.memoryStatistic, util.memoryFellBack)}`);
  return bits.join(", ");
}

// Fold a provider's own family-class name to a shared class, so a multi-cloud row
// reads as "did the clouds land on the same KIND of machine?". The three clouds write
// "General purpose"/"Compute optimized"/"Memory optimized"/"Storage optimized"
// verbatim (pass through unchanged); only the accelerator class has three names (AWS
// "GPU instance"/"…ASIC…"/"FPGA…", Azure "GPU", GCP "Accelerator optimized"), folded
// to one. Anything unrecognised passes through unmapped. The test mirrors
// RuleEngine.isAccelerator — `\basic\b`, not "basic", so "Basic tier" isn't swept in.
function normalizeFamilyClass(familyName) {
  const n = String(familyName || "").trim();
  if (!n) return "";
  if (/\bgpu\b|accelerat|\basic\b|\bfpga\b|\btpu\b/i.test(n))
    return "Accelerator";
  return n;
}

// The "Family Equivalence" cell for a multi-cloud row: each provider's chosen family
// class, folded and compared. Reads the like-to-like family when present, else the
// optimized — ONE column. "General purpose on AWS, AZURE, GCP" when they agree, else
// "Differs — AWS General purpose, GCP Memory optimized". Empty when none to compare.
function describeFamilyEquivalence(result, providers) {
  const usable = (v) => v && v !== "N/A" && v !== "Error";
  const entries = [];
  for (const provider of providers) {
    const P = provider.toUpperCase();
    const l2l = result[`${P} Like-to-Like Family`];
    const opt = result[`${P} Optimized Family`];
    const chosen = usable(l2l) ? l2l : usable(opt) ? opt : "";
    const cls = normalizeFamilyClass(chosen);
    if (cls) entries.push([P, cls]);
  }
  if (!entries.length) return "";
  const classes = entries.map(([, cls]) => cls);
  const allSame = classes.every((c) => c === classes[0]);
  return allSame
    ? `${classes[0]} on ${entries.map(([P]) => P).join(", ")}`
    : `Differs — ${entries.map(([P, cls]) => `${P} ${cls}`).join(", ")}`;
}

// The columns the engine writes into a result row, in one place because this module
// writes them and loads in both the worker and the main thread. An uploaded column
// with one of these names would survive the row copy and be read back as this run's
// output: a stale Like-to-Like baseline for the savings figures, a spoofed Review
// Flag. A new engine column is added here, and a test fails until it is.
const ENGINE_COLUMN_PROVIDERS = Providers.ids().map(Providers.prefix);
const ENGINE_COLUMN_SUFFIXES = [
  "Like-to-Like Instance",
  "Like-to-Like Family",
  "Like-to-Like vCPUs",
  "Like-to-Like Memory (GiB)",
  "Like-to-Like Architecture",
  "Like-to-Like Candidates",
  "Like-to-Like Exclusions",
  "Like-to-Like Reason",
  "Like-to-Like Trace",
  "Optimized Instance",
  "Optimized Family",
  "Optimized vCPUs",
  "Optimized Memory (GiB)",
  "Optimized Architecture",
  "Optimized CPU Reduction %",
  "Optimized Memory Reduction %",
  "Optimized Impact",
  "Optimized Candidates",
  "Optimized Exclusions",
  "Optimized Reason",
  "Optimized Trace",
  "Like-to-Like Pool vCPUs",
  "Like-to-Like Pool Memory (GiB)",
  "Optimized Pool vCPUs",
  "Optimized Pool Memory (GiB)",
  "Rules Applied",
  "No Match Reason",
  "Nearest Miss",
  "Most Cost Optimized",
  "Workload Based",
  "Newest Generation",
  "Best Network",
];
const ENGINE_COLUMN_SINGLES = [
  "Sized On",
  "Sized From",
  "Review Flag",
  "Workload Signature",
  "Policy Chain",
  ...Providers.all().flatMap((p) => p.customFitColumn || []),
  "Family Equivalence",
  "Pool vCPUs",
  "Pool Memory (GB)",
  "Service Note",
];
// Other modules find these columns by substring, so a header that merely contains one
// is read as engine output even when it is not an exact name.
const ENGINE_COLUMN_SUBSTRINGS = [
  "Like-to-Like Instance",
  "Optimized Instance",
  "Rules Applied",
  "No Match Reason",
  "Nearest Miss",
];
const ENGINE_COLUMN_NAMES = new Set([
  ...ENGINE_COLUMN_SINGLES,
  ...ENGINE_COLUMN_PROVIDERS.flatMap((p) =>
    ENGINE_COLUMN_SUFFIXES.map((s) => `${p} ${s}`),
  ),
]);

function isEngineOutputColumn(name) {
  const text = String(name);
  return (
    ENGINE_COLUMN_NAMES.has(text) ||
    ENGINE_COLUMN_SUBSTRINGS.some((s) => text.includes(s))
  );
}

// fromEntries, not assignment, so an input column literally named "__proto__" is kept
// as a column rather than setting a prototype.
function withoutEngineColumns(row) {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => !isEngineOutputColumn(key)),
  );
}

// Own-property-only map lookup. Keys come from untrusted CSV data; a plain object /
// JSON.parse result inherits Object.prototype, so a key like "constructor" would
// resolve to an inherited function (truthy → wins the || chains → .trim() throws).
// Defined here (shared by worker and main thread) so ingest.js reuses the same guard.
function safeMapGet(map, key) {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : "";
}

// Effective workload for a row, in precedence order: the row's own Workload cell →
// an app→workload map entry (matched on App Name) → the page default → "General".
// options.appWorkloadMap is a plain object keyed by lowercased app name.
function resolveRowWorkload(row, options) {
  const appName = (row["App Name"] || "").trim().toLowerCase();
  const fromApp = appName ? safeMapGet(options.appWorkloadMap, appName) : "";
  return (
    row["Workload"] ||
    fromApp ||
    options.ruleDefaultWorkload ||
    "General"
  ).trim();
}

// Helper function to extract unique regions for a provider
function extractUniqueRegions(csvData, regionColumn, provider) {
  const regions = new Set();

  csvData.forEach((row) => {
    const region = row[regionColumn];
    if (region && region.trim()) {
      regions.add(region.trim());
    }
  });

  // Add default region if none found
  if (regions.size === 0) {
    const defaultRegion =
      InstanceSelectorFactory.getProviderDefaultRegion(provider);
    regions.add(defaultRegion);
  }

  return regions;
}

// Enhanced utility functions for provider-specific operations
window.getProviderStatistics = function (provider) {
  try {
    const selector = InstanceSelectorFactory.createSelector(provider);
    if (selector.getFilteringStatistics) {
      return selector.getFilteringStatistics();
    }
    return null;
  } catch (error) {
    console.error(`Error getting statistics for ${provider}:`, error);
    return null;
  }
};

window.getAvailableInstanceFamilies = function (provider) {
  try {
    const selector = InstanceSelectorFactory.createSelector(provider);
    return selector.getAvailableFamilies();
  } catch (error) {
    console.error(`Error getting families for ${provider}:`, error);
    return [];
  }
};

window.validateProviderSupport = function (providers) {
  const supported = InstanceSelectorFactory.getSupportedProviders();
  const unsupported = providers.filter(
    (p) => !supported.includes(p.toLowerCase()),
  );

  if (unsupported.length > 0) {
    console.warn(`Unsupported providers: ${unsupported.join(", ")}`);
  }

  return unsupported.length === 0;
};

window.InstanceSelectorFactory = InstanceSelectorFactory;
