// Multicloud page logic: the filter helpers, the init that resets optional filters,
// and the window getters the engine reads. Loaded as a blocking head script on
// multicloud.html only, so its DOMContentLoaded listeners register before the
// deferred page scripts, as they did when this was inline.
// ── Helper: collect checked IDs from a category→values map ───────────────
function _mcFromMap(map) {
  const out = new Set();
  Object.entries(map).forEach(([id, vals]) => {
    if (document.getElementById(id)?.checked) vals.forEach((v) => out.add(v));
  });
  return [...out];
}

// ── Unified processor getter (overrides provider-specific ones) ────────────
function _mcProcessors() {
  const p = [];
  if (document.getElementById("mc_proc_intel")?.checked) p.push("Intel");
  if (document.getElementById("mc_proc_amd")?.checked) p.push("AMD");
  if (document.getElementById("mc_proc_arm")?.checked) {
    // Each provider's own word for ARM in its processor filter.
    p.push(
      ...new Set(
        Providers.all()
          .map((x) => x.armProcessor)
          .sort(),
      ),
    );
  }
  return p;
}

// ── Override the provider getters with unified multicloud versions ──
// This blocking head script runs at parse time, BEFORE the deferred modules, whose
// function declarations of the same names would overwrite anything assigned now.
// DOMContentLoaded fires after every deferred script has run.
document.addEventListener("DOMContentLoaded", function () {
  const scope = /** @type {any} */ (window);
  Providers.filters().forEach((f) => {
    if (f.group === "processors") scope[f.getter] = _mcProcessors;
    else if (f.categories) {
      scope[f.getter] = () => _mcFromMap(f.categories);
    }
  });
});

// ── Exclude controls (still dynamic per-provider) ─────────────────────────
function updateMultiCloudFilters() {
  const excludeCheckbox = document.getElementById("excludeTypes");
  if (excludeCheckbox?.checked) updateExcludeControls();
}

// ── Init: reset checkboxes, hide panels, wire exclude ────────────────────
document.addEventListener("DOMContentLoaded", function () {
  // Force-reset optional filter checkboxes (prevent browser state restoration)
  [
    "restrictProcessorManufacturers",
    "restrictMainFamilies",
    "excludeTypes",
    "mc_proc_intel",
    "mc_proc_amd",
    "mc_proc_arm",
    "mc_cat_general",
    "mc_cat_burstable",
    "mc_cat_memory",
    "mc_cat_compute",
    "mc_cat_storage",
    "mc_cat_gpu",
    "mc_cat_hpc",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.checked = false;
  });
  [
    "processorManufacturerControls",
    "mainFamiliesControls",
    "excludeControls",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.classList.add("hidden");
  });

  setTimeout(updateMultiCloudFilters, 300);
});
