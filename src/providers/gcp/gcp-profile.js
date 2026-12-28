// What differs about GCP. See provider-registry.js.
// Higher is newer. An unlisted series ranks 1.
const GCP_GEN_ORDER = {
  f1: 0,
  g1: 0,
  n1: 1,
  e2: 1,
  n2: 2,
  n2d: 2,
  c2: 2,
  c2d: 2,
  t2a: 2,
  t2d: 2,
  a2: 3,
  g2: 3,
  c3: 3,
  c3d: 3,
  n4: 4,
  c4: 4,
  c4d: 4,
};

// e2-standard → e2
function gcpGeneration(inst) {
  const fam = (inst.family || "").toLowerCase().split("-")[0];
  return GCP_GEN_ORDER[fam] ?? 1;
}

Providers.register({
  id: "gcp",
  label: "GCP",
  calculator: {
    name: "Google Cloud",
    url: "https://cloud.google.com/products/calculator",
  },
  regionColumn: "GCP Region",
  // "gcpzone": zones ("us-central1-a") are the expected GCP Region input;
  // normalizeRegionForJS strips the zone suffix before lookup.
  regionSynonyms: ["gcpregion", "googleregion", "googlecloudregion", "gcpzone"],
  defaultRegion: "us-central1-a",
  sampleRegions: ["us-central1-a", "us-west1-b", "europe-west1-c"],
  minGenColumn: "GCP Min Gen",
  minGenKey: "minGenGcp",
  minGenOption: "ruleDefaultMinGenGcp",
  regionKey: "gcpRegion",
  createSelector: () => new GCPInstanceSelector(),
  customFitColumn: "GCP Custom Fit",
  armExcludeType: "ARM",
  armProcessor: "ARM",
  burstableFamilyValue: "e2",
  // No field marks bare metal, but every such type's name ends in "-metal".
  isBareMetal: (instance) =>
    (instance.instanceType || "").toLowerCase().endsWith("-metal"),
  // n2-standard-4
  ownsTypeName: (type) => type.includes("-"),
  regionName: (key) => String(key).replace(/_/g, "-"),
  // e2-standard-4 -> e2
  instanceFamily: (type) => type.split("-")[0] || null,
  filterData: () => ({
    excludeTypes:
      typeof gcpExcludeTypesData !== "undefined" ? gcpExcludeTypesData : null,
    families: typeof gcpFamilyData !== "undefined" ? gcpFamilyData : null,
  }),
  initFilters: () => {
    if (typeof initializeGCPFilters !== "undefined") initializeGCPFilters();
  },
  describeExclude: (type) =>
    typeof getGCPExcludeTypeDescription !== "undefined"
      ? getGCPExcludeTypeDescription(type)
      : null,
  // Page filter controls: the option key a run carries, the getter that reads it,
  // and the checkbox id prefix. "primary" ones answer the shared family getter.
  filters: [
    {
      group: "families",
      option: "selectedGCPFamilies",
      getter: "getSelectedGCPFamilies",
      idPrefix: "gcpFamily_",
      label: "GCP series",
      // multicloud.html category tick -> this control's values.
      categories: {
        mc_cat_general: ["E2", "N1", "N2", "N2D", "N4", "N4D"],
        mc_cat_burstable: ["F1", "G1"],
        mc_cat_memory: ["M3", "M4"],
        mc_cat_compute: ["C2D", "C3", "C3D", "C4"],
        mc_cat_storage: ["Z3"],
        mc_cat_gpu: ["A2", "A3", "G2"],
        mc_cat_hpc: ["H3"],
      },
    },
    {
      group: "processors",
      option: "selectedGCPProcessors",
      getter: "getSelectedGCPProcessors",
      idPrefix: "gcpProcessor_",
      label: "GCP processor",
    },
    {
      group: "families",
      option: "selectedGCPMachineTypes",
      getter: "getSelectedGCPMachineTypes",
      idPrefix: "gcpType_",
      label: "GCP category",
      primary: true,
    },
  ],
  rules: {
    workloadFamilies: {
      general: ["n2", "e2"],
      database: ["m1", "m2", "m3", "m4"],
      "sql server": ["m1", "m2", "m3", "m4"],
      sql: ["m1", "m2", "m3", "m4"],
      sqlserver: ["m1", "m2", "m3", "m4"],
      mssql: ["m1", "m2", "m3", "m4"],
      "web server": ["n2", "e2", "n4"],
      web: ["n2", "e2", "n4"],
      cache: ["m1", "m2", "m3"],
      "ml/ai": ["a2", "a3", "g2"],
      ml: ["a2", "a3", "g2"],
      ai: ["a2", "a3", "g2"],
      gpu: ["a2", "a3", "g2"],
      batch: ["c2", "c2d", "c3", "c3d"],
      hpc: ["h3", "c2"],
      sap: ["m1", "m2", "m3", "m4"],
      // Z3 is Google's own documented recommendation for "scale-out
      // analytics workloads, flash-optimized databases" — covers analytics,
      // file/backup, and NoSQL below the same way AWS/Azure's storage
      // families do.
      analytics: ["z3", "n2"],
      spark: ["z3", "n2"],
      "big data": ["z3", "n2"],
      "file server": ["z3"],
      file: ["z3"],
      backup: ["z3"],
      nosql: ["z3", "m1", "m2", "m3", "m4"],
      search: ["z3", "m1", "m2", "m3", "m4"],
      "application server": ["n2", "e2", "n4"],
      "app server": ["n2", "e2", "n4"],
      middleware: ["n2", "e2", "n4"],
      "container host": ["n2", "e2"],
      container: ["n2", "e2"],
      kubernetes: ["n2", "e2"],
      "build farm": ["c2", "c2d", "c3", "c3d"],
      build: ["c2", "c2d", "c3", "c3d"],
      "ci/cd": ["c2", "c2d", "c3", "c3d"],
      // See the AWS block's note: e2's shared-core sizes are a genuine cost
      // fit for a low-utilization role — 1a still excludes burstable for
      // Production/Staging regardless of this preference.
      "domain controller": ["e2", "n2"],
      "jump box": ["e2", "n2"],
      jumpbox: ["e2", "n2"],
    },
    // Fallback for a record with no familyName.
    acceleratorPrefixes: ["a2", "a3", "a4", "g2"],
    // shared_cpu is a real boolean on every record; the series and e2 shared-core
    // names cover data from before the field.
    isBurstable: (inst) => {
      const shared = inst.originalData?.sharedCpu;
      if (shared !== undefined) return RuleEngine.isFlagTrue(shared);
      const fam = (inst.family || "").toLowerCase();
      if (fam === "f1" || fam === "g1") return true;
      if (fam !== "e2") return false;
      const type = (inst.instanceType || "").toLowerCase();
      return /(^|-)e2-(micro|small|medium)(-|$)/.test(type);
    },
    // No hasNetworkTier: network_performance is "Variable" on every record, so the
    // 4-vCPU stand-in stays. No physicalCores: the feed has no core count.
    // Confidential VM is chosen at creation, but eligibility is by machine series:
    // AMD SEV on C2D/N2D/C3D/C4D, Intel TDX on C3.
    isConfidentialCapable: (inst) =>
      ["c2d", "n2d", "c3d", "c4d", "c3"].includes(
        (inst.family || "").toLowerCase(),
      ),
    namesGeneration: (raw) =>
      Object.prototype.hasOwnProperty.call(GCP_GEN_ORDER, raw),
    // GCP's own value is a family name ("n2", "n4"). A bare number only arrives from
    // the retired shared "Min Gen" scale, and keeps that mapping (5→2, 6→3, 7→4).
    meetsMinGeneration: (inst, num, raw) => {
      const min = Object.prototype.hasOwnProperty.call(GCP_GEN_ORDER, raw)
        ? GCP_GEN_ORDER[raw]
        : Math.max(0, num - 3);
      return gcpGeneration(inst) >= min;
    },
    generationRank: (inst) => gcpGeneration(inst),
    capsDatabasePreferencePrice: true,
  },
});
