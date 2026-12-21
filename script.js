"use strict";

/* ============================================================
 * 待办事项 Dashboard
 *
 * 业务逻辑保持不变（数据模型 / 本地存储 / 跨天重置 / 删除确认 / 计数），
 * 仅调整了 UI 渲染与交互：拆分未完成与已完成区、轻量添加入口、
 * 可折叠已完成区、Dashboard 概览 Widget。
 *
 * 任务结构: { id, text, completed, createdAt, type, date? }
 * ============================================================ */

const STORAGE_KEYS = {
  ongoing: "todo.ongoing",
  daily: "todo.daily",
  today: "todo.today",
  lastDate: "todo.lastDate",
};

const TYPES = ["ongoing", "daily", "today"];

// 旧版本（单列表）的存储键，用于数据迁移
const LEGACY_KEY = "todo-app-tasks";

// ===== 数据加载 =====
const data = { ongoing: [], daily: [], today: [] };

function loadType(type) {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS[type]);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((t) => t && typeof t.text === "string" && t.text.trim() !== "")
      .map((t) => ({
        id: typeof t.id === "string" ? t.id : genId(),
        text: t.text.trim(),
        completed: Boolean(t.completed),
        createdAt: Number(t.createdAt) || Date.now(),
        type,
        date: typeof t.date === "string" ? t.date : undefined,
        subtasks: normalizeSubtasks(t.subtasks),
      }));
  } catch (e) {
    console.warn(`Failed to load ${type}; list reset`, e);
    return [];
  }
}

/**
 * Subtasks live inside their parent task. Older saved tasks have no
 * `subtasks` field at all, so anything missing/invalid becomes [].
 */
function normalizeSubtasks(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((s) => s && typeof s.text === "string" && s.text.trim() !== "")
    .map((s) => ({
      id: typeof s.id === "string" ? s.id : genId(),
      text: s.text.trim(),
    }));
}

function saveType(type) {
  try {
    localStorage.setItem(STORAGE_KEYS[type], JSON.stringify(data[type]));
    return true;
  } catch (e) {
    console.warn(`Failed to save ${type}`, e);
    return false; // callers that must roll back check this
  }
}

/* ==========================================================================
 * History integration (additive, no behaviour change)
 *
 * One funnel so the History store can observe every task mutation from either
 * window. When History is not loaded — or on a page that never includes it —
 * every call is a silent no-op, so the Dashboard behaves exactly as before.
 * ========================================================================== */
function historyHook(name) {
  const store = typeof window !== "undefined" ? window.HistoryStore : null;
  const hooks = store && store.Hooks;
  if (!hooks || typeof hooks[name] !== "function") return;
  try {
    hooks[name].apply(null, Array.prototype.slice.call(arguments, 1));
  } catch (e) {
    console.warn(`[history] hook "${name}" failed`, e);
  }
}

// 从旧版本迁移任务到「近期任务」
function migrateLegacy() {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return;
    const migrated = arr
      .filter((t) => t && typeof t.text === "string" && t.text.trim() !== "")
      .map((t) => ({
        id: genId(),
        text: t.text.trim(),
        completed: Boolean(t.completed),
        createdAt: Date.now(),
        type: "ongoing",
      }));
    if (migrated.length > 0) {
      data.ongoing = data.ongoing.concat(migrated);
      saveType("ongoing");
    }
    localStorage.removeItem(LEGACY_KEY);
  } catch (e) {
    /* 旧数据损坏时直接忽略，不影响新功能 */
  }
}

// ===== 日期工具 =====
function pad(n) {
  return String(n).padStart(2, "0");
}

function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 检查是否进入新的一天；若是则执行跨天处理。
 * 返回 true 表示发生了跨天重置。
 */
function checkNewDay() {
  const today = todayString();
  const last = localStorage.getItem(STORAGE_KEYS.lastDate);
  if (last === today) return false;

  const firstVisit = last === null;
  if (!firstVisit) {
    // 1. 近期任务：不做任何改变，保留任务与完成状态
    // 2. 每日任务：保留任务，统一重置为未完成
    data.daily.forEach((t) => {
      t.completed = false;
    });
    // 3. 今日任务：昨天已完成的消失，未完成的延续到今天
    data.today = data.today.filter((t) => !t.completed);
    data.today.forEach((t) => {
      t.date = today;
    });
    TYPES.forEach(saveType);
    // History step 4: initialise the new day from the Dashboard's post-rollover
    // state. Yesterday's record is already stored and is never rewritten here.
    historyHook("onDayRollover", last, today);
  }

  try {
    localStorage.setItem(STORAGE_KEYS.lastDate, today);
  } catch (e) {
    console.warn("Failed to save last visit date", e);
  }
  return !firstVisit;
}

// ===== 渲染 =====
function renderAll() {
  TYPES.forEach(renderSection);
}

function renderSection(type) {
  if (type === "ongoing") {
    renderGoals();
    return;
  }
  if (type === "daily") {
    renderDaily();
    return;
  }
  const listEl = document.querySelector(`[data-list="${type}"]`);
  const completedListEl = document.querySelector(`[data-completed-list="${type}"]`);
  const completedBlock = document.querySelector(`[data-completed-block="${type}"]`);
  const emptyEl = document.querySelector(`[data-empty="${type}"]`);

  const tasks = data[type].slice().sort((a, b) => a.createdAt - b.createdAt);
  const pending = tasks.filter((t) => !t.completed);
  const completed = tasks.filter((t) => t.completed);

  listEl.innerHTML = "";
  pending.forEach((task) => {
    listEl.appendChild(createItem(type, task));
    appendSubtasks(listEl, type, task);
  });
  applySeparators(listEl);

  completedListEl.innerHTML = "";
  completed.forEach((task) => {
    completedListEl.appendChild(createItem(type, task));
    appendSubtasks(completedListEl, type, task);
  });
  applySeparators(completedListEl);

  emptyEl.classList.toggle("hidden", tasks.length > 0);
  completedBlock.classList.toggle("hidden", completed.length === 0);

  updateStats(type);
  updateWidgets();
}

// Goals（近期任务）以编号清单形式渲染，不显示 checkbox
function renderGoals() {
  const listEl = document.querySelector('[data-list="ongoing"]');
  const emptyEl = document.querySelector('[data-empty="ongoing"]');
  const tasks = data.ongoing.slice().sort((a, b) => a.createdAt - b.createdAt);

  listEl.innerHTML = "";
  tasks.forEach((task, i) => {
    listEl.appendChild(createGoalItem(task, i + 1));
    appendSubtasks(listEl, "ongoing", task);
  });
  applySeparators(listEl);

  emptyEl.classList.toggle("hidden", tasks.length > 0);
  updateStats("ongoing");
  updateWidgets();
}

// This Month（原 Daily）以圆形 checkbox 列表形式渲染
function renderDaily() {
  const listEl = document.querySelector('[data-list="daily"]');
  const emptyEl = document.querySelector('[data-empty="daily"]');
  const tasks = data.daily.slice().sort((a, b) => a.createdAt - b.createdAt);

  listEl.innerHTML = "";
  tasks.forEach((task) => {
    listEl.appendChild(createDailyItem(task));
    appendSubtasks(listEl, "daily", task);
  });
  applySeparators(listEl);

  emptyEl.classList.toggle("hidden", tasks.length > 0);

  // 左侧信息区：icon 与「9 + This Month」文字组之间的动态间距
  // gap = baseGap(20) + (n-1) * 行高(38) * 0.2；n 至少为 1，保证初始有明显留白
  const n = Math.max(1, tasks.length);
  const gap = 20 + (n - 1) * 38 * 0.2;
  const iconEl = document.querySelector(".month-info .tm-icon");
  if (iconEl) iconEl.style.marginBottom = gap + "px";

  updateStats("daily");
  updateWidgets();
}

function createDailyItem(task) {
  const li = document.createElement("li");
  li.className = "tm-item" + (task.completed ? " done" : "");
  li.dataset.id = task.id;

  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "tm-check";
  check.checked = task.completed;
  check.setAttribute("aria-label", "Mark task as complete");
  check.addEventListener("change", () => {
    task.completed = check.checked;
    li.classList.toggle("done", task.completed);
    subtaskRowsAfter(li).forEach((el) => el.classList.toggle("hidden", task.completed));
    saveType("daily");
    historyHook("onTaskChanged", "daily", task);
    updateStats("daily");
    updateWidgets();
  });

  const text = document.createElement("span");
  text.className = "tm-text";
  text.textContent = task.text;
  attachInlineRename(
    text,
    () => task.text,
    (next) => commitTaskRename("daily", task, next)
  );

  const delBtn = createDeleteButton("daily", task);

  li.append(check, text);
  if (!task.completed) li.appendChild(createAddSubtaskButton("daily", task, li));
  li.appendChild(delBtn);
  return li;
}

function updateStats(type) {
  const tasks = data[type];
  const completed = tasks.filter((t) => t.completed).length;
  const pendingEl = document.querySelector(`[data-pending="${type}"]`);
  const completedEl = document.querySelector(`[data-completed="${type}"]`);
  if (pendingEl) pendingEl.textContent = tasks.length - completed;
  if (completedEl) completedEl.textContent = completed;
}

// 概览 Widget：全部 / 待完成 / 已完成 / 进度
function updateWidgets() {
  const all = data.ongoing.concat(data.daily, data.today);
  const total = all.length;
  const completed = all.filter((t) => t.completed).length;
  const left = total - completed;
  const pct = total ? Math.round((completed / total) * 100) : 0;

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setText("stat-total", total);
  setText("stat-left", left);
  setText("stat-completed", completed);
  setText("progress-pct", pct + "%");
  setText("progress-label", `Today's progress ${pct}% · ${completed}/${total} done`);

  const bar = document.getElementById("progress-bar");
  if (bar) bar.style.width = pct + "%";
}

function createItem(type, task) {
  const li = document.createElement("li");
  li.className = "todo-item" + (task.completed ? " completed" : "");
  li.dataset.id = task.id;

  // 复选框
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "todo-checkbox";
  checkbox.checked = task.completed;
  checkbox.setAttribute("aria-label", "Mark task as complete");
  checkbox.addEventListener("change", () => {
    task.completed = checkbox.checked;
    li.classList.toggle("completed", task.completed);
    // a completed parent does not show its subtasks (they come back if unchecked)
    subtaskRowsAfter(li).forEach((el) => el.classList.toggle("hidden", task.completed));
    saveType(type);
    historyHook("onTaskChanged", type, task);
    updateStats(type);
    updateWidgets();
  });

  // 文本
  const span = document.createElement("span");
  span.className = "todo-text";
  span.textContent = task.text;
  attachInlineRename(
    span,
    () => task.text,
    (next) => commitTaskRename(type, task, next)
  );

  // 删除按钮（垃圾桶图标，hover 显示，点击二次确认）
  const delBtn = createDeleteButton(type, task);

  li.append(checkbox, span);
  if (!task.completed) li.appendChild(createAddSubtaskButton(type, task, li));
  li.appendChild(delBtn);
  return li;
}

// 通用删除按钮
function createDeleteButton(type, task) {
  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn-delete";
  delBtn.setAttribute("aria-label", "Delete task");
  delBtn.innerHTML = TRASH_SVG;
  delBtn.addEventListener("click", () => requestDelete(type, task));
  return delBtn;
}

// 编号 Goal 条目（不显示 checkbox，hover 才显示删除）
function createGoalItem(task, index) {
  const li = document.createElement("li");
  li.className = "goal-item" + (task.completed ? " done" : "");
  li.dataset.id = task.id;

  const num = document.createElement("span");
  num.className = "goal-num";
  num.textContent = `${index}.`;

  const text = document.createElement("span");
  text.className = "goal-text";
  text.textContent = task.text;
  attachInlineRename(
    text,
    () => task.text,
    (next) => commitTaskRename("ongoing", task, next)
  );

  const delBtn = createDeleteButton("ongoing", task);

  li.append(num, text);
  if (!task.completed) li.appendChild(createAddSubtaskButton("ongoing", task, li));
  li.appendChild(delBtn);
  return li;
}

/* ==========================================================================
 * Subtasks
 * A subtask belongs to its parent task ({ id, text }) and is NOT a top-level
 * task. "Completing" a subtask means complete-and-remove: it disappears
 * immediately with no strikethrough and never enters the Completed list.
 * ========================================================================== */

const TASK_ITEM_CLASSES = ["todo-item", "tm-item", "goal-item"];
const TRASH_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>' +
  '<path d="M10 11v6M14 11v6"/></svg>';

/** Re-opened after an Enter so several subtasks can be typed in a row. */
let pendingAdderTaskId = null;

function isTaskItem(el) {
  return !!el && TASK_ITEM_CLASSES.some((c) => el.classList.contains(c));
}

/** The subtask rows (+ the adder) that belong to a task row. */
function subtaskRowsAfter(li) {
  const out = [];
  let n = li.nextElementSibling;
  while (n && !isTaskItem(n)) {
    out.push(n);
    n = n.nextElementSibling;
  }
  return out;
}

/** Dashed separators only between real tasks (subtask rows are siblings). */
function applySeparators(listEl) {
  if (!listEl) return;
  const items = Array.prototype.slice.call(listEl.children).filter(isTaskItem);
  items.forEach((el, i) => el.classList.toggle("has-next", i < items.length - 1));
}

/** Small "+" button next to the delete button (hover reveals it). */
function createAddSubtaskButton(type, task, parentLi) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-add-sub";
  btn.setAttribute("aria-label", "Add subtask");
  btn.title = "Add subtask";
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';

  btn.addEventListener("click", () => {
    const adder = subtaskRowsAfter(parentLi).find((el) => el.classList.contains("subtask-add"));
    if (!adder) return;
    adder.classList.remove("hidden");
    const input = adder.querySelector(".subtask-input");
    if (input) input.focus();
  });

  return btn;
}

/** One subtask row: small checkbox, text, quiet delete (no confirmation). */
function createSubtaskItem(type, task, sub) {
  const li = document.createElement("li");
  li.className = "subtask-item";
  li.dataset.subtaskId = sub.id;

  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "subtask-check";
  check.setAttribute("aria-label", "Complete subtask");
  check.addEventListener("change", () => {
    // History FIRST: the completion time and the complete record are safely
    // persisted before the subtask disappears from the Dashboard.
    historyHook("onSubtaskCompleted", type, task, sub);
    // complete AND remove — no strikethrough, no Completed entry
    task.subtasks = (task.subtasks || []).filter((s) => s.id !== sub.id);
    saveType(type);
    renderSection(type);
  });

  const text = document.createElement("span");
  text.className = "subtask-text";
  text.textContent = sub.text;
  attachInlineRename(
    text,
    () => sub.text,
    (next) => commitSubtaskRename(type, task, sub, next)
  );

  const del = document.createElement("button");
  del.type = "button";
  del.className = "btn-delete subtask-delete";
  del.setAttribute("aria-label", "Delete subtask");
  del.innerHTML = TRASH_SVG;
  del.addEventListener("click", () => {
    // delete immediately, no confirmation
    task.subtasks = (task.subtasks || []).filter((s) => s.id !== sub.id);
    saveType(type);
    // a manual delete removes the history record too (no "Deleted" marker)
    historyHook("onSubtaskDeleted", type, task, sub);
    renderSection(type);
  });

  li.append(check, text, del);
  return li;
}

/** Hidden inline input for adding a subtask (Enter saves, Esc cancels). */
function createSubtaskAdder(type, task) {
  const li = document.createElement("li");
  li.className = "subtask-add hidden";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "subtask-input";
  input.maxLength = 200;
  input.placeholder = "Subtask…";
  input.autocomplete = "off";

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return; // empty content creates nothing
      if (!Array.isArray(task.subtasks)) task.subtasks = [];
      task.subtasks.push({ id: genId(), text });
      saveType(type);
      historyHook("onSubtaskAdded", type, task, task.subtasks[task.subtasks.length - 1]);
      pendingAdderTaskId = task.id; // keep the field open for quick entry
      renderSection(type);
    } else if (e.key === "Escape") {
      e.preventDefault();
      input.value = "";
      li.classList.add("hidden");
    }
  });

  input.addEventListener("blur", () => {
    if (!input.value.trim()) li.classList.add("hidden");
  });

  li.appendChild(input);
  return li;
}

/**
 * Append a task's subtask rows (and its adder) right after the task row.
 * A completed parent keeps its subtasks in the data but does not show them.
 */
function appendSubtasks(listEl, type, task) {
  const subs = Array.isArray(task.subtasks) ? task.subtasks : [];
  const show = !task.completed;

  subs.forEach((sub) => {
    const li = createSubtaskItem(type, task, sub);
    if (!show) li.classList.add("hidden");
    listEl.appendChild(li);
  });

  const adder = createSubtaskAdder(type, task);
  if (!show) adder.classList.add("hidden");
  listEl.appendChild(adder);

  if (pendingAdderTaskId === task.id) {
    pendingAdderTaskId = null;
    adder.classList.remove("hidden");
    const input = adder.querySelector(".subtask-input");
    if (input) input.focus();
  }
}

/* ==========================================================================
 * Inline rename — click a task name to edit it in place.
 *
 * The text element is swapped for an <input> that KEEPS the original element's
 * class, so font, size, colour, position, indent, flex sizing and the dashed
 * separator are all unchanged. Enter saves, Esc restores, clicking away
 * discards. Blank names are never saved.
 * ========================================================================== */

const RENAME_SAVE_ERROR = "Couldn't save changes. Please try again.";

/**
 * Character offset of a click inside a text node, measured from the rendered
 * glyphs — so the caret lands where the user clicked for any font or zoom.
 */
function caretOffsetFromPoint(textNode, clientX) {
  const len = textNode ? textNode.length : 0;
  if (!len) return 0;
  try {
    const range = document.createRange();
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      range.setStart(textNode, mid);
      range.setEnd(textNode, mid + 1);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 || rect.left + rect.width / 2 < clientX) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  } catch (e) {
    return len;
  }
}

/**
 * Swap the text element for an input, in place.
 * `commit(next)` must return true only when the value was persisted; on false the
 * original name is restored (and commit itself shows the toast).
 */
function beginInlineRename(textEl, originalText, clientX, commit) {
  if (!textEl || !textEl.parentNode || textEl.dataset.editing === "1") return;

  const caret = caretOffsetFromPoint(textEl.firstChild, clientX);

  // An <input> does not inherit line-height (the UA sets `normal`), and each text
  // class has its own value, so copy the element's resolved line-height across.
  // Everything else (font, size, weight, colour, indent) already comes from the
  // class the input keeps.
  let lineHeight = "";
  try {
    lineHeight = window.getComputedStyle(textEl).lineHeight;
  } catch (e) {
    lineHeight = "";
  }

  const input = document.createElement("input");
  input.type = "text";
  // keep the original class so every existing rule still applies
  input.className = textEl.className + " task-edit-input";
  input.value = originalText;
  input.maxLength = 200;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Rename task");
  if (lineHeight && lineHeight !== "normal") input.style.lineHeight = lineHeight;
  textEl.dataset.editing = "1";

  let done = false;
  function finish(save) {
    if (done) return;
    done = true;

    let text = originalText;
    if (save) {
      const next = input.value.trim(); // blank / whitespace-only is never saved
      if (next && next !== originalText && commit(next) === true) text = next;
    }

    textEl.textContent = text;
    delete textEl.dataset.editing;
    if (input.parentNode) input.parentNode.replaceChild(textEl, input);
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  });
  // clicking anywhere else abandons the edit — drafts are never saved
  input.addEventListener("blur", () => finish(false));
  // a click inside the field is not a task click / panel drag
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("pointerdown", (e) => e.stopPropagation());

  textEl.parentNode.replaceChild(input, textEl);
  input.focus();
  try {
    input.setSelectionRange(caret, caret); // caret at the click position
  } catch (e) {
    /* ignore */
  }
}

/** Make a task/subtask name click-to-edit. */
function attachInlineRename(textEl, getText, commit) {
  textEl.classList.add("is-renameable");
  textEl.title = "Click to rename";
  textEl.addEventListener("click", (e) => {
    if (e.button !== 0) return;
    beginInlineRename(textEl, getText(), e.clientX, commit);
  });
}

/** Persist a task rename; rolls the name back when the save fails. */
function commitTaskRename(type, task, next) {
  const before = task.text;
  task.text = next; // id, createdAt, completed, completedAt and subtasks untouched
  if (saveType(type) !== true) {
    task.text = before; // "保存失败时恢复原名称"
    showToast(RENAME_SAVE_ERROR);
    return false;
  }
  // today's History follows the rename; past days are never rewritten
  historyHook("onTaskChanged", type, task);
  return true;
}

/** Persist a subtask rename; rolls the name back when the save fails. */
function commitSubtaskRename(type, task, sub, next) {
  const before = sub.text;
  sub.text = next;
  if (saveType(type) !== true) {
    sub.text = before;
    showToast(RENAME_SAVE_ERROR);
    return false;
  }
  historyHook("onSubtaskChanged", type, task, sub);
  return true;
}

// ===== 添加任务 =====
function genId() {  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function addTask(type, text) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const created = {
    id: genId(),
    text: trimmed,
    completed: false, // 新任务默认未完成
    createdAt: Date.now(),
    type,
    date: todayString(),
    subtasks: [],
  };
  data[type].push(created);
  saveType(type);
  historyHook("onTaskAdded", type, created);
  renderSection(type);
  return created;
}

// ===== 轻量添加入口（+ Add task → 展开输入框） =====
document.querySelectorAll(".add-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const container = btn.closest(".add-task");
    btn.classList.add("hidden");
    const form = container.querySelector(".add-form");
    form.classList.remove("hidden");
    form.querySelector(".todo-input").focus();
  });
});

document.querySelectorAll(".add-form").forEach((form) => {
  // Enter 提交
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const type = form.dataset.type;
    const inputEl = form.querySelector(".todo-input");
    addTask(type, inputEl.value);
    inputEl.value = "";
    inputEl.focus();
  });
  // Esc 取消，收起输入框
  form.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      form.classList.add("hidden");
      const container = form.closest(".add-task");
      container.querySelector(".add-btn").classList.remove("hidden");
    }
  });
});

// ===== 已完成区折叠 =====
document.querySelectorAll(".completed-toggle").forEach((btn) => {
  btn.addEventListener("click", () => {
    const type = btn.dataset.toggle;
    const list = document.querySelector(`[data-completed-list="${type}"]`);
    const expanded = btn.getAttribute("aria-expanded") === "true";
    const next = !expanded;
    btn.setAttribute("aria-expanded", String(next));
    list.classList.toggle("hidden", !next);
  });
});

// ===== 删除确认弹窗 =====
const overlay = document.getElementById("modal-overlay");
const modalTaskText = document.getElementById("modal-task-text");
const modalConfirm = document.getElementById("modal-confirm");
const modalCancel = document.getElementById("modal-cancel");

let pendingDelete = null; // { type, id }

function requestDelete(type, task) {
  pendingDelete = { type, id: task.id };
  modalTaskText.textContent = task.text;
  overlay.classList.remove("hidden");
  overlay.setAttribute("aria-hidden", "false");
  modalConfirm.focus();
}

function closeModal() {
  overlay.classList.add("hidden");
  overlay.setAttribute("aria-hidden", "true");
  pendingDelete = null;
}

function confirmDelete() {
  if (pendingDelete) {
    data[pendingDelete.type] = data[pendingDelete.type].filter(
      (t) => t.id !== pendingDelete.id
    );
    saveType(pendingDelete.type);
    // History drops the corresponding record for today as well
    historyHook("onTaskDeleted", pendingDelete.type, pendingDelete.id);
    renderSection(pendingDelete.type);
  }
  closeModal();
}

modalConfirm.addEventListener("click", confirmDelete);
modalCancel.addEventListener("click", closeModal);
overlay.addEventListener("click", (e) => {
  if (e.target === overlay) closeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !overlay.classList.contains("hidden")) closeModal();
});

// ===== 提示气泡 =====
const toastEl = document.getElementById("toast");
let toastTimer = null;

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  // 触发重排以重新播放过渡动画
  void toastEl.offsetWidth;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("show");
  }, 2800);
}

// ===== 跨天检测入口 =====
function refresh() {
  if (checkNewDay()) {
    renderAll();
    showToast("New day: daily tasks reset");
  }
}

// 页面打开 / 刷新 / 重新获得焦点 / 页面重新可见时检测
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refresh();
});
window.addEventListener("focus", refresh);

// 页面长时间保持打开跨过午夜时，每分钟兜底检测一次
setInterval(() => {
  if (document.visibilityState === "visible") refresh();
}, 60 * 1000);

// ===== 初始化 =====
TYPES.forEach((type) => {
  data[type] = loadType(type);
});
migrateLegacy();
refresh(); // 首次进入：写入/校正最后访问日期
renderAll();

// 日期 Widget
const weekEn = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthEn = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const now = new Date();
const dayNumEl = document.getElementById("widget-daynum");
if (dayNumEl) dayNumEl.textContent = now.getDate();
const dateInfoEl = document.getElementById("widget-date-info");
if (dateInfoEl) {
  dateInfoEl.textContent =
    `${weekEn[now.getDay()]}, ${monthEn[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
}
// This Month（原 Daily）：当前月份数字（1-12，动态）
const monthNumEl = document.getElementById("tm-monthnum");
if (monthNumEl) monthNumEl.textContent = now.getMonth() + 1;

// ==========================================================================
// Widget Dashboard：拖拽排序 + 删除 / 隐藏 + 恢复 + 自动布局
// ==========================================================================
const WIDGET_IDS = ["today", "date", "stats", "goals", "daily"];
const WIDGET_LABELS = { today: "Today", date: "Date", stats: "Overview", goals: "Goals", daily: "Daily" };
const WIDGET_ORDER_KEY = "todo.widgetOrder";
const WIDGET_HIDDEN_KEY = "todo.hiddenWidgets";

function loadArr(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return Array.isArray(v) ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

let widgetOrder = loadArr(WIDGET_ORDER_KEY, WIDGET_IDS.slice());
let hiddenWidgets = loadArr(WIDGET_HIDDEN_KEY, []);

// ---- Desktop Widget Mode only: independent two-column masonry layout ----
const WIDGET_MODE = !!(
  document.documentElement &&
  document.documentElement.classList &&
  document.documentElement.classList.contains("widget-mode")
);
const WIDGET_COLUMNS_KEY = "todo.widgetColumns";
const WIDGET_COLUMNS_DEFAULT = {
  left: ["today", "daily"], // Today, This Month
  right: ["date", "goals", "stats"], // Date, Goals 🍃, Overview
};

function loadWidgetColumns() {
  let cols = null;
  try {
    const raw = JSON.parse(localStorage.getItem(WIDGET_COLUMNS_KEY));
    if (raw && Array.isArray(raw.left) && Array.isArray(raw.right)) cols = raw;
  } catch (e) {
    /* ignore */
  }
  if (!cols) {
    cols = {
      left: WIDGET_COLUMNS_DEFAULT.left.slice(),
      right: WIDGET_COLUMNS_DEFAULT.right.slice(),
    };
  }
  // normalize: every widget exactly once, unknown ids dropped
  const seen = [];
  const clean = { left: [], right: [] };
  ["left", "right"].forEach((side) => {
    cols[side].forEach((id) => {
      if (WIDGET_IDS.indexOf(id) !== -1 && seen.indexOf(id) === -1) {
        seen.push(id);
        clean[side].push(id);
      }
    });
  });
  WIDGET_IDS.forEach((id) => {
    if (seen.indexOf(id) === -1) {
      seen.push(id);
      clean.right.push(id);
    }
  });
  return clean;
}

let widgetColumns = loadWidgetColumns();
let panelLeftCol = null;
let panelRightCol = null;

function saveWidgetColumns() {
  try {
    localStorage.setItem(WIDGET_COLUMNS_KEY, JSON.stringify(widgetColumns));
  } catch (e) {
    console.warn("Failed to save widget columns", e);
  }
}

function ensurePanelColumns() {
  if (!dashboard) return;
  panelLeftCol = dashboard.querySelector(".panel-col--left");
  panelRightCol = dashboard.querySelector(".panel-col--right");
  if (!panelLeftCol) {
    panelLeftCol = document.createElement("div");
    panelLeftCol.className = "panel-col panel-col--left";
    dashboard.appendChild(panelLeftCol);
  }
  if (!panelRightCol) {
    panelRightCol = document.createElement("div");
    panelRightCol.className = "panel-col panel-col--right";
    dashboard.appendChild(panelRightCol);
  }
}

function syncPanelColumn(side) {
  const col = side === "left" ? panelLeftCol : panelRightCol;
  if (!col) return;
  const desired = widgetColumns[side].map(widgetEl).filter(Boolean);
  const current = Array.prototype.slice
    .call(col.children)
    .filter((el) => el.hasAttribute && el.hasAttribute("data-widget"));
  const same = current.length === desired.length && current.every((el, i) => el === desired[i]);
  if (same) return; // idempotent: avoid pointless DOM churn
  desired.forEach((el) => col.appendChild(el));
}

function applyPanelMasonry() {
  ensurePanelColumns();
  syncPanelColumn("left");
  syncPanelColumn("right");
}

function readPanelColumnsFromDom() {
  const collect = (col) =>
    col
      ? Array.prototype.slice
          .call(col.children)
          .filter((el) => el.hasAttribute && el.hasAttribute("data-widget"))
          .map((el) => el.getAttribute("data-widget"))
      : [];
  return { left: collect(panelLeftCol), right: collect(panelRightCol) };
}

function widgetEl(id) {
  return document.querySelector(`[data-widget="${id}"]`);
}

const dashboard = document.querySelector(".dashboard");

function applyWidgetLayout() {
  if (!dashboard) return;
  WIDGET_IDS.forEach((id) => {
    const el = widgetEl(id);
    if (el) el.classList.toggle("hidden", hiddenWidgets.includes(id));
  });

  // Desktop Widget Mode: two independent columns (masonry), never a shared grid.
  if (WIDGET_MODE) {
    applyPanelMasonry();
    return;
  }

  // 可见 Widget 按当前顺序排前，隐藏的置于末尾（display:none，不参与网格）
  const order = widgetOrder.filter((id) => !hiddenWidgets.includes(id));
  WIDGET_IDS.forEach((id) => {
    if (!order.includes(id) && !hiddenWidgets.includes(id)) order.push(id);
  });
  order.concat(hiddenWidgets).forEach((id) => {
    const el = widgetEl(id);
    if (el) dashboard.appendChild(el);
  });
}

function saveWidgetState() {
  if (!dashboard) return;

  // Desktop Widget Mode keeps its own two-column arrangement; it must not
  // rewrite the web Dashboard's flat widgetOrder.
  if (WIDGET_MODE) {
    widgetColumns = readPanelColumnsFromDom();
    saveWidgetColumns();
    try {
      localStorage.setItem(WIDGET_HIDDEN_KEY, JSON.stringify(hiddenWidgets));
    } catch (e) {
      console.warn("Failed to save widget layout", e);
    }
    return;
  }

  const order = [];
  dashboard.querySelectorAll("[data-widget]").forEach((el) => {
    const id = el.getAttribute("data-widget");
    if (id && !hiddenWidgets.includes(id)) order.push(id);
  });
  widgetOrder = order;
  try {
    localStorage.setItem(WIDGET_ORDER_KEY, JSON.stringify(order));
    localStorage.setItem(WIDGET_HIDDEN_KEY, JSON.stringify(hiddenWidgets));
  } catch (e) {
    console.warn("Failed to save widget layout", e);
  }
}

function hideWidget(id) {
  if (!hiddenWidgets.includes(id)) hiddenWidgets.push(id);
  applyWidgetLayout();
  saveWidgetState();
  refreshWidgetsPanel();
  showToast(`${WIDGET_LABELS[id] || id} hidden`);
}

function showWidget(id) {
  hiddenWidgets = hiddenWidgets.filter((x) => x !== id);
  if (!widgetOrder.includes(id)) widgetOrder.push(id);
  applyWidgetLayout();
  saveWidgetState();
  refreshWidgetsPanel();
  showToast(`${WIDGET_LABELS[id] || id} restored`);
}

// 「···」菜单
function closeWidgetMenus() {
  document.querySelectorAll(".widget-menu").forEach((m) => m.classList.add("hidden"));
}
function resetMenu(menu) {
  const item = menu.querySelector(".menu-item");
  const confirmBox = menu.querySelector(".menu-confirm");
  if (item) item.classList.remove("hidden");
  if (confirmBox) confirmBox.classList.add("hidden");
}

document.querySelectorAll(".widget-menu-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = btn.closest(".card, .widget").querySelector(".widget-menu");
    if (!menu) return;
    const wasHidden = menu.classList.contains("hidden");
    closeWidgetMenus();
    if (wasHidden) {
      resetMenu(menu);
      menu.classList.remove("hidden");
    }
  });
});

document.querySelectorAll(".menu-item[data-menu-remove]").forEach((item) => {
  item.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = item.closest(".widget-menu");
    const confirmBox = menu.querySelector(".menu-confirm");
    if (confirmBox) {
      item.classList.add("hidden");
      confirmBox.classList.remove("hidden");
    }
  });
});

document.querySelectorAll(".widget-menu .menu-cancel").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = btn.closest(".widget-menu");
    if (menu) resetMenu(menu);
  });
});

document.querySelectorAll(".widget-menu .menu-ok").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const menu = btn.closest(".widget-menu");
    const id = menu.getAttribute("data-menu");
    if (id) hideWidget(id);
    closeWidgetMenus();
  });
});

// Edit Widgets 面板
const editWidgetsBtn = document.getElementById("edit-widgets-btn");
const widgetsPanel = document.getElementById("widgets-panel");
const hiddenList = document.getElementById("hidden-widgets-list");
const hiddenEmpty = document.getElementById("hidden-widgets-empty");

function refreshWidgetsPanel() {
  if (!hiddenList) return;
  hiddenList.innerHTML = "";
  if (!hiddenWidgets || hiddenWidgets.length === 0) {
    if (hiddenEmpty) hiddenEmpty.classList.remove("hidden");
    return;
  }
  if (hiddenEmpty) hiddenEmpty.classList.add("hidden");
  hiddenWidgets.forEach((id) => {
    const row = document.createElement("div");
    row.className = "hidden-widget-item";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = WIDGET_LABELS[id] || id;
    const add = document.createElement("button");
    add.type = "button";
    add.className = "add";
    add.textContent = "Restore";
    add.addEventListener("click", () => showWidget(id));
    row.append(name, add);
    hiddenList.appendChild(row);
  });
}

if (editWidgetsBtn) {
  editWidgetsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    refreshWidgetsPanel();
    if (widgetsPanel) widgetsPanel.classList.toggle("hidden");
  });
}

document.addEventListener("click", (e) => {
  const inMenu = e.target.closest(".widget-menu") || e.target.closest(".widget-menu-btn");
  const inPanel = e.target.closest("#edit-widgets-btn") || e.target.closest("#widgets-panel");
  if (!inMenu) closeWidgetMenus();
  if (!inPanel && widgetsPanel && !widgetsPanel.classList.contains("hidden")) {
    widgetsPanel.classList.add("hidden");
  }
});

// ===== 初始化 Widget 布局 & 拖拽排序 =====
applyWidgetLayout();
refreshWidgetsPanel();

if (window.Sortable && dashboard) {
  if (WIDGET_MODE) {
    // Desktop panel: one sortable per column, cards may move between columns.
    applyPanelMasonry();
    [panelLeftCol, panelRightCol].forEach((col) => {
      if (!col) return;
      Sortable.create(col, {
        animation: 180,
        handle: ".drag-handle",
        draggable: "[data-widget]:not(.hidden)",
        group: "productivity-panel",
        ghostClass: "widget-ghost",
        dragClass: "widget-drag",
        chosenClass: "widget-chosen",
        onEnd: () => {
          saveWidgetState();
          closeWidgetMenus();
        },
      });
    });
  } else {
    Sortable.create(dashboard, {
      animation: 180,
      handle: ".drag-handle",
      draggable: "[data-widget]:not(.hidden)",
      ghostClass: "widget-ghost",
      dragClass: "widget-drag",
      chosenClass: "widget-chosen",
      onEnd: () => {
        saveWidgetState();
        closeWidgetMenus();
      },
    });
  }
}

// ==========================================================================
// 跨窗口实时同步
// Electron 桌面 Panel 与 Dashboard 窗口共享同一个 localStorage；
// 其他窗口修改数据时（storage 事件）本窗口立即重新加载并重绘。
// 普通浏览器单窗口下该监听不会触发，行为与之前完全一致。
// ==========================================================================
window.addEventListener("storage", (e) => {
  if (!e.key || e.key.indexOf("todo") !== 0) return;
  TYPES.forEach((type) => {
    data[type] = loadType(type);
  });
  widgetOrder = loadArr(WIDGET_ORDER_KEY, WIDGET_IDS.slice());
  hiddenWidgets = loadArr(WIDGET_HIDDEN_KEY, []);
  if (WIDGET_MODE) widgetColumns = loadWidgetColumns();
  applyWidgetLayout();
  renderAll();
});

/* ==========================================================================
 * History bridge (additive)
 *
 * The History module needs to write through to *today's* Dashboard tasks so the
 * Dashboard and today's History stay in sync. Exposing these references is the
 * whole coupling surface — no existing function was changed for it.
 * ========================================================================== */
window.DashboardBridge = {
  data,
  saveType,
  renderSection,
  renderAll,
  addTask,
  genId,
  todayString,
  refresh,
  isWidgetMode: WIDGET_MODE,
};
