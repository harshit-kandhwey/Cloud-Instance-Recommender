#!/usr/bin/env node
"use strict";
/*
 * reconcile-data.js — merge the official-API price/spec fetches (Phase D1) into the
 * Vantage-derived monolith (Phase B1), official taking precedence, and re-emit the
 * monolith for scripts/data/split-data.js.
 *
 *   node scripts/data/reconcile-data.js [--provider aws|azure|gcp]
 *   node scripts/data/reconcile-data.js --keep-shipped-prices   (specs-only run)
 *
 * A specs-only run fetches no official price, so Vantage's would replace the shipped,
 * reconciled ones. --keep-shipped-prices puts the shipped prices back.
 *
 * Run AFTER scripts/data/fetch-vantage.js writes .refresh-cache/{p}-monolith.js and the
 * official fetchers write .refresh-cache/{p}-pricing.json, and BEFORE
 * scripts/data/split-data.js. Reads and rewrites the scratch monolith in place; the shipped
 * src/providers/ tree is not touched here at all. Node/CI build tool only; never shipped.
 *
 * Precedence (design B0): the official API wins field by field.
 *   - Pricing — always the official value where the official fetch carries it. A type
 *     with no official entry keeps its Vantage price and is reported UNVERIFIED. An
 *     Azure type that is listed with no Windows price is not sold with Windows there,
 *     so a Vantage Windows price is dropped.
 *   - Specs — only AWS's official source (Price List) carries vCPU/memory/family; it
 *     wins, and a disagreement beyond tolerance is recorded as a CONFLICT (both values,
 *     official taken). Azure Retail and GCP Catalog are pricing-only, so their specs
 *     stay from Vantage and are UNVERIFIED by construction (stated once per provider,
 *     not per record).
 *
 * Pricing stays internal ranking data, never printed to a shipped output (D8). The
 * reconciliation report below is an internal maintainer artifact for the refresh PR
 * (Phase C2's reconciliation section), so it MAY show absolute prices.
 *
 * reconcileProvider / renderReport are pure and fixture-tested; the disk loaders are the
 * only part that touches the filesystem. See docs/DATA-SOURCES.md.
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { serializeMonolith } = require("./fetch-vantage");
const {
  ROOT,
  argValue,
  writeFileAtomic,
  monolithPath,
  reportText,
} = require("../lib/build-env");
const {
  priceFields,
  loadCommittedRegions,
  readShippedPriceDate,
} = require("../lib/record-schema");

// Vendor-derived names and values are placed in a pull-request body.
const names = (list) => list.map((x) => reportText(x)).join(", ");

/** @type {{ name: "aws"|"azure"|"gcp", prefix: "AWS"|"AZURE"|"GCP", source: string }[]} */
const PROVIDERS = [
  {
    name: "aws",
    prefix: "AWS",
    source: "instances.vantage.sh + AWS Price List",
  },
  {
    name: "azure",
    prefix: "AZURE",
    source: "instances.vantage.sh/azure + Azure Retail Prices",
  },
  {
    name: "gcp",
    prefix: "GCP",
    source: "instances.vantage.sh/gcp + GCP Cloud Billing Catalog",
  },
];

// Which record fields the official fetch supplies per provider. Prices are always taken
// from official when present; specs only where the official API carries them (AWS Price
// List has vCPU/memory/family; Azure Retail and GCP Catalog are pricing-only). Field
// names already match the monolith's, so a match is a direct overwrite.
//
// `price` is DERIVED from scripts/lib/record-schema.js's priceFields(), not hand-listed — every
// price field is officially-sourced (the official fetch IS the pricing API), so the two
// lists agree by coincidence, not by construction. Hand-listing the same fact
// independently (as data-diff.js once did) silently drops a field added to one
// partition, so the derivation applies here before a genuine drift has the chance to
// happen. `spec` stays hand-maintained: it
// is not a copy of anything — the set of spec fields an official source ACTUALLY
// publishes is a fact with no other canonical home in this codebase.
const OFFICIAL_FIELDS = {
  aws: {
    price: priceFields("aws"),
    spec: ["instanceFamily", "instanceFamilyName", "vCpus", "memorySizeInGiB"],
  },
  azure: {
    price: priceFields("azure"),
    spec: [],
    // Zeroed when the official entry has other prices but not this one.
    zeroWhenUnlisted: ["windowsPrice"],
  },
  gcp: { price: priceFields("gcp"), spec: [] },
};

// Memory can differ in the last digit across GiB/GB rounding conventions; 1% is noise,
// beyond that is a real disagreement. vCPU is an integer count and must match exactly.
const MEM_TOLERANCE = 0.01;

// ── Pure reconciliation ─────────────────────────────────────────────────────────

// Whether a Vantage spec value genuinely disagrees with the official one (not just
// float/rounding noise). vCPU exact; memory within MEM_TOLERANCE; strings exact.
function isSpecConflict(field, vantage, official) {
  if (field === "vCpus") return Number(vantage) !== Number(official);
  if (field === "memorySizeInGiB") {
    const a = Number(vantage);
    const b = Number(official);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return a !== b;
    return (
      Math.abs(a - b) > MEM_TOLERANCE * Math.max(Math.abs(a), Math.abs(b), 1)
    );
  }
  return String(vantage) !== String(official);
}

/**
 * Merge one provider's official fetch into its Vantage region map, official winning.
 * Mutates `byRegion` in place (prices/specs overwritten) and returns it with a report.
 * @param {"aws"|"azure"|"gcp"} name
 * @param {Object<string,Object<string,object>>} byRegion  { regionKey: { type: record } }
 * @param {Object<string,Object<string,object>>} official  { regionKey: { type: fields } }
 * @returns {{ byRegion: object, report: object }}
 */
function reconcileProvider(name, byRegion, official) {
  const cfg = OFFICIAL_FIELDS[name];
  if (!cfg) throw new Error(`unknown provider ${name}`);
  official = official || {};

  const report = {
    provider: name,
    typesVerified: 0, // type×region that had an official price entry
    priceFieldsUpdated: 0, // official price fields that differed and were taken
    specFieldsUpdated: 0, // official spec fields that differed and were taken
    droppedPrices: /** @type {string[]} */ ([]), // "type@region.field" — not sold, zeroed
    unverifiedPrices: /** @type {string[]} */ ([]), // "type@region" with no official price at all
    specConflicts:
      /** @type {{ type: string, region: string, field: string, vantage: any, official: any }[]} */ ([]),
    specsUnverified: cfg.spec.length === 0, // whole provider: no official spec source
    nonFiniteOfficialSpecs: /** @type {string[]} */ ([]), // "type@region.field" — official value was NaN, Vantage's kept
  };

  for (const [rk, types] of Object.entries(byRegion)) {
    const off = official[rk] || {};
    for (const [type, rec] of Object.entries(types)) {
      const o = off[type];
      if (!o) {
        report.unverifiedPrices.push(`${type}@${rk}`);
        continue;
      }
      report.typesVerified++;

      for (const f of cfg.price) {
        if (Number.isFinite(o[f])) {
          if (o[f] === rec[f]) continue;
          rec[f] = o[f];
          report.priceFieldsUpdated++;
        } else if (cfg.zeroWhenUnlisted?.includes(f) && rec[f] > 0) {
          rec[f] = 0;
          report.droppedPrices.push(`${type}@${rk}.${f}`);
        }
      }
      for (const f of cfg.spec) {
        if (o[f] === undefined || o[f] === null) continue;
        // A numeric official spec that arrived NaN (unparseable/missing bulk
        // attribute) must not be taken: emitValue refuses it later and aborts
        // the whole re-emit, discarding every price correction already applied.
        if (typeof o[f] === "number" && !Number.isFinite(o[f])) {
          report.nonFiniteOfficialSpecs.push(`${type}@${rk}.${f}`);
          continue;
        }
        if (isSpecConflict(f, rec[f], o[f])) {
          report.specConflicts.push({
            type,
            region: rk,
            field: f,
            vantage: rec[f],
            official: o[f],
          });
        }
        if (rec[f] !== o[f]) {
          rec[f] = o[f];
          report.specFieldsUpdated++;
        }
      }
    }
  }

  report.unverifiedPrices.sort();
  report.droppedPrices.sort();
  report.nonFiniteOfficialSpecs.sort();
  report.specConflicts.sort(
    (a, b) =>
      (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) ||
      (a.field < b.field ? -1 : 1),
  );
  return { byRegion, report };
}

/**
 * Overwrite each price in `byRegion` with the shipped one. A type×region that is not
 * shipped yet has nothing to keep, so it stays on the vendor price and is named.
 * @param {"aws"|"azure"|"gcp"} name
 * @param {Object<string,Object<string,object>>} byRegion  { regionKey: { type: record } }
 * @param {Object<string,Object<string,object>>} shipped   the same shape, as committed
 */
function keepShippedPrices(name, byRegion, shipped) {
  const report = {
    provider: name,
    kept: 0,
    vendorPriced: /** @type {string[]} */ ([]), // "type@region"
  };
  for (const [rk, types] of Object.entries(byRegion)) {
    const old = shipped[rk] || {};
    for (const [type, rec] of Object.entries(types)) {
      if (!Object.prototype.hasOwnProperty.call(old, type)) {
        report.vendorPriced.push(`${type}@${rk}`);
        continue;
      }
      report.kept++;
      for (const f of priceFields(name)) {
        if (old[type][f] !== undefined) rec[f] = old[type][f];
      }
    }
  }
  report.vendorPriced.sort();
  return { byRegion, report };
}

function renderKeptReport(reports) {
  const L = [
    "<!-- reconcile: CLEAN -->",
    "## Shipped prices kept (specs-only run)",
    "",
  ];
  for (const r of reports) {
    L.push(`### ${LABEL[r.provider]}`);
    L.push(`- ${r.kept} type×region kept the shipped price.`);
    const n = r.vendorPriced.length;
    if (n)
      L.push(
        `- ${n} new type×region on the Vantage price, UNVERIFIED until a pricing run` +
          (n > 8
            ? ` — e.g. ${names(r.vendorPriced.slice(0, 8))}, …`
            : `: ${names(r.vendorPriced)}`),
      );
    L.push("");
  }
  return L.join("\n").trimEnd() + "\n";
}

// ── Report ─────────────────────────────────────────────────────────────────────

const LABEL = { aws: "AWS", azure: "Azure", gcp: "GCP" };

function renderProviderReport(r) {
  const L = [`### ${LABEL[r.provider]}`];
  L.push(
    `- ${r.typesVerified} type×region priced from the official API ` +
      `(${r.priceFieldsUpdated} price field(s) corrected).`,
  );
  if (r.specsUnverified) {
    L.push(
      "- Specs: no official spec source (pricing-only API) — vCPU, memory and family " +
        "stay from Vantage, UNVERIFIED.",
    );
  } else {
    L.push(
      `- Specs: ${r.specFieldsUpdated} field(s) corrected from the official API.`,
    );
  }
  if (r.specConflicts.length) {
    L.push(`- ⚠ Spec conflicts (${r.specConflicts.length}, official taken):`);
    for (const c of r.specConflicts)
      L.push(
        `  - ${reportText(c.type)} ${reportText(c.field)}: Vantage ${reportText(c.vantage)} → official ${reportText(c.official)}`,
      );
  }
  if (r.droppedPrices?.length) {
    L.push(
      `- ${r.droppedPrices.length} price(s) dropped, not in the official list: ` +
        names(r.droppedPrices),
    );
  }
  if (r.unverifiedPrices.length) {
    const n = r.unverifiedPrices.length;
    const sample = names(r.unverifiedPrices.slice(0, 8));
    L.push(
      `- ${n} type×region kept Vantage pricing (no official rate), UNVERIFIED` +
        (n > 8 ? ` — e.g. ${sample}, …` : `: ${sample}`),
    );
  }
  if (r.nonFiniteOfficialSpecs.length) {
    const n = r.nonFiniteOfficialSpecs.length;
    const sample = names(r.nonFiniteOfficialSpecs.slice(0, 8));
    L.push(
      `- ⚠ ${n} official spec value(s) were non-numeric (NaN), Vantage kept, UNVERIFIED` +
        (n > 8 ? ` — e.g. ${sample}, …` : `: ${sample}`),
    );
  }
  return L.join("\n");
}

// First line is a machine-readable sentinel: CONFLICTS if any provider disagreed on a
// spec (a reviewer must look), else CLEAN.
function renderReport(reports) {
  const anyConflict = reports.some(
    (r) => r.specConflicts.length || r.nonFiniteOfficialSpecs.length,
  );
  const L = [
    `<!-- reconcile: ${anyConflict ? "CONFLICTS" : "CLEAN"} -->`,
    "## Official-source reconciliation",
    "",
  ];
  for (const r of reports) L.push(renderProviderReport(r), "");
  return L.join("\n").trimEnd() + "\n";
}

// ── Disk loaders ────────────────────────────────────────────────────────────────

// Run the scratch monolith fetch-vantage just wrote and read back { byRegion,
// dataDate }. Null when it is absent — fetch-vantage did not run this cycle — and the
// caller skips rather than reconciling
// data that is not there. Absence is the whole signal now: this path holds a monolith
// or nothing, so the old "does the source say _REGION_KEYS?" sniff, which existed only
// to tell a monolith from a manifest at one shared path, is gone.
function loadMonolith(name, prefix) {
  const file = monolithPath(name);
  if (!fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

  const sandbox = {};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: `${name}-monolith.js` });

  const call = source.match(/make\w*RegionsGlobal\(\{([\s\S]*?)\}\)/);
  const keys = call
    ? call[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  /** @type {Record<string, Record<string, any>>} */
  const byRegion = {};
  for (const k of keys) {
    if (!sandbox[k] || typeof sandbox[k] !== "object") {
      throw new Error(
        `[${name}] monolith names region ${k} but defines no object`,
      );
    }
    byRegion[k] = sandbox[k];
  }
  return { byRegion, dataDate: sandbox[`${prefix}_DATA_DATE`] };
}

// The official fetch for one provider, or null when it was not run this cycle.
function loadOfficial(name) {
  const p = path.join(ROOT, ".refresh-cache", `${name}-pricing.json`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function main() {
  const only = argValue("--provider");
  const targets = PROVIDERS.filter((p) => !only || p.name === only);
  if (!targets.length) throw new Error(`unknown --provider ${only}`);

  const keep = process.argv.includes("--keep-shipped-prices");
  const reports = [];
  for (const { name, prefix, source } of targets) {
    const mono = loadMonolith(name, prefix);
    if (!mono) {
      process.stderr.write(
        `[${name}] no .refresh-cache/${name}-monolith.js — run fetch-vantage first; skipping\n`,
      );
      continue;
    }
    if (keep) {
      const { byRegion, report } = keepShippedPrices(
        name,
        mono.byRegion,
        /** @type {Record<string, Record<string, any>>} */ (
          loadCommittedRegions(name)
        ),
      );
      const { monolith } = serializeMonolith({
        name,
        prefix,
        source: "instances.vantage.sh specs + shipped prices",
        dataDate: mono.dataDate,
        priceDate: readShippedPriceDate(name, prefix),
        byRegion,
      });
      writeFileAtomic(monolithPath(name), monolith);
      reports.push(report);
      process.stderr.write(
        `[${name}] kept ${report.kept} shipped price(s), ` +
          `${report.vendorPriced.length} new on the vendor price\n`,
      );
      continue;
    }
    const official = loadOfficial(name);
    if (!official) {
      process.stderr.write(
        `[${name}] no .refresh-cache/${name}-pricing.json — run the official fetcher first; skipping\n`,
      );
      continue;
    }
    const { byRegion, report } = reconcileProvider(
      name,
      mono.byRegion,
      official,
    );
    const { monolith } = serializeMonolith({
      name,
      prefix,
      source,
      dataDate: mono.dataDate,
      byRegion,
    });
    writeFileAtomic(monolithPath(name), monolith);
    reports.push(report);
    process.stderr.write(
      `[${name}] reconciled: ${report.typesVerified} verified, ` +
        `${report.priceFieldsUpdated} price + ${report.specFieldsUpdated} spec field(s) corrected, ` +
        `${report.specConflicts.length} conflict(s), ${report.unverifiedPrices.length} unverified\n`,
    );
  }

  if (!reports.length) {
    throw new Error(
      "no provider could be reconciled — run scripts/data/fetch-vantage.js and the official fetchers first",
    );
  }
  process.stdout.write(
    keep ? renderKeptReport(reports) : renderReport(reports),
  );
}

module.exports = {
  reconcileProvider,
  keepShippedPrices,
  renderKeptReport,
  isSpecConflict,
  renderReport,
  renderProviderReport,
  OFFICIAL_FIELDS,
};

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(String(err && err.message ? err.message : err));
    // exitCode, not exit(): refresh-local captures this tool's stdout straight into
    // the reconcile report, so its stdout is always a pipe and exit() can truncate it.
    process.exitCode = 1;
  }
}
