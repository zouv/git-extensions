// 页签状态在应用外壳层共享：活动工作区、可见页签轮询和 watcher 事件都写入这里，
// 页签条通过 useSyncExternalStore 订阅，避免每次状态变化都重绘整个 App。

export interface TabRepoStatus {
  staged: number;
  unstaged: number;
  conflicted: number;
  ahead: number;
  behind: number;
  /** 当前分支配置了 upstream（无论远程跟踪引用是否已存在）。 */
  hasUpstream: boolean;
  /** upstream 的远程跟踪引用存在，ahead / behind 有效。 */
  upstreamResolved: boolean;
  /** 当前分支名（detached 时为 "HEAD"）；外部切换分支后页签标题也能更新。 */
  headBranch: string | null;
  /** 是否已读取过 refs / upstream 信息；false 时不要显示 ↑?，避免 status 先到时闪烁。 */
  refsKnown: boolean;
}

export type TabStatusPatch = Partial<TabRepoStatus>;

const EMPTY_STATUS: TabRepoStatus = {
  staged: 0,
  unstaged: 0,
  conflicted: 0,
  ahead: 0,
  behind: 0,
  hasUpstream: false,
  upstreamResolved: false,
  headBranch: null,
  refsKnown: false,
};

let byPath: Record<string, TabRepoStatus> = {};
let snapshot: Readonly<Record<string, TabRepoStatus>> = byPath;
const listeners = new Set<() => void>();

function sameStatus(a: TabRepoStatus, b: TabRepoStatus): boolean {
  return a.staged === b.staged
    && a.unstaged === b.unstaged
    && a.conflicted === b.conflicted
    && a.ahead === b.ahead
    && a.behind === b.behind
    && a.hasUpstream === b.hasUpstream
    && a.upstreamResolved === b.upstreamResolved
    && a.headBranch === b.headBranch
    && a.refsKnown === b.refsKnown;
}

/** 发布部分更新；活动工作区只拿到 status 时不会覆盖已经读到的 ahead/behind。 */
export function publishTabStatus(path: string, patch: TabStatusPatch): void {
  if (!path) return;
  const current = byPath[path] ?? EMPTY_STATUS;
  const next = { ...current, ...patch };
  if (byPath[path] && sameStatus(current, next)) return;
  byPath = { ...byPath, [path]: next };
  snapshot = byPath;
  for (const listener of listeners) listener();
}

export function removeTabStatus(path: string): void {
  if (!byPath[path]) return;
  const next = { ...byPath };
  delete next[path];
  byPath = next;
  snapshot = byPath;
  for (const listener of listeners) listener();
}

export function subscribeTabStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getTabStatusSnapshot(): Readonly<Record<string, TabRepoStatus>> {
  return snapshot;
}

// watcher 事件只负责“叫醒”活动工作区；真正的完整 status 由 RepoWorkspace 自己读取。
const refreshListeners = new Map<string, Set<() => void>>();

export function triggerRepoRefresh(path: string): void {
  for (const listener of refreshListeners.get(path) ?? []) listener();
}

export function subscribeRepoRefresh(path: string, listener: () => void): () => void {
  let entries = refreshListeners.get(path);
  if (!entries) {
    entries = new Set();
    refreshListeners.set(path, entries);
  }
  entries.add(listener);
  return () => {
    entries!.delete(listener);
    if (entries!.size === 0 && refreshListeners.get(path) === entries) refreshListeners.delete(path);
  };
}
