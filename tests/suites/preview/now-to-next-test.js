// The now-to-next summary above the results table: it reads the same row values as the
// table, escapes them, and carries no price.
const { buildContext, makeChecker } = require("../harness");

const { check, state } = makeChecker();
const { ctx, elements } = buildContext();
const current = () =>
  (elements.resultsPreviewSection.innerHTML.match(
    /<div class="moves">[\s\S]*?<\/ul><\/div>/,
  ) || [""])[0];
const movesOf = (rows) => {
  ctx.showResultsPreview(rows);
  return current();
};
movesOf.current = current;
const row = (name, extra) => ({
  "VM Name": name,
  "CPU Count": "8",
  "Memory (GB)": "32",
  "AWS Like-to-Like Instance": "m5.2xlarge",
  "AWS Optimized Instance": "m5.xlarge",
  "AWS Optimized vCPUs": 4,
  "AWS Optimized Memory (GiB)": 16,
  ...extra,
});

console.log(
  "[each row reads current size, then the optimized pick and its verdict]",
);
{
  const html = movesOf([
    row("web", { "Current Instance Type": "m4.2xlarge" }),
    row("same", { "AWS Optimized vCPUs": 8, "AWS Optimized Memory (GiB)": 32 }),
    row("grow", { "CPU Count": "2", "Memory (GB)": "8" }),
  ]);
  check(
    "the current instance type is shown",
    html.includes(">m4.2xlarge<"),
    html,
  );
  check(
    "without one, the current size is shown",
    html.includes("8 vCPU · 32 GB"),
    html,
  );
  check(
    "the optimized pick is preferred",
    html.includes("<strong>m5.xlarge</strong>") &&
      !html.includes("m5.2xlarge<"),
    html,
  );
  for (const word of ["Downsized", "Same size", "Upsized"])
    check(`${word} is named`, html.includes(`>${word}</span>`), html);
}

console.log("[a like-for-like run has no verdict]");
{
  const html = movesOf([
    {
      "VM Name": "a",
      "CPU Count": "2",
      "Memory (GB)": "8",
      "AWS Like-to-Like Instance": "t3.large",
    },
  ]);
  check(
    "the like-for-like pick is shown",
    html.includes("<strong>t3.large</strong>"),
    html,
  );
  check("no verdict badge", !html.includes("move-tag"), html);
}

console.log("[names are escaped and the list is capped]");
{
  const many = Array.from({ length: 11 }, (_, i) =>
    row(`vm${i}`, { "Current Instance Type": "<img src=x>" }),
  );
  const html = movesOf(many);
  check(
    "hostile text is escaped",
    !html.includes("<img") && html.includes("&lt;img"),
    html.slice(0, 300),
  );
  check(
    "eight rows are listed",
    (html.match(/<li class="move">/g) || []).length === 8,
    String((html.match(/<li /g) || []).length),
  );
  check(
    "the cap is stated",
    html.includes("first 8 rows of this page"),
    html.slice(0, 200),
  );
}

console.log("[a table filter applies to the summary too]");
{
  movesOf([row("keep-me"), row("drop-me")]);
  ctx.window._previewState.filter = "keep";
  ctx.window._previewState.page = 0;
  ctx.window._previewToggleNoMatch(false);
  const html = movesOf.current();
  check(
    "the filtered-out row is in neither",
    html.includes(">keep-me<") && !html.includes(">drop-me<"),
    html,
  );
}

console.log("[two providers are named]");
{
  const html = movesOf([row("x", { "Azure Like-to-Like Instance": "d4sv5" })]);
  check(
    "each target carries its provider",
    html.includes(">AWS</span>") && html.includes(">Azure</span>"),
    html,
  );
}

console.log("[no price reaches the summary]");
{
  const html = movesOf([row("p", { "AWS Optimized Price": "0.1234" })]);
  check(
    "a price column is never read",
    html.length > 0 && !html.includes("0.1234"),
    html,
  );
}

process.exitCode = state.failures ? 1 : 0;
