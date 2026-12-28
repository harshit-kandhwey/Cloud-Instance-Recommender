// What differs about AWS. See provider-registry.js.
Providers.register({
  id: "aws",
  label: "AWS",
  calculator: { name: "AWS", url: "https://calculator.aws/#/" },
  regionColumn: "AWS Region",
  regionSynonyms: ["awsregion", "amazonregion"],
  defaultRegion: "us-east-1",
  sampleRegions: ["us-east-1", "us-west-2", "eu-west-1"],
  minGenColumn: "AWS Min Gen",
  // The key in the column map and the rule defaults, and the page-default option.
  minGenKey: "minGenAws",
  minGenOption: "ruleDefaultMinGenAws",
  regionKey: "awsRegion",
  createSelector: () => new AWSInstanceSelector(),
  renderImportButtons: (row, bothTypes) =>
    renderAWSImportButtons(row, bothTypes),
  // Vendor-retired sizes: never recommended, though price feeds still list some.
  // Add a name only from a vendor page; sources are in docs/data/DATA-SOURCES.md.
  retiredSizes: new Set([9, 12, 18, 24].map((n) => `u-${n}tb1.112xlarge`)),
  // The value of an exclude tick and a processor filter that mean "ARM".
  armExcludeType: "Graviton",
  readsExcludeGraviton: true,
  // The compute type a managed database class is called after, or "".
  databaseComputeType: (name) => /^db\.(.+)$/.exec(name)?.[1] || "",
  armProcessor: "AWS",
  // A family-filter value that selects only burstable sizes starts with this.
  burstableFamilyValue: "t",
  isFpga: (instance) => {
    const familyName = (instance.familyName || "").toLowerCase();
    return familyName
      ? familyName.includes("fpga")
      : (instance.family || "").toLowerCase().startsWith("f");
  },
  // A real is_bare_metal field, 1/0 encoded.
  isBareMetal: (instance) =>
    [1, "1", "1.0"].includes(instance.originalData?.isBareMetal),
  // Type names are told apart by their separator: m5.xlarge.
  ownsTypeName: (type) => type.includes("."),
  regionName: (key) => String(key).replace(/_/g, "-"),
  // m6g.xlarge -> m6g
  instanceFamily: (type) => type.split(".")[0] || null,
  filterData: () => ({
    excludeTypes:
      typeof awsExcludeTypesData !== "undefined" ? awsExcludeTypesData : null,
    families: typeof awsFamilyData !== "undefined" ? awsFamilyData : null,
  }),
  initFilters: () => {
    if (typeof initializeAWSFilters !== "undefined") initializeAWSFilters();
  },
  describeExclude: (type) =>
    typeof getAWSExcludeTypeDescription !== "undefined"
      ? getAWSExcludeTypeDescription(type)
      : null,
  // Page filter controls: the option key a run carries, the getter that reads it,
  // and the checkbox id prefix. "primary" ones answer the shared family getter.
  filters: [
    {
      group: "processors",
      option: "selectedProcessorManufacturers",
      getter: "getSelectedProcessorManufacturers",
      idPrefix: "processor_",
      label: "Processor",
    },
    {
      group: "families",
      option: "selectedMainFamilies",
      getter: "getSelectedMainFamilies",
      idPrefix: "mainFamily_",
      label: "Instance family",
      primary: true,
      // multicloud.html category tick -> this control's values.
      categories: {
        mc_cat_general: ["m", "a"],
        mc_cat_burstable: ["t"],
        mc_cat_memory: ["r", "x", "z"],
        mc_cat_compute: ["c", "f"],
        mc_cat_storage: ["i", "d"],
        mc_cat_gpu: ["p", "g", "inf", "trn", "dl", "vt"],
        mc_cat_hpc: ["h"],
      },
    },
  ],
  rules: {
    workloadFamilies: {
      general: ["m"],
      database: ["r", "x", "z"],
      "sql server": ["r", "x", "z"],
      sql: ["r", "x", "z"],
      sqlserver: ["r", "x", "z"],
      mssql: ["r", "x", "z"],
      "web server": ["m", "c"],
      web: ["m", "c"],
      cache: ["r", "x"],
      "ml/ai": ["p", "g", "trn", "inf"],
      ml: ["p", "g", "trn", "inf"],
      ai: ["p", "g", "trn", "inf"],
      gpu: ["p", "g", "trn", "inf"],
      batch: ["c", "m"],
      hpc: ["hpc", "c"],
      sap: ["x1", "x2", "r", "u-"],
      // R-series is AWS's own documented recommendation for Spark/Hadoop
      // (high memory-per-vCPU for in-memory processing); i3/i4i add NVMe
      // for shuffle-heavy jobs.
      analytics: ["r", "i"],
      spark: ["r", "i"],
      "big data": ["r", "i"],
      // d2/d3 (dense HDD) + i3/i4i (NVMe): cheap high-capacity throughput,
      // what a file/backup target actually needs over compute or memory.
      "file server": ["d", "i"],
      file: ["d", "i"],
      backup: ["d", "i"],
      // i3/i4i is AWS's own recommendation for MongoDB/Cassandra/
      // Elasticsearch (high random IOPS); r as the memory-bound fallback.
      nosql: ["i", "r"],
      search: ["i", "r"],
      "application server": ["m", "c"],
      "app server": ["m", "c"],
      middleware: ["m", "c"],
      "container host": ["m", "c"],
      container: ["m", "c"],
      kubernetes: ["m", "c"],
      "build farm": ["c"],
      build: ["c"],
      "ci/cd": ["c"],
      // Low, steady utilization most of the time — t-family burstable is a
      // genuine cost fit here, not just a Dev-box default. Rule 1a still
      // excludes burstable outright for Production/Staging regardless of
      // this preference, so listing it here is safe for Prod and useful
      // for Dev/Test domain controllers.
      "domain controller": ["t", "m"],
      "jump box": ["t", "m"],
      jumpbox: ["t", "m"],
    },
    // Fallback for a record with no familyName (sample/fallback data).
    acceleratorPrefixes: [
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "g2",
      "g3",
      "g4",
      "g5",
      "g6",
      "g7",
      "gr6",
      "inf",
      "trn",
      "dl1",
      "vt",
      "f1",
      "f2",
    ],
    // burst_minutes is published for every t2/t3/t3a/t4g type but not t1.micro, so
    // the field is ORed with the family list: a future burstable family Vantage flags
    // classifies itself, and the list covers the gap.
    isBurstable: (inst) => {
      const bm = Number(inst.originalData?.burstMinutes);
      if (Number.isFinite(bm) && bm >= 0) return true;
      return ["t1", "t2", "t3", "t3a", "t4g"].includes(
        (inst.family || "").toLowerCase(),
      );
    },
    // baseline_bandwidth_gbps is on about 97% of records (missing mainly on .metal).
    // 1 Gbps keeps the 4-vCPU outcome on ordinary sizes (m5.xlarge passes, m5.large
    // and t3.medium do not). -1 is the "not reported" sentinel and undefined means
    // data from before the field; both fall back to the vCPU count.
    hasNetworkTier: (inst) => {
      const b = Number(inst.originalData?.baselineBandwidthGbps);
      if (!Number.isFinite(b) || b < 0) return inst.vCpus >= 4;
      return b >= 1;
    },
    breaksNetworkTiesByBurst: true,
    // -1 is "not reported", and about 3% of bare-metal records have no count.
    physicalCores: (inst) => {
      const c = Number(inst.originalData?.cores);
      return Number.isFinite(c) && c > 0 ? c : null;
    },
    isNitroCapable: (inst) =>
      RuleEngine.isFlagTrue(inst.originalData?.nitroEnclavesSupport),
    // Nitro Enclaves is AWS's own confidential-computing primitive.
    isConfidentialCapable: (inst) =>
      RuleEngine.isFlagTrue(inst.originalData?.nitroEnclavesSupport),
    // At least "small".
    meetsSizeFloor: (inst) => {
      const size = (inst.instanceType.split(".")[1] || "").toLowerCase();
      return !["nano", "micro"].includes(size);
    },
    // m5.xlarge→5, m6i.xlarge→6, r7a.large→7, t3.micro→3
    meetsMinGeneration: (inst, num) => {
      const m = (inst.instanceType || "").toLowerCase().match(/^[a-z]+(\d+)/);
      return m ? parseInt(m[1]) >= num : true;
    },
    generationRank: (inst) => {
      const m = (inst.instanceType || "").toLowerCase().match(/^[a-z]+(\d+)/);
      return m ? parseInt(m[1]) : 0;
    },
    mac: { familyPrefix: "mac", ruleLabel: "OS: mac1/mac2 only (macOS)" },
  },
});
