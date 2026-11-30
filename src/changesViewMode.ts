/**
 * 变更文件列表的展示方式：路径列表、文件名 + 目录列表、目录树。
 * 所有仓库以及主窗口 / 提交窗口共用一份，避免切换仓库或重开窗口时跳回默认值；
 * 同窗口通过订阅通知，其它窗口通过 storage 事件同步。
 */
export type ChangesViewMode = "path" | "file-dir" | "tree";

export const CHANGES_VIEW_KEY = "git-extensions.changesViewMode.v1";

export const DEFAULT_CHANGES_VIEW_MODE: ChangesViewMode = "path";

function normalize(value: unknown): ChangesViewMode {
  return value === "file-dir" || value === "tree" ? value : "path";
}

function read(): ChangesViewMode {
  try {
    return normalize(localStorage.getItem(CHANGES_VIEW_KEY));
  } catch {
    return DEFAULT_CHANGES_VIEW_MODE;
  }
}

let state: ChangesViewMode | null = null;
const listeners = new Set<() => void>();

/** 当前共享展示方式；首次调用时从 localStorage 读取。 */
export function getChangesViewMode(): ChangesViewMode {
  if (!state) state = read();
  return state;
}

/** 重新读取存储；storage 事件与测试使用。 */
export function reloadChangesViewMode(): ChangesViewMode {
  state = read();
  return state;
}

export function setChangesViewMode(mode: ChangesViewMode): void {
  const next = normalize(mode);
  if (getChangesViewMode() === next) return;
  state = next;
  try {
    localStorage.setItem(CHANGES_VIEW_KEY, next);
  } catch {
    // 偏好保存失败不影响当前视图。
  }
  listeners.forEach((listener) => listener());
}

/** 订阅共享状态变化；同窗口写入与其它窗口 storage 事件都会触发。 */
export function subscribeChangesViewMode(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== CHANGES_VIEW_KEY) return;
    const current = getChangesViewMode();
    const next = read();
    if (current === next) return;
    state = next;
    listeners.forEach((entry) => entry());
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
