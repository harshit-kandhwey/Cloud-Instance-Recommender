"use strict";
/*
 * azure-database-specs.js — the sizes, memory and storage limits Azure's price feed does
 * not carry, copied from Microsoft's documentation. Hand-kept: a figure goes in only
 * from a table on the cited page. Checked 2026-12-28.
 */

const SOURCES = {
  sql: "https://learn.microsoft.com/en-us/azure/azure-sql/database/resource-limits-vcore-single-databases",
  postgresql:
    "https://learn.microsoft.com/en-us/azure/postgresql/compute-storage/concepts-compute",
  mysql:
    "https://learn.microsoft.com/en-us/azure/mysql/flexible-server/concepts-service-tiers-storage",
};

// vCores: [memory GB, max data size GB]. Standard-series (Gen5), provisioned; the
// General Purpose and Business Critical tables list the same figures.
const SQL_GEN5 = {
  2: [10.4, 1024],
  4: [20.8, 1024],
  6: [31.1, 1536],
  8: [41.5, 2048],
  10: [51.9, 2048],
  12: [62.3, 3072],
  14: [72.7, 3072],
  16: [83, 3072],
  18: [93.4, 3072],
  20: [103.8, 3072],
  24: [124.6, 4096],
  32: [166.1, 4096],
  40: [207.6, 4096],
  80: [415.2, 4096],
  128: [625, 4096],
};

// { vCores: memory GiB } from one "vCores × ratio" row of a table, plus its exceptions.
const sizes = (cores, perCore, exceptions = {}) => ({
  ...Object.fromEntries(cores.map((n) => [n, n * perCore])),
  ...exceptions,
});

// PostgreSQL flexible server. Series as the price feed names them -> how the portal
// spells a size, and the sizes. Max storage is the page's 64 TiB for every tier.
const PG_GP = [2, 4, 8, 16, 32, 48, 64];
const PG_MO = [2, 4, 8, 16, 20, 32, 48];
const POSTGRESQL = {
  maxStorage: 65536,
  series: {
    Ddsv5: ["D{n}ds_v5", sizes([...PG_GP, 96], 4)],
    Dadsv5: ["D{n}ads_v5", sizes([...PG_GP, 96], 4)],
    Dadsv6: ["D{n}ads_v6", sizes([...PG_GP, 96], 4)],
    Ddsv6: ["D{n}ds_v6", sizes([...PG_GP, 96, 128, 192], 4)],
    Edsv5: ["E{n}ds_v5", sizes([...PG_MO, 64], 8, { 96: 672 })],
    Eadsv5: ["E{n}ads_v5", sizes([...PG_MO, 64], 8, { 96: 672 })],
    Eadsv6: ["E{n}ads_v6", sizes([...PG_MO, 64], 8, { 96: 672 })],
    Edsv6: [
      "E{n}ds_v6",
      sizes([...PG_MO, 64], 8, { 96: 768, 128: 1024, 192: 1832 }),
    ],
  },
};

// MySQL flexible server, physical memory. Max storage by tier.
const MYSQL = {
  series: {
    Dadsv5: ["D{n}ads_v5", sizes([2, 4, 8, 16, 32, 48, 64, 96], 4), 16384],
    Ddsv4: ["D{n}ds_v4", sizes([2, 4, 8, 16, 32, 48, 64], 4), 16384],
    Edsv4: [
      "E{n}ds_v4",
      sizes([2, 4, 8, 16, 20, 32, 48], 8, { 64: 504 }),
      32768,
    ],
    Eadsv5: [
      "E{n}ads_v5",
      sizes([2, 4, 8, 16, 20, 32, 48], 8, { 64: 504, 96: 672 }),
      32768,
    ],
    Edsv5: ["E{n}ds_v5", sizes([2, 4, 8, 16, 20, 32, 48, 64], 8), 32768],
  },
};

// Series the feed prices that are deliberately not offered. A series in neither list
// stops the refresh.
const EXCLUDED = {
  postgresql: [
    /^Azure HorizonDB /, // a separate product
    /^Burstable /, // burstable: never recommended
    /^Confidential Compute /, // a different product choice, not a size
    /^Mdsv2 /,
    /Dpsv7 Series /, // no size table published
    /^Memory Optimized Ebdsv5 /, // no size table published
    /^(General Purpose|Memory Optimized) (Dsv3|Esv3|Ddsv4|Edsv4) /, // previous generation
    /^General Purpose (Dsv6|Dasv6) /, // no size table published
    /^Memory Optimized (Esv6|Easv6) /, // no size table published
  ],
  mysql: [
    /^Azure Database for MySQL Standard /, // a separate product
    /^Burstable /,
    /^Confidential Compute /,
    /^Business Critical Ev3 /, // previous generation
    /^General Purpose Dv3 /, // previous generation
    /^General Purpose (Ddsv5|Dsv6|Dasv6|Ddsv6|Dadsv6) /, // no size table published
    /^Memory Optimized (Esv6|Easv6|Edsv6|Eadsv6) /, // preview storage only, or no table
  ],
};

module.exports = { SOURCES, SQL_GEN5, POSTGRESQL, MYSQL, EXCLUDED };
