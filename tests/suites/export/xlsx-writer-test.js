// The styled .xlsx writer (src/features/xlsx-writer.js) over the vendored
// write-excel-file bundle. Covers what only the written bytes show: no formula is
// ever produced, markup and unwritable characters stay inert, sheet names and the
// links naming them agree, styles and widths reach the file, and no worker is
// started (the CSP refuses the writer's blob: worker).
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

const { REPO, makeChecker, settles } = require("../harness");
const { check, state } = makeChecker();

// Parts of a zip, by name, from its central directory.
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(end + 16);
  const parts = {};
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const start =
      lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    parts[name] = (method ? zlib.inflateRawSync(raw) : raw).toString("utf8");
    p += 46 + nlen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return parts;
}

let workers = 0;
const sandbox = {
  console: { log() {}, warn() {}, error() {} },
  setTimeout,
  clearTimeout,
  Blob,
  TextEncoder,
  Worker: class {
    constructor() {
      workers++;
      throw new Error("worker-src refused");
    }
  },
  URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
};
sandbox.window = sandbox;
const ctx = vm.createContext(sandbox);
const load = (rel) =>
  vm.runInContext(fs.readFileSync(path.join(REPO, rel), "utf8"), ctx, {
    filename: rel,
  });
const run = (expr) => vm.runInContext(expr, ctx);
load("js/vendor/write-excel-file.min.js");
load("js/vendor/xlsx.full.min.js");
load("src/features/xlsx-writer.js");

const HOSTILE = [
  "=1+1",
  "=cmd|'/c calc'!A1",
  "+1+1",
  "-1+1",
  "@SUM(A1)",
  "\t=1",
  '=HYPERLINK("http://x","y")',
  "<f>1+1</f>",
  "a & b < c > \"d\" 'e'",
  "_x0041_",
  "toString",
  "__proto__",
  "  padded  ",
];

async function build(sheets, styles) {
  ctx.__sheets = JSON.stringify(sheets);
  ctx.__styles = JSON.stringify(styles || {});
  const blob = await run(
    "buildXlsx(writeXlsxFile, JSON.parse(__sheets), JSON.parse(__styles)).toBlob()",
  );
  const bytes = Buffer.from(await blob.arrayBuffer());
  ctx.__b64 = bytes.toString("base64");
  return { bytes, parts: unzip(bytes) };
}
const read = (expr) =>
  JSON.parse(
    run(
      `JSON.stringify((function (wb) { return ${expr}; })(XLSX.read(__b64, { type: "base64", cellStyles: true, cellNF: true })))`,
    ),
  );

// A build that never settles must not pass by letting the process drain.
process.exitCode = 1;

settles(async () => {
  console.log("[no formula is ever written]");
  {
    const { parts } = await build([
      {
        name: "S",
        rows: [
          HOSTILE.map((v) => ({ v })),
          HOSTILE,
          // A formula on a neutral cell is not carried over.
          [{ v: "x", f: "1+1", formula: "1+1" }],
        ],
      },
    ]);
    const sheet = parts["xl/worksheets/sheet1.xml"];
    check(
      "the sheet holds no formula element",
      !!sheet && !/<f[\s>/]/.test(sheet),
    );
    check(
      "every hostile cell is a shared string",
      (sheet.match(/t="s"/g) || []).length === HOSTILE.length * 2 + 1,
      String((sheet.match(/t="s"/g) || []).length),
    );
    for (const row of [1, 2]) {
      const back = read(
        `XLSX.utils.sheet_to_json(wb.Sheets.S, { header: 1 })[${row - 1}]`,
      );
      check(
        `row ${row}: the text reads back exactly`,
        JSON.stringify(back) === JSON.stringify(HOSTILE),
        JSON.stringify(back),
      );
    }
  }

  console.log("[over-long cells]");
  {
    const atLimit = "a".repeat(32767);
    await build([
      {
        name: "S",
        rows: [
          [
            atLimit,
            "b".repeat(40000),
            "c".repeat(32700) + "\u{1F600}".repeat(99),
          ],
        ],
      },
    ]);
    const [same, cut, pairs] = read(
      "XLSX.utils.sheet_to_json(wb.Sheets.S, { header: 1 })[0]",
    );
    check("text at Excel's limit is untouched", same === atLimit);
    check(
      "longer text is cut to the limit and says so",
      cut.length === 32767 && /^b+ \[cut at .*\]$/.test(cut),
      `${cut.length} ${cut.slice(-60)}`,
    );
    check(
      "a cut does not split a surrogate pair",
      pairs.length <= 32767 &&
        !/[\uD800-\uDFFF]/.test(pairs.replace(/\u{1F600}/gu, "")),
      String(pairs.length),
    );
  }

  console.log("[cell types]");
  {
    const { parts } = await build([
      {
        name: "S",
        rows: [
          [5, "5", { v: 0.5, z: "0%" }, { v: null }, { v: 7, t: "s" }, true],
        ],
      },
    ]);
    const cells = read(
      '["A1","B1","C1","E1","F1"].map((a) => [wb.Sheets.S[a].t, wb.Sheets.S[a].v])',
    );
    check(
      "numbers are numbers; text, non-finite and booleans are text",
      JSON.stringify(cells) ===
        JSON.stringify([
          ["n", 5],
          ["s", "5"],
          ["n", 0.5],
          ["s", "7"],
          ["s", "true"],
        ]),
      JSON.stringify(cells),
    );
    check(
      "a non-finite number is text with no number format",
      run(
        'const c = xlsxCell({ v: NaN, t: "n", z: "0%" }, {}); c.type === String && c.value === "NaN" && !("format" in c)',
      ) === true,
    );
    check(
      "the percentage keeps its format",
      /formatCode="0%"|numFmtId="9"/.test(parts["xl/styles.xml"]),
    );
  }

  console.log("[sheet names and in-workbook links]");
  {
    const name = 'R&D <"x">\u0001\u0085';
    const clean = 'R&D <"x">';
    const { parts } = await build([
      {
        name: "Contents",
        rows: [
          [
            {
              v: "go",
              l: { Target: `#'${name}'!A1`, Tooltip: 'a "b" & <c>\u0002' },
            },
          ],
        ],
      },
      { name, rows: [["x"]], autofilter: "A1:A1" },
    ]);
    check(
      "the unwritable characters are gone from the sheet name",
      read("wb.SheetNames")[1] === clean,
      JSON.stringify(read("wb.SheetNames")),
    );
    const link = read("wb.Sheets.Contents.A1.l");
    check(
      "the link names that same sheet",
      link && link.Target === `#'${clean}'!A1`,
      JSON.stringify(link),
    );
    const xml = parts["xl/worksheets/sheet1.xml"];
    check(
      "the tooltip is escaped and clean",
      xml.includes('tooltip="a &quot;b&quot; &amp; &lt;c&gt;"'),
      xml.match(/<hyperlinks>.*<\/hyperlinks>/)?.[0],
    );
    check(
      "no part of the package holds a character XML cannot carry",
      Object.values(parts).every(
        (p) => !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(p),
      ),
    );
  }

  console.log("[styles, merges, widths, filter]");
  {
    const { parts } = await build(
      [
        {
          name: "S",
          rows: [
            [{ v: "Title", s: "title" }],
            [
              { v: "h", s: "title" },
              { v: "", s: "band" },
            ],
          ],
          cols: [{ wch: 10 }, { wch: 20 }],
          merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }],
          autofilter: "A2:B2",
        },
      ],
      {
        title: { fontWeight: "bold", textColor: "#1F2A5A" },
        band: { backgroundColor: "#F4F6FF" },
      },
    );
    const styles = parts["xl/styles.xml"];
    const sheet = parts["xl/worksheets/sheet1.xml"];
    check(
      "the font colour, weight and fill are in the style sheet",
      /<b\/>/.test(styles) && /1F2A5A/i.test(styles) && /F4F6FF/i.test(styles),
    );
    check(
      "body text is 11pt Calibri",
      /<sz val="11"\/>/.test(styles) && /Calibri/.test(styles),
    );
    check(
      "an empty styled cell is still written, with its style",
      /<c r="B2" s="\d+"\s*\/?>/.test(sheet),
      sheet,
    );
    check("the merge is written", sheet.includes('<mergeCell ref="A1:B1"'));
    check(
      "widths carry the character count plus padding",
      /width="10\.83203125"/.test(sheet) && /width="20\.83203125"/.test(sheet),
      sheet.match(/<cols>.*<\/cols>/)?.[0],
    );
    check(
      "the autofilter covers its range",
      sheet.includes('<autoFilter ref="A2:B2"'),
    );
  }

  console.log("[no worker]");
  {
    check(
      "the writer is told not to use a worker",
      run("buildXlsx((sheets, options) => options, [], {}).worker") === false,
    );
    // Large enough that the writer would hand compression to a worker.
    await build([
      {
        name: "S",
        rows: Array.from({ length: 5000 }, (_, r) =>
          Array.from({ length: 20 }, (_, c) => `value ${r}-${c}`),
        ),
      },
    ]);
    check("no worker was started", workers === 0, String(workers));
  }

  console.log("[the lazy loader]");
  {
    const added = [];
    let fail = true;
    sandbox.document = {
      createElement: () => ({ remove() {} }),
      head: {
        appendChild(s) {
          added.push(s.src);
          Promise.resolve().then(() => (fail ? s.onerror() : s.onload()));
        },
      },
    };
    const first = await run("ensureXlsxWriter()").then(
      () => "resolved",
      (e) => e.message,
    );
    check("a failed load rejects", /failed to load/.test(first), first);
    fail = false;
    const ok = await run("ensureXlsxWriter().then((w) => w === writeXlsxFile)");
    run("ensureXlsxWriter()");
    check(
      "a later call retries, resolves the writer, and loads it once",
      ok === true &&
        JSON.stringify(added) ===
          JSON.stringify([
            "js/vendor/write-excel-file.min.js",
            "js/vendor/write-excel-file.min.js",
          ]),
      JSON.stringify(added),
    );
  }

  if (state.failures) {
    console.error(`\nxlsx-writer: ${state.failures} check(s) FAILED`);
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
    console.log("\nxlsx-writer: all checks passed");
  }
}).catch((e) => {
  console.error("  FAIL: xlsx-writer threw — " + (e && e.stack));
  process.exitCode = 1;
});
