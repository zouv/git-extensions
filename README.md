<div align="center">
  <img src="docs/icons/git-extensions-128.png" alt="Git Extensions" width="112" height="112">

  # Git Extensions

  **基于 Tauri 2 + Rust + React 的现代 Git 图形客户端**

  复刻 Git Extensions 的核心工作流，用「异步 Rust 后端 + 虚拟化前端」解决大仓库下的界面卡顿。

  [![CI](https://github.com/zouv/git-extensions/actions/workflows/build-and-test.yml/badge.svg)](https://github.com/zouv/git-extensions/actions/workflows/build-and-test.yml)
  [![Release](https://img.shields.io/github/v/release/zouv/git-extensions?display_name=release)](https://github.com/zouv/git-extensions/releases)
  [![License](https://img.shields.io/github/license/zouv/git-extensions)](./LICENSE)
  [![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-0078D4)](#平台支持)
  [![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
  [![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev)

  [功能特性](#功能特性) · [快速开始](#快速开始) · [使用](#使用) · [构建与测试](#构建与测试) · [文档](#文档) · [贡献](#贡献指南)

</div>

![主界面](docs/screenshots/main-window.png)

## 简介

Git Extensions 是一款功能完整的 Git 图形客户端，但在提交量大、历史复杂的仓库中，界面线程同步等待 Git 进程和全量刷新会带来明显卡顿。

本项目用现代桌面技术栈重做核心工作流：

- **读操作走 [git2](https://github.com/rust-lang/git2-rs)（libgit2）**：日志、状态、diff、blame 等高频查询在库内完成，省去进程派生与输出解析。
- **写操作走 git CLI**：stage / commit / checkout / push 等行为与命令行完全一致，Git hooks 正常生效。
- **日志流式加载 + 前端虚拟化**：后端分批推送提交日志，前端只渲染可见行；分支图用 Canvas 绘制，万级提交仍可流畅滚动。
- **无全局仓库状态**：每个命令显式传入仓库路径并重新打开，写操作按仓库互斥，多个仓库可并行操作。

已在 **17,783 个提交**的仓库上完成基准测量；CI 覆盖 Windows / Linux / macOS 三平台。

## 功能特性

### 提交历史与图形化分支

- 流式提交日志、Canvas 分支图、引用树与提交过滤（全部 / 当前 / 选中引用）。
- 提交详情、父提交跳转、提交范围对比、相对时间与可拖拽列宽。
- 标签、远程分支、Submodules、Worktrees 在左侧统一导航。

### 变更、暂存与提交

- 未暂存 / 已暂存文件管理，支持整文件与 **Hunk 级**暂存、取消暂存和丢弃。
- 提交、Amend、Fixup / Autosquash、草稿保护与提交前校验。
- 文件列表支持路径列表、文件 / 目录列表、文件系统树三种视图。
- 右键打开、查看历史 / Blame、复制路径、加入 `.gitignore`、重命名、丢弃与删除未跟踪文件。
- Diff 面板可直接编辑工作区文件，支持撤销 / 重做 / 保存，并检测外部修改。

### 分支、远程与协作

- 分支 / 远程分支 / 标签管理，删除前预检合并状态；分支目录支持批量删除。
- Merge、Rebase（含交互式 Rebase）、Cherry-pick、Revert，冲突时进入冲突解决中心。
- Fetch / Pull / Push 锚定面板：选择远程与策略、查看待推送提交、实时进度与 Git 输出。
- Remotes、Worktrees、Submodules 管理，支持 Fetch Prune、`--force-with-lease` 与推送标签。

### 历史分析与排错

- Blame、文件 / 目录历史、提交与代码搜索（`git grep`）、提交统计。
- Git Bisect 可视化二分、Reflog、命令执行日志。
- 导出补丁（`format-patch`）与源码归档（`git archive`）。

### 桌面体验

- 多仓库页签：分组、Pin、别名、拖拽排序、跨分组拖拽、会话恢复。
- 布局全仓库共享，切换仓库不跳动；侧栏、检查器、Diff 面板均可拖拽调整。
- 命令面板、完整键盘操作、通知中心、浅色 / 深色主题与高 DPI 适配。
- Windows 资源管理器右键菜单、单实例多窗口、轻量动作窗口（Commit / Pull / Push / Clone 等）。

> 功能范围为 Git Extensions 的核心子集，**不提供插件体系**；完整能力边界见[已知限制](#已知限制)。

## 技术架构

```text
┌──────────────────────────────────────────────┐
│  React 19 + TypeScript (strict) + Vite       │
│  虚拟化列表 · Canvas 分支图 · Worker 高亮     │
└──────────────────────┬───────────────────────┘
                       │ 类型化 IPC（invoke / 事件）
┌──────────────────────▼───────────────────────┐
│  Rust + Tauri 2                              │
│  ├─ 读：git2 (libgit2)                       │
│  └─ 写：git CLI（hooks 生效）                │
└──────────────────────────────────────────────┘
```

| 层 | 选型 | 职责 |
|---|---|---|
| 桌面壳 | Tauri 2 | 窗口、IPC、安装包，内存占用低于 Electron |
| 后端读操作 | Rust + git2 | 日志、分支、状态、diff、blame，省去进程开销 |
| 后端写操作 | git CLI 子进程 | stage / commit / 分支 / 推送，行为与命令行一致 |
| 前端 | React 19 + TypeScript `strict` | 界面、状态与类型化 IPC |
| 渲染 | 自研虚拟化列表 + Canvas | 万级提交、大 diff、blame 只渲染可见区域 |
| 语法高亮 | highlight.js + Web Worker | 高亮移出 UI 线程，大文件自动跳过 |

关键约束：后端不缓存 `Repository` 全局状态；读 IPC 经有界后台线程池执行，写 IPC 按 canonical common Git dir 互斥。

## 快速开始

### 环境要求

- [Rust](https://rustup.rs)（stable 工具链）
- [Node.js](https://nodejs.org) 22+
- [pnpm](https://pnpm.io) 10+
- Git
- Windows 需要系统 WebView2 运行时（Windows 10/11 通常已自带）

Linux 构建还需安装 GTK / WebKitGTK 等系统依赖，命令见 [CI 配置](./.github/workflows/build-and-test.yml)。

### 克隆并运行

```bash
git clone https://github.com/zouv/git-extensions.git
cd git-extensions
pnpm install
pnpm tauri:dev
```

首次运行需要编译 Rust 依赖，耗时较长；之后前端支持热更新。

### Windows 一键脚本

| 脚本 | 作用 |
|---|---|
| `setup.bat` | 检查工具链并安装依赖 |
| `dev.bat` | 开发模式运行（先关闭本仓库正在运行的实例） |
| `build.bat` | TypeScript 类型检查 + 前端构建 |
| `test.bat` | 前端检查 + Rust 单元 / 集成测试 |
| `package.bat` | 打包安装包与便携版 |
| `clean.bat` | 清理构建产物 |

## 使用

1. 启动应用，点击「打开仓库」选择本地仓库路径；也可从 Windows 资源管理器右键菜单打开。
2. 仓库以顶部页签呈现，可同时打开多个；重复打开只会激活已有页签。
3. 左侧选择本地变更、分支、标签或全部提交，右侧查看提交历史、详情与 Diff。
4. 在提交界面暂存文件、填写提交信息并提交；通过工具栏完成 Fetch / Pull / Push、分支、Stash、Rebase 等操作。
5. 关闭应用后重新打开，会恢复上次打开的页签与活动仓库。

常用快捷键：

| 快捷键 | 作用 |
|---|---|
| `Ctrl+O` | 打开仓库 |
| `Ctrl+W` | 关闭当前仓库页签 |
| `Ctrl+Tab` | 切换仓库 |
| `Ctrl+1` / `Ctrl+2` / `Ctrl+3` | 历史 / 变更 / 对比视图 |
| `F5` | 刷新 |
| `Ctrl+F` | 聚焦提交过滤 |
| `Ctrl+Enter` | 提交 |
| `Alt+↑` / `Alt+↓` | 上一处 / 下一处差异 |

完整快捷键与工作流见 [`docs/02-使用说明.md`](./docs/02-使用说明.md)。

## 构建与测试

```bash
# 前端类型检查 + 构建
pnpm build

# 前端单元测试
pnpm test

# Rust 单元测试与集成测试
cd src-tauri && cargo test

# 打包桌面安装包
pnpm tauri:build
```

一键验证（Windows）：`test.bat`。

打包产物输出到 `dist/release/`，包含 NSIS / MSI 安装包、`unpack/` 免安装目录、便携版 zip 与 `SHA256SUMS.txt`。

### 大仓库基准

```bash
cd src-tauri
cargo run --release --example bench -- <仓库路径> 3
```

## 目录结构

```text
src/                    React 前端（虚拟化列表、Canvas 分支图、组件与状态）
src-tauri/              Rust 后端
  src/git/              Git 读写实现（git2 读 + git CLI 写）
  src/system/           Windows 资源管理器与系统集成
  tests/                Rust 集成测试
tests/                  前端单元测试（Node test）
docs/                   面向使用者的文档与截图
arch/                   AI 协作的模块级代码图谱
.github/workflows/      CI（Windows / Linux / macOS）
```

## 平台支持

| 平台 | 状态 |
|---|---|
| Windows 10 / 11 | 主要支持平台，提供安装包与资源管理器集成 |
| Linux | 可构建运行，CI 自动化测试通过；GUI 验收持续补充 |
| macOS | 可构建运行；实机 GUI 验收持续补充 |

## 已知限制

- 优先支持 Windows；Linux / macOS 的验证状态见 [`docs/03-性能与平台验证.md`](./docs/03-性能与平台验证.md)。
- 功能是 Git Extensions 的子集，无插件体系。
- Diff 高亮在 Worker 中异步执行，超过 5000 行或未知语言时跳过；单文件 patch 超过 512 KiB 会截断。
- Blame 超过 20,000 行拒绝加载；文件历史默认读取最近 200 条。
- 工作区变更默认每 5 秒轮询刷新（仅窗口可见时），也可手动刷新。

## 文档

| 文档 | 内容 |
|---|---|
| [`docs/02-使用说明.md`](./docs/02-使用说明.md) | 部署、界面、工作流与快捷键 |
| [`docs/01-技术栈说明.md`](./docs/01-技术栈说明.md) | 技术选型与理由 |
| [`docs/03-性能与平台验证.md`](./docs/03-性能与平台验证.md) | 性能基准与平台验证状态 |
| [`docs/04-UI设计方案.md`](./docs/04-UI设计方案.md) | UI 设计与交互规范 |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | 代码链路图谱（面向 AI 与维护者） |
| [`CHANGELOG.md`](./CHANGELOG.md) | 版本变更记录 |
| [`ROADMAP.md`](./ROADMAP.md) | 开发路线图与完成度 |

## 贡献指南

欢迎通过 Issue 反馈问题、提出建议，或提交 Pull Request。

1. Fork 并创建特性分支（本项目开发阶段也可直接在 `main` 上提交，遵循仓库现有约定）。
2. 修改后运行 `test.bat`（或 `pnpm test` + `cargo test`）并确保通过。
3. 涉及结构变更时同步更新 [`ARCHITECTURE.md`](./ARCHITECTURE.md)，使用者可感知的改动记入 [`CHANGELOG.md`](./CHANGELOG.md) 的 `[未发布]`。
4. 提交信息使用 `新增：` / `修复：` / `变更：` 等前缀。

修改文档后建议运行 `sh check-docs.sh` 做体量与占位符检查。

## 许可证

本项目基于 [MIT License](./LICENSE) 开源。

## 致谢

- 灵感与工作流参考 [Git Extensions](https://gitextensions.github.io/)。
- 本项目与 Git Extensions 官方项目无隶属关系。
- 基于 [Tauri](https://tauri.app)、[git2](https://github.com/rust-lang/git2-rs)、[React](https://react.dev)、[Vite](https://vite.dev) 等开源项目构建。
