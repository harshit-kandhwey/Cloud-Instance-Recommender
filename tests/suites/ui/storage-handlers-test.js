// The Browser Storage section's event handlers (src/ui/storage-manager-ui.js): the
// two-step clear, saving a named snapshot, and deleting one. The markup builders are
// covered by storage-manager-ui-test and the real clicks by the e2e specs; this suite
// drives the handlers themselves through a small fake DOM, because the branches that
// matter (refuse before a run, refuse a bad name, refuse a duplicate, no room, a
// browser that will not clear) are ones a happy-path click never reaches.
const { buildEngineContext, makeChecker, settles } = require("../harness");

const { check, state } = makeChecker();

/** @param {{ removeThrows?: boolean, quotaFull?: boolean }} [options] */
function setup({ removeThrows, quotaFull } = {}) {
  const { ctx, load, run } = buildEngineContext({
    scripts: [
      "src/shared/storage-keys.js",
      "src/shared/storage-manager.js",
      "src/core/engine/resource-type.js",
      "src/shared/app-core.js",
      "src/core/rules/rule-engine.js",
      "src/core/rules/sizing-policy.js",
    ],
    label: "storage-handlers",
  });
  const store = {};
  const calls = {
    manualVMs: 0,
    stats: 0,
    rules: 0,
    presets: 0,
    mappings: 0,
    policy: 0,
    counters: 0,
  };
  ctx.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      if (quotaFull) {
        throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
      }
      store[k] = String(v);
    },
    removeItem: (k) => {
      if (removeThrows) throw new Error("blocked");
      delete store[k];
    },
  };
  const els = {};
  for (const id of [
    "storageManagerPanel",
    "storageManagerStatus",
    "fleetSnapshotsPanel",
    "fleetSnapshotName",
  ]) {
    els[id] = { id, innerHTML: "", textContent: "", value: "" };
  }
  ctx.document = {
    addEventListener() {},
    getElementById: (id) => els[id] || null,
  };
  ctx.loadManualVMs = () => {
    calls.manualVMs++;
  };
  ctx.freshUsageStatistics = () => {
    calls.stats++;
    return {};
  };
  ctx.updateUsageCounters = () => {
    calls.counters++;
  };
  ctx.renderUserRulesPanel = () => {
    calls.rules++;
  };
  ctx.renderPresetsBar = () => {
    calls.presets++;
  };
  ctx.renderSavedMappings = () => {
    calls.mappings++;
  };
  ctx.renderSizingPolicyPanel = () => {
    calls.policy++;
  };
  load("src/features/fleet-snapshots.js");
  load("src/ui/storage-manager-ui.js");
  run("processedResults = [{ 'VM Name': 'a', 'CPU Count': '4' }]");
  ctx.window._resultsProviders = ["aws"];
  return { ctx, run, store, els, calls };
}

const key = (t, id) => t.run(`STORAGE_KEYS.${id}`);
const panelClick = (action, id) => ({
  target: {
    closest: (sel) =>
      sel === "[data-storage-action]"
        ? {
            getAttribute: (n) =>
              n === "data-storage-action"
                ? action
                : n === "data-storage-id"
                  ? id
                  : null,
          }
        : null,
  },
});
const submitEvent = (fromSnapshotForm = true) => ({
  prevented: false,
  preventDefault() {
    this.prevented = true;
  },
  target: {
    matches: (sel) => fromSnapshotForm && sel === "#fleetSnapshotForm",
  },
});
// A row whose id is shared carries its own reference, so the fake reads it off the panel.
const refIn = (t, id) =>
  panel(t).match(
    new RegExp(`data-snapshot-delete="${id}" data-snapshot-ref="([^"]+)"`),
  )?.[1] ?? null;
const deleteClick = (t, id) => {
  const ref = id === null ? null : refIn(t, id);
  return {
    target: {
      closest: (sel) =>
        sel === "[data-snapshot-delete]" && id !== null
          ? { getAttribute: (n) => (n === "data-snapshot-ref" ? ref : id) }
          : null,
    },
  };
};
// What the snapshot panel last rendered (its status line is inside the markup).
const panel = (t) => t.els.fleetSnapshotsPanel.innerHTML;
const save = async (t, name) => {
  t.els.fleetSnapshotName.value = name;
  const e = submitEvent();
  await t.run("handleFleetSnapshotSubmit")(e);
  return e;
};
const listed = async (t) => (await t.run("FleetSnapshots.list()")).entries;

// Failing until the end is reached: an await that never settles must not pass.
process.exitCode = 1;
settles(async () => {
  console.log("[the two-step clear in the storage panel]");
  {
    const t = setup();
    await t.run("handleStoragePanelClick")({ target: { closest: () => null } });
    check(
      "a click that is not on a clear control does nothing",
      t.els.storageManagerPanel.innerHTML === "" &&
        t.run("storagePendingClear") === null,
    );

    t.store[key(t, "stats")] = "{}";
    t.store[key(t, "theme")] = "dark";
    await t.run("handleStoragePanelClick")(panelClick("clear-all"));
    check(
      "the first press on Clear all only arms it",
      t.run("storagePendingClear") === "all" &&
        t.els.storageManagerPanel.innerHTML.includes("Confirm clear all") &&
        key(t, "stats") in t.store &&
        key(t, "theme") in t.store,
    );
    await t.run("handleStoragePanelClick")(panelClick("clear-all"));
    check(
      "the second press clears every key the app owns, and says so",
      !(key(t, "stats") in t.store) &&
        !(key(t, "theme") in t.store) &&
        t.els.storageManagerStatus.textContent === "All app data cleared." &&
        t.run("storagePendingClear") === null,
      JSON.stringify(t.store),
    );
    check(
      "clearing everything also resets the in-memory copies that would write it back",
      t.calls.manualVMs === 1 && t.calls.stats === 1,
      JSON.stringify(t.calls),
    );
  }
  {
    const t = setup();
    t.store[key(t, "stats")] = "{}";
    t.run("fleetBusy = true");
    await t.run("handleStoragePanelClick")(panelClick("clear-all"));
    await t.run("handleStoragePanelClick")(panelClick("clear-all"));
    check(
      "no clear runs while a snapshot action is under way",
      key(t, "stats") in t.store &&
        /Still working/.test(t.els.storageManagerStatus.textContent),
      t.els.storageManagerStatus.textContent,
    );
    t.run("fleetBusy = false; storageBusy = true");
    let started = false;
    t.ctx.__work = () => {
      started = true;
      return Promise.resolve();
    };
    await t.run("runFleetAction(__work)");
    check("and no snapshot action starts during a clear", !started);
  }
  {
    const t = setup();
    t.store[key(t, "stats")] = "{}";
    t.store[key(t, "theme")] = "dark";
    await t.run("handleStoragePanelClick")(panelClick("clear", "stats"));
    await t.run("handleStoragePanelClick")(panelClick("clear", "theme"));
    check(
      "pressing a different key's Clear re-arms for that key and clears nothing yet",
      t.run("storagePendingClear") === "theme" &&
        key(t, "stats") in t.store &&
        key(t, "theme") in t.store,
    );
    await t.run("handleStoragePanelClick")(panelClick("clear", "theme"));
    check(
      "confirming clears only that key",
      !(key(t, "theme") in t.store) && key(t, "stats") in t.store,
      JSON.stringify(t.store),
    );
    check(
      "and says it cleared, without resetting copies the key does not own",
      t.els.storageManagerStatus.textContent === "Cleared." &&
        t.calls.manualVMs === 0 &&
        t.calls.stats === 0,
    );
    await t.run("handleStoragePanelClick")(panelClick("clear", "stats"));
    await t.run("handleStoragePanelClick")(panelClick("clear", "stats"));
    check(
      "clearing the usage counts resets its in-memory copy",
      t.calls.stats === 1,
      JSON.stringify(t.calls),
    );
  }
  {
    const t = setup({ removeThrows: true });
    t.store[key(t, "theme")] = "dark";
    await t.run("handleStoragePanelClick")(panelClick("clear", "theme"));
    await t.run("handleStoragePanelClick")(panelClick("clear", "theme"));
    check(
      "a browser that will not clear says so, and the panel is not left armed",
      t.els.storageManagerStatus.textContent ===
        "This browser would not clear the data." &&
        t.run("storagePendingClear") === null,
      t.els.storageManagerStatus.textContent,
    );
  }

  console.log("[clearing refreshes the panels that list the cleared data]");
  {
    const cleared = async (id) => {
      const t = setup();
      await t.run("handleStoragePanelClick")(panelClick("clear", id));
      await t.run("handleStoragePanelClick")(panelClick("clear", id));
      return t.calls;
    };
    const rules = await cleared("userRules");
    check(
      "clearing the custom rules redraws the rules panel and nothing else",
      rules.rules === 1 && rules.presets === 0 && rules.mappings === 0,
      JSON.stringify(rules),
    );
    const presets = await cleared("filterPresets");
    check(
      "clearing the presets redraws the presets bar and nothing else",
      presets.presets === 1 && presets.rules === 0 && presets.mappings === 0,
      JSON.stringify(presets),
    );
    const maps = await cleared("columnMaps");
    check(
      "clearing the saved column mappings redraws that list and nothing else",
      maps.mappings === 1 && maps.rules === 0 && maps.presets === 0,
      JSON.stringify(maps),
    );
    const policy = await cleared("sizingPolicies");
    check(
      "clearing the sizing policies redraws the editor and nothing else",
      policy.policy === 1 &&
        policy.rules === 0 &&
        policy.presets === 0 &&
        policy.mappings === 0,
      JSON.stringify(policy),
    );
    const stats = await cleared("stats");
    check(
      "clearing a key no panel lists redraws none of them",
      stats.rules === 0 && stats.presets === 0 && stats.mappings === 0,
      JSON.stringify(stats),
    );
    check(
      "clearing the stats redraws the usage counters once, and clearing another key does not",
      stats.counters === 1 && rules.counters === 0 && presets.counters === 0,
      JSON.stringify({ stats, rules, presets }),
    );
    const all = await cleared("all");
    check(
      "clearing everything redraws each of the three, and the usage counters, once",
      all.rules === 1 &&
        all.presets === 1 &&
        all.mappings === 1 &&
        all.counters === 1,
      JSON.stringify(all),
    );

    const t = setup();
    t.ctx.renderUserRulesPanel = undefined;
    t.ctx.renderPresetsBar = undefined;
    t.ctx.renderSavedMappings = undefined;
    let threw = false;
    try {
      await t.run("handleStoragePanelClick")(panelClick("clear-all"));
      await t.run("handleStoragePanelClick")(panelClick("clear-all"));
    } catch {
      threw = true;
    }
    check(
      "a page without those panels still clears, without throwing",
      !threw &&
        t.els.storageManagerStatus.textContent === "All app data cleared.",
    );
  }

  console.log("[saving a snapshot]");
  {
    const t = setup();
    t.run("processedResults = null");
    const e = await save(t, "anything");
    check(
      "before any run it is refused with the reason, and the form's own submit is stopped",
      e.prevented &&
        panel(t).includes("Generate a run before saving a snapshot."),
      panel(t),
    );
    t.run("processedResults = [{ 'VM Name': 'a', 'CPU Count': '4' }]");

    await save(t, "   ");
    check(
      "a blank name is refused",
      panel(t).includes("Enter a name for the snapshot."),
    );
    await save(t, "x".repeat(61));
    check(
      "a name over 60 characters is refused",
      panel(t).includes("Keep the name to 60 characters."),
    );
    check(
      "nothing was saved by the refusals",
      !(key(t, "fleetSnapshots") in t.store),
    );

    await save(t, "March estate");
    check(
      "a valid name saves, and the panel confirms it",
      panel(t).includes("Saved &quot;March estate&quot;.") &&
        (await listed(t)).length === 1,
      panel(t),
    );
    await save(t, "March estate");
    check(
      "the same name again is refused as a duplicate and adds nothing",
      panel(t).includes("already exists") && (await listed(t)).length === 1,
      panel(t),
    );
  }
  {
    const t = setup();
    const e = submitEvent(false);
    await t.run("handleFleetSnapshotSubmit")(e);
    check(
      "a submit from some other form is left alone",
      !e.prevented && panel(t) === "",
    );
  }
  {
    const t = setup({ quotaFull: true });
    await save(t, "full");
    check(
      "a browser with no room says so and points at what to do",
      panel(t).includes("no room for another snapshot"),
      panel(t),
    );
  }

  console.log("[deleting a snapshot]");
  {
    const t = setup();
    await save(t, "first");
    await save(t, "second");
    const [a, b] = (await listed(t)).map((s) => s.id);

    await t.run("handleFleetSnapshotDelete")(deleteClick(t, null));
    check(
      "a click that is not on a snapshot's Delete does nothing",
      (await listed(t)).length === 2 && t.run("fleetPendingDelete") === null,
    );

    await t.run("handleFleetSnapshotDelete")(deleteClick(t, a));
    check(
      "the first press only arms that snapshot, and the button says to confirm",
      t.run("fleetPendingDelete") === a &&
        refIn(t, a) === null &&
        (await listed(t)).length === 2 &&
        panel(t).includes("Confirm delete"),
      panel(t),
    );
    await t.run("handleFleetSnapshotDelete")(deleteClick(t, b));
    check(
      "pressing a different snapshot's Delete re-arms for that one and deletes neither",
      t.run("fleetPendingDelete") === b && (await listed(t)).length === 2,
    );
    await t.run("handleFleetSnapshotDelete")(deleteClick(t, b));
    const left = (await listed(t)).map((s) => s.id);
    check(
      "confirming deletes only that snapshot and says so",
      left.length === 1 &&
        left[0] === a &&
        panel(t).includes("Snapshot deleted.") &&
        t.run("fleetPendingDelete") === null,
      panel(t),
    );
    await t.run("handleFleetSnapshotDelete")(deleteClick(t, "gone"));
    await t.run("handleFleetSnapshotDelete")(deleteClick(t, "gone"));
    check(
      "deleting an id that is already gone is harmless: it reports done and the rest are untouched",
      panel(t).includes("Snapshot deleted.") && (await listed(t)).length === 1,
      panel(t),
    );

    // The write that removes it fails: the snapshot must stay, and the panel must say so
    // rather than claim a delete that did not happen.
    t.ctx.localStorage.setItem = () => {
      throw new Error("blocked");
    };
    await t.run("handleFleetSnapshotDelete")(deleteClick(t, a));
    await t.run("handleFleetSnapshotDelete")(deleteClick(t, a));
    check(
      "when the browser refuses the write, it says the snapshot could not be deleted and keeps it",
      panel(t).includes("could not be deleted") &&
        !panel(t).includes("Snapshot deleted.") &&
        (await listed(t)).length === 1,
      panel(t),
    );
  }

  process.exitCode = state.failures ? 1 : 0;
});
