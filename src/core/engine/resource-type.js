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

function resourceTypeText(row) {
  return row && Object.prototype.hasOwnProperty.call(row, RESOURCE_TYPE_COLUMN)
    ? String(row[RESOURCE_TYPE_COLUMN] ?? "").trim()
    : "";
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
