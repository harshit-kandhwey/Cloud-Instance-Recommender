// Sizes a managed database row against one provider's {P}_DATABASE data. What differs
// between providers is in that data: ordered class lists or custom-shape limits, storage
// limits, notes, and why an engine is not offered. No price reaches this file.

const DATABASE_DATA_FORMAT = 1;

const DATABASE_ENGINE_LABELS = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  sqlserver: "SQL Server",
};

const DATABASE_NOTE =
  "Ranked on instance compute only. Storage, IOPS and backup are not ranked; IOPS, connection limits, engine version and extensions are not checked. Burstable classes are not considered. Processor, Graviton/ARM and architecture restrictions apply where the compute catalogue gives a class's processor: a class it does not list is then left out, and where it lists none of them the restriction is not applied and the row's reason says so. Other family filters, exclusions and rules are not applied";

function ownValue(object, key) {
  return object && Object.prototype.hasOwnProperty.call(object, key)
    ? object[key]
    : undefined;
}

// The run's processor and architecture restrictions as a test of one class, or null
// when there are none. A class's processor is known only where the profile names the
// compute type it is called after and the catalogue lists it; anything else is
// "unknown", never inferred from the name.
function databaseRestriction(selector, options) {
  const id = selector.getProviderName().toLowerCase();
  const profile = Providers.find(id);
  const wanted = options.restrictProcessorManufacturers
    ? Providers.filters("processors")
        .filter((f) => profile.filters.includes(f))
        .flatMap((f) => options[f.option] || [])
        .map((p) => p.split(" ")[0].toLowerCase())
    : [];
  const noArm =
    Boolean(
      profile.armExcludeType === "Graviton"
        ? options.excludeGraviton
        : options.excludeARM,
    ) ||
    (options.excludeTypes || []).some(
      (t) =>
        ["graviton", "arm"].includes(selector._typeTokenName(t)) &&
        selector._typeTokenAppliesTo(t, id),
    );
  const only = options.architectureOnly || "";
  if (!wanted.length && !noArm && !only) return null;

  const specs = Providers.data(id, "SPECS")?.compute;
  const mapping = selector.getFieldMappings();
  const label = [
    wanted.length ? "processor manufacturer" : "",
    noArm ? "Graviton/ARM exclusion" : "",
    only ? `${only} only` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const test = (name) => {
    const spec = ownValue(specs, profile.databaseComputeType?.(name) || "");
    const processor = String(spec?.[mapping.processor] || "").toLowerCase();
    const arch = spec
      ? selector.architectureOf({ isGraviton: spec[mapping.isGraviton] })
      : "";
    if (
      (processor &&
        wanted.length &&
        !wanted.some((w) => processor.startsWith(w))) ||
      (noArm && arch === "ARM") ||
      (only && arch && arch !== only)
    ) {
      return "blocked";
    }
    return (wanted.length && !processor) || ((noArm || only) && !arch)
      ? "unknown"
      : "ok";
  };
  return { label, test };
}

// The smallest custom shape meeting the request within the published limits.
function pickCustomShape(shape, cpu, memory) {
  const step = shape.stepMiB / 1024;
  for (let v = 1; v <= shape.maxVcpus; v += v === 1 ? 1 : 2) {
    if (v < cpu) continue;
    const floor = Math.max(memory, v * shape.minPerVcpu, shape.minMiB / 1024);
    const gib = Math.ceil(floor / step - 1e-9) * step;
    if (gib <= v * shape.maxPerVcpu) {
      return {
        name: `db-custom-${v}-${Math.round(gib * 1024)}`,
        vCpus: v,
        memory: gib,
      };
    }
  }
  return null;
}

/**
 * @param {any} data a provider's {P}_DATABASE
 * @param {{ region: string, engine: string, edition: string, ha: boolean,
 *   storageGB: number, unknownRegion?: string }} request
 * @param {number} cpu
 * @param {number} memory
 * @param {{ label: string, test: (name: string) => string } | null} [restriction]
 * @returns {{ name?: string, vCpus?: number, memory?: number, note?: string,
 *   why?: string }}
 */
function sizeDatabase(data, request, cpu, memory, restriction) {
  if (!data || data.format !== DATABASE_DATA_FORMAT) {
    return {
      why: "Database data is not loaded — reload the page while online and run again",
    };
  }
  const { engine, edition, ha, region } = request;
  const key = edition ? `${engine}|${edition}` : engine;
  const label = `${DATABASE_ENGINE_LABELS[engine]}${edition ? ` ${edition[0].toUpperCase()}${edition.slice(1)}` : ""}`;
  const offer = ownValue(data.offers, key);
  if (!offer) {
    return {
      why: ownValue(data.unsupported, key) || `${label} is not offered`,
    };
  }
  if (request.unknownRegion) {
    return { why: `Region "${request.unknownRegion}" is not recognised` };
  }
  const here = ownValue(offer.regions, region);
  if (!here) return { why: `${label} is not offered in this region` };
  const list = ownValue(here, ha ? "ha" : "single");
  if (list === undefined) {
    return {
      why: ha
        ? `High availability is not offered for ${label} in this region`
        : `${label} is offered only with high availability in this region`,
    };
  }
  const note = [offer.note, ha ? offer.haNote : ""].filter(Boolean).join(". ");
  const overStorage = (limit) => ({
    why: `Storage of ${request.storageGB} GB is over the ${limit} GB maximum`,
  });

  const unchecked = () =>
    [
      note,
      `Not applied: ${restriction?.label}, because the class's processor is not in the data`,
    ]
      .filter(Boolean)
      .join(". ");

  if (offer.shape) {
    if (request.storageGB > offer.maxStorage) {
      return overStorage(offer.maxStorage);
    }
    const pick = pickCustomShape(offer.shape, cpu, memory);
    if (!pick) {
      return { why: `No custom size reaches ${cpu} vCPU / ${memory} GiB` };
    }
    // A custom size is named after no compute type, so it is never checked.
    return { ...pick, note: restriction ? unchecked() : note };
  }

  // Cheapest first, so the first that holds the request is the pick.
  let largestStorage = 0;
  let fitsSize = false;
  let blocked = false;
  // With no processor known for any class listed, the restriction cannot be applied.
  // With some known, only a class known to meet it is taken: falling back to an
  // unlisted one would pick whatever odd size the catalogue happens to lack.
  const checkable =
    restriction &&
    data.lists[list].some(
      (i) => restriction.test(data.classes[i][0]) !== "unknown",
    );
  for (const index of data.lists[list]) {
    const [name, vCpus, gib, ownMax] = data.classes[index];
    if (vCpus < cpu || gib < memory) continue;
    fitsSize = true;
    const maxStorage = ownMax || offer.maxStorage;
    largestStorage = Math.max(largestStorage, maxStorage);
    if (request.storageGB > maxStorage) continue;
    if (checkable && restriction.test(name) !== "ok") {
      blocked = true;
      continue;
    }
    const said = restriction && !checkable ? unchecked() : note;
    return { name, vCpus, memory: gib, note: said };
  }
  if (blocked) {
    return {
      why: `No class reaching ${cpu} vCPU / ${memory} GiB is known to meet the restriction: ${restriction?.label}`,
    };
  }
  return fitsSize
    ? overStorage(largestStorage)
    : { why: `No class reaches ${cpu} vCPU / ${memory} GiB` };
}

// One pass of a database row: like-to-like, or optimized on CPU alone. The columns are
// written in a VM row's order: CSV headers come from the first row, whatever it is.
function writeDatabasePick(result, prefix, pick, reason, trace, impact) {
  result[`${prefix} Instance`] = pick.name || "No data available";
  result[`${prefix} Family`] = pick.name ? "Database" : "N/A";
  result[`${prefix} vCPUs`] = pick.name ? pick.vCpus : "N/A";
  result[`${prefix} Memory (GiB)`] = pick.name ? pick.memory : "N/A";
  result[`${prefix} Architecture`] = "N/A";
  impact?.();
  writeExplanation(
    result,
    prefix,
    null,
    pick.name ? [reason, pick.note].filter(Boolean).join(". ") : pick.why,
    trace,
  );
}

// Fetches the database data of each provider a run with database rows names. A script
// that fails leaves the rows unsized with that reason.
async function loadDatabaseData(rows, providers) {
  if (typeof document === "undefined" || !rows.some(isDatabaseRow)) return;
  await Promise.all(
    providers
      .filter((id) => !Providers.data(id, "DATABASE"))
      .map(
        (id) =>
          new Promise((resolve) => {
            const script = document.createElement("script");
            const timer = setTimeout(done, 15000);
            function done() {
              clearTimeout(timer);
              resolve(undefined);
            }
            script.src = `src/providers/${id}/database/database-data.js`;
            script.onload = done;
            script.onerror = () => {
              script.remove();
              done();
            };
            document.head.appendChild(script);
          }),
      ),
  );
}
