<div align="center">

<img src="electron/icon.png" width="96" alt="Productivity icon" />

# Productivity

**A local-first Windows desktop task manager that lives on your desktop — not on top of your work.**

Electron · Vanilla JavaScript · No account · No server · All data stays on your machine

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows-0078D6.svg)](#)
[![Electron](https://img.shields.io/badge/Electron-31-47848F.svg)](https://www.electronjs.org/)

</div>

---

## 为什么做这个项目

每天要处理的事情其实分成好几类：**今天必须做完的**、**每天/每月重复的**、**要持续几个月的长期目标**。把它们混在一个列表里，结果通常是短期任务被长期目标淹没，跨天还要手动清理，用着用着就放弃了。

Productivity 把任务拆成三个明确的层次，并且让软件**直接贴在 Windows 桌面上**：打开电脑就能看到今天要做什么，切到别的软件时它会自动隐藏，绝不遮挡工作内容。所有数据只存在本机，不需要注册账号，也不会上传任何地方。

## 界面预览

> 截图使用演示数据。

| Dashboard 完整看板 | Calendar 节假日日历 |
| --- | --- |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Calendar](docs/screenshots/calendar.png) |

| 桌面组件模式（透明无边框，五张卡片） |
| --- |
| ![Desktop widget panel](docs/screenshots/widget.png) |

## 功能特性

### 三类任务，各自遵循不同的生命周期

| 卡片 | 用来放什么 | 跨天时怎么处理 |
| --- | --- | --- |
| **Today** | 今天必须完成的事 | 未完成自动顺延到今天；已完成的归档到 History |
| **This Month** | 每天重复 / 本月要持续做的事 | 保留任务本身，勾选状态自动重置 |
| **Goals 🍃** | 长期目标（学习计划、项目、考试） | 不自动重置，只在你手动完成或删除时变化 |

### 用起来顺手的细节

- **子任务**：任意任务下可挂子任务，勾选即完成并移除；父任务完成后子任务隐藏但保留，取消勾选会恢复。
- **点击即改名**：点任务文字原地变成输入框，光标落在点击位置；`Enter` 保存、`Esc` 取消，不弹窗、不跳动。
- **拖拽整理**：卡片可在两列之间自由拖拽换位，任务可在同一列表内拖动排序；布局会记住。
- **Widget 可隐藏**：每张卡片右上角 `⋯` 可移除，随时从 Hidden Widgets 恢复。
- **Overview 概览**：总任务数、待办数、已完成数与今日完成进度一目了然。
- **轻量交互**：`Enter` 添加、`Esc` 取消、删除有确认、操作失败有提示，不丢数据。

### History：每一天都留下了什么

- 侧边栏 **History** 按天记录任务的添加、完成、改名、删除；过去的日子只读快照，永远不会被重写。
- 月历上每天一个状态点：绿色 = 当日任务全部完成，粉色 = 还有未完成，灰色 = 当天没有记录。
- **Search History** 跨日期搜索任务和子任务，显示所属分类、父任务、开始/完成日期与状态。
- **Export / Import** 为 JSON，导入前有校验和预览，采用"本地优先 + 去重"的合并策略。

### Calendar：LME 与中国节假日

- 月视图（周一到周日、固定六周、可无限翻年），右侧显示当天详情。
- 数据覆盖 **2024–2026**：LME 休市日、中国法定节假日、调休补班日、提前收盘日，每个年份都标注来源文件。
- 未公布的年份明确显示 `Not yet announced`，**不做任何预测**。
- 数据打包在应用内，运行时离线可用。

### 桌面组件模式：贴着桌面，但不挡路

- 五张卡片合成**一个**透明、无边框的 Electron 窗口；壁纸从卡片间隙透出来。
- **不在任务栏显示、不置顶、不抢焦点**。
- **Desktop Visibility Mode**：只有 Windows 桌面真正处于前台时才显示；一旦有普通应用窗口（Edge、Word、微信、资源管理器……）到前台，面板立即隐藏；`Win+D` 回到桌面立刻恢复。
- 拖动面板空白处可整体移动；位置、缩放、宽度都会记住。
- 托盘菜单：`Panel Settings…` 打开设置窗口，**Panel Size 25%–100%** 整体连续缩放、**Panel Width 70%–100%** 独立调整宽度，滑块实时生效；支持可选的开机自启。

### 数据与隐私

- 任务、历史、布局全部保存在本机 `localStorage`，不联网、不登录、不埋点。
- 桌面面板与完整看板是同一个应用的两个窗口，共享同一份数据并实时同步。
- 卸载或升级不会删除你的数据。

## 快速开始

需要 Node.js 18+ 与 Windows 10/11。

```powershell
npm install          # 安装 Electron、electron-builder、koffi
npm start            # 桌面面板 + 完整 Dashboard
npm run widget       # 只启动桌面面板（开机自启用的就是它）
npm run dashboard    # 同上，显式打开 Dashboard
```

也可以直接用浏览器打开 `index.html` 使用网页版 Dashboard（不含桌面面板能力）。

### 运行测试

```powershell
npm test
```

包含 7 个独立测试脚本，全部通过才退出 0：

| 脚本 | 覆盖内容 |
| --- | --- |
| `test-rollover.js` | 跨天重置规则（Today 顺延/归档、This Month 重置、Goals 不变） |
| `test-subtasks.js` | 子任务数据模型、向后兼容、级联删除 |
| `test-calendar.js` | 日历视图、节假日数据、与桌面面板的隔离 |
| `test-history.js` | 历史记录写入、跨天快照、搜索、导入导出 |
| `test-desktop-visibility.js` | 桌面可见性策略 112 条断言 + 真实 Win32 窗口枚举 |
| `test-inline-rename.js` | 无头 Edge/Chrome 中真实点击、键盘、失焦事件的端到端验证 |
| `test-package.js` | 打包产物检查：资源齐全、原生模块可加载、不含开发数据 |

### 打包 Windows 安装包

```powershell
npm run release      # 输出到 release/：NSIS 安装版 + 单文件便携版
npm run pack         # 只生成未打包目录，调试用
```

## 项目结构

```
.
├── index.html              # 页面骨架：Dashboard / Calendar / History 三个视图
├── style.css               # 全部样式（含 widget-mode 桌面面板样式）
├── script.js               # 任务数据层、渲染、跨天逻辑、拖拽、内联重命名
├── electron/
│   ├── main.js             # 主进程：透明面板窗口、Dashboard 窗口、托盘、缩放、自启
│   ├── desktop-layer.js    # 桌面可见性状态机（纯函数策略 + Win32 事实采集）
│   ├── preload.js          # 安全的 window.desktop 桥
│   ├── widget-bridge.js    # 面板窗口尺寸跟随内容
│   └── settings.html       # Panel Size / Panel Width 设置窗口
├── history/
│   ├── history-store.js    # 按天记录的数据层（两个窗口都会加载）
│   └── history.js          # History 界面
├── calendar/
│   ├── calendar.js         # 月视图与日期详情
│   ├── holidays-data.js    # 打包后的离线节假日数据
│   └── data/               # 按地区/年份拆分的 JSON 及来源
├── scripts/                # 图标生成、节假日数据构建、快捷方式等辅助脚本
├── test-*.js               # 测试脚本（见上表）
├── docs/screenshots/       # README 截图
└── README-DESKTOP.md       # 桌面面板、缩放、可见性模式的完整工程说明
```

## 设计要点

### 1. 桌面可见性：不改变窗口层级，而是"看准时机"

最初尝试过用 `SetParent` 把面板挂到 Windows 桌面层（WorkerW/Progman），实测在 Electron 无边框窗口上并不可靠。最终方案更简单也更稳：

- 面板始终是普通顶层窗口（`frame:false`、`transparent:true`、`alwaysOnTop:false`、`skipTaskbar:true`），只用 `showInactive()` 显示，从不抢焦点。
- 每 150 ms 通过 `koffi` 调用 Win32 API 采集事实：前台窗口是谁、窗口类名、是否被 DWM cloak、是否最小化、z-order 中面板前面有没有真实应用窗口。
- 策略是**保守**的：桌面在前台 → 显示；任何应用、系统外壳或无法确认的状态 → 隐藏。隐藏立即生效，显示需连续两次一致读数（约 300 ms）以防闪烁。
- 策略被写成纯函数，112 条断言覆盖所有场景，并额外在真实 Windows 会话里枚举窗口做冒烟验证。

### 2. 缩放：改布局，而不是拉伸位图

Panel Size 通过设置页面缩放因子并同步调整窗口尺寸实现：`window = panelCssSize × scale`。面板在每个比例下都是重新排版，点击、拖拽、输入框的命中区域始终准确，而不是简单地对截图做 `transform: scale()`。

### 3. 渐进增强，旧功能零破坏

Calendar、History、桌面面板都是**增量模块**：它们通过独立的脚本和 `localStorage` 键接入，在 `?mode=widget` 下自动退出。新功能不会改变既有任务的数据结构；老数据缺少 `subtasks` 字段时会被规范化为空数组。

## AI 协作说明

这个项目由我独立完成产品定义与验收，开发过程与 AI 工具协作：

- **ChatGPT**：需求梳理、信息架构、交互与数据结构设计、撰写结构化 Prompt。
- **DeepSeek Harness**：按规格生成代码、编写并运行测试、修复问题、完成打包。

我的角色是产品负责人和最终验收人：提出真实需求、确定优先级、判断方案是否达到预期，并对每个模块的测试结果负责。详细的分工与踩坑记录可参考项目说明文档。

## License

[MIT](LICENSE)
