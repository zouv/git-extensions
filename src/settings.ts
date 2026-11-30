import type { ExplorerMenuPlacements } from "./types";
import { defaultExplorerMenuPlacements, normalizeExplorerMenuPlacements } from "./explorerMenu";

export interface AppSettings {
  autoRefresh: boolean;
  pollIntervalSeconds: number;
  highlightEnabled: boolean;
  showLeftPanel: boolean;
  maxLogCount: number;
  /** 顶部栏分组显示方式：页签内图标（tab，默认）或 Pin 图标栏（pin）。 */
  groupNavMode: GroupNavMode;
  explorerContextMenuEnabled: boolean;
  explorerContextMenuPlacements: ExplorerMenuPlacements;
  explorerAlwaysShowAllCommands: boolean;
}

export type GroupNavMode = "tab" | "pin";

/** View 菜单里可持久化的提交图显示选项；按仓库保存。 */
export interface GridDisplayOptions {
  showRemoteBranches: boolean;
  showTags: boolean;
  showGraphColumn: boolean;
  showAuthorColumn: boolean;
  showDateColumn: boolean;
  showShaColumn: boolean;
  relativeDate: boolean;
}

/** 主界面布局；所有仓库共用一份，由 App 持有并传入各个 RepoWorkspace。 */
export interface UILayout extends GridDisplayOptions {
  leftWidth: number;
  inspectorSize: number;
  /** 检查器内提交信息区高度（px）；变更文件列表占余下高度。 */
  inspectorInfoHeight: number;
  showLeft: boolean;
  showInspector: boolean;
  changesWidth: number;
  /** 提交界面未暂存 / 已暂存列表的分割比例（0.15–0.85）。 */
  changesListSplit: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  autoRefresh: true,
  pollIntervalSeconds: 5,
  highlightEnabled: true,
  showLeftPanel: true,
  maxLogCount: 100_000,
  groupNavMode: "tab",
  explorerContextMenuEnabled: false,
  explorerContextMenuPlacements: defaultExplorerMenuPlacements(),
  explorerAlwaysShowAllCommands: false,
};

export const DEFAULT_LAYOUT: UILayout = {
  leftWidth: 224,
  inspectorSize: 400,
  inspectorInfoHeight: 260,
  showLeft: true,
  showInspector: true,
  changesWidth: 420,
  changesListSplit: 0.5,
  showRemoteBranches: true,
  showTags: true,
  showGraphColumn: true,
  showAuthorColumn: true,
  showDateColumn: true,
  showShaColumn: true,
  relativeDate: false,
};

const SETTINGS_KEY = "git-extensions.settings";
/** 主界面布局所有仓库共用一份，切换仓库时左右侧栏与分割条不会跳动。 */
export const LAYOUT_KEY = "git-extensions.layout.v3";
/** v0.17 及以前按仓库保存的布局键；首次读取时迁移其中一份作为全局初始值。 */
const LEGACY_LAYOUT_PREFIX = "git-extensions.layout.v2:";
const POLL_INTERVALS = [3, 5, 10, 30, 60];
const LOG_LIMITS = [10_000, 50_000, 100_000, 200_000];

function numberOption(value: unknown, allowed: number[], fallback: number): number {
  return typeof value === "number" && allowed.includes(value) ? value : fallback;
}

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function booleanOption(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** localStorage 可能被手工修改，只接受白名单中的设置值。 */
export function loadSettings(): AppSettings {
  try {
    const raw: Partial<AppSettings> = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    return {
      autoRefresh: typeof raw.autoRefresh === "boolean" ? raw.autoRefresh : DEFAULT_SETTINGS.autoRefresh,
      pollIntervalSeconds: numberOption(raw.pollIntervalSeconds, POLL_INTERVALS, DEFAULT_SETTINGS.pollIntervalSeconds),
      highlightEnabled: typeof raw.highlightEnabled === "boolean" ? raw.highlightEnabled : DEFAULT_SETTINGS.highlightEnabled,
      showLeftPanel: typeof raw.showLeftPanel === "boolean" ? raw.showLeftPanel : DEFAULT_SETTINGS.showLeftPanel,
      maxLogCount: numberOption(raw.maxLogCount, LOG_LIMITS, DEFAULT_SETTINGS.maxLogCount),
      groupNavMode: raw.groupNavMode === "pin" ? "pin" : "tab",
      explorerContextMenuEnabled: typeof raw.explorerContextMenuEnabled === "boolean" ? raw.explorerContextMenuEnabled : DEFAULT_SETTINGS.explorerContextMenuEnabled,
      explorerContextMenuPlacements: normalizeExplorerMenuPlacements(raw.explorerContextMenuPlacements),
      explorerAlwaysShowAllCommands: typeof raw.explorerAlwaysShowAllCommands === "boolean" ? raw.explorerAlwaysShowAllCommands : DEFAULT_SETTINGS.explorerAlwaysShowAllCommands,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, explorerContextMenuPlacements: defaultExplorerMenuPlacements() };
  }
}

export function saveSettings(settings: AppSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function normalizeLayout(raw: unknown, settings: AppSettings): UILayout {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Partial<UILayout> : {};
  return {
    // 左侧导航宽度不设上限（用户可自由拖拽）；仅挡住手工改坏的非法值。
    leftWidth: bounded(value.leftWidth, 0, 100_000, DEFAULT_LAYOUT.leftWidth),
    inspectorSize: bounded(value.inspectorSize, 0, 100_000, DEFAULT_LAYOUT.inspectorSize),
    inspectorInfoHeight: bounded(value.inspectorInfoHeight, 60, 100_000, DEFAULT_LAYOUT.inspectorInfoHeight),
    showLeft: typeof value.showLeft === "boolean" ? value.showLeft : settings.showLeftPanel,
    showInspector: typeof value.showInspector === "boolean" ? value.showInspector : true,
    // 变更文件列表宽度不设上限（用户可自由拖拽）；仅挡住手工改坏的非法值。
    changesWidth: bounded(value.changesWidth, 0, 100_000, DEFAULT_LAYOUT.changesWidth),
    changesListSplit: bounded(value.changesListSplit, 0.15, 0.85, DEFAULT_LAYOUT.changesListSplit),
    showRemoteBranches: booleanOption(value.showRemoteBranches, true),
    showTags: booleanOption(value.showTags, true),
    showGraphColumn: booleanOption(value.showGraphColumn, true),
    showAuthorColumn: booleanOption(value.showAuthorColumn, true),
    showDateColumn: booleanOption(value.showDateColumn, true),
    showShaColumn: booleanOption(value.showShaColumn, true),
    relativeDate: booleanOption(value.relativeDate, false),
  };
}

function legacyLayoutKeys(): string[] {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(LEGACY_LAYOUT_PREFIX)) keys.push(key);
    }
    return keys.sort();
  } catch {
    return [];
  }
}

function clearLegacyLayouts() {
  try {
    legacyLayoutKeys().forEach((key) => localStorage.removeItem(key));
  } catch {
    // 清理失败不影响新布局。
  }
}

/** 读取全局布局；没有全局记录时，把任一旧版按仓库布局迁移过来。 */
function readStoredLayout(): unknown {
  try {
    const raw = localStorage.getItem(LAYOUT_KEY);
    if (raw !== null) return JSON.parse(raw);
  } catch {
    return null;
  }
  try {
    for (const key of legacyLayoutKeys()) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      localStorage.setItem(LAYOUT_KEY, raw);
      clearLegacyLayouts();
      return parsed;
    }
  } catch {
    // 迁移失败时使用默认布局。
  }
  return null;
}

/** 主界面布局全局共用；`settings.showLeftPanel` 仅作为首次使用的默认值。 */
export function loadLayout(settings: AppSettings): UILayout {
  return normalizeLayout(readStoredLayout(), settings);
}

export function saveLayout(layout: UILayout) {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // 隐私模式或存储已满不影响当前会话中的布局调整。
  }
}

export function resetLayout(settings: AppSettings): UILayout {
  try { localStorage.removeItem(LAYOUT_KEY); } catch { /* 当前会话仍可重置 */ }
  clearLegacyLayouts();
  return { ...DEFAULT_LAYOUT, showLeft: settings.showLeftPanel };
}
