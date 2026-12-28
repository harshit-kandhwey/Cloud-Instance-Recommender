// Windows-row detection was decided twice, by two different tests, and they
// disagreed. rule-engine.js's ARM exclusion matched `rowOS` EXACTLY against
// ["windows", "windows server"]; base-instance-selector.js's `_poolForOS`
// matched with a `/^windows/` PREFIX. A real-world value like "Windows Server
// 2022" satisfies the prefix but not the exact match, so the ARM exclusion
// silently failed to fire on exactly the strings _poolForOS was built to
// accept. On GCP this is not cosmetic: its Windows price is COMPOSED, never
// 0, so the ARM exclusion is the ONLY signal that a machine cannot run
// Windows — an ARM type could reach a Windows row that named its OS with any
// real-world Windows string other than the two bare tokens.
//
// Fixed by a single canonical `RuleEngine.isWindowsOS`, exposed on the public
// API and used at both call sites, so "what counts as Windows" is decided in
// exactly one place. `os-aware-pricing-test.js` loads rule-engine.js-free by
// design, so `_poolForOS` keeps a same-shaped fallback for that context —
// this suite pins the two call sites agree, not that either stops working
// standalone.
const { buildEngineContext, buildContext, settles } = require("../harness");

const { ctx, run } = buildEngineContext({
  scripts: [
    "src/core/rules/rule-engine.js",
    "src/shared/storage-keys.js",
    "src/core/rules/user-rules.js",
    "src/core/engine/base-instance-selector.js",
  ],
  label: "windows-os-matching",
});

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) console.log(`  ok: ${name}`);
  else {
    failures++;
    console.log(`  FAIL: ${name}${detail ? "\n        " + detail : ""}`);
  }
};

const inst = (o) => ({
  instanceType: "m5.large",
  family: "m5",
  familyName: "General purpose",
  vCpus: 4,
  memory: 16,
  price: 0.1,
  generation: 1,
  isGraviton: 0,
  ...o,
});

console.log(
  "[RuleEngine.isWindowsOS accepts the same strings _poolForOS always has]",
);
{
  const WINDOWS_STRINGS = [
    "Windows",
    "windows",
    "WINDOWS",
    "windows server",
    "Windows Server",
    "Windows Server 2022",
    "Windows Server 2019",
    "windows 11",
    "Microsoft Windows Server 2019 (64-bit)",
    "Microsoft Windows 10 (64-bit)",
    "Microsoft(R) Windows(R) Server 2012",
    "Microsoft® Windows® Server 2016",
    "MS Windows 2016",
    "Win2019",
    "Win 2016",
    "win10",
    "Win",
    "WinServer2022",
    "WinSrv 2019",
    "WinNT",
    "W2K19",
    "W2k8 R2",
  ];
  for (const s of WINDOWS_STRINGS) {
    ctx.probe = s;
    check(
      `isWindowsOS(${JSON.stringify(s)}) === true`,
      run("RuleEngine.isWindowsOS(probe)") === true,
    );
  }
  const NON_WINDOWS_STRINGS = [
    "Linux",
    "linux",
    "",
    "macOS",
    "mac",
    "RHEL",
    "Darwin",
    "Microsoft Azure Linux 3.0",
    "Winux",
  ];
  for (const s of NON_WINDOWS_STRINGS) {
    ctx.probe = s;
    check(
      `isWindowsOS(${JSON.stringify(s)}) === false`,
      run("RuleEngine.isWindowsOS(probe)") === false,
    );
  }
}

console.log(
  "[the ARM exclusion fires on a real-world Windows string, not just the two bare tokens]",
);
{
  // Only "windows" and "windows server" pass an EXACT match — the bug this
  // suite exists to catch is that every other real-world Windows string used
  // to slip past the ARM exclusion entirely.
  ctx.pool = [
    inst({ instanceType: "t4g.large", family: "t4g", isGraviton: 1 }), // ARM: cannot run Windows
    inst({ instanceType: "m5.large", family: "m5", isGraviton: 0 }),
  ];
  const res = run(
    "RuleEngine.apply(pool, { rowOS: 'Windows Server 2022' }, 'aws')",
  );
  check(
    "an ARM type is excluded even though the OS string is not one of the two bare tokens",
    res.instances.length === 1 && res.instances[0].instanceType === "m5.large",
    JSON.stringify(res.instances.map((i) => i.instanceType)),
  );
  check(
    "the rule is recorded as fired",
    res.rules.some((r) => r.startsWith("OS: ARM excluded (Windows)")),
    JSON.stringify(res.rules),
  );

  // The two bare tokens the old exact match already covered must keep working.
  const bare = run(
    "RuleEngine.apply(pool, { rowOS: 'windows server' }, 'aws')",
  );
  check(
    "the two originally-recognised tokens still exclude ARM",
    bare.instances.length === 1 &&
      bare.instances[0].instanceType === "m5.large",
    JSON.stringify(bare.instances.map((i) => i.instanceType)),
  );

  // A non-Windows OS must not trip the exclusion at all.
  const lin = run("RuleEngine.apply(pool, { rowOS: 'Linux' }, 'aws')");
  check(
    "Linux does not exclude the ARM type",
    lin.instances.length === 2,
    JSON.stringify(lin.instances.map((i) => i.instanceType)),
  );
}

console.log(
  "[a Windows row is priced and filtered as Windows by both readers]",
);
{
  run(`__sel = new BaseInstanceSelector();
    __sel.getProviderName = () => "AWS";`);
  ctx.priced = [{ instanceType: "m5.large", price: 0.1, windowsPrice: 0.2 }];
  ctx.probe = "Microsoft Windows Server 2019 (64-bit)";
  check(
    "_poolForOS takes the Windows price",
    run("__sel._poolForOS([...priced], probe)[0].price") === 0.2,
  );
}

console.log(
  "[an OS that may be Windows but is not classed so is said, not guessed]",
);
{
  ctx.pool = [inst({})];
  const rulesFor = (os) => {
    ctx.probe = os;
    return run("RuleEngine.apply(pool, { rowOS: probe }, 'aws')").rules;
  };
  const said = (os) =>
    rulesFor(os).filter((r) => r.includes("not recognised as Windows"));
  for (const os of [
    "SQL Server on Windows",
    "Server 2019 Standard",
    "winNetEnterprise64Guest",
    "Microsoft Server 2016",
  ]) {
    check(
      `${JSON.stringify(os)} is named in Rules Applied`,
      said(os).length === 1 && said(os)[0].includes(os),
      JSON.stringify(said(os)),
    );
  }
  for (const os of [
    "Linux",
    "Ubuntu Server 22.04",
    "Darwin",
    "Microsoft Azure Linux 3.0",
    "Win2019",
    "",
  ]) {
    check(
      `${JSON.stringify(os)} draws no note`,
      said(os).length === 0,
      JSON.stringify(said(os)),
    );
  }
  check(
    "the note cannot split the Rules Applied separator",
    rulesFor("a | b windows").every((r) => !r.includes("|")),
  );
}

console.log("[a custom rule on OS = Windows matches every Windows string]");
{
  const fired = (equals, os) => {
    ctx.probe = { os };
    ctx.rule = [{ dimension: "os", equals, action: "exclude", tokens: ["m5"] }];
    return run("evaluateUserRules(probe, rule)").fired.length;
  };
  check(
    "OS = Windows fires on a vendor-prefixed string",
    fired("Windows", "Microsoft Windows Server 2019 (64-bit)") === 1,
  );
  check("and on a short one", fired("windows", "Win2019") === 1);
  check("but not on Linux", fired("Windows", "Linux") === 0);
  check(
    "a specific version still needs that version",
    fired("Windows Server 2022", "Windows Server 2019") === 0,
  );
}

// ── The run says so too, since a Linux-sized row otherwise looks ordinary ────
process.exitCode = 1;
settles(async () => {
  console.log("[a run names how many rows carried an unclassed OS]");
  const page = buildContext();
  page.ctx.document.querySelector = () => ({ value: "like-to-like" });
  page.ctx.buildSourceArchitectures = async () => ({});
  page.ctx.runRecommendationBatch = async () => [{ "VM Name": "a" }];
  page.run(`selectedProviders = ["aws"];
    csvData = [{ OS: "Server 2019" }, { "Operating System": "SQL on Windows" },
      { OS: "Win2019" }, { OS: "Ubuntu" },
      { OS: "Server 2019", "Resource Type": "database" },
      { OS: "Server 2019", "Resource Type": "serverless" }];`);
  await page.ctx.processRecommendations();
  const said = page.toasts.filter((t) =>
    t.message.includes("not recognised as Windows"),
  );
  check(
    "one warning, counting the two rows",
    said.length === 1 && said[0].message.startsWith("2 rows"),
    JSON.stringify(page.toasts),
  );

  console.log("[the bulk template names the OS each row was sized with]");
  page.run(`__files = []; downloadCsv = (content) => __files.push(content);
    resultsInPreviewOrder = (rows) => rows;
    __bulk = [{}, { OS: "Ubuntu" }, { OS: "Win2019" }, { "Operating System": "Linux" }]
      .map((r, i) => ({ ...r, "VM Name": "vm" + i, "AWS Like-to-Like Instance": "m5.large" }));`);
  const osColumn = () => {
    page.run(`processedResults = __bulk; downloadAWSBulkTemplate("l2l")`);
    return page
      .run("__files.at(-1)")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => line.split(",")[3])
      .join("|");
  };
  page.run(`__bulk.runInput = { options: { ruleDefaultOS: "Windows" } };`);
  check(
    "a row with no OS takes the run's default",
    osColumn() === "Windows Server|Linux|Windows Server|Linux",
    osColumn(),
  );
  page.run(`__bulk.runInput = { options: {} };`);
  check(
    "and Linux when the run had none",
    osColumn() === "Linux|Linux|Windows Server|Linux",
    osColumn(),
  );

  console.log("[one provider's ARM tick is not another's]");
  const ticked = (...ids) => {
    const all = buildContext();
    const byId = all.ctx.document.getElementById;
    all.ctx.document.getElementById = (id) =>
      id.startsWith("exclude_") ? { checked: ids.includes(id) } : byId(id);
    return all.run("getExcludeGravitonSetting()");
  };
  check("Azure ARM leaves Graviton in", ticked("exclude_azure_ARM") === false);
  check("GCP ARM leaves Graviton in", ticked("exclude_gcp_ARM") === false);
  check("the Graviton tick takes it out", ticked("exclude_aws_Graviton"));

  if (failures) {
    console.log(`\n${failures} check(s) failed`);
  } else {
    console.log("windows-os-matching-test: all checks passed");
    process.exitCode = 0;
  }
}).catch((e) => console.log(`  FAIL: ${e.stack}`));
