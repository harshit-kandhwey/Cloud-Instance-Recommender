// The managed-database refresh: what each parser keeps and drops, the shape written,
// and that the shipped files hold no price and only picks the sources allow.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { REPO, makeChecker, settles } = require("../harness");
const lib = require("../../../scripts/lib/database-data.js");
const aws = require("../../../scripts/data/fetch-database-aws.js");
const azure = require("../../../scripts/data/fetch-database-azure.js");
const gcp = require("../../../scripts/data/fetch-database-gcp.js");

const { check, state } = makeChecker();
const json = (v) => JSON.stringify(v);
const throws = (fn) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

// ── AWS ─────────────────────────────────────────────────────────────────────────
{
  const products = {};
  const terms = {};
  let n = 0;
  const add = (extra, usd = "1.0") => {
    const sku = `s${n++}`;
    products[sku] = {
      sku,
      productFamily: "Database Instance",
      attributes: {
        locationType: "AWS Region",
        databaseEngine: "SQL Server",
        databaseEdition: "Standard",
        licenseModel: "License included",
        deploymentOption: "Single-AZ",
        currentGeneration: "Yes",
        instanceType: "db.m5.large",
        vcpu: "2",
        memory: "8 GiB",
        usagetype: "InstanceUsage:db.m5.large",
        ...extra,
      },
    };
    terms[sku] = {
      t: { priceDimensions: { d: { pricePerUnit: { USD: usd } } } },
    };
  };
  add({});
  add({
    deploymentOption: "Multi-AZ",
    usagetype: "EUC1-MirrorUsage:db.m5.large",
  });
  add({ unbundledLicensing: "TRUE", instanceType: "db.m7i.large" });
  add({ instanceType: "db.t3.large" });
  add({ currentGeneration: "No", instanceType: "db.m4.large" });
  add({ licenseModel: "Bring your own media", instanceType: "db.r5.large" });
  add({ usagetype: "UnusedBox:db.r6i.large", instanceType: "db.r6i.large" });
  add({ databaseEngine: "Oracle", instanceType: "db.x1.large" });
  add({ instanceType: "db.x2.large" }, "0");
  const found = aws.parseRdsOffer(
    { products, terms: { OnDemand: terms } },
    "r1",
  );
  check(
    "AWS keeps plain licence-included hours, Multi-AZ mirroring included",
    found.map((r) => `${r.name} ${r.ha}`).join() ===
      "db.m5.large single,db.m5.large ha",
    json(found),
  );
}

// ── Azure ───────────────────────────────────────────────────────────────────────
{
  const meter = (productName, skuName, meterName, retailPrice) => ({
    type: "Consumption",
    unitOfMeasure: "1 Hour",
    productName,
    skuName,
    meterName,
    retailPrice,
  });
  const flex = "Azure Database for PostgreSQL Flexible Server ";
  check(
    "a series the table does not name stops the refresh",
    throws(() =>
      azure.parseFlexible(
        "postgresql",
        [
          meter(
            `${flex}General Purpose Dxyz9 Series Compute`,
            "vCore",
            "vCore",
            1,
          ),
        ],
        "r1",
      ),
    ),
  );
  const records = azure.parseFlexible(
    "postgresql",
    [
      meter(
        `${flex}General Purpose Ddsv5 Series Compute`,
        "1 vCore",
        "vCore",
        0.1,
      ),
      meter(
        `${flex}General Purpose Ddsv5 Series Compute`,
        "4 vCore",
        "vCore",
        0.4,
      ),
      meter(`${flex}Burstable BS Series Compute`, "B2ms", "B2ms vCore", 0.1),
    ],
    "r1",
  );
  check(
    "sizes and memory come from the table, availability both ways",
    records.some(
      (r) =>
        r.name === "Standard_D4ds_v5" &&
        r.memory === 16 &&
        r.price === 0.4 &&
        r.ha === "ha",
    ) && records.every((r) => /ds_v5$/.test(r.name)),
    json(records.slice(0, 4)),
  );
  const sql = (tier) =>
    `SQL Database Single/Elastic Pool ${tier} - Compute Gen5`;
  const gp = azure.parseSql(
    [meter(sql("General Purpose"), "vCore", "vCore", 0.15)],
    "r1",
  );
  check(
    "General Purpose has availability only where zone redundancy is priced",
    gp.length > 0 && gp.every((r) => r.ha === "single"),
  );
  const bc = azure.buildOffers(
    azure.parseSql(
      [meter(sql("Business Critical"), "vCore", "vCore", 0.4)],
      "r1",
    ),
  );
  check(
    "Business Critical availability says zones are not checked",
    /not checked/.test(bc.offers["sqlserver|enterprise"].haNote || ""),
    json(bc.offers),
  );
}

// ── GCP ─────────────────────────────────────────────────────────────────────────
{
  const sku = (description, region = "us-central1") => ({
    description,
    category: { usageType: "OnDemand" },
    serviceRegions: [region],
  });
  const offers = gcp.parseSkus(
    [
      sku("Cloud SQL for MySQL: Zonal - vCPU in Iowa"),
      sku("Cloud SQL for MySQL: Zonal - RAM in Iowa"),
      sku("Cloud SQL for MySQL: Regional - vCPU in Iowa"),
      sku("Cloud SQL for PostgreSQL: Zonal - Enterprise Plus N vCPU in Iowa"),
      sku("Cloud SQL for PostgreSQL: Zonal - Enterprise Plus N RAM in Iowa"),
      sku("Cloud SQL for SQL Server: Zonal - vCPU in Iowa"),
      sku("Cloud SQL for SQL Server: Zonal - RAM in Iowa"),
    ],
    ["us_central1"],
  );
  check(
    "GCP offers only what has both a vCPU and a RAM price, Enterprise edition",
    Object.keys(offers).join() === "mysql" &&
      json(offers.mysql.regions) === '{"us_central1":{"single":true}}',
    json(offers),
  );
}

// ── The written shape ───────────────────────────────────────────────────────────
{
  const record = (name, price, extra = {}) => ({
    offer: "mysql",
    region: "r1",
    ha: /** @type {"single"} */ ("single"),
    name,
    vcpus: 2,
    memory: 8,
    price,
    ...extra,
  });
  const built = lib.orderClasses([
    record("b", 2),
    record("a", 3),
    record("c", 1),
  ]);
  check(
    "a region lists its classes cheapest first",
    built.lists[0].map((i) => built.classes[i][0]).join() === "c,b,a",
    json(built),
  );
  check(
    "two prices for one class stop the build",
    throws(() => lib.orderClasses([record("a", 1), record("a", 2)])),
  );
  check(
    "two sizes for one name stop the build",
    throws(() =>
      lib.orderClasses([record("a", 1), record("a", 1, { vcpus: 4 })]),
    ),
  );
}

// ── The shipped files ───────────────────────────────────────────────────────────
for (const provider of ["aws", "azure", "gcp"]) {
  const data = lib.readShipped(provider);
  check(
    `${provider}: ships database data of the current format`,
    data?.format === lib.FORMAT &&
      /^\d{4}-\d{2}-\d{2}$/.test(data.date) &&
      Object.keys(data.offers).length > 0,
  );
  check(
    `${provider}: and no price`,
    !/price|usd/i.test(json({ ...data, unsupported: undefined })) &&
      (data.classes || []).every((c) => c.length <= 4),
  );
  const bad = [];
  for (const [offer, spec] of Object.entries(data.offers)) {
    for (const [region, has] of Object.entries(spec.regions)) {
      for (const [ha, value] of Object.entries(has)) {
        if (spec.shape) continue;
        const list = data.lists[value];
        if (
          !list?.length ||
          list.some((i) => !data.classes[i]) ||
          !(data.classes[list[0]][3] || spec.maxStorage > 0)
        ) {
          bad.push(`${offer} ${region} ${ha}`);
        }
      }
    }
  }
  check(`${provider}: every offer resolves`, !bad.length, bad.join());
}

// ── A failed fetch costs only the database data ────────────────────────────────
settles(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cir-db-"));
  const report = () => fs.readFileSync(lib.reportPath("aws", root), "utf8");
  const said = console.error;
  console.error = () => {};
  await lib.runDatabaseFetch(
    "aws",
    async () => {
      throw new Error("boom\n```\n@someone");
    },
    root,
  );
  console.error = said;
  check(
    "a failed fetch resolves and reports that the shipped file is kept",
    report().startsWith(lib.KEPT) && report().includes("kept"),
    report(),
  );
  check(
    "and feed text cannot leave the report's code block",
    report().split("```").length === 3 && report().includes("boom @someone"),
    report(),
  );
  await lib.runDatabaseFetch("aws", async () => {}, root);
  {
    const held = fs.mkdtempSync(path.join(os.tmpdir(), "cir-db-"));
    const file = lib.dataPath("aws", held);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "shipped bytes\n");
    console.error = () => {};
    await lib.runDatabaseFetch(
      "aws",
      async () => {
        throw new Error("boom");
      },
      held,
    );
    console.error = said;
    check(
      "and the shipped file is left byte for byte",
      fs.readFileSync(file, "utf8") === "shipped bytes\n",
    );
  }
  check("a later good run clears the note", report() === "", report());

  // ── A much smaller answer is refused ────────────────────────────────────────
  // Forty regions with ten classes each, so each limit can be crossed alone.
  const shipped = (regions, classes, engines = ["mysql", "postgresql"]) => {
    const records = [];
    for (const offer of engines) {
      for (let r = 0; r < regions; r++) {
        for (let c = 0; c < classes(offer, r); c++) {
          records.push({
            offer,
            region: `r${r}`,
            ha: /** @type {const} */ ("single"),
            name: `db.x.${c}`,
            vcpus: c + 1,
            memory: 8,
            price: c + 1,
          });
        }
      }
    }
    const built = lib.orderClasses(records);
    const offers = {};
    for (const [key, value] of Object.entries(built.regions)) {
      offers[key] = { maxStorage: 1, regions: value };
    }
    return { offers, extra: { classes: built.classes, lists: built.lists } };
  };
  const full = () => 10;
  const written = () => fs.readFileSync(lib.dataPath("aws", root), "utf8");
  const write = (parts, allow = false) =>
    lib.writeDatabaseData(
      "aws",
      parts.offers,
      parts.extra,
      "2026-01-01",
      root,
      allow,
    );
  const log = console.log;
  console.log = () => {};
  write(shipped(40, full));
  const before = written();
  const refused = (parts) => {
    try {
      write(parts);
      return "";
    } catch (err) {
      return err.message;
    }
  };
  const drops = [
    ["an engine", shipped(40, full, ["mysql"]), "no postgresql offer left"],
    ["a region", shipped(39, full), "nothing left in r39"],
    [
      "many offers",
      shipped(40, (o, r) => (o === "mysql" && r < 5 ? 0 : 10)),
      "5 of 80 engine/region offers removed",
    ],
    [
      "many classes",
      shipped(40, () => 7),
      "class listings down from 800 to 560",
    ],
  ];
  for (const [what, parts, why] of drops) {
    const message = refused(parts);
    check(
      `losing ${what} is refused, and the shipped file is kept`,
      message.includes(why) && written() === before,
      message,
    );
  }
  const held = () => lib.readShipped("aws", root);
  const listings = () => {
    const { offers, lists } = held();
    return Object.values(offers)
      .flatMap((o) => Object.values(o.regions))
      .flatMap((r) => Object.values(r))
      .reduce((n, i) => n + lists[i].length, 0);
  };
  check(
    "a small change is written, and the report lists what went",
    write(shipped(40, (o, r) => (o === "mysql" && r === 0 ? 0 : 10))) &&
      report().includes("offers removed: 1 (mysql r0 single)") &&
      !held().offers.mysql.regions.r0 &&
      listings() === 790,
    report(),
  );
  check(
    "a large one can be accepted on purpose",
    write(
      shipped(40, () => 7),
      true,
    ) && listings() === 560,
  );
  {
    // A directory where the report goes, so writing it fails.
    const blocked = fs.mkdtempSync(path.join(os.tmpdir(), "cir-db-"));
    fs.mkdirSync(lib.reportPath("aws", blocked), { recursive: true });
    const parts = shipped(40, full);
    let failed = false;
    try {
      lib.writeDatabaseData(
        "aws",
        parts.offers,
        parts.extra,
        "2026-01-01",
        blocked,
      );
    } catch {
      failed = true;
    }
    check(
      "a report that cannot be written leaves the data unwritten",
      failed && !fs.existsSync(lib.dataPath("aws", blocked)),
    );
  }
  console.log = log;

  const read = (file) => fs.readFileSync(path.join(REPO, file), "utf8");
  for (const provider of ["aws", "azure", "gcp"]) {
    check(
      `${provider}: the fetch script goes through it`,
      read(`scripts/data/fetch-database-${provider}.js`).includes(
        `runDatabaseFetch("${provider}", main)`,
      ),
    );
  }
  const workflow = read(".github/workflows/data-refresh.yml");
  check(
    "the workflow carries each report to the PR body",
    /-database\.md\r?\n\s+if-no-files-found/.test(workflow) &&
      workflow.includes("cat .refresh-cache/{aws,azure,gcp}-database.md") &&
      /cat database-report\.md\r?\n\s+fi\r?\n\s+if \[ -f reconcile-report/.test(
        workflow,
      ) &&
      workflow.includes(lib.KEPT.slice(5, -4)),
  );

  // ── Each fetch, end to end against a stubbed feed ──────────────────────────
  const {
    readShippedRegionKeys,
  } = require("../../../scripts/lib/record-schema");
  const realFetch = globalThis.fetch;
  const realKey = process.env.GCP_BILLING_API_KEY;
  const run = async (provider, main, answer) => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "cir-db-"));
    const asked = [];
    globalThis.fetch = /** @type {any} */ (
      async (url) => {
        asked.push(String(url));
        return { ok: true, json: async () => answer(String(url)) };
      }
    );
    console.log = () => {};
    try {
      await main(out);
    } finally {
      console.log = log;
      globalThis.fetch = realFetch;
    }
    return { asked, written: lib.readShipped(provider, out) };
  };
  const regionsIn = (written, offer) =>
    Object.keys(written?.offers[offer]?.regions || {}).length;

  const awsRun = await run("aws", aws.main, () => ({
    products: {
      s: {
        sku: "s",
        productFamily: "Database Instance",
        attributes: {
          locationType: "AWS Region",
          databaseEngine: "MySQL",
          licenseModel: "No license required",
          deploymentOption: "Single-AZ",
          currentGeneration: "Yes",
          instanceType: "db.m5.large",
          vcpu: "2",
          memory: "8 GiB",
          usagetype: "InstanceUsage:db.m5.large",
        },
      },
    },
    terms: {
      OnDemand: {
        s: { t: { priceDimensions: { d: { pricePerUnit: { USD: "1" } } } } },
      },
    },
  }));
  const awsRegions = readShippedRegionKeys("aws", "AWS").length;
  check(
    "AWS asks for every shipped region and writes what it finds",
    awsRun.asked.length === awsRegions &&
      regionsIn(awsRun.written, "mysql") === awsRegions &&
      /burstable/.test(awsRun.written.unsupported["sqlserver|express"]),
    json([awsRun.asked.length, awsRegions]),
  );

  const azureRun = await run("azure", azure.main, (url) => ({
    Items: decodeURIComponent(url).includes("'SQL Database'")
      ? [
          {
            type: "Consumption",
            unitOfMeasure: "1 Hour",
            productName:
              "SQL Database Single/Elastic Pool General Purpose - Compute Gen5",
            skuName: "vCore",
            meterName: "vCore",
            retailPrice: 0.15,
          },
        ]
      : [],
  }));
  const azureRegions = readShippedRegionKeys("azure", "AZURE").length;
  check(
    "Azure asks each service in each region and writes what it finds",
    azureRun.asked.length === azureRegions * 3 &&
      regionsIn(azureRun.written, "sqlserver|standard") === azureRegions,
    json([azureRun.asked.length, azureRegions]),
  );

  process.env.GCP_BILLING_API_KEY = "test-key";
  const gcpSku = (description) => ({
    description,
    category: { usageType: "OnDemand" },
    serviceRegions: ["us-central1"],
  });
  const gcpRun = await run("gcp", gcp.main, (url) =>
    url.includes("/skus")
      ? {
          skus: [
            gcpSku("Cloud SQL for MySQL: Zonal - vCPU in Iowa"),
            gcpSku("Cloud SQL for MySQL: Zonal - RAM in Iowa"),
          ],
        }
      : { services: [{ displayName: "Cloud SQL", serviceId: "sql" }] },
  );
  if (realKey === undefined) delete process.env.GCP_BILLING_API_KEY;
  else process.env.GCP_BILLING_API_KEY = realKey;
  check(
    "GCP reads the catalogue and writes what it finds, without the key in a URL",
    regionsIn(gcpRun.written, "mysql") === 1 &&
      gcpRun.asked.every((u) => !u.includes("test-key")),
    json(gcpRun.asked),
  );

  if (state.failures) {
    console.error(`\ndatabase-data: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    console.log("\ndatabase-data: all checks passed");
  }
});
