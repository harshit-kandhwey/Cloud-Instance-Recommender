// The engine's domain objects: every route that builds a machine, a sizing outcome, a
// policy or a validation result hands back that class, with no field lost on the way.
const { buildEngineContext, makeChecker } = require("../harness");

const { check, state } = makeChecker();
const { run } = buildEngineContext({
  scripts: [
    "src/core/rules/rule-engine.js",
    "src/core/rules/sizing-policy.js",
    "src/core/engine/base-instance-selector.js",
    "src/providers/aws/aws-instance-selector.js",
  ],
  label: "domain-objects",
});

run(`
  var __sel = new AWSInstanceSelector();
  var __mapping = __sel.getFieldMappings();
  var __record = {};
  __record[__mapping.vCpus] = 2;
  __record[__mapping.memory] = 8;
  __record[__mapping.price] = 0.1;
  __record[__mapping.priceWindows] = 0.2;
  __record[__mapping.nitroSupport] = 1;
  __sel.instanceData.r1 = __sel.parseData({ "m5.large": __record }, "r1");
  true;
`);

console.log("[candidates]");
check(
  "a parsed record is a Candidate carrying the provider's own field",
  run(
    `__sel.instanceData.r1[0] instanceof Candidate && __sel.instanceData.r1[0].nitroSupport === 1`,
  ),
);
check(
  "repricing for Windows keeps the class and every field",
  run(`(() => {
    const [w] = __sel._poolForOS(__sel.instanceData.r1, "Windows");
    return w instanceof Candidate && w.price === 0.2 && w.nitroSupport === 1 &&
      __sel.instanceData.r1[0].price === 0.1;
  })()`),
);
check(
  "sample data is served as Candidates too",
  run(`__sel.getFallbackInstances("r9").every((i) => i instanceof Candidate)`),
);

console.log("[recommendations]");
check(
  "a match is a Recommendation with the provider's additions",
  run(`(() => {
    const r = __sel.getLikeToLikeInstance("r1", 2, 8, {});
    return r instanceof Recommendation && r.instanceType === "m5.large" &&
      r.nitroSupport === true;
  })()`),
);
check(
  "a no-match is a Recommendation naming its reason and nearest miss",
  run(`(() => {
    const r = __sel.getLikeToLikeInstance("r1", 2, 8, { excludeTypes: ["m5"] });
    return r instanceof Recommendation && r.instanceType === "No data available" &&
      !!r.reason && r.nearestMiss.instanceType === "m5.large";
  })()`),
);

console.log("[policy and validation]");
check(
  "a validated policy is a ValidationResult holding a Policy",
  run(`(() => {
    const r = normalizeSizingPolicy(null);
    return r instanceof ValidationResult && r.value instanceof Policy && r.ok === true;
  })()`),
);
check(
  "any problem makes the result not ok",
  run(`normalizeSizingPolicy({ v: 1, memoryCeiling: "moon" }).ok === false`),
);
check(
  "a structured-cloned policy, as the worker receives it, validates back into a Policy",
  run(`(() => {
    const sent = JSON.parse(JSON.stringify(normalizeSizingPolicy(null).value));
    const r = normalizeSizingPolicy(sent);
    return r.ok && r.value instanceof Policy;
  })()`),
);

process.exit(state.failures ? 1 : 0);
