// Results charts: hand-built, no library (the project's choice, not a CSP
// restriction), theme tokens only, and honest about what they show.
const fs = require("fs");
const path = require("path");
const { REPO, buildContext, makeChecker } = require("../harness");

const { check, state } = makeChecker();

const matched = (name) => ({
  "VM Name": name,
  "CPU Count": "4",
  "Memory (GB)": "16",
  "AWS Like-to-Like Instance": "m5.xlarge",
  "AWS Optimized Instance": "t3.large",
});
const noMatch = (name) => ({
  "VM Name": name,
  "CPU Count": "999",
  "Memory (GB)": "9999",
  "AWS Like-to-Like Instance": "No Match",
  "AWS Optimized Instance": "No Match",
});

const panel = (elements) => elements.resultsChartsSection;

console.log("[the match rate is drawn, and stated]");
{
  // 3 of 4 matched = 75%.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    matched("a"),
    matched("b"),
    matched("c"),
    noMatch("d"),
  ]);
  const html = panel(elements).innerHTML;

  check("the panel is shown", !panel(elements).classes.has("hidden"));
  check("the rate is stated as a number", html.includes("75%"), html);
  check(
    "it is drawn as a donut of two arcs, coloured by token",
    (html.match(/<circle [^>]*var\(--(?:good|red)-strong\)/g) || []).length ===
      2,
    html.match(/<circle [^>]*>/g)?.join(" ") || "(no arcs)",
  );
  check(
    "the legend gives label, count and share, and the hole the total",
    /Matched <b>3<\/b>[^>]*>75%/.test(html) &&
      /No match <b>1<\/b>[^>]*>25%/.test(html) &&
      />4<\/text>/.test(html),
    html.match(/<figcaption class="pf-legend[\s\S]*?<\/figcaption>/)?.[0],
  );
  check(
    "and it carries a text alternative, not colour alone",
    /aria-label="3 of 4 rows matched an instance, 75 percent"/.test(html),
    html.match(/aria-label="[^"]*"/)?.[0],
  );
}

console.log("[a rounded rate never contradicts the counts]");
{
  // 199 of 200 = 99.5%, which rounds to 100 — but a row did NOT match. "100%"
  // beside "1 no match" would contradict the counts, so the rate is held at 99.
  const many = [];
  for (let i = 0; i < 199; i++) many.push(matched(`ok-${i}`));
  many.push(noMatch("bad"));
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts(many);
  const html = panel(elements).innerHTML;
  // The first DISPLAYED share is the Matched slice's.
  const shownPct = (h) => h.match(/>(\d+)%</)?.[1];
  check(
    "99.5% is not rounded up to a perfect 100 while a row is unmatched",
    shownPct(html) === "99",
    `shows ${shownPct(html)}%`,
  );

  // The mirror case: 1 of 300 matched rounds to 0%, which would read as "nothing
  // matched" when something did.
  const few = [matched("only-one")];
  for (let i = 0; i < 299; i++) few.push(noMatch(`bad-${i}`));
  const b = buildContext();
  b.ctx.renderResultsCharts(few);
  const lowHtml = b.elements.resultsChartsSection.innerHTML;
  check(
    "nor down to 0 while a row matched",
    lowHtml.match(/>(\d+)%</)?.[1] === "1",
    `shows ${lowHtml.match(/>(\d+)%</)?.[1]}%`,
  );

  // Found by CodeRabbit: the meter clamped its rounding, but the executive
  // report's headline used a separate, unclamped Math.round — the same
  // dataset could show 0% in one place and 1% in the other. Both real entry
  // points, same data, must agree.
  const meterPct = lowHtml.match(/>(\d+)%</)?.[1];
  const reportHtml = b.ctx.buildExecutiveReport(few);
  const reportPct = reportHtml.match(/(\d+)%/)?.[1];
  check(
    "the executive report headline agrees with the meter's percentage",
    reportPct === meterPct,
    `meter ${meterPct}% vs report ${reportPct}%`,
  );
}

console.log("[a clean sweep says 100%, with no phantom no-match]");
{
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([matched("a"), matched("b")]);
  const html = panel(elements).innerHTML;
  const shownPct = (h) => h.match(/>(\d+)%</)?.[1];
  check("100% when every row matched", shownPct(html) === "100", html);
  check("and no 'No match' slice at all", !html.includes("No match <b>"), html);
}

// A row landing on a given family, per provider. Optimized and Like-to-Like are
// given DIFFERENT families on purpose, so a test can tell which one the chart
// counted — the chart should prefer the optimized recommendation.
/** @param {string} name @param {{ awsOpt?: string, awsL2l?: string, azOpt?: string }} [families] */
const famRow = (name, { awsOpt, awsL2l, azOpt } = {}) => {
  const row = { "VM Name": name };
  if (awsOpt || awsL2l) {
    row["AWS Like-to-Like Instance"] = "m5.xlarge";
    row["AWS Like-to-Like Family"] = awsL2l || "General purpose";
    row["AWS Optimized Instance"] = "t3.large";
    row["AWS Optimized Family"] = awsOpt || "General purpose";
  }
  if (azOpt) {
    row["AZURE Optimized Instance"] = "d2sv5";
    row["AZURE Optimized Family"] = azOpt;
  }
  return row;
};
// A no-match AWS row, exactly as the factory writes one: the instance cell is a
// real sentinel ("Missing data") and the family cell its "N/A" placeholder. The
// chart must recognise it by the instance cell — if it instead trusted the
// family string, counting "N/A" as a family would slip through the day the
// placeholder text changes.
const famNoMatch = (name) => ({
  "VM Name": name,
  "AWS Like-to-Like Instance": "Missing data",
  "AWS Like-to-Like Family": "N/A",
  "AWS Optimized Instance": "Missing data",
  "AWS Optimized Family": "N/A",
});

console.log("[family distribution counts the families it landed on]");
{
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    famRow("a", { awsOpt: "General purpose" }),
    famRow("b", { awsOpt: "General purpose" }),
    famRow("c", { awsOpt: "Compute optimized" }),
    famNoMatch("d"), // must not become a phantom "N/A" bar
  ]);
  const html = panel(elements).innerHTML;

  check("the section is titled", html.includes("Recommended families"), html);
  check(
    "each landed-on family is named",
    html.includes("General purpose") && html.includes("Compute optimized"),
    html,
  );
  // Two on General purpose, one on Compute optimized, counted honestly.
  check(
    "General purpose carries its count of 2 and its share",
    /General purpose <b>2<\/b>[^>]*>67%/.test(html),
    html.match(/General purpose <b>[\s\S]{0,60}/)?.[0],
  );
  check(
    "a no-match row does not invent an N/A family",
    !/N\/A <b>/.test(html),
    html,
  );
  check(
    "the single-provider heading counts only matched rows",
    html.includes("3 matched"),
    html.match(/\d+ matched[^<]*/)?.[0],
  );
  // Most-common first: General purpose (2) must appear before Compute
  // optimized (1) in document order.
  check(
    "families are ordered most-common first",
    html.indexOf("General purpose") < html.indexOf("Compute optimized"),
  );
}

console.log("[it charts the optimized recommendation, not the like-for-like]");
{
  // Optimized landed on Compute optimized; like-for-like on Memory optimized.
  // The chart describes what you would deploy — the optimized set — so Memory
  // optimized must not appear at all.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    famRow("a", { awsOpt: "Compute optimized", awsL2l: "Memory optimized" }),
  ]);
  const html = panel(elements).innerHTML;
  check("the optimized family is shown", html.includes("Compute optimized"));
  check(
    "and the like-for-like family is not",
    !html.includes("Memory optimized"),
    html,
  );
  check("the heading names the optimized basis", html.includes("optimized"));
}

console.log("[a like-for-like-only run falls back to that family]");
{
  // No Optimized Family column exists, so the chart must read the like-to-like
  // family rather than showing nothing.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    {
      "VM Name": "a",
      "AWS Like-to-Like Instance": "m5.xlarge",
      "AWS Like-to-Like Family": "Storage optimized",
    },
  ]);
  const html = panel(elements).innerHTML;
  check(
    "the like-for-like family is charted",
    html.includes("Storage optimized"),
  );
  check(
    "and the heading says like-to-like",
    /like-to-like/i.test(html),
    html.match(/\d+ matched[^<]*/)?.[0],
  );
}

console.log("[each provider gets its own block, labels never merged]");
{
  // The category LABELS differ across clouds and must not be pooled: keep one
  // block per provider, each naming its provider.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    famRow("a", { awsOpt: "General purpose", azOpt: "General purpose" }),
    famRow("b", { awsOpt: "Compute optimized", azOpt: "General purpose" }),
  ]);
  const html = panel(elements).innerHTML;
  check("AWS is named as its own block", html.includes("AWS"), html);
  check("AZURE is named as its own block", html.includes("AZURE"), html);
}

console.log("[more families than colours fold into one counted slice]");
{
  const { ctx, elements } = buildContext();
  const names = ["__proto__", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  ctx.renderResultsCharts(names.map((n) => famRow(n, { awsOpt: n })));
  const html = panel(elements).innerHTML;
  check("the tail is one slice", /3 other families <b>3<\/b>/.test(html), html);
  check("an inherited name keeps its slice", /__proto__ <b>1<\/b>/.test(html));
  const strokes = [
    ...html.matchAll(/<circle [^>]*?stroke&quot;:&quot;(.*?)&quot;\}/g),
  ]
    .slice(1) // the match-rate arc
    .map((m) => m[1]);
  check(
    "eight slices, no colour used twice",
    strokes.length === 8 && new Set(strokes).size === 8,
    strokes.join(" | "),
  );
}

console.log("[family names are escaped, never injected]");
{
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    famRow("a", { awsOpt: "<img src=x onerror=alert(1)>" }),
  ]);
  const html = panel(elements).innerHTML;
  check(
    "an angle bracket in a family name is escaped",
    html.includes("&lt;img") && !html.includes("<img src=x"),
    html.match(/&lt;img[^"]*|<img src=x[^>]*/)?.[0],
  );
}

// A row with a like-for-like baseline and an optimized recommendation, so
// computeSizingSavings has a before and an after to compare.
const baRow = (name, { l2lCpu, l2lMem, optCpu, optMem, p = "AWS" }) => ({
  "VM Name": name,
  [`${p} Like-to-Like Instance`]: "m5.xlarge",
  [`${p} Like-to-Like vCPUs`]: l2lCpu,
  [`${p} Like-to-Like Memory (GiB)`]: l2lMem,
  [`${p} Optimized Instance`]: "t3.large",
  [`${p} Optimized vCPUs`]: optCpu,
  [`${p} Optimized Memory (GiB)`]: optMem,
});

console.log("[vCPU and RAM are each their own before→after chart]");
{
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    baRow("a", { l2lCpu: 8, l2lMem: 32, optCpu: 4, optMem: 16 }),
  ]);
  const html = panel(elements).innerHTML;

  check(
    "there is a vCPU before→after chart",
    html.includes("vCPU: before → after"),
    html,
  );
  check(
    "there is a separate Memory before→after chart",
    html.includes("Memory: before → after"),
    html,
  );
  // Two charts, never one dual-axis chart: exactly two before→after figures,
  // counted by their captions (the phrase also appears in each aria-label).
  const captions =
    html.match(/<figcaption[^>]*>[^<]*before → after<\/figcaption>/g) || [];
  check(
    "the two measures are two charts, not one shared axis",
    captions.length === 2,
    `${captions.length} chart caption(s)`,
  );
  check(
    "the vCPU endpoints are stated: 8 before, 4 after",
    /8 → 4 vCPU/.test(html),
    html.match(/aria-label="vCPU[^"]*"/)?.[0],
  );
  check(
    "the memory endpoints are stated: 32 before, 16 after",
    /32 → 16 GiB/.test(html),
    html.match(/aria-label="Memory[^"]*"/)?.[0],
  );
  // Direction is carried by the aria-label, never colour alone.
  check(
    "each chart carries a text alternative naming the baseline",
    /aria-label="vCPU[^"]*vs like-for-like"/.test(html),
  );
  // Before and after are visually distinct: the de-emphasis gray vs the hue.
  check(
    "before wears the context gray and after the emphasis hue",
    html.includes("var(--chart-context)") && html.includes("var(--chart-bar)"),
  );
}

console.log("[a before→after endpoint pair reconstructs the reported delta]");
{
  // The chart's endpoints and the stats bar's savings delta come from the same
  // primitive, so they can never disagree: before − after === the delta.
  const { ctx } = buildContext();
  const savings = ctx.computeSizingSavings([
    baRow("a", { l2lCpu: 8, l2lMem: 32, optCpu: 4, optMem: 16 }),
    baRow("b", { l2lCpu: 2, l2lMem: 8, optCpu: 2, optMem: 4 }),
  ]);
  const s = savings[0];
  check(
    "beforeVcpus − afterVcpus equals the vcpus delta",
    s.beforeVcpus - s.afterVcpus === s.vcpus,
    JSON.stringify(s),
  );
  check(
    "beforeMemory − afterMemory equals the memory delta",
    s.beforeMemory - s.afterMemory === s.memory,
    JSON.stringify(s),
  );
}

console.log(
  "[fractional endpoints: independent rounding must not break the invariant]",
);
{
  // 8.05 and 4.04 are chosen so 1-decimal rounding EACH endpoint independently
  // disagrees with rounding their unrounded difference — the exact shape of
  // the bug this pins. Round(8.05)=8.1, round(4.04)=4.0, so the true rounded
  // delta must be 8.1-4.0=4.1, NOT round(8.05-4.04)=round(4.01)=4.0.
  const { ctx } = buildContext();
  const savings = ctx.computeSizingSavings([
    baRow("a", { l2lCpu: 8.05, l2lMem: 8.05, optCpu: 4.04, optMem: 4.04 }),
  ]);
  const s = savings[0];
  check(
    "beforeVcpus − afterVcpus still equals the reported vcpus delta at fractional inputs",
    Math.abs(s.beforeVcpus - s.afterVcpus - s.vcpus) < 1e-9,
    JSON.stringify(s),
  );
  check(
    "beforeMemory − afterMemory still equals the reported memory delta at fractional inputs",
    Math.abs(s.beforeMemory - s.afterMemory - s.memory) < 1e-9,
    JSON.stringify(s),
  );
}

console.log("[an axis that did not move is not drawn as equal bars]");
{
  // vCPU is identical before and after; only memory changed. The vCPU chart
  // would be two equal bars saying nothing, so it is omitted; memory remains.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    baRow("a", { l2lCpu: 4, l2lMem: 32, optCpu: 4, optMem: 16 }),
  ]);
  const html = panel(elements).innerHTML;
  check(
    "the unchanged vCPU axis is omitted",
    !html.includes("vCPU: before → after"),
    html,
  );
  check(
    "the changed memory axis is still drawn",
    html.includes("Memory: before → after"),
  );
}

console.log("[an optimized-only run compares against the current size]");
{
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    {
      "VM Name": "a",
      "CPU Count": "8",
      "Memory (GB)": "32",
      "AWS Optimized Instance": "m5.large",
      "AWS Optimized vCPUs": 4,
      "AWS Optimized Memory (GiB)": 16,
    },
  ]);
  const html = panel(elements).innerHTML;
  check(
    "the baseline is named as the current size, not like-for-like",
    /vs current size/.test(html) && !/vs like-for-like/.test(html),
    html.match(/aria-label="vCPU[^"]*"/)?.[0],
  );
}

console.log("[upsizing is charted as plainly as downsizing]");
{
  // Optimized is LARGER than the baseline (an honest outcome when the current
  // box was undersized). The after bar must simply be the longer one.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    baRow("a", { l2lCpu: 2, l2lMem: 8, optCpu: 4, optMem: 8 }),
  ]);
  const html = panel(elements).innerHTML;
  check(
    "an upsized vCPU is shown going up, not hidden",
    /2 → 4 vCPU/.test(html),
    html.match(/aria-label="vCPU[^"]*"/)?.[0],
  );
}

console.log("[a like-for-like-only run draws no before→after]");
{
  // No optimized columns, so there is no "after" — the charts must simply not
  // appear rather than inventing one.
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([
    {
      "VM Name": "a",
      "AWS Like-to-Like Instance": "m5.large",
      "AWS Like-to-Like vCPUs": 2,
      "AWS Like-to-Like Memory (GiB)": 8,
    },
  ]);
  const html = panel(elements).innerHTML;
  check(
    "no before→after chart is drawn",
    !html.includes("before → after"),
    html,
  );
}

console.log("[the renderer survives a page that has no placeholder]");
{
  // Four pages, one renderer: a page missing the panel must lose the charts, not
  // throw and take the results down with it.
  const { ctx } = buildContext({ missingElements: ["resultsChartsSection"] });
  let threw = null;
  let returned;
  try {
    returned = ctx.renderResultsCharts([matched("a")]);
  } catch (e) {
    threw = e;
  }
  check("it does not throw", threw === null, threw && threw.message);
  check("and reports that there was nowhere to draw", returned === false);
}

console.log("[nothing to draw is drawn as nothing]");
{
  const { ctx, elements } = buildContext();
  ctx.renderResultsCharts([]);
  check(
    "an empty result set hides the panel rather than showing an empty frame",
    panel(elements).classes.has("hidden") && panel(elements).innerHTML === "",
  );
}

console.log("[no library, no literal colours]");
{
  const src = fs.readFileSync(path.join(REPO, "src/ui/charts.js"), "utf8");
  // Staying dependency-free is a policy, so it needs a guard: `script-src 'self'`
  // would happily load a vendored library by injected script (SheetJS already
  // arrives that way), and `connect-src 'none'` only blocks network connections.
  // Nothing stops charts.js reaching for a library except this check.
  check(
    "the module loads no script and fetches nothing",
    !/\bfetch\s*\(|XMLHttpRequest|createElement\(["']script|import\s*\(/.test(
      src,
    ),
    "charts.js reaches outside the page",
  );
  // Colours must come from theme.css tokens for both themes to be deliberate,
  // so the guard matches hex AND rgb()/hsl() literals — either bypasses the
  // tokens just as completely.
  const chartCss = fs.readFileSync(
    path.join(REPO, "styles", "inline-utilities.css"),
    "utf8",
  );
  const literals =
    src.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\([^)]*\)/g) || [];
  check(
    "no literal hex, rgb() or hsl() colours — every mark wears a token",
    literals.length === 0,
    literals.join(", "),
  );
  check(
    "the marks use the chart tokens",
    // Assert the dedicated chart tokens the name actually claims (not only the
    // shared status tokens), so the check tests what it says it does.
    /var\(--chart-bar\)/.test(src + chartCss) &&
      /var\(--chart-context\)/.test(src + chartCss) &&
      /var\(--good-strong\)/.test(src + chartCss) &&
      /var\(--red-strong\)/.test(src),
    "expected --chart-bar, --chart-context, --good-strong and --red-strong",
  );
}

console.log(
  "[the Executive Print Report's Relative cost block (the no-pricing rule, narrowed 2026-09-14)]",
);
{
  const { ctx } = buildContext();
  const rows = [matched("a")];
  /** @type {any} */ (rows).priceSavings = { AWS: { pct: 14, rows: 1 } };
  const html = ctx.buildExecutiveReport(rows);
  check(
    "shows the relative percentage and direction",
    /AWS<\/strong>[\s\S]*?−14%/.test(html),
    html,
  );
  check("carries the not-a-quote disclaimer", /not a quote/.test(html), html);
}
{
  const { ctx } = buildContext();
  const rows = [matched("a")];
  /** @type {any} */ (rows).priceSavings = { AWS: { pct: 0, rows: 1 } };
  const html = ctx.buildExecutiveReport(rows);
  check(
    "an identical result shows 'same', not a fabricated −0%",
    /AWS<\/strong>[\s\S]*?same/.test(html) && !/−0%/.test(html),
    html,
  );
}
{
  const { ctx } = buildContext();
  const rows = [matched("a")]; // no .priceSavings attached
  const html = ctx.buildExecutiveReport(rows);
  check(
    "no Relative cost section when nothing was computed",
    !/Relative cost/.test(html),
    html,
  );
}

console.log("[tiny slices do not overlap]");
{
  const { ctx } = buildContext();
  const html = ctx.pfDoughnut({ big: 10000, b: 1, c: 1, d: 1 }, () => "red");
  const arcs = [
    ...html.matchAll(
      /stroke-dasharray="([\d.]+) ([\d.]+)" stroke-dashoffset="(-?[\d.]+)"/g,
    ),
  ].map((m) => ({ len: +m[1], ring: +m[1] + +m[2], start: -m[3] }));
  check("every slice is drawn", arcs.length === 4, String(arcs.length));
  check(
    "each arc ends before the next begins, and the last within the ring",
    arcs.every(
      (a, i) => a.start + a.len <= (arcs[i + 1]?.start ?? a.ring) + 0.02,
    ),
    JSON.stringify(arcs),
  );
}

// process.exitCode, not process.exit(): exit() can truncate buffered stdout
// when it is a pipe (the CI case), dropping the FAIL: lines the run just wrote.
process.exitCode = state.failures ? 1 : 0;
