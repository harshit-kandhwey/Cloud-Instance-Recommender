// The AWS Pricing Calculator bulk import: a file only AWS's calculator reads.

// The calculator-import buttons, beside the results when AWS is the only provider.
// With both recommendation types, one button each, so nothing is counted twice.
function renderAWSImportButtons(row, bothTypes) {
  if (bothTypes) {
    row.innerHTML = `
      <button class="btn btn-secondary"${actionAttrs("click", "downloadAWSBulkTemplate", ["l2l"])} title="AWS Pricing Calculator Bulk Import — Like-to-Like instances only">
        🧾 Bulk Import (Like-to-Like)
      </button>
      <button class="btn btn-secondary"${actionAttrs("click", "downloadAWSBulkTemplate", ["optimized"])} title="AWS Pricing Calculator Bulk Import — Optimized instances only">
        🧾 Bulk Import (Optimized)
      </button>
    `;
  } else {
    // Single type: one bulk template button (auto-resolves to the present type)
    row.innerHTML = `
      <button class="btn btn-secondary"${actionAttrs("click", "downloadAWSBulkTemplate")} title="AWS Pricing Calculator Bulk Import (EC2 Instances template)">
        🧾 Bulk Import Template
      </button>
    `;
  }
}

// AWS Pricing Calculator Bulk Template download
// Generates a CSV matching the EC2 Instances BulkUpload Template format.
// type = 'l2l' | 'optimized' — always one type per file to avoid double-counting.
// If omitted and only one type exists, that type is used automatically.
function downloadAWSBulkTemplate(type) {
  if (!processedResults || processedResults.length === 0) {
    showToast(
      "No results to download. Please generate recommendations first.",
      "warning",
    );
    return;
  }

  const sampleRow = processedResults[0];
  const hasL2L = Object.keys(sampleRow).some((k) =>
    k.includes("AWS Like-to-Like Instance"),
  );
  const hasOpt = Object.keys(sampleRow).some((k) =>
    k.includes("AWS Optimized Instance"),
  );

  if (!hasL2L && !hasOpt) {
    showToast(
      "No AWS recommendations found. Please select AWS as a provider and regenerate.",
      "warning",
    );
    return;
  }

  // Resolve which type to use for this file
  const useL2L = type === "l2l" || (!type && hasL2L);
  const useOpt = type === "optimized" || (!type && !hasL2L && hasOpt);

  if (!useL2L && !useOpt) {
    showToast("Unknown bulk template type. Use 'l2l' or 'optimized'.", "error");
    return;
  }

  const bulkHeaders = [
    "Group",
    "Description",
    "AWS Region",
    "Operating System",
    "Instance Type",
    "Tenancy",
    "Number of Instances",
    "Assumed Usage",
    "Usage Type",
    "Purchasing Options",
    "Storage Type",
    "Storage amount per Instance (GB)",
    "Provisioning IOPS per instance (gp3, io1, io2)",
    "EBS Throughput per Instance (Mbps)",
    "Snapshot Frequency",
    "EBS Snapshot amount per Instance (GB/snapshot)",
  ];

  const osSelector = /** @type {HTMLInputElement | null} */ (
    document.querySelector('input[name="targetOS"]:checked')
  );
  const pageOS = osSelector ? osSelector.value : "Linux";

  const rows = [];

  let notCompute = 0;
  let unmatched = 0;
  resultsInPreviewOrder(processedResults).forEach((row) => {
    // The bulk template is an EC2 VM list, so other resources are left out and counted.
    if (!isComputeRow(row)) {
      notCompute++;
      return;
    }
    const vmName = row["VM Name"] || row["Server Name"] || "VM";
    const region = row["AWS Region"] || "";
    const env = row["ENV"] || row["Environment"] || "Default";
    const sanitize = (s) => guardFormula(String(s).replace(/[><&]/g, ""));

    // Per-row OS overrides the page-level default
    const rowOS = (row["OS"] || row["Operating System"] || pageOS).trim();
    const templateOS = rowOS.toLowerCase().includes("windows")
      ? "Windows Server"
      : "Linux";

    // Provisioned disk when the upload carried it; blank otherwise so the
    // calculator applies its own default (Storage Type also left blank — the
    // importer parses it strictly and a guessed value would break the row).
    // Math.ceil: the importer wants integer GB and a passthrough must never
    // under-provision, so any present positive disk floors at 1 GB. Absent or
    // non-positive stays blank ("0" would read as "no volume" to the importer).
    const diskGb = parseFloat(row["Disk (GB)"]);
    const provisionedDiskGb =
      Number.isFinite(diskGb) && diskGb > 0 ? Math.ceil(diskGb) : 0;
    const storageAmount =
      provisionedDiskGb > 0 ? String(provisionedDiskGb) : "";

    const buildRow = (instanceType) => {
      // A placeholder such as "No data available" is not an instance type.
      if (isNoMatchValue(instanceType)) return null;
      return [
        sanitize(env), // Group
        sanitize(vmName), // Description — just the VM name, no type label
        region, // AWS Region
        templateOS, // Operating System (per-row)
        instanceType, // Instance Type
        "Shared Instances", // Tenancy
        "1", // Number of Instances
        "", // Assumed Usage (blank = Always On)
        "Always On", // Usage Type
        "On-Demand", // Purchasing Options
        "", // Storage Type — see above
        storageAmount, // Storage amount per Instance (GB)
        "", // Provisioning IOPS
        "", // EBS Throughput
        "", // Snapshot Frequency
        "", // EBS Snapshot amount
      ];
    };

    const r = buildRow(
      row[useL2L ? "AWS Like-to-Like Instance" : "AWS Optimized Instance"],
    );
    if (r) rows.push(r);
    else unmatched++;
  });

  if (notCompute > 0) {
    showToast(
      `${notCompute} row${notCompute === 1 ? " that is" : "s that are"} not compute ${notCompute === 1 ? "was" : "were"} left out of the bulk template.`,
      "info",
    );
  }

  if (unmatched > 0) {
    showToast(
      `${unmatched} row${unmatched === 1 ? "" : "s"} with no matching AWS instance ${unmatched === 1 ? "was" : "were"} left out of the bulk template.`,
      "warning",
    );
  }

  if (rows.length === 0) {
    showToast(
      "No valid AWS instance recommendations to export. Check that your results contain successful matches.",
      "warning",
    );
    return;
  }

  const escapeCell = (v) => {
    const safe = guardFormula(v);
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };

  const csvContent = [
    bulkHeaders.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(",")),
  ].join("\n");

  const suffix = useL2L ? "like_to_like" : "optimized";
  // No BOM: this file is fed to the AWS Pricing Calculator's bulk import, not
  // opened in Excel, and a BOM would corrupt the first header it reads
  downloadCsv(
    csvContent,
    exportFilename(`aws_pricing_calculator_bulk_${suffix}`, "csv"),
    { bom: false },
  );
}
