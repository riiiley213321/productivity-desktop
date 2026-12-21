"use strict";

/**
 * Productivity — Electron main process.
 *
 * One transparent, frameless window hosts the WHOLE 5-card Widget Panel
 * (index.html?mode=widget). Cards are never separate windows.
 *
 * Geometry model
 * --------------
 *  • Panel Size  (25 %–100 %, default 80 %)  → real page zoom (webContents).
 *  • Panel Width (70 %–100 %, default 82 %)  → the panel's logical CSS width
 *                                              (832 px × width). Fonts/icons
 *                                              are NOT scaled by this.
 *
 * The renderer reports the panel's logical (CSS px) width/height and the main
 * process resizes the window to `cssSize × zoom`, so the transparent window
 * always fits the panel exactly — no dead area, no clipping.
 *
 * Whole-panel dragging is implemented with explicit pointer events in the
 * renderer (see widget-bridge.js) instead of `-webkit-app-region`, which is
 * unreliable on fully transparent windows and conflicts with per-card sorting.
 */

const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, dialog } = require("electron");
const path = require("path");
const fs = require("fs");
const desktopLayer = require("./desktop-layer");

const ROOT = path.join(__dirname, "..");
const CONFIG_PATH = path.join(app.getPath("userData"), "panel-window.json");

// App icons (produced by `npm run icon` from the reference picture)
const APP_ICON = path.join(__dirname, "icon.png"); // 512 px, window / taskbar icon
const APP_ICON_ICO = path.join(__dirname, "icon.ico"); // multi-size, shortcuts / packaging
const APP_ID = "com.local.productivity.dashboard"; // must match build.appId

/** Window icon: prefer the 512 px PNG, fall back to the multi-size .ico. */
function windowIconPath() {
  if (fs.existsSync(APP_ICON)) return APP_ICON;
  if (fs.existsSync(APP_ICON_ICO)) return APP_ICON_ICO;
  return undefined;
}

/** Tray icon: the dedicated small one, falling back to the older file. */
function trayIconPath() {
  const small = path.join(__dirname, "tray-icon.png");
  if (fs.existsSync(small)) return small;
  const legacy = path.join(__dirname, "tray.png");
  if (fs.existsSync(legacy)) return legacy;
  return small;
}

/* ------------------------------------------------------------ constants */

const PANEL_BASE_WIDTH = 832; // 100 % Panel Width, in CSS px

const SCALE_MIN_PCT = 25;
const SCALE_MAX_PCT = 100;
const SCALE_DEFAULT_PCT = 80;

const WIDTH_MIN_PCT = 70;
const WIDTH_MAX_PCT = 100;
const WIDTH_DEFAULT_PCT = 82;

const DEFAULT_CSS_WIDTH = Math.round((PANEL_BASE_WIDTH * WIDTH_DEFAULT_PCT) / 100);
const DEFAULT_CSS_HEIGHT = 620;

const MIN_CSS_HEIGHT = 60;
const MAX_CSS_HEIGHT = 8000;
const MIN_CSS_WIDTH = 160;

/* ---------------------------------------------------------------- state */

let panelWin = null;
let dashboardWin = null;
let settingsWin = null;
let tray = null;

let panelScale = SCALE_DEFAULT_PCT / 100; // 0.25 … 1
let panelWidthPct = WIDTH_DEFAULT_PCT; // 70 … 100

// Desktop Visibility Mode (strict Desktop-Only): the panel stays an ordinary
// top-level transparent window and is shown ONLY while the Windows desktop is
// positively identified as being in the foreground. Anything else — an
// application, shell chrome, the Dashboard, or a state we could not read —
// hides it. Hiding is immediate; showing waits for a couple of identical reads.
let pinToDesktop = true;
let visibilityTimer = null;
let committedVisible = null; // mirrors visibilityState.committed (for the report)
let visibilityState = { committed: null, pending: null, pendingCount: 0 };
let panelShown = false; // actual window visibility
let dragActive = false; // whole-panel drag in progress (reported, never gates hiding)
let settingsOpen = false; // settings window open (reported, never gates hiding)
let lastVisibilityReport = null;
let lastDecision = null; // { action, code, reason, detail }
let lastSwitchAt = 0; // when the panel last actually changed visibility
let lastSwitchReason = "";

const VISIBILITY_POLL_MS = 150; // 100–200 ms: hide an app-cover fast
const VISIBILITY_CONFIRM_TICKS = 2; // brief stability before SHOWING again

// The panel's position is tracked here in screen coordinates.
let panelX = 0;
let panelY = 0;

let cssWidth = DEFAULT_CSS_WIDTH; // logical panel width  (reported by the renderer)
let cssHeight = DEFAULT_CSS_HEIGHT; // logical panel height (reported by the renderer)

/* --------------------------------------------------------------- config */

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) || {};
  } catch (e) {
    return {};
  }
}

function writeConfig(patch) {
  const cfg = Object.assign(readConfig(), patch || {});
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), "utf8");
  } catch (e) {
    /* ignore */
  }
  return cfg;
}

/** Only the WHOLE panel position is stored — never per-card coordinates. */
function persistPanelBounds() {
  writeConfig({ panel: { x: Math.round(panelX), y: Math.round(panelY) } });
}

/** Debounced variant, used while dragging / resizing. */
let persistTimer = null;
function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistPanelBounds();
  }, 400);
}

function flushPersist() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  persistPanelBounds();
}

/* ------------------------------------------------------------- geometry */

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function panelWindowSize() {
  const w = Math.min(Math.max(cssWidth, MIN_CSS_WIDTH), 4000);
  const h = Math.min(Math.max(cssHeight, MIN_CSS_HEIGHT), MAX_CSS_HEIGHT);
  return {
    width: Math.max(60, Math.round(w * panelScale)),
    height: Math.max(40, Math.round(h * panelScale)),
  };
}

function nearestDisplay(x, y, w, h) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  let best = screen.getPrimaryDisplay();
  let bestDist = Infinity;
  screen.getAllDisplays().forEach((d) => {
    const wa = d.workArea;
    const dx = Math.max(wa.x - cx, 0, cx - (wa.x + wa.width));
    const dy = Math.max(wa.y - cy, 0, cy - (wa.y + wa.height));
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  });
  return best;
}

/** Fully on screen (used after size changes). */
function clampToWorkArea(x, y, w, h) {
  const wa = nearestDisplay(x, y, w, h).workArea;
  const x2 = w <= wa.width ? Math.min(Math.max(x, wa.x), wa.x + (wa.width - w)) : wa.x;
  const y2 = h <= wa.height ? Math.min(Math.max(y, wa.y), wa.y + (wa.height - h)) : wa.y;
  return { x: Math.round(x2), y: Math.round(y2) };
}

/** Keep a grabbable part on screen (used while the user drags the panel). */
function clampDragPosition(x, y, w, h) {
  const wa = nearestDisplay(x, y, w, h).workArea;
  const grab = 48;
  return {
    x: Math.round(Math.min(Math.max(x, wa.x - w + grab), wa.x + wa.width - grab)),
    y: Math.round(Math.min(Math.max(y, wa.y), wa.y + wa.height - grab)),
  };
}

function defaultPosition(width, height) {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(wa.x + wa.width - width - 40), y: Math.round(wa.y + 40) };
}

/**
 * Place the panel at screen coordinates (x, y) with the given size.
 * The panel is a normal top-level window — plain BrowserWindow API.
 */
function movePanelTo(x, y, width, height) {
  if (!panelWin || panelWin.isDestroyed()) return;

  panelX = Math.round(x);
  panelY = Math.round(y);

  const wasResizable = panelWin.isResizable();
  if (!wasResizable) panelWin.setResizable(true);
  panelWin.setBounds({ x: panelX, y: panelY, width, height });
  if (!wasResizable) panelWin.setResizable(false);

  schedulePersist(); // debounced — never write the config on every drag frame
}

/** Resize/keep the panel on screen (size changes from Panel Size / Width). */
function applyPanelBounds(keepPosition) {
  if (!panelWin || panelWin.isDestroyed()) return;

  const { width, height } = panelWindowSize();
  const pos = keepPosition
    ? clampDragPosition(panelX, panelY, width, height)
    : clampToWorkArea(panelX, panelY, width, height);

  movePanelTo(pos.x, pos.y, width, height);
}

/* -------------------------------------------------- desktop layer bind */

/* ------------------------------------------------ Desktop Visibility Mode */

/**
 * Desktop Visibility Mode — STRICT Desktop-Only.
 *
 * The panel is an ORDINARY top-level transparent BrowserWindow: no SetParent, no
 * WorkerW/Progman re-parenting, no WS_CHILD switching, no alwaysOnTop, no
 * moveTop, no forced activation. Visibility is decided by Electron alone.
 *
 * electron/desktop-layer.js supplies the facts and the policy:
 *   show  -> the Windows desktop really is in the foreground
 *   keep  -> the user is interacting with the panel / the settings window
 *   hide  -> an application, shell chrome, the Dashboard, an unknown state,
 *            or anything sitting in front of the panel
 *
 * Hiding is immediate (one tick) so the widget can never linger over an app;
 * showing requires VISIBILITY_CONFIRM_TICKS identical readings.
 */

/** Apply a visibility decision (only ever called on a real state change). */
function applyPanelVisibility(shouldShow, decisionInfo) {
  if (!panelWin || panelWin.isDestroyed()) return;

  const info = decisionInfo || {};
  if (shouldShow) {
    // showInactive() never steals focus from whatever the user is doing.
    if (panelWin.isMinimized()) panelWin.restore();
    if (!panelWin.isVisible()) panelWin.showInactive();
    panelShown = true;
  } else {
    if (panelWin.isVisible()) panelWin.hide();
    panelShown = false;
  }
  lastSwitchAt = Date.now();
  lastSwitchReason = `${info.code || (shouldShow ? "show" : "hide")}: ${info.reason || ""}`;
  console.log(
    `[visibility] ${shouldShow ? "SHOWN" : "HIDDEN"} (${info.code || "n/a"}) — ${info.reason || ""}`
  );
}

/**
 * One poll tick.
 *
 * - "hide" is applied at once: if Windows says something is in front, the panel
 *   must go before the next frame.
 * - "show" needs VISIBILITY_CONFIRM_TICKS identical readings so a focus hiccup
 *   cannot make the panel flicker.
 * - "keep" leaves the current state alone, which is what keeps the panel stable
 *   while its own widgets are being used.
 */
function evaluateDesktopVisibility(immediate) {
  if (!pinToDesktop) return;
  if (!panelWin || panelWin.isDestroyed()) return;

  const result = desktopLayer.evaluate({
    panel: panelWin,
    dashboard: dashboardWin && !dashboardWin.isDestroyed() ? dashboardWin : null,
    settings: settingsWin && !settingsWin.isDestroyed() ? settingsWin : null,
  });

  lastVisibilityReport = result.snapshot || null;
  lastDecision = result;

  // The state machine lives in desktop-layer.js so the "hide immediately, show
  // only after confirmation" policy is unit-tested rather than buried here.
  const step = desktopLayer.stepVisibility(visibilityState, result.action, {
    confirmShow: VISIBILITY_CONFIRM_TICKS,
    immediate: !!immediate,
  });
  visibilityState = step.state;
  committedVisible = visibilityState.committed;

  if (step.changed) applyPanelVisibility(step.visible, result);
}

function startVisibilityWatch() {
  stopVisibilityWatch();

  if (!desktopLayer.isSupported()) {
    // Conservative fallback: without detection we cannot prove the desktop is
    // in front, so the panel stays hidden instead of risking floating over an
    // application. The tray's "Pin to Desktop" toggle turns the mode off.
    committedVisible = false;
    applyPanelVisibility(false, {
      code: "detection-unavailable",
      reason: `Win32 detection unavailable (${desktopLayer.loadErrorText() || "unknown"}) — panel kept hidden; turn off "Pin to Desktop" in the tray to use it as a normal window`,
    });
    console.warn("[visibility] native detection unavailable — panel kept hidden (conservative)");
    return;
  }

  evaluateDesktopVisibility(true); // decide immediately (also right after login)
  visibilityTimer = setInterval(evaluateDesktopVisibility, VISIBILITY_POLL_MS);
}

function stopVisibilityWatch() {
  if (visibilityTimer) {
    clearInterval(visibilityTimer);
    visibilityTimer = null;
  }
}

/** Forget the committed state so the next tick decides from scratch. */
function resetVisibilityState() {
  visibilityState = { committed: null, pending: null, pendingCount: 0 };
  committedVisible = null;
}

/** Tray toggle: ON = strict Desktop-Only visibility, OFF = normal window. */
function setPinToDesktop(on) {
  pinToDesktop = !!on;
  writeConfig({ pinToDesktop });

  if (pinToDesktop) {
    resetVisibilityState();
    startVisibilityWatch();
  } else {
    stopVisibilityWatch();
    resetVisibilityState();
    // back to plain Electron window behaviour: leave it exactly where it is
    if (panelWin && !panelWin.isDestroyed()) {
      panelWin.showInactive();
      panelShown = true;
      lastSwitchAt = Date.now();
      lastSwitchReason = "pin-to-desktop disabled: normal window behaviour";
    }
  }
  refreshTrayMenu();
}

/* ------------------------------------------------------ diagnostics dump */

/** Write the full desktop-visibility report and tell the user where it went. */
function writeDesktopLayerDebug() {
  const { width, height } = panelWindowSize();

  // Take a fresh reading so the dump always describes the live state, even when
  // the watcher was never started.
  let snapshot = lastVisibilityReport;
  let decision = lastDecision;
  if (pinToDesktop && desktopLayer.isSupported()) {
    evaluateDesktopVisibility(false);
    snapshot = lastVisibilityReport;
    decision = lastDecision;
  }

  const report = desktopLayer.collectDiagnostics({
    x: panelX,
    y: panelY,
    w: width,
    h: height,
    modeEnabled: pinToDesktop,
    committedState: committedVisible,
    panelShown,
    dragActive,
    settingsOpen,
    pollMs: VISIBILITY_POLL_MS,
    showTicks: VISIBILITY_CONFIRM_TICKS,
    lastSwitchAt,
    lastSwitchReason,
    snapshot,
    decision,
    panelHwnd: desktopLayer.hwndOf(panelWin),
    cssWidth,
    cssHeight,
    panelScale,
    panelWidthPct,
    configPath: CONFIG_PATH,
  });

  // The user-data folder is always writable. In a dev checkout the project root
  // is preferred so the dump lands next to the source; a packaged build has no
  // writable app folder (it lives inside app.asar), so it goes to user data.
  const userDataDump = path.join(app.getPath("userData"), "desktop-layer-debug.txt");
  const targets = app.isPackaged
    ? [userDataDump]
    : [path.join(ROOT, "desktop-layer-debug.txt"), userDataDump];

  let written = null;
  for (const file of targets) {
    try {
      fs.writeFileSync(file, report, "utf8");
      written = file;
      break;
    } catch (e) {
      /* try the next location */
    }
  }

  if (written) {
    console.log(`[desktop-layer] debug written to ${written}`);
  } else {
    console.warn("[desktop-layer] could not write the debug file");
  }

  try {
    dialog.showMessageBox({
      type: written ? "info" : "warning",
      title: "Desktop Layer Debug",
      message: written ? "Diagnostics written to:" : "Could not write the diagnostics file.",
      detail: written || targets.join("\n"),
      buttons: ["OK"],
      noLink: true,
    });
  } catch (e) {
    /* ignore */
  }

  return written;
}

/* -------------------------------------------------------------- settings */

function pushSettingsToPanel() {
  if (panelWin && !panelWin.isDestroyed()) {
    try {
      panelWin.webContents.send("panel:settings", {
        scale: Math.round(panelScale * 100),
        width: panelWidthPct,
      });
    } catch (e) {
      /* ignore */
    }
  }
}

function setScalePercent(percent) {
  const pct = clampInt(percent, SCALE_MIN_PCT, SCALE_MAX_PCT, SCALE_DEFAULT_PCT);
  const next = pct / 100;
  const changed = Math.abs(next - panelScale) > 0.0001;
  panelScale = next;

  if (changed) {
    writeConfig({ scale: panelScale }); // saved immediately
    if (panelWin && !panelWin.isDestroyed()) {
      try {
        panelWin.webContents.setZoomFactor(panelScale);
      } catch (e) {
        /* ignore */
      }
      applyPanelBounds(true);
    }
    refreshTrayMenu();
  }
  return pct;
}

function setWidthPercent(percent) {
  const pct = clampInt(percent, WIDTH_MIN_PCT, WIDTH_MAX_PCT, WIDTH_DEFAULT_PCT);
  const changed = pct !== panelWidthPct;
  panelWidthPct = pct;

  if (changed) {
    writeConfig({ width: panelWidthPct }); // saved immediately
    pushSettingsToPanel(); // renderer re-applies --panel-width and reports its size
    refreshTrayMenu();
  }
  return pct;
}

/* ---------------------------------------------------------- panel window */

function createPanelWindow() {
  if (panelWin && !panelWin.isDestroyed()) return panelWin;

  const cfg = readConfig();

  panelScale =
    clampInt(
      cfg.scale != null ? cfg.scale * 100 : SCALE_DEFAULT_PCT,
      SCALE_MIN_PCT,
      SCALE_MAX_PCT,
      SCALE_DEFAULT_PCT
    ) / 100;
  panelWidthPct = clampInt(
    cfg.width != null ? cfg.width * 100 : WIDTH_DEFAULT_PCT,
    WIDTH_MIN_PCT,
    WIDTH_MAX_PCT,
    WIDTH_DEFAULT_PCT
  );

  cssWidth = Math.round((PANEL_BASE_WIDTH * panelWidthPct) / 100);
  cssHeight = DEFAULT_CSS_HEIGHT;

  const { width, height } = panelWindowSize();
  const saved = cfg.panel || {};
  const pos =
    Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? clampToWorkArea(Math.round(saved.x), Math.round(saved.y), width, height)
      : defaultPosition(width, height);

  panelX = pos.x;
  panelY = pos.y;

  panelWin = new BrowserWindow({
    width,
    height,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: false, // never覆盖其他应用
    show: false,
    title: "Productivity Widget",
    icon: windowIconPath(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      zoomFactor: panelScale, // scaled from the very first paint
    },
  });

  panelWin.setMenuBarVisibility(false);
  panelWin.loadFile(path.join(ROOT, "index.html"), { query: { mode: "widget" } });

  // NOTE: the window is deliberately NOT shown here. In Desktop Visibility Mode
  // the visibility watcher decides (at login the panel must stay hidden if a
  // normal application is already in the foreground).
  panelWin.once("ready-to-show", () => {
    if (!pinToDesktop) {
      panelWin.showInactive(); // mode off -> plain window behaviour
      panelShown = true;
    } else {
      evaluateDesktopVisibility(true);
    }
  });

  panelWin.webContents.on("did-finish-load", () => {
    try {
      panelWin.webContents.setZoomFactor(panelScale);
    } catch (e) {
      /* ignore */
    }
    pushSettingsToPanel();
  });

  panelWin.on("moved", () => schedulePersist());

  panelWin.on("closed", () => {
    panelWin = null;
  });

  return panelWin;
}

/* ------------------------------------------------------ dashboard window */

function createDashboardWindow() {
  if (dashboardWin && !dashboardWin.isDestroyed()) {
    if (dashboardWin.isMinimized()) dashboardWin.restore();
    dashboardWin.show();
    dashboardWin.focus();
    return dashboardWin;
  }

  dashboardWin = new BrowserWindow({
    width: 1080,
    height: 880,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: "#f5f3ee",
    title: "Productivity",
    icon: windowIconPath(),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      // NOTE: intentionally no zoomFactor — the Dashboard never scales.
    },
  });

  dashboardWin.loadFile(path.join(ROOT, "index.html"));
  dashboardWin.once("ready-to-show", () => dashboardWin.show());
  dashboardWin.on("closed", () => {
    dashboardWin = null;
  });

  return dashboardWin;
}

/* ------------------------------------------------------- settings window */

function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show();
    settingsWin.focus();
    return settingsWin;
  }

  // Hold the current panel visibility while Settings is open so the window
  // appearing cannot make the desktop panel flicker.
  settingsOpen = true;

  settingsWin = new BrowserWindow({
    width: 400,
    height: 580, // fits Panel Size + Panel Width + the Startup opt-in
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: "Panel Settings",
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#f5f3ee",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  settingsWin.loadFile(path.join(__dirname, "settings.html"));
  settingsWin.once("ready-to-show", () => {
    settingsWin.show();
    // The settings window is about to take focus; evaluate at once so the panel
    // comes back for the live size/width preview instead of waiting a tick.
    if (pinToDesktop) evaluateDesktopVisibility(false);
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
    settingsOpen = false;
    // resume detection from the real state right away
    if (pinToDesktop) evaluateDesktopVisibility(false);
  });

  return settingsWin;
}

/* ------------------------------------------------------------------ tray */

function resetPanelPosition() {
  if (!panelWin || panelWin.isDestroyed()) return;
  const { width, height } = panelWindowSize();
  const pos = defaultPosition(width, height);
  movePanelTo(pos.x, pos.y, width, height);
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const sizePct = Math.round(panelScale * 100);

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Panel Size: ${sizePct}%  ·  Width: ${panelWidthPct}%`, enabled: false },
      { label: "Panel Settings…", click: () => openSettingsWindow() },
      { type: "separator" },
      {
        label: "Pin to Desktop (hide while apps are in front)",
        type: "checkbox",
        checked: pinToDesktop,
        enabled: desktopLayer.isSupported(),
        click: (item) => setPinToDesktop(item.checked),
      },
      { label: "Desktop Layer Debug", click: () => writeDesktopLayerDebug() },
      { label: "Open Dashboard", click: () => createDashboardWindow() },
      { label: "Reset Panel Position", click: () => resetPanelPosition() },
      { type: "separator" },
      {
        label: "Quit",
        click: () => {
          flushPersist();
          app.quit();
        },
      },
    ])
  );
}

function createTray() {
  let icon = nativeImage.createFromPath(trayIconPath());
  if (icon.isEmpty()) icon = nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.setToolTip("Productivity Widget");
  refreshTrayMenu();
  tray.on("double-click", () => createDashboardWindow());
}

/* -------------------------------------------------------------- autostart */

function applyAutostart(on) {
  try {
    app.setLoginItemSettings({
      openAtLogin: !!on,
      path: process.execPath,
      args: ["--widget-only"], // at login start ONLY the desktop panel
    });
  } catch (e) {
    /* ignore */
  }
}

/* -------------------------------------------------------------------- IPC */

/** Renderer reports the logical panel size (CSS px, zoom-independent). */
ipcMain.handle("panel:set-size", (_e, size) => {
  if (!size) return false;
  const w = clampInt(size.width, MIN_CSS_WIDTH, 4000, cssWidth);
  const h = clampInt(size.height, MIN_CSS_HEIGHT, MAX_CSS_HEIGHT, cssHeight);
  if (Math.abs(w - cssWidth) > 1 || Math.abs(h - cssHeight) > 1) {
    cssWidth = w;
    cssHeight = h;
    applyPanelBounds(true);
  }
  return true;
});

ipcMain.handle("panel:get-settings", () => ({
  scale: Math.round(panelScale * 100),
  width: panelWidthPct,
}));

ipcMain.handle("panel:set-scale", (_e, percent) => setScalePercent(percent));
ipcMain.handle("panel:set-width", (_e, percent) => setWidthPercent(percent));

ipcMain.handle("panel:get-position", () => [Math.round(panelX), Math.round(panelY)]);

ipcMain.on("panel:move-to", (_e, x, y) => {
  if (!panelWin || panelWin.isDestroyed()) return;
  const { width, height } = panelWindowSize();
  const pos = clampDragPosition(Math.round(Number(x) || 0), Math.round(Number(y) || 0), width, height);
  movePanelTo(pos.x, pos.y, width, height);
});

ipcMain.on("panel:drag-start", () => {
  // Reported in the diagnostics only. Dragging is NOT a reason to keep the panel
  // on screen: if the user switches to another application mid-drag, the strict
  // foreground rule must still hide it.
  dragActive = true;
});

ipcMain.on("panel:drag-end", () => {
  flushPersist();
  dragActive = false;
  // re-evaluate from the real state after the drag
  if (pinToDesktop) evaluateDesktopVisibility(false);
});

ipcMain.on("panel:open-settings", () => openSettingsWindow());
ipcMain.on("panel:open-dashboard", () => createDashboardWindow());
ipcMain.on("panel:reset-position", () => resetPanelPosition());

ipcMain.on("panel:quit", () => {
  flushPersist();
  app.quit();
});

// Autostart is OPT-IN: a fresh install never registers itself at login. The user
// turns it on explicitly from Panel Settings (or the tray), and an existing
// choice is always honoured because it is stored in the config file.
ipcMain.handle("app:get-autostart", () => readConfig().autostart === true);

ipcMain.handle("app:set-autostart", (_e, value) => {
  const on = !!value;
  writeConfig({ autostart: on });
  applyAutostart(on);
  return on;
});

/* ---------------------------------------------------------------- startup */

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    if (Array.isArray(argv) && argv.includes("--widget-only")) {
      if (panelWin && !panelWin.isDestroyed()) panelWin.showInactive();
    } else {
      createDashboardWindow();
    }
  });

  app.whenReady().then(() => {
    const widgetOnly = process.argv.includes("--widget-only");
    const cfg = readConfig();

    // Windows taskbar identity (icon grouping) — matches build.appId
    try {
      app.setAppUserModelId(APP_ID);
    } catch (e) {
      /* ignore */
    }

    pinToDesktop = cfg.pinToDesktop !== false; // desktop-layer binding is the default

    createPanelWindow();
    if (!widgetOnly) createDashboardWindow(); // desktop shortcut / start menu → Dashboard
    createTray();

    // Opt-in only: never register the app at login on a fresh install. The user
    // chooses from Panel Settings → "Start with Windows"; once chosen, the saved
    // value is applied (and re-applied) on every launch.
    applyAutostart(cfg.autostart === true);

    // Desktop Visibility Mode: show/hide the panel from the real desktop state
    // (also decides the initial visibility right after login).
    startVisibilityWatch();

    const onDisplaysChanged = () => applyPanelBounds(false);
    screen.on("display-added", onDisplaysChanged);
    screen.on("display-removed", onDisplaysChanged);
    screen.on("display-metrics-changed", onDisplaysChanged);

    app.on("activate", () => {
      if (!panelWin || panelWin.isDestroyed()) createPanelWindow();
    });
  });

  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => {
    flushPersist();
    stopVisibilityWatch();
  });
}
