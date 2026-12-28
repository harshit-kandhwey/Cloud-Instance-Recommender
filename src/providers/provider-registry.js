// The one registry of what differs between cloud providers. Each provider declares
// itself in src/providers/{id}/{id}-profile.js; core modules ask here and never name a
// provider. Profiles load on every page, whichever providers' data the page loads, so
// they may name provider globals only inside functions.

const Providers = (() => {
  const profiles = [];
  // Own keys only: an id can come from a result column or a stored value.
  const byId = Object.create(null);

  return {
    // Registration order is the order providers are listed and tried in.
    register(profile) {
      profiles.push(profile);
      byId[profile.id] = profile;
    },
    all: () => profiles.slice(),
    ids: () => profiles.map((p) => p.id),
    find: (id) => byId[id] || null,
    // The providers' own filter controls, optionally one group of them.
    filters: (group) =>
      profiles
        .flatMap((p) => p.filters || [])
        .filter((f) => !group || f.group === group),
    // The provider's result-column prefix and data-global prefix.
    prefix: (id) => String(id).toUpperCase(),
    // {P}_{name}, set by the provider's data manifest. undefined until it loads.
    data: (id, name) => window[`${String(id).toUpperCase()}_${name}`],
    label: (id) => byId[id]?.label || String(id),
  };
})();

window.Providers = Providers;
