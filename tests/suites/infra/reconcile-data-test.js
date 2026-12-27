// reconcile-data suite: pins scripts/data/reconcile-data.js's pure merge — official pricing and
// (for AWS) specs win field by field, a spec disagreement beyond tolerance is recorded as
// a conflict with the official value taken, a type with no official entry keeps Vantage
// pricing and is reported UNVERIFIED, and pricing-only providers (Azure/GCP) leave specs
// untouched. Inputs are the internal monolith-record / official-fetch shapes, built inline.
const fs = require("fs");
const path = require("path");
const { makeChecker } = require("../harness");
const {
  reconcileProvider,
  isSpecConflict,
  renderReport,
  keepShippedPrices,
  renderKeptReport,
} = require("../../../scripts/data/reconcile-data");

const { check, state } = makeChecker();

// ── AWS: official carries specs → precedence + conflict + unverified ─────────────
{
  const byRegion = {
    us_east1: {
      "m5.large": {
        instanceFamily: "m5",
        vCpus: 2,
        memorySizeInGiB: 8,
        onDemandLinuxHr: 0.096,
        onDemandWindowsHr: 0.188,
      },
      "c6g.medium": {
        instanceFamily: "c6g",
        vCpus: 1,
        memorySizeInGiB: 2,
        onDemandLinuxHr: 0.0272,
        onDemandWindowsHr: 0, // ARM, no Windows offering
      },
      "t9.rare": {
        instanceFamily: "t9",
        vCpus: 1,
        memorySizeInGiB: 1,
        onDemandLinuxHr: 0.01,
        onDemandWindowsHr: 0.02,
      },
    },
  };
  const official = {
    us_east1: {
      "m5.large": {
        instanceFamily: "m5",
        vCpus: 2,
        memorySizeInGiB: 9, // disagrees with Vantage's 8 → conflict, official taken
        onDemandLinuxHr: 0.1,
        onDemandWindowsHr: 0.19,
      },
      "c6g.medium": {
        instanceFamily: "c6g",
        vCpus: 1,
        memorySizeInGiB: 2,
        onDemandLinuxHr: 0.034, // no Windows field → Vantage's 0 is kept
      },
      // t9.rare absent → UNVERIFIED
    },
  };
  const { byRegion: out, report } = reconcileProvider(
    "aws",
    byRegion,
    official,
  );

  check(
    "AWS price precedence: m5.large linux+windows overwritten by official",
    out.us_east1["m5.large"].onDemandLinuxHr === 0.1 &&
      out.us_east1["m5.large"].onDemandWindowsHr === 0.19,
    JSON.stringify(out.us_east1["m5.large"]),
  );
  check(
    "AWS spec conflict recorded, official memory taken",
    report.specConflicts.length === 1 &&
      report.specConflicts[0].field === "memorySizeInGiB" &&
      report.specConflicts[0].vantage === 8 &&
      report.specConflicts[0].official === 9 &&
      out.us_east1["m5.large"].memorySizeInGiB === 9,
    JSON.stringify(report.specConflicts),
  );
  check(
    "missing official Windows rate leaves the Vantage value (c6g stays 0)",
    out.us_east1["c6g.medium"].onDemandWindowsHr === 0 &&
      out.us_east1["c6g.medium"].onDemandLinuxHr === 0.034,
  );
  check(
    "type with no official entry kept Vantage price, reported UNVERIFIED",
    out.us_east1["t9.rare"].onDemandLinuxHr === 0.01 &&
      report.unverifiedPrices.join(",") === "t9.rare@us_east1",
    JSON.stringify(report.unverifiedPrices),
  );
  check(
    "AWS report counts: 2 verified, 3 price + 1 spec field updated",
    report.typesVerified === 2 &&
      report.priceFieldsUpdated === 3 &&
      report.specFieldsUpdated === 1 &&
      report.specsUnverified === false,
    JSON.stringify(report),
  );
}

// ── AWS: a NaN official spec (unparseable/missing bulk attribute) is skipped,
// not taken — emitValue would otherwise refuse it downstream and abort the
// whole re-emit, discarding every price correction already applied ──────────
{
  const byRegion = {
    us_east1: {
      "m5.large": {
        instanceFamily: "m5",
        vCpus: 2,
        memorySizeInGiB: 8,
        onDemandLinuxHr: 0.096,
        onDemandWindowsHr: 0.188,
      },
    },
  };
  const official = {
    us_east1: {
      "m5.large": {
        instanceFamily: "m5",
        vCpus: NaN, // e.g. Number.parseInt() on an unparseable bulk attribute
        memorySizeInGiB: 8, // agrees with Vantage — isolates the NaN field alone
        onDemandLinuxHr: 0.1,
        onDemandWindowsHr: 0.19,
      },
    },
  };
  const { byRegion: out, report } = reconcileProvider(
    "aws",
    byRegion,
    official,
  );

  check(
    "NaN official vCpus is skipped: Vantage's value survives, not overwritten with NaN",
    out.us_east1["m5.large"].vCpus === 2 &&
      !Number.isNaN(out.us_east1["m5.large"].vCpus),
    JSON.stringify(out.us_east1["m5.large"]),
  );
  check(
    "NaN official spec is reported, not silently dropped",
    report.nonFiniteOfficialSpecs.join(",") === "m5.large@us_east1.vCpus" &&
      report.specConflicts.length === 0,
    JSON.stringify(report),
  );
  check(
    "the sibling finite spec field (memorySizeInGiB) is untouched, no conflict",
    out.us_east1["m5.large"].memorySizeInGiB === 8,
  );
}

// ── GCP: pricing-only → prices win, specs untouched + provider-level UNVERIFIED ───
{
  const byRegion = {
    us_east1: {
      "n2-standard-4": {
        series: "n2",
        vCpus: 4,
        memoryGiB: 16,
        hourlyPrice: 0.19,
        windowsHourlyPrice: 0.37,
      },
      "n1-standard-1": {
        series: "n1",
        vCpus: 1,
        memoryGiB: 3.75,
        hourlyPrice: 0.04,
        windowsHourlyPrice: 0.09,
      },
    },
  };
  const official = {
    us_east1: {
      "n2-standard-4": { hourlyPrice: 0.194236, windowsHourlyPrice: 0.378236 },
      // n1 absent (no official GCP SKU)
    },
  };
  const { byRegion: out, report } = reconcileProvider(
    "gcp",
    byRegion,
    official,
  );

  check(
    "GCP price overwritten but series/vCpus (specs) untouched",
    out.us_east1["n2-standard-4"].hourlyPrice === 0.194236 &&
      out.us_east1["n2-standard-4"].series === "n2" &&
      out.us_east1["n2-standard-4"].vCpus === 4,
    JSON.stringify(out.us_east1["n2-standard-4"]),
  );
  check(
    "GCP specs flagged UNVERIFIED (pricing-only source), n1 unverified price",
    report.specsUnverified === true &&
      report.specFieldsUpdated === 0 &&
      report.unverifiedPrices.join(",") === "n1-standard-1@us_east1",
    JSON.stringify(report),
  );
}

// ── isSpecConflict tolerance ─────────────────────────────────────────────────────
{
  check(
    "vCPU exact, memory within 1% is not a conflict, family exact",
    isSpecConflict("vCpus", 2, 4) === true &&
      isSpecConflict("vCpus", 4, 4) === false &&
      isSpecConflict("memorySizeInGiB", 16, 16.1) === false &&
      isSpecConflict("memorySizeInGiB", 16, 20) === true &&
      isSpecConflict("instanceFamily", "m5", "m6i") === true,
  );
}

// ── An Azure price the official list does not carry ─────────────────────────────
{
  const { byRegion: out, report } = reconcileProvider(
    "azure",
    {
      westus3: {
        m128: { linuxPrice: 13, windowsPrice: 14 },
        d2: { linuxPrice: 1, windowsPrice: 2 },
        m16: { linuxPrice: 4, windowsPrice: 5 },
      },
    },
    { westus3: { m128: { linuxPrice: 13 }, d2: { windowsPrice: 2 } } },
  );
  check(
    "azure: a Windows price is dropped when the type is listed without one",
    out.westus3.m128.windowsPrice === 0 &&
      out.westus3.m128.linuxPrice === 13 &&
      report.droppedPrices.join(",") === "m128@westus3.windowsPrice",
    JSON.stringify(report.droppedPrices),
  );
  check(
    "azure: a missing Linux price and an unlisted type keep their values",
    out.westus3.d2.linuxPrice === 1 &&
      out.westus3.d2.windowsPrice === 2 &&
      out.westus3.m16.windowsPrice === 5,
    JSON.stringify(out.westus3),
  );
  check(
    "the report names each dropped price",
    renderReport([report]).includes("m128@westus3.windowsPrice"),
  );
}

// ── renderReport sentinel ────────────────────────────────────────────────────────
{
  const clean = renderReport([
    {
      provider: "gcp",
      typesVerified: 1,
      priceFieldsUpdated: 1,
      specFieldsUpdated: 0,
      unverifiedPrices: [],
      specConflicts: [],
      specsUnverified: true,
      nonFiniteOfficialSpecs: [],
    },
  ]);
  const conflicted = renderReport([
    {
      provider: "aws",
      typesVerified: 1,
      priceFieldsUpdated: 0,
      specFieldsUpdated: 1,
      unverifiedPrices: [],
      specConflicts: [
        {
          type: "m5.large",
          region: "us_east1",
          field: "memorySizeInGiB",
          vantage: 8,
          official: 9,
        },
      ],
      specsUnverified: false,
      nonFiniteOfficialSpecs: [],
    },
  ]);
  // A NaN official spec is reported the same as a disagreement (a reviewer
  // must look), even though nothing landed in specConflicts.
  const nonFinite = renderReport([
    {
      provider: "aws",
      typesVerified: 1,
      priceFieldsUpdated: 1,
      specFieldsUpdated: 0,
      unverifiedPrices: [],
      specConflicts: [],
      specsUnverified: false,
      nonFiniteOfficialSpecs: ["m5.large@us_east1.vCpus"],
    },
  ]);
  check(
    "sentinel: CLEAN with no conflicts, CONFLICTS when a spec disagreed",
    clean.startsWith("<!-- reconcile: CLEAN -->") &&
      conflicted.startsWith("<!-- reconcile: CONFLICTS -->"),
  );
  check(
    "sentinel: CONFLICTS when an official spec was non-finite, and the row is named",
    nonFinite.startsWith("<!-- reconcile: CONFLICTS -->") &&
      nonFinite.includes("m5.large@us_east1.vCpus"),
  );
}

// ── Reconcile never touches the shipped js/ tree ─────────────────────────────
// It reads the scratch monolith and rewrites it in place. Structural, because the
// consequence of regressing it is invisible at this tool: writing the reconciled data
// over js/{p}/{p}-data.js would destroy the OLD specs blob that BOTH diffs, which run
// after this step, still need — and they would then report no spec change for any type
// rather than fail. Only split-data may write the shipped tree.
{
  const src = fs.readFileSync(
    path.join(
      __dirname,
      "..",
      "..",
      "..",
      "scripts",
      "data",
      "reconcile-data.js",
    ),
    "utf8",
  );
  // Strip line comments — the header above says "-data.js" in prose.
  const code = src
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  check(
    "reconcile-data addresses the monolith through the shared monolithPath",
    code.includes("monolithPath("),
    "no monolithPath call",
  );
  check(
    "and names no shipped {p}-data.js path of its own",
    !code.includes("-data.js"),
    code.includes("-data.js") ? "still references a -data.js path" : "clean",
  );
}

// ── Specs-only run: shipped prices survive the vendor's ──────────────────────────
{
  const fresh = {
    us_east1: {
      "m5.large": { vCpus: 2, onDemandLinuxHr: 0.5, onDemandWindowsHr: 0.5 },
      "m9.new": { vCpus: 2, onDemandLinuxHr: 0.2, onDemandWindowsHr: 0.3 },
    },
    xx_new1: {
      "m5.large": { vCpus: 2, onDemandLinuxHr: 0.7, onDemandWindowsHr: 0.8 },
    },
  };
  const shipped = {
    us_east1: {
      "m5.large": { vCpus: 4, onDemandLinuxHr: 0.096, onDemandWindowsHr: 0 },
    },
  };
  const { byRegion, report } = keepShippedPrices("aws", fresh, shipped);
  const kept = byRegion.us_east1["m5.large"];
  check(
    "a shipped type keeps both shipped prices, a shipped 0 included",
    kept.onDemandLinuxHr === 0.096 && kept.onDemandWindowsHr === 0,
    JSON.stringify(kept),
  );
  check(
    "only prices are kept: the spec stays the fresh one",
    kept.vCpus === 2,
    String(kept.vCpus),
  );
  check(
    "a new type and a new region stay on the vendor price and are named",
    byRegion.us_east1["m9.new"].onDemandLinuxHr === 0.2 &&
      report.vendorPriced.join(",") === "m5.large@xx_new1,m9.new@us_east1" &&
      report.kept === 1,
    JSON.stringify(report),
  );
  const md = renderKeptReport([report]);
  check(
    "the kept-price report leads with the sentinel and counts both groups",
    md.startsWith("<!-- reconcile: CLEAN -->") &&
      md.includes("1 type×region kept the shipped price") &&
      md.includes("2 new type×region on the Vantage price"),
    md,
  );
}

// ── Specs-only run: the shipped price date is carried forward ────────────────────
{
  const os = require("os");
  const {
    readShippedPriceDate,
  } = require("../../../scripts/lib/record-schema");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cir-price-date-"));
  const dir = path.join(root, "src", "providers", "aws");
  fs.mkdirSync(dir, { recursive: true });
  const read = () => readShippedPriceDate("aws", "AWS", root);
  const ship = (body) =>
    fs.writeFileSync(path.join(dir, "aws-data.js"), body, "utf8");

  check("no manifest, no price date", read() === undefined, String(read()));
  ship('window.AWS_DATA_DATE = "2026-09-01";\n');
  check(
    "a manifest with only a data date was priced on it",
    read() === "2026-09-01",
    String(read()),
  );
  ship(
    'window.AWS_DATA_DATE = "2026-09-01";\nwindow.AWS_PRICE_DATE = "2026-06-01";\n',
  );
  check("a price date wins", read() === "2026-06-01", String(read()));
  fs.rmSync(root, { recursive: true, force: true });

  const tool = fs.readFileSync(
    path.join(__dirname, "../../../scripts/data/reconcile-data.js"),
    "utf8",
  );
  check(
    "only the specs-only path carries the shipped price date",
    tool.split("priceDate: readShippedPriceDate(name, prefix),").length === 2 &&
      tool.indexOf("priceDate: readShippedPriceDate") <
        tool.indexOf("const official = loadOfficial(name);"),
  );
}

if (state.failures) {
  console.error(`\nreconcile-data: ${state.failures} check(s) FAILED`);
  process.exitCode = 1;
} else {
  console.log("\nreconcile-data: all checks passed");
  process.exitCode = 0;
}
