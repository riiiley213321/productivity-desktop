"use strict";

/**
 * History — full Dashboard UI (Sidebar → History).
 *
 * Layout: 40 % month calendar (left) / 60 % day detail (right) on wide windows,
 * stacked on narrow ones. Day detail shows Today / This Month / Goals 🍃 in the
 * original widget order, with subtasks nested under their parent.
 *
 * All mutations go through window.HistoryStore. For *today* they are written
 * through to the live Dashboard task as well, so the two stay in sync; for past
 * dates History is completely independent.
 *
 * Does nothing in the Desktop Widget Panel (?mode=widget).
 */
(function () {
  if (document.documentElement.classList.contains("widget-mode")) return;

  var store = window.HistoryStore;
  if (!store || typeof store.load !== "function") return;

  var viewEl = document.getElementById("history-view");
  if (!viewEl) return;

  var bridge = window.DashboardBridge || null;

  /* ------------------------------------------------------------- constants */

  var MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  var WEEKDAY_LONG = [
    "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
  ];
  var WEEKS = 6;
  var SAVE_ERROR = "Couldn't save changes. Please try again.";
  var CATS = store.CATEGORIES;
  var CAT_LABELS = store.CATEGORY_LABELS;

  /* -------------------------------------------------------------- elements */

  var gridEl = document.getElementById("hist-grid");
  var dayEl = document.getElementById("hist-day");
  var monthSel = document.getElementById("hist-month");
  var yearSel = document.getElementById("hist-year");
  var searchEl = document.getElementById("hist-search");
  var resultsEl = document.getElementById("hist-results");
  var exportBtn = document.getElementById("hist-export");
  var importBtn = document.getElementById("hist-import");
  var fileEl = document.getElementById("hist-file");
  var overlay = document.getElementById("hist-overlay");
  var modalTitle = document.getElementById("hist-modal-title");
  var modalBody = document.getElementById("hist-modal-body");
  var modalCancel = document.getElementById("hist-modal-cancel");
  var modalConfirm = document.getElementById("hist-modal-confirm");

  /* ----------------------------------------------------------------- state */

  var TODAY = store.todayString();
  var view = { year: 0, month: 0, selected: TODAY };
  var modalAction = null;
  var pendingSubtaskParent = null; // keep the subtask adder open after Enter
  var dragHappened = false;

  (function initView() {
    var p = TODAY.split("-");
    view.year = Number(p[0]);
    view.month = Number(p[1]) - 1;
  })();

  /* --------------------------------------------------------------- helpers */

  function isoOf(d) {
    return store.dateString(d);
  }

  function addDays(d, n) {
    var c = new Date(d.getTime());
    c.setDate(c.getDate() + n);
    return c;
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function isToday(date) {
    return date === TODAY;
  }

  function isFuture(date) {
    return date > TODAY;
  }

  function canEdit(date) {
    return !isFuture(date);
  }

  function prettyDate(date) {
    var p = date.split("-").map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    return WEEKDAY_LONG[d.getDay()] + ", " + MONTHS[p[1] - 1] + " " + p[2] + ", " + p[0];
  }

  function toast(msg) {
    if (typeof window.showToast === "function") window.showToast(msg);
  }

  /** null from the store always means "not persisted" → revert + warn. */
  function finish(result, okMessage) {
    if (result === null || result === false) {
      toast(SAVE_ERROR);
      render(); // re-reads storage, so the UI shows the pre-edit data
      return false;
    }
    render();
    if (okMessage) toast(okMessage);
    return true;
  }

  /* ------------------------------------------------- Dashboard write-through */

  function dashTask(type, id) {
    if (!bridge || !bridge.data) return null;
    var list = bridge.data[type] || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  /**
   * Change a *today* task through the Dashboard, and record it in History.
   * If the History write fails the Dashboard task is rolled back, so a failure
   * never leaves the two out of step.
   */
  function writeThroughToday(type, task, mutateFn, recordFn) {
    var before = JSON.parse(JSON.stringify(task));
    mutateFn(task);
    bridge.saveType(type);
    var result = recordFn(task);
    if (result === null) {
      Object.keys(task).forEach(function (k) {
        delete task[k];
      });
      Object.assign(task, before);
      bridge.saveType(type);
      bridge.renderSection(type);
      return null;
    }
    bridge.renderSection(type);
    return result;
  }

  /* ------------------------------------------------------------ the calendar */

  function yearBounds() {
    var st = store.load();
    // day keys are full dates ("2026-10-10") — take the year, not Number(date)
    var years = st
      ? Object.keys(st.days).map(function (d) {
          return Number(String(d).slice(0, 4));
        }).filter(function (y) {
          return isFinite(y);
        })
      : [];
    var min = years.length ? Math.min.apply(null, years) : view.year;
    var max = years.length ? Math.max.apply(null, years) : view.year;
    return {
      min: Math.min(min, view.year, Number(TODAY.slice(0, 4))),
      max: Math.max(max + 1, view.year, Number(TODAY.slice(0, 4)) + 1),
    };
  }

  function buildViewControls() {
    if (monthSel && !monthSel.options.length) {
      MONTHS.forEach(function (m, i) {
        var o = document.createElement("option");
        o.value = String(i);
        o.textContent = m;
        monthSel.appendChild(o);
      });
    }
    if (yearSel) {
      var b = yearBounds();
      var wanted = [];
      for (var y = b.min; y <= b.max; y++) wanted.push(y);
      var have = Array.prototype.map.call(yearSel.options, function (o) {
        return Number(o.value);
      });
      var same = have.length === wanted.length && wanted.every(function (y, i) {
        return have[i] === y;
      });
      if (!same) {
        yearSel.innerHTML = "";
        wanted.forEach(function (y) {
          var o = document.createElement("option");
          o.value = String(y);
          o.textContent = String(y);
          yearSel.appendChild(o);
        });
      }
    }
    if (monthSel) monthSel.value = String(view.month);
    if (yearSel) yearSel.value = String(view.year);
  }

  function renderGrid() {
    if (!gridEl) return;
    var first = new Date(view.year, view.month, 1);
    var lead = (first.getDay() + 6) % 7; // Monday-first
    var start = addDays(first, -lead);

    var html = "";
    for (var i = 0; i < WEEKS * 7; i++) {
      var d = addDays(start, i);
      var iso = isoOf(d);
      var cls = ["hist-cell"];
      if (d.getMonth() !== view.month) cls.push("is-out");
      if (iso === TODAY) cls.push("is-today");
      if (iso === view.selected) cls.push("is-selected");
      var color = store.dotColor(iso);
      html +=
        '<div class="' + cls.join(" ") + '" data-date="' + iso + '" role="gridcell"' +
        ' tabindex="' + (iso === view.selected ? "0" : "-1") + '" aria-label="' + iso + '">' +
        '<span class="hist-daynum">' + d.getDate() + "</span>" +
        '<i class="hist-dot hist-dot--' + color + '"></i>' +
        "</div>";
    }
    gridEl.innerHTML = html;
  }

  /* ---------------------------------------------------------------- rows */

  function startEdit(textEl, current, onSave) {
    var input = document.createElement("input");
    input.type = "text";
    input.className = "hist-edit todo-input";
    input.maxLength = 200;
    input.value = current;
    input.autocomplete = "off";

    var done = false;
    function commit(save) {
      if (done) return;
      done = true;
      var v = input.value.trim();
      if (input.parentNode) input.parentNode.replaceChild(textEl, input);
      if (save && v && v !== current) onSave(v);
    }

    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        commit(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        commit(false);
      }
    });
    // clicking anywhere else discards the unsaved draft — drafts are never kept
    input.addEventListener("blur", function () {
      commit(false);
    });

    textEl.parentNode.replaceChild(input, textEl);
    input.focus();
    input.select();
  }

  function iconButton(cls, label, svg) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.setAttribute("aria-label", label);
    b.title = label;
    b.innerHTML = svg;
    return b;
  }

  var TRASH =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
    'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>' +
    '<path d="M10 11v6M14 11v6"/></svg>';
  var PLUS =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';

  function timeSpan(ms) {
    var span = document.createElement("span");
    span.className = "hist-time";
    span.textContent = "Completed at " + store.formatTime(ms);
    span.title = span.textContent;
    return span;
  }

  function subtaskRow(date, type, task, sub, editable) {
    var li = document.createElement("li");
    li.className = "hist-sub" + (sub.completed ? " is-done" : "");
    li.dataset.subId = sub.id;

    var check = document.createElement("input");
    check.type = "checkbox";
    check.className = "subtask-check";
    check.checked = !!sub.completed;
    check.disabled = !editable;
    check.setAttribute("aria-label", "Complete subtask");
    check.addEventListener("change", function () {
      toggleSubtask(date, type, task, sub, check.checked);
    });

    var text = document.createElement("span");
    text.className = "subtask-text";
    text.textContent = sub.text;
    if (editable) {
      text.title = "Click to edit";
      text.addEventListener("click", function () {
        if (dragHappened) return;
        startEdit(text, sub.text, function (v) {
          renameSubtask(date, type, task, sub, v);
        });
      });
    }

    li.append(check, text);
    if (sub.completed && typeof sub.completedAt === "number") li.appendChild(timeSpan(sub.completedAt));

    var del = iconButton("btn-delete subtask-delete", "Delete subtask", TRASH);
    del.disabled = !editable;
    del.addEventListener("click", function () {
      deleteSubtask(date, type, task, sub);
    });
    li.appendChild(del);
    return li;
  }

  function taskRow(date, type, task, editable) {
    var li = document.createElement("li");
    li.className = "hist-task";
    li.dataset.id = task.id;

    var row = document.createElement("div");
    row.className = "todo-item" + (task.completed ? " completed" : "");

    var check = document.createElement("input");
    check.type = "checkbox";
    check.className = "todo-checkbox";
    check.checked = !!task.completed;
    check.disabled = !editable;
    check.setAttribute("aria-label", "Mark task as complete");
    check.addEventListener("change", function () {
      toggleTask(date, type, task, check.checked);
    });

    var text = document.createElement("span");
    text.className = "todo-text";
    text.textContent = task.text;
    if (editable) {
      text.title = "Click to edit";
      text.addEventListener("click", function () {
        if (dragHappened) return;
        startEdit(text, task.text, function (v) {
          renameTask(date, type, task, v);
        });
      });
    }

    row.append(check, text);
    if (task.completed && typeof task.completedAt === "number") row.appendChild(timeSpan(task.completedAt));

    if (editable) {
      var addSub = iconButton("btn-add-sub", "Add subtask", PLUS);
      addSub.addEventListener("click", function () {
        openSubtaskAdder(li, date, type, task);
      });
      row.appendChild(addSub);
    }

    var del = iconButton("btn-delete", "Delete task", TRASH);
    del.disabled = !editable;
    del.addEventListener("click", function () {
      askDeleteTask(date, type, task);
    });
    row.appendChild(del);

    li.appendChild(row);

    var subs = document.createElement("ul");
    subs.className = "hist-subs";
    subs.dataset.parent = task.id;
    (task.subtasks || []).forEach(function (s) {
      subs.appendChild(subtaskRow(date, type, task, s, editable));
    });
    li.appendChild(subs);

    if (pendingSubtaskParent === task.id && editable) {
      pendingSubtaskParent = null;
      openSubtaskAdder(li, date, type, task);
    }
    return li;
  }

  /** Inline subtask creator — one level only, no confirmation. */
  function openSubtaskAdder(taskLi, date, type, task) {
    var subs = taskLi.querySelector(".hist-subs");
    if (!subs || subs.querySelector(".hist-sub-add")) return;
    var li = document.createElement("li");
    li.className = "hist-sub hist-sub-add";

    var input = document.createElement("input");
    input.type = "text";
    input.className = "subtask-input todo-input";
    input.maxLength = 200;
    input.placeholder = "Subtask…";
    input.autocomplete = "off";

    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        var v = input.value.trim();
        if (!v) return;
        pendingSubtaskParent = task.id;
        addSubtask(date, type, task, v);
      } else if (e.key === "Escape") {
        e.preventDefault();
        input.value = "";
        li.remove();
      }
    });
    input.addEventListener("blur", function () {
      if (!input.value.trim()) li.remove();
    });

    li.appendChild(input);
    subs.appendChild(li);
    input.focus();
  }

  /* -------------------------------------------------------------- mutations */

  function toggleTask(date, type, task, completed) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        var res = writeThroughToday(
          type,
          live,
          function (t) {
            t.completed = completed;
          },
          function (t) {
            return store.syncDashTask(type, t);
          }
        );
        return finish(res);
      }
    }
    finish(store.setTaskCompleted(date, type, task.id, completed));
  }

  function renameTask(date, type, task, text) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        var res = writeThroughToday(
          type,
          live,
          function (t) {
            t.text = text;
          },
          function (t) {
            return store.syncDashTask(type, t);
          }
        );
        return finish(res);
      }
    }
    finish(store.renameTask(date, type, task.id, text));
  }

  function addTask(date, type, text) {
    if (isToday(date) && bridge && typeof bridge.addTask === "function") {
      var created = bridge.addTask(type, text); // records via the Dashboard hook
      if (!created) return;
      var day = store.getDay(date);
      var recorded = !!day && (day[type] || []).some(function (t) {
        return t.id === created.id;
      });
      return finish(recorded ? store.load() : null);
    }
    finish(store.addManualTask(date, type, text));
  }

  function deleteTaskNow(date, type, task) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        bridge.data[type] = bridge.data[type].filter(function (t) {
          return t.id !== live.id;
        });
        bridge.saveType(type);
        bridge.renderSection(type);
        return finish(store.removeDashTask(type, task.id));
      }
    }
    finish(store.removeTask(date, type, task.id));
  }

  function addSubtask(date, type, task, text) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        var res = writeThroughToday(
          type,
          live,
          function (t) {
            if (!Array.isArray(t.subtasks)) t.subtasks = [];
            t.subtasks.push({ id: bridge.genId(), text: text });
          },
          function (t) {
            return store.syncDashTask(type, t);
          }
        );
        return finish(res);
      }
    }
    finish(store.addSubtask(date, type, task.id, text));
  }

  function toggleSubtask(date, type, task, sub, completed) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        if (completed) {
          // Dashboard rule: completing a subtask removes it there, but History
          // keeps it (with its parent) and marks it done.
          var res = writeThroughToday(
            type,
            live,
            function (t) {
              t.subtasks = (t.subtasks || []).filter(function (s) {
                return s.id !== sub.id;
              });
            },
            function (t) {
              return store.completeDashSubtask(type, t, sub);
            }
          );
          return finish(res);
        }
        var res2 = writeThroughToday(
          type,
          live,
          function (t) {
            if (!Array.isArray(t.subtasks)) t.subtasks = [];
            if (!t.subtasks.some(function (s) { return s.id === sub.id; })) {
              t.subtasks.push({ id: sub.id, text: sub.text });
            }
          },
          function (t) {
            return store.syncDashTask(type, t);
          }
        );
        return finish(res2);
      }
    }
    finish(store.setSubtaskCompleted(date, type, task.id, sub.id, completed));
  }

  function renameSubtask(date, type, task, sub, text) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        var res = writeThroughToday(
          type,
          live,
          function (t) {
            (t.subtasks || []).forEach(function (s) {
              if (s.id === sub.id) s.text = text;
            });
          },
          function (t) {
            return store.syncDashTask(type, t);
          }
        );
        return finish(res);
      }
    }
    finish(store.renameSubtask(date, type, task.id, sub.id, text));
  }

  function deleteSubtask(date, type, task, sub) {
    if (isToday(date) && bridge) {
      var live = dashTask(type, task.id);
      if (live) {
        var res = writeThroughToday(
          type,
          live,
          function (t) {
            t.subtasks = (t.subtasks || []).filter(function (s) {
              return s.id !== sub.id;
            });
          },
          function (t) {
            return store.removeDashSubtask(type, t, sub);
          }
        );
        return finish(res);
      }
    }
    finish(store.removeSubtask(date, type, task.id, sub.id));
  }

  /* ------------------------------------------------------- drag-to-reorder */

  function orderFromList(listEl) {
    return Array.prototype.map.call(listEl.querySelectorAll(":scope > .hist-task"), function (li) {
      return li.dataset.id;
    });
  }

  function subOrderFromList(listEl) {
    return Array.prototype.map.call(listEl.querySelectorAll(":scope > .hist-sub"), function (li) {
      return li.dataset.subId;
    }).filter(Boolean);
  }

  /** Keep the Dashboard's own order identical to today's History order. */
  function applyDashboardOrder(type, ids) {
    if (!bridge || !isToday(view.selected)) return;
    var list = bridge.data[type] || [];
    var byId = {};
    list.forEach(function (t) {
      byId[t.id] = t;
    });
    var base = Date.now();
    var n = 0;
    ids.forEach(function (id) {
      if (byId[id]) byId[id].createdAt = base + n++;
    });
    list.forEach(function (t) {
      if (ids.indexOf(t.id) === -1) t.createdAt = base + n++;
    });
    bridge.saveType(type);
    bridge.renderSection(type);
  }

  function wireSortable(listEl, kind, date, type, task) {
    if (!window.Sortable || !listEl) return;
    var selector = kind === "task" ? ".hist-task" : ".hist-sub";
    Sortable.create(listEl, {
      animation: 180,
      draggable: selector,
      // a press-and-hold starts a drag, a plain click still edits the text
      delay: 160,
      delayOnTouchOnly: false,
      ghostClass: "widget-ghost",
      dragClass: "hist-dragging",
      onStart: function () {
        dragHappened = true;
        document.addEventListener("mouseup", function once() {
          document.removeEventListener("mouseup", once);
          setTimeout(function () {
            dragHappened = false;
          }, 60);
        });
      },
      onEnd: function (evt) {
        if (evt.oldIndex === evt.newIndex) return; // nothing moved
        if (kind === "task") {
          var ids = orderFromList(evt.from);
          var res = store.reorder(date, type, ids);
          if (res) applyDashboardOrder(type, (res.days[date][type] || []).map(function (t) { return t.id; }));
          finish(res);
        } else {
          var subIds = subOrderFromList(evt.from);
          finish(store.reorderSubtasks(date, type, task.id, subIds));
        }
      },
    });
  }

  /* --------------------------------------------------------- day detail UI */

  function sectionHtml(type, editable) {
    return (
      '<section class="hist-section" data-hist-section="' + type + '">' +
      '<h2 class="hist-sec-title">' + esc(CAT_LABELS[type]) + "</h2>" +
      '<ul class="hist-list" data-hist-type="' + type + '"></ul>' +
      '<div class="add-task">' +
      '<button type="button" class="add-btn" data-hist-add="' + type + '"' +
      (editable ? "" : " disabled") + '><span class="add-icon">＋</span> Add</button>' +
      '<form class="add-form hidden" data-hist-form="' + type + '" autocomplete="off">' +
      '<input type="text" class="todo-input" maxlength="200">' +
      '<span class="add-hint">Enter to add · Esc to cancel</span>' +
      "</form></div></section>"
    );
  }

  function renderDay() {
    if (!dayEl) return;
    var date = view.selected;
    var editable = canEdit(date);
    var day = store.getDay(date);

    var html =
      '<div class="hist-day-head">' +
      '<div class="hist-day-date">' + esc(prettyDate(date)) + "</div>" +
      '<button type="button" class="hist-menu-btn" id="hist-menu-btn" aria-haspopup="true"' +
      (editable ? "" : " disabled") + ' aria-label="Day actions">⋯</button>' +
      '<div class="hist-menu hidden" id="hist-menu">' +
      '<button type="button" class="menu-item" id="hist-clear-day">Clear Day</button>' +
      "</div></div>";

    CATS.forEach(function (type) {
      html += sectionHtml(type, editable);
    });
    dayEl.innerHTML = html;

    CATS.forEach(function (type) {
      var listEl = dayEl.querySelector('.hist-list[data-hist-type="' + type + '"]');
      if (!listEl) return;
      var tasks = day && Array.isArray(day[type]) ? day[type] : [];
      tasks.forEach(function (t) {
        listEl.appendChild(taskRow(date, type, t, editable));
      });
      if (editable) wireSortable(listEl, "task", date, type, null);
    });

    if (editable) {
      CATS.forEach(function (type) {
        var tasks = day && Array.isArray(day[type]) ? day[type] : [];
        tasks.forEach(function (t) {
          var taskLi = dayEl.querySelector('.hist-task[data-id="' + t.id + '"]');
          if (!taskLi) return;
          wireSortable(taskLi.querySelector(".hist-subs"), "sub", date, type, t);
        });
      });
    }

    wireDayControls(date, editable);
  }

  function wireDayControls(date, editable) {
    var menuBtn = document.getElementById("hist-menu-btn");
    var menu = document.getElementById("hist-menu");
    if (menuBtn && menu) {
      menuBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        menu.classList.toggle("hidden");
      });
    }
    var clearBtn = document.getElementById("hist-clear-day");
    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        if (menu) menu.classList.add("hidden");
        askClearDay(date);
      });
    }

    dayEl.querySelectorAll(".add-btn[data-hist-add]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (!editable) return;
        var type = btn.getAttribute("data-hist-add");
        var form = dayEl.querySelector('[data-hist-form="' + type + '"]');
        btn.classList.add("hidden");
        form.classList.remove("hidden");
        form.querySelector(".todo-input").focus();
      });
    });

    dayEl.querySelectorAll(".add-form[data-hist-form]").forEach(function (form) {
      var type = form.getAttribute("data-hist-form");
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var input = form.querySelector(".todo-input");
        var v = input.value.trim();
        input.value = "";
        if (v) addTask(date, type, v);
        input.focus();
      });
      form.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          form.classList.add("hidden");
          var addBtn = dayEl.querySelector('.add-btn[data-hist-add="' + type + '"]');
          if (addBtn) addBtn.classList.remove("hidden");
        }
      });
    });
  }

  /* ---------------------------------------------------------------- render */

  function render() {
    if (!viewEl || viewEl.classList.contains("hidden")) return;
    syncToday();
    buildViewControls();
    renderGrid();
    renderDay();
  }

  /** The app may stay open across midnight — keep "today" honest. */
  function syncToday() {
    var t = store.todayString();
    if (t !== TODAY) TODAY = t;
  }

  /* ----------------------------------------------------------------- modal */

  function openModal(opts) {
    if (!overlay) return;
    modalTitle.textContent = opts.title || "";
    modalBody.innerHTML = opts.body || "";
    modalConfirm.textContent = opts.confirmLabel || "Confirm";
    modalConfirm.className = "btn " + (opts.confirmClass || "btn-danger");
    modalConfirm.disabled = false;
    modalCancel.classList.toggle("hidden", opts.hideCancel === true);
    modalAction = opts.onConfirm || null;
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
    modalConfirm.focus();
  }

  function closeModal() {
    if (!overlay) return;
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
    modalAction = null;
  }

  if (modalConfirm) {
    modalConfirm.addEventListener("click", function () {
      var fn = modalAction;
      closeModal();
      if (fn) fn();
    });
  }
  if (modalCancel) modalCancel.addEventListener("click", closeModal);
  if (overlay) {
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) closeModal();
    });
  }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && overlay && !overlay.classList.contains("hidden")) closeModal();
    if (e.key === "Escape" && resultsEl) resultsEl.classList.add("hidden");
  });

  function askDeleteTask(date, type, task) {
    var subs = (task.subtasks || []).length;
    openModal({
      title: "Delete task",
      body:
        '<p class="modal-text">Delete "' + esc(task.text) + '"?' +
        (subs ? " Its " + subs + " subtask" + (subs === 1 ? "" : "s") + " will be deleted too." : "") +
        " This can't be undone.</p>",
      confirmLabel: "Delete",
      confirmClass: "btn-danger",
      onConfirm: function () {
        deleteTaskNow(date, type, task);
      },
    });
  }

  function askClearDay(date) {
    openModal({
      title: "Clear Day",
      body:
        '<p class="modal-text">Clear all history tasks recorded for ' +
        esc(prettyDate(date)) + "? This can't be undone." +
        (isToday(date) ? " Your current Dashboard tasks are not affected." : "") +
        "</p>",
      confirmLabel: "Clear Day",
      confirmClass: "btn-danger",
      onConfirm: function () {
        pendingSubtaskParent = null;
        finish(store.clearDay(date), "Day cleared");
      },
    });
  }

  /* --------------------------------------------------------------- search */

  /** "Sep 15, 2026", or the given placeholder when no reliable time is known. */
  function dateText(at, date, placeholder) {
    var s = store.formatDate(at, date);
    return s ? s : placeholder;
  }

  function renderResults(query) {
    if (!resultsEl) return;
    var q = String(query || "").trim();
    if (!q) {
      resultsEl.classList.add("hidden");
      resultsEl.innerHTML = "";
      return;
    }
    var hits = store.search(q, 40);
    if (!hits.length) {
      resultsEl.innerHTML = '<div class="hist-empty">No matches</div>';
      resultsEl.classList.remove("hidden");
      return;
    }

    var html = "";
    hits.forEach(function (h, i) {
      var done = h.status === "Completed";
      var started = dateText(h.startedAt, h.startedDate, "Unknown");
      var completed = done ? dateText(h.completedAt, h.completedDate, "Unknown") : "In Progress";

      html +=
        '<button type="button" class="hist-result" data-idx="' + i + '" role="option">' +
        '<span class="hist-result-row">' +
        '<span class="hist-result-text">' + esc(h.text) + "</span>" +
        '<span class="hist-result-status hist-result-status--' + (done ? "done" : "open") + '">' +
        esc(h.status) +
        "</span></span>" +
        '<span class="hist-result-meta">' +
        '<span class="hist-result-cat">' + esc(h.category) + "</span>" +
        (h.kind === "subtask" && h.parentText
          ? '<span class="hist-result-parent">in ' + esc(h.parentText) + "</span>"
          : "") +
        "</span>" +
        '<span class="hist-result-times">' +
        "<span>Started " + esc(started) + "</span>" +
        "<span>Completed " + esc(completed) + "</span>" +
        "</span></button>";
    });
    resultsEl.innerHTML = html;
    resultsEl.classList.remove("hidden");
    resultsEl.querySelectorAll(".hist-result").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var hit = hits[Number(btn.getAttribute("data-idx"))];
        if (!hit) return;
        goToDate(hit.jumpDate || hit.lastDate || hit.firstDate);
      });
    });
  }

  function goToDate(date) {
    var p = date.split("-").map(Number);
    view.year = p[0];
    view.month = p[1] - 1;
    view.selected = date;
    if (resultsEl) {
      resultsEl.classList.add("hidden");
      resultsEl.innerHTML = "";
    }
    if (searchEl) searchEl.value = "";
    render();
  }

  /* ---------------------------------------------------------- export/import */

  function exportHistory() {
    var data = store.buildExport();
    if (!data) {
      toast(SAVE_ERROR);
      return;
    }
    try {
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "productivity-history-" + TODAY + ".json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 2000);
      toast("History exported");
    } catch (e) {
      toast(SAVE_ERROR);
    }
  }

  function importPreviewBody(preview) {
    var lines = [];
    lines.push(
      "<p class=\"modal-text\">" + preview.newDays.length + " new day" +
      (preview.newDays.length === 1 ? "" : "s") + ", " + preview.newTasks + " new task" +
      (preview.newTasks === 1 ? "" : "s") + ", " + preview.newSubtasks + " new subtask" +
      (preview.newSubtasks === 1 ? "" : "s") + " will be added.</p>"
    );
    if (preview.skippedTasks) {
      lines.push(
        "<p class=\"modal-text\">" + preview.skippedTasks + " existing task" +
        (preview.skippedTasks === 1 ? "" : "s") + " kept as they are (duplicate ids).</p>"
      );
    }
    var dates = preview.newDays.slice(0, 8).join(", ");
    if (dates) {
      lines.push("<p class=\"modal-text\">New dates: " + esc(dates) +
        (preview.newDays.length > 8 ? " …" : "") + "</p>");
    }
    if (preview.existingDays.length) {
      var add = preview.existingDays.slice(0, 8).map(function (d) {
        return d.date + " (+" + d.addedTasks + ")";
      }).join(", ");
      lines.push("<p class=\"modal-text\">Added to existing dates: " + esc(add) +
        (preview.existingDays.length > 8 ? " …" : "") + "</p>");
    }
    lines.push('<p class="modal-text">Your local history is never overwritten.</p>');
    return lines.join("");
  }

  function handleImportFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onerror = function () {
      openModal({
        title: "Import History",
        body: '<p class="modal-text">The file could not be read. Nothing was changed.</p>',
        confirmLabel: "Close",
        confirmClass: "btn-neutral",
        hideCancel: true,
      });
    };
    reader.onload = function () {
      var parsed;
      try {
        parsed = JSON.parse(String(reader.result));
      } catch (e) {
        openModal({
          title: "Import History",
          body: '<p class="modal-text">That file is not valid JSON. Nothing was changed.</p>',
          confirmLabel: "Close",
          confirmClass: "btn-neutral",
          hideCancel: true,
        });
        return;
      }

      var preview = store.previewImport(parsed);
      if (!preview.ok) {
        var problems = preview.errors.slice(0, 8).map(function (e) {
          return "<li>" + esc(e) + "</li>";
        }).join("");
        openModal({
          title: "Import History",
          body:
            '<p class="modal-text">This file failed validation. Nothing was changed.</p>' +
            '<ul class="hist-modal-list">' + problems + "</ul>",
          confirmLabel: "Close",
          confirmClass: "btn-neutral",
          hideCancel: true,
        });
        return;
      }

      openModal({
        title: "Import History",
        body: importPreviewBody(preview),
        confirmLabel: "Import",
        confirmClass: "btn-neutral",
        onConfirm: function () {
          var result = store.mergeImport(parsed);
          if (!result.ok) {
            toast(SAVE_ERROR);
            render();
            return;
          }
          finish(store.load(), "History imported");
        },
      });
    };
    reader.readAsText(file);
  }

  /* ------------------------------------------------------------ interaction */

  if (gridEl) {
    gridEl.addEventListener("click", function (e) {
      var cell = e.target.closest ? e.target.closest(".hist-cell") : null;
      if (!cell) return;
      var iso = cell.getAttribute("data-date");
      if (!iso) return;
      var p = iso.split("-").map(Number);
      view.selected = iso;
      view.year = p[0];
      view.month = p[1] - 1;
      render();
    });

    gridEl.addEventListener("keydown", function (e) {
      var deltas = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      var delta = deltas[e.key];
      if (delta == null) return;
      e.preventDefault();
      var p = view.selected.split("-").map(Number);
      var next = addDays(new Date(p[0], p[1] - 1, p[2]), delta);
      goToDate(isoOf(next));
      var cell = gridEl.querySelector('.hist-cell[data-date="' + isoOf(next) + '"]');
      if (cell) cell.focus();
    });
  }

  if (monthSel) {
    monthSel.addEventListener("change", function () {
      view.month = Number(monthSel.value);
      render();
    });
  }
  if (yearSel) {
    yearSel.addEventListener("change", function () {
      view.year = Number(yearSel.value);
      render();
    });
  }

  if (searchEl) {
    searchEl.addEventListener("input", function () {
      renderResults(searchEl.value);
    });
    searchEl.addEventListener("focus", function () {
      if (searchEl.value.trim()) renderResults(searchEl.value);
    });
  }
  document.addEventListener("click", function (e) {
    if (!resultsEl || resultsEl.classList.contains("hidden")) return;
    if (searchEl && (e.target === searchEl || searchEl.contains(e.target))) return;
    if (resultsEl.contains(e.target)) return;
    resultsEl.classList.add("hidden");
  });

  // clicking outside closes the day menu (it is re-created on every render,
  // so it is looked up live rather than captured)
  document.addEventListener("click", function (e) {
    var m = document.getElementById("hist-menu");
    if (!m || m.classList.contains("hidden")) return;
    var btn = document.getElementById("hist-menu-btn");
    if (m.contains(e.target) || (btn && btn.contains(e.target))) return;
    m.classList.add("hidden");
  });

  if (exportBtn) exportBtn.addEventListener("click", exportHistory);
  if (importBtn && fileEl) {
    importBtn.addEventListener("click", function () {
      fileEl.value = "";
      fileEl.click();
    });
    fileEl.addEventListener("change", function () {
      handleImportFile(fileEl.files && fileEl.files[0]);
    });
  }

  // keep the right-hand list in step with the widget panel / other windows
  window.addEventListener("storage", function (e) {
    if (!e.key || e.key !== store.KEY) return;
    if (!viewEl.classList.contains("hidden")) render();
  });

  // a day change while the app stays open
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState !== "visible") return;
    if (store.bootstrap && store.bootstrap()) {
      TODAY = store.todayString();
      render();
    }
  });

  /* --------------------------------------------------------------- expose */

  window.HistoryView = {
    render: function () {
      render();
    },
    goToDate: goToDate,
    currentDate: function () {
      return view.selected;
    },
    _debug: function () {
      return {
        view: { year: view.year, month: view.month, selected: view.selected },
        bounds: yearBounds(),
        yearSel: !!yearSel,
        yearOpts: yearSel ? yearSel.options.length : -1,
        monthOpts: monthSel ? monthSel.options.length : -1,
        today: TODAY,
      };
    },
  };

  /* ----------------------------------------------------------------- boot */

  // First enable / first load of a new day: record today's Dashboard tasks.
  if (typeof store.bootstrap === "function") store.bootstrap();
  render();
})();
