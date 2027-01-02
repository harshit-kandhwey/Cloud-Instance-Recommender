// UI shell: page initialization (DOMContentLoaded), sticky generate
// button, section toggles, and accessibility enhancements.

// ─── Sticky floating Generate button ──────────────────────────────────────────
function setupStickyGenerate() {
  const originalBtn = document.querySelector(".generate-btn");
  if (!originalBtn) return;

  const bar = document.createElement("div");
  bar.id = "_stickyGenerateBar";
  bar.innerHTML = `<button class="btn btn-primary inl-c18bacbd"${actionAttrs("click", "generateRecommendations")}>Generate Recommendations</button>`;
  bar.style.display = "none";
  document.body.appendChild(bar);

  const observer = new IntersectionObserver(
    ([entry]) => {
      bar.style.display = entry.isIntersecting ? "none" : "block";
    },
    { threshold: 0.1 },
  );
  observer.observe(originalBtn);
}

// ─── Current section in the side menu ─────────────────────────────────────────
// The lowest section past the top quarter of the window; cards side by side keep the first.
function setupRailSpy() {
  const links = [...document.querySelectorAll('.rail a[href^="#"]')];
  if (!links.length) return;

  const sync = () => {
    let current = null;
    let lowest = -Infinity;
    for (const link of links) {
      const target = document.getElementById(
        String(link.getAttribute("href")).slice(1),
      );
      if (!target || target.closest("[hidden]")) continue;
      current = current || link;
      const { top } = target.getBoundingClientRect();
      if (top <= window.innerHeight / 4 && top > lowest) {
        current = link;
        lowest = top;
      }
    }
    for (const link of links) {
      if (link === current) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  };
  window.addEventListener("scroll", sync, { passive: true });
  sync();
}

// ─── Steps: one stage of the page at a time ───────────────────────────────────
// A page opts in with body.stepped. Panes are only hidden, so every control keeps
// its state and its listeners.
function setupSteps() {
  const main = document.getElementById("main");
  if (!main || !document.body.classList.contains("stepped")) return;
  const steps = [
    ["Upload", ".upload-stage"],
    ["Options", ".stage-course"],
    ["Results", ".stage-arrive"],
    ["History and storage", ".band"],
  ].map(([label, selector]) => ({
    label,
    pane: /** @type {HTMLElement} */ (main.querySelector(selector)),
  }));

  const bar = document.createElement("nav");
  bar.className = "steps";
  bar.setAttribute("aria-label", "Steps");
  const button = (text, className, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
  };
  const show = (index) => {
    // The floating button counts too: it hides once the pane's own button shows.
    const held = [
      ...steps.map((s) => s.pane),
      document.getElementById("_stickyGenerateBar"),
    ].some((el) => el?.contains(document.activeElement));
    steps.forEach((step, i) => {
      step.pane.hidden = i !== index;
      if (i === index) bar.children[i].setAttribute("aria-current", "step");
      else bar.children[i].removeAttribute("aria-current");
    });
    // A control that just hid with its step would leave the keyboard nowhere.
    if (held && !steps[index].pane.contains(document.activeElement))
      /** @type {HTMLElement} */ (bar.children[index]).focus();
    window.scrollTo(0, 0);
    window.dispatchEvent(new Event("scroll"));
  };

  steps.forEach(({ label, pane }, i) => {
    bar.appendChild(button(`${i + 1}  ${label}`, "step", () => show(i)));
    // The last pane is a side view, not part of the sequence.
    if (i > 2) return;
    const foot = document.createElement("div");
    foot.className = "step-foot";
    if (i > 0)
      foot.appendChild(button("Back", "btn btn-secondary", () => show(i - 1)));
    if (i < 2)
      foot.appendChild(
        button(`Next: ${steps[i + 1].label}`, "btn btn-primary", () =>
          show(i + 1),
        ),
      );
    pane.appendChild(foot);
  });
  const title = main.querySelector(".hero");
  if (title) title.after(bar);
  else main.prepend(bar);

  // Only a run that passed its checks moves on; a refused one leaves the controls in view.
  document.addEventListener("cir:run-start", () => {
    if (steps[2].pane.hidden) show(2);
  });

  // A menu link may point at a pane that is not showing.
  document.addEventListener(
    "click",
    (event) => {
      const el = /** @type {Element} */ (event.target);
      const href = el.closest('a[href^="#"]')?.getAttribute("href");
      const target = href && document.getElementById(href.slice(1));
      const index = steps.findIndex((s) => target && s.pane.contains(target));
      if (index >= 0) show(index);
    },
    true,
  );

  const linked = () => document.getElementById(location.hash.slice(1));
  const stepOf = (target) =>
    steps.findIndex((s) => target && s.pane.contains(target));
  const follow = () => {
    const target = linked();
    const index = location.hash ? stepOf(target) : 0;
    // A menu click has already shown the pane, and showing it again would undo its scroll.
    if (index < 0 || !steps[index].pane.hidden) return;
    show(index);
    target?.scrollIntoView();
  };
  window.addEventListener("hashchange", follow);
  show(Math.max(stepOf(linked()), 0));
  if (location.hash) linked()?.scrollIntoView();
}

// ─── Folding the side menu ────────────────────────────────────────────────────
function setupRailToggle() {
  const rail = document.querySelector(".framed .rail");
  if (!rail) return;

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "rail-toggle";
  const sync = (closed) => {
    document.body.classList.toggle("rail-closed", closed);
    toggle.textContent = closed ? "»" : "« Hide menu";
    toggle.setAttribute("aria-expanded", String(!closed));
    toggle.setAttribute("aria-label", closed ? "Show menu" : "Hide menu");
  };
  toggle.addEventListener("click", () =>
    sync(!document.body.classList.contains("rail-closed")),
  );
  sync(false);
  rail.prepend(toggle);
}

// ─── Back to top ──────────────────────────────────────────────────────────────
// Bottom-LEFT to keep clear of the other fixed elements: toast stack
// (bottom-right, z 9999) and sticky Generate bar (bottom-centre). This button is
// z 998, below the toasts.
function setupBackToTop() {
  if (!document.body) return;

  const button = document.createElement("button");
  button.id = "_backToTop";
  button.type = "button";
  button.setAttribute("aria-label", "Back to top");
  button.title = "Back to top";
  button.textContent = "↑";
  Object.assign(button.style, {
    position: "fixed",
    bottom: "20px",
    left: "20px",
    zIndex: "998",
    display: "none",
    width: "42px",
    height: "42px",
    borderRadius: "50%",
    border: "1px solid var(--border-slate)",
    background: "var(--surface)",
    color: "var(--text-body)",
    fontSize: "1.1rem",
    cursor: "pointer",
    boxShadow: "0 4px 12px rgba(0,0,0,0.18)",
  });
  button.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.body.appendChild(button);

  const sync = () => {
    button.style.display = window.scrollY > 400 ? "block" : "none";
  };
  window.addEventListener("scroll", sync, { passive: true });
  sync();
}

// ─── Data freshness badge ─────────────────────────────────────────────────────
// Populate the header's #dataFreshness element from the loaded provider manifests'
// {P}_DATA_DATE globals (set synchronously by the deferred data scripts, which run
// before this one). Shows one date when the loaded providers agree — the norm,
// split-data stamps every region with the single monolith date — and a per-provider
// breakdown when they differ. Only providers whose manifest actually loaded appear,
// so each page shows exactly its own data's vintage.
function renderDataFreshness() {
  const el = document.getElementById("dataFreshness");
  if (!el) return;
  const loaded = Providers.all()
    .map((p) => [p.label, Providers.data(p.id, "DATA_DATE")])
    .filter(([, date]) => date);
  if (!loaded.length) {
    el.textContent = "";
    el.hidden = true;
    return;
  }
  const dates = [...new Set(loaded.map(([, date]) => date))];
  const label =
    dates.length === 1
      ? dates[0]
      : loaded.map(([name, date]) => `${name} ${date}`).join(" · ");
  const prices = priceDateLabel();
  el.textContent = `Instance data updated ${label}${prices ? ` · prices ${prices}` : ""}`;
  el.title =
    "Snapshot date of the instance specs this tool ranks on, refreshed by the data pipeline. A price date appears when the prices are older.";
  el.hidden = false;
}

document.addEventListener("DOMContentLoaded", function () {
  // Surface the loaded data's vintage in the header
  renderDataFreshness();

  // Collapse/expand state first, so enhanceAccessibility reads the settled
  // aria-expanded rather than the markup's default
  restoreSectionStates();

  // Keyboard + screen-reader affordances for interactive elements
  enhanceAccessibility();

  // Sticky floating generate button
  setupStickyGenerate();

  // Back-to-top affordance for the long results view
  setupBackToTop();

  setupRailSpy();

  setupSteps();

  setupRailToggle();

  document.body.classList.add("steps-ready");

  // Start watching for data readiness; auto-fires any queued generate request
  watchForDataThenRun();

  // Load provider-specific data if available
  loadProviderSpecificData();

  // Check if modular selector system is available
  if (typeof InstanceSelectorFactory === "undefined") {
    console.warn(
      "⚠ Modular Instance Selector System not found. Please include the selector files.",
    );
  }

  // Add file upload event handler
  const fileInput = document.getElementById("csvFile");
  if (fileInput) {
    fileInput.addEventListener("change", handleFileUpload);
    setupFileDragAndDrop(fileInput);
  }

  // The paste control is rendered rather than written into each page, so the
  // four pages cannot drift apart in what it offers
  renderPasteControl();

  // Anything already remembered from a previous visit should be visible on
  // arrival — it will be applied on the next matching upload either way
  renderSavedMappings();

  renderSampleGallery();

  renderCalculatorLinks();

  // Initialize range inputs
  updateCpuRanges();
  updateMemoryRanges();

  // Load usage statistics
  loadUsageStatistics();

  // Initialize optimization controls
  toggleOptimizationMode();

  // Initialize ALL provider filter controls
  initializeAllProviderFilters();

  // Initialize recommendation type handlers
  initializeRecommendationTypeHandlers();
});

// Initialize all provider filter controls
function initializeAllProviderFilters() {
  for (const profile of Providers.all()) {
    try {
      profile.initFilters();
    } catch (error) {
      console.error(`✗ Error initializing ${profile.label} filters:`, error);
    }
  }
}

// Load provider-specific data
function loadProviderSpecificData() {
  for (const profile of Providers.all()) {
    const { excludeTypes, families } = profile.filterData();
    if (excludeTypes) excludeTypesData[profile.id] = excludeTypes;
    if (families) familyData[profile.id] = families;
  }
}

// Initialize recommendation type handlers
function initializeRecommendationTypeHandlers() {
  const recommendationTypeInputs = document.querySelectorAll(
    'input[name="recommendationType"]',
  );
  recommendationTypeInputs.forEach((input) => {
    input.addEventListener("change", handleRecommendationTypeChange);
  });

  // Trigger initial setup
  handleRecommendationTypeChange();
}

// ─── Section collapse state ───────────────────────────────────────────────────
// Rarely-used sections, and any filled by script after first paint, start
// collapsed; each then remembers the user's last choice. Keyed by
// `data-section-id`, NOT heading text — keying off rendered copy
// would discard saved state (and drop the default) whenever a heading is renamed.
const SECTIONS_STORAGE_KEY = STORAGE_KEYS.sections;

// The ids of the sections that start collapsed. Only headers carrying
// `data-on-click="toggleSection"` are collapsible at all.
const DEFAULT_COLLAPSED_SECTIONS = [
  "custom-rules",
  "sizing-policy",
  "sample-template",
  "advanced-filters",
];

// Falls back to the heading text so a section without an id still persists
// (it just inherits the old fragility).
function sectionKey(header) {
  const id = header.getAttribute && header.getAttribute("data-section-id");
  if (id) return id;
  const title = header.querySelector && header.querySelector(".section-title");
  return title ? title.textContent.replace(/\s+/g, " ").trim() : "";
}

function loadSectionStates() {
  const forPage = safeMapGet(
    readStoredObject(SECTIONS_STORAGE_KEY),
    currentSourcePage(),
  );
  return isPlainObject(forPage) ? forPage : {};
}

function saveSectionState(key, collapsed) {
  if (!key) return;
  try {
    const all = readStoredObject(SECTIONS_STORAGE_KEY);
    const page = currentSourcePage();
    const stored = safeMapGet(all, page);
    const forPage = isPlainObject(stored) ? stored : {};
    forPage[key] = collapsed ? "collapsed" : "open";
    all[page] = forPage;
    localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(all));
  } catch (e) {
    console.warn("Could not persist section state:", e);
  }
}

// Applies the remembered state, falling back to the defaults on a first visit.
// A section the user has opened stays open even if it is a default-collapsed one.
function restoreSectionStates() {
  const saved = loadSectionStates();
  document
    .querySelectorAll('.section-header[data-on-click="toggleSection"]')
    .forEach((header) => {
      const section = header.parentElement;
      if (!section) return;
      const key = sectionKey(header);
      const remembered = key ? saved[key] : undefined;
      const collapsed =
        remembered !== undefined
          ? remembered === "collapsed"
          : DEFAULT_COLLAPSED_SECTIONS.includes(key);

      section.classList.toggle("collapsed", collapsed);
      header.setAttribute("aria-expanded", collapsed ? "false" : "true");
    });
}

// Toggle section collapse
function toggleSection(header) {
  const section = header.parentElement;
  section.classList.toggle("collapsed");
  const collapsed = section.classList.contains("collapsed");
  header.setAttribute("aria-expanded", collapsed ? "false" : "true");
  saveSectionState(sectionKey(header), collapsed);
}

// Makes the clickable-div section headers keyboard-operable and wires the
// dynamic status areas as live regions. Runs once on DOMContentLoaded.
function enhanceAccessibility() {
  /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll('.section-header[data-on-click="toggleSection"]')
  ).forEach((header) => {
    header.setAttribute("role", "button");
    header.setAttribute("tabindex", "0");
    const section = header.parentElement;
    header.setAttribute(
      "aria-expanded",
      section && section.classList.contains("collapsed") ? "false" : "true",
    );
    header.addEventListener(
      "keydown",
      /** @param {KeyboardEvent} event */ (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          header.click();
        }
      },
    );
  });

  // A jump link (the header's Rules, the section menu) must land on an open panel. Not
  // saved: a stored "open" would bring the layout shift back on every later visit.
  const openSection = (id) => {
    const section = document.getElementById(id);
    if (!section) return;
    section.classList.remove("collapsed");
    section
      .querySelector(".section-header")
      ?.setAttribute("aria-expanded", "true");
  };
  document.querySelectorAll('a[href="#customRulesSection"]').forEach((link) => {
    link.addEventListener("click", () => openSection("customRulesSection"));
  });
  document.querySelectorAll(".rail a").forEach((link) => {
    link.addEventListener("click", () =>
      openSection((link.getAttribute("href") || "").slice(1)),
    );
  });

  const fileStatus = document.getElementById("fileStatus");
  if (fileStatus) fileStatus.setAttribute("aria-live", "polite");
  const progressText = document.getElementById("progressText");
  if (progressText) progressText.setAttribute("aria-live", "polite");
}
