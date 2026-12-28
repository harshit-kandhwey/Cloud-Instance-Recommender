// Rule Engine - ENV, OS, Workload, Compliance, and MinGen rules applied before instance selection
//
// CSV input columns (also settable via UI Rule Engine defaults):
//   ENV        : Production | Staging | Dev | Test  (blank = no rules)
//   OS         : Linux | Windows | macOS             (blank = Linux)
//   Workload   : General | Database | SQL Server | Web Server | Cache | ML/AI | Batch | HPC |
//                SAP | Analytics | File Server | NoSQL | Application Server | Container Host |
//                Build Farm | Domain Controller  (blank = General)
//   Compliance : comma-separated, like Exclude/Include Only — Current-Generation Hardware |
//                AWS Nitro Enclaves | Confidential Computing | Azure Trusted Launch
//                (blank = none; legacy PCI/HIPAA/SOC2/FIPS still work — see COMPLIANCE_ALIASES)
//   Min Gen    : AWS gen number (5/6/7), Azure v-number (3/4/5), GCP family (n2/n4)
//
// Rule reference:
//   1a  Burstable exclusion  — Production/Staging block burstable instances (see isBurstable:
//       AWS/GCP real fields, Azure family-prefix proxy — no better signal exists)
//   1b  Generation + Compliance — Production, or Compliance names Current-Generation Hardware:
//       current-gen only. AWS Nitro Enclaves (AWS): Nitro required. Confidential Computing:
//       AWS Nitro reused, Azure dc*/ec* family match, GCP C2D/N2D/C3D/C4D/C3. Azure Trusted
//       Launch (Azure): the real trusted_launch field required.
//   1c  Size floor — Production/Staging: no nano/micro (AWS), ≥2 vCPUs (Azure/GCP)
//   1d  Network preference — Production + DB/Web: prefer instances with a higher
//       network tier (AWS/Azure: real published fields; GCP: no better signal exists,
//       kept as a ≥4 vCPU proxy — see hasNetworkTier)
//   OS  Windows: exclude ARM/Graviton; macOS (AWS): mac1/mac2 families only
//   MG  MinGen: exclude instances older than the specified generation (m5<m6<m7 / Dsv3<Dsv4<Dsv5 / N1<N2<N4)
//   WL  Workload preference: sort results so workload-appropriate families appear first
//   GA  Accelerators: ML/AI requires a GPU/ASIC/FPGA instance; every other
//       workload excludes one, so a GPU box is never recommended by accident
//       (isAccelerator: familyName is primary; the real GPU-count field backs
//       the blank-familyName fallback, ahead of the family-prefix list)
//   BP  Burstable preference — Dev/Test at low utilization prefers burstable
//       families (the inverse of 1a's Production/Staging exclusion)
//   SQL SQL Server: at least 4 vCPUs (virtual cores) by default, because SQL
//       Server is licensed per core with a 4-core minimum per VM — a smaller
//       box is billed for 4 anyway. options.sqlPhysicalCoreLicensing switches
//       the floor to physical cores for License Mobility/BYOL, where the
//       provider publishes a core count; where it does not, the vCPU floor stays.
//
// What differs per provider is declared in each src/providers/{id}/{id}-profile.js
// under `rules`; this file names no provider. Load the registry and profiles first.
// @ts-check

/**
 * A candidate instance as produced by the provider selectors.
 * @typedef {Object} Instance
 * @property {string} instanceType
 * @property {number} vCpus
 * @property {number} price
 * @property {string} [family]
 * @property {string} [familyName] the provider's own class ("GPU instance")
 * @property {number|string} [generation]
 * @property {number|string} [isGraviton]
 * @property {string} [processor]
 * @property {{ nitroEnclavesSupport?: number|string, baselineBandwidthGbps?: number, burstBandwidthGbps?: number, acceleratedNetworking?: number|string, cores?: number, vcpusPerCore?: number, burstMinutes?: number, sharedCpu?: number|string, gpuCount?: number, isBareMetal?: number|string, trustedLaunch?: number|string }} [originalData]
 */

/**
 * Per-row rule inputs (resolved from CSV columns / UI defaults upstream).
 * @typedef {Object} RuleOptions
 * @property {string} [rowEnv]
 * @property {string} [rowOS]
 * @property {string} [rowWorkload]
 * @property {string} [rowCompliance]
 * @property {string} [rowMinGen]
 * @property {number} [reqCpu] required vCPUs — bounds workload over-provisioning
 * @property {number} [reqMemory] required memory (GB) — bounds the same
 * @property {number} [rowCpuUtil] resolved CPU utilization % (0 = unknown)
 * @property {number} [rowMemoryUtil] resolved memory utilization % (0 = unknown)
 * @property {number} [cpuDownsizeMax] the run's "low utilization" threshold
 * @property {number} [memoryDownsizeMax] the same, for memory
 * @property {boolean} [sqlPhysicalCoreLicensing] Rule SQL's floor counts
 *   physical cores instead of vCPUs, where the provider publishes them
 */

/** @typedef {"aws"|"azure"|"gcp"} Provider */

const RuleEngine = (() => {
  // Workload → preferred instance family prefixes per provider
  // Workload → preferred instance family prefixes, as each provider declares them.
  const WORKLOAD_FAMILIES = Object.fromEntries(
    Providers.all().map((p) => [p.id, p.rules.workloadFamilies]),
  );
  // A provider's rule hooks. An unknown provider has none, so every rule takes the
  // neutral default rather than another cloud's behaviour.
  /** @param {Provider} provider */
  const rulesOf = (provider) => Providers.find(provider)?.rules || {};

  // ─── Recognised rule-value vocabularies ───────────────────────────────────
  // The SINGLE source of truth for both apply()'s matching below and the
  // upload-time hygiene check (analyzeInputHygiene in ingest.js), so a value the
  // engine treats as default is NAMED for the user. Every token lowercase, matching
  // apply()'s normalisation. Keep these exactly the vocabularies apply() matches — a
  // listed token no rule reads would report "recognised" while doing nothing.
  const ENV_PRODUCTION = ["production", "prod"];
  const ENV_STAGING = ["staging", "stage"];
  const ENV_DEV_TEST = ["dev", "development", "test", "testing", "qa"];
  // Compliance used to be four regulatory-sounding names (PCI/HIPAA/SOC2/FIPS)
  // that, in the engine, collapsed to exactly two behaviours: "current-gen
  // only" (all four) and, ONLY for PCI/HIPAA on AWS, "Nitro Enclaves
  // required." None of the four are things this tool can certify — PCI-DSS,
  // HIPAA and SOC 2 are account/program-level facts, not instance-type
  // facts — and PCI/HIPAA were literally indistinguishable in code. Renamed
  // 2026-09-05 to what they actually check, as atomic, independently
  // selectable options a CSV cell (or the page) can combine (comma-separated,
  // the same convention Exclude/Include Only already use):
  //   "current-generation hardware"  — exclude previous-generation instances
  //   "aws nitro enclaves"           — require Nitro-capable instances (AWS only)
  //   "confidential computing"       — see isConfidentialCapable below
  //   "azure trusted launch"         — see isTrustedLaunchCapable below
  // The old names still work, expanded through COMPLIANCE_ALIASES below, so
  // no existing CSV or preset breaks.
  const COMPLIANCE_ATOMIC = [
    "current-generation hardware",
    "aws nitro enclaves",
    "confidential computing",
    "azure trusted launch",
  ];
  const COMPLIANCE_ALIASES = {
    pci: ["current-generation hardware", "aws nitro enclaves"],
    hipaa: ["current-generation hardware", "aws nitro enclaves"],
    soc2: ["current-generation hardware"],
    fips: ["current-generation hardware"],
  };
  // Every token a Compliance cell may legitimately carry — the atomic set for
  // the hygiene check, PLUS the legacy names so an old CSV isn't flagged as
  // unrecognised for using them.
  const COMPLIANCE_VALUES = [
    ...COMPLIANCE_ATOMIC,
    ...Object.keys(COMPLIANCE_ALIASES),
  ];

  // A Compliance cell is a comma-separated list, like Exclude/Include Only —
  // multiple real requirements can apply to one row at once. Each token
  // expands through COMPLIANCE_ALIASES if it's a legacy name, or is used
  // as-is if it's already one of the atomic names; unrecognised tokens are
  // dropped silently here (the hygiene check is what names them to the user).
  //
  // Memoized on the raw string: apply() calls this once per row per provider,
  // and a real inventory typically shares one (or a handful of) Compliance
  // values across thousands of rows — re-splitting/re-parsing the identical
  // string every time is pure waste. Every caller only reads the returned
  // Set (`.has(...)`), never mutates it, so sharing one cached Set instance
  // across calls with the same raw string is safe. Capped so a pathological
  // CSV with a unique value per row can't grow this cache unbounded — past
  // the cap it just stops caching, falling back to the uncached computation.
  const COMPLIANCE_TOKEN_CACHE = new Map();
  const COMPLIANCE_TOKEN_CACHE_MAX = 1000;
  /** @param {string|undefined} raw */
  function expandComplianceTokens(raw) {
    const key = String(raw || "");
    const cached = COMPLIANCE_TOKEN_CACHE.get(key);
    if (cached) return cached;

    const tokens = new Set();
    key
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .forEach((t) => {
        // Own-property check: COMPLIANCE_ALIASES is a plain object literal, so an
        // untrusted t of "constructor"/"toString"/etc. would otherwise resolve to
        // an inherited Object.prototype function instead of falling through to [t].
        const expanded = Object.prototype.hasOwnProperty.call(
          COMPLIANCE_ALIASES,
          t,
        )
          ? COMPLIANCE_ALIASES[t]
          : [t];
        expanded.forEach((a) => tokens.add(a));
      });
    if (COMPLIANCE_TOKEN_CACHE.size < COMPLIANCE_TOKEN_CACHE_MAX) {
      COMPLIANCE_TOKEN_CACHE.set(key, tokens);
    }
    return tokens;
  }
  // How much an outage of this VM costs the business. Read by the hygiene check so a
  // typo is named at upload, and by the sizing policy, which picks a row's statistic
  // from it. Outside a policy run a value changes no recommendation.
  const CRITICALITY_VALUES = ["critical", "high", "medium", "low"];
  const OS_WINDOWS = ["windows", "windows server"];
  const OS_MAC = ["macos", "mac"];
  const OS_VALUES = ["linux", ...OS_WINDOWS, ...OS_MAC];

  // THE canonical "is this row Windows" test. OS_WINDOWS above is a fixed
  // vocabulary for display (the template dropdown, RECOGNIZED.os) — this is
  // the predicate every OS-branching DECISION reads. A real inventory export
  // says "Microsoft Windows Server 2022" or "Win2019", not the bare tokens
  // OS_WINDOWS lists, so this drops the vendor and matches by PREFIX. Two call
  // sites used to keep independent copies of this test — this one with an
  // EXACT match against OS_WINDOWS, base-instance-selector.js's
  // `_poolForOS` with this same prefix regex — and they disagreed on every
  // string except the two bare tokens. On GCP that mattered: its Windows
  // price is COMPOSED, never 0, so the ARM exclusion below is the ONLY
  // "cannot run Windows" signal, and a real-world OS string could satisfy
  // `_poolForOS`'s Windows pricing while skipping this exclusion entirely.
  // `_poolForOS` keeps a narrower fallback for the RuleEngine-free test
  // context; this is the one place either reads once RuleEngine is loaded.
  /** @param {string} os */
  function isWindowsOS(os) {
    const name = String(os || "")
      .trim()
      .replace(/\((?:r|tm)\)|[®™]/gi, "")
      .replace(/^(?:microsoft|ms)[\s_-]*(?=w)/i, "");
    return /^(?:windows|win(?=$|[^a-z]|server|srv|nt|xp|vista)|w2k)/i.test(
      name,
    );
  }

  // Looks like it may name Windows but is not classed so: sized as Linux, and
  // said, because guessing either way could price the wrong OS.
  /** @param {string} os */
  function isUnclassedOS(os) {
    const name = String(os || "").trim();
    return (
      !isWindowsOS(name) &&
      !/linux|darwin|winux/i.test(name) &&
      /win|w2k|microsoft|^server\s*20\d\d/i.test(name)
    );
  }

  // The recognised sets, exposed on the public API for the hygiene check. The
  // workload keys are identical across providers, so aws stands for all three.
  const RECOGNIZED = {
    env: [...ENV_PRODUCTION, ...ENV_STAGING, ...ENV_DEV_TEST],
    // The same values grouped the way the engine treats them, so a reader that must
    // class an ENV (the sizing policy) asks here instead of keeping its own copy.
    envClasses: {
      production: [...ENV_PRODUCTION],
      staging: [...ENV_STAGING],
      dev: [...ENV_DEV_TEST],
    },
    // os is the true recognised set, but the hygiene check deliberately does NOT
    // scan OS: everything but windows/macos is the Linux default, so a real
    // inventory's distro strings ("Ubuntu Linux (64-bit)") are correct, not lost
    // constraints — flagging them would fire on nearly every row.
    os: OS_VALUES,
    // Every provider's table has the same keys (pinned by a test), so any one reads.
    workload: Object.keys(Object.values(WORKLOAD_FAMILIES)[0]),
    compliance: COMPLIANCE_VALUES,
    criticality: CRITICALITY_VALUES,
  };

  // ─── Accelerator classification ───────────────────────────────────────────
  // familyName is the provider's OWN classification and is the only reliable
  // signal, so it is checked first. The exact strings present in the region
  // files (verified against us-east-1 / eastus / us-central1):
  //   AWS    "GPU instance", "Machine Learning ASIC Instances",
  //          "FPGA Instances", "Media Accelerator Instances"
  //   Azure  "GPU"
  //   GCP    "Accelerator optimized"
  // Match on substrings so a renamed/new accelerator class ("GPU instances",
  // "Accelerator-optimized") still classifies.
  const ACCELERATOR_FAMILY_NAME =
    /\bgpu\b|accelerat|\basic\b|\bfpga\b|\btpu\b/i;

  // familyName stays the PRIMARY check, not the real gpuCount field: FPGA
  // (AWS f1/f2), ML ASIC (AWS inf/trn) and media-accelerator instances are
  // accelerators this function must catch but report gpuCount 0 — they have
  // no GPU at all. Probed live 2026-09-04: AWS and GCP's `GPU` field is
  // always a real number; Azure's is free text ("2X K80", "1/2X A10"),
  // parsed to a number by fetch-vantage.js before it reaches here. Used only
  // in the blank-familyName fallback (sample/fallback data, no accelerator
  // classification to read) — ahead of the family-prefix list, which still
  // runs for FPGA/ASIC/media accelerators the count alone can't prove.
  /**
   * Is this an accelerator (GPU / ML ASIC / FPGA / media) instance?
   * @param {Instance} inst
   * @param {Provider} provider
   */
  function isAccelerator(inst, provider) {
    const familyName = inst.familyName || "";
    if (familyName) return ACCELERATOR_FAMILY_NAME.test(familyName);
    const raw = inst.originalData || {};
    const gpus = Number(raw.gpuCount);
    if (Number.isFinite(gpus) && gpus > 0) return true;
    const fam = (inst.family || "").toLowerCase();
    if (!fam) return false;
    // Fallback only, for a record with no familyName (sample/fallback data).
    return (rulesOf(provider).acceleratorPrefixes || []).some((f) =>
      fam.startsWith(f),
    );
  }

  // Rule 1d's network-tier preference (Production + DB/Web): the provider's own
  // per-type signal where it has one, else 4 vCPUs as the stand-in.
  /**
   * @param {Instance} inst
   * @param {Provider} provider
   */
  function hasNetworkTier(inst, provider) {
    const own = rulesOf(provider).hasNetworkTier;
    return own ? own(inst) : inst.vCpus >= 4;
  }

  // Burst-bandwidth headroom, used to break an exact price tie in Rule 1d and in
  // base-instance-selector's "Best Network" alternative pick — ONE definition so the
  // two can't quietly disagree about what "more burst headroom" means. A record with
  // no such field reads 0, which is correct, not a guess.
  /**
   * @param {Instance} inst
   * @returns {number}
   */
  function burstBandwidthGbps(inst) {
    const v = Number(inst.originalData?.burstBandwidthGbps);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  // Physical core count for Rule SQL's optional physical-core licensing mode
  // (options.sqlPhysicalCoreLicensing). null — never a guess — when no real count
  // can be derived, including a provider that publishes none.
  /**
   * @param {Instance} inst
   * @param {Provider} provider
   * @returns {number|null}
   */
  function physicalCores(inst, provider) {
    const own = rulesOf(provider).physicalCores;
    return own ? own(inst) : null;
  }

  // SQL Server is licensed per core with a 4-core minimum per VM, so a 1-2 vCPU pick
  // is billed as 4 anyway — the smaller box saves no licence money and only costs
  // performance. Raises the floor, not the pick (an 8 vCPU SQL box stays 8). Source:
  // Microsoft "Licensing SQL Server 2022" (four core licences minimum per VM). If
  // that floor or a customer agreement changes, this constant is the one place to edit.
  //
  // This counts VIRTUAL cores (vCPUs) by default — the licensing path for a VM
  // licensed directly, with no Software Assurance / License Mobility host-based
  // licensing involved, which Microsoft's own guidance also counts by vCPU with
  // the same 4-per-VM minimum. `options.sqlPhysicalCoreLicensing` switches the
  // floor to physical cores instead, for the License Mobility / BYOL path where
  // Microsoft counts the host's physical cores — materially different on the
  // ~2:1 hyperthreaded ratio most instances carry (an 8-vCPU instance
  // is often only 4 physical cores). Off by default: this is a licensing-model
  // choice, not a data-accuracy fix, and must not silently change anyone's
  // existing recommendations.
  const SQL_MIN_CORES = 4;
  const SQL_WORKLOADS = ["sql server", "sql", "sqlserver", "mssql"];

  // Falls back to the same 40% the N/2 rules default to, for a run that never
  // set a threshold (a like-to-like-only run carries none).
  const DEFAULT_LOW_UTILIZATION = 40;

  // Workloads that MUST land on an accelerator. Every other workload — general
  // included — must not, so a GPU box is never recommended by accident.
  const ACCELERATOR_WORKLOADS = ["ml/ai", "ml", "ai", "gpu"];

  /**
   * @param {Instance} inst
   * @param {Provider} provider
   */
  function isBurstable(inst, provider) {
    const own = rulesOf(provider).isBurstable;
    return own ? own(inst) : false;
  }

  // One home for "does this raw 1/0-encoded flag read as true" — call sites
  // below used to hand-copy this and had drifted on which forms they
  // accepted. Number(1.0) === Number(1), so "1.0" is the only extra form.
  function isFlagTrue(v) {
    return v === 1 || v === "1" || v === "1.0";
  }

  /** @param {Instance} inst */
  function isCurrentGen(inst) {
    return isFlagTrue(inst.generation);
  }

  /** @param {Instance} inst */
  function isARM(inst) {
    if (isFlagTrue(inst.isGraviton)) return true;
    const processor = (inst.processor || "").toLowerCase();
    const family = (inst.family || "").toLowerCase();
    const type = (inst.instanceType || "").toLowerCase();
    return (
      processor.includes("arm") ||
      processor.includes("graviton") ||
      processor.includes("ampere") ||
      family.startsWith("t2a") ||
      type.startsWith("t2a-")
    );
  }

  /**
   * @param {Instance} inst
   * @param {Provider} provider
   */
  function isConfidentialCapable(inst, provider) {
    const own = rulesOf(provider).isConfidentialCapable;
    return own ? own(inst) : false;
  }

  // A Min Gen value is native to its provider (a family number, a v-number or a
  // family name) and is never translated between clouds; each profile reads its own.
  // A numeric Min Gen is a whole number above zero ("6"), or its decimal-zero form
  // ("6.0", what a spreadsheet or pandas export writes). Anything else ("0", "-1",
  // "1e2", "6abc", "6.5") is not a generation. Both readers below go through here so
  // the label that says a filter applied can never disagree with the filter.
  /**
   * @param {string} raw
   * @returns {number | null}
   */
  function parseMinGenNumber(raw) {
    const m = /^(\d+)(?:\.0+)?$/.exec(raw);
    const n = m ? Number(m[1]) : 0;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  // meetsMinGeneration reads an unusable value as generation 0, which keeps
  // every instance; apply() uses this to say so rather than report a filter.
  /**
   * @param {string} minGen
   * @param {Provider} provider
   */
  function isUsableMinGen(minGen, provider) {
    const raw = String(minGen).trim();
    if (parseMinGenNumber(raw) !== null) return true;
    // Some providers name a generation by family instead of by number.
    return Boolean(rulesOf(provider).namesGeneration?.(raw));
  }

  /**
   * @param {Instance} inst
   * @param {string} minGen
   * @param {Provider} provider
   */
  function meetsMinGeneration(inst, minGen, provider) {
    if (!minGen) return true;
    const own = rulesOf(provider).meetsMinGeneration;
    if (!own) return true;
    const raw = String(minGen).trim();
    return own(inst, parseMinGenNumber(raw) || 0, raw);
  }

  /**
   * @param {string} workload
   * @param {Provider} provider
   * @returns {string[]}
   */
  function getPreferredFamilies(workload, provider) {
    const wl = (workload || "general").toLowerCase().trim();
    // Own keys only: wl is a cell from the uploaded file, and "constructor" or
    // "__proto__" would otherwise resolve to an inherited member, not a list.
    const table = WORKLOAD_FAMILIES[provider] || {};
    const own = (key) => Object.prototype.hasOwnProperty.call(table, key);
    return (own(wl) && table[wl]) || table.general || [];
  }

  // A workload preference is a nudge toward an APPROPRIATE FAMILY, never a licence to
  // over-provision. A like-to-like match may use at most 2× the requested vCPUs and
  // 4× the memory to honour it; beyond that the "preferred" instance isn't like-to-
  // like and the preference is dropped for the normal cheapest-adequate pick.
  //
  // Without the bound the preference defeated size fit: GCP's memory-optimized
  // m-series starts at 32 vCPU / 976 GiB, so a 2 vCPU / 4 GB Cache VM landed on
  // m3-ultramem-32 (16× the cores). AWS/Azure have small memory-optimized instances
  // so their preference still applies; GCP has no close-fit small member and correctly
  // falls back.
  const WORKLOAD_MAX_CPU_FACTOR = 2;
  const WORKLOAD_MAX_MEM_FACTOR = 4;

  // A provider may also bound its database preference by cost, where its preferred
  // family has no cheap small member and a close fit can be several times the cheapest
  // one; the others' memory-optimized families normally cost more than this. Burstables
  // are left out of the reference price, or a cheap one would cancel it on a Dev row.
  const DATABASE_MAX_PRICE_FACTOR = 1.5;

  function preferencePriceCeiling(instances, workload, provider) {
    const wl = (workload || "").toLowerCase().trim();
    if (!rulesOf(provider).capsDatabasePreferencePrice) return Infinity;
    if (wl !== "database" && !SQL_WORKLOADS.includes(wl)) return Infinity;
    const priced = instances.filter((i) => i.price > 0);
    const steady = priced.filter((i) => !isBurstable(i, provider));
    const reference = steady.length ? steady : priced;
    if (!reference.length) return Infinity;
    return (
      Math.min(...reference.map((i) => i.price)) * DATABASE_MAX_PRICE_FACTOR
    );
  }

  // Is this instance a close-enough like-to-like fit to be worth preferring? With no
  // requirement to bound against, everything is eligible (preserves prior behaviour).
  function isWorkloadFit(instance, reqCpu, reqMemory) {
    if (!reqCpu && !reqMemory) return true;
    const cpuOk = !reqCpu || instance.vCpus <= reqCpu * WORKLOAD_MAX_CPU_FACTOR;
    const memOk =
      !reqMemory || instance.memory <= reqMemory * WORKLOAD_MAX_MEM_FACTOR;
    return cpuOk && memOk;
  }

  // True when at least one preferred-family instance is a close-enough fit — so
  // the preference can actually be honoured without over-provisioning.
  function hasPreferredFit(instances, workload, provider, reqCpu, reqMemory) {
    const preferred = getPreferredFamilies(workload, provider);
    if (!preferred.length) return false;
    const ceiling = preferencePriceCeiling(instances, workload, provider);
    return instances.some(
      (inst) =>
        preferred.some((f) =>
          (inst.family || "").toLowerCase().startsWith(f),
        ) &&
        isWorkloadFit(inst, reqCpu, reqMemory) &&
        !(inst.price > ceiling),
    );
  }

  // Sort close-fitting preferred families first, cheapest within each tier. A
  // preferred-family instance that over-provisions past the fit bound is not treated
  // as preferred, so it can't jump ahead of the cheapest-adequate pick.
  /**
   * @param {Instance[]} instances
   * @param {string} workload
   * @param {Provider} provider
   * @param {number} [reqCpu]
   * @param {number} [reqMemory]
   */
  function sortByWorkload(instances, workload, provider, reqCpu, reqMemory) {
    const preferred = getPreferredFamilies(workload, provider);
    if (!preferred.length) return instances;
    const ceiling = preferencePriceCeiling(instances, workload, provider);
    const isPreferred = (inst) =>
      preferred.some((f) => (inst.family || "").toLowerCase().startsWith(f)) &&
      isWorkloadFit(inst, reqCpu, reqMemory) &&
      !(inst.price > ceiling);
    return [...instances].sort((a, b) => {
      const as = isPreferred(a) ? 0 : 1;
      const bs = isPreferred(b) ? 0 : 1;
      if (as !== bs) return as - bs;
      return a.price - b.price;
    });
  }

  // ─── Main entry point ─────────────────────────────────────────────────────
  // options keys used:  rowEnv, rowOS, rowWorkload, rowCompliance, rowMinGen
  // provider:           "aws" | "azure" | "gcp"
  // Returns:            { instances: [...], rules: [string, ...] }
  /**
   * @param {Instance[]} instances
   * @param {RuleOptions} options
   * @param {Provider} provider
   * @returns {{ instances: Instance[], rules: string[] }}
   */
  function apply(instances, options, provider) {
    const env = (options.rowEnv || "").toLowerCase().trim();
    const os = (options.rowOS || "linux").toLowerCase().trim();
    const workload = (options.rowWorkload || "general").toLowerCase().trim();
    const complianceTokens = expandComplianceTokens(options.rowCompliance);
    const minGen = (options.rowMinGen || "").toLowerCase().trim();
    const own = rulesOf(provider);

    let filtered = [...instances];
    const rules = [];

    // A filtering rule records how many candidates it removed, so the Rules
    // Applied column can EXPLAIN a surprising pick ("1a: Burstable excluded — 12
    // removed"), not only name the rule. Reads `filtered` against the count captured
    // before the filter, so call it AFTER the reassignment. Rules that remove nothing
    // (sort/preference, "not applied" notes) keep a plain label.
    const withCount = (label, before) => {
      const n = before - filtered.length;
      return n > 0 ? `${label} — ${n} removed` : label;
    };

    const isProd = ENV_PRODUCTION.includes(env);
    const isStaging = ENV_STAGING.includes(env);
    const isDevTest = ENV_DEV_TEST.includes(env);
    const requiresCurrentGen = complianceTokens.has(
      "current-generation hardware",
    );
    const requiresAwsNitro = complianceTokens.has("aws nitro enclaves");
    const requiresConfidential = complianceTokens.has("confidential computing");
    const requiresTrustedLaunch = complianceTokens.has("azure trusted launch");

    // ── 1a: Burstable exclusion ─────────────────────────────────────────────
    if (isProd || isStaging) {
      const before = filtered.length;
      filtered = filtered.filter((i) => !isBurstable(i, provider));
      if (filtered.length < before)
        rules.push(withCount("1a: Burstable excluded", before));
    }

    // ── 1b: Current generation (Production, or Compliance asks for it) ──────
    if (isProd || requiresCurrentGen) {
      const before = filtered.length;
      filtered = filtered.filter(isCurrentGen);
      if (filtered.length < before)
        rules.push(withCount("1b: Prev-gen excluded", before));
    }

    // ── 1b: AWS Nitro Enclaves required (Compliance) ────────────────────────
    // Always reports SOMETHING when requested, even when it doesn't apply
    // here or finds no candidate — an AWS-scoped requirement silently doing
    // nothing on an Azure/GCP row must not look identical to a row with no
    // requirement at all (the same shape Confidential Computing already
    // uses below).
    if (requiresAwsNitro) {
      if (own.isNitroCapable) {
        const before = filtered.length;
        const nitro = filtered.filter(own.isNitroCapable);
        if (nitro.length > 0) {
          filtered = nitro;
          rules.push(withCount("1b: Nitro required (Compliance)", before));
        } else {
          rules.push("1b: Nitro required (not applied — no candidate)");
        }
      } else {
        rules.push("1b: Nitro required (not applicable on this provider)");
      }
    }

    // ── 1b: Confidential computing required (all 3 providers) ───────────────
    // GCP used to be skipped here on the assumption its Confidential VM
    // support was a deployment-time flag with no type-level signal — wrong,
    // per a live GCP-docs check 2026-09-06 (see isConfidentialCapable): it
    // varies by machine series, same shape as Azure's family match. All
    // three providers now run the real check uniformly and report "not
    // applied" on the rows where it happens not to find a candidate.
    if (requiresConfidential) {
      const before = filtered.length;
      const confidential = filtered.filter((i) =>
        isConfidentialCapable(i, provider),
      );
      if (confidential.length > 0) {
        filtered = confidential;
        rules.push(withCount("1b: Confidential computing required", before));
      } else {
        rules.push(
          "1b: Confidential computing required (not applied — no candidate)",
        );
      }
    }

    // ── 1b: Azure Trusted Launch required (Compliance) ──────────────────────
    // Azure-only (neither AWS nor GCP publishes an equivalent field in this
    // feed), but still reports SOMETHING on the other providers rather than
    // silently doing nothing — same reasoning as the Nitro rule above.
    if (requiresTrustedLaunch) {
      if (own.isTrustedLaunchCapable) {
        const before = filtered.length;
        const trusted = filtered.filter(own.isTrustedLaunchCapable);
        if (trusted.length > 0) {
          filtered = trusted;
          rules.push(
            withCount("1b: Trusted Launch required (Compliance)", before),
          );
        } else {
          rules.push(
            "1b: Trusted Launch required (not applied — no candidate)",
          );
        }
      } else {
        rules.push(
          "1b: Trusted Launch required (not applicable on this provider)",
        );
      }
    }

    // ── 1c: Minimum size floor ──────────────────────────────────────────────
    if (isProd || isStaging) {
      const before = filtered.length;
      // At least 2 vCPUs, unless the provider floors by size name instead.
      filtered = filtered.filter(own.meetsSizeFloor || ((i) => i.vCpus >= 2));
      if (filtered.length < before)
        rules.push(withCount("1c: Size floor applied", before));
    }

    // ── 1d: Network preference — Production + DB/Web ────────────────────────
    if (
      isProd &&
      (workload === "database" ||
        workload === "web server" ||
        workload === "web")
    ) {
      const before = filtered.length;
      const net = filtered.filter((i) => hasNetworkTier(i, provider));
      if (net.length > 0) {
        filtered = net;
        rules.push(withCount("1d: Network-tier preference", before));

        // Where the provider publishes burst headroom. Scoped to
        // NETWORK-TIER SURVIVORS ONLY: sorting the unfiltered pool when none
        // cleared the tier would silently reorder AWS's price-tie outcome
        // even though this rule reported "not applied." The eventual pick is
        // always the cheapest survivor (base-instance-selector takes
        // filtered[0], already price-sorted from parse time; every rule
        // above only filters, never reorders), so this only ever breaks an
        // EXACT price tie — checked live 2026-09-06: 97% of AWS types carry
        // both fields, but 55% show zero burst headroom (burst == baseline),
        // so a tie candidate with none loses nothing by this resort.
        if (own.breaksNetworkTiesByBurst) {
          // filtered is ALREADY price-sorted (see above), so an exact tie is
          // always a contiguous run — reorder just that run instead of a full
          // O(n log n) re-sort of the whole survivor pool on every row, most
          // of which carry no tie at all.
          const result = filtered.slice();
          let start = 0;
          while (start < result.length) {
            let end = start + 1;
            while (
              end < result.length &&
              result[end].price === result[start].price
            )
              end++;
            if (end - start > 1) {
              const tie = result
                .slice(start, end)
                .sort((a, b) => burstBandwidthGbps(b) - burstBandwidthGbps(a));
              for (let k = 0; k < tie.length; k++) result[start + k] = tie[k];
            }
            start = end;
          }
          filtered = result;
        }
      }
    }

    // ── OS: Windows → exclude ARM/Graviton ─────────────────────────────────
    if (isWindowsOS(os)) {
      const before = filtered.length;
      filtered = filtered.filter((i) => !isARM(i));
      if (filtered.length < before)
        rules.push(withCount("OS: ARM excluded (Windows)", before));
    }

    if (isUnclassedOS(options.rowOS || "")) {
      const named = String(options.rowOS).trim().replace(/\|/g, "/");
      rules.push(`OS: "${named}" not recognised as Windows, sized as Linux`);
    }

    // ── OS: macOS → the provider's Mac families only ───────────────────────
    const mac = own.mac;
    if (OS_MAC.includes(os) && mac) {
      const before = filtered.length;
      filtered = filtered.filter((i) =>
        (i.family || "").toLowerCase().startsWith(mac.familyPrefix),
      );
      rules.push(withCount(mac.ruleLabel, before));
    }

    // ── Min Generation filter ───────────────────────────────────────────────
    if (minGen && !isUsableMinGen(minGen, provider)) {
      // Not "MinGen: x+": that label would claim a filter that removed nothing.
      rules.push(
        `MinGen: ${minGen} not applied (not a ${provider} generation)`,
      );
    } else if (minGen) {
      const before = filtered.length;
      const genFiltered = filtered.filter((i) =>
        meetsMinGeneration(i, minGen, provider),
      );
      if (genFiltered.length > 0) {
        filtered = genFiltered;
        rules.push(withCount(`MinGen: ${minGen}+`, before));
      }
      // If filter empties the pool, keep current set and note it
    }

    // ── GPU: require an accelerator, or keep one out of the result ──────────
    // An accelerator is not a substitute for a general-purpose box of the same shape:
    // it costs far more and carries hardware the workload won't use. Neither branch
    // forces a no-match — if a filter would empty the pool, the pool stands. An
    // accelerator-required workload that finds none records "not applied"; the non-GPU
    // branch simply adds no rule entry when it changes nothing.
    if (ACCELERATOR_WORKLOADS.includes(workload)) {
      const before = filtered.length;
      const accel = filtered.filter((i) => isAccelerator(i, provider));
      if (accel.length > 0) {
        filtered = accel;
        rules.push(withCount("GPU: accelerator required", before));
      } else {
        rules.push("GPU: no accelerator available (not applied)");
      }
    } else {
      const before = filtered.length;
      const withoutAccel = filtered.filter((i) => !isAccelerator(i, provider));
      if (withoutAccel.length > 0 && withoutAccel.length < before) {
        filtered = withoutAccel;
        rules.push(
          withCount("GPU: accelerators excluded (non-GPU workload)", before),
        );
      }
    }

    // ── SQL: minimum core count for SQL Server licensing ────────────────────
    // A floor, not a target: removes only candidates below the licence minimum, so a
    // SQL box that needs 16 vCPUs still gets 16. Runs before the two preference sorts
    // so neither can reorder a candidate the floor should have removed. Degrades like
    // every filter — if nothing clears the floor, the pool stands and the row says so.
    if (SQL_WORKLOADS.includes(workload)) {
      // A provider with no core count never honours the toggle; the others only do
      // once physicalCores() finds a real count. The checkbox is shared across every
      // tool page, so report the gap rather than leaving the toggle silently inert.
      const noCoreData =
        Boolean(Providers.find(provider)) && !own.physicalCores;
      if (options.sqlPhysicalCoreLicensing && noCoreData) {
        rules.push(
          `SQL: physical-core licensing requested but not supported on ${Providers.label(provider)} (no comparable field) — vCPU floor applied instead`,
        );
      }
      const physicalRequested =
        !!options.sqlPhysicalCoreLicensing && !noCoreData;
      const meetsFloor = (i) => {
        const cores = physicalRequested ? physicalCores(i, provider) : null;
        return (cores ?? i.vCpus) >= SQL_MIN_CORES;
      };
      const before = filtered.length;
      const licensed = filtered.filter(meetsFloor);
      // The label must describe what the SURVIVING candidates' own floor
      // check used, not whether any candidate ANYWHERE in the pre-filter pool
      // (including ones this rule just rejected) happened to carry real core
      // data — a "physical-core" label on a row that actually passed via the
      // vCPU fallback would justify a licensing/cost decision on the wrong
      // basis.
      const anyRealCores =
        physicalRequested &&
        licensed.some((i) => physicalCores(i, provider) !== null);
      const unit = anyRealCores ? "physical-core" : "vCPU";
      if (licensed.length > 0) {
        filtered = licensed;
        if (filtered.length < before) {
          rules.push(
            withCount(`SQL: ${SQL_MIN_CORES}-${unit} licence floor`, before),
          );
        }
      } else {
        rules.push(
          `SQL: ${SQL_MIN_CORES}-${unit} licence floor not applied (no candidate that large)`,
        );
      }
    }

    // ── BP: Dev/Test at low utilization prefers burstable ───────────────────
    // The inverse of 1a. A Dev box that idles is what a burstable family is for, and
    // 1a keeps them out of Production/Staging, so the two never both fire on one row.
    // Placed BEFORE the workload preference (which runs last and wins), so an explicit
    // workload (a Dev database wanting memory-optimized) isn't overridden by this
    // nudge; a general/blank workload doesn't sort, the common Dev/Test case. "Low" is
    // the run's OWN downsize threshold, so this rule and the N/2 sizing agree on it.
    if (isDevTest) {
      const cpuUtil = Number(options.rowCpuUtil) || 0;
      const memUtil = Number(options.rowMemoryUtil) || 0;
      const cpuLow = Number(options.cpuDownsizeMax) || DEFAULT_LOW_UTILIZATION;
      const memLow =
        Number(options.memoryDownsizeMax) || DEFAULT_LOW_UTILIZATION;

      // Unknown utilization is not low utilization. Burstable is CPU-credit-limited,
      // so the CPU axis must be confirmed idle: an UNMEASURED CPU is "no evidence it
      // idles", not "low", and preferring burstable on it would hand a possibly-hot
      // box a credit-limited instance. So CPU must be measured AND low. Memory (not
      // throttled by burstable) may be unknown, but a KNOWN-high memory means the box
      // is working. (A low memory reading alone once fired this while CPU was
      // unmeasured — a review caught it.)
      const isLow =
        cpuUtil > 0 &&
        cpuUtil <= cpuLow &&
        (memUtil === 0 || memUtil <= memLow);

      if (isLow) {
        const reqCpu = Number(options.reqCpu) || 0;
        const reqMemory = Number(options.reqMemory) || 0;
        const fits = filtered.some(
          (i) =>
            isBurstable(i, provider) && isWorkloadFit(i, reqCpu, reqMemory),
        );
        if (fits) {
          filtered = [...filtered].sort((a, b) => {
            const as =
              isBurstable(a, provider) && isWorkloadFit(a, reqCpu, reqMemory)
                ? 0
                : 1;
            const bs =
              isBurstable(b, provider) && isWorkloadFit(b, reqCpu, reqMemory)
                ? 0
                : 1;
            if (as !== bs) return as - bs;
            return a.price - b.price;
          });
          rules.push("BP: Burstable preferred (Dev/Test, low utilization)");
        }
      }
    }

    // ── Workload preference: sort close-fitting preferred families first ────
    // Only when a preferred-family instance is a close-enough fit — otherwise
    // honouring the preference would force a hugely over-provisioned instance (see
    // WORKLOAD_MAX_*_FACTOR), so the size-based order stands and the row says why.
    if (workload && workload !== "general") {
      const preferred = getPreferredFamilies(workload, provider);
      if (preferred.length) {
        const reqCpu = Number(options.reqCpu) || 0;
        const reqMemory = Number(options.reqMemory) || 0;
        if (hasPreferredFit(filtered, workload, provider, reqCpu, reqMemory)) {
          filtered = sortByWorkload(
            filtered,
            workload,
            provider,
            reqCpu,
            reqMemory,
          );
          rules.push(`Workload: ${workload} preference`);
        } else {
          const closeSize = filtered.some(
            (i) =>
              preferred.some((f) =>
                (i.family || "").toLowerCase().startsWith(f),
              ) && isWorkloadFit(i, reqCpu, reqMemory),
          );
          const why = closeSize
            ? `over ${DATABASE_MAX_PRICE_FACTOR}× the cheapest fit`
            : "no close-size match";
          rules.push(`Workload: ${workload} preference not applied (${why})`);
        }
      }
    }

    return { instances: filtered, rules };
  }

  // A comparable "newness" ordinal per provider (higher = newer), for the
  // Newest-Generation alternative. A profile's generationRank shares the parsing of
  // its meetsMinGeneration, so the two never disagree on what "newer" means.
  /**
   * @param {Instance} inst
   * @param {Provider} provider
   * @returns {number}
   */
  function generationRank(inst, provider) {
    const own = rulesOf(provider).generationRank;
    return own ? own(inst) : 0;
  }

  // Versions the SHAPE of this module's public return object, documented in
  // docs/data/RULE-ENGINE-API.md — bump it, and add a row to that doc's API
  // changelog, whenever a member below is added, removed, or its contract
  // changes; NOT on every behavior tweak inside apply()'s own rules (those
  // are covered by the app's own CHANGELOG.md, a separate concern).
  const API_VERSION = "2.0.0";

  return {
    apiVersion: API_VERSION,
    apply,
    getPreferredFamilies,
    isAccelerator,
    isBurstable,
    isCurrentGen,
    isARM,
    // Exposed for base-instance-selector's bare-metal check, so it isn't a 4th hand-copy.
    isFlagTrue,
    isWindowsOS,
    isUnclassedOS,
    hasNetworkTier,
    burstBandwidthGbps,
    physicalCores,
    meetsMinGeneration,
    // Exposed for the alternative-strategy picks (base-instance-selector):
    isWorkloadFit,
    generationRank,
    // The Workload names that mean SQL Server, for the sizing policy:
    SQL_WORKLOADS,
    // Recognised rule-value vocabularies, for the upload-time hygiene check:
    RECOGNIZED,
    // Exposed so a test can assert the three providers' workload vocabularies
    // move together — a key added to one and not the others would make
    // RECOGNIZED.workload (derived from aws alone) claim a value is
    // recognised while azure/gcp silently fall back to "general".
    WORKLOAD_FAMILIES,
  };
})();

window.RuleEngine = RuleEngine;
