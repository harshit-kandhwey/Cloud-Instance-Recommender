#!/usr/bin/env node
"use strict";
/*
 * fetch-database-aws.js — Amazon RDS classes per region, from the public price list
 * (no key), written to src/providers/aws/database/database-data.js.
 *
 *   node scripts/data/fetch-database-aws.js [--date YYYY-MM-DD]
 */

const { argValue, fetchJson, resolveDataDate } = require("../lib/build-env");
const { readShippedRegionKeys } = require("../lib/record-schema");
const {
  orderClasses,
  writeDatabaseData,
  runDatabaseFetch,
} = require("../lib/database-data");

const OFFERS_URL =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonRDS/current";

// Largest storage per engine, GiB.
// https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Storage.html (2026-12-28)
// SQL Server takes the 16 TiB that page gives for every storage type but io2.
const MAX_STORAGE = { postgresql: 65536, mysql: 65536, sqlserver: 16384 };

const ENGINES = {
  PostgreSQL: "postgresql",
  MySQL: "mysql",
  "SQL Server": "sqlserver",
};
const SQL_EDITIONS = ["Express", "Web", "Standard", "Enterprise"];
const LICENSES = ["License included", "No license required"];
const DEPLOYMENTS = { "Single-AZ": "single", "Multi-AZ": "ha" };

// Records for orderClasses from one region's price list.
function parseRdsOffer(offer, region) {
  const records = [];
  for (const product of Object.values(offer.products || {})) {
    const a = product.attributes || {};
    if (product.productFamily !== "Database Instance") continue;
    if (a.locationType !== "AWS Region") continue;
    if (!Object.prototype.hasOwnProperty.call(ENGINES, a.databaseEngine)) {
      continue;
    }
    // Plain instance hours only: not I/O-optimised or readable-standby clusters.
    // SQL Server's Multi-AZ hours are billed as MirrorUsage.
    const usage = String(a.usagetype || "")
      .split(":")[0]
      .replace(/^[A-Z0-9]+-(?=(Instance|Multi-AZ|Mirror)Usage$)/, "");
    if (!/^(Instance|Multi-AZ|Mirror)Usage$/.test(usage)) continue;
    // A licence billed separately is in no price list here, so the class cannot be
    // ranked against one whose price includes it.
    if (a.unbundledLicensing === "TRUE") continue;
    if (!LICENSES.includes(a.licenseModel)) continue;
    // Previous generations and burstable classes are never recommended.
    if (a.currentGeneration !== "Yes") continue;
    if (/^db\.t\d/.test(a.instanceType || "")) continue;
    const ha = DEPLOYMENTS[a.deploymentOption];
    if (!ha) continue;

    const engine = ENGINES[a.databaseEngine];
    let offerKey = engine;
    if (engine === "sqlserver") {
      if (!SQL_EDITIONS.includes(a.databaseEdition)) continue;
      offerKey = `${engine}|${a.databaseEdition.toLowerCase()}`;
    }
    const term = Object.values(offer.terms?.OnDemand?.[product.sku] || {})[0];
    const dimension = Object.values(term?.priceDimensions || {})[0];
    const price = Number(dimension?.pricePerUnit?.USD);
    const memory = /^([\d,.]+) GiB$/.exec(a.memory || "");
    // A class with no price or no published size cannot be ranked or matched.
    if (!(price > 0) || !memory || !(Number(a.vcpu) > 0)) continue;
    records.push({
      offer: offerKey,
      region,
      ha,
      name: a.instanceType,
      vcpus: Number(a.vcpu),
      memory: Number(memory[1].replace(/,/g, "")),
      price,
    });
  }
  return records;
}

function buildOffers(records) {
  const { classes, lists, regions } = orderClasses(records);
  const offers = {};
  for (const key of Object.keys(regions).sort()) {
    offers[key] = {
      maxStorage: MAX_STORAGE[key.split("|")[0]],
      regions: regions[key],
    };
  }
  const unsupported = offers["sqlserver|express"]
    ? {}
    : {
        "sqlserver|express":
          "Amazon RDS sells SQL Server Express only on burstable classes, which are not recommended",
      };
  return { offers, classes, lists, unsupported };
}

// `root` is for tests; a refresh writes into the repo.
/** @param {string} [root] */
async function main(root) {
  const date = resolveDataDate(argValue("--date"));
  const records = [];
  for (const key of readShippedRegionKeys("aws", "AWS")) {
    const code = key.replace(/_/g, "-");
    const offer = await fetchJson(`${OFFERS_URL}/${code}/index.json`, {
      timeoutMs: 300000,
      headers: {
        "User-Agent": "cloud-instance-recommender-fetch-database-aws",
      },
      errorContext: `for region ${code}`,
    });
    const found = parseRdsOffer(offer, key);
    if (!found.length) {
      process.stderr.write(`[aws] WARNING ${key}: no database classes\n`);
    }
    records.push(...found);
  }
  const { offers, ...extra } = buildOffers(records);
  writeDatabaseData("aws", offers, extra, date, root);
}

module.exports = { parseRdsOffer, buildOffers, MAX_STORAGE, main };

if (require.main === module) runDatabaseFetch("aws", main);
