"use strict";

/**
 * Desktop Visibility Mode — strict Desktop-Only detection.
 *
 * The ONLY question this module answers:
 *
 *   "Is the Windows desktop itself in front right now?"
 *
 *   yes                        -> the panel may be shown
 *   no / cannot be determined   -> the panel must be hidden
 *
 * The policy is deliberately CONSERVATIVE: anything that is not positively
 * identified as the desktop hides the panel. It is always better to hide a
 * widget than to let it float over somebody's application window.
 *
 * How the answer is built
 * -----------------------
 *   1. `GetForegroundWindow()` is classified (desktop / our own window / ordinary
 *      app / shell chrome / unknown) — never trusted as a single raw HWND.
 *   2. The desktop is recognised by `GetShellWindow()`, `GetDesktopWindow()`, the
 *      well-known shell class names (Progman, WorkerW, SHELLDLL_DefView,
 *      SysListView32) and the parent/owner chain — so Win+D works, because the
 *      desktop really does take the foreground when everything is minimised.
 *   3. The top-level z-order is walked from the top down to the panel. A real
 *      application window *above* the panel is a hard blocker, whatever the
 *      foreground says. This replaces the old "overlap ratio" heuristic.
 *
 * Everything here is read-only user32 / dwmapi / kernel32 inspection. There is
 * NO SetParent, no WorkerW/Progman re-parenting, no WS_CHILD switching, no
 * alwaysOnTop, no moveTop and no forced activation.
 *
 * Two layers, on purpose:
 *   • gatherSnapshot(ctx)            — native facts (needs Windows + koffi)
 *   • classifyWindow() / decideDesktopVisibility() — PURE functions
 * The pure half holds every decision, so the whole policy is unit-testable
 * without a desktop.
 */

let koffi = null;
try {
  // eslint-disable-next-line global-require
  koffi = require("koffi");
} catch (e) {
  koffi = null;
}

let api = null;
let loadTried = false;
let loadError = "";
let EnumProc = null;

/* ------------------------------------------------------------ constants */

const GWL_EXSTYLE = -20;

const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_NOACTIVATE = 0x08000000;

const GW_OWNER = 4;
const GW_HWNDNEXT = 2;
const DWMWA_CLOAKED = 14;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/** Minimum overlap with the panel before a window counts as sitting in front. */
const MIN_BLOCKER_AREA = 64; // px² — noise filter, NOT an area-ratio heuristic

/** Window classes that ARE the desktop / the wallpaper host. */
const DESKTOP_CLASSES = ["Progman", "WorkerW", "SHELLDLL_DefView", "SysListView32"];

/** Shell chrome: the panel may be hidden for these, but they are not "apps". */
const SHELL_CHROME_CLASSES = [
  "Shell_TrayWnd",
  "Shell_SecondaryTrayWnd",
  "Windows.UI.Core.CoreWindow",
  "XamlExplorerHostIslandWindow",
  "TopLevelWindowForOverflowXamlIsland",
  "Windows.Internal.Shell.TabProxyWindow",
  "ForegroundStaging",
  "TaskListThumbnailWnd",
  "MultitaskingViewFrame",
  "TaskManagerWindow",
  "NarratorHelperWindow",
];

/* ------------------------------------------------------------------ API */

function safe(fn, fallback) {
  try {
    const v = fn();
    return v === undefined || v === null ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function loadApi() {
  if (loadTried) return api;
  loadTried = true;

  if (!koffi || process.platform !== "win32") {
    api = null;
    return null;
  }

  let user32;
  try {
    user32 = koffi.load("user32.dll");
  } catch (e) {
    api = null;
    loadError = (e && e.message) || String(e);
    console.warn("[desktop-layer] user32 load failed:", loadError);
    return null;
  }

  // Register types defensively: another koffi user in the same process may
  // already have registered "RECT" with the same layout.
  try {
    koffi.struct("RECT", { left: "int32", top: "int32", right: "int32", bottom: "int32" });
  } catch (e) {
    /* already registered with an identical layout — reuse it */
  }
  try {
    EnumProc = koffi.proto("bool ProductivityEnumWindowsProc(intptr_t hwnd, intptr_t lParam)");
  } catch (e) {
    EnumProc = null;
  }

  const opt = (fn) => {
    try {
      return fn();
    } catch (e) {
      return null;
    }
  };

  const core = {
    GetForegroundWindow: user32.func("intptr_t __stdcall GetForegroundWindow()"),
    GetShellWindow: user32.func("intptr_t __stdcall GetShellWindow()"),
    GetDesktopWindow: user32.func("intptr_t __stdcall GetDesktopWindow()"),
    GetParent: user32.func("intptr_t __stdcall GetParent(intptr_t h)"),
    GetWindow: user32.func("intptr_t __stdcall GetWindow(intptr_t h, uint32 cmd)"),
    IsWindow: user32.func("bool __stdcall IsWindow(intptr_t h)"),
    IsWindowVisible: user32.func("bool __stdcall IsWindowVisible(intptr_t h)"),
    IsIconic: user32.func("bool __stdcall IsIconic(intptr_t h)"),
    IsZoomed: user32.func("bool __stdcall IsZoomed(intptr_t h)"),
    GetWindowRect: user32.func("bool __stdcall GetWindowRect(intptr_t h, _Out_ RECT *r)"),
    GetClassNameW: user32.func("int __stdcall GetClassNameW(intptr_t h, void *buf, int max)"),
    GetWindowTextW: user32.func("int __stdcall GetWindowTextW(intptr_t h, void *buf, int max)"),
    GetWindowLongPtrW: user32.func("intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int i)"),
  };

  // Optional bindings: a failure here must NOT disable the core detection, so
  // each one is registered on its own.
  core.EnumWindows = opt(() =>
    user32.func("bool __stdcall EnumWindows(ProductivityEnumWindowsProc *cb, intptr_t param)")
  );
  core.GetTopWindow = opt(() => user32.func("intptr_t __stdcall GetTopWindow(intptr_t h)"));
  // NOTE: koffi rejects a plain JS object for a bare scalar pointer (only
  // registered structs like RECT accept one), so these two take a raw buffer.
  core.GetWindowThreadProcessId = opt(() =>
    user32.func("uint32 __stdcall GetWindowThreadProcessId(intptr_t h, void *pid)")
  );

  core.DwmGetWindowAttribute = opt(() => {
    const dwmapi = koffi.load("dwmapi.dll");
    return dwmapi.func(
      "int32 __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32 attr, void *value, uint32 size)"
    );
  });

  core.OpenProcess = opt(() => {
    const kernel32 = koffi.load("kernel32.dll");
    return kernel32.func("intptr_t __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)");
  });
  core.QueryFullProcessImageNameW = opt(() => {
    const kernel32 = koffi.load("kernel32.dll");
    return kernel32.func(
      "bool __stdcall QueryFullProcessImageNameW(intptr_t h, uint32 flags, void *buf, void *size)"
    );
  });
  core.CloseHandle = opt(() => {
    const kernel32 = koffi.load("kernel32.dll");
    return kernel32.func("bool __stdcall CloseHandle(intptr_t h)");
  });

  api = core;
  return api;
}

/** Reason the native layer is unavailable ("" when it loaded fine). */
function loadErrorText() {
  if (!koffi) return "koffi is not installed";
  if (process.platform !== "win32") return "not Windows";
  return loadError;
}

function isSupported() {
  return !!loadApi();
}

function hex(v) {
  return "0x" + (Number(v) || 0).toString(16);
}

/* ------------------------------------------------------------ primitives */

function hwndOf(win) {
  if (!win || win.isDestroyed()) return 0;
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || !buf.length) return 0;
    return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
  } catch (e) {
    return 0;
  }
}

function rectOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return null;
  try {
    const r = { left: 0, top: 0, right: 0, bottom: 0 };
    if (a.GetWindowRect(hwnd, r)) return r;
  } catch (e) {
    /* ignore */
  }
  return null;
}

function classNameOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return "";
  try {
    const buf = Buffer.alloc(512);
    const n = a.GetClassNameW(hwnd, buf, 255);
    if (n > 0) return buf.toString("utf16le", 0, n * 2);
  } catch (e) {
    /* ignore */
  }
  return "";
}

function titleOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return "";
  try {
    const buf = Buffer.alloc(1024);
    const n = a.GetWindowTextW(hwnd, buf, 511);
    if (n > 0) return buf.toString("utf16le", 0, n * 2);
  } catch (e) {
    /* ignore */
  }
  return "";
}

function parentOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return 0;
  try {
    return Number(a.GetParent(hwnd)) || 0;
  } catch (e) {
    return 0;
  }
}

function ownerOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return 0;
  try {
    return Number(a.GetWindow(hwnd, GW_OWNER)) || 0;
  } catch (e) {
    return 0;
  }
}

function exStyleOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return 0;
  try {
    return Number(a.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)) || 0;
  } catch (e) {
    return 0;
  }
}

function visibleOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return false;
  try {
    return !!a.IsWindowVisible(hwnd);
  } catch (e) {
    return false;
  }
}

function minimizedOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return false;
  try {
    return !!a.IsIconic(hwnd);
  } catch (e) {
    return false;
  }
}

function maximizedOf(hwnd) {
  const a = loadApi();
  if (!a || !hwnd) return false;
  try {
    return !!a.IsZoomed(hwnd);
  } catch (e) {
    return false;
  }
}

/** DWM-cloaked windows (other virtual desktop / suspended UWP) are not on screen. */
function isCloaked(hwnd) {
  const a = loadApi();
  if (!a || !a.DwmGetWindowAttribute || !hwnd) return false;
  try {
    const value = Buffer.alloc(4);
    const hr = a.DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, value, 4);
    return hr === 0 && value.readInt32LE(0) !== 0;
  } catch (e) {
    return false;
  }
}

function pidOf(hwnd) {
  const a = loadApi();
  if (!a || !a.GetWindowThreadProcessId || !hwnd) return 0;
  try {
    const buf = Buffer.alloc(4);
    a.GetWindowThreadProcessId(hwnd, buf);
    return buf.readUInt32LE(0) || 0;
  } catch (e) {
    return 0;
  }
}

/** Executable basename of the window's process ("" when it cannot be read). */
function processNameOf(hwnd) {
  const a = loadApi();
  if (!a || !a.OpenProcess || !a.QueryFullProcessImageNameW) return "";
  const pid = pidOf(hwnd);
  if (!pid) return "";
  let handle = 0;
  try {
    handle = Number(a.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)) || 0;
    if (!handle) return "";
    const buf = Buffer.alloc(1200);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(600, 0);
    if (!a.QueryFullProcessImageNameW(handle, 0, buf, size)) return "";
    const n = size.readUInt32LE(0);
    if (!n) return "";
    const full = buf.toString("utf16le", 0, n * 2);
    const parts = full.split("\\");
    return parts[parts.length - 1] || "";
  } catch (e) {
    return "";
  } finally {
    if (handle && a.CloseHandle) {
      try {
        a.CloseHandle(handle);
      } catch (e) {
        /* ignore */
      }
    }
  }
}

/** Parent/owner ancestor chain (used to recognise the desktop's children). */
function chainOf(hwnd) {
  const out = [];
  let h = hwnd;
  for (let i = 0; i < 16 && h; i++) {
    out.push(h);
    const p = parentOf(h) || ownerOf(h);
    if (!p || p === h) break;
    h = p;
  }
  return out;
}

function rectText(r) {
  if (!r) return "unreadable";
  return `(${r.left},${r.top})-(${r.right},${r.bottom}) ${r.right - r.left}x${r.bottom - r.top}`;
}

function intersectArea(a, b) {
  if (!a || !b) return 0;
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
}

function areaOf(r) {
  if (!r) return 0;
  return Math.max(0, (r.right - r.left) * (r.bottom - r.top));
}

/* ====================================================================== */
/* PURE LAYER — no native calls, fully unit-testable                      */
/* ====================================================================== */

/**
 * The visibility state machine, as a pure function.
 *
 * state = { committed: null|boolean, pending: null|boolean, pendingCount: number }
 *
 * Rules:
 *   • "hide"  is committed on the FIRST tick — the panel must never linger over
 *     an application.
 *   • "show"  is committed only after `confirmShow` identical readings, so a
 *     focus hiccup cannot make the panel flicker.
 *   • "keep"  changes nothing and cancels any pending switch (panel interaction).
 *   • show/hide are only ever reported as `changed` when the committed state
 *     really moves, so the caller can never call show()/hide() twice in a row.
 *
 * -> { state, changed, visible, code }
 */
function stepVisibility(state, action, opts) {
  const s = state || { committed: null, pending: null, pendingCount: 0 };
  const o = opts || {};
  const confirmShow = typeof o.confirmShow === "number" ? o.confirmShow : 2;
  const immediate = !!o.immediate;

  const desired = action === "show" ? true : action === "hide" ? false : null;

  if (desired === null) {
    return {
      state: { committed: s.committed, pending: null, pendingCount: 0 },
      changed: false,
      visible: s.committed === true,
      code: "keep",
    };
  }

  if (s.committed === null || immediate) {
    return {
      state: { committed: desired, pending: null, pendingCount: 0 },
      changed: s.committed !== desired,
      visible: desired,
      code: immediate && s.committed !== null ? "forced" : "initial",
    };
  }

  if (desired === s.committed) {
    return {
      state: { committed: s.committed, pending: null, pendingCount: 0 },
      changed: false,
      visible: s.committed === true,
      code: "unchanged",
    };
  }

  if (desired === false) {
    // Hide now, without waiting for confirmation.
    return {
      state: { committed: false, pending: null, pendingCount: 0 },
      changed: true,
      visible: false,
      code: "hide-now",
    };
  }

  const pendingCount = s.pending === true ? s.pendingCount + 1 : 1;
  if (pendingCount >= confirmShow) {
    return {
      state: { committed: true, pending: null, pendingCount: 0 },
      changed: true,
      visible: true,
      code: "show-confirmed",
    };
  }
  return {
    state: { committed: s.committed, pending: true, pendingCount: pendingCount },
    changed: false,
    visible: s.committed === true,
    code: "show-pending",
  };
}

/**
 * Classify a window from plain facts.
 *
 * facts = {
 *   hwnd, className, chainClasses: [String], shellHwnd, desktopHwnd,
 *   ownChain: "panel" | "dashboard" | "settings" | null
 * }
 *
 * -> "desktop" | "panel" | "dashboard" | "settings" | "shell" | "app" | "unknown"
 */
function classifyWindow(facts) {
  const f = facts || {};
  const hwnd = Number(f.hwnd) || 0;
  if (!hwnd) return "unknown";

  // Our own windows win over everything else.
  if (f.ownChain === "panel") return "panel";
  if (f.ownChain === "dashboard") return "dashboard";
  if (f.ownChain === "settings") return "settings";

  const shellHwnd = Number(f.shellHwnd) || 0;
  const desktopHwnd = Number(f.desktopHwnd) || 0;
  if (shellHwnd && hwnd === shellHwnd) return "desktop";
  if (desktopHwnd && hwnd === desktopHwnd) return "desktop";

  const classes = [f.className].concat(f.chainClasses || []).filter(Boolean);
  if (classes.some((c) => DESKTOP_CLASSES.indexOf(c) !== -1)) return "desktop";
  if (classes.some((c) => SHELL_CHROME_CLASSES.indexOf(c) !== -1)) return "shell";

  // A window with no class at all cannot be identified -> treat as unknown.
  if (!f.className) return "unknown";
  return "app";
}

/** Is this window plausibly something a user is working in? */
function looksLikeApplication(info) {
  if (!info || !info.hwnd) return false;
  if (!info.visible) return false;
  if (info.minimized) return false;
  if (info.cloaked) return false;
  if (info.exStyle & WS_EX_TOOLWINDOW) return false;
  if (info.exStyle & WS_EX_NOACTIVATE) return false;
  if (info.owner) return false; // owned popups / menus / tooltips
  if (!info.className) return false;
  return true;
}

/**
 * Is `info` sitting IN FRONT of the panel (z-order) and actually covering it?
 * This is the hard "never float over an application" rule.
 */
function isBlockerWindow(info, panelRect) {
  if (!info || !info.hwnd) return false;
  if (info.kind === "panel" || info.kind === "desktop" || info.kind === "shell") return false;
  // Our own tweak window is allowed to sit over the panel so the live preview
  // keeps working while the sliders are dragged.
  if (info.kind === "settings") return false;
  if (!looksLikeApplication(info)) return false;
  if (info.kind !== "app" && info.kind !== "dashboard" && info.kind !== "unknown") return false;
  if (intersectArea(panelRect, info.rect) < MIN_BLOCKER_AREA) return false;
  return true;
}

function summarizeWindow(info) {
  if (!info) return "none";
  const bits = [info.className || "(no class)"];
  if (info.title) bits.push(`"${info.title}"`);
  if (info.process) bits.push(`[${info.process}]`);
  if (info.kind) bits.push(`(${info.kind})`);
  return bits.join(" ");
}

function decision(action, code, reason, info) {
  return { action: action, code: code, reason: reason, detail: info || null };
}

/**
 * The whole policy, as a pure function of one snapshot.
 *
 * snapshot = {
 *   ok, error, panelHwnd,
 *   foreground: { kind, hwnd, className, title, process, ... },
 *   blockersAbovePanel: [ { kind, hwnd, className, title, process, rect } ]
 * }
 *
 * -> { action: "show" | "hide" | "keep", code, reason, detail }
 *
 * "keep" means "this tick has nothing to say" — it is used when the user is
 * interacting with the panel itself (clicking a checkbox, dragging it, using
 * the settings sliders), which must not make it disappear.
 */
function decideDesktopVisibility(snapshot) {
  const s = snapshot || {};

  // 1. No native detection, or the panel HWND is unknown -> hide (conservative).
  if (!s.ok) {
    return decision("hide", "detection-unavailable",
      "Windows state could not be read (" + (s.error || "unknown error") + ") -> hiding the panel");
  }
  if (!s.panelHwnd) {
    return decision("hide", "panel-hwnd-missing",
      "the panel HWND is unavailable -> hiding the panel");
  }

  // 2. Anything real sitting in front of the panel hides it, regardless of what
  //    the foreground window happens to be.
  const blockers = s.blockersAbovePanel || [];
  if (blockers.length) {
    return decision("hide", "window-in-front",
      blockers.length + " window(s) in front of the panel: " +
        blockers.map(summarizeWindow).join("; "), blockers[0]);
  }

  // 3. The foreground window decides.
  const fg = s.foreground || {};
  switch (fg.kind) {
    case "desktop":
      return decision("show", "desktop-foreground",
        "the Windows desktop is in the foreground -> showing the panel", fg);
    case "panel":
      return decision("keep", "panel-focused",
        "the panel itself has focus -> keeping the current state", fg);
    case "settings":
      // Our own tuning window: show the panel so the Panel Size / Width sliders
      // can be judged live. Clicking the tray to open it therefore brings the
      // panel back, while any real application still wins (checked above).
      return decision("show", "settings-focused",
        "the panel-settings window has focus -> showing the panel so the size/width preview is live", fg);
    case "dashboard":
      return decision("hide", "dashboard-foreground",
        "the Dashboard window is in the foreground -> hiding the panel", fg);
    case "shell":
      return decision("hide", "shell-chrome-foreground",
        "Windows shell chrome (" + summarizeWindow(fg) + ") is in the foreground -> hiding the panel", fg);
    case "app":
      return decision("hide", "app-foreground",
        "an application window is in the foreground (" + summarizeWindow(fg) + ") -> hiding the panel", fg);
    default:
      return decision("hide", "unknown-foreground",
        "the foreground window could not be identified (" + summarizeWindow(fg) + ") -> hiding the panel", fg);
  }
}

/* ====================================================================== */
/* NATIVE LAYER — gathers the facts the pure layer needs                  */
/* ====================================================================== */

/**
 * Describe one window for the decision layer.
 * `withChain` walks parent/owner ancestors — only needed for the foreground
 * window, because desktop children (SHELLDLL_DefView, SysListView32) are not
 * top-level windows and never appear in the z-order walk.
 */
function describeWindow(hwnd, snap, withChain) {
  const h = Number(hwnd) || 0;
  const info = {
    hwnd: h,
    className: "",
    title: "",
    chainClasses: [],
    rect: null,
    visible: false,
    minimized: false,
    maximized: false,
    cloaked: false,
    owner: 0,
    exStyle: 0,
    pid: 0,
    process: "",
    kind: "unknown",
    ownChain: null,
  };
  if (!h) return info;

  info.className = classNameOf(h);
  info.title = titleOf(h);
  info.rect = rectOf(h);
  info.visible = visibleOf(h);
  info.minimized = minimizedOf(h);
  info.maximized = maximizedOf(h);
  info.owner = ownerOf(h);
  info.exStyle = exStyleOf(h);
  info.cloaked = isCloaked(h);

  const own = (snap && snap.ownHwnds) || {};
  if (own.panel && h === own.panel) info.ownChain = "panel";
  else if (own.dashboard && h === own.dashboard) info.ownChain = "dashboard";
  else if (own.settings && h === own.settings) info.ownChain = "settings";

  if (withChain) {
    const chain = chainOf(h);
    info.chain = chain;
    info.chainClasses = chain.map(classNameOf);
    if (!info.ownChain) {
      if (own.panel && chain.indexOf(own.panel) !== -1) info.ownChain = "panel";
      else if (own.dashboard && chain.indexOf(own.dashboard) !== -1) info.ownChain = "dashboard";
      else if (own.settings && chain.indexOf(own.settings) !== -1) info.ownChain = "settings";
    }
    info.pid = pidOf(h);
    info.process = processNameOf(h);
  }

  info.kind = classifyWindow({
    hwnd: h,
    className: info.className,
    chainClasses: info.chainClasses,
    shellHwnd: snap ? snap.shellHwnd : 0,
    desktopHwnd: snap ? snap.desktopHwnd : 0,
    ownChain: info.ownChain,
  });

  return info;
}

/** Walk the top-level z-order downwards until we reach the panel. */
function walkAbovePanel(snap) {
  const a = loadApi();
  const result = { blockers: [], reachedPanel: false, walked: 0, available: false };
  if (!a || !a.GetTopWindow) return result;
  result.available = true;

  const panelRect = snap.panelRect;
  let h = safe(() => Number(a.GetTopWindow(0)) || 0, 0);
  while (h && result.walked < 2000) {
    result.walked += 1;
    if (h === snap.panelHwnd) {
      result.reachedPanel = true;
      break;
    }
    const info = describeWindow(h, snap, false);
    if (isBlockerWindow(info, panelRect)) result.blockers.push(info);
    h = safe(() => Number(a.GetWindow(h, GW_HWNDNEXT)) || 0, 0);
  }
  return result;
}

/** Collect every fact the decision needs. Never throws. */
function gatherSnapshot(ctx) {
  const c = ctx || {};
  const snap = {
    ok: false,
    error: "",
    panelHwnd: 0,
    panelRect: null,
    shellHwnd: 0,
    desktopHwnd: 0,
    ownHwnds: {},
    foreground: null,
    blockersAbovePanel: [],
    zorder: { available: false, walked: 0, reachedPanel: false },
    own: {},
  };

  const a = loadApi();
  if (!a) {
    snap.error = loadErrorText() || "user32 unavailable";
    return snap;
  }

  snap.ownHwnds = {
    panel: c.panel ? hwndOf(c.panel) : 0,
    dashboard: c.dashboard ? hwndOf(c.dashboard) : 0,
    settings: c.settings ? hwndOf(c.settings) : 0,
  };

  snap.own = {
    panelVisible: c.panel ? !!safe(() => c.panel.isVisible(), false) : false,
    dashboardVisible: c.dashboard ? !!safe(() => c.dashboard.isVisible(), false) : false,
    dashboardMinimized: c.dashboard ? !!safe(() => c.dashboard.isMinimized(), false) : false,
    settingsVisible: c.settings ? !!safe(() => c.settings.isVisible(), false) : false,
  };

  snap.panelHwnd = snap.ownHwnds.panel;
  if (!snap.panelHwnd) {
    snap.error = "panel HWND unavailable";
    return snap;
  }

  snap.shellHwnd = safe(() => Number(a.GetShellWindow()) || 0, 0);
  snap.desktopHwnd = safe(() => Number(a.GetDesktopWindow()) || 0, 0);
  snap.panelRect = rectOf(snap.panelHwnd);

  const fgHwnd = safe(() => Number(a.GetForegroundWindow()) || 0, 0);
  snap.foreground = describeWindow(fgHwnd, snap, true);

  const walk = walkAbovePanel(snap);
  snap.blockersAbovePanel = walk.blockers;
  snap.zorder = { available: walk.available, walked: walk.walked, reachedPanel: walk.reachedPanel };

  snap.ok = true;
  return snap;
}

/**
 * One evaluation: gather the facts, then apply the policy.
 * -> { action, code, reason, detail, snapshot }
 */
function evaluate(ctx) {
  const snapshot = gatherSnapshot(ctx);
  const d = decideDesktopVisibility(snapshot);
  return {
    action: d.action,
    code: d.code,
    reason: d.reason,
    detail: d.detail,
    snapshot: snapshot,
  };
}

/* --------------------------------------------------- back-compat helpers */

function isWindowOfChain(hwnd, ownHwnds) {
  if (!hwnd) return false;
  const chain = chainOf(hwnd);
  return ownHwnds.some((h) => h && chain.indexOf(h) !== -1);
}

function isDesktopShellWindow(hwnd) {
  const info = describeWindow(hwnd, { ownHwnds: {} }, true);
  return info.kind === "desktop";
}

function isRealApplicationWindow(hwnd, skipList) {
  const info = describeWindow(hwnd, { ownHwnds: {} }, false);
  if (isWindowOfChain(hwnd, skipList || [])) return false;
  if (info.kind !== "app" && info.kind !== "dashboard") return false;
  return looksLikeApplication(info);
}

/**
 * Compatibility wrapper kept for the tests/diagnostics: returns whether a real
 * application window is currently in front of the panel.
 */
function findBlockers(panelRect, skipList, options) {
  const snap = {
    panelHwnd: 0,
    panelRect: panelRect,
    ownHwnds: {},
    shellHwnd: 0,
    desktopHwnd: 0,
  };
  void skipList;
  void options;
  return walkAbovePanel(snap).blockers;
}

/* --------------------------------------------------------- diagnostics */

function collectDiagnostics(ctx) {
  const lines = [];
  const c = ctx || {};
  const p = (...a) => lines.push(...a.map(String));

  p("Productivity — Desktop Visibility Mode diagnostics (strict Desktop-Only)");
  p("=========================================================================");
  p(`generated     : ${new Date().toISOString()}`);
  p(`platform      : ${process.platform} ${process.arch}`);
  p(`electron      : ${(process.versions && process.versions.electron) || "n/a"}`);
  p(`koffi         : ${koffi ? "loaded" : "NOT INSTALLED"}`);
  if (!isSupported()) p(`api load error: ${loadErrorText()}`);
  p(`desktop mode  : ${c.modeEnabled ? "ON (panel shows on the desktop only)" : "OFF (normal window)"}`);
  p(`detection     : ${isSupported() ? "available" : "UNAVAILABLE -> the panel stays HIDDEN"}`);
  p("");

  const snap = c.snapshot || null;
  const decision = c.decision || null;

  p("--- PANEL ---");
  p(`panel HWND        : ${hex(c.panelHwnd || 0)}`);
  p(`panel visible     : ${c.panelShown ? "VISIBLE" : "hidden"}`);
  p(`Panel rect        : ${rectText(snap ? snap.panelRect : null)}`);
  p(`(tracked DIP pos) : (${c.x},${c.y}) size ${c.w}x${c.h}`);
  p(`z-order walk      : ${snap ? `${snap.zorder.walked} window(s), reached panel=${snap.zorder.reachedPanel}, available=${snap.zorder.available}` : "n/a"}`);
  p("");

  p("--- CURRENT DECISION ---");
  if (decision) {
    p(`action            : ${String(decision.action).toUpperCase()}`);
    p(`code              : ${decision.code}`);
    p(`reason            : ${decision.reason}`);
  } else {
    p("(not evaluated yet)");
  }
  p(`last switch       : ${c.lastSwitchAt ? `${new Date(c.lastSwitchAt).toISOString()} (${c.lastSwitchReason || ""})` : "none yet"}`);
  p("");

  p("--- FOREGROUND WINDOW (decides the desktop state) ---");
  const fg = snap && snap.foreground;
  if (fg) {
    p(`  hwnd   : ${hex(fg.hwnd)}`);
    p(`  class  : ${fg.className || "(none)"}`);
    p(`  title  : ${fg.title || "(none)"}`);
    p(`  process: ${fg.process || "(unknown)"} (pid ${fg.pid || 0})`);
    p(`  rect   : ${rectText(fg.rect)}`);
    p(`  state  : visible=${fg.visible} minimized=${fg.minimized} maximized=${fg.maximized} cloaked=${fg.cloaked} owner=${hex(fg.owner)}`);
    p(`  chain  : ${((fg.chainClasses || []).filter(Boolean).join(" > ")) || "(none)"}`);
    p(`  CLASSIFIED AS: ${fg.kind}${fg.kind === "desktop" ? "  <- the desktop IS in the foreground" : ""}`);
  } else {
    p("  (not evaluated yet)");
  }
  p("");

  p("--- WINDOWS IN FRONT OF THE PANEL (hard blockers) ---");
  const blockers = (snap && snap.blockersAbovePanel) || [];
  if (!blockers.length) {
    p(snap && snap.zorder && snap.zorder.reachedPanel
      ? "none (the panel is at the top of the z-order)"
      : "none found");
  } else {
    blockers.forEach((b, i) => {
      p(`  [${i}] hwnd=${hex(b.hwnd)} class=${b.className || "(none)"} title="${b.title || ""}" kind=${b.kind}`);
      p(`       rect=${rectText(b.rect)} zoomed=${b.maximized} overlap=${intersectArea(snap.panelRect, b.rect)}px²`);
    });
  }
  p("");

  p("--- OWN WINDOWS ---");
  const own = (snap && snap.own) || {};
  p(`  panel    : hwnd=${hex((snap && snap.ownHwnds.panel) || 0)} visible=${c.panelShown}`);
  p(`  dashboard: hwnd=${hex((snap && snap.ownHwnds.dashboard) || 0)} visible=${!!own.dashboardVisible} minimized=${!!own.dashboardMinimized}`);
  p(`  settings : hwnd=${hex((snap && snap.ownHwnds.settings) || 0)} visible=${!!own.settingsVisible}`);
  p("");

  p("--- STATE MACHINE ---");
  p(`committed state   : ${c.committedState === null ? "(undecided)" : c.committedState ? "SHOWN" : "HIDDEN"}`);
  p(`poll interval     : ${c.pollMs} ms`);
  p(`show confirm ticks: ${c.showTicks}`);
  p(`hide latency      : immediate (first tick)`);
  p(`drag active       : ${c.dragActive}`);
  p(`settings open     : ${c.settingsOpen}`);
  p("");

  p("--- POLICY ---");
  p("show              : foreground IS the desktop (GetShellWindow / GetDesktopWindow /");
  p("                    Progman / WorkerW / SHELLDLL_DefView / SysListView32, incl. the");
  p("                    parent chain — this is what makes Win+D restore the panel),");
  p("                    or the panel-settings window is focused (live size preview)");
  p("keep              : the panel itself has focus, so clicking a checkbox / Add /");
  p("                    Delete / dragging / entering text never hides it");
  p("hide              : any other foreground (app, shell chrome, unknown), the Dashboard");
  p("                    in the foreground, OR any real window in front of the panel");
  p("hide (fallback)   : detection unavailable / unreadable state — ALWAYS hide rather");
  p("                    than risk floating over an application");
  p("no SetParent, no WorkerW re-parenting, no alwaysOnTop, no moveTop, showInactive() only");
  p("");
  p("--- END ---");

  return lines.join("\r\n");
}

module.exports = {
  // state
  isSupported,
  loadErrorText,
  evaluate,
  // pure policy (unit-tested)
  classifyWindow,
  decideDesktopVisibility,
  stepVisibility,
  isBlockerWindow,
  looksLikeApplication,
  // native inspection
  gatherSnapshot,
  collectDiagnostics,
  findBlockers,
  isRealApplicationWindow,
  isDesktopShellWindow,
  intersectArea,
  hwndOf,
  rectOf,
  classNameOf,
  titleOf,
  ownerOf,
  exStyleOf,
  visibleOf,
  minimizedOf,
  maximizedOf,
  isCloaked,
  parentOf,
  pidOf,
  processNameOf,
  hex,
  areaOf,
  MIN_BLOCKER_AREA,
  DESKTOP_CLASSES,
  SHELL_CHROME_CLASSES,
};
