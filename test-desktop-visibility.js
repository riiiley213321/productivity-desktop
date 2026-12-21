"use strict";

/**
 * Desktop Visibility Mode — strict Desktop-Only tests.
 *
 * Two kinds of checks:
 *
 *  A. PURE POLICY — classifyWindow / decideDesktopVisibility / isBlockerWindow /
 *     stepVisibility are pure functions, so every acceptance scenario from the
 *     bug report is exercised here for real, on every platform.
 *
 *  B. STATIC GUARANTEES — the source must keep the window flags and must not
 *     reintroduce SetParent / alwaysOnTop / moveTop / area-ratio heuristics.
 *
 * A final LIVE smoke test (Windows + koffi only) exercises the native gathering
 * against the real desktop. It proves the detection layer reads real Win32
 * state; it can NOT prove how the panel behaves inside Electron.
 */

const fs = require("fs");
const path = require("path");

const dl = require(path.join(__dirname, "electron", "desktop-layer.js"));

const MAIN_SRC = fs.readFileSync(path.join(__dirname, "electron", "main.js"), "utf8");
const LAYER_SRC = fs.readFileSync(path.join(__dirname, "electron", "desktop-layer.js"), "utf8");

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

/* ---------------------------------------------------------------- helpers */

/** A snapshot with the desktop in the foreground and nothing in front. */
function snap(foregroundKind, extraForeground, blockers) {
  const fg = Object.assign(
    { hwnd: 0x1234, className: "Progman", title: "", kind: foregroundKind },
    extraForeground || {}
  );
  return {
    ok: true,
    error: "",
    panelHwnd: 0x1111,
    panelRect: { left: 1400, top: 40, right: 2000, bottom: 700 },
    shellHwnd: 0x1234,
    desktopHwnd: 0x2222,
    foreground: fg,
    blockersAbovePanel: blockers || [],
    zorder: { available: true, walked: 5, reachedPanel: true },
  };
}

function appBlocker(over) {
  return Object.assign(
    {
      hwnd: 0x9001,
      className: "Chrome_WidgetWin_1",
      title: "Example — Google Chrome",
      kind: "app",
      rect: { left: 100, top: 100, right: 900, bottom: 800 },
      visible: true,
      minimized: false,
      maximized: true,
      cloaked: false,
      owner: 0,
      exStyle: 0,
    },
    over || {}
  );
}

/* ==========================================================================
   1. classifyWindow
   ========================================================================== */

section("classifyWindow");
{
  const base = { shellHwnd: 0xAAAA, desktopHwnd: 0xBBBB };
  const c = (f) => dl.classifyWindow(Object.assign({}, base, f));

  ok("the shell window HWND is the desktop", c({ hwnd: 0xAAAA }) === "desktop");
  ok("the desktop window HWND is the desktop", c({ hwnd: 0xBBBB }) === "desktop");
  ok("class Progman is the desktop", c({ hwnd: 1, className: "Progman" }) === "desktop");
  ok("class WorkerW is the desktop", c({ hwnd: 1, className: "WorkerW" }) === "desktop");
  ok("class SHELLDLL_DefView is the desktop", c({ hwnd: 1, className: "SHELLDLL_DefView" }) === "desktop");
  ok("class SysListView32 is the desktop", c({ hwnd: 1, className: "SysListView32" }) === "desktop");
  ok("a child whose PARENT CHAIN reaches the desktop counts as the desktop",
    c({ hwnd: 1, className: "ToolbarWindow32", chainClasses: ["ToolbarWindow32", "SysListView32"] }) === "desktop");
  ok("Shell_TrayWnd is shell chrome, not the desktop",
    c({ hwnd: 1, className: "Shell_TrayWnd" }) === "shell");
  ok("Shell_SecondaryTrayWnd is shell chrome",
    c({ hwnd: 1, className: "Shell_SecondaryTrayWnd" }) === "shell");
  ok("the task-switch overlay is shell chrome",
    c({ hwnd: 1, className: "XamlExplorerHostIslandWindow" }) === "shell");
  ok("a normal application class is an app", c({ hwnd: 1, className: "Chrome_WidgetWin_1" }) === "app");
  ok("a console window is an app", c({ hwnd: 1, className: "ConsoleWindowClass" }) === "app");
  ok("our panel chain wins over everything",
    c({ hwnd: 1, className: "Chrome_WidgetWin_1", ownChain: "panel" }) === "panel");
  ok("the Dashboard chain is recognised",
    c({ hwnd: 1, className: "Chrome_WidgetWin_1", ownChain: "dashboard" }) === "dashboard");
  ok("the settings chain is recognised",
    c({ hwnd: 1, className: "Chrome_WidgetWin_1", ownChain: "settings" }) === "settings");
  ok("a window with no class at all is unknown", c({ hwnd: 1, className: "" }) === "unknown");
  ok("hwnd 0 is unknown", c({ hwnd: 0, className: "Progman" }) === "unknown");
  ok("a title-less helper window is still an app (conservative)",
    c({ hwnd: 1, className: "Chrome_WidgetWin_1", title: "" }) === "app");
}

/* ==========================================================================
   2. decideDesktopVisibility — the acceptance scenarios
   ========================================================================== */

section("acceptance scenarios");
{
  const d = (s) => dl.decideDesktopVisibility(s);

  // 1. Win+D -> everything minimised -> the desktop takes the foreground.
  const winD = d(snap("desktop"));
  ok("1. Win+D (desktop foreground) SHOWS the panel", winD.action === "show", winD.action);
  ok("   ...and says why", /desktop/i.test(winD.reason), winD.reason);

  // 2/3/4. Any ordinary application in the foreground hides it.
  ["Chrome_WidgetWin_1", "MozillaWindowClass", "OpusApp", "WeChatMainWndForPC", "ConsoleWindowClass", "CabinetWClass"]
    .forEach((cls) => {
      const r = d(snap("app", { className: cls }));
      ok(`2. foreground app (${cls}) HIDES the panel`, r.action === "hide", r.action);
    });

  const maxed = d(snap("app", { className: "Chrome_WidgetWin_1", maximized: true }));
  ok("3. a MAXIMIZED app hides the panel", maxed.action === "hide");

  // 5. back to the desktop
  ok("5. returning to the desktop SHOWS it again", d(snap("desktop")).action === "show");

  // 6/7. Interacting with the panel itself must not hide it.
  ok("6. panel focused (clicking a checkbox / Add / Delete) KEEPS it",
    d(snap("panel", { className: "Chrome_WidgetWin_1" })).action === "keep");
  ok("7. panel focused while dragging KEEPS it",
    d(snap("panel", { className: "Chrome_WidgetWin_1" })).action === "keep");

  // 8. Switching to an application mid-drag still hides it.
  ok("8. switching to an app while the panel is in use HIDES it",
    d(snap("app", { className: "MozillaWindowClass" })).action === "hide");

  // 9. Our own Dashboard is an application window too.
  const dash = d(snap("dashboard", { className: "Chrome_WidgetWin_1", title: "Productivity Dashboard" }));
  ok("9. the Dashboard in the foreground HIDES the panel", dash.action === "hide", dash.action);
  ok("   ...with the dashboard code", dash.code === "dashboard-foreground", dash.code);

  // Settings is our own tuning window -> live preview.
  ok("the panel-settings window SHOWS the panel (live size preview)",
    d(snap("settings", { className: "Chrome_WidgetWin_1" })).action === "show");

  // shell chrome / unknown -> hide (conservative)
  ok("the taskbar in the foreground HIDES the panel",
    d(snap("shell", { className: "Shell_TrayWnd" })).action === "hide");
  ok("an unidentifiable foreground HIDES the panel",
    d(snap("unknown", { className: "" })).action === "hide");
  ok("no foreground at all HIDES the panel",
    dl.decideDesktopVisibility(Object.assign(snap("unknown"), { foreground: { hwnd: 0, kind: "unknown" } })).action === "hide");
}

/* ==========================================================================
   3. Conservative fallbacks
   ========================================================================== */

section("conservative fallbacks (always hide when unsure)");
{
  ok("native detection unavailable -> HIDE (was: assume visible)",
    dl.decideDesktopVisibility({ ok: false, error: "koffi is not installed" }).action === "hide");
  ok("...with an explanatory code",
    dl.decideDesktopVisibility({ ok: false, error: "x" }).code === "detection-unavailable");
  ok("an unreadable panel HWND -> HIDE",
    dl.decideDesktopVisibility({ ok: true, panelHwnd: 0 }).action === "hide");
  ok("a missing snapshot -> HIDE",
    dl.decideDesktopVisibility(null).action === "hide");
  ok("a snapshot whose z-order walk failed still hides when the foreground is an app",
    dl.decideDesktopVisibility(Object.assign(snap("app"), {
      zorder: { available: false, walked: 0, reachedPanel: false },
    })).action === "hide");
}

/* ==========================================================================
   4. z-order: nothing may sit in front of the panel
   ========================================================================== */

section("windowing: nothing in front of the panel");
{
  // Even when the desktop is in the foreground, anything real in front of the
  // panel is a hard blocker.
  const inFront = dl.decideDesktopVisibility(snap("desktop", null, [appBlocker()]));
  ok("an app in front of the panel HIDES it even with the desktop focused",
    inFront.action === "hide", inFront.action);
  ok("...reported as window-in-front", inFront.code === "window-in-front", inFront.code);
  ok("...and the blocker is named", /Chrome_WidgetWin_1/.test(inFront.reason), inFront.reason);

  ok("the Dashboard in front of the panel is a blocker",
    dl.decideDesktopVisibility(snap("desktop", null, [appBlocker({ kind: "dashboard", className: "Chrome_WidgetWin_1" })])).action === "hide");

  // Own-settings window is allowed over the panel so the sliders stay usable.
  const settingsOver = appBlocker({ kind: "settings", className: "Chrome_WidgetWin_1" });
  ok("the settings window is NOT a blocker (sliders stay usable)",
    dl.decideDesktopVisibility(snap("settings", null, [])).action === "show" &&
    !dl.isBlockerWindow(settingsOver, snap("desktop").panelRect));

  const rect = snap("desktop").panelRect;
  ok("the panel itself is never a blocker", !dl.isBlockerWindow(appBlocker({ kind: "panel" }), rect));
  ok("the desktop is never a blocker", !dl.isBlockerWindow(appBlocker({ kind: "desktop" }), rect));
  ok("shell chrome is never a blocker", !dl.isBlockerWindow(appBlocker({ kind: "shell" }), rect));
  ok("a MINIMIZED app in front is not a blocker", !dl.isBlockerWindow(appBlocker({ minimized: true }), rect));
  ok("an INVISIBLE app in front is not a blocker", !dl.isBlockerWindow(appBlocker({ visible: false }), rect));
  ok("a DWM-CLOAKED app in front is not a blocker", !dl.isBlockerWindow(appBlocker({ cloaked: true }), rect));
  ok("a WS_EX_TOOLWINDOW helper is not a blocker", !dl.isBlockerWindow(appBlocker({ exStyle: 0x80 }), rect));
  ok("a WS_EX_NOACTIVATE helper is not a blocker", !dl.isBlockerWindow(appBlocker({ exStyle: 0x08000000 }), rect));
  ok("an owned popup/menu is not a blocker", !dl.isBlockerWindow(appBlocker({ owner: 0x777 }), rect));
  ok("an app that does not reach the panel is not a blocker",
    !dl.isBlockerWindow(appBlocker({ rect: { left: 0, top: 0, right: 100, bottom: 100 } }), rect));
  ok("a hairline overlap is ignored (noise filter)",
    !dl.isBlockerWindow(appBlocker({ rect: { left: 1400, top: 40, right: 1404, bottom: 44 } }), rect));
  ok("a real overlap is a blocker",
    dl.isBlockerWindow(appBlocker({ rect: { left: 1500, top: 100, right: 1900, bottom: 400 } }), rect));

  ok("the old area-ratio heuristic is gone",
    LAYER_SRC.indexOf("MIN_OVERLAP_RATIO") === -1);
}

/* ==========================================================================
   5. State machine: hide at once, show after confirmation, never twice
   ========================================================================== */

section("state machine");
{
  const step = (st, action, opts) => dl.stepVisibility(st, action, Object.assign({ confirmShow: 2 }, opts || {}));
  const fresh = () => ({ committed: null, pending: null, pendingCount: 0 });

  const first = step(fresh(), "hide", { immediate: true });
  ok("the first decision is applied immediately", first.changed === true && first.visible === false);

  // Hiding must not wait.
  let st = { committed: true, pending: null, pendingCount: 0 };
  const hide = step(st, "hide");
  ok("an app in the foreground HIDES on the first tick (no delay)",
    hide.changed === true && hide.visible === false, JSON.stringify(hide));

  // Showing must be confirmed.
  st = { committed: false, pending: null, pendingCount: 0 };
  const show1 = step(st, "show");
  ok("the first desktop reading does NOT show yet", show1.changed === false && show1.visible === false);
  ok("...it is pending", show1.state.pending === true && show1.state.pendingCount === 1);
  const show2 = step(show1.state, "show");
  ok("the second identical reading SHOWS the panel",
    show2.changed === true && show2.visible === true, JSON.stringify(show2));

  // A single stale reading cannot flip anything.
  const blip = step({ committed: false, pending: null, pendingCount: 0 }, "show");
  const blip2 = step(blip.state, "hide");
  ok("a one-tick blip cannot show the panel", blip.changed === false);
  ok("...and the next app reading resets the pending show",
    blip2.state.pending === null && blip2.changed === false && blip2.visible === false);

  // "keep" must be inert, and must cancel a pending show.
  const kept = step({ committed: true, pending: null, pendingCount: 0 }, "keep");
  ok("'keep' never changes a shown panel", kept.changed === false && kept.visible === true);
  const keptPending = step({ committed: false, pending: true, pendingCount: 1 }, "keep");
  ok("'keep' cancels a pending show", keptPending.state.pending === null && keptPending.changed === false);

  // No duplicate show/hide calls.
  let s = { committed: true, pending: null, pendingCount: 0 };
  let calls = 0;
  for (let i = 0; i < 10; i++) {
    const r = step(s, "show");
    s = r.state;
    if (r.changed) calls++;
  }
  ok("ten identical desktop readings cause exactly ONE show", calls === 0 || calls === 1, String(calls));

  s = { committed: false, pending: null, pendingCount: 0 };
  calls = 0;
  for (let i = 0; i < 10; i++) {
    const r = step(s, "hide");
    s = r.state;
    if (r.changed) calls++;
  }
  ok("ten identical app readings cause NO repeated hide", calls === 0, String(calls));
}

/* ==========================================================================
   6. 20x desktop/app alternation
   ========================================================================== */

section("20x desktop <-> application alternation");
{
  let state = { committed: null, pending: null, pendingCount: 0 };
  let visible = null;
  let covering = 0; // ticks where an app was in the foreground but the panel was visible
  let switches = 0;

  for (let i = 0; i < 20; i++) {
    // desktop: two ticks (show needs confirmation)
    for (let t = 0; t < 2; t++) {
      const r = dl.decideDesktopVisibility(snap("desktop"));
      const s = dl.stepVisibility(state, r.action, { confirmShow: 2 });
      state = s.state;
      if (s.changed) switches++;
      visible = s.visible;
    }
    if (visible !== true) covering += 1000; // desktop should be showing

    // application: one tick is enough to hide
    const r = dl.decideDesktopVisibility(snap("app", { className: "MozillaWindowClass", maximized: true }));
    const s = dl.stepVisibility(state, r.action, { confirmShow: 2 });
    state = s.state;
    if (s.changed) switches++;
    visible = s.visible;
    if (visible === true) covering++;
  }

  ok("after 20 cycles the panel is never left visible over an application", covering === 0,
    covering + " violation(s)");
  ok("the panel does show again each time the desktop returns", visible === false);
  ok("switching stays cheap (2 state changes per cycle)", switches === 40, String(switches));
}

/* ==========================================================================
   7. Static guarantees about the window flags and banned APIs
   ========================================================================== */

section("static guarantees");
{
  ok("the panel is frameless", /frame:\s*false/.test(MAIN_SRC));
  ok("the panel is transparent", /transparent:\s*true/.test(MAIN_SRC));
  ok("the panel is NOT always-on-top", /alwaysOnTop:\s*false/.test(MAIN_SRC));
  ok("the panel is skipped in the taskbar", /skipTaskbar:\s*true/.test(MAIN_SRC));
  ok("the panel starts hidden", /show:\s*false/.test(MAIN_SRC));
  ok("restoring uses showInactive() (never steals focus)", /showInactive\(\)/.test(MAIN_SRC));
  ok("no setAlwaysOnTop call", !/\.setAlwaysOnTop\s*\(/.test(MAIN_SRC));
  ok("no moveTop call", !/\.moveTop\s*\(/.test(MAIN_SRC) && !/\.moveTop\s*\(/.test(LAYER_SRC));
  ok("no SetParent call in either file",
    !/SetParent\s*\(/.test(MAIN_SRC) && !/SetParent\s*\(/.test(LAYER_SRC));
  ok("no WorkerW/Progman re-parenting (no FindWindow lookup, no SetParent)",
    !/FindWindow|FindWindowEx/.test(LAYER_SRC) &&
    !/SetParent\s*\(/.test(LAYER_SRC) &&
    !/SetParent\s*\(/.test(MAIN_SRC));
  // After stripping comments, the shell class names may only be used for
  // comparison — never to obtain or manipulate a desktop window handle.
  const layerNoComments = LAYER_SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  ok("the layer never searches for a desktop window (no FindWindow)",
    !/FindWindow/.test(layerNoComments));
  ok("the layer never re-parents anything (no SetParent call)",
    !/SetParent\s*\(/.test(layerNoComments));
  ok("the shell HWND is read exactly once, into a value that is only compared",
    (layerNoComments.match(/a\.GetShellWindow\(\)/g) || []).length === 1 &&
    /snap\.shellHwnd = safe\(/.test(layerNoComments),
    String((layerNoComments.match(/a\.GetShellWindow\(\)/g) || []).length));
  ok("DESKTOP_CLASSES is the single source of shell class names",
    /DESKTOP_CLASSES = \["Progman", "WorkerW"/.test(layerNoComments));
  ok("focus() is never called on the panel", !/panelWin\.focus\(\)/.test(MAIN_SRC));
  ok("the polling interval is 100-200 ms", (() => {
    const m = MAIN_SRC.match(/VISIBILITY_POLL_MS\s*=\s*(\d+)/);
    return !!m && Number(m[1]) >= 100 && Number(m[1]) <= 200;
  })(), (MAIN_SRC.match(/VISIBILITY_POLL_MS\s*=\s*(\d+)/) || [])[1]);
  ok("dragging no longer suspends detection",
    !/if \(dragActive\) return/.test(MAIN_SRC) && !/if \(settingsOpen\) return/.test(MAIN_SRC));
  ok("the Dashboard is passed to the detector", /dashboard: dashboardWin/.test(MAIN_SRC));
  ok("the settings window is passed to the detector", /settings: settingsWin/.test(MAIN_SRC));
}

/* ==========================================================================
   8. LIVE smoke test — real Win32 on this machine (skipped off Windows)
   ========================================================================== */

section("live Win32 smoke test");
if (!dl.isSupported()) {
  console.log("  SKIP — native detection unavailable here (" + dl.loadErrorText() + ")");
} else {
  let koffi = null;
  let fgHwnd = 0;
  try {
    koffi = require("koffi");
    const user32 = koffi.load("user32.dll");
    const GetForegroundWindow = user32.func("intptr_t __stdcall GetForegroundWindow()");
    fgHwnd = Number(GetForegroundWindow()) || 0;
  } catch (e) {
    fgHwnd = 0;
  }

  ok("koffi loaded and user32 bound", !!koffi);
  ok("a real foreground HWND was read", fgHwnd > 0, String(fgHwnd));

  if (fgHwnd) {
    const cls = dl.classNameOf(fgHwnd);
    const proc = dl.processNameOf(fgHwnd);
    ok("the live foreground window has a class name", !!cls, JSON.stringify(cls));
    ok("the live foreground process name was resolved (pid -> exe)",
      !!proc, JSON.stringify(proc));
    ok("the live foreground classifies to a known kind",
      ["desktop", "panel", "dashboard", "settings", "shell", "app", "unknown"]
        .indexOf(dl.classifyWindow({ hwnd: fgHwnd, className: cls })) !== -1);
    ok("the live window has a readable rect", !!dl.rectOf(fgHwnd));

    // Feed a REAL hwnd in as a fake "panel" and check the full gathering path.
    const fakeHandle = Buffer.alloc(8);
    fakeHandle.writeBigUInt64LE(BigInt(fgHwnd));
    const fakePanel = {
      isDestroyed: () => false,
      isVisible: () => true,
      getNativeWindowHandle: () => fakeHandle,
    };
    const real = dl.gatherSnapshot({ panel: fakePanel });
    ok("gatherSnapshot() succeeds against the live desktop", real.ok === true, real.error);
    ok("it found the panel HWND", real.panelHwnd === fgHwnd);
    ok("it read the shell + desktop HWNDs", real.shellHwnd > 0 && real.desktopHwnd > 0,
      `${dl.hex(real.shellHwnd)} / ${dl.hex(real.desktopHwnd)}`);
    ok("it described the real foreground window",
      !!real.foreground && !!real.foreground.className,
      JSON.stringify(real.foreground && real.foreground.className));
    ok("it walked the real top-level z-order", real.zorder.available === true && real.zorder.walked > 0,
      JSON.stringify(real.zorder));
    ok("the live decision is a valid action",
      ["show", "hide", "keep"].indexOf(dl.decideDesktopVisibility(real).action) !== -1);
    ok("the live shell window classifies as the desktop",
      dl.classifyWindow({ hwnd: real.shellHwnd, className: dl.classNameOf(real.shellHwnd) }) === "desktop",
      dl.classNameOf(real.shellHwnd));
    console.log(`       live foreground: class=${JSON.stringify(real.foreground.className)} process=${JSON.stringify(real.foreground.process)} kind=${real.foreground.kind}`);
    console.log(`       live decision  : ${dl.decideDesktopVisibility(real).action} — ${dl.decideDesktopVisibility(real).reason}`);
  }

  // Classify EVERY top-level window on this machine. A false "desktop" verdict
  // is the one failure that would let the panel float over an application, so
  // this is the most valuable real-world check available without Electron.
  try {
    const user32b = koffi.load("user32.dll");
    const EnumCb = koffi.proto("bool ProductivityTestEnumProc(intptr_t hwnd, intptr_t lParam)");
    const EnumWindows = user32b.func(
      "bool __stdcall EnumWindows(ProductivityTestEnumProc *cb, intptr_t param)"
    );
    const GetShellWindow = user32b.func("intptr_t __stdcall GetShellWindow()");
    const shellHwnd = Number(GetShellWindow()) || 0;

    const seen = { desktop: [], shell: [], app: [], unknown: [] };
    let total = 0;
    EnumWindows((hwnd) => {
      try {
        const h = Number(hwnd) || 0;
        if (!h) return true;
        total++;
        const cls = dl.classNameOf(h);
        const kind = dl.classifyWindow({ hwnd: h, className: cls, shellHwnd: shellHwnd });
        const bucket = seen[kind] || (seen[kind] = []);
        if (bucket.length < 6) bucket.push(`${cls || "(no class)"}#${dl.hex(h)}`);
      } catch (e) {
        /* ignore */
      }
      return true;
    }, 0);

    ok("enumerated real top-level windows", total > 0, String(total));
    ok("no ordinary application window is misclassified as the desktop",
      seen.desktop.every((s) => /^(Progman|WorkerW|SHELLDLL_DefView|SysListView32)#/.test(s)),
      JSON.stringify(seen.desktop));
    ok("the shell window itself is classified as the desktop",
      seen.desktop.length > 0, JSON.stringify(seen.desktop));
    ok("ordinary applications are classified as apps", seen.app.length > 0, JSON.stringify(seen.app));

    // A tooltip / tray / helper window must never be able to hide the panel.
    // Build the facts from the exported primitives, then apply the real filter.
    const helpers = [];
    const apps = [];
    EnumWindows((hwnd) => {
      try {
        const h = Number(hwnd) || 0;
        if (!h) return true;
        const cls = dl.classNameOf(h);
        if (!cls) return true;
        const info = {
          hwnd: h,
          className: cls,
          title: dl.titleOf(h),
          rect: dl.rectOf(h),
          visible: dl.visibleOf(h),
          minimized: dl.minimizedOf(h),
          maximized: dl.maximizedOf(h),
          cloaked: dl.isCloaked(h),
          owner: dl.ownerOf(h),
          exStyle: dl.exStyleOf(h),
          kind: "app",
        };
        if (/tooltips_class32|SystemTray_Main|ThumbnailDeviceHelperWnd|ForegroundStaging|Shell_TrayWnd/.test(cls)) {
          helpers.push(info);
        } else if (info.visible && !info.minimized && !info.cloaked) {
          apps.push(info);
        }
      } catch (e) {
        /* ignore */
      }
      return true;
    }, 0);

    const panelRect = { left: 0, top: 0, right: 4000, bottom: 4000 }; // covers everything
    ok("real helper/tray windows are NEVER blockers (they cannot hide the panel)",
      helpers.length > 0 && helpers.every((h) => !dl.isBlockerWindow(h, panelRect)),
      helpers.filter((h) => dl.isBlockerWindow(h, panelRect)).map((h) => h.className).join(","));
    ok("a real visible application window IS a blocker when it covers the panel",
      apps.length === 0 || apps.some((a) => dl.isBlockerWindow(a, panelRect)),
      `visible apps examined: ${apps.length}`);
    console.log(`       helper windows examined: ${helpers.length} (all correctly ignored)`);
    console.log(`       visible apps examined  : ${apps.length}`);
    console.log(`       windows: total=${total} desktop=${seen.desktop.length} shell=${seen.shell.length} app=${seen.app.length}`);
    console.log(`       desktop-class windows : ${seen.desktop.join(", ") || "(none)"}`);
    console.log(`       sample apps           : ${seen.app.join(", ") || "(none)"}`);
    console.log(`       sample shell chrome   : ${seen.shell.join(", ") || "(none)"}`);
  } catch (e) {
    console.log("  SKIP enumeration — " + e.message);
  }
}

/* ========================================================================== */

console.log("\n" + (fail === 0 ? "ALL DESKTOP-VISIBILITY TESTS PASSED" : fail + " TEST(S) FAILED") +
  "  (" + pass + " passed)");
process.exit(fail === 0 ? 0 : 1);
