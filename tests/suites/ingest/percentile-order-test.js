// Upload-time percentile order (4.3): p50 <= p90 <= p95 <= p99 <= Peak, CPU and memory
// apart. It asks and never corrects, and an absent reading is skipped, not zero.
const vm = require("vm");
const { buildContext, makeChecker, parse } = require("../harness");

const { check, state } = makeChecker();

const find = (rows) => {
  const { ctx } = buildContext();
  ctx.__rows = rows;
  return JSON.parse(
    vm.runInContext("JSON.stringify(findPercentileDisorder(__rows))", ctx),
  );
};
const brief = (found) =>
  found
    .map(
      (q) => `${q.dimension} ${q.lower}>${q.upper}@${q.rowNumbers.join("+")}`,
    )
    .join("; ");
const cpu = (p50, p90, p95, p99, peak) => ({
  "CPU Utilization p50": p50,
  "CPU Utilization p90": p90,
  "CPU Utilization p95": p95,
  "CPU Utilization p99": p99,
  "CPU Utilization Peak": peak,
});

console.log("[each step of the order is checked]");
for (const [row, expected] of [
  [cpu("50", "40", "60", "70", "80"), "CPU p50>p90@2"],
  [cpu("10", "60", "50", "70", "80"), "CPU p90>p95@2"],
  [cpu("10", "20", "70", "60", "80"), "CPU p95>p99@2"],
  [cpu("10", "20", "30", "90", "80"), "CPU p99>peak@2"],
]) {
  const got = brief(find([row]));
  check(expected, got === expected, got);
}

console.log("[what is not a question]");
{
  const got = brief(
    find([
      cpu("10", "20", "30", "40", "50"),
      cpu("40", "40", "40", "40", "40"),
      cpu("", "", "", "", ""),
      cpu("30", "", "", "", "90"),
      cpu("", "40", "", "50", ""),
      cpu("30", "0", "n/a", "-5", "90"),
      { "CPU Utilization": "95", "CPU Utilization p95": "20" },
    ]),
  );
  check(
    "ordered, equal, absent, zero, unreadable and average-only rows are silent",
    got === "",
    got,
  );
}

console.log("[a gap does not hide a reversal]");
{
  const got = brief(find([cpu("80", "", "", "", "60")]));
  check(
    "p50 is compared with Peak across the gap",
    got === "CPU p50>peak@2",
    got,
  );
}

console.log("[CPU and memory are separate, and rows are grouped]");
{
  const got = brief(
    find([
      {
        "CPU Utilization p95": "80",
        "CPU Utilization Peak": "70",
        "Memory Utilization p95": "20",
        "Memory Utilization Peak": "30",
      },
      {
        "CPU Utilization p95": "20",
        "CPU Utilization Peak": "30",
        "Memory Utilization p95": "80",
        "Memory Utilization Peak": "70",
      },
      { "CPU Utilization p95": "90", "CPU Utilization Peak": "85" },
      // A CPU figure must never be ordered against a memory figure.
      { "CPU Utilization p95": "90", "Memory Utilization Peak": "10" },
    ]),
  );
  check(
    "one question per dimension and pair",
    got === "CPU p95>peak@2+4; Memory p95>peak@3",
    got,
  );
}

console.log("[the panel asks, and the data is left alone]");
{
  const { ctx, elements } = buildContext();
  parse(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,CPU Utilization p95,CPU Utilization Peak
a,4,16,us-east-1,80,60
b,4,16,us-east-1,20,60`,
  );
  const panel = elements.inputHygieneSection;
  check(
    "it asks about the row and names the pair",
    !panel.classes.has("hidden") &&
      panel.innerHTML.includes("Are these utilization readings right?") &&
      panel.innerHTML.includes("CPU: p95 is higher than Peak — 1 row (2)"),
    panel.innerHTML,
  );
  check(
    "the headline is a question, not a thin-data note",
    panel.innerHTML.includes("worth confirming"),
    panel.innerHTML,
  );
  check(
    "nothing is corrected",
    vm.runInContext(
      'csvData[0]["CPU Utilization p95"] + "," + csvData[0]["CPU Utilization Peak"]',
      ctx,
    ) === "80,60",
  );
}

console.log("[the question is raised when nothing else is]");
{
  const { ctx, elements } = buildContext();
  parse(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,Memory Utilization p50,Memory Utilization p90
a,4,16,us-east-1,80,60`,
  );
  const panel = elements.inputHygieneSection;
  check(
    "a p50-only reversal, which no other check sees, still shows the panel",
    !panel.classes.has("hidden") &&
      panel.innerHTML.includes("Memory: p50 is higher than p90"),
    panel.innerHTML,
  );
}

process.exitCode = state.failures ? 1 : 0;
