// Retired sizes are never recommended, but a row can still be sized from one.
const { buildContext, makeChecker } = require("../harness");

const { check, state } = makeChecker();

const { run } = buildContext();
const names = (expr) => JSON.parse(run(`JSON.stringify(${expr})`));

// A retired size priced below its live twin, so price alone would pick it.
const pick = (provider, retired, live, os) =>
  names(`(() => {
    const s = InstanceSelectorFactory.createSelector("${provider}");
    const row = (instanceType, price) => ({
      instanceType, vCpus: 8, memory: 32, price, windowsPrice: price,
    });
    return s._poolForOS(
      [row("${retired}", 1), row("${live}", 2)], "${os}",
    ).map((i) => i.instanceType);
  })()`);

for (const [provider, retired, live] of [
  ["azure", "a4", "d8sv5"],
  ["azure", "e64isv3", "e64sv5"],
  ["azure", "nc6sv3", "nc8ast4v3"],
  ["azure", "NV12sv3", "nv12adsv710v5"],
  ["aws", "u-9tb1.112xlarge", "u-9tb1.224xlarge"],
]) {
  for (const os of ["Linux", "Windows"]) {
    const got = pick(provider, retired, live, os);
    check(
      `${provider} ${os}: ${retired} is not a candidate`,
      got.join(",") === live,
      got.join(","),
    );
  }
}

check(
  "a size with no retirement notice stays, p3 included",
  pick("aws", "p3.2xlarge", "p3dn.24xlarge", "Linux").length === 2,
);

const found = names(`(() => {
  const s = InstanceSelectorFactory.createSelector("azure");
  s._setRegionData("eastus", [{ instanceType: "nc6", vCpus: 6, memory: 56 }]);
  return s.getSpecsForInstanceType("NC6");
})()`);
check(
  "cloud-to-cloud still reads a retired size's specs",
  found && found.vCpus === 6 && found.memory === 56,
  JSON.stringify(found),
);

// The pipeline and the engine each hold the mixed names; they must agree.
const { AZURE_ALIAS_NAMES } = require("../../../scripts/data/fetch-vantage");
const engine = new Set(names(`AZURE_MIXED_NAMES.split(" ")`));
check(
  "the engine skips exactly the names the pipeline drops",
  engine.size === AZURE_ALIAS_NAMES.size &&
    [...AZURE_ALIAS_NAMES].every((n) => engine.has(n)),
  `${engine.size} vs ${AZURE_ALIAS_NAMES.size}`,
);
check(
  "a mixed name is not a candidate and its full name is",
  pick("azure", "e4", "e4dsv6", "Windows").join(",") === "e4dsv6",
);

process.exitCode = state.failures ? 1 : 0;
