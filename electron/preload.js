"use strict";

const { contextBridge, ipcRenderer } = require("electron");

/**
 * Minimal, safe bridge for the desktop Widget Panel and its Settings window.
 * The pages themselves stay plain web pages.
 */
contextBridge.exposeInMainWorld("desktop", {
  /** Report the panel's logical (CSS px) size — main resizes the window. */
  setSize: (size) => ipcRenderer.invoke("panel:set-size", size),

  /** Current settings, as integer percents: { scale: 25–100, width: 70–100 }. */
  getSettings: () => ipcRenderer.invoke("panel:get-settings"),

  /** Panel Size — overall zoom (25…100). Applied and saved immediately. */
  setScale: (percent) => ipcRenderer.invoke("panel:set-scale", percent),

  /** Panel Width — logical width / aspect ratio (70…100). */
  setWidth: (percent) => ipcRenderer.invoke("panel:set-width", percent),

  /** Subscribe to settings changes pushed from the main process. */
  onSettings: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("panel:settings", (_e, settings) => callback(settings));
  },

  /** Whole-panel dragging (manual, reliable on transparent windows). */
  getPosition: () => ipcRenderer.invoke("panel:get-position"),
  beginDrag: () => ipcRenderer.send("panel:drag-start"),
  moveTo: (x, y) => ipcRenderer.send("panel:move-to", x, y),
  endDrag: () => ipcRenderer.send("panel:drag-end"),

  /** Open the Panel Settings window. */
  openSettings: () => ipcRenderer.send("panel:open-settings"),

  /** Open the full Dashboard window (shares the same data). */
  openDashboard: () => ipcRenderer.send("panel:open-dashboard"),

  /** Snap the panel back to the top-right of the primary display. */
  resetPosition: () => ipcRenderer.send("panel:reset-position"),

  /** Quit the whole app (panel + dashboard + settings). */
  quit: () => ipcRenderer.send("panel:quit"),

  /** Windows login auto-start toggle for the panel. */
  getAutostart: () => ipcRenderer.invoke("app:get-autostart"),
  setAutostart: (on) => ipcRenderer.invoke("app:set-autostart", on),
});
