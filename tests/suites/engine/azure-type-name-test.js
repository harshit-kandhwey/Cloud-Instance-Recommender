// Current Instance Type for Azure, against the shipped catalogue: its keys are compact
// (d4asv6) while an inventory says Standard_D4as_v6. Both sizing from the type and the
// architecture column must find it, and a name the catalogue lacks stays unresolved.
const { buildContext, makeChecker, settles } = require("../harness");
const {
  azureTypeKey,
} = require("../../../scripts/data/fetch-official-azure.js");

const { check, state } = makeChecker();

process.exitCode = 1;
settles(async () => {
  const { ctx } = buildContext({
    dataScripts: [
      "src/providers/aws/aws-data.js",
      "src/providers/azure/azure-data.js",
      "src/providers/gcp/gcp-data.js",
    ],
  });
  const names = ["Standard_D4as_v6", "standard_d4as_v6", "d4asv6", "D4as_v6"];
  const unknown = [
    "Standard_Zz9_v9",
    "zz9v9",
    "Basic_D4as_v6",
    "_d4asv6",
    "Standard_D4as_v6_Promo",
  ];
  const rows = [...names, ...unknown, "m5.xlarge", "n2-standard-4"].map(
    (t) => ({ "Current Instance Type": t }),
  );
  const specs = await ctx.buildDerivedSpecs(rows);
  const architectures = await ctx.buildSourceArchitectures(rows);

  for (const name of names) {
    const key = name.toLowerCase();
    check(
      `"${name}" is sized and has an architecture`,
      specs[key]?.cpu === 4 &&
        specs[key]?.memory === 16 &&
        architectures[key] === "x86",
      JSON.stringify([specs[key], architectures[key]]),
    );
  }
  for (const name of unknown) {
    const key = name.toLowerCase();
    check(
      `"${name}" stays unresolved`,
      !(key in specs) && !(key in architectures),
      JSON.stringify([specs[key], architectures[key]]),
    );
  }
  check(
    "AWS and GCP forms still resolve",
    specs["m5.xlarge"]?.cpu === 4 && specs["n2-standard-4"]?.cpu === 4,
    JSON.stringify(specs),
  );

  const keys = Object.keys(ctx.window.AZURE_SPECS.compute);
  const missed = keys.filter(
    (k) => ctx.inferInstanceTypeProvider(k) !== "azure",
  );
  check(
    "every shipped Azure key is read as an Azure name",
    keys.length > 1000 && missed.length === 0,
    `${keys.length} keys, missed: ${missed.slice(0, 10)}`,
  );

  // The lookup's rule is the fetcher's: an armSkuName it keys must be found.
  const selector = new ctx.AzureInstanceSelector();
  selector.instanceData = {
    eastus: ["d4asv6", "nc24adsa100v4", "m8ms"].map((instanceType) => ({
      instanceType,
      vCpus: 1,
      memory: 1,
    })),
  };
  for (const sku of [
    "Standard_D4as_v6",
    "Standard_NC24ads_A100_v4",
    "Standard_M8ms",
  ]) {
    check(
      `${sku} finds the key the fetcher ships it under`,
      selector.getSpecsForInstanceType(sku)?.instanceType === azureTypeKey(sku),
      JSON.stringify(selector.getSpecsForInstanceType(sku)),
    );
  }

  // The built-in sample data, used when a region fails to load, keeps the Standard_ form.
  selector.instanceData = {
    eastus: [{ instanceType: "Standard_D4s_v3", vCpus: 4, memory: 16 }],
  };
  check(
    "a short name finds a catalogue entry in the recorded spelling",
    selector.getSpecsForInstanceType("d4sv3")?.vCpus === 4,
  );

  if (state.failures) return console.log(`\n${state.failures} check(s) failed`);
  console.log("azure-type-name-test: all checks passed");
  process.exitCode = 0;
}).catch((e) => {
  console.error(e);
});
