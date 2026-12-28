// The one styled .xlsx writer: both Excel exports hand it neutral sheets
// ({ name, rows, cols: [{wch}], merges, autofilter }) and a map of style names.
// Uploads are parsed elsewhere (ingest.js); this engine only writes.

const XLSX_WRITER_SRC = "js/vendor/write-excel-file.min.js";

// Added to a column's character count so text of that length is not clipped.
const XLSX_COLUMN_PADDING = 0.83203125;

const XLSX_HEADER_STYLE = {
  fontWeight: "bold",
  textColor: "#FFFFFF",
  backgroundColor: "#4C63D2",
  align: "left",
  alignVertical: "center",
};

// Characters XML 1.0 cannot carry. The writer drops them from what it writes, so
// sheet names and the links naming them must have dropped the same ones first.
const XLSX_UNSAFE_CHARS =
  /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\uD800-\uDFFF\uFDD0-\uFDEF\uFFFD-\uFFFF]/g;
function xlsxSafeText(value) {
  return String(value).replace(XLSX_UNSAFE_CHARS, (m) =>
    m.length === 2 ? m : "",
  );
}

function xlsxXmlAttr(value) {
  return xlsxSafeText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Excel does not accept a longer cell; the cut is stated in the cell itself.
const XLSX_CELL_LIMIT = 32767;
const XLSX_CUT_NOTE = " [cut at Excel's 32,767-character limit]";
function xlsxFitCell(text) {
  if (text.length <= XLSX_CELL_LIMIT) return text;
  // Cleaned again: the cut can split a surrogate pair.
  return (
    xlsxSafeText(text.slice(0, XLSX_CELL_LIMIT - XLSX_CUT_NOTE.length)) +
    XLSX_CUT_NOTE
  );
}

// A neutral cell (primitive, or { v, s, z }) as a writer cell. The type is always
// stated and no formula is ever passed on, so text opening "=", "+", "-" or "@"
// stays text.
function xlsxCell(cell, styles) {
  const obj = cell !== null && typeof cell === "object" ? cell : { v: cell };
  const value = obj.v ?? "";
  const numeric =
    typeof value === "number" && Number.isFinite(value) && obj.t !== "s";
  const out = {
    ...((obj.s && styles[obj.s]) || {}),
    type: numeric ? Number : String,
    value: numeric ? value : xlsxFitCell(String(value)),
  };
  if (obj.z && numeric) out.format = obj.z;
  return out;
}

// "A4:M7" → the writer's 1-based { from, to }.
function xlsxRange(ref) {
  const [from, to] = ref.split(":").map((a) => {
    const [col] = a.split(/\d/, 1);
    const row = a.slice(col.length);
    const column = [...col].reduce(
      (n, ch) => n * 26 + ch.charCodeAt(0) - 64,
      0,
    );
    return { row: Number(row), column };
  });
  return { from, to };
}

function xlsxSheet(sheet, styles) {
  const links = [];
  const data = sheet.rows.map((row, r) =>
    row.map((cell, c) => {
      if (cell && typeof cell === "object" && cell.l)
        links.push({ row: r, column: c, ...cell.l });
      return xlsxCell(cell, styles);
    }),
  );
  // The writer wants a merged run as a span on its first cell, the rest empty.
  (sheet.merges || []).forEach(({ s, e }) => {
    data[s.r][s.c].columnSpan = e.c - s.c + 1;
    for (let c = s.c + 1; c <= e.c; c++) data[s.r][c] = null;
  });
  const out = {
    sheet: xlsxSafeText(sheet.name),
    data,
    links,
    columns: (sheet.cols || []).map((col) => ({
      width: col.wch + XLSX_COLUMN_PADDING,
    })),
  };
  if (sheet.autofilter) out.autoFilter = xlsxRange(sheet.autofilter);
  return out;
}

function xlsxLinkAddress(row, column) {
  let col = "";
  for (let n = column + 1; n; n = Math.floor((n - 1) / 26))
    col = String.fromCharCode(65 + ((n - 1) % 26)) + col;
  return col + (row + 1);
}

// The writer has no in-workbook links, so they are added to the sheet XML, ahead
// of the elements the schema places after <hyperlinks>.
const XLSX_HYPERLINKS = {
  files: {
    transform: {
      "xl/worksheets/sheet{id}.xml": {
        transform(xml, sheet) {
          if (!sheet.links || !sheet.links.length) return xml;
          const links = sheet.links.map(
            (l) =>
              `<hyperlink ref="${xlsxLinkAddress(l.row, l.column)}"` +
              ` location="${xlsxXmlAttr(l.Target.replace(/^#/, ""))}"` +
              ` tooltip="${xlsxXmlAttr(l.Tooltip)}"/>`,
          );
          let at = xml.search(
            /<(printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|drawing|legacyDrawing|tableParts)[\s/>]/,
          );
          if (at < 0) at = xml.lastIndexOf("</worksheet>");
          return `${xml.slice(0, at)}<hyperlinks>${links.join("")}</hyperlinks>${xml.slice(at)}`;
        },
      },
    },
  },
};

// `write` is the vendored writeXlsxFile; the result offers toFile() and toBlob().
// worker: false because the writer's worker is a blob: script, which the CSP blocks.
function buildXlsx(write, sheets, styles) {
  return write(
    sheets.map((s) => xlsxSheet(s, styles)),
    {
      worker: false,
      fontFamily: "Calibri",
      fontSize: 11,
      features: [XLSX_HYPERLINKS],
    },
  );
}

let _xlsxWriterPromise = null;
function ensureXlsxWriter() {
  if (_xlsxWriterPromise) return _xlsxWriterPromise;
  _xlsxWriterPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    // Relative to the page (repo root), not to this module.
    s.src = XLSX_WRITER_SRC;
    s.onload = () => resolve(window.writeXlsxFile);
    s.onerror = () => {
      s.remove();
      // Drop the cached rejection so a later click retries.
      _xlsxWriterPromise = null;
      reject(new Error("failed to load " + XLSX_WRITER_SRC));
    };
    document.head.appendChild(s);
  });
  return _xlsxWriterPromise;
}

async function downloadXlsx(sheets, styles, fileName) {
  const write = await ensureXlsxWriter();
  await buildXlsx(write, sheets, styles).toFile(fileName);
}
