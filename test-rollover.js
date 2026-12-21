// 针对 script.js 跨天逻辑的冒烟测试（用 stub 模拟 DOM / localStorage）
"use strict";
const fs = require("fs");
const vm = require("vm");

// ---------- 最小 DOM stub ----------
class FakeEl {
  constructor() {
    this.children = [];
    this.dataset = {};
    this.listeners = {};
    this.style = {};
    this._html = "";
    this.classList = {
      _set: new Set(),
      toggle(c, force) {
        const has = this._set.has(c);
        const want = force === undefined ? !has : force;
        if (want) this._set.add(c);
        else this._set.delete(c);
        return want;
      },
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    };
  }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  appendChild(el) { this.children.push(el); return el; }
  append(...els) { this.children.push(...els); }
  querySelector() { return new FakeEl(); }
  focus() {}
  setAttribute() {}
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = v; this.children = []; }
  get offsetWidth() { return 100; }
}

// 共享的 localStorage 存储（跨 boot 保留，用于场景间播种）
const store = {};

function boot() {
  const byId = {};
  const documentStub = {
    getElementById(id) { return (byId[id] = byId[id] || new FakeEl()); },
    querySelector() { return new FakeEl(); },
    querySelectorAll() { return [new FakeEl()]; },
    createElement() { return new FakeEl(); },
    addEventListener() {},
    visibilityState: "visible",
  };
  const localStorageStub = {
    getItem(k) { return k in store ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  const context = {
    document: documentStub,
    localStorage: localStorageStub,
    window: { addEventListener() {} },
    console,
    setInterval: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date, Math, JSON, String, Number, Boolean,
  };
  vm.createContext(context);
  vm.runInContext(code, context); // 触发脚本内的初始化 refresh()
  return context;
}

const code = fs.readFileSync("script.js", "utf8");

const today = (() => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
})();
const yesterday = "2000-01-01"; // 模拟“昨天”

const tasks = (k) => JSON.parse(store[k]);
let failed = 0;
function assert(cond, msg) {
  if (cond) console.log("  ✓", msg);
  else { console.error("  ✗ FAIL:", msg); failed++; }
}

console.log("== 场景：上次访问是昨天，今天首次打开 ==");
store["todo.daily"] = JSON.stringify([
  { id: "d1", text: "背单词", completed: true },
  { id: "d2", text: "运动", completed: false },
]);
store["todo.today"] = JSON.stringify([
  { id: "t1", text: "提交报告", completed: true },
  { id: "t2", text: "购物", completed: false },
]);
store["todo.ongoing"] = JSON.stringify([{ id: "o1", text: "完成项目", completed: true }]);
store["todo.lastDate"] = yesterday;

let ctx = boot();

const daily = tasks("todo.daily");
const todayTasks = tasks("todo.today");
const ongoing = tasks("todo.ongoing");
assert(daily.length === 2, "每日任务全部保留");
assert(daily.every((t) => t.completed === false), "每日任务全部重置为未完成");
assert(todayTasks.length === 1 && todayTasks[0].id === "t2", "昨日已完成特殊任务消失，未完成的延续");
assert(todayTasks[0].date === today, "延续的特殊任务日期更新为今天");
assert(ongoing.length === 1 && ongoing[0].completed === true, "持续任务及其完成状态保留");
assert(store["todo.lastDate"] === today, "最后访问日期已更新为今天");

console.log("== 场景：同一天再次刷新 ==");
assert(vm.runInContext("checkNewDay()", ctx) === false, "同一天不触发重置");

console.log("== 场景：又过了一天 ==");
store["todo.lastDate"] = yesterday;
assert(vm.runInContext("checkNewDay()", ctx) === true, "新的一天触发重置");
assert(JSON.parse(store["todo.today"]).every((t) => !t.completed), "重置后特殊任务均为未完成");
assert(JSON.parse(store["todo.daily"]).every((t) => !t.completed), "每日任务仍为未完成");

console.log("== 场景：连续多天未打开（跨度 5 天） ==");
store["todo.lastDate"] = "1995-06-01";
assert(vm.runInContext("checkNewDay()", ctx) === true, "多天跨度也能正确判定新的一天");
assert(store["todo.lastDate"] === today, "多天跨度后日期校正为今天");

console.log("== 场景：首次使用（无任何数据） ==");
for (const k of Object.keys(store)) delete store[k];
ctx = boot();
assert(store["todo.lastDate"] === today, "首次访问写入今天日期");
assert(vm.runInContext("checkNewDay()", ctx) === false, "首次访问不触发重置");

console.log("== 场景：localStorage 数据损坏 ==");
store["todo.daily"] = "{not valid json";
store["todo.lastDate"] = yesterday;
ctx = boot();
assert(Array.isArray(JSON.parse(store["todo.daily"])), "损坏数据被容错重置为空数组");
assert(store["todo.lastDate"] === today, "损坏数据不影响日期逻辑");

console.log("== 场景：旧版本数据迁移 ==");
for (const k of Object.keys(store)) delete store[k];
store["todo-app-tasks"] = JSON.stringify([{ text: "旧任务A", completed: false }]);
ctx = boot();
assert(JSON.parse(store["todo.ongoing"]).some((t) => t.text === "旧任务A"), "旧数据迁移到持续任务");
assert(!("todo-app-tasks" in store), "旧存储键已清理");

console.log(failed === 0 ? "\n全部测试通过 ✅" : `\n${failed} 项失败 ❌`);
process.exit(failed === 0 ? 0 : 1);
