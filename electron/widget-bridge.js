"use strict";

/**
 * Desktop Widget Panel bridge.
 *
 * Runs on every page load but does NOTHING in a normal browser (window.desktop
 * only exists inside Electron via electron/preload.js) and nothing in the
 * Dashboard window (which has no preload).
 *
 * Responsibilities
 *  • keep the transparent, frameless window sized exactly to the panel
 *  • apply the Panel Width setting (--panel-width) without scaling fonts
 *  • make Today / Date headers share one typography class
 *  • whole-panel dragging on the blank (transparent) areas
 */
(function () {
  var api = window.desktop;
  if (!api || typeof api.setSize !== "function") return;
  if (!document.documentElement.classList.contains("widget-mode")) return;

  var PANEL_BASE_WIDTH = 832; // must match PANEL_BASE_WIDTH in electron/main.js
  var WIDTH_MIN = 70;
  var WIDTH_MAX = 100;

  var lastW = 0;
  var lastH = 0;
  var rafId = 0;

  /* ------------------------------------------------------------- width */

  function applyWidth(pct) {
    var p = Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, Math.round(Number(pct) || 100)));
    var px = Math.round((PANEL_BASE_WIDTH * p) / 100);
    document.documentElement.style.setProperty("--panel-width", px + "px");
  }

  /* -------------------------------------------------------- size report */

  function measure() {
    var page = document.querySelector(".page");
    if (!page) return null;
    var r = page.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return { width: Math.ceil(r.width), height: Math.ceil(r.height) };
  }

  function fit() {
    rafId = 0;
    var s = measure();
    if (!s) return;
    if (Math.abs(s.width - lastW) > 1 || Math.abs(s.height - lastH) > 1) {
      lastW = s.width;
      lastH = s.height;
      api.setSize(s); // logical CSS px — main multiplies by the zoom factor
    }
  }

  function schedule() {
    if (rafId) return;
    rafId = window.requestAnimationFrame(fit);
  }

  /* ---------------------------------------------------- whole-panel drag */

  function isBlank(el) {
    if (!el || !el.classList) return false;
    return (
      el.classList.contains("page") ||
      el.classList.contains("dashboard") ||
      el.classList.contains("panel-col") ||
      el.classList.contains("panel-drag-bar")
    );
  }

  function startDrag(e) {
    if (e.button !== 0) return;
    e.preventDefault();

    // Tell the main process a whole-panel drag started, so Desktop Visibility
    // Mode does not hide the panel mid-drag.
    if (api.beginDrag) api.beginDrag();

    var startScreenX = e.screenX;
    var startScreenY = e.screenY;
    var originX = 0;
    var originY = 0;
    var ready = false;

    try {
      if (e.target.setPointerCapture) e.target.setPointerCapture(e.pointerId);
    } catch (err) {
      /* ignore */
    }

    if (api.getPosition) {
      api.getPosition().then(function (pos) {
        originX = pos[0];
        originY = pos[1];
        ready = true;
      });
    } else {
      ready = true;
    }

    function onMove(ev) {
      if (!ready) return;
      api.moveTo(
        Math.round(originX + (ev.screenX - startScreenX)),
        Math.round(originY + (ev.screenY - startScreenY))
      );
    }

    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (api.endDrag) api.endDrag();
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  /* -------------------------------------------------------------- boot */

  function boot() {
    var page = document.querySelector(".page");

    // Invisible 10px drag strip at the very top of the panel.
    if (page && !page.querySelector(".panel-drag-bar")) {
      var bar = document.createElement("div");
      bar.className = "panel-drag-bar";
      bar.setAttribute("aria-hidden", "true");
      page.insertBefore(bar, page.firstChild);
    }

    // Today and Date headers must use exactly the same typography class.
    var dateHead = document.querySelector(".wdate-head");
    if (dateHead) dateHead.classList.add("card-title");

    // Drag the whole panel from blank/transparent areas only.
    document.addEventListener(
      "pointerdown",
      function (e) {
        if (isBlank(e.target)) startDrag(e);
      },
      true
    );

    if (typeof api.onSettings === "function") {
      api.onSettings(function (s) {
        if (s && typeof s.width === "number") applyWidth(s.width);
        schedule();
      });
    }

    if (api.getSettings) {
      api
        .getSettings()
        .then(function (s) {
          if (s && typeof s.width === "number") applyWidth(s.width);
          schedule();
        })
        .catch(function () {
          schedule();
        });
    } else {
      schedule();
    }

    window.addEventListener("load", schedule);
    window.addEventListener("resize", schedule);

    if (typeof window.ResizeObserver === "function") {
      new ResizeObserver(schedule).observe(document.body);
    }

    var observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });

    // Safety net for anything the observers miss.
    setInterval(schedule, 1000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
