import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { availableMonitors, getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";
import { api, onRepoChanged } from "./api";
import { getRepoOperation } from "./repoOperations";
import { publishTabStatus, removeTabStatus, triggerRepoRefresh } from "./tabStatus";
import type { RepoInfo, LaunchRequest, WorkspaceLaunchRequest } from "./types";
import { workspaceLaunch as makeWorkspaceLaunch } from "./launchAction";
import { explorerMenuItems } from "./explorerMenu";
import RepoWorkspace from "./RepoWorkspace";
import TitleBar from "./components/TitleBar";
import type { SessionMeta } from "./components/RepositoryTabs";
import SettingsDialog from "./components/SettingsDialog";
import NotificationCenter from "./components/NotificationCenter";
import type { Notice } from "./components/NotificationCenter";
import Dialog from "./ui/Dialog";
import Icon from "./ui/Icon";
import { ConfirmProvider, useConfirm } from "./ui/Confirm";
import { loadLayout, loadSettings, saveLayout, saveSettings } from "./settings";
import type { UILayout } from "./settings";
import { hasDirtyDialogs } from "./dialogState";
import { fitWindowState, loadWindowState, saveWindowState } from "./windowState";
import type { WindowState } from "./windowState";
import { loadOpenRepos, restoreCandidates, sanitizeRecentRepos, saveOpenRepos } from "./openRepos";
import { canonicalActivePath, closeBlockedPaths, newRepositoryGroup } from "./repositorySession";
import type { RepoGroupConfig } from "./repoGroups";
import {
  DEFAULT_GROUP_ID, ensureGroupActive, groupForShortcut, groupForRepo, loadRepoGroups,
  displayRepoName, saveRepoGroups, setRepoAlias, setRepoGroup, visibleRepos,
  rememberGroupActive, pickVisibleActive, selectGroup, relocateRepoConfig, reorderGroupSlots,
} from "./repoGroups";
import { replaceFiltered } from "./tabOrder";
import {
  loadRepositoryRecords, saveRepositoryRecords, recordRepository, removeRepositoryRecords,
  relocateRepositoryRecord, repositoryName,
} from "./repositoryRecords";
import type { RepositoryRecord } from "./repositoryRecords";
import RepositorySearchDialog from "./components/RepositorySearchDialog";
import RepoGroupsDialog from "./components/RepoGroupsDialog";
import type { DirectoryChangeResult } from "./components/RepositoryDirectoryDialog";
import CloneDialog from "./components/CloneDialog";
import CreateRepositoryDialog from "./components/CreateRepositoryDialog";
import CommandPalette from "./components/CommandPalette";
import { registerCommands, unregisterCommands } from "./commands";
import type { Command } from "./commands";
import { pickDirectory } from "./nativeDialog";

const LAST_REPO_KEY = "git-extensions.lastRepo";
const RECENT_REPOS_KEY = "git-extensions.recentRepos.v2";
const TEST_REPO = import.meta.env.DEV ? import.meta.env.VITE_TEST_REPO : undefined;
function rememberActive(path: string | null) {
  if (TEST_REPO) return;
  try {
    if (path) localStorage.setItem(LAST_REPO_KEY, path);
    else localStorage.removeItem(LAST_REPO_KEY);
  } catch { /* 存储不可用不影响当前页签 */ }
}
const EMPTY_META: SessionMeta = { busy: false, dirty: false, conflictCount: 0, loading: false, error: null };

function recentRepos(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_REPOS_KEY) ?? "[]");
    const paths = sanitizeRecentRepos(value);
    // 旧版本可能写入空路径 / 重复项；过滤后顺手回写，避免菜单出现空的「最近打开」。
    if (Array.isArray(value) && paths.length !== value.length) {
      try { localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(paths)); } catch { /* 存储不可用时仅影响回写 */ }
    }
    return paths;
  } catch { return []; }
}

function AppShell({ initialLaunches = [] }: { initialLaunches?: LaunchRequest[] }) {
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>(() => TEST_REPO ? [] : recentRepos());
  const [settings, setSettings] = useState(loadSettings);
  /** 主界面布局全仓库共用一份；切换仓库时左右侧栏、检查器与分割条不再跳动。 */
  const [workspaceLayout, setWorkspaceLayout] = useState<UILayout>(() => loadLayout(settings));
  const [showSettings, setShowSettings] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [explorerIntegrationSupported, setExplorerIntegrationSupported] = useState(false);
  const [cloneParent, setCloneParent] = useState<string | null>(null);
  const [createRepositoryPath, setCreateRepositoryPath] = useState<string | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [workspaceLaunch, setWorkspaceLaunch] = useState<(WorkspaceLaunchRequest & { path: string }) | null>(null);
  const [showOpen, setShowOpen] = useState(false);
  const [openPath, setOpenPath] = useState("");
  const [openInsertAfter, setOpenInsertAfter] = useState<string | null>(null);
  const [openGroupId, setOpenGroupId] = useState("");
  const [openAlias, setOpenAlias] = useState("");
  const [opening, setOpening] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [meta, setMeta] = useState<Record<string, SessionMeta>>({});
  /** 应用探测到目录已不存在的打开仓库；页签据此显示感叹号。 */
  const [missingPaths, setMissingPaths] = useState<Set<string>>(() => new Set());
  /** 当前真正显示在页签栏的仓库（群组模式不含已收起分组）；用于限定状态轮询与文件监听。 */
  const [visibleTabPaths, setVisibleTabPaths] = useState<string[]>([]);
  const [repoGroups, setRepoGroups] = useState<RepoGroupConfig>(loadRepoGroups);
  const [showGroupManager, setShowGroupManager] = useState(false);
  const [managerGroupId, setManagerGroupId] = useState<string | undefined>();
  const [showRepositorySearch, setShowRepositorySearch] = useState(false);
  const [records, setRecords] = useState<RepositoryRecord[]>(() => TEST_REPO ? [] : loadRepositoryRecords({
    openPaths: loadOpenRepos() ?? undefined, recentPaths: recent, groupConfig: repoGroups,
  }));
  const [recordErrors, setRecordErrors] = useState<Record<string, string>>({});
  const [recordBusy, setRecordBusy] = useState(false);
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const reposRef = useRef(repos);
  reposRef.current = repos;
  const groupsRef = useRef(repoGroups);
  groupsRef.current = repoGroups;
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const missingPathsRef = useRef(missingPaths);
  missingPathsRef.current = missingPaths;
  const visibleTabPathsRef = useRef(visibleTabPaths);
  visibleTabPathsRef.current = visibleTabPaths;
  const visibleTabPathsKey = visibleTabPaths.join("\u0000");
  /** 已被后端确认成功监听的路径；未确认前按用户间隔轮询，避免首次摘要等待 60s。 */
  const watchedPathsRef = useRef<Set<string>>(new Set());
  const tabLastCheckedRef = useRef<Map<string, number>>(new Map());
  const tabInFlightRef = useRef<Set<string>>(new Set());
  const lastVisiblePathsRef = useRef<string[]>([]);
  const autoRefreshRef = useRef(settings.autoRefresh);
  autoRefreshRef.current = settings.autoRefresh;
  /** watcher 同步串行执行；可见集连续变化时只保留最后一次的路径。 */
  const watcherSyncStateRef = useRef({ running: false, pending: false });
  const openingRef = useRef(false);
  const recordActionRef = useRef(false);
  const closeActionRef = useRef(false);
  const [sessionRestored, setSessionRestored] = useState(false);
  const [restoring, setRestoring] = useState(() => {
    if (TEST_REPO) return false;
    const stored = loadOpenRepos();
    if (stored !== null) return stored.length > 0;
    try { return localStorage.getItem(LAST_REPO_KEY) !== null; } catch { return false; }
  });
  const restoringRef = useRef(restoring);
  restoringRef.current = restoring;
  const [mountedPaths, setMountedPaths] = useState<string[]>([]);
  const noticeId = useRef(0);
  const restoreStartedRef = useRef(false);
  const launchQueueRef = useRef<LaunchRequest[]>(initialLaunches);
  const launchProcessingRef = useRef(false);
  const [launchTick, setLaunchTick] = useState(0);
  const launchActionIdRef = useRef(0);
  const activePathRef = useRef<string | null>(null);
  activePathRef.current = activePath;
  const confirm = useConfirm();
  const windowStateRef = useRef<WindowState | null>(null);
  const windowReadyRef = useRef<Promise<void> | null>(null);
  const windowSaveTimerRef = useRef<number | null>(null);

  const flushWindowState = useCallback(async () => {
    if (windowSaveTimerRef.current !== null) {
      window.clearTimeout(windowSaveTimerRef.current);
      windowSaveTimerRef.current = null;
    }
    if (TEST_REPO) return;
    const appWindow = getCurrentWindow();
    if (await appWindow.isMinimized()) return;
    if (await appWindow.isMaximized()) {
      if (windowStateRef.current) {
        windowStateRef.current = { ...windowStateRef.current, maximized: true };
        saveWindowState(windowStateRef.current);
      }
      return;
    }
    const [size, position] = await Promise.all([appWindow.innerSize(), appWindow.outerPosition()]);
    windowStateRef.current = {
      x: position.x, y: position.y, width: size.width, height: size.height, maximized: false,
    };
    saveWindowState(windowStateRef.current);
  }, []);

  // 原生窗口先隐藏，恢复普通 bounds 后再最大化，避免启动时跳回默认尺寸。
  useEffect(() => {
    const appWindow = getCurrentWindow();
    if (!windowReadyRef.current) {
      windowReadyRef.current = (async () => {
        try {
          const saved = TEST_REPO ? null : loadWindowState();
          if (saved) {
            const monitors = await availableMonitors();
            const fitted = fitWindowState(saved, monitors.map((monitor) => ({
              x: monitor.workArea.position.x, y: monitor.workArea.position.y,
              width: monitor.workArea.size.width, height: monitor.workArea.size.height,
            })));
            windowStateRef.current = fitted;
            await appWindow.setSize(new PhysicalSize(fitted.width, fitted.height));
            await appWindow.setPosition(new PhysicalPosition(fitted.x, fitted.y));
            if (fitted.maximized) await appWindow.maximize();
          } else {
            const [size, position] = await Promise.all([appWindow.innerSize(), appWindow.outerPosition()]);
            windowStateRef.current = {
              x: position.x, y: position.y, width: size.width, height: size.height, maximized: false,
            };
          }
        } catch {
          // 几何恢复失败不应阻止应用启动。
        } finally {
          try { await appWindow.show(); } catch { /* 保留现有窗口错误处理 */ }
        }
      })();
    }

    let disposed = false;
    let unlisteners: (() => void)[] = [];
    const scheduleSave = () => {
      if (windowSaveTimerRef.current !== null) window.clearTimeout(windowSaveTimerRef.current);
      windowSaveTimerRef.current = window.setTimeout(() => {
        void flushWindowState().catch(() => { /* 下次移动、缩放或关闭时重试 */ });
      }, 200);
    };
    void windowReadyRef.current.then(async () => {
      if (disposed) return;
      const listeners = await Promise.all([appWindow.onMoved(scheduleSave), appWindow.onResized(scheduleSave)]);
      if (disposed) listeners.forEach((unlisten) => unlisten());
      else unlisteners = listeners;
    }).catch(() => { /* 不阻断仓库界面 */ });
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
      if (windowSaveTimerRef.current !== null) {
        window.clearTimeout(windowSaveTimerRef.current);
        windowSaveTimerRef.current = null;
      }
    };
  }, [flushWindowState]);

  useEffect(() => { if (!TEST_REPO) saveSettings(settings); }, [settings]);
  useEffect(() => { if (!TEST_REPO) saveLayout(workspaceLayout); }, [workspaceLayout]);
  useEffect(() => { if (!TEST_REPO) saveRepoGroups(repoGroups); }, [repoGroups]);
  useEffect(() => { if (!TEST_REPO) saveRepositoryRecords(records); }, [records]);
  // 任务栏 / Alt+Tab 标题跟随活动仓库和草稿状态，而不是固定为应用名。
  useEffect(() => {
    const repo = repos.find((item) => item.path === activePath);
    const name = repo ? displayRepoName(repoGroups, repo) : "";
    const dirty = activePath ? meta[activePath]?.dirty : false;
    void getCurrentWindow().setTitle(name ? `${dirty ? "● " : ""}${name} — Git Extensions` : "Git Extensions").catch(() => undefined);
  }, [activePath, meta, repoGroups, repos]);
  // 恢复完成前不能用空数组覆盖上次的页签列表。
  useEffect(() => {
    if (TEST_REPO || !sessionRestored) return;
    saveOpenRepos(repos.map((repo) => repo.path));
  }, [repos, sessionRestored]);

  // 打开页签的目录可能被移动或删除：定时 / 窗口重新可见时做一次轻量存在性探测，
  // 只标失效，不自动关闭页签；用户可通过页签右键修改目录。
  const openRepoPathsKey = repos.map((repo) => repo.path).join("\u0000");
  useEffect(() => {
    if (TEST_REPO) return;
    const paths = reposRef.current.map((repo) => repo.path);
    if (paths.length === 0) {
      setMissingPaths((prev) => prev.size === 0 ? prev : new Set());
      return;
    }
    let disposed = false;
    let checking = false;
    const check = async () => {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const statuses = await api.checkRepoPaths(paths);
        if (disposed) return;
        const next = new Set(statuses.filter((status) => !status.exists).map((status) => status.path));
        setMissingPaths((prev) => next.size === prev.size && [...next].every((path) => prev.has(path)) ? prev : next);
      } catch {
        // 探测失败时保留上次结论，避免网络盘短暂不可用导致所有页签闪感叹号。
      } finally { checking = false; }
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 15000);
    const visible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
    };
  }, [openRepoPathsKey]);

  const handleVisiblePathsChange = useCallback((paths: string[]) => {
    setVisibleTabPaths((prev) => prev.length === paths.length && prev.every((path, index) => path === paths[index]) ? prev : paths);
  }, []);

  /** 读取单个未聚焦可见仓库的轻量状态摘要；活动仓库由 RepoWorkspace 自己刷新。 */
  const refreshTabStatus = useCallback(async (path: string) => {
    if (!path || path === activePathRef.current) return;
    if (document.visibilityState !== "visible") return;
    if (missingPathsRef.current.has(path) || tabInFlightRef.current.has(path)) return;
    if (getRepoOperation(path) || metaRef.current[path]?.busy) return;
    tabInFlightRef.current.add(path);
    tabLastCheckedRef.current.set(path, Date.now());
    try {
      const summary = await api.getRepoStatusSummary(path);
      // 页签可能在读取期间被关闭 / 重定位；不要把过期摘要写回 store。
      if (!reposRef.current.some((repo) => repo.path === path)) return;
      publishTabStatus(path, {
        staged: summary.staged,
        unstaged: summary.unstaged,
        conflicted: summary.conflicted,
        ahead: summary.ahead,
        behind: summary.behind,
        hasUpstream: summary.hasUpstream,
        upstreamResolved: summary.upstreamResolved,
        headBranch: summary.headBranch,
        refsKnown: true,
      });
    } catch {
      // 后台读取失败不打扰用户；下一次兜底轮询重试。
    } finally {
      tabInFlightRef.current.delete(path);
    }
  }, []);

  // 后端监听范围始终等于“当前可见页签”；串行同步，避免快速切换分组时旧请求覆盖新范围。
  const syncTabWatchers = useCallback(async () => {
    const state = watcherSyncStateRef.current;
    if (state.running) { state.pending = true; return; }
    state.running = true;
    try {
      do {
        state.pending = false;
        const paths = autoRefreshRef.current && document.visibilityState === "visible" ? visibleTabPathsRef.current : [];
        try {
          const result = await api.setRepoWatchers(paths);
          watchedPathsRef.current = new Set(result.watched);
        } catch {
          // 监听不可用（网络盘 / 权限 / 平台限制）时退回轮询：未确认的路径按用户间隔刷新。
          watchedPathsRef.current = new Set();
        }
      } while (state.pending);
    } finally {
      state.running = false;
    }
  }, []);

  useEffect(() => {
    if (!sessionRestored) return;
    const wake = () => {
      if (document.visibilityState === "visible") tabLastCheckedRef.current.clear();
      void syncTabWatchers();
    };
    void syncTabWatchers();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [sessionRestored, settings.autoRefresh, syncTabWatchers, visibleTabPathsKey]);

  // 新出现的页签优先刷新一次；收起后重新展开也会立即补一轮。
  useEffect(() => {
    const previous = new Set(lastVisiblePathsRef.current);
    for (const path of visibleTabPaths) {
      if (!previous.has(path)) tabLastCheckedRef.current.delete(path);
    }
    lastVisiblePathsRef.current = visibleTabPaths;
  }, [visibleTabPaths]);

  // watcher 事件：未聚焦页签直接读摘要；活动工作区由 RepoWorkspace 自己重新读取完整状态。
  useEffect(() => {
    if (!sessionRestored || !settings.autoRefresh) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void onRepoChanged((event) => {
      if (disposed || document.visibilityState !== "visible") return;
      const path = event.path;
      if (!visibleTabPathsRef.current.includes(path)) return;
      if (path === activePathRef.current) { triggerRepoRefresh(path); return; }
      if (getRepoOperation(path) || metaRef.current[path]?.busy) return;
      tabLastCheckedRef.current.delete(path);
      void refreshTabStatus(path);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshTabStatus, sessionRestored, settings.autoRefresh]);

  // 兜底轮询：watcher 正常时只做低频保险；监听失败的仓库按用户设置的间隔轮询。
  useEffect(() => {
    if (!sessionRestored || !settings.autoRefresh) return;
    let disposed = false;
    let running = false;
    const tick = async () => {
      if (disposed || running || document.visibilityState !== "visible") return;
      const now = Date.now();
      const candidates = visibleTabPathsRef.current.filter((path) => {
        if (path === activePathRef.current) return false;
        if (missingPathsRef.current.has(path)) return false;
        if (getRepoOperation(path) || metaRef.current[path]?.busy) return false;
        const last = tabLastCheckedRef.current.get(path) ?? 0;
        // 未确认监听 / fallback 的仓库用用户间隔；已确认监听的仓库 60s 兜底即可。
        const interval = watchedPathsRef.current.has(path)
          ? 60_000
          : Math.max(settings.pollIntervalSeconds, 3) * 1000;
        return now - last >= interval;
      });
      if (candidates.length === 0) return;
      candidates.sort((a, b) => (tabLastCheckedRef.current.get(a) ?? 0) - (tabLastCheckedRef.current.get(b) ?? 0));
      running = true;
      try {
        await refreshTabStatus(candidates[0]);
      } finally {
        running = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [refreshTabStatus, sessionRestored, settings.autoRefresh, settings.pollIntervalSeconds, visibleTabPathsKey]);

  const notify = useCallback((repoPath: string, kind: Notice["kind"], message: string, details?: string, repoName?: string) => {
    const id = ++noticeId.current;
    setNotices((prev) => [...prev.slice(-99), { id, repoPath, repoName: repoName ?? repoPath.split(/[\\/]/).pop() ?? repoPath, kind, message, details }]);
  }, []);
  const dismissNotice = useCallback((id: number) => setNotices((prev) => prev.filter((notice) => notice.id !== id)), []);
  const clearNotices = useCallback(() => setNotices([]), []);
  // 已启用资源管理器菜单的用户升级后自动同步一次：旧版注册表级联菜单会迁移为
  // Shell 扩展 DLL，且 exe 路径随升级 / 移动自动刷新。
  const explorerMenuSynced = useRef(false);
  useEffect(() => {
    if (explorerMenuSynced.current) return;
    explorerMenuSynced.current = true;
    if (TEST_REPO || !settings.explorerContextMenuEnabled) return;
    void api.setExplorerContextMenuEnabled(
      true,
      explorerMenuItems(settings.explorerContextMenuPlacements),
      settings.explorerAlwaysShowAllCommands,
    ).catch((error) => notify("", "error", "同步资源管理器右键菜单失败", String(error)));
  }, [notify, settings.explorerAlwaysShowAllCommands, settings.explorerContextMenuEnabled, settings.explorerContextMenuPlacements]);

  const openRepo = useCallback(async (path: string, options?: { groupId?: string; alias?: string }): Promise<RepoInfo | null> => {
    const trimmed = path.trim();
    if (!trimmed || openingRef.current || recordActionRef.current || restoringRef.current) return null;
    const insertAfter = openInsertAfter;
    openingRef.current = true;
    setOpening(true);
    try {
      const info = await api.openRepo(trimmed);
      const targetRecorded = recordsRef.current.some((record) => record.path === info.path);
      const known = targetRecorded || recordsRef.current.some((record) => record.path === trimmed);
      const currentGroups = groupsRef.current;
      let nextGroups = trimmed !== info.path ? relocateRepoConfig(currentGroups, trimmed, info.path, targetRecorded) : currentGroups;
      if (!known) {
        const target = newRepositoryGroup(nextGroups, insertAfter ? groupForRepo(nextGroups, insertAfter) : undefined);
        nextGroups = setRepoGroup(nextGroups, info.path, target);
      }
      if (options?.groupId) nextGroups = setRepoGroup(nextGroups, info.path, options.groupId);
      if (options?.alias?.trim()) nextGroups = setRepoAlias(nextGroups, info.path, options.alias);
      nextGroups = rememberGroupActive(ensureGroupActive(nextGroups, groupForRepo(nextGroups, info.path)), info.path);
      groupsRef.current = nextGroups;
      setRepoGroups(nextGroups);
      const nextRecords = recordRepository(
        trimmed !== info.path ? relocateRepositoryRecord(recordsRef.current, trimmed, info) : recordsRef.current,
        info, true,
      );
      recordsRef.current = nextRecords;
      setRecords(nextRecords);
      setRecordErrors((prev) => {
        const next = { ...prev }; delete next[trimmed]; delete next[info.path]; return next;
      });
      const currentRepos = reposRef.current;
      if (!currentRepos.some((repo) => repo.path === info.path)) {
        const index = insertAfter ? currentRepos.findIndex((repo) => repo.path === insertAfter) : -1;
        const next = [...currentRepos];
        next.splice(index < 0 ? next.length : index + 1, 0, info);
        reposRef.current = next;
        setRepos(next);
      }
      activePathRef.current = info.path;
      setActivePath(info.path);
      rememberActive(info.path);
      setRecent((prev) => {
        const next = sanitizeRecentRepos([info.path, ...prev.filter((item) => item !== trimmed)]);
        try { if (!TEST_REPO) localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(next)); } catch { /* 当前会话继续使用 */ }
        return next;
      });
      setShowOpen(false);
      setOpenPath("");
      setOpenInsertAfter(null);
      setOpenGroupId("");
      setOpenAlias("");
      return info;
    } catch (e) {
      setRecordErrors((prev) => ({ ...prev, [trimmed]: String(e) }));
      notify(trimmed, "error", "无法打开仓库", String(e), "打开仓库");
      return null;
    } finally { openingRef.current = false; setOpening(false); }
  }, [notify, openInsertAfter]);

  const beginOpen = useCallback((prefill = "") => {
    setOpenInsertAfter(null);
    setOpenPath(prefill);
    setOpenGroupId("");
    setOpenAlias("");
    setShowOpen(true);
  }, []);

  const browseOpenPath = useCallback(async () => {
    try {
      const path = await pickDirectory("选择 Git 仓库目录");
      if (path) setOpenPath(path);
    } catch (error) {
      notify("", "error", "无法打开目录选择器", String(error));
    }
  }, [notify]);

  const beginOpenRightOf = useCallback((path: string) => {
    setOpenInsertAfter(path);
    setOpenPath("");
    setOpenGroupId("");
    setOpenAlias("");
    setShowOpen(true);
  }, []);

  const openFromDialog = useCallback((path = openPath) => {
    void openRepo(path, { groupId: openGroupId || undefined, alias: openAlias });
  }, [openRepo, openPath, openGroupId, openAlias]);

  const closeOpenDialog = useCallback(() => {
    if (opening) return;
    setShowOpen(false);
    setOpenInsertAfter(null);
    setOpenPath("");
    setOpenGroupId("");
    setOpenAlias("");
  }, [opening]);

  useEffect(() => {
    if (TEST_REPO) return;
    let alive = true;
    api.getExplorerIntegrationInfo().then((info) => { if (alive) setExplorerIntegrationSupported(info.supported); })
      .catch((error) => notify("", "error", "无法读取系统集成能力", String(error)));
    return () => { alive = false; };
  }, [notify]);

  // 拖放目录 / 仓库内文件即可打开仓库；多个路径按顺序打开，避免并发写页签列表。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void getCurrentWindow().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type !== "drop" || payload.paths.length === 0) return;
      void (async () => {
        for (const path of payload.paths) await openRepo(path);
      })();
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [openRepo]);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    const drain = async () => {
      try {
        const next = await api.takePendingLaunches();
        if (!alive || next.length === 0) return;
        launchQueueRef.current.push(...next);
        setLaunchTick((value) => value + 1);
      } catch (error) {
        if (alive) notify("", "error", "无法读取主窗口启动请求", String(error));
      }
    };
    void (async () => {
      const dispose = await listen("main-launch-available", () => { void drain(); });
      if (!alive) { dispose(); return; }
      unlisten = dispose;
      // 先订阅再排空，避免请求恰好落在“排空后、订阅前”的窗口期。
      await drain();
    })().catch((error) => {
      if (alive) notify("", "error", "无法订阅主窗口启动请求", String(error));
    });
    return () => { alive = false; unlisten?.(); };
  }, [notify]);

  useEffect(() => {
    if (!sessionRestored || opening || launchProcessingRef.current) return;
    const request = launchQueueRef.current.shift();
    if (!request) return;
    launchProcessingRef.current = true;
    setLaunchTick((value) => value + 1);
    void (async () => {
      if (request.action === "settings") { setShowSettings(true); return; }
      if (request.action === "clone") { setCloneParent(request.path); return; }
      if (request.action === "create-repository") { setCreateRepositoryPath(request.path); return; }
      if (!request.path) throw new Error("启动动作缺少目录参数");
      const info = await openRepo(request.path);
      if (!info) {
        if (request.action === "open-repository") beginOpen(request.path);
        return;
      }
      const launch = makeWorkspaceLaunch(request, info.path, ++launchActionIdRef.current);
      if (launch) setWorkspaceLaunch(launch);
    })().catch((error) => notify("", "error", "无法处理资源管理器启动动作", String(error)))
      .finally(() => {
        launchProcessingRef.current = false;
        setLaunchTick((value) => value + 1);
      });
  }, [beginOpen, notify, openRepo, opening, sessionRestored, launchTick]);

  const persistSettings = useCallback(async (next: typeof settings) => {
    // 每次应用 / 保存都重新注册已启用的菜单：应用升级后无需改动配置也能应用
    // 新的分组、图标与命令表；关闭菜单时同样走一次注销。
    if (next.explorerContextMenuEnabled || settings.explorerContextMenuEnabled) {
      if (TEST_REPO) throw new Error("测试模式不允许修改资源管理器菜单");
      await api.setExplorerContextMenuEnabled(
        next.explorerContextMenuEnabled,
        explorerMenuItems(next.explorerContextMenuPlacements),
        next.explorerAlwaysShowAllCommands,
      );
    }
    setSettings(next);
  }, [settings]);

  const saveSettingsDialog = useCallback(async (next: typeof settings) => {
    await persistSettings(next);
    setShowSettings(false);
  }, [persistSettings]);

  // 启动恢复上次打开的全部仓库页签；只取 RepoInfo，Git 数据等页签激活后再加载。
  useEffect(() => {
    if (restoreStartedRef.current) return;
    restoreStartedRef.current = true;

    if (TEST_REPO) {
      setSessionRestored(true);
      void openRepo(TEST_REPO);
      return;
    }

    const stored = loadOpenRepos();
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_REPO_KEY); } catch { /* localStorage 不可用 */ }
    const candidates = restoreCandidates(stored, last);
    if (candidates.length === 0) {
      if (activePathRef.current === null) rememberActive(null);
      setSessionRestored(true);
      setRestoring(false);
      return;
    }

    void (async () => {
      const restored: RepoInfo[] = [];
      const canonicalPaths = new Map<string, string>();
      const failed: { path: string; error: string }[] = [];
      for (const path of candidates) {
        try {
          const info = await api.openRepo(path);
          canonicalPaths.set(path, info.path);
          const targetRecorded = recordsRef.current.some((record) => record.path === info.path);
          if (!restored.some((repo) => repo.path === info.path)) restored.push(info);
          const nextRecords = recordRepository(
            path === info.path ? recordsRef.current : relocateRepositoryRecord(recordsRef.current, path, info), info, false,
          );
          recordsRef.current = nextRecords;
          setRecords(nextRecords);
          if (path !== info.path) {
            const nextGroups = relocateRepoConfig(groupsRef.current, path, info.path, targetRecorded);
            groupsRef.current = nextGroups;
            setRepoGroups(nextGroups);
          }
        } catch (error) {
          failed.push({ path, error: String(error) });
          setRecordErrors((prev) => ({ ...prev, [path]: String(error) }));
        }
      }
      const target = canonicalActivePath(restored.map((repo) => repo.path), last, canonicalPaths);
      setRecent((prev) => {
        const next = sanitizeRecentRepos(prev.map((path) => canonicalPaths.get(path) ?? path));
        try { if (!TEST_REPO) localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(next)); } catch { /* 当前会话继续 */ }
        return next;
      });
      if (restored.length > 0) {
        const merged = new Map(restored.map((repo) => [repo.path, repo] as const));
        for (const repo of reposRef.current) if (!merged.has(repo.path)) merged.set(repo.path, repo);
        const nextRepos = [...merged.values()];
        reposRef.current = nextRepos;
        setRepos(nextRepos);
        // 恢复不改变上次查看范围；失败项留在仓库记录中供重新定位。
        if (activePathRef.current === null) {
          const visibleTarget = pickVisibleActive(groupsRef.current, nextRepos, target);
          activePathRef.current = visibleTarget;
          setActivePath(visibleTarget);
          rememberActive(visibleTarget);
        }
      } else if (activePathRef.current === null) {
        rememberActive(null);
      }
      // 先更新页签，再解锁持久化，避免用旧列表覆盖保存值。
      setSessionRestored(true);
      setRestoring(false);
      if (failed.length > 0) {
        notify(failed[0].path, "error", `${failed.length} 个仓库页签无法恢复，已跳过`,
          failed.map(({ path, error }) => `${path}\n${error}`).join("\n\n"), "启动恢复");
      }
    })().catch((error) => {
      setSessionRestored(true);
      setRestoring(false);
      notify("", "error", "恢复仓库页签失败", String(error), "启动恢复");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shownRepos = useMemo(() => visibleRepos(repoGroups, repos), [repoGroups, repos]);
  // 恢复的页签先只挂载活动仓库，其余页签首次激活时才挂载并加载 Git 数据。
  const mounted = useMemo(
    () => new Set([...mountedPaths, ...(activePath ? [activePath] : [])]),
    [mountedPaths, activePath],
  );
  useEffect(() => {
    if (!activePath) return;
    setMountedPaths((prev) => prev.includes(activePath) ? prev : [...prev, activePath]);
  }, [activePath]);
  useEffect(() => {
    setMountedPaths((prev) => {
      const open = new Set(repos.map((repo) => repo.path));
      const next = prev.filter((path) => open.has(path));
      return next.length === prev.length ? prev : next;
    });
  }, [repos]);
  // 当前范围与组内活动记忆决定回退；切换到空组不自动打开成员。
  // activePath 为 null 是页签收起后「未聚焦」的明确状态，不能自动挑一个仓库回来。
  useEffect(() => {
    if (restoring || activePath === null || shownRepos.some((repo) => repo.path === activePath)) return;
    const fallback = pickVisibleActive(repoGroups, repos, activePath);
    if (fallback !== activePath) {
      activePathRef.current = fallback;
      setActivePath(fallback);
      rememberActive(fallback);
    }
  }, [activePath, repoGroups, repos, restoring, shownRepos]);
  useEffect(() => {
    if (!activePath || restoring || !shownRepos.some((repo) => repo.path === activePath)) return;
    setRepoGroups((prev) => rememberGroupActive(prev, activePath));
  }, [activePath, restoring, shownRepos]);

  const discardSessions = useCallback((paths: string[]) => {
    const removed = new Set(paths);
    for (const path of removed) {
      removeTabStatus(path);
      tabLastCheckedRef.current.delete(path);
    }
    const current = reposRef.current;
    const visible = visibleRepos(groupsRef.current, current);
    const index = visible.findIndex((repo) => repo.path === activePathRef.current);
    const next = current.filter((repo) => !removed.has(repo.path));
    reposRef.current = next;
    setRepos(next);
    setMeta((prev) => Object.fromEntries(Object.entries(prev).filter(([path]) => !removed.has(path))));
    if (activePathRef.current && removed.has(activePathRef.current)) {
      const remaining = visible.filter((repo) => !removed.has(repo.path));
      const fallback = remaining[Math.min(Math.max(index, 0), remaining.length - 1)]?.path ?? null;
      activePathRef.current = fallback;
      setActivePath(fallback);
      rememberActive(fallback);
      if (fallback) {
        const config = rememberGroupActive(groupsRef.current, fallback);
        groupsRef.current = config;
        setRepoGroups(config);
      }
    }
  }, []);

  const closeRepo = useCallback(async (path: string): Promise<boolean> => {
    if (closeActionRef.current || !reposRef.current.some((repo) => repo.path === path)) return false;
    closeActionRef.current = true;
    try {
      const state = metaRef.current[path] ?? EMPTY_META;
      if (state.busy || getRepoOperation(path)) {
        notify(path, "info", "当前仓库有操作进行中，完成后才能关闭");
        return false;
      }
      if (state.dirty && !await confirm({ title: "关闭含未保存内容的仓库？", body: "提交、冲突编辑或 Rebase 计划草稿尚未保存。关闭页签不会删除仓库或分类记录，但会丢弃这些界面草稿。", confirmLabel: "丢弃草稿并关闭", danger: true })) return false;
      if (metaRef.current[path]?.busy || getRepoOperation(path)) {
        notify(path, "info", "当前仓库有操作进行中，完成后才能关闭");
        return false;
      }
      discardSessions([path]);
      return true;
    } finally { closeActionRef.current = false; }
  }, [confirm, discardSessions, notify]);

  const closeRepos = useCallback(async (paths: string[]) => {
    if (closeActionRef.current) return;
    closeActionRef.current = true;
    try {
      const targets = reposRef.current.filter((repo) => paths.includes(repo.path));
      const blocked = targets.filter((repo) => metaRef.current[repo.path]?.busy || getRepoOperation(repo.path));
      const closable = targets.filter((repo) => !blocked.includes(repo));
      if (closable.length === 0) {
        if (blocked.length) notify("", "info", "所选仓库有操作进行中，完成后才能关闭");
        return;
      }
      const dirtyPaths = new Set(closable.filter((repo) => metaRef.current[repo.path]?.dirty).map((repo) => repo.path));
      const dirty = dirtyPaths.size > 0;
      const ok = await confirm({
        title: `关闭 ${closable.length} 个仓库页签？`,
        body: <div><p>只关闭打开会话，保留仓库列表中的条目与归属，不删除磁盘文件。{dirty && "未保存的界面草稿将被丢弃。"}</p>
          <pre className="confirm-file-list">{closable.map((repo) => displayRepoName(groupsRef.current, repo)).join("\n")}</pre>
          {blocked.length > 0 && <p>{blocked.length} 个正在操作的仓库将保留。</p>}</div>,
        confirmLabel: dirty ? "丢弃草稿并关闭" : "关闭页签", danger: dirty,
      });
      if (!ok) return;
      const blockedAfterConfirm = new Set(closeBlockedPaths(closable.map((repo) => repo.path), metaRef.current,
        (path) => !!getRepoOperation(path), dirtyPaths));
      const safe = closable.filter((repo) => !blockedAfterConfirm.has(repo.path));
      discardSessions(safe.map((repo) => repo.path));
      if (safe.length < closable.length) notify("", "info", "部分仓库状态已变化，已保留对应页签");
    } finally { closeActionRef.current = false; }
  }, [confirm, discardSessions, notify]);

  const closeOthers = useCallback(async (path: string) => {
    if (closeActionRef.current) return;
    closeActionRef.current = true;
    try {
      const targets = visibleRepos(groupsRef.current, reposRef.current).filter((repo) => repo.path !== path);
      const kept = targets.filter((repo) => metaRef.current[repo.path]?.busy || metaRef.current[repo.path]?.dirty || getRepoOperation(repo.path));
      const closable = targets.filter((repo) => !kept.includes(repo));
      if (kept.length > 0) {
        const ok = closable.length > 0 && await confirm({ title: `关闭当前范围的其它 ${closable.length} 个页签？`,
          body: <div><p>带草稿或正在操作的页签将保留：</p><pre className="confirm-file-list">{kept.map((repo) => displayRepoName(groupsRef.current, repo)).join("\n")}</pre></div>,
          confirmLabel: "关闭其它页签" });
        if (!ok) { notify(path, "info", "已保留带草稿或正在操作的页签"); return; }
      }
      const blockedAfterConfirm = new Set(closeBlockedPaths(closable.map((repo) => repo.path), metaRef.current,
        (repoPath) => !!getRepoOperation(repoPath), new Set()));
      discardSessions(closable.filter((repo) => !blockedAfterConfirm.has(repo.path)).map((repo) => repo.path));
      activePathRef.current = path;
      setActivePath(path);
      rememberActive(path);
      setRepoGroups((prev) => rememberGroupActive(prev, path));
    } finally { closeActionRef.current = false; }
  }, [confirm, discardSessions, notify]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector(".modal-backdrop, .context-menu")) return;
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const activateShown = (repo: (typeof shownRepos)[number]) => {
        activePathRef.current = repo.path;
        setActivePath(repo.path);
        rememberActive(repo.path);
        setRepoGroups((prev) => rememberGroupActive(prev, repo.path));
      };
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        setShowPalette(true);
      } else if (event.key.toLowerCase() === "o") {
        event.preventDefault();
        beginOpen(activePath ?? "");
      } else if (event.key.toLowerCase() === "w" && activePath) {
        event.preventDefault();
        void closeRepo(activePath);
      } else if (!event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
        const target = shownRepos[Number(event.key) - 1];
        if (!target) return;
        event.preventDefault();
        activateShown(target);
      } else if (event.key === "Tab" && shownRepos.length > 0) {
        event.preventDefault();
        const index = shownRepos.findIndex((r) => r.path === activePath);
        const next = (index + (event.shiftKey ? -1 : 1) + shownRepos.length) % shownRepos.length;
        activateShown(shownRepos[next]);
      } else if (event.key === ",") {
        event.preventDefault();
        setShowSettings(true);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [activePath, beginOpen, closeRepo, shownRepos]);

  const updateMeta = useCallback((path: string, value: SessionMeta) => {
    setMeta((prev) => {
      const old = prev[path];
      if (old && old.busy === value.busy && old.dirty === value.dirty && old.conflictCount === value.conflictCount && old.loading === value.loading && old.error === value.error) return prev;
      return { ...prev, [path]: value };
    });
  }, []);

  const activateRepo = useCallback((path: string, global = false) => {
    const current = groupsRef.current;
    const next = rememberGroupActive(global ? selectGroup(current, groupForRepo(current, path))
      : ensureGroupActive(current, groupForRepo(current, path)), path);
    groupsRef.current = next;
    setRepoGroups(next);
    activePathRef.current = path;
    setActivePath(path);
    rememberActive(path);
    const repo = reposRef.current.find((item) => item.path === path);
    if (repo) {
      const nextRecords = recordRepository(recordsRef.current, repo, true);
      recordsRef.current = nextRecords;
      setRecords(nextRecords);
    }
  }, []);

  const clearActive = useCallback(() => {
    activePathRef.current = null;
    setActivePath(null);
    rememberActive(null);
  }, []);

  /**
   * 修改打开页签的仓库目录：校验新目录后原位替换页签，并迁移归组、别名、持久记录与最近列表。
   * `directory` 由组管理器输入框传入；为空时回退到系统目录选择（页签右键入口）。
   * 目标路径已在列表 / 已打开时先确认合并；旧页签的未保存草稿需确认丢弃。
   */
  const relocateOpenRepo = useCallback(async (path: string, directory?: string): Promise<DirectoryChangeResult> => {
    const busyMessage = "当前仓库有操作进行中，完成后才能修改目录";
    if (recordActionRef.current || openingRef.current || closeActionRef.current || restoring) {
      return { ok: false, error: "另一个仓库操作正在进行，请稍后重试" };
    }
    const current = reposRef.current.find((repo) => repo.path === path);
    if (!current) return { ok: false };
    const state = metaRef.current[path] ?? EMPTY_META;
    if (state.busy || getRepoOperation(path)) {
      notify(path, "info", busyMessage, undefined, current.name);
      return { ok: false, error: busyMessage };
    }
    recordActionRef.current = true;
    setRecordBusy(true);
    try {
      if (state.dirty && !await confirm({
        title: "修改含未保存内容的仓库目录？",
        body: "修改目录会关闭当前页签并以新目录重新打开，未保存的界面草稿将丢弃；不会删除磁盘文件。",
        confirmLabel: "丢弃草稿并继续", danger: true,
      })) return { ok: false };
      const selected = directory?.trim() ? directory.trim() : await pickDirectory("选择新的 Git 仓库目录");
      if (!selected) return { ok: false };
      if (metaRef.current[path]?.busy || getRepoOperation(path)) {
        notify(path, "info", busyMessage, undefined, current.name);
        return { ok: false, error: busyMessage };
      }
      const info = await api.openRepo(selected);
      if (info.path === path) {
        notify(path, "info", "新目录与原仓库路径相同，未做修改", undefined, current.name);
        return { ok: true };
      }
      const targetOpen = reposRef.current.some((repo) => repo.path === info.path);
      const targetRecorded = recordsRef.current.some((record) => record.path === info.path);
      if (targetOpen || targetRecorded) {
        const ok = await confirm({
          title: targetOpen ? "合并到已打开的仓库？" : "合并到列表中的已有仓库？",
          body: "目标目录已在应用中。保留目标仓库的归属与别名，移除旧路径条目；不会删除磁盘文件。",
          confirmLabel: "合并条目",
        });
        if (!ok) return { ok: false };
      }
      const wasActive = activePathRef.current === path;
      const nextRecords = relocateRepositoryRecord(recordsRef.current, path, info);
      recordsRef.current = nextRecords;
      setRecords(nextRecords);
      const nextGroups = relocateRepoConfig(groupsRef.current, path, info.path, targetOpen || targetRecorded);
      groupsRef.current = nextGroups;
      setRepoGroups(nextGroups);
      setRecordErrors((prev) => { const errors = { ...prev }; delete errors[path]; delete errors[info.path]; return errors; });
      setRecent((prev) => {
        const nextRecent = sanitizeRecentRepos(prev.map((item) => item === path ? info.path : item));
        try { if (!TEST_REPO) localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(nextRecent)); } catch { /* 当前会话继续使用 */ }
        return nextRecent;
      });
      setMeta((prev) => {
        if (!Object.hasOwn(prev, path)) return prev;
        const next = { ...prev };
        delete next[path];
        return next;
      });
      removeTabStatus(path);
      tabLastCheckedRef.current.delete(path);
      setMountedPaths((prev) => [...new Set(prev.map((item) => item === path ? info.path : item))]);
      const nextRepos = targetOpen
        ? reposRef.current.filter((repo) => repo.path !== path)
        : reposRef.current.map((repo) => repo.path === path ? info : repo);
      reposRef.current = nextRepos;
      setRepos(nextRepos);
      setMissingPaths((prev) => {
        if (!prev.has(path) && !prev.has(info.path)) return prev;
        const next = new Set(prev);
        next.delete(path);
        next.delete(info.path);
        return next;
      });
      if (wasActive) activateRepo(info.path, true);
      notify(info.path, "success", targetOpen ? "已合并到目标仓库" : "已修改仓库目录", info.path, current.name);
      return { ok: true };
    } catch (error) {
      const details = String(error);
      notify(path, "error", "无法修改仓库目录", details, current.name);
      return { ok: false, error: details };
    } finally {
      recordActionRef.current = false;
      setRecordBusy(false);
    }
  }, [activateRepo, confirm, notify, restoring]);

  const openRecorded = useCallback(async (path: string): Promise<boolean> => {
    if (reposRef.current.some((repo) => repo.path === path)) {
      activateRepo(path, true);
      return true;
    }
    const info = await openRepo(path);
    if (!info) return false;
    activateRepo(info.path, true);
    return true;
  }, [activateRepo, openRepo]);

  const addRecorded = useCallback(async (groupId: string) => {
    if (recordActionRef.current || openingRef.current || restoring) return;
    recordActionRef.current = true;
    setRecordBusy(true);
    try {
      const path = await pickDirectory("添加 Git 仓库到列表");
      if (!path) return;
      const info = await api.openRepo(path);
      const targetRecorded = recordsRef.current.some((record) => record.path === info.path);
      const known = targetRecorded || recordsRef.current.some((record) => record.path === path);
      let config = relocateRepoConfig(groupsRef.current, path, info.path, targetRecorded);
      if (!known) config = setRepoGroup(config, info.path, groupId);
      groupsRef.current = config;
      setRepoGroups(config);
      const next = recordRepository(relocateRepositoryRecord(recordsRef.current, path, info), info, false);
      recordsRef.current = next;
      setRecords(next);
      setRecordErrors((prev) => { const errors = { ...prev }; delete errors[path]; delete errors[info.path]; return errors; });
    } catch (error) { notify("", "error", "无法添加仓库", String(error)); }
    finally { recordActionRef.current = false; setRecordBusy(false); }
  }, [notify, restoring]);

  const removeRecorded = useCallback(async (paths: string[]) => {
    if (recordActionRef.current || openingRef.current || closeActionRef.current || restoring) return;
    const targets = recordsRef.current.filter((record) => paths.includes(record.path));
    if (targets.length === 0) return;
    recordActionRef.current = true;
    closeActionRef.current = true;
    setRecordBusy(true);
    try {
      const blocked = targets.filter((record) => metaRef.current[record.path]?.busy || getRepoOperation(record.path));
      if (blocked.length > 0) {
        notify(blocked[0].path, "info", "所选仓库有操作进行中，完成后才能从列表移除");
        return;
      }
      const dirtyPaths = new Set(targets.filter((record) => metaRef.current[record.path]?.dirty).map((record) => record.path));
      const dirty = dirtyPaths.size > 0;
      const opened = targets.filter((record) => reposRef.current.some((repo) => repo.path === record.path));
      const ok = await confirm({ title: `从列表移除 ${targets.length} 个仓库？`,
        body: <div><p>仅移除应用中的记录、归属与别名，不删除磁盘仓库。{opened.length > 0 && `同时关闭 ${opened.length} 个打开页签。`}{dirty && "未保存的界面草稿将被丢弃。"}</p>
          <pre className="confirm-file-list">{targets.map((record) => repositoryName(record, groupsRef.current)).join("\n")}</pre></div>,
        confirmLabel: dirty ? "丢弃草稿、关闭并从列表移除" : opened.length ? "关闭并从列表移除" : "从列表移除", danger: true });
      if (!ok) return;
      if (closeBlockedPaths(targets.map((record) => record.path), metaRef.current,
        (path) => !!getRepoOperation(path), dirtyPaths).length > 0) {
        notify("", "info", "仓库状态已变化，未从列表移除，请重新确认");
        return;
      }
      const removedPaths = targets.map((record) => record.path);
      const removed = new Set(removedPaths);
      discardSessions(removedPaths);
      const config = groupsRef.current;
      const nextConfig = { ...config,
        assignments: Object.fromEntries(Object.entries(config.assignments).filter(([path]) => !removed.has(path))),
        aliases: Object.fromEntries(Object.entries(config.aliases).filter(([path]) => !removed.has(path))),
        lastActivePathByGroup: Object.fromEntries(Object.entries(config.lastActivePathByGroup).filter(([, path]) => !removed.has(path))),
      };
      groupsRef.current = nextConfig;
      setRepoGroups(nextConfig);
      const next = removeRepositoryRecords(recordsRef.current, removedPaths);
      recordsRef.current = next;
      setRecords(next);
      setRecordErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([path]) => !removed.has(path))));
      setRecent((prev) => {
        const nextRecent = prev.filter((path) => !removed.has(path));
        try { if (!TEST_REPO) localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(nextRecent)); } catch { /* 当前会话继续 */ }
        return nextRecent;
      });
    } finally { recordActionRef.current = false; closeActionRef.current = false; setRecordBusy(false); }
  }, [confirm, discardSessions, notify, restoring]);

  const relocateRecorded = useCallback(async (path: string, directory?: string): Promise<DirectoryChangeResult> => {
    if (recordActionRef.current || openingRef.current || closeActionRef.current || restoring) {
      return { ok: false, error: "另一个仓库操作正在进行，请稍后重试" };
    }
    if (reposRef.current.some((repo) => repo.path === path)) {
      const message = "请先关闭仓库页签，再修改目录";
      notify(path, "info", message);
      return { ok: false, error: message };
    }
    recordActionRef.current = true;
    setRecordBusy(true);
    try {
      const selected = directory?.trim() ? directory.trim() : await pickDirectory("设置 Git 仓库目录");
      if (!selected) return { ok: false };
      const info = await api.openRepo(selected);
      if (info.path === path) {
        notify(path, "info", "目录未变化", undefined, info.name);
        return { ok: true };
      }
      const targetRecorded = recordsRef.current.some((record) => record.path === info.path);
      if (targetRecorded) {
        const ok = await confirm({ title: "合并到列表中的已有仓库？", body: "目标目录已在列表中。保留目标仓库的归属与别名，移除旧路径条目；不会删除磁盘文件。", confirmLabel: "合并条目" });
        if (!ok) return { ok: false };
      }
      const next = relocateRepositoryRecord(recordsRef.current, path, info);
      recordsRef.current = next;
      setRecords(next);
      const config = relocateRepoConfig(groupsRef.current, path, info.path, targetRecorded);
      groupsRef.current = config;
      setRepoGroups(config);
      setRecordErrors((prev) => { const errors = { ...prev }; delete errors[path]; delete errors[info.path]; return errors; });
      setRecent((prev) => {
        const nextRecent = sanitizeRecentRepos(prev.map((item) => item === path ? info.path : item));
        try { if (!TEST_REPO) localStorage.setItem(RECENT_REPOS_KEY, JSON.stringify(nextRecent)); } catch { /* 当前会话继续 */ }
        return nextRecent;
      });
      notify(info.path, "success", "已设置仓库目录", info.path, info.name);
      return { ok: true };
    } catch (error) {
      const details = String(error);
      setRecordErrors((prev) => ({ ...prev, [path]: details }));
      notify(path, "error", "无法设置仓库目录", details);
      return { ok: false, error: details };
    } finally { recordActionRef.current = false; setRecordBusy(false); }
  }, [confirm, notify, restoring]);

  /** 组管理器「设置目录…」：打开页签走原位重绑定，未打开记录走记录迁移。 */
  const setRepoDirectory = useCallback(async (path: string, directory: string): Promise<DirectoryChangeResult> => (
    reposRef.current.some((repo) => repo.path === path)
      ? relocateOpenRepo(path, directory)
      : relocateRecorded(path, directory)
  ), [relocateOpenRepo, relocateRecorded]);

  const manageGroups = useCallback((groupId?: string) => {
    setManagerGroupId(groupId);
    setShowGroupManager(true);
  }, []);

  // 全局命令：应用级动作与所有已打开仓库的切换；仓库内动作由 RepoWorkspace 注册。
  useEffect(() => {
    const commands: Command[] = [
      { id: "app.open-repo", title: "打开仓库…", group: "应用", shortcut: "Ctrl+O", keywords: ["open", "repository"], run: () => beginOpen() },
      { id: "app.clone", title: "克隆仓库…", group: "应用", keywords: ["clone"], run: () => setCloneParent("") },
      { id: "app.create", title: "新建仓库…", group: "应用", keywords: ["create", "init"], run: () => setCreateRepositoryPath("") },
      { id: "app.settings", title: "设置…", group: "应用", shortcut: "Ctrl+,", keywords: ["settings", "preferences"], run: () => setShowSettings(true) },
      { id: "app.groups", title: "组管理器…", group: "应用", keywords: ["group", "tab", "组管理", "仓库管理"], run: () => manageGroups() },
      { id: "app.find-repository", title: "查找仓库…", group: "应用", keywords: ["repository", "search", "查找"], run: () => setShowRepositorySearch(true) },
      { id: "app.close-tab", title: "关闭当前仓库页签", group: "应用", shortcut: "Ctrl+W", enabled: !!activePath, run: () => { if (activePath) void closeRepo(activePath); } },
    ];
    for (const record of records) {
      const opened = repos.some((repo) => repo.path === record.path);
      commands.push({
        id: `app.switch:${record.path}`,
        title: `${opened ? "切换到" : "打开"} ${repositoryName(record, repoGroups)}`,
        group: "仓库",
        keywords: [record.path, record.name, repoGroups.groups.find((group) => group.id === groupForRepo(repoGroups, record.path))?.name ?? ""],
        enabled: record.path !== activePath && !opening && !restoring && !recordBusy,
        run: () => { void openRecorded(record.path); },
      });
    }
    registerCommands("app", commands);
    return () => unregisterCommands("app");
  }, [activePath, beginOpen, closeRepo, manageGroups, openRecorded, opening, recordBusy, records, repoGroups, repos, restoring]);

  const updateRepoGroups = useCallback((next: RepoGroupConfig) => {
    groupsRef.current = next;
    setRepoGroups(next);
    const fallback = pickVisibleActive(next, reposRef.current, activePathRef.current);
    activePathRef.current = fallback;
    setActivePath(fallback);
    rememberActive(fallback);
  }, []);

  // Alt+1…9 选中当前显示顺序下的第 N 个组（群组模式按分组段顺序，钉组模式按固定组顺序）；
  // Alt+0 始终是未分组；不改变组的归属或固定状态。
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (document.querySelector(".modal-backdrop, .context-menu")) return;
      if ((event.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true']")) return;
      let digit: number | null = null;
      if (/^[0-9]$/.test(event.key)) digit = Number(event.key);
      else if (/^Digit[0-9]$/.test(event.code)) digit = Number(event.code.slice(5));
      else if (/^Numpad[0-9]$/.test(event.code)) digit = Number(event.code.slice(6));
      if (digit === null) return;
      const config = groupsRef.current;
      const groupId = groupForShortcut(config, digit, settings.groupNavMode);
      if (!groupId) return;
      event.preventDefault();
      updateRepoGroups(selectGroup(config, groupId));
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [settings.groupNavMode, updateRepoGroups]);

  // 页签栏可能只显示部分分组；只重排可见页签占用的槽位，隐藏页签保持原位。
  const reorderRepos = useCallback((orderedVisiblePaths: string[]) => {
    setRepos((prev) => {
      const visible = new Set(orderedVisiblePaths);
      const currentVisible = prev.filter((repo) => visible.has(repo.path));
      if (currentVisible.length !== orderedVisiblePaths.length) return prev;
      if (orderedVisiblePaths.some((path) => !currentVisible.some((repo) => repo.path === path))) return prev;
      const byPath = new Map(prev.map((repo) => [repo.path, repo]));
      const queue = [...orderedVisiblePaths];
      const next = prev.map((repo) => visible.has(repo.path) ? byPath.get(queue.shift()!)! : repo);
      return next.some((repo, index) => repo !== prev[index]) ? next : prev;
    });
  }, []);

  // 群组模式页签按分组渲染：只重排该组占用的槽位，其它组保持原位。
  const reorderGroupRepos = useCallback((groupId: string, orderedPaths: string[]) => {
    setRepos((prev) => {
      const byPath = new Map(prev.map((repo) => [repo.path, repo]));
      const replacement = orderedPaths.map((path) => byPath.get(path)).filter((repo): repo is RepoInfo => !!repo);
      if (replacement.length !== orderedPaths.length) return prev;
      const next = replaceFiltered(prev, replacement, (repo) => groupForRepo(groupsRef.current, repo.path) === groupId);
      return next.some((repo, index) => repo !== prev[index]) ? next : prev;
    });
  }, []);

  // 群组模式拖动分组段：只重排可见组槽位，避免把隐藏组挤出原位。
  const reorderVisibleGroups = useCallback((orderedGroupIds: string[]) => {
    updateRepoGroups(reorderGroupSlots(groupsRef.current, orderedGroupIds));
  }, [updateRepoGroups]);

  // 窗口关闭保护：任一仓库有未保存草稿或写操作进行中时需确认。
  const allowCloseRef = useRef(false);
  const closeWindow = useCallback(async () => {
    const entries = Object.entries(metaRef.current);
    const anyDirty = hasDirtyDialogs() || entries.some(([, m]) => m.dirty);
    const anyBusy = lifecycleBusy || entries.some(([, m]) => m.busy);
    if (anyBusy && !anyDirty) { notify(activePath ?? "", "info", "有仓库操作进行中，完成后才能关闭窗口"); return; }
    if (anyDirty || anyBusy) {
      const ok = await confirm({ title: "关闭应用？", body: "有仓库存在未保存草稿、弹窗输入或正在执行的操作。关闭窗口会丢弃界面草稿与弹窗输入（不会删除仓库），进行中的 Git 写操作可能在后台完成。", confirmLabel: "退出", danger: true });
      if (!ok) return;
    }
    try { await flushWindowState(); } catch { /* 状态保存失败不阻止退出 */ }
    allowCloseRef.current = true;
    try {
      await getCurrentWindow().close();
    } catch (error) {
      allowCloseRef.current = false;
      notify(activePath ?? "", "error", "无法关闭窗口", String(error));
    }
  }, [activePath, confirm, notify, lifecycleBusy, flushWindowState]);

  // 兜底：系统途径关窗（Alt+F4 等）同样拦截；确认后放行避免循环。
  useEffect(() => {
    let guarding = false;
    const unlisten = getCurrentWindow().onCloseRequested((event) => {
      if (allowCloseRef.current) return;
      // Tauri 会在异步处理器结束后自动 destroy；所有系统关闭都先拦截再统一保存状态。
      event.preventDefault();
      if (guarding) return;
      guarding = true;
      void closeWindow().finally(() => { guarding = false; });
    });
    return () => { void unlisten.then((f) => f()); };
  }, [closeWindow]);

  return (
    <div className="app">
      <TitleBar
        repos={shownRepos}
        activePath={activePath}
        meta={meta}
        missingPaths={missingPaths}
        repoGroups={repoGroups}
        onActivate={activateRepo}
        onClearActive={clearActive}
        onClose={(path) => void closeRepo(path)}
        onCloseOthers={(path) => closeOthers(path)}
        onOpen={() => beginOpen()}
        onClone={() => setCloneParent("")}
        onCreate={() => setCreateRepositoryPath("")}
        onCommandPalette={() => setShowPalette(true)}
        onOpenRightOf={beginOpenRightOf}
        onSettings={() => setShowSettings(true)}
        onCopyPath={(path) => { void navigator.clipboard?.writeText(path).then(() => notify(path, "success", "已复制仓库路径")); }}
        onReveal={(path) => { void api.revealPath(path).catch((e) => notify(path, "error", "无法打开文件管理器", String(e))); }}
        onRelocate={(path) => { void relocateOpenRepo(path); }}
        onReorderRepo={reorderRepos}
        onReorderGroupRepos={reorderGroupRepos}
        onReorderGroups={reorderVisibleGroups}
        groupNavMode={settings.groupNavMode}
        restoringTabs={restoring}
        onRepoGroupsChange={updateRepoGroups}
        onSetRepoAlias={(path, alias) => updateRepoGroups(setRepoAlias(repoGroups, path, alias))}
        onSetRepoGroup={(path, groupId) => updateRepoGroups(setRepoGroup(repoGroups, path, groupId))}
        onManageRepoGroups={manageGroups}
        onSearchRepositories={() => setShowRepositorySearch(true)}
        onCloseWindow={() => void closeWindow()}
        recentRepos={recent}
        onOpenRecent={(path) => { void openRepo(path); }}
        onVisiblePathsChange={handleVisiblePathsChange}
      />
      {repos.filter((repo) => mounted.has(repo.path)).map((repo) => (
        <div className={`repo-host${repo.path === activePath ? " active" : ""}`} key={repo.path} aria-hidden={repo.path !== activePath}>
          <RepoWorkspace
            repo={repo}
            active={repo.path === activePath}
            settings={settings}
            layout={workspaceLayout}
            setLayout={setWorkspaceLayout}
            onSettings={() => setShowSettings(true)}
            onNotify={(kind, message, details) => notify(repo.path, kind, message, details, repo.name)}
            onMeta={(value) => updateMeta(repo.path, value)}
            onOpenRepo={(path) => { void openRepo(path); }}
            onCloseRepo={() => { void closeRepo(repo.path); }}
            launchAction={workspaceLaunch?.path === repo.path ? workspaceLaunch : null}
            onLaunchActionConsumed={() => setWorkspaceLaunch((current) => current?.path === repo.path ? null : current)}
          />
        </div>
      ))}
      {restoring && repos.length === 0 && <div className="welcome-screen">
        <Icon name="history" size={42} />
        <h1>正在恢复上次打开的仓库…</h1>
        <p>仅加载当前活动页签，其余页签切换时再读取数据。</p>
      </div>}
      {!restoring && activePath === null && shownRepos.length > 0 && <div className="welcome-screen">
        <Icon name="repository" size={42} />
        <h1>未聚焦仓库</h1>
        <p>没有可聚焦的仓库页签。展开已收起的分组，或点击一个页签继续。</p>
      </div>}
      {!restoring && shownRepos.length === 0 && repoGroups.view.kind !== "all-open" && <div className="welcome-screen">
        <Icon name="group" size={42} />
        <h1>{repoGroups.view.kind === "none" ? "未选择仓库分组" : "当前分组里还没有打开的仓库"}</h1>
        <p>{repoGroups.view.kind === "none"
          ? "在顶部栏选择一个分组，或打开组管理器挑选要显示的仓库。"
          : "从分组中选择仓库打开，或添加新的仓库。切换分组不会关闭其它仓库。"}</p>
        <div className="welcome-actions">
          <button className="primary" onClick={() => manageGroups(repoGroups.view.kind === "group" ? repoGroups.view.groupId : undefined)}><Icon name="group" />{repoGroups.view.kind === "none" ? "打开组管理器…" : "打开分组中的仓库…"}</button>
          <button onClick={() => setShowRepositorySearch(true)}><Icon name="search" />查找仓库</button>
          <button onClick={() => beginOpen()}><Icon name="plus" />打开仓库</button>
        </div>
      </div>}
      {repos.length === 0 && !restoring && repoGroups.view.kind === "all-open" && <div className="welcome-screen">
        <Icon name="branch" size={42} />
        <h1>Git Extensions</h1>
        <p>打开一个本地 Git 仓库，开始查看历史或提交变更。</p>
        <div className="welcome-actions">
          <button className="primary" onClick={() => beginOpen()}><Icon name="plus" />打开仓库</button>
          <button onClick={() => setCloneParent("")}><Icon name="fetch" />克隆仓库</button>
          <button onClick={() => setCreateRepositoryPath("")}><Icon name="folder" />新建仓库</button>
        </div>
        {recent.length > 0 && <div className="welcome-recent">
          <span className="section-label">最近打开</span>
          {recent.slice(0, 6).map((path) => <button key={path} title={path} onClick={() => void openRepo(path)}><Icon name="history" size={13} /><span>{path}</span></button>)}
        </div>}
      </div>}
      {showGroupManager && <RepoGroupsDialog config={repoGroups} records={records} repos={repos}
        activePath={activePath} meta={meta} errors={recordErrors} busy={opening || recordBusy || restoring}
        groupNavMode={settings.groupNavMode}
        initialGroupId={managerGroupId} onChange={updateRepoGroups} onClose={() => setShowGroupManager(false)}
        onOpen={openRecorded} onAdd={addRecorded} onCloseRepos={closeRepos} onRemove={removeRecorded} onSetDirectory={setRepoDirectory} />}
      {showRepositorySearch && <RepositorySearchDialog config={repoGroups} records={records} repos={repos}
        activePath={activePath} errors={recordErrors} busy={opening || recordBusy || restoring}
        onClose={() => setShowRepositorySearch(false)} onOpen={openRecorded} onRemove={removeRecorded} onRelocate={async (path) => { await relocateRecorded(path); }} />}
      {showOpen && <Dialog title="打开 Git 仓库" onClose={closeOpenDialog} busy={opening} footer={<>
        <button disabled={opening} onClick={closeOpenDialog}>取消</button>
        <button className="primary" disabled={opening || !openPath.trim()} onClick={() => openFromDialog()}>{opening ? "打开中…" : "打开"}</button>
      </>}>
        <label className="field-label">仓库路径
          <div className="path-input-row">
            <input data-autofocus className="repo-path-input" placeholder="C:\path\to\project" value={openPath} onChange={(e) => setOpenPath(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") openFromDialog(); }} />
            <button type="button" disabled={opening} onClick={() => void browseOpenPath()}>浏览…</button>
          </div>
        </label>
        <div className="open-repo-options">
          <label className="field-label">所属分组
            <select value={openGroupId} disabled={opening} onChange={(e) => setOpenGroupId(e.target.value)}>
              <option value="">自动（保留现有归属）</option>
              {repoGroups.groups.map((group) => <option key={group.id} value={group.id}>{group.id === DEFAULT_GROUP_ID ? "未分组" : group.name}</option>)}
            </select>
          </label>
          <label className="field-label">页签显示名
            <input placeholder="留空沿用仓库名或现有别名" maxLength={40} value={openAlias} disabled={opening}
              onChange={(e) => setOpenAlias(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") openFromDialog(); }} />
          </label>
        </div>
        <p className="panel-hint">分组选「自动」时保留仓库现有归属；显示名留空不会改动已有别名。</p>
        {recent.length > 0 && <div className="recent-repos"><div className="section-label">最近打开</div>{recent.map((path) => <button key={path} onClick={() => setOpenPath(path)} onDoubleClick={() => openFromDialog(path)} title={`${path}（双击直接打开）`}><Icon name="history" /><span>{path}</span></button>)}</div>}
      </Dialog>}
      {showSettings && <SettingsDialog settings={settings} explorerIntegrationSupported={!TEST_REPO && explorerIntegrationSupported} onSave={saveSettingsDialog} onApply={persistSettings} onClose={() => setShowSettings(false)} />}
      {showPalette && <CommandPalette onClose={() => setShowPalette(false)} />}
      {cloneParent !== null && <CloneDialog initialParent={cloneParent} onOpen={openRepo} onClose={() => setCloneParent(null)} onBusyChange={setLifecycleBusy} />}
      {createRepositoryPath !== null && <CreateRepositoryDialog initialPath={createRepositoryPath} onOpen={openRepo} onClose={() => setCreateRepositoryPath(null)} onBusyChange={setLifecycleBusy} onMessage={(text) => notify(createRepositoryPath, "info", text)} />}
      <NotificationCenter notices={notices} onDismiss={dismissNotice} onClear={clearNotices} />
    </div>
  );
}

export default function App({ initialLaunches = [] }: { initialLaunches?: LaunchRequest[] }) {
  return <ConfirmProvider><AppShell initialLaunches={initialLaunches} /></ConfirmProvider>;
}
