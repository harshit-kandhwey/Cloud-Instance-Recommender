#!/usr/bin/env node
"use strict";
/*
 * fetch-database-azure.js — Azure SQL Database, PostgreSQL and MySQL flexible server per
 * region, from the Retail Prices API (no key) joined to azure-database-specs.js, written
 * to src/providers/azure/database/database-data.js.
 *
 *   node scripts/data/fetch-database-azure.js [--date YYYY-MM-DD]
 */

const { argValue, fetchJson, resolveDataDate } = require("../lib/build-env");
const { readShippedRegionKeys } = require("../lib/record-schema");
const {
  orderClasses,
  writeDatabaseData,
  runDatabaseFetch,
} = require("../lib/database-data");
const specs = require("./azure-database-specs");

const RETAIL_PRICES_URL = "https://prices.azure.com/api/retail/prices";
const SERVICES = {
  "SQL Database": "sql",
  "Azure Database for PostgreSQL": "postgresql",
  "Azure Database for MySQL": "mysql",
};
const MAX_PAGES = 100;

// The series a flexible-server product name carries, "" for one that is not compute.
function flexibleSeries(engine, productName) {
  const name = String(productName || "").replace(/^.*Flex(ible)? Server /, "");
  if (!/Compute$/.test(name) || name === "Compute") return "";
  // MySQL names two series without saying which they are.
  if (engine === "mysql" && name === "General Purpose Series Compute") {
    return "Ddsv4";
  }
  if (engine === "mysql" && name === "Memory Optimized Series Compute") {
    return "Edsv4";
  }
  const table = specs[engine === "mysql" ? "MYSQL" : "POSTGRESQL"].series;
  const found =
    /^(?:General Purpose|Memory Optimized) (\w+) Series Compute$/.exec(name);
  if (found && Object.prototype.hasOwnProperty.call(table, found[1])) {
    return found[1];
  }
  if (specs.EXCLUDED[engine].some((re) => re.test(name))) return "";
  throw new Error(
    `[azure] ${engine}: unknown compute series "${name}" — add it to azure-database-specs.js`,
  );
}

const isHourly = (it) =>
  it.type === "Consumption" &&
  it.unitOfMeasure === "1 Hour" &&
  !/\b(spot|low priority)\b/i.test(it.skuName || "");

// PostgreSQL and MySQL: a size is offered where its series is priced, ranked on the
// size's own meter if it has one, else the per-vCore meter.
function parseFlexible(engine, items, region) {
  /** @type {Map<string, { perCore?: number, bySize: Map<number, number> }>} */
  const rates = new Map();
  for (const it of items) {
    if (!isHourly(it)) continue;
    const series = flexibleSeries(engine, it.productName);
    const price = Number(it.retailPrice);
    if (!series || !(price > 0)) continue;
    /** @type {{ perCore?: number, bySize: Map<number, number> }} */
    const rate = rates.get(series) || { bySize: new Map() };
    rates.set(series, rate);
    const sku = String(it.skuName || "");
    const meter = String(it.meterName || "");
    // "4 vCore" with the meter "vCore" or "4 vCore"; a bare or "1 vCore" sku is the rate.
    const many =
      /^(\d+) vCore$/.exec(meter) ||
      /^Standard_[DE](\d+)/.exec(sku) ||
      /^(\d+) vCore$/.exec(sku);
    const count = many ? Number(many[1]) : 1;
    if (count === 1) rate.perCore = price;
    else rate.bySize.set(count, price);
  }

  const table = engine === "mysql" ? specs.MYSQL : specs.POSTGRESQL;
  const records = [];
  for (const [series, rate] of rates) {
    const [pattern, sizes, storage] = table.series[series];
    for (const [cores, memory] of Object.entries(sizes)) {
      const n = Number(cores);
      const price =
        rate.bySize.get(n) ?? (rate.perCore ? rate.perCore * n : undefined);
      if (price === undefined) continue;
      const record = {
        offer: engine,
        region,
        name: `Standard_${pattern.replace("{n}", cores)}`,
        vcpus: n,
        memory,
        maxStorage: storage || table.maxStorage,
        price: Math.round(price * 1e8) / 1e8,
      };
      // Zone redundancy is a standby of the same size, so it keeps the same order.
      records.push({ ...record, ha: "single" }, { ...record, ha: "ha" });
    }
  }
  return records;
}

// Azure SQL Database: General Purpose stands for SQL Server Standard and Business
// Critical for Enterprise. Business Critical carries its replicas in every setting.
function parseSql(items, region) {
  const tiers = {
    "General Purpose": { offer: "sqlserver|standard", prefix: "GP" },
    "Business Critical": { offer: "sqlserver|enterprise", prefix: "BC" },
  };
  const rates = new Map();
  for (const it of items) {
    if (!isHourly(it)) continue;
    const found =
      /^SQL Database Single\/Elastic Pool (General Purpose|Business Critical) - Compute Gen5$/.exec(
        it.productName || "",
      );
    if (!found) continue;
    const price = Number(it.retailPrice);
    const rate = rates.get(found[1]) || {};
    rates.set(found[1], rate);
    if (!(price > 0)) continue;
    if (it.meterName === "vCore" && /^(1 )?vCore$/.test(it.skuName)) {
      rate.perCore = price;
    }
    if (/^Zone Redundancy/.test(it.meterName || "")) rate.zoneRedundant = true;
  }

  const records = [];
  for (const [tier, rate] of rates) {
    if (!rate.perCore) continue;
    const { offer, prefix } = tiers[tier];
    for (const [cores, [memory, maxStorage]] of Object.entries(
      specs.SQL_GEN5,
    )) {
      const record = {
        offer,
        region,
        name: `${prefix}_Gen5_${cores}`,
        vcpus: Number(cores),
        memory,
        maxStorage,
        price: Math.round(rate.perCore * Number(cores) * 1e8) / 1e8,
      };
      if (prefix === "BC") {
        records.push({ ...record, ha: "single" }, { ...record, ha: "ha" });
      } else {
        records.push({ ...record, ha: "single" });
        if (rate.zoneRedundant) records.push({ ...record, ha: "ha" });
      }
    }
  }
  return records;
}

function parseRegion(service, items, region) {
  return service === "sql"
    ? parseSql(items, region)
    : parseFlexible(service, items, region);
}

function buildOffers(records) {
  const { classes, lists, regions } = orderClasses(records);
  const offers = {};
  for (const key of Object.keys(regions).sort()) {
    offers[key] = { regions: regions[key] };
  }
  const zones = "Zone-redundant availability in this region is not checked";
  for (const key of ["postgresql", "mysql"]) {
    if (offers[key]) offers[key].haNote = zones;
  }
  const tier = (name, edition) =>
    `Azure SQL Database has tiers, not editions: SQL Server ${edition} is matched to ${name}`;
  if (offers["sqlserver|standard"]) {
    offers["sqlserver|standard"].note = tier("General Purpose", "Standard");
  }
  if (offers["sqlserver|enterprise"]) {
    offers["sqlserver|enterprise"].note = tier(
      "Business Critical",
      "Enterprise",
    );
    // Its replicas come in every setting, so no meter says whether zones exist.
    offers["sqlserver|enterprise"].haNote = zones;
  }
  const unsupported = Object.fromEntries(
    ["express", "web"].map((e) => [
      `sqlserver|${e}`,
      `Azure SQL Database has no tier matched to SQL Server ${e[0].toUpperCase()}${e.slice(1)} edition`,
    ]),
  );
  return { offers, classes, lists, unsupported };
}

async function fetchItems(serviceName, region) {
  const filter = `serviceName eq '${serviceName}' and priceType eq 'Consumption' and armRegionName eq '${region}'`;
  let url = `${RETAIL_PRICES_URL}?$filter=${encodeURIComponent(filter)}`;
  const items = [];
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) {
      throw new Error(`[azure] page cap exceeded for ${serviceName} ${region}`);
    }
    const body = await fetchJson(url, {
      timeoutMs: 60000,
      headers: {
        "User-Agent": "cloud-instance-recommender-fetch-database-azure",
      },
      errorContext: `for ${serviceName} in ${region}`,
    });
    if (Array.isArray(body.Items)) items.push(...body.Items);
    url = body.NextPageLink || null;
  }
  return items;
}

// `root` is for tests; a refresh writes into the repo.
/** @param {string} [root] */
async function main(root) {
  const date = resolveDataDate(argValue("--date"));
  const records = [];
  for (const region of readShippedRegionKeys("azure", "AZURE")) {
    for (const [serviceName, service] of Object.entries(SERVICES)) {
      const items = await fetchItems(serviceName, region);
      records.push(...parseRegion(service, items, region));
    }
  }
  const { offers, ...extra } = buildOffers(records);
  writeDatabaseData("azure", offers, extra, date, root);
}

module.exports = {
  flexibleSeries,
  parseFlexible,
  parseSql,
  parseRegion,
  buildOffers,
  main,
};

if (require.main === module) runDatabaseFetch("azure", main);
