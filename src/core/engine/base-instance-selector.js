// Base Instance Selector - Common functionality for all cloud providers
// Provides shared methods and the foundation for provider-specific implementations

// The service level inside {P}_SPECS. Compute is the only one; the level exists so a
// later non-compute service is a new key rather than a second format migration. Must
// match SERVICE in tools/lib/record-schema.js, which is what writes the blob this reads.
const SPECS_SERVICE = "compute";

// Sizes the vendor says can no longer be deployed, so never recommended. Price
// feeds still list some of them. Add a name only from a vendor page; sources are
// in docs/data/DATA-SOURCES.md. Regional extensions are for existing machines and
// are ignored.
// Names only the Azure aggregator lists, each carrying the rates of two sizes. The
// pipeline drops them (fetch-vantage.js); this covers data fetched before it did.
const AZURE_MIXED_NAMES =
  "e4 e8 e16 e32 e64 e96 e128 f32 f64 fx4 fx8 fx12 fx16 fx24 fx32 fx48 fx64 fx96 m176";

/** @type {Record<string, Set<string>>} */
const RETIRED_SIZES = {
  AWS: new Set([9, 12, 18, 24].map((n) => `u-${n}tb1.112xlarge`)),
  Azure: new Set(
    [
      "a0 a1 a2 a3 a4 a5 a6 a7", // Av1
      "hb60 hb60rs",
      "e64iv3 e64isv3",
      "dc1sv2 dc2sv2 dc4sv2 dc8sv2",
      "nc6 nc12 nc24 nc24r",
      "nc6sv2 nc12sv2 nc24sv2 nc24rsv2",
      "nc6sv3 nc12sv3 nc24sv3 nc24rsv3",
      "nd6s nd12s nd24s nd24rs",
      "nv6 nv12 nv24",
      "nv12sv3 nv24sv3 nv48sv3",
      AZURE_MIXED_NAMES,
    ].flatMap((group) => group.split(" ")),
  ),
};

// One priced machine in a region's pool. Provider selectors and the sample data add
// fields of their own, so every field handed in is kept.
class Candidate {
  constructor(fields) {
    /** @type {string} */
    this.instanceType = fields.instanceType;
    /** @type {number} */
    this.vCpus = fields.vCpus;
    /** @type {number} */
    this.memory = fields.memory;
    /** @type {number} */
    this.price = fields.price;
    /** @type {number|undefined} */
    this.windowsPrice = fields.windowsPrice;
    Object.assign(this, fields);
  }
}

// What one sizing pass returns for one row and provider: a pick, or why there is none.
// It carries a price for ranking, so it must never be copied into a result row.
class Recommendation {
  constructor(fields) {
    /** @type {string} */
    this.instanceType = fields.instanceType;
    /** @type {number} */
    this.vCpus = fields.vCpus;
    /** @type {number} */
    this.memory = fields.memory;
    /** @type {number} */
    this.price = fields.price;
    /** @type {string} */
    this.hourlyPrice = fields.hourlyPrice;
    /** @type {string} */
    this.familyName = fields.familyName;
    /** @type {string} */
    this.reason = fields.reason;
    /** @type {string|undefined} */
    this.rulesApplied = fields.rulesApplied;
    /** @type {Record<string, any>|undefined} */
    this.alternatives = fields.alternatives;
    /** @type {Record<string, any>|undefined} */
    this.nearestMiss = fields.nearestMiss;
    /** @type {Record<string, string>|undefined} */
    this.explanation = fields.explanation;
    Object.assign(this, fields);
  }
}

class BaseInstanceSelector {
  constructor() {
    this.instanceData = {};
    this.loadedRegions = new Set();
    this.isInitialized = false;
    // Regions answered from sample data, so an explanation can say so.
    this.sampleRegions = new Set();
    // What each filter removed from the pool being explained; null while probing.
    this._stages = null;
  }

  async initialize(csvData, regions) {
    this.isInitialized = false;

    await this.loadInstanceData(regions);
    this.isInitialized = true;
  }

  // Returns all region name strings (CSV-format) available in window globals.
  // Override in each provider subclass.
  /** @returns {string[]} */
  getAllAvailableRegionKeys() {
    return [];
  }

  // Abstract methods to be implemented by provider-specific classes
  /** @returns {string} */
  getProviderName() {
    throw new Error("getProviderName must be implemented by provider class");
  }

  /** @returns {Record<string, string>} */
  getFieldMappings() {
    throw new Error("getFieldMappings must be implemented by provider class");
  }

  /** @returns {any[]} */
  getSampleData() {
    throw new Error("getSampleData must be implemented by provider class");
  }

  /**
   * @param {string} region
   * @returns {string}
   */
  normalizeRegionForJS(region) {
    throw new Error(
      "normalizeRegionForJS must be implemented by provider class",
    );
  }

  // Common region extraction logic
  extractUniqueRegions(csvData, regionColumn) {
    const regions = new Set();

    csvData.forEach((row) => {
      const region = row[regionColumn];
      if (region && region.trim()) {
        regions.add(region.trim());
      }
    });

    return regions;
  }

  // Common data loading orchestration
  async loadInstanceData(regions) {
    const loadPromises = [];
    regions.forEach((region) => {
      const regionKey = `${this.getProviderName().toLowerCase()}-${region}`;
      if (!this.loadedRegions.has(regionKey)) {
        loadPromises.push(this.loadRegionData(region));
      }
    });

    await Promise.all(loadPromises);
  }

  // Load data for specific region
  async loadRegionData(region) {
    try {
      const normalizedRegion = this.normalizeRegionForJS(region);
      let regionData;

      let usedFallback = false;
      try {
        regionData = this.getRegionDataFromGlobal(normalizedRegion);
      } catch {
        try {
          const manifestKey =
            this._resolveManifestKey(normalizedRegion) || normalizedRegion;
          if (manifestKey !== normalizedRegion) {
            console.warn(
              `[FuzzyRegion] '${region}' resolved to manifest key '${manifestKey}'`,
            );
          }
          await this._injectRegionScript(manifestKey);
          regionData = this.getRegionDataFromGlobal(manifestKey);
        } catch {
          console.warn(
            `${this.getProviderName()} ${normalizedRegion} not in global scope yet — using fallback`,
          );
          regionData = this.getFallbackData();
          usedFallback = true;
        }
      }

      // Rehydrate HERE, at the join — not inside _injectRegionScript. regionData
      // arrives by three routes (an already-present global, the lazily injected
      // script, and the fallback) and only this point covers all three. The goldens
      // preload every region file straight into the context, so they take the
      // already-present-global route and never touch the injector at all: a merge
      // there would leave every golden running on spec-less records.
      const instances = this.parseData(
        usedFallback ? regionData : this._mergeSpecs(regionData, region),
        region,
      );
      this._setRegionData(region, instances);
      if (usedFallback) this.sampleRegions.add(region);
      else this.sampleRegions.delete(region);
      if (!usedFallback) {
        this.loadedRegions.add(
          `${this.getProviderName().toLowerCase()}-${region}`,
        );
      }
    } catch (error) {
      console.error(
        `Failed to load data for ${this.getProviderName()} ${region}:`,
        error,
      );
      this._setRegionData(region, this.getFallbackInstances(region));
      this.sampleRegions.add(region);
    }
  }

  // defineProperty, not assignment: a region named "__proto__" would otherwise set
  // this table's prototype instead of adding a key.
  _setRegionData(region, instances) {
    Object.defineProperty(this.instanceData, region, {
      value: instances,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }

  // Merge each type's specifications back under its price record — the browser twin
  // of loadCommittedRegions in the build tools. A region file carries prices only;
  // {P}_SPECS.compute holds the specs once, because they are identical in every
  // region that offers the type.
  //
  // Spread order is specs-then-record, so a record that still carries every field
  // (the pre-split format, and a monolith dropped in place of the manifest)
  // overrides the specs it already agrees with and passes through unchanged. That
  // is also what makes a stale cached region file harmless: the fat copy a client
  // already has merges to itself.
  //
  // No specs blob at all means the manifest predates the split — return the data
  // untouched. The guard below is what makes that tolerance safe.
  _mergeSpecs(regionData, region) {
    if (!regionData || typeof regionData !== "object") return regionData;
    const blob = window[`${this.getProviderName().toUpperCase()}_SPECS`];
    const specs = blob && blob[SPECS_SERVICE];
    if (!specs) return regionData;

    const mapping = this.getFieldMappings();
    const merged = {};
    for (const [type, priceRecord] of Object.entries(regionData)) {
      const record = { ...specs[type], ...priceRecord };
      // A record with a price and no specifications is the split's silent failure:
      // nothing merged, so vCPUs and memory read undefined and isValidInstance drops
      // the type exactly as if it were unpriced. Say so instead — one type missing
      // from the specs blob is a broken manifest, not a catalogue change.
      // EITHER spec missing, not both: parseData coerces an absent field to 0 and
      // isValidInstance then drops the type for failing `> 0` — so a half-merged
      // record disappears just as silently as a wholly unmerged one, and `&&` would
      // wave it through.
      // EITHER price counts, for the same reason: isValidInstance accepts a machine
      // priced for one OS, so testing the Linux field alone would let a Windows-only
      // type through the guard and straight into the silent drop it exists to report.
      // The two must widen together — this half was written when validity meant a
      // Linux price, and OS-aware pricing moved that line without moving this one.
      // Skip the ONE broken type rather than throwing — a throw here is caught by
      // loadRegionData's try/catch, which replaces the ENTIRE region with sample
      // data, so one bad manifest entry used to take a whole region — thousands of
      // real, correctly-specified types — down to 8 rows of synthetic data for
      // every user, with only a console line as the trace. Naming the type and
      // excluding IT is strictly louder (visible in devtools, same as before) and
      // strictly narrower (the rest of the region keeps serving real data) than
      // the throw ever was — there is no case the throw covered that this doesn't.
      if (
        (record[mapping.price] !== undefined ||
          record[mapping.priceWindows] !== undefined) &&
        (record[mapping.vCpus] === undefined ||
          record[mapping.memory] === undefined)
      ) {
        console.error(
          `${this.getProviderName()} ${region}: ${type} has a price but no specifications — ` +
            `the manifest carries no ${this.getProviderName().toUpperCase()}_SPECS.${SPECS_SERVICE}[${type}]. ` +
            `Excluding it from this region rather than discarding the region's real data.`,
        );
        continue;
      }
      merged[type] = record;
    }
    return merged;
  }

  // Resolves a normalized region against the manifest key list. Exact hit wins; else
  // a unique prefix match (AZ-suffixed "us_east_1a" → "us_east_1"). Ambiguous/absent →
  // null. Input may only match a key it EXTENDS, so "eastus" can't grab "eastus2".
  _resolveManifestKey(normalizedRegion) {
    const keys = window[`${this.getProviderName().toUpperCase()}_REGION_KEYS`];
    if (!Array.isArray(keys)) return null;
    if (keys.includes(normalizedRegion)) return normalizedRegion;
    const strip = (s) =>
      String(s)
        .toLowerCase()
        .replace(/[\s\-_]/g, "");
    const target = strip(normalizedRegion);
    const matches = keys.filter((k) => {
      const nk = strip(k);
      return nk === target || target.startsWith(nk);
    });
    return matches.length === 1 ? matches[0] : null;
  }

  // Public wrappers — the stable surface for callers outside the selector
  // classes (main-script region validation / worker data collection)
  resolveManifestKey(normalizedRegion) {
    return this._resolveManifestKey(normalizedRegion);
  }

  ensureRegionScriptLoaded(normalizedRegion) {
    return this._injectRegionScript(normalizedRegion);
  }

  // Lazily loads src/providers/{provider}/regions/{key}.js via a same-origin <script> tag (CSP
  // forbids fetch/XHR). Active only when the data file is a manifest ({P}_REGION_KEYS
  // present); a monolithic data file throws immediately, so behavior is unchanged.
  async _injectRegionScript(normalizedRegion) {
    if (window[normalizedRegion]) return;

    if (typeof document === "undefined") {
      throw new Error(
        "Region scripts cannot be injected outside the main thread",
      );
    }

    const provider = this.getProviderName().toLowerCase();
    const manifestKeys =
      window[`${this.getProviderName().toUpperCase()}_REGION_KEYS`];
    if (!Array.isArray(manifestKeys)) {
      throw new Error(
        `No region manifest for ${this.getProviderName()} — nothing to lazy-load`,
      );
    }
    if (!manifestKeys.includes(normalizedRegion)) {
      throw new Error(
        `${normalizedRegion} is not in the ${this.getProviderName()} region manifest`,
      );
    }

    window._regionScriptPromises = window._regionScriptPromises || {};
    const cacheKey = `${provider}:${normalizedRegion}`;
    if (!window._regionScriptPromises[cacheKey]) {
      window._regionScriptPromises[cacheKey] = new Promise(
        (resolve, reject) => {
          const script = document.createElement("script");
          // Relative to the PAGE (repo root), not to this module's own
          // location — a <script src> path always resolves against the
          // document, so this must track wherever the calling page sits.
          script.src = `src/providers/${provider}/regions/${normalizedRegion}.js`;
          script.onload = () => resolve();
          script.onerror = () => {
            delete window._regionScriptPromises[cacheKey];
            reject(new Error(`Failed to load region script: ${script.src}`));
          };
          document.head.appendChild(script);
        },
      );
    }
    await window._regionScriptPromises[cacheKey];
  }

  // Get region data from global window object
  getRegionDataFromGlobal(normalizedRegion) {
    const regionData = window[normalizedRegion];
    if (!regionData) {
      throw new Error(`Global variable ${normalizedRegion} not found`);
    }
    // A CSV region can normalize to a real global (location, navigator, self);
    // only a plain data object is region data. The tag check, unlike a prototype
    // comparison, holds across realms.
    if (Object.prototype.toString.call(regionData) !== "[object Object]") {
      throw new Error(`Global variable ${normalizedRegion} is not region data`);
    }
    return regionData;
  }

  // Parse data into standardized format
  parseData(regionData, region) {
    if (!regionData || typeof regionData !== "object") {
      console.warn(`Invalid data for ${this.getProviderName()} ${region}`);
      return [];
    }

    const mapping = this.getFieldMappings();
    const instances = [];

    Object.entries(regionData).forEach(([instanceType, instanceDetails]) => {
      try {
        const standardized = this.createStandardizedInstance(
          instanceType,
          instanceDetails,
          region,
          mapping,
        );

        if (this.isValidInstance(standardized)) {
          instances.push(standardized);
        }
      } catch (error) {
        console.warn(
          `Error parsing instance ${instanceType} for ${this.getProviderName()} ${region}:`,
          error,
        );
      }
    });

    instances.sort((a, b) => a.price - b.price);
    return instances;
  }

  // Create standardized instance object
  createStandardizedInstance(instanceType, instanceDetails, region, mapping) {
    return new Candidate({
      instanceType: instanceType,
      vCpus: parseInt(instanceDetails[mapping.vCpus]) || 0,
      memory: parseFloat(instanceDetails[mapping.memory]) || 0,
      price: parseFloat(instanceDetails[mapping.price]) || 0,
      // The OS's own price, kept beside the Linux one so a row can be ranked on
      // the price it will actually pay. `undefined` and 0 mean DIFFERENT things
      // and must not be collapsed: every shipped record carries the field (all
      // 96,395 of them), so 0 there is the provider saying "no Windows on this
      // machine". The synthetic sample data has no such field at all, and that
      // absence must read as "unknown", or the fallback pool would be empty for
      // every Windows row.
      windowsPrice:
        instanceDetails[mapping.priceWindows] === undefined
          ? undefined
          : parseFloat(instanceDetails[mapping.priceWindows]) || 0,
      family: instanceDetails[mapping.family] || "",
      familyName: instanceDetails[mapping.familyName] || "",
      location: region,
      processor: instanceDetails[mapping.processor] || "Intel",
      generation: parseFloat(instanceDetails[mapping.generation]) || 0,
      isGraviton: parseFloat(instanceDetails[mapping.isGraviton]) || 0,
      architectureFlag: instanceDetails[mapping.isGraviton],
      originalData: instanceDetails,
    });
  }

  // Validate instance data
  // Priced for at LEAST ONE operating system. It used to demand a Linux price,
  // which silently deleted every machine sold only with Windows — u-6tb1.metal has
  // no published Linux rate in any region, so the tool could never recommend a 6 TiB
  // machine to anyone. Which of the two prices a given row is judged on is decided
  // later, by _poolForOS, once the row's OS is known.
  isValidInstance(instance) {
    return (
      instance.instanceType &&
      instance.vCpus > 0 &&
      instance.memory > 0 &&
      (instance.price > 0 || instance.windowsPrice > 0)
    );
  }

  // The candidate pool for one row, priced for that row's OS.
  //
  // A price is not a property of a machine, it is a property of a machine AND an
  // operating system, and treating it as the former was one defect wearing two
  // faces: a Windows row was ranked on the Linux price (so Windows licensing, which
  // GCP and AWS charge PER vCPU, never influenced the choice), and a machine that
  // offers no Windows at all stayed in the running for Windows rows. 443 records
  // across AWS and Azure were in that second group — the Inferentia, GPU and FPGA
  // families, none of which sell Windows.
  //
  // Excluding on a zero price is right once the price is the right one. The zero is
  // the provider's own statement, not an absence of data: every shipped record
  // carries the field. `undefined` is the different case — synthetic sample data —
  // and passes through, because "unknown" must not empty the fallback pool.
  //
  // NOTE for GCP: its Windows price is COMPOSED by us (hourly + vCPUs × licensing),
  // not published per type, so it is never 0 and excludes nothing there. That is
  // why the rule engine's ARM exclusion has to stay — for GCP it is the only real
  // signal that a machine cannot run Windows. Ranking on the composed value is
  // still the better of the two, since it carries the per-vCPU licensing cost.
  // Re-sorted, not merely filtered. `parseData` price-sorts ONCE, on the Linux
  // price, and everything downstream reads `[0]` as "cheapest" — so remapping the
  // price without re-sorting would leave the Windows pick ranked on the Linux price,
  // which is the very defect this method exists to remove. The Linux branch is
  // already in order; sorting it too costs nothing and makes the postcondition a
  // property of this method rather than one inherited from a distant caller.
  // The Windows test itself is RuleEngine's `isWindowsOS` — the canonical,
  // single-source predicate, after this method's own copy and the rule
  // engine's ARM exclusion (an EXACT match against two bare tokens) disagreed
  // on every real-world Windows string except those two. RuleEngine is loaded
  // wherever this runs in the app (main thread and worker alike), but
  // `os-aware-pricing-test.js` deliberately loads this file WITHOUT
  // RuleEngine to test price/OS logic in isolation — the fallback below is
  // the exact same prefix test, kept only for that context, never meant to
  // drift from the canonical one.
  _poolForOS(rows, os) {
    const byPrice = (list) => list.sort((a, b) => a.price - b.price);
    // Dropped here, not at parse: a row may still be sized FROM a retired machine.
    const retired = RETIRED_SIZES[this.getProviderName()];
    const pool = retired
      ? rows.filter((i) => !retired.has(String(i.instanceType).toLowerCase()))
      : rows;
    const isWindows =
      typeof RuleEngine !== "undefined"
        ? RuleEngine.isWindowsOS(os)
        : /^windows/i.test(String(os || "").trim());
    if (!isWindows) {
      return byPrice(pool.filter((i) => i.price > 0));
    }
    return byPrice(
      pool
        .filter((i) => i.windowsPrice === undefined || i.windowsPrice > 0)
        .map((i) =>
          i.windowsPrice === undefined
            ? i
            : new Candidate({ ...i, price: i.windowsPrice }),
        ),
    );
  }

  // Get fallback data
  getFallbackData() {
    const sampleData = this.getSampleData();
    const jsData = {};
    const mapping = this.getFieldMappings();

    sampleData.forEach((instance) => {
      jsData[instance.instanceType] = this.createJSDataFromSample(
        instance,
        mapping,
      );
    });

    return jsData;
  }

  // Create JS data structure from sample
  createJSDataFromSample(instance, mapping) {
    const jsInstance = {};
    Object.entries(mapping).forEach(([key, field]) => {
      jsInstance[field] = instance[key];
    });
    return jsInstance;
  }

  // Get fallback instances
  getFallbackInstances(region) {
    return this.getSampleData().map(
      (instance) =>
        new Candidate({
          ...instance,
          location: region,
          originalData: instance,
        }),
    );
  }

  // The report every provider's getFilteringStatistics builds on: totals, the
  // current/previous generation split, and the processor and family-name
  // breakdowns. A provider passes its own starting counters, a `visit` that adds
  // to them per instance, and which counters get a percentage.
  _buildFilteringStatistics(extra, visit, percentOf) {
    const stats = {
      totalInstances: 0,
      currentGeneration: 0,
      previousGeneration: 0,
      processorBreakdown: {},
      familyNameBreakdown: {},
      ...extra,
    };
    const tally = (counts, key) => {
      counts[key] = (counts[key] || 0) + 1;
    };
    Object.values(this.instanceData).forEach((regionData) => {
      regionData.forEach((instance) => {
        stats.totalInstances++;
        if (instance.generation === 1.0 || instance.generation === "1.0") {
          stats.currentGeneration++;
        } else {
          stats.previousGeneration++;
        }
        tally(stats.processorBreakdown, instance.processor || "Unknown");
        tally(stats.familyNameBreakdown, instance.familyName || "Unknown");
        visit(instance, stats, tally);
      });
    });
    // Zero, not NaN, for an empty catalogue.
    const pct = (n) =>
      stats.totalInstances > 0
        ? ((n / stats.totalInstances) * 100).toFixed(1)
        : 0;
    stats.currentGenerationPercentage = pct(stats.currentGeneration);
    Object.entries(percentOf).forEach(([key, counter]) => {
      stats[key] = pct(stats[counter]);
    });
    return stats;
  }

  // How two type names are compared; a provider with several spellings folds them.
  specsKey(name) {
    return String(name == null ? "" : name)
      .trim()
      .toLowerCase();
  }

  // Reverse spec lookup for cloud-to-cloud sizing: given the type a VM runs on TODAY,
  // return its { instanceType, vCpus, memory } from whatever region data is loaded, or
  // null when this provider's data doesn't carry the type. Specs are region-
  // independent (an m5.xlarge is 4 vCPU / 16 GB everywhere), so the first loaded
  // region answers. Match is case-insensitive; returned instanceType keeps the data's
  // casing. Only a finite positive pair is returned, so a malformed row can't size a
  // recommendation to nothing.
  getSpecsForInstanceType(type) {
    const target = this.specsKey(type);
    if (!target) return null;
    for (const region of Object.keys(this.instanceData)) {
      const instances = this.instanceData[region];
      if (!Array.isArray(instances)) continue;
      for (const inst of instances) {
        if (
          inst &&
          this.specsKey(inst.instanceType) === target &&
          Number.isFinite(inst.vCpus) &&
          Number.isFinite(inst.memory) &&
          inst.vCpus > 0 &&
          inst.memory > 0
        ) {
          const architecture = this.architectureOf(inst);
          return {
            instanceType: inst.instanceType,
            vCpus: inst.vCpus,
            memory: inst.memory,
            ...(architecture && { architecture }),
          };
        }
      }
    }
    return null;
  }

  // Common like-to-like instance selection
  getLikeToLikeInstance(region, currentCpu, currentMemory, options = {}) {
    this._lastRulesApplied = [];
    // A node pool's floor raises the requirement itself, so an optimized target, the
    // nearest miss and the alternatives all see it.
    currentCpu = Math.max(currentCpu, options.nodeFloorVCpus || 0);
    currentMemory = Math.max(currentMemory, options.nodeFloorMemory || 0);
    this._stages = [];

    const hasExactRegion = Object.prototype.hasOwnProperty.call(
      this.instanceData,
      region,
    );
    // Own key only: region is a cell from the uploaded file, and "constructor"
    // would otherwise resolve to an inherited function that passes the length test.
    let regionData = hasExactRegion ? this.instanceData[region] : undefined;
    let usedRegion = region;
    if (!hasExactRegion) {
      const fuzzy = this._findFuzzyRegion(region);
      if (fuzzy) {
        regionData = this.instanceData[fuzzy];
        usedRegion = fuzzy;
        console.warn(
          `[FuzzyRegion] '${region}' not found — using '${fuzzy}' instead`,
        );
      }
    }
    if (!regionData?.length) {
      console.warn(`No data available for ${this.getProviderName()} ${region}`);
      return this.createEmptyResult(
        hasExactRegion
          ? `No instance data is available for region '${region}'`
          : `Region '${region}' not found — check spelling or use a supported region name`,
      );
    }

    const source = this.sampleRegions.has(usedRegion)
      ? " (sample data: the region's data did not load)"
      : usedRegion !== region
        ? ` (matched as ${usedRegion})`
        : "";

    // Price the pool for this row's OS BEFORE any filtering, so every downstream
    // comparison — the like-to-like sort, the rule engine, and all three
    // alternative columns — reads a price the row would actually pay.
    let osPool = this._poolForOS(regionData, options.rowOS);
    // A cluster node is never credit-limited. A limit on the pool, not a filter, so no
    // nearest miss or filter suggestion can name a type that breaks it.
    if (options.nodePool) {
      const provider = this.getProviderName().toLowerCase();
      osPool = osPool.filter(
        (i) => !this._matchesTypeToken(i, "burstable", provider, "burstable"),
      );
    }
    if (!osPool.length) {
      console.warn(
        `No ${options.rowOS || "linux"} instances for ${this.getProviderName()} ${region}`,
      );
      return this.createEmptyResult(
        `No instance in region '${region}' is offered with ${options.rowOS || "Linux"}`,
      );
    }
    this._stage(
      `retired or not offered with ${options.rowOS || "Linux"}`,
      regionData.length - osPool.length,
    );

    // Set only by the what-if simulation. Restricts the pool like the OS does, not
    // as a filter, so a nearest miss never names the other architecture. A record
    // that does not state its architecture matches neither.
    const pool = options.architectureOnly
      ? osPool.filter(
          (i) => this.architectureOf(i) === options.architectureOnly,
        )
      : osPool;
    const ARCHITECTURE_STAGE = "not the simulated architecture";
    this._stage(ARCHITECTURE_STAGE, osPool.length - pool.length);

    const filteredInstances = this.applyFilters(
      pool,
      currentCpu,
      currentMemory,
      options,
    );

    // Read before computeNearestMiss, which runs the filters again.
    const stages = this._stages;
    const counts = {
      inRegion: regionData.length,
      offered: osPool.length,
      eligible: filteredInstances.length,
      os: options.rowOS || "Linux",
      source,
    };

    if (!filteredInstances.length) {
      console.warn(
        `No instances meet filtering criteria for ${this.getProviderName()} ${region}`,
      );
      const empty = this.createEmptyResult(
        "No instances meet filtering requirements",
      );
      // The priced pool, not regionData: a nearest miss is advice to relax a filter,
      // so it must name something the row could actually deploy. Off the raw pool it
      // can point at a machine this OS is not sold on, which no filter change reaches.
      const nearestMiss = this.computeNearestMiss(
        pool,
        currentCpu,
        currentMemory,
        options,
      );
      if (nearestMiss) empty.nearestMiss = nearestMiss;
      empty.explanation = this._explain(
        counts,
        stages,
        `No match: ${empty.reason}`,
      );
      if (options.ruleTrace)
        empty.explanation.trace = this._trace(counts, stages, []);
      return empty;
    }

    // filteredInstances[0] is cheapest (price-sorted by parseData)
    // or cheapest-within-preferred-workload-family when rule engine re-sorted
    const bestInstance = filteredInstances[0];

    const result = this.createInstanceResult(
      bestInstance,
      currentCpu,
      currentMemory,
    );
    result.rulesApplied = (this._lastRulesApplied || []).join(" | ");
    result.explanation = this._explain(
      counts,
      stages,
      this._pickReason(filteredInstances, options),
    );
    if (options.ruleTrace)
      result.explanation.trace = this._trace(counts, stages, filteredInstances);
    // Alternative-strategy picks over the same valid pool (Most Cost Optimized /
    // Workload Based / Newest Generation) — labeled options beside the best match.
    result.alternatives = this.computeAlternatives(
      filteredInstances,
      currentCpu,
      currentMemory,
      options,
    );
    return result;
  }

  _stage(label, removed) {
    if (this._stages && removed > 0) this._stages.push({ label, removed });
  }

  // Why the first candidate is the pick. The pool is price-ordered unless a rule
  // re-sorted it, and the rules it ran say which did.
  _pickReason(pool, options) {
    const rules = this._lastRulesApplied || [];
    const eligible = `${pool.length} eligible`;
    if (rules.some((r) => r.startsWith("\u26a0 No matches after rules"))) {
      return `Cheapest size that passed the filters (${eligible}); the rules removed every candidate, so none was applied`;
    }
    let basis = "Cheapest eligible size";
    if (rules.some((r) => /^Workload: .* preference$/.test(r))) {
      basis = `Cheapest close-fit size in the ${(options.rowWorkload || "").toLowerCase()}-preferred families`;
    } else if (rules.some((r) => r.startsWith("BP: Burstable preferred"))) {
      basis = "Cheapest close-fit burstable size (Dev/Test at low utilization)";
    }
    const passedOver = pool.some((i) => i.price < pool[0].price)
      ? "; a cheaper eligible size was passed over for this preference"
      : "";
    return `${basis} (${eligible})${passedOver}`;
  }

  // Plain strings only: the result carries a price, and this goes into a row.
  _explain(counts, stages, reason) {
    const fit = stages
      .filter((s) => /^(smaller than |not the simulated )/.test(s.label))
      .reduce((left, s) => left - s.removed, counts.offered);
    return {
      candidates: `${counts.inRegion} in region, ${counts.offered} offered with ${counts.os}, ${fit} large enough, ${counts.eligible} eligible${counts.source}`,
      exclusions: stages
        .filter((s) => s.removed > 0)
        .map((s) => `${s.label}: ${s.removed}`)
        .join("; "),
      reason,
    };
  }

  // Debug mode only: every filter and rule in the order it ran, then the head of the
  // ordered pool. Names only, never a price.
  _trace(counts, stages, pool) {
    const first = pool.slice(0, 5).map((i) => i.instanceType);
    return [
      `${counts.inRegion} in region`,
      ...stages.map((s) =>
        s.removed > 0 ? `${s.label}: -${s.removed}` : s.label,
      ),
      `${counts.eligible} eligible`,
      ...(first.length ? [`order: ${first.join(", ")}`] : []),
    ].join(" > ");
  }

  // Alternative-strategy picks over the same valid pool as the primary — every one
  // meets the requirement and all filters, so each is deployable; they differ in what
  // they optimize for. Price ranks internally (never shown); caller renders instanceType.
  //   Most Cost Optimized — cheapest in the pool, workload ignored.
  //   Workload Based      — cheapest in the workload-preferred family, UNBOUNDED
  //                         ("—" when no workload/General or none in the family).
  //   Newest Generation   — bounded workload preference first (3.8.12 rule), then
  //                         highest generation, then cheapest.
  //   Best Network        — bounded like Newest Generation, then cheapest instance
  //                         with the per-provider network-tier signal
  //                         (RuleEngine.hasNetworkTier, same one Rule 1d applies —
  //                         AWS/Azure real published fields, GCP a vCPU-count
  //                         proxy). Runs on all three providers so this column
  //                         can't disagree with what Rule 1d already applied to
  //                         the row's primary recommendation.
  computeAlternatives(pool, reqCpu, reqMemory, options = {}) {
    const compact = (i) =>
      i
        ? { instanceType: i.instanceType, vCpus: i.vCpus, memory: i.memory }
        : null;
    if (!pool || !pool.length) {
      return { cost: null, workload: null, newestGen: null, bestNetwork: null };
    }

    const provider = /** @type {Provider} */ (
      this.getProviderName().toLowerCase()
    );
    const workload = (options.rowWorkload || "").toLowerCase().trim();
    const RE = typeof RuleEngine !== "undefined" ? RuleEngine : null;

    // Most Cost Optimized: cheapest in the pool; tie → smaller vCPU, then memory.
    const cost = [...pool].sort(
      (a, b) => a.price - b.price || a.vCpus - b.vCpus || a.memory - b.memory,
    )[0];

    // Workload Based: cheapest in the preferred family (unbounded).
    let workloadPick = null;
    if (RE && workload && workload !== "general") {
      const preferred = RE.getPreferredFamilies(workload, provider);
      if (preferred.length) {
        const inFamily = pool.filter((i) =>
          preferred.some((f) => (i.family || "").toLowerCase().startsWith(f)),
        );
        workloadPick = inFamily.sort((a, b) => a.price - b.price)[0] || null;
      }
    }

    // Newest Generation: bounded workload preference first, then newest, then price.
    const rank = (i) => (RE ? RE.generationRank(i, provider) : 0);
    const preferredFit = (i) => {
      if (!RE || !workload || workload === "general") return false;
      const preferred = RE.getPreferredFamilies(workload, provider);
      return (
        preferred.some((f) => (i.family || "").toLowerCase().startsWith(f)) &&
        RE.isWorkloadFit(i, reqCpu, reqMemory)
      );
    };
    // Keep Newest Generation a like-to-like-sized alternative: rank only within the
    // fit window (≤2× vCPU, ≤4× memory), falling back to the whole pool if none
    // qualifies. Also robust to imperfect generation parsing (Azure versions aren't
    // clean from the name) — a mis-ranked oversized instance can't become "newest".
    const windowed = pool.filter((i) =>
      RE ? RE.isWorkloadFit(i, reqCpu, reqMemory) : true,
    );
    const genPool = windowed.length ? windowed : pool;
    const anyPreferredFit = genPool.some(preferredFit);
    const newestGen = [...genPool].sort((a, b) => {
      if (anyPreferredFit) {
        const pa = preferredFit(a) ? 0 : 1;
        const pb = preferredFit(b) ? 0 : 1;
        if (pa !== pb) return pa - pb;
      }
      return (
        rank(b) - rank(a) ||
        a.price - b.price ||
        a.vCpus - b.vCpus ||
        a.memory - b.memory
      );
    })[0];

    // Best Network: cheapest instance carrying the real network-tier signal
    // (same check Rule 1d applies), bounded to the same fit window as Newest
    // Generation — the dormant-data fallback is a bare vCPU floor (≥4), which
    // would otherwise recommend a 4x-oversized instance to a 1-vCPU row just
    // to clear that floor. AWS ties additionally prefer more burst headroom,
    // the same tie-break Rule 1d's own filtering already uses.
    let bestNetwork = null;
    if (RE) {
      // No fallback to the full pool here (unlike genPool above): an empty
      // fit window means leave bestNetwork null, not recommend an oversized
      // instance just because it happens to carry the network-tier signal.
      const networkCapable = windowed.filter((i) =>
        RE.hasNetworkTier(i, provider),
      );
      if (networkCapable.length) {
        // RE.burstBandwidthGbps — the SAME function Rule 1d's own tie-break
        // uses, so the two can't quietly disagree about what "more burst
        // headroom" means (they used to be two hand-copied inline copies).
        bestNetwork = [...networkCapable].sort(
          (a, b) =>
            a.price - b.price ||
            RE.burstBandwidthGbps(b) - RE.burstBandwidthGbps(a),
        )[0];
      }
    }

    return {
      cost: compact(cost),
      workload: compact(workloadPick),
      newestGen: compact(newestGen),
      bestNetwork: compact(bestNetwork),
    };
  }

  // The name a per-row Exclude / Include Only token carries, normalised. A token
  // arrives either as a plain string ("m5", "burstable") or as a { provider, type }
  // object (the run-level Exclude shape).
  _typeTokenName(item) {
    return (typeof item === "string" ? item : (item && item.type) || "")
      .toLowerCase()
      .trim();
  }

  // The RAW (case-preserved) token text. Every token type but one is
  // case-insensitive, so _typeTokenName's lowercased form is what they match
  // against — the one exception is Azure's storage-flag detection
  // (azureMatchesVmFamily's trailing-"S" check), which needs the case the
  // user actually typed to know whether a storage flag was requested.
  _typeTokenRaw(item) {
    return (typeof item === "string" ? item : (item && item.type) || "").trim();
  }

  // A provider-tagged token (the run-level Exclude shape) applies only to its
  // provider; a plain string token applies everywhere. Row-level tokens are plain
  // strings, so they always apply to the provider whose pool is being filtered.
  _typeTokenAppliesTo(item, providerName) {
    const p =
      item && typeof item === "object"
        ? (item.provider || "").toLowerCase()
        : "";
    return !p || p === providerName;
  }

  // True when `instance` matches the token `name` (already normalised) for this
  // provider. The SINGLE vocabulary behind both the per-row Exclude (drop on match)
  // and Include Only (keep only on match), so the two can't disagree about what
  // "burstable"/"gpu"/"m5" means. "gpu" is the BROAD accelerator match (isAccelerator),
  // so excluding/allow-listing "gpu" also covers FPGA/ML-ASIC/media; "fpga" is narrower.
  _matchesTypeToken(instance, name, providerName, rawName) {
    if (!name) return false;
    const fam = (instance.family || "").toLowerCase();
    const instType = (instance.instanceType || "").toLowerCase();
    const familyName = (instance.familyName || "").toLowerCase();
    switch (name) {
      case "burstable":
        return typeof RuleEngine !== "undefined"
          ? RuleEngine.isBurstable(instance, providerName)
          : fam.startsWith("t");
      case "graviton":
      case "arm":
        return typeof RuleEngine !== "undefined"
          ? RuleEngine.isARM(instance)
          : instance.isGraviton === 1 || instance.isGraviton === 1.0;
      case "gpu":
        return typeof RuleEngine !== "undefined"
          ? RuleEngine.isAccelerator(instance, providerName)
          : familyName.includes("gpu") || familyName.includes("accelerat");
      case "fpga":
        return providerName === "aws" && familyName
          ? familyName.includes("fpga")
          : providerName === "aws" && fam.startsWith("f");
      // AWS: a real is_bare_metal field, read via originalData (see
      // rule-engine.js's Instance.originalData). GCP: no dedicated field, but
      // every bare-metal type's own name ends in "-metal" — checked against
      // every shipped GCP type, no exceptions. Azure publishes zero bare-metal
      // instance types at all — checked live 2026-09-04 — so it always
      // returns false there rather than guessing at a pattern.
      case "bare metal": {
        if (providerName === "aws") {
          const v = instance.originalData?.isBareMetal;
          return typeof RuleEngine !== "undefined"
            ? RuleEngine.isFlagTrue(v)
            : v === 1 || v === "1" || v === "1.0";
        }
        if (providerName === "gcp") return instType.endsWith("-metal");
        return false;
      }
      case "mac":
        return fam.startsWith("mac");
      case "previous generation":
        return typeof RuleEngine !== "undefined"
          ? !RuleEngine.isCurrentGen(instance)
          : instance.generation !== 1 && instance.generation !== "1.0";
      default:
        // A per-row token names a full Azure SERIES ("Dsv3", "Fsv2" — Azure's
        // own docs' naming, and what the shipped sample data uses), not the
        // VM Family Filter dropdown's base+storage-flag-only value. A plain
        // substring test fails because the vCPU-count digit a real instance
        // type embeds ("Standard_D2s_v3") never appears in the token at all.
        // See azure-instance-selector.js's azureMatchesSeriesToken.
        if (
          providerName === "azure" &&
          typeof azureMatchesSeriesToken === "function"
        ) {
          return azureMatchesSeriesToken(
            instance.instanceType,
            rawName != null ? rawName : name,
          );
        }
        return instType.includes(name);
    }
  }

  // Apply common filters
  applyFilters(instances, currentCpu, currentMemory, options) {
    // Each removed instance is counted once, against the first filter it fails.
    // Keyed in the order the filters run, so the text reads the same every time.
    const removed = {
      [`smaller than ${currentCpu} vCPU / ${currentMemory} GiB`]: 0,
      "current-generation only": 0,
      "instance-family name": 0,
      "processor manufacturer": 0,
      "exclude list": 0,
      "include-only list": 0,
    };
    const [tooSmall] = Object.keys(removed);
    const drop = (label) => {
      removed[label]++;
      return false;
    };
    let filtered = instances.filter((instance) => {
      // Must meet or exceed CPU and Memory requirements
      if (instance.vCpus < currentCpu || instance.memory < currentMemory) {
        return drop(tooSmall);
      }

      // Current Generation Filter
      if (
        options.currentGenerationOnly &&
        instance.generation !== 1.0 &&
        instance.generation !== "1.0"
      ) {
        return drop("current-generation only");
      }

      // Instance Family Name Filter
      if (
        options.restrictInstanceFamilyNames &&
        options.selectedInstanceFamilyNames?.length > 0
      ) {
        if (
          !options.selectedInstanceFamilyNames.includes(instance.familyName)
        ) {
          return drop("instance-family name");
        }
      }

      // Processor Manufacturer Filter
      if (
        options.restrictProcessorManufacturers &&
        options.selectedProcessorManufacturers?.length > 0
      ) {
        if (
          !options.selectedProcessorManufacturers.includes(instance.processor)
        ) {
          return drop("processor manufacturer");
        }
      }

      // Exclude types (per-row Exclude ∪ run-level exclude): drop an instance
      // that matches ANY token, through the shared token matcher.
      if (options.excludeTypes?.length > 0) {
        const providerName = this.getProviderName().toLowerCase();
        if (
          options.excludeTypes.some(
            (item) =>
              item != null &&
              this._typeTokenAppliesTo(item, providerName) &&
              this._matchesTypeToken(
                instance,
                this._typeTokenName(item),
                providerName,
                this._typeTokenRaw(item),
              ),
          )
        ) {
          return drop("exclude list");
        }
      }

      // Include Only (per-row allow-list): the symmetric twin of Exclude — keep an
      // instance ONLY if it matches a token, through the SAME matcher so "burstable"/
      // "m5" can't mean one thing here and another in Exclude. Intersects with the
      // family/processor restrictions above, so a conflict empties the pool and the row
      // is a No-Match naming the list — never a silent override of a run-level filter.
      if (options.includeOnlyTypes?.length > 0) {
        const providerName = this.getProviderName().toLowerCase();
        if (
          !options.includeOnlyTypes.some(
            (item) =>
              item != null &&
              this._typeTokenAppliesTo(item, providerName) &&
              this._matchesTypeToken(
                instance,
                this._typeTokenName(item),
                providerName,
                this._typeTokenRaw(item),
              ),
          )
        ) {
          return drop("include-only list");
        }
      }

      return true;
    });

    Object.entries(removed).forEach(([label, n]) => this._stage(label, n));

    // Apply rule engine (ENV / OS / Workload / Compliance rules)
    if (typeof RuleEngine !== "undefined" && filtered.length > 0) {
      // The requirement (requested size for like-to-like, utilization-adjusted target
      // for optimized) is passed so the workload preference can refuse to over-provision.
      const ruleResult = RuleEngine.apply(
        filtered,
        { ...options, reqCpu: currentCpu, reqMemory: currentMemory },
        /** @type {Provider} */ (this.getProviderName().toLowerCase()),
      );
      this._lastRulesApplied = ruleResult.rules;
      if (ruleResult.instances.length > 0) {
        ruleResult.rules.forEach((rule) => {
          const counted = /^(.*) \u2014 (\d+) removed$/.exec(rule);
          // A rule that removed nothing stays in the list: the trace shows it ran.
          this._stages?.push({
            label: counted ? counted[1] : rule,
            removed: counted ? Number(counted[2]) : 0,
          });
        });
        filtered = ruleResult.instances;
      }
      // If rule engine empties the list, keep original filtered set and note it
      else if (ruleResult.rules.length > 0) {
        this._stages?.push({
          label: `rules not applied, they removed every candidate (${ruleResult.rules.join(", ")})`,
          removed: 0,
        });
        this._lastRulesApplied = [
          ...ruleResult.rules,
          "⚠ No matches after rules — fallback to unrestricted",
        ];
      }
    }

    return filtered;
  }

  // When no instance passes the active filters, find the cheapest that still meets the
  // size requirement and identify which soft-filter group(s) removed it. Runs through
  // the real filter pipeline. Returns null when nothing even meets the size — that
  // shortfall isn't a filter problem, so there's no "nearest miss" to relax toward.
  computeNearestMiss(instances, currentCpu, currentMemory, options) {
    if (!instances || !instances.length) return null;
    // Size-only pass (no soft filters): instances are price-sorted, so [0] is
    // the cheapest instance that would fit.
    this._stages = null;
    const sizingOnly = this.applyFilters(
      instances,
      currentCpu,
      currentMemory,
      {},
    );
    if (!sizingOnly.length) return null;
    const nearest = sizingOnly[0];
    const blockedBy = [];
    for (const probe of this._nearestMissProbes(options)) {
      // If the nearest instance is removed when only this group is active, that group
      // is (part of) why nothing matched.
      const survives = this.applyFilters(
        [nearest],
        currentCpu,
        currentMemory,
        probe.opts,
      ).length;
      if (!survives) blockedBy.push(probe.label);
    }
    return {
      instanceType: nearest.instanceType,
      vCpus: nearest.vCpus,
      memory: nearest.memory,
      blockedBy,
    };
  }

  // One probe per soft-filter group, each carrying only that group's option keys
  // (union across providers — a provider ignores keys it doesn't use), so running it
  // alone reveals whether that group blocks a given instance.
  _nearestMissProbes(options) {
    const pick = (keys) => {
      const o = {};
      keys.forEach((k) => {
        if (options[k] !== undefined) o[k] = options[k];
      });
      return o;
    };
    return [
      {
        label: "current-generation only",
        opts: pick(["currentGenerationOnly"]),
      },
      {
        label: "instance-family name",
        opts: pick([
          "restrictInstanceFamilyNames",
          "selectedInstanceFamilyNames",
        ]),
      },
      {
        label: "processor manufacturer",
        opts: pick([
          "restrictProcessorManufacturers",
          "selectedProcessorManufacturers",
          "selectedAzureProcessors",
          "selectedGCPProcessors",
        ]),
      },
      {
        label: "instance family/series",
        opts: pick([
          "restrictMainFamilies",
          "selectedMainFamilies",
          "selectedAzureSeries",
          "selectedAzureVMFamilies",
          "selectedGCPFamilies",
          "selectedGCPMachineTypes",
        ]),
      },
      {
        label: "exclude types",
        opts: pick(["excludeTypes", "excludeGraviton", "excludeARM"]),
      },
      {
        // Per-row allow-list. No run-level control backs it, so it is never
        // offered as a one-click "relax" (RELAX_CONTROLS has no entry) — but
        // naming it in the Nearest Miss tells the user the row's own Include Only
        // column is what kept the fitting instance out.
        label: "include-only list",
        opts: pick(["includeOnlyTypes"]),
      },
    ];
  }

  // N/2, N, N+1 optimization strategy
  getOptimizedInstance(
    region,
    currentCpu,
    currentMemory,
    cpuUtil,
    memoryUtil,
    options = {},
  ) {
    let targetCpu = currentCpu;
    let targetMemory = currentMemory;

    // Apply N/2, N, N+1 strategy
    if (options.cpuBased && cpuUtil > 0) {
      if (cpuUtil <= options.cpuDownsizeMax) {
        // A held downsize (the safety veto) keeps the current size.
        if (!options.holdCpuDownsize) {
          targetCpu = Math.max(1, Math.ceil(currentCpu / 2));
        }
      } else if (cpuUtil > options.cpuUpsizeMin) {
        targetCpu = currentCpu + 1;
      }
    }

    if (options.memoryBased && memoryUtil > 0) {
      if (memoryUtil <= options.memoryDownsizeMax) {
        if (!options.holdMemoryDownsize) {
          targetMemory = Math.max(1, Math.ceil(currentMemory / 2));
        }
      } else if (memoryUtil > options.memoryUpsizeMin) {
        targetMemory = currentMemory + 1;
      }
    }

    const result = this.getLikeToLikeInstance(
      region,
      targetCpu,
      targetMemory,
      options,
    );
    if (result.explanation) {
      const dim = (name, unit, from, to, util, on, held, down, up) =>
        `${name} ${from} \u2192 ${to}${unit} (${
          !on
            ? "right-sizing off"
            : !(util > 0)
              ? "no reading"
              : util <= down
                ? held
                  ? `downsize held for review at ${util}%`
                  : `${util}% is at or below ${down}%`
                : util > up
                  ? `${util}% is above ${up}%`
                  : `${util}% is within ${down}-${up}%`
        })`;
      result.explanation.reason = `${dim("CPU", " vCPU", currentCpu, targetCpu, cpuUtil, options.cpuBased, options.holdCpuDownsize, options.cpuDownsizeMax, options.cpuUpsizeMin)}, ${dim("memory", " GiB", currentMemory, targetMemory, memoryUtil, options.memoryBased, options.holdMemoryDownsize, options.memoryDownsizeMax, options.memoryUpsizeMin)}. ${result.explanation.reason}`;
    }

    result.reason = `N/2, N, N+1 Strategy optimization from ${currentCpu}vCPU/${currentMemory}GB to ${targetCpu}vCPU/${targetMemory}GB based on utilization (CPU:${cpuUtil}%, Mem:${memoryUtil}%)`;

    return result;
  }

  // Fuzzy region match: normalize both sides and try prefix / contains matching
  _findFuzzyRegion(region) {
    const normalize = (s) =>
      String(s)
        .toLowerCase()
        .replace(/[\s\-_]/g, "");
    const target = normalize(region);
    const candidates = Object.keys(this.instanceData).filter(
      (k) => this.instanceData[k]?.length,
    );
    // Exact normalized match
    const exact = candidates.find((k) => normalize(k) === target);
    if (exact) return exact;

    // Provider-normalized alias match, e.g. GCP zone "us-central1-a" → region "us-central1"
    try {
      const providerTarget = this.normalizeRegionForJS(region);
      const providerExact = candidates.find(
        (k) => this.normalizeRegionForJS(k) === providerTarget,
      );
      if (providerExact) return providerExact;
    } catch {
      // normalizeRegionForJS is abstract; skip if not callable in this context
    }

    // Prefix match: only allow candidate-starts-with-input (not the reverse)
    // Prevents "East US" matching when "East US 2" was requested
    const prefixMatches = candidates.filter((k) =>
      normalize(k).startsWith(target),
    );
    return prefixMatches.length === 1 ? prefixMatches[0] : null;
  }

  // Create empty result
  createEmptyResult(reason) {
    return new Recommendation({
      instanceType: "No data available",
      vCpus: 0,
      memory: 0,
      price: 0,
      hourlyPrice: "0.00",
      // Declared here so an unmatched row carries the same shape as a matched one:
      // the factory writes this straight through, and a missing key would surface as
      // "undefined" in the exported CSV.
      familyName: "",
      // Same shape as a matched result: no alternatives for an unmatched row.
      alternatives: {
        cost: null,
        workload: null,
        newestGen: null,
        bestNetwork: null,
      },
      rulesApplied: (this._lastRulesApplied || []).join(" | "),
      reason: reason,
    });
  }

  // "x86", "ARM", or "" when the record does not say. Reads the record itself:
  // the Candidate's own flag defaults to 0, which would pass a missing one off as x86.
  architectureOf(instance) {
    const flag =
      "architectureFlag" in instance
        ? instance.architectureFlag
        : instance.isGraviton;
    if ([1, "1", "1.0", true].includes(flag)) return "ARM";
    if ([0, "0", "0.0", false].includes(flag)) return "x86";
    return "";
  }

  // Create instance result
  createInstanceResult(instance, currentCpu, currentMemory) {
    return new Recommendation({
      instanceType: instance.instanceType,
      vCpus: instance.vCpus,
      memory: instance.memory,
      price: instance.price,
      hourlyPrice: instance.price.toFixed(4),
      processor: instance.processor,
      familyName: instance.familyName,
      generation: instance.generation,
      architecture: this.architectureOf(instance),
      reason: `Selected based on >=${currentCpu}vCPU and >=${currentMemory}GB - cheapest match`,
    });
  }

  // Get main instance family (simplified)
  getMainInstanceFamily(instanceType) {
    const match = instanceType.match(/^([a-z]+)/i);
    return match ? match[1].toLowerCase() : "";
  }

  // Get available families
  getAvailableFamilies() {
    const families = new Set();

    Object.values(this.instanceData).forEach((regionData) => {
      regionData.forEach((instance) => {
        if (instance.family) {
          families.add(instance.family);
        }
      });
    });

    if (families.size === 0) {
      this.getSampleData().forEach((instance) => {
        if (instance.family) {
          families.add(instance.family);
        }
      });
    }

    return Array.from(families).sort();
  }
}

window.BaseInstanceSelector = BaseInstanceSelector;
