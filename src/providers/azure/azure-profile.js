// What differs about Azure. See provider-registry.js.
// The version of one Azure instance, or null when it carries none (original-gen).
// Read from the FAMILY ("nvv3"→3, "nv"→none): a type's trailing digits can be its vCPU
// count ("nv24"). The type is only a fallback for hand-built records with no family.
function azureVersion(inst) {
  const family = (inst.family || "").toLowerCase();
  const fm = family.match(/v(\d+)$/);
  if (fm) return parseInt(fm[1]);
  if (family) return null;
  const tm = (inst.instanceType || "").toLowerCase().match(/v(\d+)$/);
  return tm ? parseInt(tm[1]) : null;
}

// An unversioned instance ranks 2, for both the Min Gen filter and generationRank.
function azureRank(inst) {
  const v = azureVersion(inst);
  return v === null ? 2 : v;
}

// Names only the Azure aggregator lists, each carrying the rates of two sizes. The
// pipeline drops them (fetch-vantage.js); this covers data fetched before it did.
const AZURE_MIXED_NAMES =
  "e4 e8 e16 e32 e64 e96 e128 f32 f64 fx4 fx8 fx12 fx16 fx24 fx32 fx48 fx64 fx96 m176";

Providers.register({
  id: "azure",
  label: "Azure",
  calculator: {
    name: "Azure",
    url: "https://azure.microsoft.com/pricing/calculator/",
  },
  regionColumn: "Azure Region",
  regionSynonyms: ["azureregion"],
  defaultRegion: "East US",
  sampleRegions: ["East US", "West US 2", "North Europe"],
  minGenColumn: "Azure Min Gen",
  minGenKey: "minGenAzure",
  minGenOption: "ruleDefaultMinGenAzure",
  regionKey: "azureRegion",
  createSelector: () => new AzureInstanceSelector(),
  // Vendor-retired sizes: never recommended. Regional extensions are for existing
  // machines and are ignored.
  retiredSizes: new Set(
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
  armExcludeType: "ARM",
  // The compute type a managed database class is called after, or "".
  databaseComputeType: (name) =>
    /^Standard_(.+)$/.exec(name)?.[1].replace(/_/g, "").toLowerCase() || "",
  armProcessor: "ARM",
  burstableFamilyValue: "b",
  // Azure publishes no bare-metal types, so there is no isBareMetal. A token names
  // a full series ("Dsv3"), which a substring test can't match past the vCPU digits.
  matchesTypeName: (instance, token) =>
    typeof azureMatchesSeriesToken === "function"
      ? azureMatchesSeriesToken(instance, token)
      : undefined,
  // Standard_D4s_v5, or any underscore.
  ownsTypeName: (type) => /^standard_/i.test(type) || type.includes("_"),
  // The catalogue form (d4asv6) has no separator, so it is tried only after every
  // provider's separator has been ruled out.
  ownsBareTypeName: (type) => /^[a-z]{1,3}\d+[a-z0-9]*$/i.test(type),
  // Manifest keys are already compact.
  regionName: (key) => key,
  // Standard_D4s_v5 -> D
  instanceFamily: (type) => {
    const m = type.replace(/^standard[_-]/i, "").match(/^[a-zA-Z]+/);
    return m ? m[0].toUpperCase() : null;
  },
  filterData: () => ({
    excludeTypes:
      typeof azureExcludeTypesData !== "undefined"
        ? azureExcludeTypesData
        : null,
    families: typeof azureFamilyData !== "undefined" ? azureFamilyData : null,
  }),
  initFilters: () => {
    if (typeof initializeAzureFilters !== "undefined") initializeAzureFilters();
  },
  describeExclude: (type) =>
    typeof getAzureExcludeTypeDescription !== "undefined"
      ? getAzureExcludeTypeDescription(type)
      : null,
  // Page filter controls: the option key a run carries, the getter that reads it,
  // and the checkbox id prefix. "primary" ones answer the shared family getter.
  filters: [
    {
      group: "families",
      option: "selectedAzureSeries",
      getter: "getSelectedAzureSeries",
      idPrefix: "azureSeries_",
      label: "Azure series",
      // multicloud.html category tick -> this control's values.
      categories: {
        mc_cat_general: ["D-series", "A-series"],
        mc_cat_burstable: ["B-series"],
        mc_cat_memory: ["E-series", "M-series"],
        mc_cat_compute: ["F-series"],
        mc_cat_storage: ["L-series"],
        mc_cat_gpu: ["N-series"],
        mc_cat_hpc: ["H-series"],
      },
    },
    {
      group: "processors",
      option: "selectedAzureProcessors",
      getter: "getSelectedAzureProcessors",
      idPrefix: "azureProcessor_",
      label: "Azure processor",
    },
    {
      group: "families",
      option: "selectedAzureVMFamilies",
      getter: "getSelectedAzureVMFamilies",
      idPrefix: "azureFamily_",
      label: "Azure VM family",
      primary: true,
      // multicloud.html category tick -> this control's values.
      categories: {
        mc_cat_general: ["Standard_D", "Standard_DS", "Standard_A"],
        mc_cat_burstable: ["Standard_B"],
        mc_cat_memory: [
          "Standard_E",
          "Standard_ES",
          "Standard_M",
          "Standard_MS",
        ],
        mc_cat_compute: ["Standard_F", "Standard_FS"],
        mc_cat_storage: ["Standard_L", "Standard_LS"],
        mc_cat_gpu: ["Standard_N", "Standard_NC", "Standard_ND", "Standard_NV"],
        mc_cat_hpc: ["Standard_H"],
      },
    },
  ],
  rules: {
    workloadFamilies: {
      general: ["d"],
      database: ["e", "m"],
      "sql server": ["e", "m"],
      sql: ["e", "m"],
      sqlserver: ["e", "m"],
      mssql: ["e", "m"],
      "web server": ["d", "f"],
      web: ["d", "f"],
      cache: ["e", "m"],
      "ml/ai": ["nc", "nd", "nv"],
      ml: ["nc", "nd", "nv"],
      ai: ["nc", "nd", "nv"],
      gpu: ["nc", "nd", "nv"],
      batch: ["f", "d"],
      hpc: ["hb", "hc"],
      sap: ["mv2", "msv2", "m"],
      // Lsv3 is Microsoft's own documented recommendation for "Big Data,
      // SQL, NoSQL databases, data analytics, and data warehousing" — the
      // same family covers analytics, file/backup, and NoSQL below.
      analytics: ["l"],
      spark: ["l"],
      "big data": ["l"],
      "file server": ["l"],
      file: ["l"],
      backup: ["l"],
      nosql: ["l", "e"],
      search: ["l", "e"],
      "application server": ["d", "f"],
      "app server": ["d", "f"],
      middleware: ["d", "f"],
      "container host": ["d", "f"],
      container: ["d", "f"],
      kubernetes: ["d", "f"],
      "build farm": ["f"],
      build: ["f"],
      "ci/cd": ["f"],
      // See the AWS block's note: burstable B-series is a genuine cost fit
      // for a low-utilization role, not just excluded outright — 1a still
      // excludes it for Production/Staging regardless of this preference.
      "domain controller": ["b", "d"],
      "jump box": ["b", "d"],
      jumpbox: ["b", "d"],
    },
    // Fallback for a record with no familyName. Azure's Dl and G/GS series are not
    // accelerators, so AWS's prefixes must not be shared here.
    acceleratorPrefixes: ["nc", "nd", "nv", "np", "nm"],
    // B-series (bsv2, bsv3, bpsv2, …); no field marks them.
    isBurstable: (inst) => (inst.family || "").toLowerCase().startsWith("b"),
    // accelerated_networking is a 1/0 flag, the closest "fast network path" signal
    // Azure publishes. -1 (not reported) and undefined (older data) fall back.
    hasNetworkTier: (inst) => {
      const v = Number(inst.originalData?.acceleratedNetworking);
      if (!Number.isFinite(v) || v < 0) return inst.vCpus >= 4;
      return v === 1;
    },
    // 0 is Azure's own "not reported" ratio.
    physicalCores: (inst) => {
      const perCore = Number(inst.originalData?.vcpusPerCore);
      if (!Number.isFinite(perCore) || perCore <= 0) return null;
      return inst.vCpus / perCore;
    },
    // The feed's `confidential` field reads false on every record. Every confidential
    // VM series (DCasv5, ECasv5, …) has a family starting "dc" or "ec".
    isConfidentialCapable: (inst) => /^(dc|ec)/i.test(inst.family || ""),
    // Secure Boot plus a virtual TPM; a real, populated boolean in the feed.
    isTrustedLaunchCapable: (inst) =>
      RuleEngine.isFlagTrue(inst.originalData?.trustedLaunch),
    meetsMinGeneration: (inst, num) => azureRank(inst) >= num,
    generationRank: (inst) => azureRank(inst),
  },
});
