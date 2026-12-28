// Page-only data for the sizing policy editor: the bundled packs and the registry of
// advanced controls. Every pack is derived from the shipped defaults, and its text
// says only what it sets: nothing here has been tuned or tested against a workload.

// The shipped policy with each statistic moved `steps` rungs, stopping at the ends of
// the ladder. The veto thresholds are left as shipped.
function shiftedSizingPolicy(steps) {
  const top = SIZING_STATISTIC_LADDER.length - 1;
  const shift = (statistic) =>
    SIZING_STATISTIC_LADDER[
      Math.min(top, Math.max(0, sizingStatisticRank(statistic) + steps))
    ];
  const policy = new Policy(DEFAULT_SIZING_POLICY);
  for (const map of [policy.criticality, policy.workload, policy.envCeiling]) {
    for (const key of Object.keys(map)) map[key] = shift(map[key]);
  }
  policy.memoryCeiling = shift(policy.memoryCeiling);
  return policy;
}

const SIZING_POLICY_PACKS = [
  {
    id: "shipped",
    name: "Shipped defaults",
    text: "The values this tool ships with.",
    policy: () => shiftedSizingPolicy(0),
  },
  {
    id: "higher",
    name: "One statistic higher",
    text: "Each Criticality, shipped Workload minimum, ENV cap and the memory cap one statistic above shipped (Peak stays Peak). Veto thresholds as shipped.",
    policy: () => shiftedSizingPolicy(1),
  },
  {
    id: "lower",
    name: "One statistic lower",
    text: "Each Criticality, shipped Workload minimum, ENV cap and the memory cap one statistic below shipped (Average stays Average). Veto thresholds as shipped.",
    policy: () => shiftedSizingPolicy(-1),
  },
  {
    id: "peak",
    name: "Peak everywhere",
    text: "Each Criticality, shipped Workload minimum, ENV cap and the memory cap set to Peak. Veto thresholds as shipped.",
    policy: () => shiftedSizingPolicy(SIZING_STATISTIC_LADDER.length),
  },
];

// Policy groups hidden until advanced settings are shown.
const SIZING_ADVANCED_CONTROLS = [
  { group: "memoryCeiling", label: "memory cap" },
  { group: "veto", label: "safety veto" },
];
