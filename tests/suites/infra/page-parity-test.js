// The four tool pages (aws/azure/gcp/multicloud) share one app shell and one set
// of provider-independent src/ modules. Those modules look elements up by id, so a page that
// quietly loses a placeholder does not throw — every shared renderer is written
// to survive its element being absent — it just silently stops offering that
// feature on that page. gcp.html once sat a whole release showing a sample the
// download never produced, for exactly this reason: nothing compared the pages.
//
// This suite compares them. Divergences are allowed, but only DELIBERATE ones:
// each is listed below with its reason, so adding a control to one page and
// forgetting the other three goes red instead of shipping.
const fs = require("fs");
const path = require("path");

const { REPO, stripNonMarkup } = require("../harness");

// The one page-specific module: multicloud.html alone runs its own filter logic.
const MULTICLOUD_ONLY = "src/ui/multicloud-page.js";
const PAGES = ["aws.html", "azure.html", "gcp.html", "multicloud.html"];

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.log(`  FAIL: ${name}${detail ? "\n        " + detail : ""}`);
  }
};

// Raw text matching would accept an id that only appears inside a comment or a
// script string, so ids are required on real elements (see stripNonMarkup).

// raw keeps the <script src> tags the module-order check below reads; html is
// the stripped view everything else matches against.
const raw = Object.fromEntries(
  PAGES.map((p) => [p, fs.readFileSync(path.join(REPO, p), "utf8")]),
);
const html = Object.fromEntries(PAGES.map((p) => [p, stripNonMarkup(raw[p])]));
const short = (p) => p.replace(".html", "");

{
  const seen = stripNonMarkup(
    '<a><!-- <b> --><script>"<!--"</script ><c><style></style\n><!----!><d><!--><e><script src="x"></script><!-- <f>',
  );
  check(
    "the stripper keeps markup and only markup",
    seen === "<a><c><d><e>",
    seen,
  );
  const kept = stripNonMarkup('<!--<a>--><script>"<!--"</script><b>', {
    keepRawText: true,
  });
  check(
    "keeping script text drops comments alone",
    kept === '<script>"<!--"</script><b>',
    kept,
  );
}

// An id is "present" only when it sits on an element tag, not merely in the text.
// The separator must be whitespace, NOT \b: a word boundary also fires at the
// hyphen→i transition inside data-id=, aria-*-id=, and this repo's own
// data-section-id=, so \bid=" would accept a page that carries
// data-section-id="downloadBtnsRow" as if it had the real element. That is the
// false positive this whole helper exists to prevent — it would report a
// placeholder present on a page that never renders it, and the parity check
// would then either pass a genuine divergence or, when the id is in INTENTIONAL,
// stop verifying that divergence at all.
const hasElementId = (page, id) =>
  new RegExp(`<[a-zA-Z][^>]*\\sid=["']${id}["']`, "i").test(html[page]);

// ─── Deliberate divergences ──────────────────────────────────────────────────
// id → the pages that are SUPPOSED to carry it, and why.
const INTENTIONAL = {
  // The AWS Pricing Calculator bulk template is an AWS-only artifact; the
  // consumer (updateDownloadButtons) returns early when the row is absent.
  downloadBtnsRow: ["aws.html"],
  // MinGen is native to one cloud, so a single-provider page has one control
  // and the multi-cloud page has three — one per provider — rather than a
  // cross-provider scale that would have to be translated.
  ruleDefaultMinGen: ["aws.html", "azure.html", "gcp.html"],
  ruleDefaultMinGenAws: ["multicloud.html"],
  ruleDefaultMinGenAzure: ["multicloud.html"],
  ruleDefaultMinGenGcp: ["multicloud.html"],
  // GCP has no comparable physical-core-count field in this feed (checked
  // live 2026-09-04 — no field of any kind), so the toggle would do nothing
  // on a GCP-only page. Present everywhere a real effect is possible.
  sqlPhysicalCoreLicensing: ["aws.html", "azure.html", "multicloud.html"],
  // multicloud.html's "Instance Category (All Providers)" filter already
  // covers workload categories across all three providers; a second control
  // over each provider's own family-name strings, which differ by provider
  // ("GPU instance" vs "GPU"), would let a user filter two providers to nothing.
  restrictInstanceFamilyNames: ["aws.html", "azure.html", "gcp.html"],
  instanceFamilyNameControls: ["aws.html", "azure.html", "gcp.html"],
  familyNameCheckboxes: ["aws.html", "azure.html", "gcp.html"],
  // Compliance's checkboxes (ruleDefaultCompliance*) are NOT listed here:
  // form-controls.js reads them via a prefix querySelectorAll, not individual
  // getElementById calls, so the automatic scan below never sees them at all
  // — see the dedicated "Compliance offers only..." check further down for
  // their real per-page enforcement.
};

// Lookups no tool page carries, each with the reason it is safe. The partial-
// presence scan below skips an id found on ZERO pages, which is exactly how a
// filter whose checkbox no page rendered went unnoticed.
const ABSENT_FROM_ALL_TOOL_PAGES = {
  pfRail: "lives on app-portfolio.html, not a tool page",
  exclude_aws_Graviton: "rendered by the exclude-types builder",
  exclude_azure_ARM: "rendered by the exclude-types builder",
  exclude_gcp_ARM: "rendered by the exclude-types builder",
  manual_0: "rendered by manual-entry.js when the grid opens",
  portfolioEmpty: "lives on app-portfolio.html, not a tool page",
  portfolioContent: "lives on app-portfolio.html, not a tool page",
  dataToast: "created on demand by showToast",
};

// ─── Every shared-module lookup is on every page, or deliberately not ────────
// js/base/ (pre-3.16-tail) split into these 5 directories under src/.
console.log("[shared modules find their elements on every page]");
{
  const baseDirs = [
    path.join(REPO, "src", "core", "engine"),
    path.join(REPO, "src", "core", "rules"),
    path.join(REPO, "src", "features"),
    path.join(REPO, "src", "ui"),
    path.join(REPO, "src", "shared"),
  ];
  const js = baseDirs
    .flatMap((baseDir) =>
      fs
        .readdirSync(baseDir)
        .filter((f) => f.endsWith(".js"))
        .filter(
          (f) => path.join(baseDir, f) !== path.join(REPO, MULTICLOUD_ONLY),
        )
        .map((f) => fs.readFileSync(path.join(baseDir, f), "utf8")),
    )
    .join("\n");

  const lookedUp = [
    ...new Set(
      [...js.matchAll(/getElementById\(\s*["']([A-Za-z][\w-]*)["']\s*\)/g)].map(
        (m) => m[1],
      ),
    ),
  ];
  // Ids the shared JS renders itself never need to exist in the page markup.
  const generated = new Set(
    [...js.matchAll(/id="([A-Za-z][\w-]*)"/g)].map((m) => m[1]),
  );

  check(
    "the scan found the shared lookups (guards against a broken regex)",
    lookedUp.length > 50,
    `only ${lookedUp.length} lookups found — the scan is probably not matching`,
  );

  const unexplained = [];
  for (const id of lookedUp) {
    if (generated.has(id)) continue;
    const present = PAGES.filter((p) => hasElementId(p, id));
    if (present.length === 0 || present.length === PAGES.length) continue;
    const expected = INTENTIONAL[id];
    if (
      expected &&
      expected.slice().sort().join() === present.slice().sort().join()
    ) {
      continue;
    }
    unexplained.push(
      `${id}: on [${present.map(short)}]` +
        (expected
          ? ` but expected [${expected.map(short)}]`
          : " — not in the deliberate list"),
    );
  }
  const nowhere = lookedUp.filter(
    (id) =>
      !generated.has(id) &&
      !ABSENT_FROM_ALL_TOOL_PAGES[id] &&
      PAGES.every((p) => !hasElementId(p, id)),
  );
  check(
    "no shared-module lookup is missing from every tool page (unreachable control)",
    nowhere.length === 0,
    nowhere.join(", "),
  );
  check(
    "every partial-presence id is a documented, deliberate divergence",
    unexplained.length === 0,
    unexplained.join("\n        "),
  );
}

// ─── The shared shell loads the same modules, in the same order ──────────────
// js/base/ (pre-3.16-tail) was one directory; its replacement is provider-
// INDEPENDENT src/ code spread across core/, features/, ui/ and shared/ — so
// "shared shell module" is now "anything under src/ that isn't provider code",
// not a single directory-name substring match.
console.log(
  "[every page loads the same provider-independent src/ modules in the same order]",
);
{
  // Scan a comment-stripped copy: a commented-out <script src="src/…"> is not
  // loaded, but the raw text still contains it, so scanning raw[p] would count it
  // as present and let the module-order check pass on a page that never loads it.
  const noComments = Object.fromEntries(
    PAGES.map((p) => [p, stripNonMarkup(raw[p], { keepRawText: true })]),
  );
  const baseScripts = (p) =>
    [...noComments[p].matchAll(/<script[^>]+src="([^"]+)"/g)]
      .map((m) => m[1])
      .filter(
        (s) =>
          s.startsWith("src/") &&
          !s.includes("/providers/") &&
          s !== MULTICLOUD_ONLY,
      );
  const ref = baseScripts(PAGES[0]);
  const onlyMulticloud = PAGES.filter((p) =>
    noComments[p].includes(MULTICLOUD_ONLY),
  );
  check(
    "the multicloud-only page logic is on multicloud.html alone",
    onlyMulticloud.length === 1 && onlyMulticloud[0] === "multicloud.html",
    `found on: ${onlyMulticloud.join(", ")}`,
  );
  check(
    "the reference page loads a full module set",
    ref.length > 10,
    `only ${ref.length} base scripts on ${PAGES[0]}`,
  );
  PAGES.slice(1).forEach((p) => {
    const got = baseScripts(p);
    check(
      `${short(p)} matches ${short(PAGES[0])}`,
      got.join("|") === ref.join("|"),
      `missing: [${ref.filter((s) => !got.includes(s))}] extra: [${got.filter((s) => !ref.includes(s))}]`,
    );
  });
}

// ─── The shared feature surfaces exist everywhere ────────────────────────────
// Named markers rather than ids, so this also covers buttons wired through data-on-click.
console.log("[every page offers the same shared features]");
{
  const MARKERS = {
    "Excel download (primary)": "downloadResultsXlsxBtn",
    "Excel input template":
      'href="assets/templates/cloud_instance_recommender_template.xlsx"',
    "Custom rules panel": 'id="userRulesPanel"',
    "Sizing policy panel": 'id="sizingPolicyPanel"',
    "Cloud-to-cloud toggle": "cloudToCloudMode",
    "CSV multiselect dropdown": 'id="csvMenu"',
    "Print report": 'data-on-click="printExecutiveReport"',
    "Executive report target": 'id="executiveReportSection"',
    "Results charts": 'id="resultsChartsSection"',
    "App Portfolio": "openAppPortfolioBtn",
    "Scenario comparison": 'id="scenarioCompareSection"',
    "What-if simulation": 'id="simulationSection"',
    "Region validation": 'id="regionValidationSection"',
    "Column mapping panel": 'id="columnMappingSection"',
    "Results preview": 'id="resultsPreviewSection"',
    "Skip link": 'class="skip-link"',
    "Theme toggle": 'data-on-click="toggleTheme"',
    "Sample CSV preview": 'class="sample-csv"',
  };
  // A bare id-shaped marker is routed through hasElementId, not a raw substring:
  // includes() would accept the id sitting in data-section-id= or aria-controls=
  // rather than on a real element tag — the false positive hasElementId exists
  // to prevent. Attribute (id="…", class="…") and call-expression (foo()) markers
  // are already specific enough for includes().
  const isBareId = (s) => /^[A-Za-z][\w-]*$/.test(s);
  Object.entries(MARKERS).forEach(([label, needle]) => {
    const present = (p) =>
      isBareId(needle) ? hasElementId(p, needle) : html[p].includes(needle);
    const missing = PAGES.filter((p) => !present(p));
    check(
      `${label} is on all four pages`,
      missing.length === 0,
      `missing from: ${missing.map(short).join(", ")}`,
    );
  });
}

// ─── MinGen specifically: exactly one native control per cloud ───────────────
// The design that replaced the cross-provider scale. Asserted directly because
// it is the newest divergence and the easiest to half-apply.
console.log("[MinGen is native per cloud on every page]");
{
  // All four ids are counted on every page, so the assertion is "exactly this
  // set and nothing else" rather than "the one I remembered to exclude".
  const MINGEN_IDS = [
    "ruleDefaultMinGen",
    "ruleDefaultMinGenAws",
    "ruleDefaultMinGenAzure",
    "ruleDefaultMinGenGcp",
  ];
  const minGenIdsOn = (p) => MINGEN_IDS.filter((id) => hasElementId(p, id));

  ["aws.html", "azure.html", "gcp.html"].forEach((p) => {
    const found = minGenIdsOn(p);
    check(
      `${short(p)} carries exactly one Min Gen control, the shared one`,
      found.length === 1 && found[0] === "ruleDefaultMinGen",
      `found: [${found.join(", ") || "none"}]`,
    );
  });

  const found = minGenIdsOn("multicloud.html");
  check(
    "multicloud carries exactly the three native controls and no shared one",
    found.length === 3 && !found.includes("ruleDefaultMinGen"),
    `found: [${found.join(", ") || "none"}]`,
  );
}

// ─── Compliance: exactly the checkboxes each page has a real signal for ──────
// These ids are read via a prefix querySelectorAll in form-controls.js, not
// individual getElementById calls, so the automatic scan above never sees
// them at all — this is the only check that verifies their per-page set.
console.log("[Compliance offers only the options with a real per-page signal]");
{
  const COMPLIANCE_IDS = [
    "ruleDefaultComplianceCurrentGen",
    "ruleDefaultComplianceNitro",
    "ruleDefaultComplianceConfidential",
    "ruleDefaultComplianceTrustedLaunch",
  ];
  const complianceIdsOn = (p) =>
    COMPLIANCE_IDS.filter((id) => hasElementId(p, id));
  const EXPECTED = {
    "aws.html": [
      "ruleDefaultComplianceCurrentGen",
      "ruleDefaultComplianceNitro",
      "ruleDefaultComplianceConfidential",
    ],
    "azure.html": [
      "ruleDefaultComplianceCurrentGen",
      "ruleDefaultComplianceConfidential",
      "ruleDefaultComplianceTrustedLaunch",
    ],
    "gcp.html": [
      "ruleDefaultComplianceCurrentGen",
      "ruleDefaultComplianceConfidential",
    ],
    "multicloud.html": COMPLIANCE_IDS,
  };
  PAGES.forEach((p) => {
    const found = complianceIdsOn(p).sort();
    const expected = EXPECTED[p].slice().sort();
    check(
      `${short(p)} carries exactly its expected Compliance checkboxes`,
      JSON.stringify(found) === JSON.stringify(expected),
      `found: [${found.join(", ")}] expected: [${expected.join(", ")}]`,
    );
  });
}

// ─── Layout: the same regions, holding the same sections ─────────────────────
// The four pages carry this markup by hand, so one moved section would go unseen.
{
  const REGIONS = ["upload-stage", "stage-course", "stage-arrive", "band"];
  // Divs are followed as they open and close, so each title carries the region it is in.
  const layoutOf = (markup) => {
    const tokens = markup.matchAll(
      /<div\b([^>]*)>|<\/div\s*>|class="section-title">\s*([\s\S]*?)\s*<\/h2>/g,
    );
    const open = [];
    const out = [];
    for (const [tag, attributes, title] of tokens) {
      if (title !== undefined) {
        out.push(`${title} @ ${[...open].reverse().find(Boolean) || "none"}`);
      } else if (attributes !== undefined) {
        const region =
          /class="(?:stage )?(upload-stage|stage-course|stage-arrive|band)"/.exec(
            attributes,
          )?.[1];
        open.push(region);
        if (region) out.push(`[${region}]`);
      } else if (tag) open.pop();
    }
    return out;
  };
  const h2 = (text) => `<h2 class="section-title">${text}</h2>`;
  const inside = `<div class="band"><div>${h2("a")}</div>${h2("b")}</div>`;
  const outside = `<div class="band"><div>${h2("a")}</div></div>${h2("b")}`;
  check(
    "a region closed before its last section reads differently",
    layoutOf(inside).join() === "[band],a @ band,b @ band" &&
      layoutOf(outside).join() === "[band],a @ band,b @ none",
    `${layoutOf(inside)} | ${layoutOf(outside)}`,
  );
  const reference = layoutOf(html[PAGES[0]]);
  check(
    "the reference page has every layout region, in order",
    JSON.stringify(reference.filter((t) => t.startsWith("["))) ===
      JSON.stringify(REGIONS.map((r) => `[${r}]`)),
    reference.join(" | "),
  );
  PAGES.forEach((p) => {
    check(
      `${short(p)} has a hero and the same sections in the same regions`,
      html[p].includes('class="hero-title"') &&
        JSON.stringify(layoutOf(html[p])) === JSON.stringify(reference),
      layoutOf(html[p]).join(" | "),
    );
  });
}

// ─── Print report: a direct child of <body> ──────────────────────────────────
// The print stylesheet hides every other child of <body>, so a wrapper around the
// report prints a blank page. Prettier indents a direct child by four spaces.
PAGES.forEach((p) => {
  check(
    `${short(p)} keeps the executive report directly under <body>`,
    /^ {4}<div id="executiveReportSection"><\/div>\r?$/m.test(html[p]),
    (html[p].match(/.*id="executiveReportSection".*/) || ["not found"])[0],
  );
});

// ─── Frame: the section menu and the bulb help ───────────────────────────────
// Both are hand-written per page, so a renamed id leaves a dead link or a dead button.
PAGES.forEach((p) => {
  const page = html[p];
  const rail = (page.match(/<nav class="rail"[\s\S]*?<\/nav>/) || [""])[0];
  const targets = [...rail.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  const dead = targets.filter((id) => !new RegExp(`\\sid="${id}"`).test(page));
  check(
    `${short(p)}: every section-menu link has a target`,
    targets.length >= 10 && dead.length === 0,
    targets.length ? `dead: ${dead.join(", ")}` : "no menu found",
  );
  const buttons = [...page.matchAll(/popovertarget="([^"]+)"/g)].map(
    (m) => m[1],
  );
  const popovers = [...page.matchAll(/<div popover id="([^"]+)"/g)].map(
    (m) => m[1],
  );
  check(
    `${short(p)}: each menu section has a help button opening its own popover`,
    buttons.length === targets.length &&
      JSON.stringify(buttons) === JSON.stringify(popovers) &&
      targets.every((id) => buttons.includes(`help-${id}`)),
    `${targets.length} links, ${buttons.length} buttons, ${popovers.length} popovers`,
  );
});

// process.exitCode, not process.exit(): exit() can truncate buffered stdout
// when it is a pipe (the CI case), dropping the FAIL: lines the run just wrote.
process.exitCode = failures ? 1 : 0;
