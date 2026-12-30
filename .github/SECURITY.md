# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| Latest  | ✅ Yes    |

## Reporting a Vulnerability

This is a **client-side only** static web application. All data processing happens entirely in your browser — no data is sent to any server.

### What to Report

- Vulnerabilities in the HTML/JavaScript that could affect users (e.g., XSS through crafted CSV input)
- Sensitive data exposure in the codebase (API keys, credentials)
- Issues that allow malicious CSV files to execute arbitrary code

### How to Report

Please **do not** open a public issue for security vulnerabilities.

Use GitHub's **Private Vulnerability Reporting** feature:

1. Go to the [Security tab](../../../security) of this repository
2. Click **"Report a vulnerability"**
3. Fill in the details

Alternatively, email: **harshitkandhwey@gmail.com** with the subject line `[SECURITY] Cloud Instance Recommender`.

### What to Include

- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

### Response Timeline

| Stage            | Timeline                               |
| ---------------- | -------------------------------------- |
| Acknowledgement  | Within 48 hours                        |
| Status update    | Within 7 days                          |
| Fix / Resolution | Within 30 days (depending on severity) |

### Scope

**In scope:**

- XSS vulnerabilities from CSV parsing
- Data leakage through third-party script injection
- Content Security Policy bypasses

**Out of scope:**

- GitHub Pages infrastructure vulnerabilities (report to GitHub)
- Browser-specific security bugs (report to browser vendors)
- Social engineering attacks

## Third-Party Dependencies

Nothing is fetched from a CDN at runtime — the app's only third-party code is vendored into the repository and served from our own origin, which is what lets the pages keep a restrictive Content Security Policy.

| Library | Version | Vendored as | Used for |
| --- | --- | --- | --- |
| [SheetJS (xlsx)](https://cdn.sheetjs.com/) | 0.20.3 | `js/vendor/xlsx.full.min.js` | Reading uploaded `.xlsx` files |
| [write-excel-file](https://gitlab.com/catamphetamine/write-excel-file) | 4.1.23 | `js/vendor/write-excel-file.min.js` | Writing styled Excel exports |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.x, inside the writer's bundle | (same file) | Zipping the written workbook |

**The vendored artifacts are the source of truth for what version is deployed** — not a lockfile, since these are not npm dependencies at runtime. SheetJS states its version in its header comment and in `XLSX.version`; the writer's bundle carries none, so its version is the one recorded here.

### Artifact integrity

These files are shipped to every visitor, and the libraries are **executable code**, so a tampered download would become client-side code under our own origin — which is also where the CSP trusts it from. The checksums of what is committed:

| File | SHA-256 |
| --- | --- |
| `js/vendor/xlsx.full.min.js` | `cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41` |
| `js/vendor/write-excel-file.min.js` | `c0f57c8f46bb975609d8747823f92e0d2d1422ffdc5f516e7c5f06b14980171a` |
| `assets/fonts/inter-latin.woff2` | `21f072e383302d97aa8eb001cf04b795b299cc99671e71256a018e44ced041ec` |
| `assets/fonts/poppins-600-latin.woff2` | `b350d277aec759401edd2025efe3839641e3a967e016cfb078bf76c0e193c500` |
| `assets/fonts/poppins-700-latin.woff2` | `6ae6771a5b2e85028e0a4074ed3e41a6f31f0bb8ac9cc3bfbbc3cadb7b0e3730` |

The fonts are Latin subsets, in WOFF2, of the TTF files in the Google Fonts downloads of [Inter](https://fonts.google.com/specimen/Inter) and [Poppins](https://fonts.google.com/specimen/Poppins) (both SIL OFL 1.1, licences beside the files), taken on 2026-12-30:

| Source TTF | SHA-256 |
| --- | --- |
| `Inter-VariableFont_opsz,wght.ttf` | `acd23339f6825db28a4498840ba49c932fcd4b0f64ec950a1457ade0b1e2a511` |
| `Poppins-SemiBold.ttf` | `248c0244b350ec68880996aa6be6d7796274b49992d5fcbbefe251906aa4ea36` |
| `Poppins-Bold.ttf` | `7219547ee25334cbac0fe4b3acf0bf631e48ebb622c71af038edaaa652c60875` |

Each was built with fontTools 4.69.1 and brotli 1.2.1, which reproduces the files byte for byte:

```bash
pyftsubset <source>.ttf --flavor=woff2 --layout-features="*" --output-file=<name>.woff2 \
  --unicodes="U+0000-024F,U+0259,U+02BB-02DC,U+1E00-1EFF,U+2000-206F,U+20A0-20C0,U+2100-214F,U+2190-21FF,U+2200-22FF,U+25A0-25FF,U+FEFF,U+FFFD"
```

`write-excel-file.min.js` is `package/bundle/write-excel-file.min.js` from <https://registry.npmjs.org/write-excel-file/-/write-excel-file-4.1.23.tgz> (the publisher's npm release; tarball SHA-512, base64, `VYEiR67txclobqW09uqQq7vL2JQfxgjCXnStnSWcTBHeslYjEoRpATpDCXQEoOy7Vd8e2aAr4ssMtfvCnaWawg==`). Its source map is not vendored.

These are the checksums of the bytes **as committed**. `.gitattributes` marks `js/vendor/**` and `assets/fonts/**` as `-text`, so git performs no line-ending translation on these files. Without that, a checkout on Windows rewrites their newlines, and a checksum recorded from such a working copy matches on no other machine.

Verify at any time:

```bash
sha256sum js/vendor/*.js assets/fonts/*.woff2   # macOS: shasum -a 256 …
```

(Every `.js` under `js/vendor/`, not just `*.min.js` — the integrity test checks them all, and a future unminified bundle must not slip past the manual check.)

**Replacing a vendored bundle** — never skip a step:

1. Download only from the upstream project's own distribution ([cdn.sheetjs.com](https://cdn.sheetjs.com/) for SheetJS; the project's npm release for `write-excel-file`). Not from a mirror, a CDN repackaging, or a search result.
2. **Record the exact upstream URL and the checksum you downloaded** in the pull request, and paste the `sha256sum` output of the file you are committing. A reviewer must be able to re-download the same URL and reproduce the hash.
3. Update the table above with the new version and checksum in the same commit as the file, so the two can never drift apart.
4. Run `node tests/run-all.js` — the upload and Excel-export suites exercise both libraries.

If a checksum cannot be reproduced from the upstream URL, treat the artifact as compromised and do not commit it.

The dev dependencies in `package.json` (TypeScript, Prettier, Playwright, axe-core, fast-check, Stryker) never reach a user's browser; they exist only for type-checking, formatting and testing.

### CVE watch

Checked **monthly, and again before each release**:

1. Read the deployed versions out of the vendored files (see the table above).
2. Check for advisories against those versions — [GitHub Advisory Database](https://github.com/advisories?query=sheetjs) (also search `write-excel-file` and `fflate`), the [SheetJS release notes](https://cdn.sheetjs.com/), and the [write-excel-file changelog](https://gitlab.com/catamphetamine/write-excel-file/-/blob/main/CHANGELOG.md).
3. If a fix is needed, download the new build from the vendor, replace the file, run `node tests/run-all.js` (the xlsx upload and Excel export suites cover both libraries), and update the table above.

#### Assessment of record — 2026-07-19 (pre-3.8 release), updated 2026-12-28

| Bundle | Version | CVE-2023-30533<br>(prototype pollution,<br>fixed 0.19.3) | CVE-2024-22363<br>(ReDoS, fixed 0.20.2) |
| --- | --- | --- | --- |
| `js/vendor/xlsx.full.min.js` | 0.20.3 | patched | patched |

Both advisories are in the **read** path — they need a maliciously crafted file to be parsed. Uploads are read only through `window._xlsxParser`, captured from the full build and checked by `xlsxParserIsSafe`; neither path trusts the bare global. `tests/suites/ingest/xlsx-engine-isolation-test.js` pins this, including that no other vendored bundle defines `window.XLSX`.

The styling fork `xlsx-js-style` 0.18.5, which was below both fixes and was kept write-only, is no longer shipped: `write-excel-file` writes both Excel exports and never parses a file.

`xlsx.full` 0.20.3 carried no advisory beyond the two above in the sources read for the 3.22 security review (2026-10-11); the advisories a third-party fork attributes to 0.20.4 are those same two, both fixed before 0.20.3. A scanner such as Snyk flags the npm package name `xlsx`, whose registry copy is 0.18.5, rather than the vendored 0.20.3 build; that is expected.

**Parser identity check (3.22).** Before an upload is read, `xlsxParserIsSafe` in `src/features/ingest.js` refuses a parser that has no `read()`, that defines `style_version` (styling forks do), or whose version is below 0.20.2; the upload then fails with a named error instead of being parsed.

Never run a formatter over `js/vendor/` — the files must stay byte-identical to the upstream artifact so they can be diffed against it.
