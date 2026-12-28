// Ingestion: file upload (CSV/xlsx), parsing, column auto-mapping,
// mapping panel, and MB→GB unit conversion.

// Download sample CSV
function downloadSampleCSV() {
  const csvContent = `VM Name,App Name,CPU Count,Memory (GB),CPU Utilization,Memory Utilization,AWS Region,Azure Region,GCP Region,ENV,OS,Workload,Compliance,AWS Min Gen,Azure Min Gen,GCP Min Gen,Exclude,Include Only,Current Instance Type
web-server-01,Storefront,4,16,45,60,us-east-1,East US,us-central1-a,Production,Linux,Web Server,,,,,,,m5.xlarge
db-server-02,Billing,8,32,70,80,us-west-2,West US 2,us-west1-b,Production,Windows,Database,PCI,,,,"Burstable,GPU",,m5.2xlarge
app-server-03,Billing,2,8,35,45,eu-west-1,North Europe,europe-west1-c,Dev,Linux,General,,,,,,,t3.large
cache-server-04,Storefront,2,4,25,30,us-east-1,East US,us-central1-a,Staging,Linux,Cache,,,,,Burstable,,t3.medium
api-server-05,Storefront,4,8,65,55,us-west-1,West US,us-west1-b,Production,Linux,Web Server,,6,4,n4,,,c5.xlarge
microservice-06,Analytics,1,2,15,20,us-east-1,East US,us-central1-a,Dev,Linux,General,,,,,,"m5,c5",t3.small
worker-node-07,Analytics,8,16,85,75,us-west-2,West US 2,us-west1-b,Production,Linux,ML/AI,HIPAA,7,5,n4,,,c5.2xlarge
frontend-08,Storefront,2,4,40,50,eu-west-1,North Europe,europe-west1-c,Staging,Windows,Web Server,,,,,,,t3.medium`;

  downloadCsv(csvContent, "sample_instance_data.csv");
}

// Handle file upload
function handleFileUpload(event) {
  const file = event.target.files[0];
  if (!file) return;

  ingestFile(file);
}

const MAX_UPLOAD_SIZE = 10 * 1024 * 1024;

// What one inventory may hold. Generous for a real estate; they exist so a file that is
// not one (a database dump, a workbook that expands from a few megabytes to gigabytes) is
// refused at once instead of freezing the tab while it is parsed.
const MAX_INVENTORY_ROWS = 100000;
const MAX_INVENTORY_COLUMNS = 500;
const MAX_XLSX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

// The refusal for a file over the row or column limit, or null when it fits.
function inventoryLimitMessage(rowCount, columnCount) {
  if (rowCount > MAX_INVENTORY_ROWS) {
    return `This file has ${rowCount.toLocaleString("en-US")} rows; the limit is ${MAX_INVENTORY_ROWS.toLocaleString("en-US")}. Split it and upload the parts separately.`;
  }
  if (columnCount > MAX_INVENTORY_COLUMNS) {
    return `This file has ${columnCount.toLocaleString("en-US")} columns; the limit is ${MAX_INVENTORY_COLUMNS}. Remove the columns that are not inventory data and upload it again.`;
  }
  return null;
}

// Whether a UTF-16 code unit is one of the characters String.prototype.trim removes.
function isTrimmedChar(c) {
  return (
    c === 32 ||
    (c >= 9 && c <= 13) ||
    c === 160 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

// How many non-blank records a delimited text holds, in one pass and without building
// them. It follows splitRecords: a newline ends a record only outside quotes, so a
// multi-line quoted cell is one record, and a blank line is not one. The newline that
// ends the last line starts nothing. Counting physical lines instead would refuse a
// valid file, and name the wrong number.
function countCsvRecords(text) {
  let count = 0;
  let inQuotes = false;
  let hasContent = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 34) {
      if (inQuotes && text.charCodeAt(i + 1) === 34) i++;
      else inQuotes = !inQuotes;
      hasContent = true;
    } else if ((c === 10 || c === 13) && !inQuotes) {
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      if (hasContent) count++;
      hasContent = false;
    } else if (!hasContent && !isTrimmedChar(c)) {
      hasContent = true;
    }
  }
  return hasContent ? count + 1 : count;
}

// The total uncompressed size a ZIP's central directory declares, Infinity when an
// entry needs ZIP64, or null when the bytes are not a ZIP this can walk. A declared
// size can be false, so this is a refusal before the parser allocates, not a proof.
function zipDeclaredUncompressedBytes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tail = Math.max(0, bytes.length - 22 - 65535);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= tail; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entries = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  let total = 0;
  for (let n = 0; n < entries; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
      return null;
    }
    const size = view.getUint32(at + 24, true);
    if (size === 0xffffffff) return Infinity;
    total += size;
    at +=
      46 +
      view.getUint16(at + 28, true) +
      view.getUint16(at + 30, true) +
      view.getUint16(at + 32, true);
  }
  return total;
}

function showUploadError(message) {
  const fileStatus = document.getElementById("fileStatus");
  if (!fileStatus) return;
  fileStatus.className = "alert alert-warning";
  fileStatus.innerHTML = `⚠️ ${escapeHtml(message)}`;
  fileStatus.classList.remove("hidden");
}

// Drag-and-drop onto the upload box. The document-wide preventDefault matters:
// without it a drop that misses the zone makes the browser navigate to the file.
function setupFileDragAndDrop(fileInput) {
  const dropZone = fileInput.closest(".file-upload") || fileInput.parentElement;
  if (!dropZone) return;

  const stop = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  ["dragenter", "dragover", "dragleave", "drop"].forEach((event) => {
    dropZone.addEventListener(event, stop);
    document.body.addEventListener(event, stop);
  });

  ["dragenter", "dragover"].forEach((event) =>
    dropZone.addEventListener(event, () => dropZone.classList.add("dragover")),
  );
  ["dragleave", "drop"].forEach((event) =>
    dropZone.addEventListener(event, () =>
      dropZone.classList.remove("dragover"),
    ),
  );

  dropZone.addEventListener("drop", (e) => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;

    // No extension gate here: ingestFile decides by content, so a workbook
    // whose name doesn't end in .xlsx is still accepted, and anything that
    // isn't a spreadsheet is refused there with a specific reason.
    const file = files[0];

    // Route through the input so the change handler stays the only entry point
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    fileInput.files = dataTransfer.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// The first SheetJS release with both read-path fixes (CVE-2024-22363 landed in 0.20.2).
const XLSX_MIN_VERSION = [0, 20, 2];

// What window.XLSX must be before an untrusted file is read through it: a parser
// that is not a styling fork (those define style_version) and is at least the
// fixed release. A version that cannot be read fails closed.
function xlsxParserIsSafe(lib) {
  if (!lib || typeof lib.read !== "function") return false;
  if (lib.style_version != null) return false;
  const parts = String(lib.version || "")
    .split(".")
    .map((n) => Number.parseInt(n, 10));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return false;
  for (let i = 0; i < 3; i++) {
    if (parts[i] !== XLSX_MIN_VERSION[i]) return parts[i] > XLSX_MIN_VERSION[i];
  }
  return true;
}

// Loads the vendored SheetJS parser on first use only (~900KB; Excel uploads
// are rare). "js/vendor/..." is relative to the PAGE (repo root), not
// to this module's own location — a <script src> path always resolves
// against the document, so this literal must track wherever the calling
// page actually sits, not where ingest.js is.
//
// SECURITY — only the pinned full build parses: older SheetJS lines and their
// forks lack the read-path fixes for CVE-2023-30533 (prototype pollution) and
// CVE-2024-22363 (ReDoS). An `if (window.XLSX)` guard would trust whatever set
// the global, so capture this build's own reference and read through THAT.
function ensureXlsxLoaded() {
  if (window._xlsxParser) return Promise.resolve();
  if (!window._xlsxLoadPromise) {
    window._xlsxLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "js/vendor/xlsx.full.min.js";
      script.onload = () => {
        // Whatever the global held before, the parser is this build, and it is
        // checked to be.
        if (!xlsxParserIsSafe(window.XLSX)) {
          window._xlsxLoadPromise = null;
          reject(
            new Error(
              "The Excel parser failed its integrity check (js/vendor/xlsx.full.min.js)",
            ),
          );
          return;
        }
        window._xlsxParser = window.XLSX;
        resolve(undefined);
      };
      script.onerror = () => {
        window._xlsxLoadPromise = null;
        reject(
          new Error(
            "Could not load the Excel parser (js/vendor/xlsx.full.min.js)",
          ),
        );
      };
      document.head.appendChild(script);
    });
  }
  return window._xlsxLoadPromise;
}

// What a file actually IS, from its first bytes — the extension is a claim, not
// evidence. A .xlsx is a ZIP; a workbook renamed .csv would otherwise be read as
// text and silently parsed into garbage rows.
// Returns "excel" | "legacy-excel" | "binary" | "text", or "unknown" when the
// bytes could not be read (callers then fall back to the extension).
function sniffFileKind(head) {
  if (!head || !head.length) return "unknown";
  const startsWith = (...bytes) => bytes.every((b, i) => head[i] === b);

  // ZIP local-file header ("PK\x03\x04") — every .xlsx is a ZIP container
  if (startsWith(0x50, 0x4b, 0x03, 0x04)) return "excel";
  // OLE2 compound file — a legacy .xls, which SheetJS's full build can read but
  // which users are better off re-saving
  if (startsWith(0xd0, 0xcf, 0x11, 0xe0)) return "legacy-excel";

  // Formats whose signature is entirely printable would survive the control-
  // character test below and be handed to the CSV parser as text.
  if (startsWith(0x25, 0x50, 0x44, 0x46, 0x2d)) return "binary"; // "%PDF-"
  if (startsWith(0x7b, 0x5c, 0x72, 0x74, 0x66)) return "binary"; // "{\rtf"
  if (startsWith(0x47, 0x49, 0x46, 0x38)) return "binary"; // "GIF8"
  // JPEG's high bytes are not control characters, and the length bytes that
  // follow are not reliably zero, so it needs naming too
  if (startsWith(0xff, 0xd8, 0xff)) return "binary"; // JPEG

  // Any C0 control character other than tab/CR/LF means this is not text. NUL is
  // the obvious case, but a NUL test alone is not a text test: a real PNG
  // (89 50 4E 47 0D 0A 1A 0A) has none, and only its 0x1A gives it away.
  const TEXT_CONTROLS = [0x09, 0x0a, 0x0d];
  if (head.some((b) => b < 0x20 && !TEXT_CONTROLS.includes(b))) return "binary";

  // High bytes are fine — a UTF-8 BOM or a non-ASCII VM name is still text
  return "text";
}

// A spreadsheet writes 16384 as "16,384" with a thousands separator — RVTools
// does this for Memory in every export seen. parseFloat("16,384") === 16 (a
// plausible wrong answer, not NaN): a 16 GiB VM's MiB / 1024 then arrives as
// 0.02 GB, sizing every machine to the smallest instance, and nothing catches it
// (0.02 isn't zero, and the median stays below the MiB threshold). Strip only
// strictly-grouped thousands: "1,234" / "1,234,567.8" are unambiguous; "3,5" is
// left alone (three and a half in much of the world — guessing a locale starts
// this class of bug).
const GROUPED_THOUSANDS = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/;

function normalizeCellValue(value) {
  const text = String(value ?? "").trim();
  return GROUPED_THOUSANDS.test(text) ? text.replace(/,/g, "") : text;
}

// Rows are built by header NAME, so two identically-named columns collapse into
// one (the later silently overwrites the earlier) and the mapping panel offers
// two entries that are secretly the same column. Rename repeats so nothing is
// lost and the panel's choice is real. Blank headers name no column — left alone.
function dedupeHeaders(headers) {
  const used = new Set();
  // Where each repeated name's numbering resumes: restarting at 2 is quadratic.
  const next = new Map();
  return headers.map((header) => {
    if (!header) return header;
    if (!used.has(header)) {
      used.add(header);
      return header;
    }
    let n = next.get(header) || 2;
    while (used.has(`${header} (${n})`)) n++;
    next.set(header, n + 1);
    const unique = `${header} (${n})`;
    used.add(unique);
    return unique;
  });
}

async function readFileHead(file, bytes = 8) {
  if (typeof file.slice !== "function") return null;
  try {
    return new Uint8Array(await file.slice(0, bytes).arrayBuffer());
  } catch {
    return null;
  }
}

// Every new input starts from a clean slate: a CSV after a workbook must not
// leave the previous file's sheet picker on screen, still offering its sheets.
function resetIngestState() {
  window._uploadNote = null;
  window._ingestLabel = null;
  window._uploadedSheets = null;
  window._uploadFileNote = null;
  const picker = document.getElementById("sheetPickerSection");
  if (picker) {
    picker.classList.add("hidden");
    picker.innerHTML = "";
  }
}

// The latest choice wins, by any route: each new input takes the next number, and a
// file still being read commits only while its own is the last.
function claimIngest() {
  window._ingestFileSeq = (window._ingestFileSeq || 0) + 1;
  return window._ingestFileSeq;
}

// Routes an uploaded file by CONTENT: a ZIP → SheetJS (picks the inventory-like
// sheet), text → the delimited-text parser, anything else rejected. Extension
// only decides when the bytes are unavailable.
async function ingestFile(file) {
  // A slow workbook still parsing when other rows are chosen would otherwise reach
  // its commit point afterwards and replace them. Taken before the first await, like the other run snapshots, and compared at each
  // commit point and in each failure report below.
  const selection = claimIngest();
  const superseded = () => selection !== window._ingestFileSeq;
  // Nothing is torn down until the new file is known usable: resetting first left
  // a rejected upload having removed the previous workbook's sheet picker while
  // its rows were still loaded and generatable.
  if (file.size === 0) {
    showUploadError("File is empty");
    return;
  }
  if (file.size > MAX_UPLOAD_SIZE) {
    showUploadError("File size too large. Maximum allowed size is 10MB.");
    return;
  }

  const namedXlsx = /\.xlsx$/i.test(file.name);
  const kind = sniffFileKind(await readFileHead(file));

  if (kind === "legacy-excel") {
    showUploadError(
      `"${file.name}" is a legacy Excel workbook (.xls). Open it in Excel and save it as .xlsx or CSV, then upload it again.`,
    );
    return;
  }
  if (kind === "binary") {
    showUploadError(
      `"${file.name}" doesn't look like a CSV or Excel file. Please upload a .csv or .xlsx inventory.`,
    );
    return;
  }

  // The "content wins over name" note text, decided now but not APPLIED until
  // the file is actually known-readable — see the two commit points below.
  let uploadNote = null;
  if (kind === "excel" && !namedXlsx) {
    uploadNote = `"${file.name}" is named as a CSV but is an Excel workbook — read as Excel`;
  } else if (kind === "text" && namedXlsx) {
    uploadNote = `"${file.name}" is named as an Excel file but is plain text — read as CSV`;
  }

  const asExcel = kind === "unknown" ? namedXlsx : kind === "excel";

  if (!asExcel) {
    const reader = new FileReader();
    reader.onload = function (e) {
      // Commit point: only past here is the old file's state torn down — a
      // reader failure below leaves the previous upload's rows and controls
      // intact, matching the module's own "nothing torn down until known
      // usable" invariant (see the ingestFile comment above).
      if (superseded()) return;
      const csvText = /** @type {string} */ (
        /** @type {FileReader} */ (/** @type {unknown} */ (e.target)).result
      );
      const csvLimit = inventoryLimitMessage(
        Math.max(0, countCsvRecords(csvText) - 1),
        0,
      );
      if (csvLimit) {
        showUploadError(csvLimit);
        return;
      }
      resetIngestState();
      window._uploadNote = uploadNote;
      parseCSV(
        /** @type {string} */ (
          /** @type {FileReader} */ (/** @type {unknown} */ (e.target)).result
        ),
      );
    };
    reader.onerror = function () {
      if (superseded()) return;
      const fileStatus = document.getElementById("fileStatus");
      if (fileStatus) {
        fileStatus.className = "alert alert-warning";
        fileStatus.innerHTML = `⚠️ Could not read the file "${escapeHtml(file.name)}". Please try again.`;
        fileStatus.classList.remove("hidden");
      }
    };
    reader.readAsText(file);
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    const declared = zipDeclaredUncompressedBytes(new Uint8Array(buffer));
    if (declared !== null && declared > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new Error(
        `The workbook expands to more than ${MAX_XLSX_UNCOMPRESSED_BYTES / (1024 * 1024)} MB, which is more than this tool will open`,
      );
    }
    await ensureXlsxLoaded();
    // Through the captured full build, never the bare global — see
    // ensureXlsxLoaded: the global may be the unpatched styling fork.
    const workbook = window._xlsxParser.read(new Uint8Array(buffer), {
      type: "array",
    });

    const sheets = workbook.SheetNames.map((name) =>
      readWorkbookSheet(workbook, name),
    ).filter(Boolean);
    if (!sheets.length) throw new Error("The workbook has no sheets with data");

    const chosen = pickBestSheet(sheets);
    const sheetLimit = inventoryLimitMessage(
      chosen.rows.length,
      chosen.headers.length,
    );
    if (sheetLimit) throw new Error(sheetLimit);
    // Commit point: only past here is the old file's state torn down — a
    // parse failure above (empty workbook, a thrown SheetJS error) leaves the
    // previous upload's rows and controls intact, same invariant as the CSV
    // path above.
    if (superseded()) return;
    resetIngestState();
    window._uploadNote = uploadNote;
    window._uploadedSheets = sheets;
    // The file-level note ("named .csv but is a workbook") survives a sheet
    // switch, so keep it to re-apply — _uploadNote is consumed per ingest.
    window._uploadFileNote = window._uploadNote;

    // A page with no picker can't show or change the choice, so it must at least
    // say what it opened.
    if (!renderSheetPicker(sheets, chosen.name) && sheets.length > 1) {
      const sheetNote = `Workbook has ${sheets.length} sheets — read "${chosen.name}"`;
      window._uploadNote = window._uploadNote
        ? `${window._uploadNote}. ${sheetNote}`
        : sheetNote;
    }

    ingestRows(chosen.headers, chosen.rows);
  } catch (error) {
    console.error("Excel parsing failed:", error);
    if (superseded()) return;
    const fileStatus = document.getElementById("fileStatus");
    if (fileStatus) {
      fileStatus.className = "alert alert-warning";
      fileStatus.innerHTML = `⚠️ Could not read the Excel file: ${escapeHtml(error.message)}`;
      fileStatus.classList.remove("hidden");
    }
  }
}

// ─── Workbook sheets ─────────────────────────────────────────────────────────
// Workbooks are rarely single-sheet: an RVTools export keeps the inventory in a
// "vInfo" tab; hand-kept sheets often lead with a cover note or pivot. Reading
// SheetNames[0] gets those wrong, so read every sheet, open the most inventory-
// like one, and keep the choice visible/changeable.

// Returns null for a sheet with no data or no header row — an empty tab and a
// notes tab are not candidates, and must not be offered as one.
function readWorkbookSheet(workbook, name) {
  const sheet = workbook.Sheets[name];
  if (!sheet) return null;

  // raw:false → formatted strings, matching what CSV parsing produces
  const rows2d = window._xlsxParser.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
    defval: "",
  });
  if (!rows2d.length) return null;

  const headers = dedupeHeaders(rows2d[0].map((h) => String(h).trim()));
  if (!headers.some((h) => h !== "")) return null;

  const rows = rows2d
    .slice(1)
    .map((values) => {
      const row = {};
      headers.forEach((header, index) => {
        row[header] = normalizeCellValue(values[index]);
      });
      return row;
    })
    .filter((row) => Object.values(row).some((v) => v !== ""));

  // A sheet with headers and no rows is a template, not an inventory — exclude it
  // rather than rank it low: scoring weighs recognised columns above row count, so
  // a blank template with a full canonical header set would outrank the populated
  // sheet and open empty.
  if (!rows.length) return null;

  return { name, headers, rows };
}

// A sheet an import preset RECOGNISES is the inventory — that beats generic
// column counting, which gets real files wrong: an RVTools workbook's `vHost`
// (the ESXi servers) can map more canonical-looking columns than `vInfo` (the
// VMs), so the picker opened vHost — the wrong machines, and without VM/Powerstate
// the RVTools preset then didn't fire. Ask the preset first; fall back to counting
// only when nothing is recognised.
function scoreSheet(sheet) {
  const match = autoMatchHeaders(sheet.headers);
  return {
    recognised: !!match.preset,
    hasRequired: match.unmatchedRequired.length === 0,
    mapped: Object.keys(match.mapping).length,
    rows: sheet.rows.length,
  };
}

// In order: a preset-recognised sheet, then one with every required column, then
// the most recognised columns, then the biggest. Ties fall back to workbook order
// (a workbook of look-alike sheets opens its first).
function pickBestSheet(sheets) {
  const scored = sheets.map((sheet) => ({ sheet, ...scoreSheet(sheet) }));
  return scored.reduce((best, s) => {
    if (s.recognised !== best.recognised) return s.recognised ? s : best;
    if (s.hasRequired !== best.hasRequired) return s.hasRequired ? s : best;
    if (s.mapped !== best.mapped) return s.mapped > best.mapped ? s : best;
    return s.rows > best.rows ? s : best;
  }).sheet;
}

// Returns false when the page has no picker element, so the caller can fall back
// to explaining the choice in the status line instead.
function renderSheetPicker(sheets, activeName) {
  const el = document.getElementById("sheetPickerSection");
  if (!el) return false;

  if (sheets.length < 2) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return true;
  }

  const options = sheets
    .map((s) => {
      const count = `${s.rows.length} row${s.rows.length === 1 ? "" : "s"}`;
      const selected = s.name === activeName ? " selected" : "";
      return `<option value="${escapeHtml(s.name)}"${selected}>${escapeHtml(s.name)} — ${count}</option>`;
    })
    .join("");

  el.innerHTML = `
    <div class="alert alert-info">
      <label for="sheetPicker"><strong>📑 Sheet to read:</strong></label>
      <select class="inl-aed02bd7" id="sheetPicker"${actionAttrs("change", "selectSheet", [{ $: "value" }])} aria-label="Which sheet of the workbook to read">${options}</select>
      <br>This workbook has ${sheets.length} sheets. “${escapeHtml(activeName)}” best matches the expected columns — switch if that is the wrong one.
    </div>`;
  el.classList.remove("hidden");
  return true;
}

function selectSheet(name) {
  const sheets = window._uploadedSheets || [];
  const sheet = sheets.find((s) => s.name === name);
  if (!sheet) return;

  window._uploadNote = window._uploadFileNote;
  renderSheetPicker(sheets, name);
  ingestRows(sheet.headers, sheet.rows);
}

// Parse CSV text into headers + row objects, then hand off to ingestRows
// (which owns column mapping and everything downstream — the xlsx path
// feeds ingestRows directly)
function parseCSV(csvText) {
  const { headers, rows, unterminatedQuote } = parseDelimitedText(csvText);
  if (unterminatedQuote) warnUnterminatedQuote();
  ingestRows(headers, rows);
}

// ─── Sample datasets ─────────────────────────────────────────────────────────
// The eight-row sample shows the format but not a large run or a WRONG file (most
// real inventories). These load through the normal pipeline, so they demonstrate
// actual behaviour, not a description of it.

// Regions the page's own providers actually have, so a sample never arrives
// carrying a region column the page cannot resolve.
function sampleRegionColumns() {
  return getPageProviders().map((provider) => ({
    header: InstanceSelectorFactory.getProviderRegionColumn(provider),
    values: Providers.find(provider)?.sampleRegions || [""],
  }));
}

// MinGen is native to one cloud (see instance-selector-factory.js), so a
// single-provider page gets the bare "Min Gen" column (the same fallback
// meetsMinGeneration itself reads) and a multi-provider page gets one
// column per provider — same split sampleRegionColumns and the hand-written
// downloadSampleCSV/downloadAWSSampleCSV templates already use. Every
// column carries `provider` (even the bare one) so a row's per-provider
// `minGen` value only ever prints under its own cloud's column.
function sampleMinGenColumns() {
  const providers = getPageProviders();
  if (providers.length <= 1)
    return [{ header: "Min Gen", provider: providers[0] }];
  return providers.map((provider) => ({
    header: InstanceSelectorFactory.getProviderMinGenColumn(provider),
    provider,
  }));
}

function buildSampleCsv(rows, { memoryHeader = "Memory (GB)" } = {}) {
  const regionCols = sampleRegionColumns();
  const minGenCols = sampleMinGenColumns();
  const headers = [
    "VM Name",
    "App Name",
    "CPU Count",
    memoryHeader,
    "CPU Utilization",
    "Memory Utilization",
    ...regionCols.map((c) => c.header),
    "ENV",
    "OS",
    "Workload",
    "Compliance",
    ...minGenCols.map((c) => c.header),
    "Exclude",
    "Include Only",
    "Current Instance Type",
  ];
  const lines = rows.map((r) =>
    [
      r.name,
      r.app,
      r.cpu,
      r.memory,
      r.cpuUtil,
      r.memUtil,
      ...regionCols.map(
        (c) => r.region ?? c.values[r.regionIndex % c.values.length],
      ),
      r.env,
      r.os,
      r.workload,
      escapeCsvCell(r.compliance || ""),
      ...minGenCols.map((c) =>
        r.minGen && typeof r.minGen === "object"
          ? r.minGen[c.provider] || ""
          : r.minGen || "",
      ),
      escapeCsvCell(r.exclude || ""),
      escapeCsvCell(r.includeOnly || ""),
      r.currentInstance || "",
    ].join(","),
  );
  return [headers.join(","), ...lines].join("\n");
}

const SAMPLE_DATASETS = [
  {
    id: "small",
    label: "Small & clean",
    blurb: "8 VMs, everything filled in. What a good file looks like.",
    build: () =>
      buildSampleCsv([
        {
          name: "web-01",
          app: "Storefront",
          cpu: 4,
          memory: 16,
          cpuUtil: 45,
          memUtil: 60,
          regionIndex: 0,
          env: "Production",
          os: "Linux",
          workload: "Web Server",
        },
        {
          name: "web-02",
          app: "Storefront",
          cpu: 4,
          memory: 16,
          cpuUtil: 38,
          memUtil: 55,
          regionIndex: 0,
          env: "Production",
          os: "Linux",
          workload: "Web Server",
        },
        {
          name: "db-01",
          app: "Billing",
          cpu: 8,
          memory: 64,
          cpuUtil: 72,
          memUtil: 81,
          regionIndex: 1,
          env: "Production",
          os: "Windows",
          workload: "Database",
        },
        {
          name: "db-02",
          app: "Billing",
          cpu: 8,
          memory: 64,
          cpuUtil: 30,
          memUtil: 40,
          regionIndex: 1,
          env: "Staging",
          os: "Windows",
          workload: "Database",
        },
        {
          name: "cache-01",
          app: "Storefront",
          cpu: 2,
          memory: 8,
          cpuUtil: 25,
          memUtil: 70,
          regionIndex: 0,
          env: "Production",
          os: "Linux",
          workload: "Cache",
        },
        {
          name: "batch-01",
          app: "Analytics",
          cpu: 16,
          memory: 32,
          cpuUtil: 88,
          memUtil: 45,
          regionIndex: 2,
          env: "Production",
          os: "Linux",
          workload: "General",
        },
        {
          name: "dev-01",
          app: "Analytics",
          cpu: 2,
          memory: 4,
          cpuUtil: 12,
          memUtil: 20,
          regionIndex: 2,
          env: "Dev",
          os: "Linux",
          workload: "General",
        },
        {
          name: "api-01",
          app: "Storefront",
          cpu: 4,
          memory: 8,
          cpuUtil: 65,
          memUtil: 52,
          regionIndex: 1,
          env: "Production",
          os: "Linux",
          workload: "Web Server",
        },
      ]),
  },
  {
    id: "large",
    label: "Large",
    blurb:
      "500 VMs. Shows the batch run, the progress bar, and a real preview.",
    build: () => {
      const apps = ["Storefront", "Billing", "Analytics", "Identity", "Search"];
      const workloads = ["Web Server", "Database", "Cache", "General", "ML/AI"];
      const envs = ["Production", "Staging", "Dev"];
      const rows = [];
      for (let i = 1; i <= 500; i++) {
        // Deterministic, not random: two people loading "Large" should be
        // looking at the same file.
        const cpu = [1, 2, 4, 8, 16, 32][i % 6];
        rows.push({
          name: `vm-${String(i).padStart(3, "0")}`,
          app: apps[i % apps.length],
          cpu,
          memory: cpu * [1, 2, 4][i % 3],
          cpuUtil: 10 + ((i * 7) % 80),
          memUtil: 15 + ((i * 11) % 75),
          regionIndex: i % 3,
          env: envs[i % envs.length],
          os: i % 4 === 0 ? "Windows" : "Linux",
          workload: workloads[i % workloads.length],
        });
      }
      return buildSampleCsv(rows);
    },
  },
  {
    id: "messy",
    label: "Deliberately messy",
    blurb:
      "Memory in MiB, a VM listed twice, a row with no CPU, an impossible utilization, a blank name, an unknown region. Shows what the input check catches.",
    build: () => {
      const known = sampleRegionColumns()[0].values[0];
      const rows = [
        // Every memory value is MiB under a header that does not say so — the
        // median is what makes the unit question fire at all.
        {
          name: "web-01",
          app: "Storefront",
          cpu: 4,
          memory: 16384,
          cpuUtil: 45,
          memUtil: 60,
          regionIndex: 0,
          env: "Production",
          os: "Linux",
          workload: "Web Server",
        },
        {
          name: "web-01",
          app: "Storefront",
          cpu: 4,
          memory: 16384,
          cpuUtil: 45,
          memUtil: 60,
          regionIndex: 1,
          env: "Production",
          os: "Linux",
          workload: "Web Server",
        },
        {
          name: "db-01",
          app: "Billing",
          cpu: 8,
          memory: 65536,
          cpuUtil: 72,
          memUtil: 81,
          regionIndex: 1,
          env: "Production",
          os: "Windows",
          workload: "Database",
        },
        {
          name: "no-cpu-01",
          app: "Billing",
          cpu: 0,
          memory: 32768,
          cpuUtil: 50,
          memUtil: 50,
          regionIndex: 0,
          env: "Production",
          os: "Linux",
          workload: "General",
        },
        {
          name: "over-01",
          app: "Analytics",
          cpu: 2,
          memory: 8192,
          cpuUtil: 140,
          memUtil: 60,
          regionIndex: 0,
          env: "Dev",
          os: "Linux",
          workload: "General",
        },
        {
          name: "",
          app: "Analytics",
          cpu: 2,
          memory: 8192,
          cpuUtil: 30,
          memUtil: 40,
          regionIndex: 2,
          env: "Dev",
          os: "Linux",
          workload: "General",
        },
        {
          name: "lost-01",
          app: "Search",
          cpu: 4,
          memory: 16384,
          cpuUtil: 55,
          memUtil: 65,
          region: `${known}-99`,
          env: "Production",
          os: "Linux",
          workload: "General",
        },
      ];
      return buildSampleCsv(rows, { memoryHeader: "Memory" });
    },
  },
  {
    id: "full",
    label: "Full feature set",
    blurb:
      "7 VMs — cloud-to-cloud sizing, every Compliance option, Min Gen, " +
      "Exclude, Include Only, and the newest Workload values, one per row.",
    build: () =>
      buildSampleCsv([
        // Cloud-to-cloud: no CPU/Memory at all — the engine derives specs
        // from Current Instance Type instead (3.13's cloud-to-cloud mode).
        {
          name: "legacy-01",
          app: "Storefront",
          regionIndex: 0,
          env: "Production",
          os: "Linux",
          workload: "Application Server",
          currentInstance: "m5.xlarge",
        },
        {
          name: "dc-01",
          app: "Identity",
          cpu: 2,
          memory: 4,
          cpuUtil: 8,
          memUtil: 15,
          regionIndex: 0,
          env: "Production",
          os: "Windows",
          workload: "Domain Controller",
          compliance: "Current-Generation Hardware",
        },
        {
          name: "nosql-01",
          app: "Search",
          cpu: 8,
          memory: 32,
          cpuUtil: 60,
          memUtil: 70,
          regionIndex: 1,
          env: "Production",
          os: "Linux",
          workload: "NoSQL",
          // Legacy alias (AWS Nitro Enclaves) alongside an atomic option,
          // comma-separated — both still work together (COMPLIANCE_ALIASES).
          compliance: "AWS Nitro Enclaves,Confidential Computing",
        },
        {
          name: "file-01",
          app: "Billing",
          cpu: 4,
          memory: 16,
          cpuUtil: 30,
          memUtil: 55,
          regionIndex: 1,
          env: "Production",
          os: "Windows",
          workload: "File Server",
          compliance: "Azure Trusted Launch",
        },
        {
          name: "analytics-01",
          app: "Analytics",
          cpu: 16,
          memory: 64,
          cpuUtil: 75,
          memUtil: 80,
          regionIndex: 2,
          env: "Production",
          os: "Linux",
          workload: "Analytics",
          minGen: { aws: "6" }, // AWS-only; Azure/GCP use different generation vocabularies
        },
        {
          name: "build-01",
          app: "Analytics",
          cpu: 8,
          memory: 16,
          cpuUtil: 50,
          memUtil: 40,
          regionIndex: 2,
          env: "Dev",
          os: "Linux",
          workload: "Build Farm",
          exclude: "Burstable,GPU",
        },
        {
          name: "container-01",
          app: "Storefront",
          cpu: 4,
          memory: 8,
          cpuUtil: 45,
          memUtil: 50,
          regionIndex: 0,
          env: "Staging",
          os: "Linux",
          workload: "Container Host",
          includeOnly: "m5,m6",
        },
      ]),
  },
];

function renderSampleGallery() {
  const el = document.getElementById("sampleGallery");
  if (!el) return;

  const cards = SAMPLE_DATASETS.map(
    (dataset, index) => `
      <li class="inl-7f3cbaf6">
        <button${actionAttrs("click", "loadSampleDataset", [index])} class="btn btn-secondary inl-34f06abd">▶️ Load ${escapeHtml(dataset.label)}</button>
        <span class="inl-7336e6fb">${escapeHtml(dataset.blurb)}</span>
      </li>`,
  ).join("");

  el.innerHTML = `
    <div class="inl-b26aeceb">
      <strong class="inl-df67104f">Or try one of these</strong>
      <ul class="inl-40a750d8">${cards}</ul>
    </div>`;
}

// Loaded through parseCSV, exactly as an upload — so the messy sample really trips
// the input check.
function loadSampleDataset(index) {
  const dataset = SAMPLE_DATASETS[index];
  if (!dataset) return;

  claimIngest();
  resetIngestState();
  window._ingestLabel = `Sample loaded (${dataset.label})`;

  const fileInput = document.getElementById("csvFile");
  if (fileInput) fileInput.value = "";

  parseCSV(dataset.build());
  showToast(`Loaded the “${dataset.label}” sample`, "success");
}

// ─── Paste ───────────────────────────────────────────────────────────────────
// A few dozen rows copied from Excel go through the same pipeline as an upload
// (same mapping, hygiene check, region validation) — a second route into the data
// must not be a second route to get it wrong.

function renderPasteControl() {
  const el = document.getElementById("pasteDataSection");
  if (!el) return;
  el.innerHTML = `
    <button type="button" class="btn btn-secondary inl-7bd0fed1"${actionAttrs("click", "togglePastePanel")}>📋 Or paste rows from a spreadsheet</button>
    <div id="pastePanel" class="hidden inl-54d32d80">
      <label class="inl-ac8066ef" for="pasteInput">
        Copy the rows from Excel, Google Sheets, or a CSV — <strong>including the header row</strong> — and paste them here.
      </label>
      <textarea class="inl-7e3a4144" id="pasteInput" rows="8" aria-label="Paste inventory rows, including the header row"
        placeholder="VM Name&#9;CPU Count&#9;Memory (GB)&#10;web-01&#9;4&#9;16"
       ></textarea>
      <div class="inl-36ca0aff">
        <button type="button" class="btn btn-primary inl-7bd0fed1"${actionAttrs("click", "ingestPastedData")}>Use this data</button>
        <button type="button" class="btn btn-secondary inl-5eb82a15"${actionAttrs("click", "togglePastePanel")}>Cancel</button>
      </div>
    </div>`;
}

function togglePastePanel() {
  const panel = document.getElementById("pastePanel");
  if (!panel) return;
  const opening = panel.classList.contains("hidden");
  panel.classList.toggle("hidden");
  if (opening) {
    const input = document.getElementById("pasteInput");
    if (input) input.focus();
  }
}

function ingestPastedData() {
  const input = document.getElementById("pasteInput");
  const text = input ? input.value : "";

  if (!text.trim()) {
    showToast("Paste some rows first — including the header row", "warning");
    return;
  }

  const { headers, rows, unterminatedQuote } = parseDelimitedText(text);
  if (unterminatedQuote) warnUnterminatedQuote();
  const limit = inventoryLimitMessage(rows.length, headers.length);
  if (limit) {
    showUploadError(limit);
    return;
  }
  if (!rows.length) {
    // A header with nothing under it is the classic paste mistake: the header
    // row was selected and the data was not.
    showToast(
      "That looks like a header row with no data under it — copy the rows too",
      "warning",
    );
    return;
  }

  claimIngest();
  resetIngestState();
  window._ingestLabel = "Pasted data loaded";

  // A file name left in the picker would describe data no longer on screen;
  // clearing it also lets the same file be re-selected.
  const fileInput = document.getElementById("csvFile");
  if (fileInput) fileInput.value = "";

  ingestRows(headers, rows);
  togglePastePanel();
}

// ─── Column mapping ───────────────────────────────────────────────────────────
function normalizeHeader(header) {
  return String(header)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

// Shared separator, not assumed: the saved-mapping manager counts columns by
// splitting a signature back apart, so changing the join here without the split
// would miscount (a header containing this char miscounts too).
const SIGNATURE_SEPARATOR = "|";

function headerSignature(headers) {
  return headers
    .map((h) => String(h).trim().toLowerCase())
    .sort()
    .join(SIGNATURE_SEPARATOR);
}

// App→workload map: { "<app name lowercased>": "<Workload>" }. Persisted
// globally (not per-file) so the same app prefills its workload on later
// uploads. Consumed at generation time via options.appWorkloadMap.
function loadAppWorkloadMap() {
  return readStoredObject(STORAGE_KEYS.appMap);
}

// Returns false if storage is unavailable (quota, private-browsing) so callers
// can tell the user rather than claim a save that was discarded.
function saveAppWorkloadMap(map) {
  try {
    localStorage.setItem(STORAGE_KEYS.appMap, JSON.stringify(map));
    return true;
  } catch (e) {
    console.warn("Could not persist app→workload map:", e);
    return false;
  }
}

// ─── Import presets ──────────────────────────────────────────────────────────
// Presets for the tools people inventory with. A preset exists only to settle what
// the generic matcher can't and to name units a header hides.
//
// RVTools' vInfo ships both "VM" (guest) and "Host" (the ESXi box), both VM-name
// synonyms, so the matcher finds two candidates and stalls on every RVTools file;
// the preset says which is the VM.
//
// `detect` keys only on headers that tool ships (so a preset never claims an
// unrecognised file) and names as few columns as possible; the rest go through the
// normal matcher. Keys are normalized (normalizeHeader).
const IMPORT_PRESETS = [
  {
    name: "RVTools",
    // A preset that claims a file it doesn't recognise is worse than none: this
    // one divides memory by 1024, so a false positive corrupts every row.
    // VM/Powerstate/CPUs alone aren't enough (any hand-rolled vSphere export has
    // those, memory in GB). RVTools' MiB-suffixed sizing columns are the
    // distinguishing mark — and the evidence for the MiB convention: a file
    // reporting storage in MiB reports memory in MiB too.
    detect: (norm) =>
      norm.has("vm") &&
      norm.has("powerstate") &&
      norm.has("cpus") &&
      ["provisionedmib", "inusemib", "provisionedmb", "inusemb"].some((h) =>
        norm.has(h),
      ),
    columns: {
      vm: COLUMN_MAPPINGS.vmName, // not "Host" (the ESXi host) or "DNS Name"
      cpus: COLUMN_MAPPINGS.cpu,
      memory: COLUMN_MAPPINGS.memory,
      // Provisioned, not "In Use": the bulk template asks what to provision.
      provisionedmib: COLUMN_MAPPINGS.disk,
      provisionedmb: COLUMN_MAPPINGS.disk,
    },
    // vInfo's "Memory" is MiB, and says so nowhere in the header
    memoryUnit: "MB",
  },
  {
    name: "AWS Application Discovery Service",
    // ADS namespaces its columns ("CPU.NumberOfLogicalCores", "RAM.TotalSizeInMB").
    // Nothing else writes headers like that and the generic matcher recognises
    // none, so an ADS file otherwise stalls at the mapping panel with both required
    // columns unmatched.
    detect: (norm) =>
      norm.has("cpunumberoflogicalcores") &&
      norm.has("ramtotalsizeinmb") &&
      norm.has("cpuusagepctavg"),
    columns: {
      // Logical cores, not sockets ("NumberOfProcessors") or physical cores
      // ("NumberOfCores"): a cloud vCPU matches what the guest OS sees. The other
      // two stay available in the panel.
      cpunumberoflogicalcores: COLUMN_MAPPINGS.cpu,
      ramtotalsizeinmb: COLUMN_MAPPINGS.memory,
      cpuusagepctavg: COLUMN_MAPPINGS.cpuUtilization,
      // "HostName" already maps on its own, but naming it here keeps the VM name
      // from drifting to some other column as the synonym table grows.
      hostname: COLUMN_MAPPINGS.vmName,
    },
    memoryUnit: "MB",
    derive: {
      // ADS reports memory USED in MB; the optimizer needs a percentage:
      // (used ÷ total) × 100. Without it an ADS file could only be CPU-optimized —
      // memory left at current size for every VM, forgoing most of the saving.
      //
      // Source columns are found by NORMALIZED name (like everything here). Reading
      // them as literal strings would let an export varying only in case/punctuation
      // — still detected as ADS — yield NaN, returning "" for every row: no error,
      // no failing test, memory right-sizing silently off. That is the failure this
      // preset exists to prevent.
      [COLUMN_MAPPINGS.memoryUtilization]: (row, headers) => {
        const column = (normalized) =>
          headers.find((h) => normalizeHeader(h) === normalized);

        const total = parseFloat(row[column("ramtotalsizeinmb")]);
        const used = parseFloat(row[column("ramusedsizeinmbavg")]);
        if (!isFinite(total) || total <= 0 || !isFinite(used) || used < 0) {
          return ""; // absent, not zero — a zero would read as "0% used"
        }
        return String(Math.round((used / total) * 1000) / 10);
      },
    },
  },
];

// A preset may DERIVE a canonical column the file doesn't carry. Derived columns
// are added before mapping, so everything downstream sees them as if the file had
// them. A column the file already provides is never overwritten (user data
// outranks computed).
function applyPresetDerivations(headers, rows, preset) {
  if (!preset || !preset.derive) return { headers, rows };

  const derivations = Object.entries(preset.derive).filter(
    ([canonical]) => !headers.includes(canonical),
  );
  if (!derivations.length) return { headers, rows };

  return {
    headers: [...headers, ...derivations.map(([canonical]) => canonical)],
    rows: rows.map((row) => {
      const derived = { ...row };
      for (const [canonical, compute] of derivations) {
        // Pass the file's headers so a derivation finds source columns by
        // normalized name, not literal string.
        derived[canonical] = compute(row, headers);
      }
      return derived;
    }),
  };
}

function detectImportPreset(headers) {
  const norm = new Set(headers.map(normalizeHeader));
  return IMPORT_PRESETS.find((preset) => preset.detect(norm)) || null;
}

// Matches uploaded headers to the canonical COLUMN_MAPPINGS names.
// Per canonical, candidates come from: exact (case-insensitive) → normalized
// equality → synonym table. A bare "Region" column counts as the page's
// provider region on single-provider pages only. Only CPU Count and Memory
// (GB) are required; the rest (VM Name, App Name, region cols) are optional.
// Returns { mapping (source→canonical), renames, unmatchedRequired,
// ambiguous, needsReview }.
function autoMatchHeaders(headers, preset = detectImportPreset(headers)) {
  const canonicals = pageCanonicals();
  const required = REQUIRED_CANONICALS;
  const providers = getPageProviders();
  const claimed = new Set();
  const mapping = {};
  const ambiguous = [];
  const unmatchedRequired = [];

  // A preset's columns are settled before the matcher runs and their headers
  // claimed — that stops RVTools' "Host" competing for VM Name once "VM" has it.
  if (preset) {
    for (const [normSource, canonical] of Object.entries(preset.columns)) {
      const header = headers.find((h) => normalizeHeader(h) === normSource);
      if (header) {
        mapping[header] = canonical;
        claimed.add(header);
      }
    }
  }

  for (const canonical of canonicals) {
    if (Object.values(mapping).includes(canonical)) continue;
    const canonNorm = normalizeHeader(canonical);
    const synonyms = COLUMN_SYNONYMS[canonical] || [];
    const candidates = headers.filter((h) => {
      if (claimed.has(h)) return false;
      const norm = normalizeHeader(h);
      if (h.toLowerCase() === canonical.toLowerCase()) return true;
      if (EXACT_HEADER_CANONICALS.has(canonical)) return false;
      if (norm === canonNorm) return true;
      if (synonyms.includes(norm)) return true;
      // Bare "Region": unambiguous only when the page has one provider
      if (
        norm === "region" &&
        providers.length === 1 &&
        canonical ===
          InstanceSelectorFactory.getProviderRegionColumn(providers[0])
      ) {
        return true;
      }
      return false;
    });

    if (candidates.length === 1) {
      mapping[candidates[0]] = canonical;
      claimed.add(candidates[0]);
    } else if (candidates.length > 1) {
      // Includes the collision case: literal canonical AND a synonym both
      // present — never guess silently
      ambiguous.push({ canonical, candidates });
    } else if (required.includes(canonical)) {
      unmatchedRequired.push(canonical);
    }
  }

  const renames = Object.entries(mapping)
    .filter(([source, canonical]) => source !== canonical)
    .map(([source, canonical]) => ({ from: source, to: canonical }));

  return {
    mapping,
    renames,
    unmatchedRequired,
    ambiguous,
    preset,
    needsReview: ambiguous.length > 0 || unmatchedRequired.length > 0,
  };
}

function rewriteRowKeys(rows, mapping) {
  const hasRename = Object.entries(mapping).some(([s, c]) => s !== c);
  if (!hasRename) return rows;
  return rows.map((row) => {
    const out = {};
    Object.keys(row).forEach((key) => {
      // Own keys only: a header named "constructor" would otherwise be renamed
      // to an inherited function's source text.
      out[safeMapGet(mapping, key) || key] = row[key];
    });
    return out;
  });
}

// A header whose normalized name ends in mb/mib (RVTools-style exports)
// holds megabytes
function isMbHeader(header) {
  return /(mb|mib)$/.test(normalizeHeader(header));
}

// Above this, a memory figure looks more like MiB than GB. NOT a licence to
// convert — a real fleet of 512 GB–1 TB machines exists, and dividing it by 1024
// is the same silent corruption as leaving MiB alone — only to raise the question
// (see reportInputHygiene). Median (not max/mean) keeps one outlier from speaking
// for the file.
const MEMORY_LOOKS_LIKE_MB = 1024;

function medianMemory(rows, column) {
  const values = rows
    .map((row) => parseFloat(row[column]))
    .filter((v) => !isNaN(v) && v > 0)
    .sort((a, b) => a - b);
  if (!values.length) return null;
  return values[Math.floor(values.length / 2)];
}

// Size columns (values in GB) that convert from MB/MiB on ingest. Only EXPLICIT
// evidence converts — a header that says MB, or a preset that knows the format's
// convention; values alone are enough to ask, not to convert. Disk shares
// memory's list (not a parallel path) so a new size column can't silently skip
// the conversion.
const SIZE_COLUMNS = [COLUMN_MAPPINGS.memory, COLUMN_MAPPINGS.disk];

// Per-size-column unit dropdown ids, keyed by canonical (not a mem/disk ternary)
// so a third SIZE_COLUMN can't collide on the disk id — it just needs an entry.
const SIZE_UNIT_IDS = {
  [COLUMN_MAPPINGS.memory]: "colmap_unit_mem",
  [COLUMN_MAPPINGS.disk]: "colmap_unit_disk",
};

function detectSizeUnits(mapping) {
  const units = {};
  for (const canonical of SIZE_COLUMNS) {
    const source = Object.keys(mapping).find((s) => mapping[s] === canonical);
    if (source && isMbHeader(source)) units[canonical] = "MB";
  }
  return units;
}

// Saved mappings: { headerSignature: { v: 3, mapping: {source: canonical},
// units: {canonical: "MB"|"GB"} } }.
//
// A saved mapping short-circuits the preset, synonym table, and unit inference
// (the user already answered for these exact headers), which makes an entry from
// an OLDER version dangerous: one written before 3.7 could name `Host` as the VM
// or record no unit for a MiB column, reapplying that answer past the fixes for
// it. So entries are versioned and anything older is dropped — the file asks
// again. Units are recorded explicitly (GB included) so "no unit recorded" can't
// be mistaken for "GB".
const SAVED_MAPPING_VERSION = 3;

function loadColumnMappings() {
  return readStoredObject(STORAGE_KEYS.columnMaps);
}

function readSavedMapping(entry) {
  if (
    !entry ||
    entry.v !== SAVED_MAPPING_VERSION ||
    !isPlainObject(entry.mapping)
  )
    return null;
  return {
    mapping: entry.mapping,
    units: isPlainObject(entry.units) ? entry.units : {},
  };
}

// Writes a key taken from the uploaded file onto a plain object. defineProperty, not
// assignment: a key of "__proto__" would otherwise set the prototype, and the save
// would report success while storing nothing.
function setOwnKey(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function saveColumnMapping(signature, mapping, units) {
  const recorded = { ...(units || {}) };
  // Record the unit even when it's the default, for every size column: an absent
  // unit is ambiguous ("GB" vs "nobody decided"), and that ambiguity let a MiB
  // column be reapplied as GB.
  for (const canonical of SIZE_COLUMNS) {
    if (Object.values(mapping).includes(canonical)) {
      recorded[canonical] = recorded[canonical] === "MB" ? "MB" : "GB";
    }
  }

  const all = loadColumnMappings();
  setOwnKey(all, signature, {
    v: SAVED_MAPPING_VERSION,
    mapping,
    units: recorded,
  });
  writeColumnMappings(all);
  renderSavedMappings();
}

function writeColumnMappings(all) {
  try {
    localStorage.setItem(STORAGE_KEYS.columnMaps, JSON.stringify(all));
    return true;
  } catch (e) {
    console.warn("Could not persist column mappings:", e);
    return false;
  }
}

// ─── Saved-mapping manager ───────────────────────────────────────────────────
// Confirming the panel once saves that answer against the file's header signature,
// and every later file with the same headers is mapped that way without asking —
// which also means a mistake is repeated silently. This shows what's remembered
// and allows forgetting it.

// Entries written by an older version are ignored on ingest (see
// readSavedMapping), so they must be ignored here too — counting them in the
// heading while rendering nothing for them would show "3 remembered" above a
// list of one. Dropping them from storage as well means they stop being counted
// by anything, ever, rather than lingering as invisible dead weight.
function pruneLegacySavedMappings() {
  const all = loadColumnMappings();
  const live = {};
  let dropped = 0;
  for (const [signature, entry] of Object.entries(all)) {
    if (readSavedMapping(entry)) live[signature] = entry;
    else dropped++;
  }
  if (dropped) writeColumnMappings(live);
  return live;
}

function renderSavedMappings() {
  const el = document.getElementById("savedMappingsSection");
  if (!el) return;

  const all = pruneLegacySavedMappings();
  const signatures = Object.keys(all);

  if (!signatures.length) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }

  // The signature is built from the file's headers — attacker-controlled text. It
  // must never be interpolated into an inline handler: escapeHtml turns a quote
  // into &quot;, which the parser decodes back to a quote INSIDE onclick, closing
  // the string. Hand the handler an index instead and look the signature up here.
  window._savedMappingSignatures = signatures;

  const entries = signatures
    .map((signature, index) => {
      const saved = readSavedMapping(all[signature]);
      if (!saved) return "";

      // The signature is a sorted, lowercased header join — fine as a key,
      // unreadable as a label. Show the renames the user actually agreed to; a
      // rename-nothing mapping is labelled as such, not shown as an empty row.
      const renames = Object.entries(saved.mapping)
        .filter(([source, canonical]) => source !== canonical)
        .map(
          ([source, canonical]) =>
            `${escapeHtml(source)} → ${escapeHtml(canonical)}`,
        );
      const unit = saved.units && saved.units[COLUMN_MAPPINGS.memory];
      const unitNote = unit === "MB" ? " · memory read as MB" : "";
      const columnCount = signature.split(SIGNATURE_SEPARATOR).length;

      return `
        <li class="inl-7f3cbaf6">
          <div class="inl-eefff2f8">
            <strong>${columnCount} columns</strong>${escapeHtml(unitNote)}<br>
            <span class="inl-bf4b6787">${
              renames.length
                ? renames.join(", ")
                : "no columns renamed — the headers already matched"
            }</span>
          </div>
          <button class="inl-99a9770f"${actionAttrs("click", "forgetColumnMapping", [index])}
            title="Forget this mapping — the next file with these headers will ask again"
           >🗑️ Forget</button>
        </li>`;
    })
    .join("");

  el.className = "alert alert-info";
  el.innerHTML = `
    <strong>💾 Remembered column mappings (${signatures.length})</strong><br>
    <span class="inl-4cd01e56">A file whose headers match one of these is mapped this way without asking.</span>
    <ul class="inl-eac39f5b">${entries}</ul>
    <button class="inl-99a9770f"${actionAttrs("click", "forgetAllColumnMappings")}>Forget all</button>`;
  el.classList.remove("hidden");
}

// Takes the INDEX rendered into the button, not the signature itself — see
// renderSavedMappings. The signature never crosses into markup.
function forgetColumnMapping(index) {
  const signature = (window._savedMappingSignatures || [])[index];
  if (signature === undefined) return;

  const all = loadColumnMappings();
  if (!(signature in all)) return;
  delete all[signature];

  if (!writeColumnMappings(all)) {
    showToast(
      "Could not update saved mappings — storage is unavailable",
      "warning",
    );
    return;
  }
  showToast(
    "Mapping forgotten — a file with those headers will ask again",
    "success",
  );
  renderSavedMappings();
}

function forgetAllColumnMappings() {
  if (!writeColumnMappings({})) {
    showToast(
      "Could not clear saved mappings — storage is unavailable",
      "warning",
    );
    return;
  }
  showToast("All remembered column mappings cleared", "success");
  renderSavedMappings();
}

// A file waiting for its mapping replaces the loaded one, so the old file's panels go:
// their buttons act on _lastIngest and would reload it over the pending file.
function clearLoadedFile() {
  window._lastIngest = null;
  window._inputHygiene = null;
  window._regionValidation = null;
  [
    "fileStatsSection",
    "inputHygieneSection",
    "regionValidationSection",
    "appMappingSection",
    "dataPreviewSection",
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add("hidden");
    el.innerHTML = "";
  });
}

// Entry point for parsed uploads (CSV and, later, xlsx). Applies column
// mapping silently when unambiguous; otherwise defers the whole pipeline
// (csvData stays empty) until the user confirms in the mapping panel.
function ingestRows(headers, rows) {
  // The one door every route passes: a file over the limits is refused before any state
  // is touched.
  const limit = inventoryLimitMessage(rows.length, headers.length);
  if (limit) {
    showUploadError(limit);
    return;
  }
  // The signature identifies the FILE, so it's taken from the headers the file
  // actually has, before anything is derived — signing derived headers saves a
  // mapping under a key no later upload can reproduce. Kept on window because every
  // save path needs it, and the edit path rebuilds _pendingIngest from _lastIngest
  // (post-derivation headers).
  const signature = headerSignature(headers);
  window._fileSignature = signature;

  const preset = detectImportPreset(headers);

  // A recognised format may carry a canonical column only implicitly (ADS reports
  // memory used in MB; the optimizer needs the percentage). Derive it BEFORE the
  // matcher/panel/engine/exports look, so they see it as though the file had it.
  // After the match left the match ignorant of it; after the saved-mapping branch
  // skipped it for files already answered for.
  ({ headers, rows } = applyPresetDerivations(headers, rows, preset));

  // A mapping the user previously confirmed for this exact file wins
  const saved = readSavedMapping(loadColumnMappings()[signature]);
  if (saved && Object.keys(saved.mapping).every((s) => headers.includes(s))) {
    applyIngest(headers, rows, saved.mapping, saved.units);
    return;
  }

  const match = autoMatchHeaders(headers, preset);

  if (match.needsReview) {
    csvData = [];
    columnHeaders = [];
    clearLoadedFile();
    window._pendingIngest = { headers, rows, match, signature };
    showColumnMappingPanel(headers, match);
    return;
  }

  if (match.preset) {
    // Say so — a silently reinterpreted file is what the user goes looking for
    // when a number seems wrong.
    const presetNote = `Recognised as a ${match.preset.name} export`;
    window._uploadNote = window._uploadNote
      ? `${window._uploadNote}. ${presetNote}`
      : presetNote;
  }

  applyIngest(
    headers,
    rows,
    match.mapping,
    presetUnits(match.preset, match.mapping) || detectSizeUnits(match.mapping),
  );
}

// A preset knows its own units — nothing to infer once the format is identified.
function presetUnits(preset, mapping) {
  if (!preset || !preset.memoryUnit) return null;
  // A MiB-memory format reports disk in MiB too — the convention the RVTools
  // preset is keyed on.
  const mapped = Object.values(mapping);
  const units = {};
  for (const canonical of SIZE_COLUMNS) {
    if (mapped.includes(canonical)) units[canonical] = preset.memoryUnit;
  }
  return Object.keys(units).length ? units : null;
}

// Fields are read by name, so an unmapped column already holding a mapped field's name
// (and "Resource Type", mapped or not) is renamed, or it would overwrite the chosen column.
function moveAsideUnmapped(headers, mapping) {
  const applied = { ...mapping };
  const reserved = new Set([RESOURCE_TYPE_COLUMN, ...Object.values(mapping)]);
  const taken = new Set([...headers, ...reserved]);
  for (const header of headers) {
    if (!reserved.has(header) || safeMapGet(applied, header)) continue;
    let name = `${header} (not used)`;
    for (let n = 2; taken.has(name); n++) name = `${header} (not used ${n})`;
    taken.add(name);
    applied[header] = name;
  }
  return applied;
}

// Applies a mapping and runs the normal post-upload pipeline
function applyIngest(headers, rows, mapping, units = {}) {
  const applied = moveAsideUnmapped(headers, mapping);
  const finalHeaders = headers.map((h) => safeMapGet(applied, h) || h);
  columnHeaders = finalHeaders;
  csvData = rewriteRowKeys(rows, applied);

  // Unit conversion: MB (RVTools-style) → GB, same for every size column; collect
  // the ones that converted so the note can name each. Keyed on every size column,
  // not memory alone — a disk rescaled 1024× with no mention is the silent surprise
  // this note prevents.
  const convertedCols = [];
  for (const col of SIZE_COLUMNS) {
    if (!units || units[col] !== "MB") continue;
    convertedCols.push(col);
    csvData = csvData.map((row) => {
      const v = parseFloat(row[col]);
      if (isNaN(v)) return row;
      return { ...row, [col]: String(Math.round((v / 1024) * 100) / 100) };
    });
  }

  window._pendingIngest = null;
  // Bumped on every ingest. Results carry the token they ran against, so replacing
  // the data under existing results is visible even when the new data has the same
  // shape.
  window._ingestToken = (window._ingestToken || 0) + 1;
  // A dismissal belongs to the file it was made about: answering "different VMs" or
  // "these really are GB" for one upload must not silence the question for the next.
  window._duplicatesAcknowledged = false;
  window._memoryUnitAcknowledged = false;
  window._resourceTypesAcknowledged = false;
  window._availabilityAcknowledged = false;
  // Keep the pre-rewrite originals so the mapping stays editable afterwards
  window._lastIngest = { headers, rows, mapping, units: units || {} };

  const panel = document.getElementById("columnMappingSection");
  if (panel) {
    panel.classList.add("hidden");
    panel.innerHTML = "";
  }

  const renames = Object.entries(mapping)
    .filter(([source, canonical]) => source !== canonical)
    .map(([source, canonical]) => `${source} → ${canonical}`);

  // Validate required columns
  const missingColumns = REQUIRED_CANONICALS.filter(
    (col) => !finalHeaders.includes(col),
  );

  const fileStatus = document.getElementById("fileStatus");
  const renameNote = renames.length
    ? `<br>📎 Mapped columns: ${renames.map(escapeHtml).join(", ")}`
    : "";
  const uploadNote = window._uploadNote
    ? `<br>📄 ${escapeHtml(window._uploadNote)}`
    : "";
  const sizeNote = convertedCols.length
    ? `<br>📐 ${convertedCols.join(" and ")} values converted from MB to GB`
    : "";
  const editBtn = ` <button class="inl-c85beeb7"${actionAttrs("click", "editColumnMapping")} title="Change which of your columns map to the CPU, memory, name, and region fields">✏️ Edit mapping</button>`;
  const okLabel = escapeHtml(window._ingestLabel || "File loaded successfully");
  // Guarded like every other status write in this file (showUploadError, the
  // reader error handler, showColumnMappingPanel) — a page missing #fileStatus
  // must not throw here and strand csvData already set before the later steps run.
  if (!fileStatus) {
    if (missingColumns.length > 0) {
      console.warn("Missing required columns:", missingColumns);
    }
  } else if (missingColumns.length > 0) {
    fileStatus.className = "alert alert-warning";
    fileStatus.innerHTML = `⚠️ Missing required columns: ${missingColumns
      .map(escapeHtml)
      .join(
        ", ",
      )}. Please check your file format.${renameNote}${uploadNote}${sizeNote}${editBtn}`;
    console.warn("Missing required columns:", missingColumns);
  } else {
    fileStatus.className = "alert alert-success";
    fileStatus.innerHTML = `✅ ${okLabel}: ${csvData.length} rows, ${finalHeaders.length} columns${renameNote}${uploadNote}${sizeNote}${editBtn}`;
  }
  if (fileStatus) fileStatus.classList.remove("hidden");

  // Show file statistics
  showFileStatistics();

  // Say what is wrong with the input before it is used, not after
  reportInputHygiene();

  // Check region names against the manifests, then start loading the region
  // data this CSV needs in the background (skipping unknown regions)
  validateCsvRegions();
  prefetchCsvRegions();

  // If the file groups VMs by application but has no per-row Workload, offer
  // the app→workload mapping panel so those VMs can inherit a workload.
  maybeShowAppMappingPanel();

  // Re-check the "Size against" hint against the columns just loaded. The hint
  // only refreshes on the select's own onchange, so a p95/Peak choice made for
  // an earlier file would otherwise keep reading "Sizing against p95" over a
  // new upload that carries no p95 columns — the exact stale state it warns of.
  if (typeof onUtilizationStatisticChange === "function") {
    onUtilizationStatisticChange();
  }

  // Results still on screen were generated from the data just replaced. Not cleared
  // (the user may want them) but must stop presenting themselves as current.
  updateStaleResultsNotice();
}

// ─── Input hygiene ───────────────────────────────────────────────────────────
// A bad row doesn't announce itself: a VM with no CPU still gets a recommendation,
// a VM listed twice is sized and counted twice, both looking reasonable. So say
// what's wrong, with row numbers, before the run.

// Row numbers as a spreadsheet shows them: the header is row 1, so the first
// data row is row 2. Anything else sends the user hunting in the wrong place.
const dataRowNumber = (index) => index + 2;

// Not "unusual" — impossible: far above the largest instance any provider offers,
// so a row beyond these is a data-entry error or an unconverted unit.
const IMPLAUSIBLE_CPU = 512;
const IMPLAUSIBLE_MEMORY_GB = 24576; // 24 TB

// ─── End-of-life OS advisory (step 10) ───────────────────────────────────────
// A curated, deliberately CONSERVATIVE table of OSes well past vendor end-of-life,
// each with a modern landing OS. The ONE place OS is read (the unrecognised-value
// scan skips it): fires only on a POSITIVELY-recognised EOL string, never on an
// unknown or current one, so it stays silent on ordinary Linux-distro strings.
// Advisory only — sizing is driven by CPU/memory, never the OS string. Kept small:
// a false "you are on EOL" is worse than a missed one, so anything in support or
// ambiguous is left out. Each regex is validated against real inventory strings
// (current OSes must NOT match) in ingest/eol-os-test.js. First match wins.
const EOL_OS_RULES = [
  // Windows Server 2012/2012 R2 (EOL Oct 2023) and older. 2016+ still in support,
  // omitted.
  {
    re: /windows\s*server\s*(?:2003|2008|2012)(?:\s*r2)?/i,
    suggest: "Windows Server 2022",
  },
  // Windows client editions, occasionally carried in inventories.
  { re: /windows\s*(?:xp|vista|7|8(?:\.1)?)(?!\d)/i, suggest: "Windows 11" },
  // CentOS 6/7/8 (8 EOL Dec 2021, 7 EOL Jun 2024). CentOS Stream is a separate,
  // current product and must NOT match.
  {
    re: /centos(?!\s*stream)\D*(?:6|7|8)(?!\d)/i,
    suggest: "Rocky Linux 9 or RHEL 9",
  },
  // RHEL / Red Hat Enterprise Linux 5/6/7 (7 EOL Jun 2024).
  {
    re: /(?:rhel|red\s*hat(?:\s+enterprise)?(?:\s+linux)?)\D*(?:5|6|7)(?!\d)/i,
    suggest: "RHEL 9",
  },
  // Oracle Linux 5/6/7.
  { re: /oracle\s*linux\D*(?:5|6|7)(?!\d)/i, suggest: "Oracle Linux 9" },
  // Ubuntu 10.04–18.04 (18.04 standard support ended May 2023). 20.04+ omitted.
  {
    re: /ubuntu\D*(?:1[0-8])\.(?:04|10)(?!\d)/i,
    suggest: "Ubuntu 22.04 LTS or newer",
  },
  // Debian 8/9/10 (10 EOL 2024). 11+ omitted.
  { re: /debian\D*(?:8|9|10)(?!\d)/i, suggest: "Debian 12" },
  // SUSE Linux Enterprise 9/10/11/12 (12 EOL Oct 2024). 15 omitted.
  {
    re: /(?:sles|suse[\w ]*?)\D*(?:9|10|11|12)(?!\d)/i,
    suggest: "SLES 15",
  },
  // Amazon Linux AMI (AL1, EOL Dec 2023) and Amazon Linux 2 (EOL Jun 2025).
  // "Amazon Linux 2023" is current and must NOT match (the 2 is followed by 0).
  { re: /amazon\s*linux\s*ami/i, suggest: "Amazon Linux 2023" },
  { re: /amazon\s*linux\s*2(?!\d)/i, suggest: "Amazon Linux 2023" },
];

const MAX_OS_STRING_LENGTH = 200;

// Inventories shorten Windows ("Win2012", "W2K8R2", "WinXP"): spelled out, so the
// rules above each read one form.
const W2K_YEARS = { 3: "2003", 8: "2008", 12: "2012" };
function spellOutWindows(os) {
  return os
    .replace(
      /\bw2k[\s_-]*(3|8|12)(?!\d)/i,
      (_, n) => `windows server ${W2K_YEARS[n]}`,
    )
    .replace(
      /\bwin(?:dows)?(?:[\s_-]*(?:server|srv))?[\s_-]*(2003|2008|2012)(?!\d)/i,
      "windows server $1",
    )
    .replace(/\bwin[\s_-]*(xp|vista|7|8(?:\.1)?)(?!\d)/i, "windows $1");
}

// Return a suggested modern landing OS if `raw` names an OS past its standard
// end-of-life, or null for anything current/unknown/blank. Some flagged releases
// can still carry paid extended support (ESU/ESM), so the advisory asks the user
// to verify coverage rather than assert unsupported. Pure — a table lookup.
function classifyEolOs(raw) {
  // Capped: the lazy SUSE pattern is quadratic on a long run of word characters,
  // and no real OS string comes near this length.
  const s = String(raw == null ? "" : raw)
    .trim()
    .slice(0, MAX_OS_STRING_LENGTH);
  if (!s) return null;
  const spelled = spellOutWindows(s);
  for (const rule of EOL_OS_RULES) {
    if (rule.re.test(spelled)) return rule.suggest;
  }
  return null;
}

// Percentiles of one distribution cannot fall as the percentile rises, so a row where
// one does has a wrong column or a wrong figure. Absent readings are skipped, so each
// present one is compared with the next present one. The average is not a percentile.
function findPercentileDisorder(rows) {
  const found = new Map(); // "dimension|higher|lower" → one question
  for (const [dim, label] of [
    ["cpu", "CPU"],
    ["memory", "Memory"],
  ]) {
    const p50 = COLUMN_MAPPINGS[`${dim}UtilizationP50`];
    rows.forEach((row, i) => {
      let below = null;
      for (const stat of ["p50", ...CONFIDENCE_TAIL_STATISTICS]) {
        const value =
          stat === "p50"
            ? readReadingCell(row, p50)
            : readUtilizationReading(row, stat, dim);
        if (!value) continue;
        if (below && below.value > value) {
          const key = `${dim}|${below.stat}|${stat}`;
          if (!found.has(key)) {
            found.set(key, {
              dimension: label,
              lower: below.stat,
              upper: stat,
              rowNumbers: [],
            });
          }
          found.get(key).rowNumbers.push(dataRowNumber(i));
        }
        below = { stat, value };
      }
    });
  }
  return [...found.values()];
}

// Machines whose p95 sits outside what their Criticality, or an override, expects.
// CPU and memory apart. A question only: nothing is changed. A row with an average and
// no p95 cannot be judged and is counted, not guessed at.
function findExpectedUseMismatch(rows, settings) {
  const outside = new Map(); // "criticality|dimension|side|limit" → one line
  const unusable = new Map(); // "min" | "max" | "crossed" → row numbers
  const averageOnly = [];
  rows.forEach((row, i) => {
    const cell = (name) =>
      Object.prototype.hasOwnProperty.call(row, name) ? row[name] : "";
    const use = resolveExpectedUse(
      {
        env: cell("ENV") || cell("Environment"),
        criticality: cell("Criticality"),
        app: cell(COLUMN_MAPPINGS.appName),
        min: cell(COLUMN_MAPPINGS.expectedUseMin),
        max: cell(COLUMN_MAPPINGS.expectedUseMax),
      },
      settings,
    );
    for (const kind of use.unusable) {
      if (!unusable.has(kind)) unusable.set(kind, []);
      unusable.get(kind).push(dataRowNumber(i));
    }
    if (use.min === null && use.max === null) return;
    let hasP95 = false;
    let hasAverage = false;
    for (const [dim, label] of [
      ["cpu", "CPU"],
      ["memory", "Memory"],
    ]) {
      const p95 = readUtilizationReading(row, "p95", dim);
      if (!p95) {
        hasAverage = hasAverage || readUtilizationReading(row, "avg", dim) > 0;
        continue;
      }
      hasP95 = true;
      const side =
        use.min !== null && p95 < use.min
          ? "below"
          : use.max !== null && p95 > use.max
            ? "above"
            : null;
      if (!side) continue;
      const limit = side === "below" ? use.min : use.max;
      const key = `${use.criticality}|${label}|${side}|${limit}`;
      if (!outside.has(key)) {
        outside.set(key, {
          criticality: use.criticality,
          dimension: label,
          side,
          limit,
          rowNumbers: [],
        });
      }
      outside.get(key).rowNumbers.push(dataRowNumber(i));
    }
    if (!hasP95 && hasAverage) averageOnly.push(dataRowNumber(i));
  });
  return {
    outside: [...outside.values()],
    unusable: [...unusable].map(([kind, rowNumbers]) => ({ kind, rowNumbers })),
    averageOnly,
  };
}

function analyzeInputHygiene(rows) {
  const CPU = COLUMN_MAPPINGS.cpu;
  const MEM = COLUMN_MAPPINGS.memory;
  const NAME = COLUMN_MAPPINGS.vmName;

  const present = (col) =>
    rows.length > 0 && Object.prototype.hasOwnProperty.call(rows[0], col);

  // Row numbers whose value in `col` satisfies `test(numeric, raw)`
  const rowsWhere = (col, test, only = (_row) => true) =>
    rows.reduce((hits, row, i) => {
      if (
        only(row) &&
        test(parseFloat(row[col]), String(row[col] ?? "").trim())
      )
        hits.push(dataRowNumber(i));
      return hits;
    }, []);

  const issues = [];
  const note = (severity, label, rowNumbers) => {
    if (rowNumbers.length) issues.push({ severity, label, rowNumbers });
  };

  if (present(CPU)) {
    note(
      "error",
      "CPU count is missing or zero",
      rowsWhere(CPU, (v) => isNaN(v) || v <= 0, isMachineSized),
    );
    note(
      "error",
      `CPU count above ${IMPLAUSIBLE_CPU}`,
      rowsWhere(CPU, (v) => v > IMPLAUSIBLE_CPU, isMachineSized),
    );
    note(
      "warning",
      "CPU count is not a whole number",
      rowsWhere(
        CPU,
        (v) => !isNaN(v) && v > 0 && !Number.isInteger(v),
        isMachineSized,
      ),
    );
  }
  if (present(MEM)) {
    note(
      "error",
      "Memory is missing or zero",
      rowsWhere(MEM, (v) => isNaN(v) || v <= 0, isMachineSized),
    );
    note(
      "error",
      `Memory above ${IMPLAUSIBLE_MEMORY_GB} GB — check the unit`,
      rowsWhere(MEM, (v) => v > IMPLAUSIBLE_MEMORY_GB, isMachineSized),
    );
  }
  note(
    "error",
    "Node Count is blank or not a whole number of 1 or more (the pool is not sized)",
    rows.reduce((hits, row, i) => {
      if (isNodePoolRow(row) && readNodeCount(row).why)
        hits.push(dataRowNumber(i));
      return hits;
    }, []),
  );
  for (const [col, label] of [
    [COLUMN_MAPPINGS.cpuUtilization, "CPU utilization"],
    [COLUMN_MAPPINGS.memoryUtilization, "Memory utilization"],
  ]) {
    if (present(col)) {
      note(
        "warning",
        `${label} outside 0–100%`,
        rowsWhere(col, (v) => !isNaN(v) && (v < 0 || v > 100)),
      );
    }
  }
  if (present(NAME)) {
    note(
      "warning",
      "VM name is blank",
      rowsWhere(NAME, (_v, raw) => raw === ""),
    );
  }

  // Unrecognised rule-engine values: a Workload/ENV/Compliance cell the engine
  // doesn't know matches no rule and is silently treated as default, so the
  // constraint the user believed they set never applied. Name it, with rows. Blank
  // is the documented default, never flagged. Vocabularies are read LIVE from the
  // engine, so this can't drift from apply().
  //
  // OS is deliberately NOT scanned: the engine acts only on "windows"/"macos" and
  // treats everything else (every Linux distro string) as the Linux default, which
  // is correct — an "unrecognised" OS is no lost constraint, and flagging it would
  // fire on nearly every real row. (See RuleEngine.RECOGNIZED.os.)
  const RECOGNIZED =
    (typeof RuleEngine !== "undefined" && RuleEngine.RECOGNIZED) || null;
  if (RECOGNIZED) {
    const RULE_DIMENSIONS = [
      {
        label: "Workload",
        rule: "workload",
        cols: ["Workload"],
        allow: RECOGNIZED.workload,
      },
      {
        label: "ENV",
        rule: "environment",
        cols: ["ENV", "Environment"],
        allow: RECOGNIZED.env,
      },
      {
        label: "Criticality",
        rule: "criticality",
        cols: ["Criticality"],
        allow: RECOGNIZED.criticality,
      },
      {
        // Comma-separated, like Exclude/Include Only — a row can name more
        // than one real requirement at once (see rule-engine.js). Each
        // TOKEN is checked, not the whole cell, so "Confidential Computing,
        // Made-Up Framework" flags only the second half.
        label: "Compliance",
        rule: "compliance",
        cols: ["Compliance"],
        allow: RECOGNIZED.compliance,
        multiValue: true,
      },
    ];
    for (const dim of RULE_DIMENSIONS) {
      // Scan EVERY present synonym column, not just the first: a file with both
      // "ENV" and "Environment" can hide a typo in the second, and a lost
      // constraint in a skipped column is what this check exists to surface.
      const presentCols = dim.cols.filter((c) => present(c));
      if (presentCols.length === 0) continue;
      const allowed = new Set(dim.allow.map((v) => v.toLowerCase()));
      const byValue = new Map(); // distinct raw value → the rows carrying it
      rows.forEach((row, i) => {
        // The same value in two synonym columns of one row names that row once.
        const seen = new Set();
        for (const col of presentCols) {
          const cell = String(row[col] ?? "").trim();
          if (!cell) continue;
          const tokens = dim.multiValue
            ? cell
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean)
            : [cell];
          for (const raw of tokens) {
            if (allowed.has(raw.toLowerCase()) || seen.has(raw)) continue;
            seen.add(raw);
            if (!byValue.has(raw)) byValue.set(raw, []);
            byValue.get(raw).push(dataRowNumber(i));
          }
        }
      });
      for (const [raw, rowNumbers] of byValue) {
        note(
          "warning",
          `${dim.label} "${raw}" not recognized (no ${dim.rule} rule applied)`,
          rowNumbers,
        );
      }
    }
  }

  // End-of-life OS advisory: fires only on an OS positively recognised as past
  // vendor end-of-life (classifyEolOs), never on unknown/current, so reading the OS
  // column here avoids the "fires on nearly every row" noise that keeps OS out of
  // the scan above. Advisory only; suggests a landing OS, never affects sizing.
  if (present("OS") && typeof classifyEolOs === "function") {
    const byOs = new Map(); // distinct EOL raw value → { suggest, rows: [] }
    rows.forEach((row, i) => {
      const raw = String(row["OS"] ?? "").trim();
      if (!raw) return;
      const suggest = classifyEolOs(raw);
      if (!suggest) return;
      if (!byOs.has(raw)) byOs.set(raw, { suggest, rows: [] });
      byOs.get(raw).rows.push(dataRowNumber(i));
    });
    for (const [raw, info] of byOs) {
      note(
        "advisory",
        `OS "${raw}" is past standard end-of-life — verify any extended support (ESU / ESM) coverage, then consider ${info.suggest}`,
        info.rows,
      );
    }
  }

  const storedUse = inspectExpectedUseSettings();
  const expectedUse = findExpectedUseMismatch(rows, storedUse.settings);
  for (const { kind, rowNumbers } of expectedUse.unusable) {
    note(
      "warning",
      kind === "crossed"
        ? "Expected use lower limit is above the upper limit (not checked)"
        : `${kind === "min" ? COLUMN_MAPPINGS.expectedUseMin : COLUMN_MAPPINGS.expectedUseMax} is not a number from 0 to 100 (that limit was not checked)`,
      rowNumbers,
    );
  }

  // Duplicates are a question, not a defect: the same name twice may be one VM
  // exported twice or two VMs sharing a name across clusters. Ask, don't pick.
  const duplicates = [];
  if (present(NAME)) {
    const byName = new Map();
    rows.forEach((row, i) => {
      const key = duplicateNameKey(row);
      if (!key) return;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(dataRowNumber(i));
    });
    for (const rowNumbers of byName.values()) {
      if (rowNumbers.length > 1) {
        duplicates.push({
          name: String(rows[rowNumbers[0] - 2][NAME]).trim(),
          rowNumbers,
        });
      }
    }
  }

  // Not a defect, and NOT to act on unasked: a fleet of 512 GB–1 TB machines is
  // real, and dividing it by 1024 corrupts it as surely as leaving a MiB column
  // alone. Only the user knows which they have.
  const machines = rows.filter(isMachineSized);
  const memoryUnit =
    present(MEM) && (medianMemory(machines, MEM) || 0) >= MEMORY_LOOKS_LIKE_MB
      ? { median: medianMemory(machines, MEM) }
      : null;

  // One question per distinct unrecognised value, however many rows carry it.
  const byType = new Map();
  rows.forEach((row, i) => {
    if (resourceTypeOf(row)) return;
    const value = resourceTypeText(row);
    const key = value.toLowerCase();
    if (!byType.has(key)) byType.set(key, { value, rowNumbers: [] });
    byType.get(key).rowNumbers.push(dataRowNumber(i));
  });

  // Uploaded columns the engine would overwrite or misread as its own output. They are
  // left in the data and ignored by a run, so the user is told rather than surprised.
  const reservedColumns =
    typeof isEngineOutputColumn === "function" && rows.length
      ? Object.keys(rows[0]).filter(isEngineOutputColumn)
      : [];
  return {
    issues,
    duplicates,
    memoryUnit,
    percentileOrder: findPercentileDisorder(rows),
    expectedUse,
    // The check ran on shipped limits for whatever these name, so say so.
    unusedUseLimits: storedUse.readable
      ? storedUse.problems
      : ["browser storage cannot be read"],
    confidence: confidenceNotice(rows),
    reservedColumns,
    unknownResourceTypes: [...byType.values()],
    blankAvailability: rows.flatMap((row, i) =>
      isDatabaseRow(row) && !String(row[DB_HA_COLUMN] ?? "").trim()
        ? [dataRowNumber(i)]
        : [],
    ),
  };
}

// Whether the engine sizes the row from its CPU Count and Memory (GB).
const isMachineSized = (row) => isComputeRow(row) || isNodePoolRow(row);

// What makes two rows the same machine. A VM keys on its name; a database or other
// service of the same name is a different thing, not a second copy of the VM.
function duplicateNameKey(row) {
  const name = String(row[COLUMN_MAPPINGS.vmName] ?? "")
    .trim()
    .toLowerCase();
  if (!name || isComputeRow(row)) return name;
  // Two clusters may each have a pool called "default".
  const cluster = isNodePoolRow(row)
    ? String(row[CLUSTER_NAME_COLUMN] ?? "")
        .trim()
        .toLowerCase()
    : "";
  return `${resourceTypeText(row).toLowerCase()}\u0000${cluster}\u0000${name}`;
}

// Documented defaults, not tuned constants: a fleet this small is one unusual VM
// away from a different aggregate; a few hundred is where one stops moving it.
const CONFIDENCE_FLEET_MEDIUM_MIN = 25;
const CONFIDENCE_FLEET_HIGH_MIN = 250;
// The statistics that can show a burst. An average cannot.
const CONFIDENCE_TAIL_STATISTICS = ["p90", "p95", "p99", "peak"];

// How much the DATA behind each row, and behind the whole file, supports a sizing.
// Two separate answers on purpose: ten thousand average-only rows raise the fleet
// tier but not any row's, and one rich row says nothing about the fleet.
// Per row, over the dimensions the row carries a reading for: every one has a
// percentile or peak reading → High; some → Medium; none → Low (average only, or
// nothing at all). It describes what the file carries, not what a run will size on.
function assessInputConfidence(rows) {
  const total = rows.filter(isMachineSized).length;
  const tiers = {
    high: /** @type {number[]} */ ([]),
    medium: /** @type {number[]} */ ([]),
    low: /** @type {number[]} */ ([]),
  };
  let carriesTail = false;
  const reads = (row, stat, dim) => readUtilizationReading(row, stat, dim) > 0;
  rows.forEach((row, i) => {
    if (!isMachineSized(row)) return;
    let dimsWithReading = 0;
    let dimsWithTail = 0;
    for (const dim of ["cpu", "memory"]) {
      const any =
        reads(row, "avg", dim) ||
        CONFIDENCE_TAIL_STATISTICS.some((s) => reads(row, s, dim));
      if (!any) continue;
      dimsWithReading += 1;
      if (CONFIDENCE_TAIL_STATISTICS.some((s) => reads(row, s, dim))) {
        dimsWithTail += 1;
      }
    }
    if (dimsWithTail > 0) carriesTail = true;
    const tier =
      dimsWithReading > 0 && dimsWithTail === dimsWithReading
        ? "high"
        : dimsWithTail > 0
          ? "medium"
          : "low";
    tiers[tier].push(dataRowNumber(i));
  });
  const fleetTier =
    total >= CONFIDENCE_FLEET_HIGH_MIN
      ? "high"
      : total >= CONFIDENCE_FLEET_MEDIUM_MIN
        ? "medium"
        : "low";
  return { total, tiers, carriesTail, fleet: fleetTier };
}

// What the upload notice says, or null when there is nothing worth saying. A file
// that carries no percentile or peak column at all is the ordinary average-only
// upload: naming it on every load would be noise. The notice earns its place when
// the file DOES carry richer readings and some rows fall short of them.
function confidenceNotice(rows) {
  if (!rows.length) return null;
  const c = assessInputConfidence(rows);
  if (!c.carriesTail || (!c.tiers.low.length && !c.tiers.medium.length)) {
    return null;
  }
  return c;
}

// The user confirmed the values are MiB. Re-derive from the untouched source rows
// with the unit set, not by dividing csvData in place, so everything downstream is
// rebuilt from one path and the recorded unit survives a later mapping edit.
function convertMemoryToGb() {
  const last = window._lastIngest;
  if (!last) return;

  // applyIngest clears the per-file acknowledgements (normally a NEW file
  // arriving). This is a remediation of the loaded file instead: dividing memory by
  // 1024 can't change which VM names repeat, so a duplicate answer already given
  // still holds — re-asking would look like it hadn't registered. Re-mapping
  // columns correctly does reset it (a different VM-name column changes duplicates).
  const duplicatesAnswered = window._duplicatesAcknowledged;
  const resourceTypesAnswered = window._resourceTypesAcknowledged;
  const availabilityAnswered = window._availabilityAcknowledged;

  applyIngest(last.headers, last.rows, last.mapping, {
    ...(last.units || {}),
    [COLUMN_MAPPINGS.memory]: "MB",
  });

  window._duplicatesAcknowledged = duplicatesAnswered;
  window._resourceTypesAcknowledged = resourceTypesAnswered;
  window._availabilityAcknowledged = availabilityAnswered;
  reportInputHygiene();
  showToast("Memory values converted from MB to GB", "success");
}

function keepMemoryAsGb() {
  window._memoryUnitAcknowledged = true;
  reportInputHygiene();
  showToast("Leaving memory values as GB", "info");
}

// At most a handful of row numbers inline — a list of four hundred is a wall, not
// a message.
function formatRowNumbers(rowNumbers, limit = 8) {
  const shown = rowNumbers.slice(0, limit).join(", ");
  const rest = rowNumbers.length - limit;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

function reportInputHygiene() {
  const el = document.getElementById("inputHygieneSection");
  if (!el) return;

  const report = analyzeInputHygiene(csvData);
  // The report is recomputed from the data every time, so a dismissal has to
  // live outside it — clearing the list in place would just be regenerated.
  if (window._duplicatesAcknowledged) report.duplicates = [];
  if (window._memoryUnitAcknowledged) report.memoryUnit = null;
  if (window._resourceTypesAcknowledged) report.unknownResourceTypes = [];
  if (window._availabilityAcknowledged) report.blankAvailability = [];
  window._inputHygiene = report;

  if (
    !report.issues.length &&
    !report.duplicates.length &&
    !report.memoryUnit &&
    !report.percentileOrder.length &&
    !report.expectedUse.outside.length &&
    !report.expectedUse.averageOnly.length &&
    !report.unusedUseLimits.length &&
    !report.confidence &&
    !report.reservedColumns.length &&
    !report.unknownResourceTypes.length &&
    !report.blankAvailability.length
  ) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }

  const errors = report.issues.filter((i) => i.severity === "error");
  const severityIcon = (s) =>
    s === "error" ? "❌" : s === "advisory" ? "🗓️" : "⚠️";
  const lines = report.issues
    .map(
      (i) =>
        `<li>${severityIcon(i.severity)} ${escapeHtml(i.label)} — ${
          i.rowNumbers.length
        } row${i.rowNumbers.length === 1 ? "" : "s"} (${escapeHtml(
          formatRowNumbers(i.rowNumbers),
        )})</li>`,
    )
    .join("");

  let dupBlock = "";
  if (report.duplicates.length) {
    const total = report.duplicates.reduce(
      (n, d) => n + d.rowNumbers.length - 1,
      0,
    );
    const examples = report.duplicates
      .slice(0, 5)
      .map(
        (d) =>
          `<li>“${escapeHtml(d.name)}” — rows ${escapeHtml(formatRowNumbers(d.rowNumbers))}</li>`,
      )
      .join("");
    const more =
      report.duplicates.length > 5
        ? `<li>…and ${report.duplicates.length - 5} more repeated names</li>`
        : "";
    dupBlock = `
      <p class="inl-54d32d80"><strong>🔁 ${report.duplicates.length} VM name${
        report.duplicates.length === 1 ? " is" : "s are"
      } used more than once</strong> (${total} extra row${total === 1 ? "" : "s"}).
      Are these the same VM listed twice, or different VMs that share a name?</p>
      <ul class="inl-4e824bb5">${examples}${more}</ul>
      <button${actionAttrs("click", "mergeDuplicateVmNames")} title="Keep the first row for each repeated name and drop the rest">🔗 Same VM — keep the first of each</button>
      <button class="inl-c937f3b8"${actionAttrs("click", "keepDuplicateVmNames")} title="Leave every row in place">↔️ Different VMs — keep them all</button>`;
  }

  let unitBlock = "";
  if (report.memoryUnit) {
    const median = report.memoryUnit.median;
    unitBlock = `
      <p class="inl-54d32d80"><strong>📐 Is the memory column in MB?</strong>
      The typical VM here reports ${escapeHtml(String(median))}, which is a lot of gigabytes
      but an ordinary number of mebibytes. Some inventory tools report memory in MiB without
      saying so in the header. If yours does, convert; if these really are ${escapeHtml(String(median))} GB
      machines, leave them.</p>
      <button${actionAttrs("click", "convertMemoryToGb")} title="Divide the memory column by 1024">📐 They are MB — convert to GB</button>
      <button class="inl-c937f3b8"${actionAttrs("click", "keepMemoryAsGb")} title="Leave the memory values exactly as they are">✔️ They are GB — leave them</button>`;
  }

  // A question with no button: only the file or the column mapping can answer it.
  let orderBlock = "";
  if (report.percentileOrder.length) {
    const name = (s) => (s === "peak" ? "Peak" : s);
    const items = report.percentileOrder
      .map(
        (q) =>
          `<li>${q.dimension}: ${name(q.lower)} is higher than ${name(q.upper)} — ${q.rowNumbers.length} row${
            q.rowNumbers.length === 1 ? "" : "s"
          } (${escapeHtml(formatRowNumbers(q.rowNumbers))})</li>`,
      )
      .join("");
    orderBlock = `
      <p class="inl-54d32d80"><strong>📈 Are these utilization readings right?</strong>
      A higher percentile cannot read lower than a lower one, and no percentile can exceed the Peak.
      Are the columns mapped to the right statistics, or are the figures wrong in the file?
      Nothing has been changed: check with “Edit mapping”, or correct the file and load it again.</p>
      <ul class="inl-4e824bb5">${items}</ul>`;
  }

  // Like the order question, only the file can answer this one.
  let useBlock = "";
  const { outside, averageOnly } = report.expectedUse;
  if (outside.length) {
    const items = outside
      .map(
        (q) =>
          `<li>${q.criticality.charAt(0).toUpperCase() + q.criticality.slice(1)}: ${q.dimension} p95 is ${q.side} ${q.limit}% — ${q.rowNumbers.length} row${
            q.rowNumbers.length === 1 ? "" : "s"
          } (${escapeHtml(formatRowNumbers(q.rowNumbers))})</li>`,
      )
      .join("");
    useBlock = `
      <p class="inl-54d32d80"><strong>🎯 Does this use fit the Criticality?</strong>
      These machines read outside what is expected of them. Is the Criticality right, and is the reading?
      Nothing has been changed, and recommendations are not affected. A machine that is meant to run like this can
      say so in the ${COLUMN_MAPPINGS.expectedUseMin} and ${COLUMN_MAPPINGS.expectedUseMax} columns.</p>
      <ul class="inl-4e824bb5">${items}</ul>`;
  }
  if (averageOnly.length) {
    const one = averageOnly.length === 1;
    useBlock += `
      <p class="inl-54d32d80">${averageOnly.length} row${one ? " has" : "s have"} an average but no p95 reading, so ${one ? "it was" : "they were"}
      not checked against ${one ? "its" : "their"} Criticality (rows ${escapeHtml(formatRowNumbers(averageOnly))}).</p>`;
  }

  if (report.unusedUseLimits.length) {
    useBlock += `
      <p class="inl-54d32d80"><strong>⚠️ Saved expected-use limits were not used in full</strong>
      — ${escapeHtml(report.unusedUseLimits.join("; "))}. The shipped limits were checked in their place.
      Open the Sizing Policy section to save them again.</p>`;
  }

  let confidenceBlock = "";
  if (report.confidence) {
    const c = report.confidence;
    const count = (n) => `${n} VM${n === 1 ? "" : "s"}`;
    const rowList = (list) => ` (rows ${escapeHtml(formatRowNumbers(list))})`;
    const items = [
      `<li>High: ${count(c.tiers.high.length)}, a percentile or peak reading for everything they report.</li>`,
    ];
    if (c.tiers.medium.length) {
      items.push(
        `<li>Medium: ${count(c.tiers.medium.length)}, a percentile or peak reading for only one of CPU and memory${rowList(c.tiers.medium)}.</li>`,
      );
    }
    if (c.tiers.low.length) {
      items.push(
        `<li>Low: ${count(c.tiers.low.length)}, an average only or no utilization reading, so bursts are invisible${rowList(c.tiers.low)}.</li>`,
      );
    }
    const fleetReason = {
      low: `fewer than ${CONFIDENCE_FLEET_MEDIUM_MIN} VMs, so a single unusual VM moves the estimate`,
      medium: `${CONFIDENCE_FLEET_MEDIUM_MIN} to ${CONFIDENCE_FLEET_HIGH_MIN - 1} VMs`,
      high: `${CONFIDENCE_FLEET_HIGH_MIN} or more VMs`,
    }[c.fleet];
    confidenceBlock = `
      <p class="inl-54d32d80"><strong>📊 How well the data supports sizing</strong>
      — per VM, and for the file as a whole. The two are separate: more VMs do not make a thin row richer.</p>
      <ul class="inl-4e824bb5">${items.join("")}</ul>
      <p class="inl-54d32d80">Whole file: <strong>${c.fleet.charAt(0).toUpperCase() + c.fleet.slice(1)}</strong> — ${fleetReason}.</p>`;
  }

  let reservedBlock = "";
  if (report.reservedColumns.length) {
    const one = report.reservedColumns.length === 1;
    const names = report.reservedColumns
      .map((c) => `<code>${escapeHtml(c)}</code>`)
      .join(", ");
    reservedBlock = `
      <p class="inl-54d32d80"><strong>🏷️ ${one ? "A column is" : "Columns are"} named like this tool's own output</strong>
      — ${names}. A run ignores ${one ? "it" : "them"} and writes its own column${one ? "" : "s"} of ${one ? "that name" : "those names"},
      so the ${one ? "value" : "values"} here ${one ? "is" : "are"} not carried into the results. This usually means an earlier export was
      uploaded again. Rename ${one ? "it" : "them"} in the file to keep ${one ? "its values" : "their values"} next to the results.</p>`;
  }

  // The value is the file's own text, so the buttons carry its index, never the text.
  let typeBlock = "";
  window._unknownResourceTypes = report.unknownResourceTypes;
  if (report.unknownResourceTypes.length) {
    const items = report.unknownResourceTypes
      .map(
        (q, index) =>
          `<li>“${escapeHtml(q.value)}” — ${q.rowNumbers.length} row${
            q.rowNumbers.length === 1 ? "" : "s"
          } (${escapeHtml(formatRowNumbers(q.rowNumbers))})
          <button${actionAttrs("click", "treatResourceTypeAsCompute", [index])} title="Set these rows to compute and size them as VMs">These are VMs: size them</button></li>`,
      )
      .join("");
    typeBlock = `
      <p class="inl-54d32d80"><strong>🧩 What are these resources?</strong>
      These ${COLUMN_MAPPINGS.resourceType} values are not recognised. The known ones are
      compute (or vm), database, kubernetes, storage and serverless. Rows left as they are will not be sized.</p>
      <ul class="inl-4e824bb5">${items}</ul>
      <button${actionAttrs("click", "keepResourceTypesUnsized")} title="Leave these rows unsized">Leave them unsized</button>`;
  }

  let availabilityBlock = "";
  if (report.blankAvailability.length) {
    const count = report.blankAvailability.length;
    availabilityBlock = `
      <p class="inl-54d32d80"><strong>🗄️ Are these databases highly available?</strong>
      ${count} database row${count === 1 ? " has" : "s have"} no ${DB_HA_COLUMN} value
      (${escapeHtml(formatRowNumbers(report.blankAvailability))}). Unanswered rows are not sized.</p>
      <button${actionAttrs("click", "answerAvailability", ["Yes"])} title="Size these rows with a standby">Yes, highly available</button>
      <button${actionAttrs("click", "answerAvailability", ["No"])} title="Size these rows as single instances">No, single instance</button>
      <button${actionAttrs("click", "keepAvailabilityBlank")} title="Leave these rows unsized">Leave them unanswered</button>`;
  }

  const headline = lines
    ? "the file loaded, but some rows look wrong."
    : unitBlock ||
        dupBlock ||
        orderBlock ||
        typeBlock ||
        availabilityBlock ||
        outside.length
      ? "the file loaded. One thing is worth confirming."
      : averageOnly.length && !confidenceBlock && !reservedBlock
        ? "the file loaded. Some rows could not be checked against their Criticality."
        : "the file loaded. Some rows carry less utilization data than others.";
  el.className = `alert alert-${errors.length ? "warning" : "info"}`;
  el.innerHTML = `
    <strong>🩺 Input check</strong> — ${headline}
    ${errors.length ? "Rows with a ❌ will not size sensibly." : ""}
    ${lines ? `<ul class="inl-8c01764b">${lines}</ul>` : ""}
    ${typeBlock}
    ${availabilityBlock}
    ${unitBlock}
    ${dupBlock}
    ${orderBlock}
    ${useBlock}
    ${reservedBlock}
    ${confidenceBlock}`;
  el.classList.remove("hidden");
}

// The file's one answer for its blank availability cells. Written into the rows, like
// the resource-type answer below. Every row gets the column, because the preview and the
// exports take their headers from the first one.
function answerAvailability(answer) {
  if (answer !== "Yes" && answer !== "No") return;
  const blank = (row, column) => !String(row[column] ?? "").trim();
  const unanswered = (row) => isDatabaseRow(row) && blank(row, DB_HA_COLUMN);
  const count = csvData.filter(unanswered).length;
  if (!count) return;
  const withColumn = (row, column) =>
    Object.prototype.hasOwnProperty.call(row, column)
      ? row
      : { ...row, [column]: "" };
  csvData = csvData.map((row) =>
    unanswered(row)
      ? { ...row, [DB_HA_COLUMN]: answer }
      : withColumn(row, DB_HA_COLUMN),
  );
  const last = window._lastIngest;
  if (last) {
    const sourceOf = (canonical) =>
      Object.keys(last.mapping).find((s) => last.mapping[s] === canonical);
    const type = sourceOf(RESOURCE_TYPE_COLUMN) || RESOURCE_TYPE_COLUMN;
    const ha = sourceOf(DB_HA_COLUMN) || DB_HA_COLUMN;
    last.rows = last.rows.map((row) =>
      String(row[type] ?? "")
        .trim()
        .toLowerCase() === "database" && blank(row, ha)
        ? { ...row, [ha]: answer }
        : withColumn(row, ha),
    );
    if (!last.headers.includes(ha)) {
      last.headers = [...last.headers, ha];
      last.mapping = { ...last.mapping, [ha]: DB_HA_COLUMN };
    }
  }
  if (!columnHeaders.includes(DB_HA_COLUMN)) {
    columnHeaders.push(DB_HA_COLUMN);
  }

  window._ingestToken = (window._ingestToken || 0) + 1;
  reportInputHygiene();
  updateStaleResultsNotice();
  showToast(
    `High Availability set to ${answer} on ${count} row${count === 1 ? "" : "s"}`,
    "success",
  );
}

function keepAvailabilityBlank() {
  window._availabilityAcknowledged = true;
  reportInputHygiene();
  showToast("Those rows will be listed as not sized", "info");
}

// The user says an unrecognised value means a VM. Written into the rows, so the run,
// the exports and a later unit conversion all read the answer.
function treatResourceTypeAsCompute(index) {
  const question = (window._unknownResourceTypes || [])[index];
  if (!question) return;
  const wanted = question.value.toLowerCase();
  const answer = (column) => (row) =>
    String(row[column] ?? "")
      .trim()
      .toLowerCase() === wanted
      ? { ...row, [column]: "compute" }
      : row;

  csvData = csvData.map(answer(RESOURCE_TYPE_COLUMN));
  const last = window._lastIngest;
  const source =
    last &&
    Object.keys(last.mapping).find(
      (s) => last.mapping[s] === RESOURCE_TYPE_COLUMN,
    );
  if (source) last.rows = last.rows.map(answer(source));

  window._ingestToken = (window._ingestToken || 0) + 1;
  reportInputHygiene();
  updateStaleResultsNotice();
  showToast(
    `${question.rowNumbers.length} row${question.rowNumbers.length === 1 ? "" : "s"} set to compute`,
    "success",
  );
}

function keepResourceTypesUnsized() {
  window._resourceTypesAcknowledged = true;
  reportInputHygiene();
  showToast("Those rows will be listed as not sized", "info");
}

// Same VM listed twice: keep the first occurrence of each name.
//
// csvData and _lastIngest.rows are parallel (the former is the latter mapped), so
// both must be pruned by the same indexes — pruning only csvData left the source
// rows intact, and re-deriving from them resurrected every duplicate.
function mergeDuplicateVmNames() {
  const seen = new Set();
  const keep = [];

  csvData.forEach((row, index) => {
    const key = duplicateNameKey(row);
    if (!key) {
      keep.push(index); // blank names are reported separately, not merged
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    keep.push(index);
  });

  const removed = csvData.length - keep.length;
  if (!removed) return;

  const kept = new Set(keep);
  csvData = csvData.filter((_row, index) => kept.has(index));
  if (window._lastIngest && Array.isArray(window._lastIngest.rows)) {
    window._lastIngest.rows = window._lastIngest.rows.filter((_row, index) =>
      kept.has(index),
    );
  }

  // Results on screen still list the removed rows.
  window._ingestToken = (window._ingestToken || 0) + 1;

  showToast(
    `Removed ${removed} duplicate row${removed === 1 ? "" : "s"}`,
    "success",
  );

  // Rows changed, so everything derived from them is redone (region chips,
  // app→workload panel described the old set).
  showFileStatistics();
  reportInputHygiene();
  validateCsvRegions();
  maybeShowAppMappingPanel();
  updateStaleResultsNotice();
}

// Different VMs that share a name: leave the rows alone, and stop asking.
function keepDuplicateVmNames() {
  window._duplicatesAcknowledged = true;
  reportInputHygiene();
  showToast("Keeping every row — repeated names left as they are", "info");
}

// Renders the mapping panel: one dropdown per canonical, prefilled with auto-match
// guesses; pipeline stays deferred until Confirm. opts.isEdit reopens over
// already-applied data — nothing changes unless the user confirms; Cancel closes.
function showColumnMappingPanel(headers, match, opts = {}) {
  const panel = document.getElementById("columnMappingSection");

  if (!panel) {
    // Page has no panel placeholder — apply best-effort mapping. Consult the
    // preset (as below): a recognised MiB format may have needed review for some
    // OTHER column, and there's no unit dropdown here — trusting the header name
    // alone would call MiB "GB", a silent 1024x.
    if (!opts.isEdit) {
      applyIngest(
        headers,
        window._pendingIngest.rows,
        match.mapping,
        match.units ||
          presetUnits(match.preset, match.mapping) ||
          detectSizeUnits(match.mapping),
      );
    }
    return;
  }

  const canonicals = pageCanonicals();
  const required = REQUIRED_CANONICALS;
  const guessBySource = match.mapping; // source → canonical
  const guessedSource = {};
  Object.entries(guessBySource).forEach(([source, canonical]) => {
    guessedSource[canonical] = source;
  });
  // Ambiguous canonicals: preselect nothing, list candidates in the label
  const ambiguousByCanonical = {};
  match.ambiguous.forEach((a) => {
    ambiguousByCanonical[a.canonical] = a.candidates;
  });

  // Memory unit prefill, in order of authority: units already applied (edit mode),
  // then the recognised format, then the header name.
  //
  // The preset must be consulted HERE, not only on the silent path: a recognised
  // RVTools file can still reach this panel (another column ambiguous), where the
  // header alone says "Memory" and means GB. Prefilling GB for a file identified as
  // MiB invites confirming a 1024x error, with only the median hygiene question to
  // catch it.
  const prefillUnits =
    match.units ||
    presetUnits(match.preset, match.mapping) ||
    detectSizeUnits(match.mapping);
  const unitFor = (canonical) =>
    prefillUnits[canonical] === "MB" ? "MB" : "GB";

  const selectRows = canonicals
    .map((canonical, idx) => {
      const isSize = SIZE_COLUMNS.includes(canonical);
      const isMemory = canonical === COLUMN_MAPPINGS.memory;
      const unitId = SIZE_UNIT_IDS[canonical];
      const sizeNoun = isMemory ? "memory" : "disk";
      const options = [
        `<option value="">— not present —</option>`,
        ...headers.map((h, i) => {
          const selected = guessedSource[canonical] === h ? " selected" : "";
          return `<option value="${i}"${selected}>${escapeHtml(h)}</option>`;
        }),
      ].join("");
      const reqMark = required.includes(canonical)
        ? ' <span class="inl-69092d65">*</span>'
        : "";
      const ambiguousNote = ambiguousByCanonical[canonical]
        ? `<span class="inl-0fd07c97"> (several columns could match — please pick one)</span>`
        : "";
      const syncAttr = isSize
        ? `${actionAttrs("change", "_syncSizeUnit", [unitId, { $: "this" }])}`
        : "";
      const unitSelect = isSize
        ? ` <select id="${unitId}" class="form-control inl-19e54f47" aria-label="Unit of the ${sizeNoun} values in your file" title="RVTools-style exports list ${sizeNoun} in MB — pick MB to convert to GB automatically">
            <option value="GB"${unitFor(canonical) === "GB" ? " selected" : ""}>values are GB</option>
            <option value="MB"${unitFor(canonical) === "MB" ? " selected" : ""}>values are MB → ÷1024</option>
          </select>`
        : "";
      return `
        <div class="inl-fbd145b5">
          <label class="inl-75946f8f" for="colmap_${idx}">${escapeHtml(canonical)}${reqMark}${ambiguousNote}</label>
          <select id="colmap_${idx}" data-canonical="${escapeHtml(canonical)}"${syncAttr} class="form-control inl-28217ba5">${options}</select>${unitSelect}
        </div>`;
    })
    .join("");

  const intro = opts.isEdit
    ? `Adjust which of your columns maps to each field, then confirm to re-apply (<span class="inl-69092d65">*</span> = required). Nothing changes until you confirm.`
    : `Some column names couldn't be matched automatically. Pick which of your columns corresponds to each field (<span class="inl-69092d65">*</span> = required).`;
  const cancelBtn = opts.isEdit
    ? ` <button class="btn btn-secondary inl-36ca0aff"${actionAttrs("click", "cancelColumnMapping")}>Cancel</button>`
    : "";

  panel.innerHTML = `
    <div class="stats-info">
      <p><strong>🔗 Map Your Columns</strong></p>
      <p class="inl-eefff2f8">${intro}</p>
      ${selectRows}
      <p class="inl-16c5fe6f">Compliance, Exclude, and Include Only accept comma-separated values (e.g. "m5,m6"). Min Gen is native per provider: AWS Min Gen, Azure Min Gen, GCP Min Gen.</p>
      <button class="btn btn-primary inl-36ca0aff"${actionAttrs("click", "applyColumnMapping")}>✔️ Confirm Mapping</button>${cancelBtn}
    </div>
  `;
  panel.classList.remove("hidden");

  if (!opts.isEdit) {
    const fileStatus = document.getElementById("fileStatus");
    if (fileStatus) {
      fileStatus.className = "alert alert-warning";
      fileStatus.innerHTML = `⚠️ Please review the column mapping below, then confirm to continue.`;
      fileStatus.classList.remove("hidden");
    }
  }
}

// Keeps a size-unit dropdown (memory or disk) in step with the chosen source
// column: picking a column whose name ends in MB/MiB flips that unit to MB.
window._syncSizeUnit = function (unitId, select) {
  const unitSelect = document.getElementById(unitId);
  if (!unitSelect || !select || !select.options) return;
  const label = select.options[select.selectedIndex]
    ? select.options[select.selectedIndex].text || ""
    : "";
  unitSelect.value = isMbHeader(label) ? "MB" : "GB";
};

// "Edit mapping" button: reopens the panel prefilled with the mapping that
// is currently applied, using the original (pre-rewrite) headers and rows
function editColumnMapping() {
  const last = window._lastIngest;
  if (!last) return;
  window._pendingIngest = {
    headers: last.headers,
    rows: last.rows,
    match: {
      mapping: last.mapping,
      ambiguous: [],
      unmatchedRequired: [],
      units: last.units || {},
    },
  };
  showColumnMappingPanel(last.headers, window._pendingIngest.match, {
    isEdit: true,
  });
  const panel = document.getElementById("columnMappingSection");
  if (panel && panel.scrollIntoView) {
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

// Cancel button (edit mode only): close the panel, keep the applied mapping
function cancelColumnMapping() {
  window._pendingIngest = null;
  const panel = document.getElementById("columnMappingSection");
  if (panel) {
    panel.classList.add("hidden");
    panel.innerHTML = "";
  }
}

// Confirm button handler for the mapping panel
function applyColumnMapping() {
  const pending = window._pendingIngest;
  if (!pending) return;

  const canonicals = pageCanonicals();
  const required = REQUIRED_CANONICALS;
  const mapping = {};
  const usedSources = new Set();

  for (let idx = 0; idx < canonicals.length; idx++) {
    const select = document.getElementById(`colmap_${idx}`);
    if (!select || select.value === "") continue;
    const source = pending.headers[parseInt(select.value, 10)];
    if (usedSources.has(source)) {
      showToast(
        `Column "${source}" is assigned to more than one field. Each column can map to only one field.`,
        "warning",
      );
      return;
    }
    usedSources.add(source);
    mapping[source] = canonicals[idx];
  }

  const missingRequired = required.filter(
    (canonical) => !Object.values(mapping).includes(canonical),
  );
  if (missingRequired.length) {
    showToast(
      `Please assign a column for: ${missingRequired.join(", ")}`,
      "warning",
    );
    return;
  }

  // Size-column units (memory AND disk). Start from what the recognised format or
  // header names imply for every size column (so a MiB disk isn't left unconverted
  // because memory resolved first), then let each manual dropdown override its own
  // column. Writing "GB" explicitly overrides an auto-detected "MB" and is a no-op
  // in the conversion below.
  const preset = pending.match && pending.match.preset;
  const units = presetUnits(preset, mapping) || detectSizeUnits(mapping) || {};
  for (const [canonical, id] of Object.entries(SIZE_UNIT_IDS)) {
    if (!Object.values(mapping).includes(canonical)) {
      delete units[canonical];
      continue;
    }
    const sel = document.getElementById(id);
    if (sel && sel.value) units[canonical] = sel.value === "MB" ? "MB" : "GB";
  }

  // The FILE signature, captured before any derived column was added. Signing
  // pending.headers would include the derived column and produce a key no later
  // upload could match — saved and never replayed.
  saveColumnMapping(
    pending.signature ||
      window._fileSignature ||
      headerSignature(pending.headers),
    mapping,
    units,
  );
  applyIngest(pending.headers, pending.rows, mapping, units);
}

// ─── App → workload mapping panel ─────────────────────────────────────────────
// Appears after ingest when the file has "App Name" but no per-row "Workload":
// assigning a workload per application lets every VM in that app inherit it at
// generation. Optional — the panel only persists the map; generation reads it
// (resolveRowWorkload in the factory).
function maybeShowAppMappingPanel() {
  const panel = document.getElementById("appMappingSection");
  if (!panel) return;

  const hasApp = columnHeaders.includes(APP_NAME_CANONICAL);
  const hasWorkload = columnHeaders.includes("Workload");
  // Dedupe case-insensitively (the map keys on the lowercased name), keeping
  // first-seen casing for the label, else "Billing"/"billing" render as two rows
  // that save to the same key.
  const apps = hasApp
    ? Array.from(
        csvData
          .reduce((seen, r) => {
            const raw = (r[APP_NAME_CANONICAL] || "").trim();
            if (raw && !seen.has(raw.toLowerCase())) {
              seen.set(raw.toLowerCase(), raw);
            }
            return seen;
          }, new Map())
          .values(),
      ).sort((a, b) => a.localeCompare(b))
    : [];

  // Nothing to map: no App Name column, an explicit Workload column already
  // wins, or the App Name column is empty on every row.
  if (!hasApp || hasWorkload || !apps.length) {
    panel.classList.add("hidden");
    panel.innerHTML = "";
    return;
  }

  const saved = loadAppWorkloadMap();
  const rows = apps
    .map((app, idx) => {
      // safeMapGet (defined in instance-selector-factory.js) guards against
      // inherited Object.prototype keys like an app literally named "constructor"
      const cur = safeMapGet(saved, app.toLowerCase());
      const opts = [
        `<option value="">— use page default —</option>`,
        ...APP_WORKLOAD_OPTIONS.map(
          (w) =>
            `<option value="${escapeHtml(w)}"${cur === w ? " selected" : ""}>${escapeHtml(w)}</option>`,
        ),
      ].join("");
      return `
        <div class="inl-fbd145b5">
          <label class="inl-6ffc2fb3" for="appmap_${idx}">${escapeHtml(app)}</label>
          <select id="appmap_${idx}" data-app="${escapeHtml(app)}" class="form-control inl-b746efa1">${opts}</select>
        </div>`;
    })
    .join("");

  panel.innerHTML = `
    <div class="stats-info">
      <p><strong>🧩 Map Applications to Workloads</strong> <span class="inl-1a752b01">(optional)</span></p>
      <p class="inl-eefff2f8">Your file has an <strong>App Name</strong> column but no <strong>Workload</strong> column. Assign a workload per application and every VM in it inherits that workload when you generate. Precedence: a row's own Workload cell → this map → page default → General.</p>
      ${rows}
      <button class="btn btn-primary inl-36ca0aff"${actionAttrs("click", "applyAppMapping")}>💾 Save App Workloads</button>
      <span class="inl-619fe476" id="appMappingStatus" role="status"></span>
    </div>`;
  panel.classList.remove("hidden");
}

// Save button: merge the panel's selections into the persisted app→workload
// map (blank = clear that app so it falls back to the page default).
function applyAppMapping() {
  const panel = document.getElementById("appMappingSection");
  if (!panel) return;
  const map = loadAppWorkloadMap();
  /** @type {NodeListOf<HTMLSelectElement>} */ (
    panel.querySelectorAll("select[data-app]")
  ).forEach((sel) => {
    const app = (sel.getAttribute("data-app") || "").toLowerCase();
    if (!app) return;
    if (sel.value) setOwnKey(map, app, sel.value);
    else delete map[app];
  });
  const ok = saveAppWorkloadMap(map);
  const status = document.getElementById("appMappingStatus");
  if (status) {
    status.textContent = ok
      ? "✓ Saved — applied on the next Generate"
      : "⚠️ Could not save — browser storage is unavailable";
    // Base color is success green; recolor on failure so the warning doesn't read
    // as success.
    status.style.color = ok ? "var(--good-strong)" : "var(--red-strong)";
  }
}

// Parse CSV line handling quoted values
function parseCSVLine(line, delimiter = ",") {
  const result = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    const nextChar = line[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        current += '"';
        i++; // Skip next quote
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === delimiter && !inQuotes) {
      result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  result.push(current.trim());
  return result;
}

// Copying from Excel/Sheets gives tab-separated text; from a CSV, commas. Let the
// header line decide by whichever character divides it; a single-column file has
// neither and falls to the comma.
//
// Only delimiters OUTSIDE quotes count: a header like
//   "VM, display name"<TAB>CPU Count
// has one comma and one tab, but the comma is inside a quoted cell — counting it
// naively would call the file comma-separated and shred every row.
function sniffDelimiter(headerLine) {
  let tabs = 0;
  let commas = 0;
  let inQuotes = false;

  for (let i = 0; i < headerLine.length; i++) {
    const char = headerLine[i];
    if (char === '"') {
      // A doubled quote is an escaped literal, not a boundary
      if (inQuotes && headerLine[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (char === "\t") tabs++;
      else if (char === ",") commas++;
    }
  }
  return tabs > commas ? "\t" : ",";
}

// Split delimited text into RECORDS, honouring quotes. A newline ends a record
// only OUTSIDE a quoted field; a newline INSIDE quotes is a data character of a
// multi-line cell (RFC-4180) and is kept. Splitting on "\n" first (as this used
// to) tore such a cell across records before parseCSVLine ever ran. Every char is
// preserved verbatim so parseCSVLine re-parses each record as one physical line.
// A doubled quote inside a field is one escaped literal, not a state toggle.
function splitRecords(text) {
  const normalized = text.replace(/\r\n?/g, "\n");
  /** @type {string[] & { unterminatedQuote?: boolean }} */
  const records = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i];
    if (char === '"') {
      if (inQuotes && normalized[i + 1] === '"') {
        current += '""'; // escaped quote pair — kept for parseCSVLine to collapse
        i++;
      } else {
        inQuotes = !inQuotes;
        current += char;
      }
    } else if (char === "\n" && !inQuotes) {
      records.push(current);
      current = "";
    } else {
      current += char; // includes a newline when inQuotes — the multi-line cell
    }
  }
  if (current.length) records.push(current);
  // A quote left open at end-of-input means malformed: every record after the
  // stray quote was absorbed into this last one (state never reset, so no later
  // "\n" was a boundary). Expose it so the caller can warn rather than ship one row.
  records.unterminatedQuote = inQuotes;
  return records;
}

// Text (file contents or a paste) → { headers, rows }. The one place that turns
// delimited text into rows; upload and paste both use it, so they can't drift.
function parseDelimitedText(text) {
  // Capture the malformed-quote flag BEFORE filtering — .filter() drops the
  // property splitRecords hung on the array.
  const raw = splitRecords(text);
  const unterminatedQuote = raw.unterminatedQuote === true;
  const records = raw.filter((record) => record.trim() !== "");
  if (!records.length) return { headers: [], rows: [], unterminatedQuote };

  const delimiter = sniffDelimiter(records[0]);
  const cells = parseCSVLine(records[0], delimiter);
  // No row is built for a header over the column limit: rows x columns is what freezes
  // the tab. The callers refuse it on the header count.
  if (cells.length > MAX_INVENTORY_COLUMNS) {
    return { headers: cells, rows: [], unterminatedQuote };
  }
  const headers = dedupeHeaders(cells);
  const rows = records.slice(1).map((record) => {
    const values = parseCSVLine(record, delimiter);
    const row = {};
    headers.forEach((header, index) => {
      // Same normalization as the workbook path: a spreadsheet-exported CSV
      // carries the same "16,384" cells, quoted.
      row[header] = normalizeCellValue(values[index]);
    });
    return row;
  });
  return { headers, rows, unterminatedQuote };
}

// Shared warning for an unclosed quote. Kept out of parseDelimitedText so that
// stays pure/node-testable; the toast is browser-only.
function warnUnterminatedQuote() {
  showToast(
    "A quoted value was never closed — every row after the stray double-quote " +
      'was merged into one. Check the file for an unbalanced " character.',
    "warning",
  );
}
