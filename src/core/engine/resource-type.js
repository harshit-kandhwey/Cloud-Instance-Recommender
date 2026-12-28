// What kind of resource a row is, from its "Resource Type" cell. One definition for the
// worker, the pages and the portfolio, so no two of them can disagree on whether a row
// is a VM.

const RESOURCE_TYPE_COLUMN = "Resource Type";
// A kubernetes row is a node pool: CPU Count and Memory (GB) are per node.
const NODE_COUNT_COLUMN = "Node Count";
const CLUSTER_NAME_COLUMN = "Cluster Name";
// The smallest node the engine will pick, whatever the pool runs today.
const NODE_FLOOR_VCPUS = 2;
const NODE_FLOOR_MEMORY_GIB = 4;

// A database row is one managed relational server.
const DB_ENGINE_COLUMN = "DB Engine";
const DB_EDITION_COLUMN = "DB Edition";
const DB_HA_COLUMN = "High Availability";
// "Storage (GB)" is a spelling of Disk (GB), so ingest renames it; rows that did not
// come through ingest still carry it.
const DB_STORAGE_COLUMNS = ["Storage (GB)", "Disk (GB)"];

// Maps, so a cell such as "constructor" resolves to nothing.
const DB_ENGINE_VALUES = new Map([
  ["postgresql", "postgresql"],
  ["postgres", "postgresql"],
  ["mysql", "mysql"],
  ["sql server", "sqlserver"],
  ["sqlserver", "sqlserver"],
  ["microsoft sql server", "sqlserver"],
  ["mssql", "sqlserver"],
]);
const DB_EDITIONS = ["express", "web", "standard", "enterprise"];
const DB_HA_VALUES = new Map([
  ["yes", true],
  ["y", true],
  ["true", true],
  ["no", false],
  ["n", false],
  ["false", false],
]);

// A Map, so a cell such as "constructor" resolves to nothing. Blank is compute.
const RESOURCE_TYPE_VALUES = new Map([
  ["", "compute"],
  ["compute", "compute"],
  ["vm", "compute"],
  ["database", "database"],
  ["kubernetes", "kubernetes"],
  ["storage", "storage"],
  ["serverless", "serverless"],
]);

function cellText(row, column) {
  return row && Object.prototype.hasOwnProperty.call(row, column)
    ? String(row[column] ?? "").trim()
    : "";
}

function resourceTypeText(row) {
  return cellText(row, RESOURCE_TYPE_COLUMN);
}

// "" for a value that is not recognised: it is asked about, never read as compute.
function resourceTypeOf(row) {
  return RESOURCE_TYPE_VALUES.get(resourceTypeText(row).toLowerCase()) || "";
}

function isComputeRow(row) {
  return resourceTypeOf(row) === "compute";
}

function isNodePoolRow(row) {
  return resourceTypeOf(row) === "kubernetes";
}

function isDatabaseRow(row) {
  return resourceTypeOf(row) === "database";
}

// { engine, edition, ha, storageGB } for a database row the engine can size, else
// { why }. Nothing is assumed: a blank answer leaves the row unsized.
function readDatabaseRequest(row) {
  const engineText = cellText(row, DB_ENGINE_COLUMN);
  if (!engineText) return { why: `${DB_ENGINE_COLUMN} is blank` };
  const engine = DB_ENGINE_VALUES.get(engineText.toLowerCase());
  if (!engine) {
    return {
      why: `${DB_ENGINE_COLUMN} "${engineText}" is not supported (PostgreSQL, MySQL, SQL Server)`,
    };
  }
  let edition = "";
  if (engine === "sqlserver") {
    const editionText = cellText(row, DB_EDITION_COLUMN);
    edition = editionText.toLowerCase();
    if (!DB_EDITIONS.includes(edition)) {
      return {
        why: editionText
          ? `${DB_EDITION_COLUMN} "${editionText}" is not Express, Web, Standard or Enterprise`
          : `${DB_EDITION_COLUMN} is blank, and SQL Server needs one`,
      };
    }
  }
  const haText = cellText(row, DB_HA_COLUMN);
  const ha = DB_HA_VALUES.get(haText.toLowerCase());
  if (ha === undefined) {
    return {
      why: haText
        ? `${DB_HA_COLUMN} "${haText}" is not Yes or No`
        : `${DB_HA_COLUMN} is blank`,
    };
  }
  // Number() on a plain or comma-grouped figure only: parseFloat reads "1,024" as 1.
  const storageColumn =
    DB_STORAGE_COLUMNS.find((column) => cellText(row, column)) || "";
  const storageText = cellText(row, storageColumn);
  let storageGB = 0;
  if (storageText) {
    storageGB = /^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(storageText)
      ? Number(storageText.replace(/,/g, ""))
      : NaN;
    if (!(storageGB >= 0)) {
      return { why: `${storageColumn} "${storageText}" is not a number` };
    }
  }
  return { engine, edition, ha, storageGB };
}

// { count } for a whole number of at least 1, else { why }. A count is never assumed.
function readNodeCount(row) {
  const text =
    row && Object.prototype.hasOwnProperty.call(row, NODE_COUNT_COLUMN)
      ? String(row[NODE_COUNT_COLUMN] ?? "").trim()
      : "";
  if (!text) return { why: "Node Count is blank" };
  const count = Number(text);
  return /^\d+(\.0+)?$/.test(text) && count >= 1 && Number.isSafeInteger(count)
    ? { count }
    : { why: `Node Count "${text}" is not a whole number of 1 or more` };
}

function hasServiceRows(rows) {
  return (rows || []).some((row) => !isComputeRow(row));
}

// Why the engine will not size this row, or "" when it will.
function unsizedServiceReason(row) {
  const type = resourceTypeOf(row);
  if (type === "compute") return "";
  if (type === "kubernetes") {
    const { why } = readNodeCount(row);
    return why ? `Not sized: ${why}` : "";
  }
  if (type === "database") {
    const { why } = readDatabaseRequest(row);
    return why ? `Not sized: ${why}` : "";
  }
  if (!type) {
    return `Resource Type "${resourceTypeText(row)}" is not recognised — not sized`;
  }
  return `Not sized: ${type} rows are not sized by this tool yet`;
}

// How many machines of the row's CPU Count and Memory (GB) it stands for, which is
// what a CPU or memory total multiplies by. 0 leaves the row out of the total.
function machineCount(row) {
  if (isComputeRow(row)) return 1;
  return isNodePoolRow(row) ? readNodeCount(row).count || 0 : 0;
}

// { label: count } for the rows that are not compute, in the order first seen.
function countServiceRows(rows) {
  const counts = {};
  for (const row of rows || []) {
    const type = resourceTypeOf(row);
    if (type === "compute") continue;
    const label = type || "unrecognised";
    counts[label] = (counts[label] || 0) + 1;
  }
  return counts;
}

function describeServiceCounts(counts) {
  return Object.entries(counts)
    .map(([label, n]) => `${label} ${n}`)
    .join(", ");
}
