#!/usr/bin/env node
"use strict";

/**
 * Builds calendar/holidays-data.js from the checked-in per-year JSON files in
 * calendar/data/.
 *
 *   calendar/data/lme-2026.json    →  HOLIDAY_DATA.regions.LME.years["2026"]
 *   calendar/data/china-2026.json  →  HOLIDAY_DATA.regions.China.years["2026"]
 *
 * Why a generated .js file instead of loading the JSON at runtime?
 * The Dashboard is also opened straight from disk (file:///D:/DSH/index.html).
 * Under file:// a fetch()/XHR of a local .json is blocked by the browser
 * (opaque origin), so the JSON would silently fail. A plain <script> that
 * assigns a global works from file://, from a local web server and from inside
 * the packaged Electron asar — and it needs no network, which is what keeps the
 * Calendar working offline.
 *
 * Usage:  npm run holidays
 *         node scripts/build-holiday-data.js [--check]
 *
 * --check only validates (no file written) and exits non-zero on any problem.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "calendar", "data");
const OUT_FILE = path.join(ROOT, "calendar", "holidays-data.js");

const REGION_FILES = { lme: "LME", china: "China" };
const REGION_LABELS = { LME: "LME Holidays", China: "China Holidays" };
const REGION_TYPES = { LME: "closures", China: "holidays" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const problems = [];
const warnings = [];

function fail(file, message) {
  problems.push(`${file}: ${message}`);
}

function warn(file, message) {
  warnings.push(`${file}: ${message}`);
}

/** True only for a real calendar date (rejects 2026-02-30 etc.). */
function isRealDate(iso) {
  if (!ISO_DATE.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function collectDates(entry, keys) {
  const out = [];
  keys.forEach((key) => {
    const list = entry[key];
    if (!Array.isArray(list)) return;
    list.forEach((item) => {
      if (item && typeof item.date === "string") out.push(item.date);
    });
  });
  return out;
}

function validateDateList(file, entry, key, year, seen) {
  const list = entry[key];
  if (list == null) return;
  if (!Array.isArray(list)) {
    fail(file, `"${key}" must be an array`);
    return;
  }
  list.forEach((item, i) => {
    if (!item || typeof item !== "object") {
      fail(file, `${key}[${i}] is not an object`);
      return;
    }
    if (typeof item.date !== "string" || !isRealDate(item.date)) {
      fail(file, `${key}[${i}].date "${item.date}" is not a valid YYYY-MM-DD date`);
      return;
    }
    if (Number(item.date.slice(0, 4)) !== year) {
      fail(
        file,
        `${key}[${i}] ${item.date} does not belong to the declared year ${year}`
      );
    }
    if (!item.name && !item.for) {
      warn(file, `${key}[${i}] ${item.date} has neither "name" nor "for"`);
    }
    const marker = `${key}:${item.date}`;
    if (seen.has(marker)) warn(file, `duplicate ${key} date ${item.date}`);
    seen.add(marker);
  });
}

function loadFile(fileName) {
  const full = path.join(DATA_DIR, fileName);
  const base = fileName.replace(/\.json$/i, "");
  const m = base.match(/^([a-z]+)-(\d{4})$/i);
  if (!m) {
    fail(fileName, 'file name must look like "lme-2026.json" or "china-2026.json"');
    return null;
  }

  const regionKey = m[1].toLowerCase();
  const fileYear = Number(m[2]);
  const region = REGION_FILES[regionKey];
  if (!region) {
    fail(fileName, `unknown region "${m[1]}" (expected lme or china)`);
    return null;
  }

  let raw;
  try {
    raw = fs.readFileSync(full, "utf8");
  } catch (err) {
    fail(fileName, `cannot read: ${err.message}`);
    return null;
  }

  let entry;
  try {
    entry = JSON.parse(raw);
  } catch (err) {
    fail(fileName, `invalid JSON: ${err.message}`);
    return null;
  }

  if (entry.region !== region) {
    fail(fileName, `"region" must be "${region}" (found ${JSON.stringify(entry.region)})`);
  }
  if (entry.year !== fileYear) {
    fail(fileName, `"year" must be ${fileYear} (found ${JSON.stringify(entry.year)})`);
  }
  if (!entry.source || typeof entry.source !== "object") {
    fail(fileName, 'missing "source" — every year must record where the data came from');
  } else {
    if (!entry.source.name) fail(fileName, 'source.name is required');
    if (!entry.source.url) warn(fileName, "source.url is missing");
    if (!entry.source.retrieved) warn(fileName, "source.retrieved is missing");
  }
  if (entry.verified === false) {
    warn(fileName, "verified=false — the UI will treat this year as unavailable");
  }

  const seen = new Set();
  if (region === "LME") {
    validateDateList(fileName, entry, "closures", fileYear, seen);
    validateDateList(fileName, entry, "earlyCloses", fileYear, seen);
  } else {
    validateDateList(fileName, entry, "holidays", fileYear, seen);
    validateDateList(fileName, entry, "makeupWorkdays", fileYear, seen);
  }

  return { fileName, region, year: fileYear, entry };
}

function main() {
  const checkOnly = process.argv.includes("--check");

  if (!fs.existsSync(DATA_DIR)) {
    console.error(`✗ data directory not found: ${DATA_DIR}`);
    process.exit(1);
  }

  const files = fs
    .readdirSync(DATA_DIR)
    .filter((f) => /\.json$/i.test(f))
    .sort();

  if (!files.length) {
    console.error(`✗ no *.json files in ${DATA_DIR}`);
    process.exit(1);
  }

  const regions = { LME: {}, China: {} };
  const loaded = [];

  files.forEach((fileName) => {
    const rec = loadFile(fileName);
    if (!rec) return;

    const bucket = regions[rec.region];
    if (bucket[String(rec.year)]) {
      fail(fileName, `duplicate data for ${rec.region} ${rec.year}`);
      return;
    }
    bucket[String(rec.year)] = rec.entry;
    loaded.push(rec);
  });

  if (problems.length) {
    console.error("\n✗ holiday data validation failed:\n");
    problems.forEach((p) => console.error("  • " + p));
    if (warnings.length) {
      console.error("\nwarnings:");
      warnings.forEach((w) => console.error("  - " + w));
    }
    console.error("");
    process.exit(1);
  }

  /* ------------------------------------------------------------- summary */

  console.log("Holiday data");
  loaded
    .slice()
    .sort((a, b) => a.region.localeCompare(b.region) || a.year - b.year)
    .forEach((rec) => {
      const primary = REGION_TYPES[rec.region];
      const main = (rec.entry[primary] || []).length;
      const extraKey = rec.region === "LME" ? "earlyCloses" : "makeupWorkdays";
      const extra = (rec.entry[extraKey] || []).length;
      console.log(
        `  ${rec.region.padEnd(6)} ${rec.year}  ` +
          `${String(main).padStart(3)} ${primary}` +
          (extra ? `, ${extra} ${extraKey}` : "") +
          `   ← ${rec.fileName}`
      );
      if (rec.entry.source && rec.entry.source.name) {
        console.log(`         source: ${rec.entry.source.name}`);
      }
    });

  if (warnings.length) {
    console.log("\nwarnings:");
    warnings.forEach((w) => console.log("  - " + w));
  }

  if (checkOnly) {
    console.log("\n✓ validation passed (--check, nothing written)");
    return;
  }

  /* --------------------------------------------------------------- emit */

  const payload = {
    generated: new Date().toISOString().slice(0, 10),
    regions: {
      LME: { label: REGION_LABELS.LME, years: regions.LME },
      China: { label: REGION_LABELS.China, years: regions.China },
    },
  };

  const banner = [
    "/* ------------------------------------------------------------",
    " * GENERATED FILE — do not edit by hand.",
    " *",
    " * Source of truth: calendar/data/{lme,china}-<year>.json",
    " * Regenerate with:  npm run holidays",
    " *",
    " * Every year entry carries its own `source` object (name / url /",
    " * retrieved) so the UI can show exactly where the dates came from.",
    " * Years with no entry are reported as \"Not yet announced\" by the UI;",
    " * they are never guessed or extrapolated.",
    " * ------------------------------------------------------------ */",
    "",
  ].join("\n");

  const body =
    "window.HOLIDAY_DATA = " +
    JSON.stringify(payload, null, 2) +
    ";\n";

  fs.writeFileSync(OUT_FILE, banner + body, "utf8");

  const bytes = fs.statSync(OUT_FILE).size;
  console.log(
    `\n✓ wrote ${path.relative(ROOT, OUT_FILE).replace(/\\/g, "/")} (${bytes} bytes)`
  );
}

main();
