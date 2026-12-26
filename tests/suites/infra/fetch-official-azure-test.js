// fetch-official-azure suite: pins scripts/data/fetch-official-azure.js's pure normaliser
// against a recorded Azure Retail Prices page — the Consumption/VM/hourly filter, the
// Spot and Low Priority exclusions, Linux/Windows split by productName, the armSkuName
// → shipped-type mapping, and per-region keying. No network runs here.
const fs = require("fs");
const path = require("path");
const { REPO, makeChecker } = require("../harness");
const {
  parseAzureItems,
  azureTypeKey,
  isSpotOrLowPriority,
  azureFilter,
  resolveRegionKeys,
} = require("../../../scripts/data/fetch-official-azure");

const { check, state } = makeChecker();

const page = JSON.parse(
  fs.readFileSync(
    path.join(REPO, "tests", "fixtures", "azure-pricing", "eastus-page.json"),
    "utf8",
  ),
);
const byRegion = parseAzureItems(page.Items);

// ── Cloud Services meters are not a VM's Linux rate ─────────────────────────────
for (const productName of [
  "Bsv2 Series Cloud Services",
  "Eadsv5 Series CloudServices",
]) {
  const item = (name, unitPrice) => ({
    serviceName: "Virtual Machines",
    type: "Consumption",
    unitOfMeasure: "1 Hour",
    armRegionName: "eastus",
    armSkuName: "Standard_B2s_v2",
    skuName: "B2s v2",
    productName: name,
    unitPrice,
  });
  // Last, as the feed can list it: a kept meter would overwrite the real rate.
  const rec = parseAzureItems([
    item("Virtual Machines Bsv2 Series", 0.0832),
    item("Virtual Machines Bsv2 Series Windows", 0.0924),
    item(productName, 0.0924),
  ]).eastus.b2sv2;
  check(
    `"${productName}" does not overwrite the Linux rate`,
    rec.linuxPrice === 0.0832 && rec.windowsPrice === 0.0924,
    JSON.stringify(rec),
  );
}

// ── Region keying ─────────────────────────────────────────────────────────────
{
  const regions = Object.keys(byRegion).sort();
  check(
    "items key themselves by armRegionName (eastus, westeurope)",
    regions.join(",") === "eastus,westeurope",
    regions.join(","),
  );
}

// ── Linux + Windows merged onto one type ──────────────────────────────────────
{
  const d4 = byRegion.eastus.d4sv5;
  check(
    "d4sv5 Linux + Windows merged",
    d4.linuxPrice === 0.192 && d4.windowsPrice === 0.376,
    JSON.stringify(d4),
  );
}

// ── Exclusions ────────────────────────────────────────────────────────────────
{
  check(
    "Spot / Low Priority did not overwrite the pay-as-you-go Linux rate",
    byRegion.eastus.d4sv5.linuxPrice === 0.192,
  );
  check(
    "Reservation + DevTestConsumption dropped (no d2sv5 leaks in)",
    byRegion.eastus.d2sv5 === undefined,
  );
  check(
    "non-VM service dropped (no storage row)",
    Object.values(byRegion.eastus).every((r) => r.linuxPrice !== 0.0184),
  );
  check(
    "non-hourly meter dropped (monthly reserved-capacity row ignored)",
    byRegion.eastus.d4sv5.linuxPrice === 0.192 &&
      byRegion.eastus.d4sv5.windowsPrice === 0.376,
  );
}

// ── Basic tier meters never reach the Standard size's key ───────────────────────
{
  check(
    "a Basic-only meter in the page yields no record",
    byRegion.eastus.a0 === undefined,
    JSON.stringify(byRegion.eastus.a0),
  );
  const item = (armSkuName, productName, unitPrice) => ({
    serviceName: "Virtual Machines",
    type: "Consumption",
    unitOfMeasure: "1 Hour",
    armRegionName: "westeurope",
    armSkuName,
    skuName: "A1",
    productName,
    unitPrice,
  });
  // Basic last, as the feed can list it: a kept meter would overwrite Standard.
  const a1 = parseAzureItems([
    item("Standard_A1", "Virtual Machines A Series", 0.06),
    item("Standard_A1", "Virtual Machines A Series Windows", 0.09),
    item("Basic_A1", "Virtual Machines A Series Basic", 0.027),
    item("Basic_A1", "Virtual Machines A Series Basic Windows", 0.036),
  ]).westeurope.a1;
  check(
    "Basic does not overwrite either Standard rate",
    a1.linuxPrice === 0.06 && a1.windowsPrice === 0.09,
    JSON.stringify(a1),
  );
}

// ── An abbreviated "Win" is Windows ─────────────────────────────────────────────
{
  const item = (productName, unitPrice) => ({
    serviceName: "Virtual Machines",
    type: "Consumption",
    unitOfMeasure: "1 Hour",
    armRegionName: "westeurope",
    armSkuName: "Standard_NCC40ads_H100_v5",
    skuName: "NCC40ads H100 v5",
    productName,
    unitPrice,
  });
  const rec = parseAzureItems([
    item("Virtual Machines NCCadsv5 Srs", 8.9),
    item("Virtual Machines NCCadsv5 Srs Win", 10.74),
  ]).westeurope.ncc40adsh100v5;
  check(
    'a "… Win" product sets the Windows rate, not the Linux one',
    rec.linuxPrice === 8.9 && rec.windowsPrice === 10.74,
    JSON.stringify(rec),
  );
}

// ── Two entries sharing one price slot stop the run ──────────────────────────────
{
  const item = (unitPrice) => ({
    serviceName: "Virtual Machines",
    type: "Consumption",
    unitOfMeasure: "1 Hour",
    armRegionName: "eastus",
    armSkuName: "Standard_D2s_v5",
    skuName: "D2s v5",
    productName: "Virtual Machines Dsv5 Series",
    unitPrice,
  });
  let message = "";
  try {
    parseAzureItems([item(0.096), item(0.2)]);
  } catch (e) {
    message = String(/** @type {Error} */ (e).message);
  }
  check(
    "two different prices for one type, region and OS are refused by name",
    /d2sv5@eastus: two different linuxPrice/.test(message),
    message,
  );
  check(
    "the same price listed twice is accepted",
    parseAzureItems([item(0.096), item(0.096)]).eastus.d2sv5.linuxPrice ===
      0.096,
  );
}

// ── Per-region price ────────────────────────────────────────────────────────────
{
  check(
    "westeurope d4sv5 Linux price kept separate",
    byRegion.westeurope.d4sv5.linuxPrice === 0.2,
    JSON.stringify(byRegion.westeurope.d4sv5),
  );
}

// ── Exported helpers ──────────────────────────────────────────────────────────
{
  check(
    "azureTypeKey strips tier prefix, lowercases, drops underscores",
    azureTypeKey("Standard_D4s_v5") === "d4sv5" &&
      azureTypeKey("Basic_A0") === "a0" &&
      azureTypeKey("Standard_E4-2s_v5") === "e4-2sv5",
  );
  check(
    "isSpotOrLowPriority flags spot + low priority only",
    isSpotOrLowPriority("D4s v5 Spot") === true &&
      isSpotOrLowPriority("D4s v5 Low Priority") === true &&
      isSpotOrLowPriority("D4s v5") === false,
  );
  check(
    "azureFilter escapes a single quote (OData '' ) so a crafted region can't break the query",
    azureFilter("east'us").includes("armRegionName eq 'east''us'") &&
      azureFilter("eastus").includes("armRegionName eq 'eastus'"),
    azureFilter("east'us"),
  );
}

// ── --region validated against the manifest (no silent empty file) ────────────────
// The twin of the AWS guard added in v3.14.20. Azure took --region verbatim, so a typo
// fetched nothing, wrote {"eastuss":{}} and exited 0 — the failure the downstream
// "0 priced VM types" warning cannot see, because that region is never fetched at all.
{
  const shipped = ["eastus", "westeurope"];
  check(
    "no --region → all shipped keys",
    resolveRegionKeys(undefined, shipped) === shipped,
  );
  check(
    "valid --region → that single shipped key",
    resolveRegionKeys("eastus", shipped).join(",") === "eastus",
  );
  let threw = false;
  try {
    resolveRegionKeys("eastuss", shipped);
  } catch {
    threw = true;
  }
  check("a --region typo throws rather than writing an empty file", threw);

  // The checks above exercise the function directly, so they stay green even if the
  // CLI stops calling it — which is precisely the bug being fixed. Pin the wiring
  // separately, scoped to main()'s body so the export list cannot satisfy it.
  const src = fs.readFileSync(
    path.join(REPO, "scripts", "data", "fetch-official-azure.js"),
    "utf8",
  );
  const mainFn = src.match(/async function main\(\)\s*\{[\s\S]*?\n\}/);
  const body = mainFn ? mainFn[0] : "";
  check(
    "the CLI derives its region keys through resolveRegionKeys",
    /const keys = resolveRegionKeys\(only, shippedKeys\)/.test(body),
    body ? "main() found" : "main() not matched",
  );
}

if (state.failures) {
  console.error(`\nfetch-official-azure: ${state.failures} check(s) FAILED`);
  process.exitCode = 1;
} else {
  console.log("\nfetch-official-azure: all checks passed");
  process.exitCode = 0;
}
