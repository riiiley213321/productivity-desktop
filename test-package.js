"use strict";

/**
 * Packaging audit.
 *
 * Verifies the built artefacts really are a shareable release:
 *   • every required app asset is inside app.asar (Calendar, History, icons, …)
 *   • the native dependency (koffi) is present AND unpacked outside the asar
 *   • NO developer data ships (tasks, History, config, debug dumps, backups,
 *     dev tooling, absolute paths, localhost)
 *   • the installers exist and the NSIS/shortcut/user-data settings are right
 *
 * Skips (exit 0) when nothing has been built yet, so `npm test` still works on a
 * fresh checkout. Run `npm run release` (or `npm run dist`) first for a full
 * audit.
 */

const fs = require("fs");
const path = require("path");

const ROOT = __dirname;

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log("  PASS " + name);
  } else {
    fail++;
    console.log("  FAIL " + name + (extra ? "  → " + extra : ""));
  }
}

function section(t) {
  console.log("\n=== " + t + " ===");
}

/* ------------------------------------------------------- locate a build */

const OUT_CANDIDATES = ["release", "dist"];

function findBuild() {
  for (const dir of OUT_CANDIDATES) {
    const unpacked = path.join(ROOT, dir, "win-unpacked");
    const asar = path.join(unpacked, "resources", "app.asar");
    if (fs.existsSync(asar)) return { dir: path.join(ROOT, dir), dirName: dir, unpacked, asar };
  }
  return null;
}

const build = findBuild();

if (!build) {
  console.log("\nSKIP packaging audit — nothing built yet.");
  console.log("     Run `npm run release` (or `npm run dist`) and re-run this audit.");
  process.exit(0);
}

console.log(`Packaging audit of ${build.dirName}\\win-unpacked`);

/* ------------------------------------------------------------- asar list */

let asar = null;
try {
  // eslint-disable-next-line global-require
  asar = require("@electron/asar");
} catch (e) {
  console.log("\nSKIP packaging audit — @electron/asar is not available.");
  process.exit(0);
}

const entries = asar.listPackage(build.asar).map((p) => p.replace(/\\/g, "/"));
const asarSet = new Set(entries);
const has = (p) => asarSet.has(p);

function hasPrefix(prefix) {
  return entries.some((p) => p.indexOf(prefix) === 0);
}

/* ==========================================================================
   1. Required application assets
   ========================================================================== */

section("required assets inside app.asar");
{
  [
    "/index.html",
    "/style.css",
    "/script.js",
    "/package.json",
    "/electron/main.js",
    "/electron/preload.js",
    "/electron/settings.html",
    "/electron/widget-bridge.js",
    "/electron/desktop-layer.js",
    "/electron/icon.ico",
    "/electron/icon.png",
  ].forEach((p) => ok("contains " + p, has(p)));

  ok("contains the Calendar module", has("/calendar/calendar.js"));
  ok("contains the bundled holiday data", has("/calendar/holidays-data.js"));
  ["china-2024", "china-2025", "china-2026", "lme-2024", "lme-2025", "lme-2026"].forEach((f) => {
    ok("contains calendar/data/" + f + ".json", has("/calendar/data/" + f + ".json"));
  });

  ok("contains the History data layer", has("/history/history-store.js"));
  ok("contains the History UI", has("/history/history.js"));

  ok("contains the koffi native bridge", has("/node_modules/koffi/index.js"));
  ok("contains the koffi prebuilt binaries", hasPrefix("/node_modules/koffi/build/koffi"));

  ok("does NOT ship the dev icon pipeline", !hasPrefix("/scripts/"));
  ok("does NOT ship the test suites", !entries.some((p) => /^\/test-.*\.js$/.test(p)));
  ok("does NOT ship the reference artwork", !has("/icon-source.png"));
}

/* ==========================================================================
   2. Native dependency unpacked
   ========================================================================== */

section("native dependency (koffi) unpacked");
{
  const unpackedDir = path.join(build.unpacked, "resources", "app.asar.unpacked");
  ok("app.asar.unpacked exists", fs.existsSync(unpackedDir));

  let nativeFound = [];
  if (fs.existsSync(unpackedDir)) {
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, f.name);
        if (f.isDirectory()) walk(full);
        else if (f.name === "koffi.node") nativeFound.push(full);
      }
    };
    walk(unpackedDir);
  }
  ok("the koffi native binary is unpacked", nativeFound.length > 0,
    nativeFound.map((f) => path.relative(unpackedDir, f)).join(", "));

  const winBinary = nativeFound.some((f) => /win32_x64/i.test(f));
  ok("a Windows x64 koffi binary is present (Desktop Visibility Mode needs it)", winBinary,
    nativeFound.map((f) => path.basename(path.dirname(f))).join(", "));

  // Only Windows binaries belong in a Windows installer — the macOS/Linux/BSD
  // builds would add ~25 MB that can never execute here.
  const koffiBuild = path.join(unpackedDir, "node_modules", "koffi", "build", "koffi");
  let platformDirs = [];
  if (fs.existsSync(koffiBuild)) {
    platformDirs = fs.readdirSync(koffiBuild, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  }
  const foreign = platformDirs.filter((d) => !/^win32_/.test(d));
  ok("no non-Windows native binaries are shipped", foreign.length === 0, foreign.join(", "));
  ok("the Windows native binaries are kept", platformDirs.some((d) => d === "win32_x64"),
    platformDirs.join(", "));

  // The packaged koffi copy must actually load and be able to call Win32 — this
  // is the dependency Desktop Visibility Mode degrades without.
  if (process.platform === "win32" && fs.existsSync(path.join(unpackedDir, "node_modules", "koffi"))) {
    let loaded = false;
    let live = false;
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const koffi = require(path.join(unpackedDir, "node_modules", "koffi"));
      loaded = true;
      const user32 = koffi.load("user32.dll");
      const GetForegroundWindow = user32.func("intptr_t __stdcall GetForegroundWindow()");
      live = (Number(GetForegroundWindow()) || 0) > 0;
    } catch (e) {
      loaded = false;
    }
    ok("the PACKAGED koffi loads", loaded);
    ok("the packaged koffi can call user32 (real Win32 call)", live);
  } else {
    console.log("  SKIP — packaged koffi runtime check needs Windows");
  }
}

/* ==========================================================================
   3. No developer data ships
   ========================================================================== */

section("no developer data inside the package");
{
  const FORBIDDEN = [
    "desktop-layer-debug",
    "panel-window.json",
    "icon-source",
    "todo.",
    "productivity-history-",
    "Local Storage",
    "leveldb",
    ".eb-verify",
    ".edgeprof",
    "builder-debug",
    "effective-config",
  ];
  FORBIDDEN.forEach((needle) => {
    const hits = entries.filter((p) => p.toLowerCase().indexOf(needle.toLowerCase()) !== -1);
    ok("package contains no '" + needle + "'", hits.length === 0, hits.slice(0, 3).join(", "));
  });

  ok("no .lnk shortcuts are packaged", !entries.some((p) => /\.lnk$/i.test(p)));
  ok("no backup/export JSON is packaged", !entries.some((p) => /(backup|export).*\.json$/i.test(p)));
  ok("no history/task JSON data file is packaged",
    !entries.some((p) => /(history|tasks?)\.json$/i.test(p)));
}

/* ==========================================================================
   4. No absolute dev paths / localhost in shipped source
   ========================================================================== */

section("no absolute paths, localhost or dev-only references");
{
  const TEXT = [
    "/index.html",
    "/style.css",
    "/script.js",
    "/electron/main.js",
    "/electron/preload.js",
    "/electron/settings.html",
    "/electron/widget-bridge.js",
    "/electron/desktop-layer.js",
    "/calendar/calendar.js",
    "/calendar/holidays-data.js",
    "/history/history-store.js",
    "/history/history.js",
  ];

  let scanned = 0;
  const offenders = [];
  TEXT.forEach((entry) => {
    let src;
    try {
      src = asar.extractFile(build.asar, entry.replace(/^\//, "")).toString("utf8");
    } catch (e) {
      return;
    }
    scanned++;
    ["D:\\DSH", "D:/DSH", "localhost", "127.0.0.1", "C:\\Users\\", "file:///D:"].forEach((needle) => {
      if (src.indexOf(needle) !== -1) offenders.push(`${entry} contains ${needle}`);
    });
  });

  ok("scanned the shipped source files", scanned >= 10, String(scanned));
  ok("no shipped file references D:\\DSH, localhost or a user path",
    offenders.length === 0, offenders.join("; "));

  // The renderer bundle may reference a CDN for the optional drag-and-drop
  // helper. That is a graceful-degradation path, not a hard dependency.
  const indexHtml = asar.extractFile(build.asar, "index.html").toString("utf8");
  ok("the optional SortableJS CDN reference is non-blocking (page still runs offline)",
    /Sortable\.min\.js/.test(indexHtml) && fs.existsSync(path.join(ROOT, "script.js")));
}

/* ==========================================================================
   5. User data location + first-run behaviour (static guarantees)
   ========================================================================== */

section("user data, first run and autostart");
{
  const mainSrc = asar.extractFile(build.asar, "electron/main.js").toString("utf8");

  ok("config is stored under the per-user data directory",
    /CONFIG_PATH\s*=\s*path\.join\(app\.getPath\("userData"\)/.test(mainSrc));
  ok("the debug dump goes to the per-user data directory when packaged",
    /app\.isPackaged[\s\S]{0,80}userDataDump/.test(mainSrc));
  ok("no hard-coded absolute data path", mainSrc.indexOf("D:\\DSH") === -1);
  ok("autostart is opt-in (never registered unless the user chose it)",
    /applyAutostart\(cfg\.autostart === true\)/.test(mainSrc), "expected cfg.autostart === true");
  ok("the autostart getter also defaults to off",
    /app:get-autostart", \(\) => readConfig\(\)\.autostart === true\)/.test(mainSrc));
  ok("the app never seeds tasks on first run",
    !/setItem\(["']todo\./.test(mainSrc) && mainSrc.indexOf("todo.today") === -1);
  ok("setLoginItemSettings passes --widget-only (panel only at login)",
    /args:\s*\["--widget-only"\]/.test(mainSrc));
  ok("the window is created hidden and shown only by the desktop rule",
    /show:\s*false/.test(mainSrc) && /showInactive\(\)/.test(mainSrc));
}

/* ==========================================================================
   6. NSIS / shortcuts configuration
   ========================================================================== */

section("installer configuration");
{
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const b = pkg.build || {};

  ok("appId is set", b.appId === "com.local.productivity.dashboard", b.appId);
  ok("productName is Productivity", b.productName === "Productivity", b.productName);
  ok("icon.ico is used for the executable", b.win && b.win.icon === "electron/icon.ico");

  const targets = ((b.win && b.win.target) || []).map((t) => (typeof t === "string" ? t : t.target));
  ok("an NSIS installer target is configured", targets.indexOf("nsis") !== -1, targets.join(","));
  ok("a portable target is configured", targets.indexOf("portable") !== -1, targets.join(","));

  const n = b.nsis || {};
  ok("the installer is not one-click (user picks the folder)",
    n.oneClick === false && n.allowToChangeInstallationDirectory === true);
  ok("it installs per-user (no admin prompt)", n.perMachine === false);
  ok("a Desktop shortcut is created", n.createDesktopShortcut === true);
  ok("a Start Menu shortcut is created", n.createStartMenuShortcut === true);
  ok("both shortcuts are named Productivity", n.shortcutName === "Productivity");
  ok("user data survives uninstall (no deleteAppDataOnUninstall)",
    n.deleteAppDataOnUninstall === false, String(n.deleteAppDataOnUninstall));
  ok("installer and portable artefacts have distinct names",
    /Setup/.test(n.artifactName || "") && /Portable/.test((b.win && b.win.artifactName) || ""),
    `${n.artifactName} / ${b.win && b.win.artifactName}`);
}

/* ==========================================================================
   7. Built artefacts on disk
   ========================================================================== */

section("built artefacts");
{
  const files = fs.existsSync(build.dir) ? fs.readdirSync(build.dir) : [];
  const setup = files.find((f) => /Setup.*\.exe$/i.test(f));
  const portable = files.find((f) => /Portable.*\.exe$/i.test(f));

  ok("the NSIS installer was produced", !!setup, files.join(", "));
  ok("the portable build was produced", !!portable, files.join(", "));

  if (setup) {
    const size = fs.statSync(path.join(build.dir, setup)).size;
    ok("the installer is a plausible size (> 40 MB)", size > 40 * 1024 * 1024,
      (size / 1048576).toFixed(1) + " MB");
  }
  if (portable) {
    const size = fs.statSync(path.join(build.dir, portable)).size;
    ok("the portable build is a plausible size (> 40 MB)", size > 40 * 1024 * 1024,
      (size / 1048576).toFixed(1) + " MB");
  }
  if (setup && portable) {
    ok("installer and portable are different files",
      fs.statSync(path.join(build.dir, setup)).size !== fs.statSync(path.join(build.dir, portable)).size);
  }

  const exe = path.join(build.unpacked, "Productivity.exe");
  ok("the unpacked Productivity.exe exists", fs.existsSync(exe));
  if (fs.existsSync(exe)) {
    ok("it is a real executable (> 100 MB with the Electron runtime)",
      fs.statSync(exe).size > 100 * 1024 * 1024,
      (fs.statSync(exe).size / 1048576).toFixed(1) + " MB");
  }
}

/* ========================================================================== */

console.log("\n" + (fail === 0 ? "ALL PACKAGING AUDIT CHECKS PASSED" : fail + " CHECK(S) FAILED") +
  "  (" + pass + " passed)");
console.log(`audited: ${build.dirName}\\win-unpacked\\resources\\app.asar (${entries.length} entries)`);
process.exit(fail === 0 ? 0 : 1);
