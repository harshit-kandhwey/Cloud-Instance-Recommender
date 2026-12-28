#!/usr/bin/env node
"use strict";
/*
 * fetch-database-gcp.js — where Cloud SQL Enterprise custom machines are sold, from the
 * Cloud Billing Catalog, written to src/providers/gcp/database/database-data.js. Needs
 * GCP_BILLING_API_KEY, which is sent as a header so it is in no URL.
 *
 *   node scripts/data/fetch-database-gcp.js [--date YYYY-MM-DD]
 */

const { argValue, fetchJson, resolveDataDate } = require("../lib/build-env");
const { readShippedRegionKeys } = require("../lib/record-schema");
const { writeDatabaseData, runDatabaseFetch } = require("../lib/database-data");

const CATALOG_URL = "https://cloudbilling.googleapis.com/v1";
const SERVICE_NAME = "Cloud SQL";
const MAX_PAGES = 100;

// Enterprise edition custom machine limits, the same for both engines.
// https://docs.cloud.google.com/sql/docs/postgres/instance-settings
// https://docs.cloud.google.com/sql/docs/mysql/instance-settings (2026-12-28)
// 96 vCPUs is sold only in some regions, so 80 is the most offered anywhere.
const SHAPE = {
  maxVcpus: 80,
  minPerVcpu: 0.9,
  maxPerVcpu: 6.5,
  stepMiB: 256,
  minMiB: 3840,
};
// https://docs.cloud.google.com/sql/docs/quotas (64 TB, dedicated core)
const MAX_STORAGE = 64000;

const ENGINES = { PostgreSQL: "postgresql", MySQL: "mysql" };

// Cloud SQL for SQL Server: the published custom machine table stops at 32 GB for every
// edition, up to 96 vCPUs, so no size can be trusted from it.
// https://docs.cloud.google.com/sql/docs/sqlserver/machine-series-overview (2026-12-28)
const SQL_SERVER_REASON =
  "Google's published size limits for Cloud SQL for SQL Server cannot be relied on";

// { offers } for the engine, region and availability where both a vCPU and a RAM SKU
// exist. Only plain Enterprise SKUs match: N4, Enterprise Plus, extended support and
// trial names carry other words.
function parseSkus(skus, regionKeys) {
  const sold = new Map();
  for (const sku of skus) {
    if (sku.category?.usageType !== "OnDemand") continue;
    const found =
      /^Cloud SQL for (PostgreSQL|MySQL): (Zonal|Regional) - (vCPU|RAM) in /.exec(
        sku.description || "",
      );
    if (!found) continue;
    const [, engine, availability, part] = found;
    const ha = availability === "Regional" ? "ha" : "single";
    for (const region of sku.serviceRegions || []) {
      const key = `${ENGINES[engine]}\u0000${region.replace(/-/g, "_")}\u0000${ha}`;
      (sold.get(key) || sold.set(key, new Set()).get(key)).add(part);
    }
  }
  const offers = {};
  for (const engine of Object.values(ENGINES)) {
    const regions = {};
    for (const region of [...regionKeys].sort()) {
      for (const ha of ["single", "ha"]) {
        if (sold.get(`${engine}\u0000${region}\u0000${ha}`)?.size === 2) {
          (regions[region] ||= {})[ha] = true;
        }
      }
    }
    if (Object.keys(regions).length) {
      offers[engine] = { maxStorage: MAX_STORAGE, shape: SHAPE, regions };
    }
  }
  return offers;
}

async function fetchPages(path, field, key) {
  const items = [];
  let token = "";
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) {
      throw new Error("[gcp] page cap exceeded — refusing a partial catalog");
    }
    const body = await fetchJson(
      `${CATALOG_URL}/${path}?pageSize=5000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`,
      {
        timeoutMs: 120000,
        headers: {
          "User-Agent": "cloud-instance-recommender-fetch-database-gcp",
          "x-goog-api-key": key,
        },
        errorContext: `(${field} page ${page + 1})`,
      },
    );
    if (Array.isArray(body[field])) items.push(...body[field]);
    token = body.nextPageToken || "";
    if (!token) return items;
  }
}

// `root` is for tests; a refresh writes into the repo.
/** @param {string} [root] */
async function main(root) {
  const date = resolveDataDate(argValue("--date"));
  const key = process.env.GCP_BILLING_API_KEY;
  if (!key) {
    throw new Error(
      "GCP_BILLING_API_KEY is not set — see docs/DATA-SOURCES.md",
    );
  }
  const services = await fetchPages("services", "services", key);
  const service = services.find((s) => s.displayName === SERVICE_NAME);
  if (!service) throw new Error("[gcp] Cloud SQL is not in the catalog");
  const skus = await fetchPages(
    `services/${encodeURIComponent(service.serviceId)}/skus`,
    "skus",
    key,
  );
  const offers = parseSkus(skus, readShippedRegionKeys("gcp", "GCP"));
  const unsupported = Object.fromEntries(
    ["express", "web", "standard", "enterprise"].map((e) => [
      `sqlserver|${e}`,
      SQL_SERVER_REASON,
    ]),
  );
  writeDatabaseData("gcp", offers, { unsupported }, date, root);
}

module.exports = { parseSkus, SHAPE, MAX_STORAGE, SQL_SERVER_REASON, main };

if (require.main === module) runDatabaseFetch("gcp", main);
