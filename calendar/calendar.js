"use strict";

/**
 * Sidebar navigation + Calendar view (Apple Calendar style month grid).
 *
 *  • Sidebar: Calendar / Dashboard, collapsible (icons only when collapsed)
 *  • Calendar: Mon–Sun month grid, prev / next / Today, cross-year browsing
 *  • Holidays: LME (soft blue) + China (soft red) + makeup workdays + early closes
 *  • Day detail inspector with the exact data source for the displayed year
 *
 * Holiday data is read from calendar/holidays-data.js, which is generated from the
 * checked-in per-year JSON files in calendar/data/ by `npm run holidays`.
 * NOTHING here performs a network request, so the Calendar always opens offline.
 *
 * This file deliberately does nothing inside the Desktop Widget Panel
 * (?mode=widget): the panel keeps its original five cards.
 */
(function () {
  /* -------------------------------------------------- desktop panel guard */

  if (document.documentElement.classList.contains("widget-mode")) return;
  if (!document.getElementById("calendar-view")) return;

  /* ------------------------------------------------------------- constants */

  var VIEW_KEY = "ui.activeView";
  var SIDEBAR_KEY = "ui.sidebarCollapsed";
  var FILTER_KEY = "ui.calendarFilter";

  var MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  var WEEKDAY_LONG = [
    "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
  ];

  var WEEKS_RENDERED = 6; // stable month grid height, like Apple Calendar

  var DATA = (window.HOLIDAY_DATA && typeof window.HOLIDAY_DATA === "object")
    ? window.HOLIDAY_DATA
    : { regions: {}, generated: "" };

  /* ----------------------------------------------------------- date helpers */

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function isoOf(date) {
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
  }

  function startOfToday() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }

  var TODAY = startOfToday();
  var TODAY_ISO = isoOf(TODAY);

  function addDays(date, days) {
    var d = new Date(date.getTime());
    d.setDate(d.getDate() + days);
    return d;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /* --------------------------------------------------------- holiday access */

  function regionMeta(region) {
    var r = DATA.regions && DATA.regions[region];
    return r && typeof r === "object" ? r : null;
  }

  function regionYear(region, year) {
    var meta = regionMeta(region);
    if (!meta || !meta.years) return null;
    var entry = meta.years[String(year)];
    if (!entry || typeof entry !== "object") return null;
    return entry;
  }

  var indexCache = {};

  function buildIndex(year) {
    if (indexCache[year]) return indexCache[year];

    var idx = {};
    function slot(date) {
      if (!date) return null;
      if (!idx[date]) idx[date] = { lme: [], lmeEarly: [], china: [], makeup: [] };
      return idx[date];
    }
    function push(date, key, value) {
      var s = slot(date);
      if (s && value) s[key].push(value);
    }

    var lme = regionYear("LME", year);
    if (lme) {
      (lme.closures || []).forEach(function (h) {
        push(h.date, "lme", h.name || "LME closed");
      });
      (lme.earlyCloses || []).forEach(function (h) {
        push(h.date, "lmeEarly", h.name || "Early close");
      });
    }

    var china = regionYear("China", year);
    if (china) {
      (china.holidays || []).forEach(function (h) {
        var label = h.name || "Public holiday";
        if (h.nameZh) label += " · " + h.nameZh;
        push(h.date, "china", label);
      });
      (china.makeupWorkdays || []).forEach(function (h) {
        push(h.date, "makeup", h.for || "Makeup workday");
      });
    }

    indexCache[year] = idx;
    return idx;
  }

  function infoFor(iso) {
    var year = Number(String(iso).slice(0, 4));
    var idx = buildIndex(year);
    return idx[iso] || null;
  }

  function yearCoverage(year) {
    return {
      lme: !!regionYear("LME", year),
      china: !!regionYear("China", year),
    };
  }

  function coverageNotice(year) {
    var cov = yearCoverage(year);
    var missing = [];
    if (!cov.lme) missing.push("LME");
    if (!cov.china) missing.push("China");
    if (!missing.length) return "";

    var label = missing.join(" and ");
    if (year > TODAY.getFullYear()) {
      return label + " holidays for " + year + ": <b>Not yet announced</b>";
    }
    return "No verified " + label + " holiday data is bundled for " + year + ".";
  }

  function coverageSummary() {
    var parts = ["LME", "China"].map(function (region) {
      var meta = regionMeta(region);
      var years = meta && meta.years ? Object.keys(meta.years).map(Number).sort(function (a, b) {
        return a - b;
      }) : [];
      if (!years.length) return region + ": no data";
      var first = years[0];
      var last = years[years.length - 1];
      return region + " " + (first === last ? String(first) : first + "–" + last);
    });
    return parts.join(" · ");
  }

  /* ------------------------------------------------------------- app state */

  var state = {
    year: TODAY.getFullYear(),
    month: TODAY.getMonth(),
    selected: TODAY_ISO,
    filter: readFilter(),
  };

  function readFilter() {
    try {
      var v = window.localStorage.getItem(FILTER_KEY);
      if (v === "lme" || v === "china" || v === "all") return v;
    } catch (err) { /* ignore */ }
    return "all";
  }

  function writeFilter(v) {
    try { window.localStorage.setItem(FILTER_KEY, v); } catch (err) { /* ignore */ }
  }

  function showsLme() {
    return state.filter === "all" || state.filter === "lme";
  }

  function showsChina() {
    return state.filter === "all" || state.filter === "china";
  }

  /* --------------------------------------------------------------- elements */

  var appEl = document.getElementById("app");
  var toggleBtn = document.getElementById("sidebar-toggle");
  var navItems = Array.prototype.slice.call(document.querySelectorAll(".nav-item[data-view]"));
  var panels = Array.prototype.slice.call(document.querySelectorAll("[data-view-panel]"));
  var segBtns = Array.prototype.slice.call(document.querySelectorAll(".seg-btn[data-filter]"));

  var titleEl = document.getElementById("cal-title");
  var subEl = document.getElementById("cal-sub");
  var gridEl = document.getElementById("cal-grid");
  var noticeEl = document.getElementById("cal-notice");
  var detailEl = document.getElementById("cal-detail");
  var prevBtn = document.getElementById("cal-prev");
  var nextBtn = document.getElementById("cal-next");
  var todayBtn = document.getElementById("cal-today");
  var dataNoteEl = document.getElementById("cal-data-note");

  /* --------------------------------------------------------------- sidebar */

  function setSidebarCollapsed(collapsed, persist) {
    if (!appEl) return;
    appEl.classList.toggle("sidebar-collapsed", !!collapsed);
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
      toggleBtn.setAttribute(
        "aria-label",
        collapsed ? "Expand sidebar" : "Collapse sidebar"
      );
      toggleBtn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
    }
    if (persist) {
      try {
        window.localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
      } catch (err) { /* ignore */ }
    }
  }

  function readSidebarCollapsed() {
    try {
      return window.localStorage.getItem(SIDEBAR_KEY) === "1";
    } catch (err) {
      return false;
    }
  }

  /* ------------------------------------------------------------ view switch */

  function knownViews() {
    return panels.map(function (p) {
      return p.getAttribute("data-view-panel");
    });
  }

  function setView(view, persist) {
    // Resolved from the panels actually present, so adding another Sidebar
    // module needs no change here.
    var target = knownViews().indexOf(view) !== -1 ? view : "dashboard";

    panels.forEach(function (panel) {
      panel.classList.toggle("hidden", panel.getAttribute("data-view-panel") !== target);
    });

    navItems.forEach(function (item) {
      var active = item.getAttribute("data-view") === target;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-current", active ? "page" : "false");
    });

    if (target === "calendar") render();
    if (target === "history" && window.HistoryView && typeof window.HistoryView.render === "function") {
      window.HistoryView.render();
    }

    if (persist) {
      try {
        window.localStorage.setItem(VIEW_KEY, target);
      } catch (err) { /* ignore */ }
    }
  }

  function readView() {
    try {
      var v = window.localStorage.getItem(VIEW_KEY);
      if (v && knownViews().indexOf(v) !== -1) return v;
    } catch (err) { /* ignore */ }
    return "dashboard"; // existing Dashboard stays the default landing view
  }

  /* ------------------------------------------------------------- rendering */

  function monthHolidayCounts(year, month) {
    var idx = buildIndex(year);
    var counts = { lme: 0, china: 0, makeup: 0, early: 0 };
    Object.keys(idx).forEach(function (date) {
      var d = new Date(date + "T00:00:00");
      if (d.getFullYear() !== year || d.getMonth() !== month) return;
      var slot = idx[date];
      counts.lme += slot.lme.length;
      counts.china += slot.china.length;
      counts.makeup += slot.makeup.length;
      counts.early += slot.lmeEarly.length;
    });
    return counts;
  }

  function summaryText(year, month) {
    var c = monthHolidayCounts(year, month);
    var bits = [];
    if (showsLme() && c.lme) bits.push(c.lme + " LME " + (c.lme === 1 ? "holiday" : "holidays"));
    if (showsChina() && c.china) bits.push(c.china + " China " + (c.china === 1 ? "holiday" : "holidays"));
    if (showsChina() && c.makeup) bits.push(c.makeup + " makeup " + (c.makeup === 1 ? "workday" : "workdays"));
    if (showsLme() && c.early) bits.push(c.early + " early " + (c.early === 1 ? "close" : "closes"));
    return bits.length ? "This month: " + bits.join(" · ") : "No holidays this month";
  }

  function chipsFor(info) {
    var chips = [];
    if (!info) return chips;

    if (showsLme()) {
      info.lme.forEach(function (name) {
        chips.push({ cls: "cal-chip--lme", text: name });
      });
      info.lmeEarly.forEach(function (name) {
        chips.push({ cls: "cal-chip--early", text: name + " (early close)" });
      });
    }
    if (showsChina()) {
      info.china.forEach(function (name) {
        chips.push({ cls: "cal-chip--china", text: name });
      });
      info.makeup.forEach(function (name) {
        chips.push({ cls: "cal-chip--makeup", text: "Workday · " + name });
      });
    }
    return chips;
  }

  function cellHtml(date, currentMonth) {
    var iso = isoOf(date);
    var info = infoFor(iso);
    var chips = chipsFor(info);

    var cls = ["cal-cell"];
    if (date.getMonth() !== currentMonth) cls.push("is-out");
    var dow = date.getDay();
    if (dow === 0 || dow === 6) cls.push("is-weekend");
    if (iso === TODAY_ISO) cls.push("is-today");
    if (iso === state.selected) cls.push("is-selected");

    var maxChips = 2;
    var visible = chips.slice(0, maxChips);
    var hidden = chips.length - visible.length;

    var inner = '<span class="cal-daynum">' + date.getDate() + "</span>";
    if (visible.length) {
      inner += '<div class="cal-chips">';
      visible.forEach(function (chip) {
        inner += '<span class="cal-chip ' + chip.cls + '">' + esc(chip.text) + "</span>";
      });
      inner += "</div>";
    }
    if (hidden > 0) {
      inner += '<div class="cal-more">+' + hidden + " more</div>";
    }

    return (
      '<div class="' + cls.join(" ") + '" data-date="' + iso + '" role="gridcell"' +
      ' tabindex="' + (iso === state.selected ? "0" : "-1") + '"' +
      ' aria-label="' + esc(iso) + '">' + inner + "</div>"
    );
  }

  function noticeHtml(year) {
    var msg = coverageNotice(year);
    return msg ? '<div class="cal-notice">' + msg + "</div>" : "";
  }

  function renderGrid() {
    var year = state.year;
    var month = state.month;
    var first = new Date(year, month, 1);
    var lead = (first.getDay() + 6) % 7; // Monday-first offset
    var start = addDays(first, -lead);

    var html = "";
    var total = WEEKS_RENDERED * 7;
    for (var i = 0; i < total; i++) {
      html += cellHtml(addDays(start, i), month);
    }
    gridEl.innerHTML = html;
    if (noticeEl) noticeEl.innerHTML = noticeHtml(year);
  }

  function renderDetail() {
    var iso = state.selected;
    if (!iso) {
      detailEl.innerHTML = '<p class="detail-empty">Select a day to see its holidays.</p>';
      return;
    }

    var parts = iso.split("-");
    var year = Number(parts[0]);
    var month = Number(parts[1]) - 1;
    var day = Number(parts[2]);
    var date = new Date(year, month, day);
    var info = infoFor(iso);
    var cov = yearCoverage(year);

    var html = "";
    html += '<div class="detail-head">';
    html += '<div class="detail-day' + (iso === TODAY_ISO ? " is-today" : "") + '">' + day + "</div>";
    html += "<div>";
    html += '<div class="detail-weekday">' + WEEKDAY_LONG[date.getDay()] + "</div>";
    html += '<div class="detail-month">' + MONTHS[month] + " " + day + ", " + year + "</div>";
    html += "</div></div>";

    /* ---- LME ---- */
    if (showsLme()) {
      html += '<div class="detail-section">';
      html += '<div class="detail-label"><i class="legend-dot legend-dot--lme"></i>LME Holidays</div>';
      if (!cov.lme) {
        html += '<p class="detail-status detail-status--open">' +
          (year > TODAY.getFullYear()
            ? "Not yet announced"
            : "No verified data for " + year) + "</p>";
      } else if (info && info.lme.length) {
        html += '<p class="detail-status">Closed — market holiday</p>';
        html += '<ul class="detail-list detail-list--lme">';
        info.lme.forEach(function (n) { html += "<li>" + esc(n) + "</li>"; });
        html += "</ul>";
      } else if (info && info.lmeEarly.length) {
        html += '<p class="detail-status">Open — early close</p>';
        html += '<ul class="detail-list detail-list--lme">';
        info.lmeEarly.forEach(function (n) { html += "<li>" + esc(n) + "</li>"; });
        html += "</ul>";
      } else {
        html += '<p class="detail-status detail-status--open">Open — normal trading day</p>';
      }
      html += "</div>";
    }

    /* ---- China ---- */
    if (showsChina()) {
      html += '<div class="detail-section">';
      html += '<div class="detail-label"><i class="legend-dot legend-dot--china"></i>China Holidays</div>';
      if (!cov.china) {
        html += '<p class="detail-status detail-status--open">' +
          (year > TODAY.getFullYear()
            ? "Not yet announced"
            : "No verified data for " + year) + "</p>";
      } else if (info && info.china.length) {
        html += '<p class="detail-status">Public holiday — day off</p>';
        html += '<ul class="detail-list detail-list--china">';
        info.china.forEach(function (n) { html += "<li>" + esc(n) + "</li>"; });
        html += "</ul>";
      } else if (info && info.makeup.length) {
        html += '<p class="detail-status">Makeup workday — adjusted working day</p>';
        html += '<ul class="detail-list detail-list--makeup">';
        info.makeup.forEach(function (n) { html += "<li>Working day for " + esc(n) + "</li>"; });
        html += "</ul>";
      } else {
        html += '<p class="detail-status detail-status--open">Normal day — neither holiday nor makeup workday</p>';
      }
      html += "</div>";
    }

    detailEl.innerHTML = html;
  }

  function render() {
    if (titleEl) titleEl.textContent = MONTHS[state.month] + " " + state.year;
    if (subEl) subEl.textContent = summaryText(state.year, state.month);
    renderGrid();
    renderDetail();
  }

  function renderDataNote() {
    if (!dataNoteEl) return;
    var bits = [coverageSummary()];
    if (DATA.generated) bits.push("bundled " + DATA.generated);
    bits.push("offline, no network required");
    dataNoteEl.textContent = "Verified holiday data: " + bits.join(" · ");
  }

  /* ----------------------------------------------------------- interaction */

  function selectDate(iso, focusCell) {
    state.selected = iso;
    renderGrid();
    renderDetail();
    if (focusCell && gridEl) {
      var cell = gridEl.querySelector('.cal-cell[data-date="' + iso + '"]');
      if (cell) cell.focus();
    }
  }

  function goToMonth(year, month) {
    var d = new Date(year, month, 1);
    state.year = d.getFullYear();
    state.month = d.getMonth();
    render();
  }

  function shiftMonth(delta) {
    goToMonth(state.year, state.month + delta);
  }

  if (gridEl) {
    gridEl.addEventListener("click", function (e) {
      var cell = e.target.closest ? e.target.closest(".cal-cell") : null;
      if (!cell) return;
      var iso = cell.getAttribute("data-date");
      if (!iso) return;
      selectDate(iso, false);

      // Clicking a trailing/leading day from an adjacent month follows it.
      var parts = iso.split("-");
      var y = Number(parts[0]);
      var m = Number(parts[1]) - 1;
      if (y !== state.year || m !== state.month) goToMonth(y, m);
    });

    gridEl.addEventListener("keydown", function (e) {
      var deltas = {
        ArrowLeft: -1,
        ArrowRight: 1,
        ArrowUp: -7,
        ArrowDown: 7,
        PageUp: -30,
        PageDown: 30,
      };
      var delta = deltas[e.key];
      if (delta == null || !state.selected) return;
      e.preventDefault();
      var next = addDays(new Date(state.selected + "T00:00:00"), delta);
      state.selected = isoOf(next);
      state.year = next.getFullYear();
      state.month = next.getMonth();
      renderGrid();
      renderDetail();
      var cell = gridEl.querySelector('.cal-cell[data-date="' + state.selected + '"]');
      if (cell) cell.focus();
    });
  }

  if (prevBtn) prevBtn.addEventListener("click", function () { shiftMonth(-1); });
  if (nextBtn) nextBtn.addEventListener("click", function () { shiftMonth(1); });
  if (todayBtn) {
    todayBtn.addEventListener("click", function () {
      state.selected = TODAY_ISO;
      goToMonth(TODAY.getFullYear(), TODAY.getMonth());
    });
  }

  segBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var value = btn.getAttribute("data-filter");
      if (value !== "all" && value !== "lme" && value !== "china") return;
      state.filter = value;
      writeFilter(value);
      segBtns.forEach(function (b) {
        b.classList.toggle("is-active", b === btn);
      });
      render();
    });
  });

  navItems.forEach(function (item) {
    item.addEventListener("click", function () {
      setView(item.getAttribute("data-view"), true);
    });
  });

  if (toggleBtn) {
    toggleBtn.addEventListener("click", function () {
      var collapsed = !(appEl && appEl.classList.contains("sidebar-collapsed"));
      setSidebarCollapsed(collapsed, true);
    });
  }

  /* ------------------------------------------------------------------ boot */

  segBtns.forEach(function (b) {
    b.classList.toggle("is-active", b.getAttribute("data-filter") === state.filter);
  });

  setSidebarCollapsed(readSidebarCollapsed(), false);
  renderDataNote();
  setView(readView(), false);
})();
