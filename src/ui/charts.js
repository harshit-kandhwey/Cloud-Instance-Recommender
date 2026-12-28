// Results charts. No charting library by policy (dependency-free, no CDN); CSP
// would permit a vendored one. Rendered into #resultsChartsSection by
// renderResultsCharts(); tolerates a missing placeholder (no charts, no throw).
// Colours are theme tokens chosen per theme against its surface (styles/theme.css);
// mark colours never double as label colours.

// ─── Match rate ───────────────────────────────────────────────────────────────
// Shared by the meter and the headline so the printed % never disagrees between
// the two (CodeRabbit: 1/1000 matched showed 0% in one place, 1% in the other).
// Clamped so the % never contradicts the counts: no 100% with an unmatched row,
// no 0% with a matched one.
function _matchRatePct(matched, total) {
  if (!total) return 0;
  let pct = Math.round((matched / total) * 100);
  if (pct === 100 && matched < total) pct = 99;
  if (pct === 0 && matched > 0) pct = 1;
  return pct;
}

// One ratio of a whole → a meter, not a two-slice donut (a length reads a ratio
// exactly; two pie angles do not). Number stated in text beside the bar.
function _matchRateMeter(results) {
  const instanceCols = getInstanceColumns(results);
  if (!instanceCols.length) return "";

  const total = results.length;
  const unmatched = results.filter((row) =>
    rowIsAllNoMatch(row, instanceCols),
  ).length;
  const matched = total - unmatched;
  const pct = _matchRatePct(matched, total);

  return `
    <figure class="inl-60a0e059">
      <figcaption class="inl-1701c555">Match rate</figcaption>
      <div class="inl-7e30d285">
        <div class="inl-bcfb6f24" role="img" aria-label="${matched} of ${total} rows matched an instance, ${pct} percent"
            >
          <div${dataStyleAttr({ width: `${pct}%`, height: "100%", background: "var(--good-strong)", "border-radius": "5px" })}></div>
        </div>
        <span class="inl-d38962e9">${pct}%</span>
      </div>
      <p class="inl-4de65731">
        <span class="inl-16bd8c6c">✓</span> ${matched} matched${
          unmatched > 0
            ? ` · <span class="inl-f584079b">✗</span> ${unmatched} no match`
            : ""
        } · ${total} rows
      </p>
    </figure>`;
}

// ─── Family distribution ────────────────────────────────────────────────────
// Count of recommendations per family category ("General purpose", …), read from
// the provider-assigned family field carried on the row since 3.8.5 (Azure's
// family is not derivable from the instance name). Horizontal bar per category,
// one hue — identity is the axis label, no legend. Per provider: category labels
// differ across clouds (AWS "GPU instance" vs Azure "GPU" vs GCP "Accelerator
// optimized") and must not be merged. Category count is small (~6–9) by design,
// so nothing folds into an "Other".
function _familyDistribution(results) {
  // Providers that carry a family column, in first-seen order.
  const keys = Object.keys(results[0]);
  const providers = [];
  for (const k of keys) {
    const m = k.match(/^(.*) (?:Optimized|Like-to-Like) Family$/);
    if (m && !providers.includes(m[1])) providers.push(m[1]);
  }
  if (!providers.length) return "";

  const blocks = providers
    .map((provider) => {
      // Prefer the optimized recommendation (what you'd deploy) over like-for-like.
      const kind = keys.includes(`${provider} Optimized Family`)
        ? "Optimized"
        : "Like-to-Like";
      const instanceCol = `${provider} ${kind} Instance`;
      const familyCol = `${provider} ${kind} Family`;

      // Tally families only over matched rows: a no-match row's "N/A"/"Error"
      // placeholder would invent a category. The !family check guards an empty
      // family name in the data, not a second no-match test.
      const counts = new Map();
      let matched = 0;
      for (const row of results) {
        // A database class is no machine family.
        if (!machineCount(row) || isNoMatchValue(row[instanceCol])) continue;
        const family = row[familyCol];
        if (!family) continue;
        counts.set(family, (counts.get(family) || 0) + 1);
        matched++;
      }
      if (!matched) return "";

      const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const max = ordered[0][1];
      const rows = ordered
        .map(([family, n]) => {
          const pct = Math.round((n / max) * 100);
          const label = escapeHtml(family);
          return `
        <div class="inl-98ea3165" role="listitem">
          <span class="inl-020325ee" title="${label}">${label}</span>
          <span class="inl-f9523076">
            <span${dataStyleAttr({ display: "block", width: `${pct}%`, height: "100%", background: "var(--chart-bar)", "border-radius": "4px" })}></span>
          </span>
          <span class="inl-621e9189">${n}</span>
        </div>`;
        })
        .join("");

      const heading =
        providers.length > 1
          ? `<div class="inl-0aac8bf0">${escapeHtml(provider)}<span class="inl-f5628769"> · ${kind.toLowerCase()}</span></div>`
          : `<p class="inl-61a663d1">${matched} matched, by ${kind.toLowerCase()} recommendation</p>`;

      return `${heading}<div role="list">${rows}</div>`;
    })
    .filter(Boolean)
    .join("");

  if (!blocks) return "";

  return `
    <figure class="inl-161b6503">
      <figcaption class="inl-1701c555">Recommended families</figcaption>
      ${blocks}
    </figure>`;
}

// ─── vCPU / RAM before → after ──────────────────────────────────────────────
// Baseline vs optimized footprint per provider. Two charts, not one dual-axis:
// vCPU and GiB are different units/scales. Before = de-emphasis gray, after =
// emphasis hue (direction read without a legend); bars direct-labelled, one scale
// per chart (max endpoint across providers). Never summed across providers — the
// same VM appears once per provider, so a total would double/triple-count it.
function _beforeAfter(results) {
  const savings =
    typeof computeSizingSavings === "function"
      ? computeSizingSavings(results)
      : [];
  if (!savings.length) return "";

  const measures = [
    {
      caption: "vCPU: before → after",
      before: "beforeVcpus",
      after: "afterVcpus",
      unit: "vCPU",
    },
    {
      caption: "Memory: before → after",
      before: "beforeMemory",
      after: "afterMemory",
      unit: "GiB",
    },
  ];

  const charts = measures
    .map(({ caption, before, after, unit }) => {
      // Skip a measure that didn't move on any provider (all bars equal).
      if (savings.every((s) => s[before] === s[after])) return "";

      const scale = Math.max(
        1,
        ...savings.map((s) => Math.max(s[before], s[after])),
      );

      const providerBlocks = savings
        .map((s) => {
          const bar = (label, value, color) => {
            const pct = Math.round((value / scale) * 100);
            return `
        <div class="inl-21957246">
          <span class="inl-926de76e">${label}</span>
          <span class="inl-f9523076">
            <span${dataStyleAttr({ display: "block", width: `${pct}%`, height: "100%", background: color, "border-radius": "4px" })}></span>
          </span>
          <span class="inl-22e75d37">${value}</span>
        </div>`;
          };

          const heading =
            savings.length > 1
              ? `<div class="inl-592c35f1">${escapeHtml(s.provider)}</div>`
              : "";

          return `${heading}
        ${bar("Before", s[before], "var(--chart-context)")}
        ${bar("After", s[after], "var(--chart-bar)")}`;
        })
        .join("");

      // Accessible summary so direction of change is never colour-alone.
      const summary = savings
        .map(
          (s) =>
            `${s.provider}: ${s[before]} → ${s[after]} ${unit} vs ${s.baseline}`,
        )
        .join("; ");

      return `
      <figure class="inl-161b6503" role="img" aria-label="${escapeHtml(caption)}. ${escapeHtml(summary)}">
        <figcaption class="inl-0b13cea0">${caption}</figcaption>
        ${providerBlocks}
      </figure>`;
    })
    .filter(Boolean)
    .join("");

  return charts;
}

// ─── Entry point ──────────────────────────────────────────────────────────────
// Returns false when the page has no placeholder — distinguishes "nothing to
// draw" from "nowhere to draw it".
function renderResultsCharts(results) {
  const el = document.getElementById("resultsChartsSection");
  if (!el) return false;

  if (!results || !results.length) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return true;
  }

  const charts = [
    _matchRateMeter(results),
    _familyDistribution(results),
    _beforeAfter(results),
  ]
    .filter(Boolean)
    .join("");
  if (!charts) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return true;
  }

  el.innerHTML = `
    <div class="inl-28b46c42">
      ${charts}
    </div>`;
  el.classList.remove("hidden");
  return true;
}
window.renderResultsCharts = renderResultsCharts;

// ─── Executive print report ─────────────────────────────────────────────────
// One-page print/PDF summary built from the SAME primitives as the on-screen
// charts, so printed figures can't disagree with them. Stat tiles (verdict as a
// single number) + the three charts. Hidden in-page (downloads.js wires the
// button; style.css shows it only on print and forces light tokens). Kept beside
// the chart builders it reuses to avoid cross-file load-order coupling.

// Headline: what the run assessed and what optimizing bought, as stat tiles + a
// per-provider right-sizing line, from the shared primitives.
function _reportHeadline(results) {
  const instanceCols =
    typeof getInstanceColumns === "function" ? getInstanceColumns(results) : [];
  const total = results.length;
  const unmatched = instanceCols.length
    ? results.filter((row) => rowIsAllNoMatch(row, instanceCols)).length
    : 0;
  const matched = total - unmatched;
  const pct = _matchRatePct(matched, total);

  const keys = Object.keys(results[0] || {});
  const appCount = keys.includes("App Name")
    ? new Set(
        results.map((r) => String(r["App Name"] || "").trim()).filter(Boolean),
      ).size
    : 0;

  const tile = (label, value, accent) => `
      <div class="inl-c6716b80">
        <div${dataStyleAttr({ "font-size": "22px", "font-weight": "800", "line-height": "1.1", color: accent || "var(--text)" })}>${value}</div>
        <div class="inl-1283cbed">${label}</div>
      </div>`;

  const tiles = [
    tile("VMs assessed", total.toLocaleString()),
    tile(
      "Matched",
      `${matched.toLocaleString()} <span class="inl-e378797d">(${pct}%)</span>`,
      "var(--good-strong)",
    ),
    unmatched > 0
      ? tile("No match", unmatched.toLocaleString(), "var(--red-strong)")
      : "",
    appCount > 0 ? tile("Applications", appCount.toLocaleString()) : "",
  ]
    .filter(Boolean)
    .join("");

  // Per-provider right-sizing, worded as the stats bar does: positive delta =
  // reduction ("−"), negative = increase ("+").
  const savings =
    typeof computeSizingSavings === "function"
      ? computeSizingSavings(results)
      : [];
  const savingsLines = savings
    .map((s) => {
      const parts = [];
      if (s.vcpus !== 0)
        parts.push(`${s.vcpus > 0 ? "−" : "+"}${Math.abs(s.vcpus)} vCPU`);
      if (s.memory !== 0)
        parts.push(`${s.memory > 0 ? "−" : "+"}${Math.abs(s.memory)} GB`);
      if (!parts.length) return "";
      const win = s.vcpus >= 0 && s.memory >= 0;
      const color = win ? "var(--good-strong)" : "var(--amber-strong)";
      return `
        <div class="inl-cc77be06">
          <strong class="inl-e0b98047">${escapeHtml(s.provider)}</strong>
          <span${dataStyleAttr({ color: color, "font-weight": "700" })}> ${parts.join(" · ")}</span>
          <span class="inl-a2aae0fb"> vs ${escapeHtml(s.baseline)}</span>
        </div>`;
    })
    .filter(Boolean)
    .join("");

  const savingsBlock = savingsLines
    ? `<figure class="inl-161b6503">
        <figcaption class="inl-87ca09c7">Right-sizing</figcaption>
        ${savingsLines}
      </figure>`
    : "";

  // Relative-only price comparison (the no-pricing rule, narrowed 2026-09-14 —
  // see CANONICAL-SOURCES.md). `results` is the live in-page array here (this
  // report is never sent through postMessage/localStorage), so the array
  // property is read directly rather than a copied plain field.
  const priceScope = hasServiceRows(results) ? ", compute rows only" : "";
  const priceLines = Object.entries(results.priceSavings || {})
    .map(
      ([provider, s]) => `
        <div class="inl-cc77be06">
          <strong class="inl-e0b98047">${escapeHtml(provider)}</strong>
          <span class="inl-758a8873"> ${s.pct === 0 ? "same" : (s.pct > 0 ? "−" : "+") + Math.abs(s.pct) + "%"}</span>
          <span class="inl-a2aae0fb"> ranked cost, Optimized vs Like-to-Like (${s.rows} row${s.rows === 1 ? "" : "s"}${priceScope})</span>
        </div>`,
    )
    .join("");
  const priceBlock = priceLines
    ? `<figure class="inl-161b6503">
        <figcaption class="inl-87ca09c7">Relative cost</figcaption>
        ${priceLines}
        <p class="inl-ef3d4d96">Relative ranking only, not a quote — use your provider's pricing calculator for actual cost.</p>
      </figure>`
    : "";

  return `
    <div class="inl-760171c6">${tiles}</div>
    ${savingsBlock}
    ${priceBlock}`;
}

// The run's own settings and data dates; "" for results that did not record them.
function _reportRunDetails(runInfo) {
  if (!runInfo || !runInfo.length) return "";
  const lines = runInfo
    .map(
      ([item, value]) => `
        <div class="inl-cc77be06">
          <strong class="inl-e0b98047">${escapeHtml(item)}</strong>
          <span class="inl-a2aae0fb"> ${escapeHtml(value)}</span>
        </div>`,
    )
    .join("");
  return `<figure class="inl-161b6503">
        <figcaption class="inl-87ca09c7">About this run</figcaption>
        ${lines}
      </figure>`;
}

// Full report: header, headline, three charts. "" for an empty result set.
function buildExecutiveReport(results) {
  if (!results || !results.length) return "";

  const dates = [
    ...Providers.ids().map((id) => Providers.data(id, "DATA_DATE")),
  ]
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i);
  const prices = priceDateLabel();
  const asOf = dates.length
    ? ` · Data as of ${escapeHtml(dates.join(" / "))}${prices ? ` · prices as of ${escapeHtml(prices)}` : ""}`
    : "";
  const generated = new Date().toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const charts = [
    _matchRateMeter(results),
    _familyDistribution(results),
    _beforeAfter(results),
  ]
    .filter(Boolean)
    .join("");

  return `
    <section class="inl-b6dc36cb">
      <header class="inl-683c6083">
        <h1 class="inl-7472b8d4">Executive summary</h1>
        <p class="inl-6640434a">Cloud instance recommendations</p>
        <p class="inl-dce6870b">Generated ${escapeHtml(generated)}${asOf}</p>
      </header>
      ${ranWithoutSavedPolicy(results) ? `<p class="inl-87ca09c7">${escapeHtml(POLICY_NOT_USED_TEXT)}</p>` : ""}
      ${_reportHeadline(results)}
      ${charts}
      ${_reportRunDetails(results.runInfo)}
    </section>`;
}

// Populates the hidden report container. Like renderResultsCharts, returns false
// when the page has no placeholder.
function renderExecutiveReport(results) {
  const el = document.getElementById("executiveReportSection");
  if (!el) return false;
  el.innerHTML = results && results.length ? buildExecutiveReport(results) : "";
  return true;
}
window.buildExecutiveReport = buildExecutiveReport;
window.renderExecutiveReport = renderExecutiveReport;
