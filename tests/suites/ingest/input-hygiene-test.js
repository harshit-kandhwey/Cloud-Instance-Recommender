// Input hygiene: bad rows are named, with the row numbers a spreadsheet shows,
// before the run rather than after — and a clean file says nothing at all.
const { buildContext, makeChecker, rowsOf, parse } = require("../harness");

const { check, state } = makeChecker();
const panel = (elements) => elements.inputHygieneSection;
const ingest = parse;
const rows = rowsOf;

const CLEAN = `VM Name,CPU Count,Memory (GB),CPU Utilization,AWS Region
web-01,4,16,45,us-east-1
db-02,8,32,70,us-west-2`;

console.log("[a clean file says nothing]");
{
  const { ctx, elements } = buildContext();
  ingest(ctx, CLEAN);
  check(
    "no panel, no noise",
    panel(elements).classes.has("hidden") && panel(elements).innerHTML === "",
    panel(elements).innerHTML,
  );
}

console.log("[rows that cannot size are named, with their row numbers]");
{
  const { ctx, elements } = buildContext();
  // Row 2 is fine. Row 3 has no CPU, row 4 has zero memory, row 5 has a CPU
  // count no provider sells, row 6 reports 140% utilization.
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),CPU Utilization,AWS Region
web-01,4,16,45,us-east-1
no-cpu,,16,50,us-east-1
no-mem,4,0,50,us-east-1
huge,9999,16,50,us-east-1
over,4,16,140,us-east-1`,
  );
  const html = panel(elements).innerHTML;
  check("the panel is shown", !panel(elements).classes.has("hidden"));
  check(
    "missing CPU is reported against row 3",
    /CPU count is missing or zero[^<]*1 row \(3\)/.test(html),
    html,
  );
  check(
    "zero memory is reported against row 4",
    /Memory is missing or zero[^<]*1 row \(4\)/.test(html),
    html,
  );
  check(
    "an impossible CPU count is reported against row 5",
    /CPU count above 512[^<]*1 row \(5\)/.test(html),
    html,
  );
  check(
    "utilization outside 0–100% is reported against row 6",
    /CPU utilization outside 0–100%[^<]*1 row \(6\)/.test(html),
    html,
  );
  // The row numbers are the ones the user sees in their spreadsheet: the header
  // is row 1, so the first data row is 2. Off-by-one here sends them hunting.
  check(
    "the good row is never mentioned",
    !html.includes("(2)") && !/\(2,/.test(html),
    html,
  );
  check(
    "but the file still loads — a report, not a gate",
    rows(ctx).length === 5,
  );
}

console.log("[duplicate names are a question, not a verdict]");
{
  const { ctx, elements, toasts } = buildContext();
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region
web-01,4,16,us-east-1
db-02,8,32,us-east-1
web-01,4,16,us-west-2`,
  );
  const html = panel(elements).innerHTML;
  check(
    "the repeated name and both its rows are named",
    /web-01[^<]*rows 2, 4/.test(html),
    html,
  );
  check(
    "both answers are offered rather than one being taken",
    html.includes('data-on-click="mergeDuplicateVmNames"') &&
      html.includes('data-on-click="keepDuplicateVmNames"'),
  );
  check("nothing is dropped until asked", rows(ctx).length === 3);

  ctx.mergeDuplicateVmNames();
  check(
    "merging keeps the first of each name",
    rows(ctx).length === 2 &&
      rows(ctx)
        .map((r) => r["AWS Region"])
        .join(",") === "us-east-1,us-east-1",
    JSON.stringify(rows(ctx)),
  );
  check(
    "and the panel clears, because the question is answered",
    panel(elements).classes.has("hidden"),
    panel(elements).innerHTML,
  );
  check(
    "the user is told what was removed",
    toasts.some((t) => /Removed 1 duplicate row/.test(t.message)),
    JSON.stringify(toasts),
  );
}

console.log("[removed duplicates stay removed]");
{
  // csvData is the mapped view of _lastIngest.rows. Pruning only the view left
  // the source rows intact, so anything that re-derives from them — editing the
  // mapping, answering the memory-unit question — brought every duplicate back.
  const { ctx, elements } = buildContext();
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region
web-01,4,16,us-east-1
db-02,8,32,us-east-1
web-01,4,16,us-west-2`,
  );
  const token = ctx.window._ingestToken;
  ctx.mergeDuplicateVmNames();
  check("merged down to two rows", rows(ctx).length === 2);
  check(
    "removing rows marks the results on screen as stale",
    ctx.window._ingestToken === token + 1,
    `${token} -> ${ctx.window._ingestToken}`,
  );
  check(
    "and the SOURCE rows were pruned too, not just the view",
    ctx.window._lastIngest.rows.length === 2,
    JSON.stringify(ctx.window._lastIngest.rows),
  );

  // Re-derive from source, the way editing the mapping does.
  const last = ctx.window._lastIngest;
  ctx.applyIngest(last.headers, last.rows, last.mapping, last.units);
  check(
    "re-deriving from source does not resurrect them",
    rows(ctx).length === 2 &&
      rows(ctx)
        .map((r) => r["VM Name"])
        .join(",") === "web-01,db-02",
    JSON.stringify(rows(ctx).map((r) => r["VM Name"])),
  );
  check(
    "and the panel stays quiet, because there is nothing left to ask",
    panel(elements).classes.has("hidden"),
    panel(elements).innerHTML,
  );
}

console.log("[keeping duplicates stops the question being re-asked]");
{
  const { ctx, elements } = buildContext();
  const dupes = `VM Name,CPU Count,Memory (GB),AWS Region
web-01,4,16,us-east-1
web-01,4,16,us-west-2`;
  ingest(ctx, dupes);
  ctx.keepDuplicateVmNames();
  check(
    "the panel clears and every row survives",
    panel(elements).classes.has("hidden") && rows(ctx).length === 2,
  );
  // The report is recomputed from the data, so a dismissal that lived inside it
  // would simply be regenerated on the next render.
  ctx.reportInputHygiene();
  check(
    "and it stays cleared on a re-render",
    panel(elements).classes.has("hidden"),
    panel(elements).innerHTML,
  );

  // But the answer belonged to THAT file. A new upload must ask again.
  ingest(ctx, dupes);
  check(
    "a fresh upload asks again",
    !panel(elements).classes.has("hidden") &&
      panel(elements).innerHTML.includes(
        'data-on-click="keepDuplicateVmNames"',
      ),
    panel(elements).innerHTML,
  );
}

console.log("[fixing one thing does not re-ask about another]");
{
  // A file with BOTH questions open: a repeated name, and memory that looks like
  // MiB. The user answers the duplicate question, then converts the units.
  //
  // The conversion re-derives from source through applyIngest, which clears the
  // per-file acknowledgements because it is normally the arrival of a NEW file.
  // This is not that — it is a remediation of the file already loaded, and
  // dividing memory by 1024 cannot change which VM names repeat. Re-asking would
  // look to the user like their answer had not registered.
  const { ctx, elements } = buildContext();
  ingest(
    ctx,
    `VM Name,CPU Count,Memory,AWS Region
web-01,4,16384,us-east-1
web-01,4,16384,us-west-2
db-02,8,65536,us-east-1`,
  );
  const opening = panel(elements).innerHTML;
  check(
    "both questions are open",
    /used more than once/.test(opening) &&
      /Is the memory column in MB\?/.test(opening),
    opening,
  );

  ctx.keepDuplicateVmNames(); // "they are different VMs"
  ctx.convertMemoryToGb(); // "and the memory really is MiB"

  const after = panel(elements).innerHTML;
  check(
    "the memory is converted",
    rows(ctx)
      .map((r) => r["Memory (GB)"])
      .join(",") === "16,16,64",
    JSON.stringify(rows(ctx).map((r) => r["Memory (GB)"])),
  );
  check(
    "and the duplicate question is NOT asked again",
    !/used more than once/.test(after),
    after,
  );
  check(
    "with all three rows still present, as the user asked",
    rows(ctx).length === 3,
    String(rows(ctx).length),
  );
}
{
  // The inverse, which must keep working: re-mapping the columns DOES re-ask.
  // Choosing a different column as the VM name genuinely changes WHICH rows are
  // duplicates, so the previous answer no longer means anything.
  //
  // Both columns here contain a repeat, but of different rows: by Name, rows 2
  // and 3 are the pair; by Alias, rows 2 and 4 are. Re-applying the SAME mapping
  // would only show that any applyIngest clears the acknowledgement — it would
  // not show that the question is recomputed against the new columns.
  const { ctx, elements } = buildContext();
  ingest(
    ctx,
    `Name,Alias,CPU Count,Memory (GB),AWS Region
web-01,alpha,4,16,us-east-1
web-01,beta,4,16,us-west-2
db-09,alpha,8,32,us-east-1`,
  );
  check(
    "the duplicate is found under the mapped name column",
    /web-01/.test(panel(elements).innerHTML),
    panel(elements).innerHTML,
  );
  ctx.keepDuplicateVmNames();
  check(
    "the question is put away",
    panel(elements).classes.has("hidden"),
    panel(elements).innerHTML,
  );

  const last = ctx.window._lastIngest;
  const remapped = Object.fromEntries(
    Object.entries(last.mapping).filter(
      ([, canonical]) => canonical !== "VM Name",
    ),
  );
  remapped["Alias"] = "VM Name";
  ctx.applyIngest(last.headers, last.rows, remapped, last.units);

  const html = panel(elements).innerHTML;
  check(
    "re-mapping the VM name asks again, because the rows that repeat have changed",
    /used more than once/.test(html),
    html,
  );
  check(
    "and it asks about the NEW duplicate, not a replay of the answered one",
    /alpha/.test(html) && !/web-01/.test(html),
    html,
  );
}

console.log("[two columns with the same name do not become one]");
{
  // Rows are built by header name, so a repeated header used to overwrite the
  // first column's value with the second's, for every row, silently — and the
  // mapping panel then offered two entries that were secretly the same column.
  // Here the two "Memory" columns hold DIFFERENT numbers on purpose: if they
  // collapse, one of them is simply gone and no one is told.
  const { ctx } = buildContext();
  ingest(
    ctx,
    `VM Name,CPU Count,Memory,Memory,AWS Region
web-01,4,16,999,us-east-1`,
  );
  const row = rows(ctx)[0] || {};
  check(
    "the first column's values survive the second (and still map to the canonical)",
    row["Memory (GB)"] === "16",
    JSON.stringify(row),
  );
  check(
    "and the repeat is kept under a name of its own, rather than discarded",
    row["Memory (2)"] === "999",
    JSON.stringify(row),
  );
}

console.log("[a long list of bad rows is summarised, not dumped]");
{
  const { ctx, elements } = buildContext();
  const many = Array.from({ length: 20 }, (_, i) => `vm-${i},0,16,us-east-1`);
  ingest(ctx, ["VM Name,CPU Count,Memory (GB),AWS Region", ...many].join("\n"));
  const html = panel(elements).innerHTML;
  check(
    "all 20 are counted but only the first few listed",
    /20 rows \(2, 3, 4, 5, 6, 7, 8, 9 and 12 more\)/.test(html),
    html,
  );
}

console.log(
  "[unrecognized rule values are named — a lost constraint, not a gate]",
);
{
  const { ctx, elements } = buildContext();
  // Row 2 is clean. Row 3 has a Workload typo, row 4 an ENV typo, row 5 an
  // unknown Compliance, row 7 a multi-value Compliance cell (comma-separated,
  // like Exclude/Include Only — see rule-engine.js) where only ONE of the two
  // tokens is unrecognized. Row 6's OS is a real Linux distro string, which
  // must NOT be flagged (non-Windows/Mac is the Linux default the engine
  // expects).
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,ENV,OS,Workload,Compliance
ok,4,16,us-east-1,Production,Linux,Web Server,PCI
wl,4,16,us-east-1,Production,Windows,WebServer,
env,4,16,us-east-1,Prd,Linux,Database,
comp,4,16,us-east-1,Dev,Linux,Cache,SOX
distro,4,16,us-east-1,Test,Ubuntu Linux (64-bit),General,
multi,4,16,us-east-1,Dev,Linux,General,"Confidential Computing, Made-Up Framework"`,
  );
  const html = panel(elements).innerHTML;
  check(
    "an unrecognized Workload is named with its value and row",
    /Workload &quot;WebServer&quot; not recognized[^<]*1 row \(3\)/.test(html),
    html,
  );
  check(
    "an unrecognized ENV is named",
    /ENV &quot;Prd&quot; not recognized[^<]*1 row \(4\)/.test(html),
    html,
  );
  check(
    "an unrecognized Compliance is named",
    /Compliance &quot;SOX&quot; not recognized[^<]*1 row \(5\)/.test(html),
    html,
  );
  check(
    "a multi-value Compliance cell flags only its unrecognized token, by itself, not the whole cell",
    /Compliance &quot;Made-Up Framework&quot; not recognized[^<]*1 row \(7\)/.test(
      html,
    ) && !/Confidential Computing, Made-Up Framework&quot;/.test(html),
    html,
  );
  check(
    "a recognized value is never flagged",
    !/Web Server&quot; not recognized/.test(html) &&
      !/&quot;Production&quot; not recognized/.test(html) &&
      !/&quot;PCI&quot; not recognized/.test(html) &&
      !/&quot;Confidential Computing&quot; not recognized/.test(html),
    html,
  );
  check(
    "a blank rule cell is the default, not an error",
    !/&quot;&quot; not recognized/.test(html),
    html,
  );
  check(
    "an OS distro string is NOT flagged (non-Windows/Mac is the Linux default)",
    !/OS &quot;/.test(html) && !/no OS rule/.test(html),
    html,
  );
  check("the file still loads — a report, not a gate", rows(ctx).length === 6);
}

console.log(
  "[the ENV synonym column is honoured, and distinct typos are listed apart]",
);
{
  const { ctx, elements } = buildContext();
  // The column is the "Environment" synonym, not "ENV". Two rows share one typo,
  // a third has a different one, and the first is a recognized value.
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,Environment
a,4,16,us-east-1,Prod
b,4,16,us-east-1,UAT
c,4,16,us-east-1,UAT
d,4,16,us-east-1,Sandbox`,
  );
  const html = panel(elements).innerHTML;
  check(
    "the repeated typo names both its rows (via the Environment synonym)",
    /ENV &quot;UAT&quot; not recognized[^<]*2 rows \(3, 4\)/.test(html),
    html,
  );
  check(
    "a different typo is a separate line",
    /ENV &quot;Sandbox&quot; not recognized[^<]*1 row \(5\)/.test(html),
    html,
  );
  check(
    "a recognized ENV (Prod) is not flagged",
    !/&quot;Prod&quot; not recognized/.test(html),
    html,
  );
}

console.log("[both ENV synonym columns are scanned when a file carries both]");
{
  const { ctx, elements } = buildContext();
  // A file with BOTH ENV and Environment columns: a typo in EITHER is a lost
  // constraint, so scanning only the first would miss the second. Row 2's typo
  // is in ENV, row 3's in Environment, and row 4 carries the SAME typo in both
  // columns — which must be named once, not twice.
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,ENV,Environment
a,4,16,us-east-1,Prd,Production
b,4,16,us-east-1,Production,Staaging
c,4,16,us-east-1,Zzz,Zzz`,
  );
  const html = panel(elements).innerHTML;
  check(
    "a typo in the first ENV column is named",
    /ENV &quot;Prd&quot; not recognized[^<]*1 row \(2\)/.test(html),
    html,
  );
  check(
    "a typo in the second (Environment) column is named",
    /ENV &quot;Staaging&quot; not recognized[^<]*1 row \(3\)/.test(html),
    html,
  );
  check(
    "the same typo in both columns of one row is named once, not twice",
    /ENV &quot;Zzz&quot; not recognized[^<]*1 row \(4\)/.test(html),
    html,
  );
}

console.log(
  "[OS is never scanned for unrecognized values — every non-Windows/Mac OS is the Linux default]",
);
{
  const { ctx, elements } = buildContext();
  // A wholly unknown OS string — neither Windows, Mac, nor a recognisable Linux
  // distro — must STILL raise no warning. The engine treats everything but
  // windows/macos as the Linux default, so an "unrecognized" OS is no lost
  // constraint, and flagging it would fire on nearly every real inventory.
  // RuleEngine.RECOGNIZED.os exists, but the hygiene scan deliberately omits OS;
  // this pins that omission so a future edit cannot quietly wire OS in.
  ingest(
    ctx,
    `VM Name,CPU Count,Memory (GB),AWS Region,OS
a,4,16,us-east-1,TempleOS
b,4,16,us-east-1,Solaris`,
  );
  const html = panel(elements).innerHTML;
  check(
    "even a wholly unknown OS raises no unrecognized-value warning",
    !/OS &quot;/.test(html) && !/no OS rule/.test(html),
    html,
  );
}

// process.exitCode, not process.exit(): exit() can truncate buffered stdout
// when it is a pipe (the CI case), dropping the FAIL: lines the run just wrote.
process.exitCode = state.failures ? 1 : 0;
