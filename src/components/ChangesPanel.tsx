import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { api } from "../api";
import { buildFileTreeRows, extractHunkPatch, fileRowIndent, rangeSelection } from "../viewState";
import type { FileTreeRow } from "../viewState";
import { useRepoBusy } from "../useRepoBusy";
import type { FileDiff, StatusEntry, StatusSnapshot } from "../types";
import DiffView from "./DiffView";
import type { FileAction, WorktreeEditing } from "./DiffView";
import FileListViewControl, { useChangesViewMode } from "./FileListViewControl";
import OperationProgress from "./OperationProgress";
import type { OperationPhase } from "./OperationProgress";
import IgnorePathDialog from "../explorer/IgnorePathDialog";
import ContextMenu from "../ui/ContextMenu";
import SplitHandle from "../ui/SplitHandle";
import Icon from "../ui/Icon";
import InlineError from "../ui/InlineError";
import { splitFilePath, TreeDisclosure, TreeFolderIcon, TreeIndents } from "../ui/FileTree";
import { useConfirm } from "../ui/Confirm";

interface Props {
  repoPath: string;
  status: StatusSnapshot;
  width: number;
  conflictCount: number;
  onWidth: (width: number) => void;
  /** 未暂存 / 已暂存列表的分割比例（0.15–0.85）；不传时固定 50/50。 */
  listSplit?: number;
  onListSplit?: (split: number) => void;
  onRefresh: (historyChanged?: boolean) => void;
  refreshVersion: number;
  setMessage: (msg: string) => void;
  highlightEnabled?: boolean;
  onFileAction?: (action: FileAction, file: FileDiff) => void;
  onPathAction: (action: "open" | "reveal" | "copy-path", path: string) => void;
  onDiscard: (paths: string[], untracked: boolean) => void;
  onOpenConflict: () => void;
  onDirtyChange: (dirty: boolean) => void;
  focusCommitSignal?: number;
  /** 工作区读取失败时保留旧列表并在顶部显示错误，不伪装成空仓库。 */
  error?: string;
  /** Explorer 文件入口：只预选并预览该文件，不自动暂存或还原。 */
  initialPath?: string | null;
  /** Explorer 目录入口：只展示并提交该目录下的变更（仓库根为 null）。 */
  scopePath?: string | null;
}

type Side = "staged" | "unstaged";
type MenuTarget = { x: number; y: number; side: Side }
  & ({ kind: "file"; entry: StatusEntry } | { kind: "dir"; dir: string });
type IgnoreTarget = { relativePath: string; scope: "file" | "directory"; initialPattern?: string };
/** 未暂存工作区文件：Diff 新侧直接编辑，保存写回工作区。 */
type WorktreeFile = { path: string; content: string; baseline: string; fingerprint: string };

function sameDiff(a: FileDiff, b: FileDiff): boolean {
  return a.path === b.path && a.oldPath === b.oldPath && a.status === b.status
    && a.isBinary === b.isBinary && a.truncated === b.truncated && a.patch === b.patch;
}


const CHANGE_ROW_HEIGHT = 27;
const CHANGE_LIST_OVERSCAN = 6;

interface ChangeListData {
  scopedEntries: StatusEntry[];
  rows: FileTreeRow<StatusEntry>[];
  visibleFiles: StatusEntry[];
  rowIndexByPath: Map<string, number>;
}

/** 只按输入变化重算筛选 / 排序 / 目录树；大仓库（上万文件）不能每次渲染都重建。 */
function buildChangeListData(
  entries: StatusEntry[],
  scopePath: string | null,
  filter: string,
  viewMode: string,
  collapsed: ReadonlySet<string>,
): ChangeListData {
  const inScope = (path: string) => !scopePath || path === scopePath || path.startsWith(`${scopePath}/`);
  const scopedEntries = entries.filter((entry) => inScope(entry.path));
  const query = filter.trim().toLowerCase();
  const filtered = query ? scopedEntries.filter((entry) => entry.path.toLowerCase().includes(query)) : scopedEntries;
  const sorted = viewMode === "tree" ? filtered : [...filtered].sort((a, b) => a.path.localeCompare(b.path));
  let rows: FileTreeRow<StatusEntry>[];
  if (viewMode === "tree") {
    rows = buildFileTreeRows(sorted.map((entry, index) => ({ path: entry.path, index, value: entry })), collapsed);
  } else {
    rows = sorted.map((entry, index) => ({ kind: "file", value: entry, index, depth: 0 }));
  }
  const visibleFiles: StatusEntry[] = [];
  const rowIndexByPath = new Map<string, number>();
  rows.forEach((row, index) => {
    if (row.kind === "file") {
      visibleFiles.push(row.value);
      rowIndexByPath.set(row.value.path, index);
    }
  });
  return { scopedEntries, rows, visibleFiles, rowIndexByPath };
}

export default function ChangesPanel(props: Props) {
  const { repoPath, status } = props;
  /** 行选中：Ctrl+A / Ctrl+点击 / Shift+点击维护，也决定「暂存选中」的批量范围。 */
  const [selected, setSelected] = useState<Record<Side, Set<string>>>({ staged: new Set(), unstaged: new Set() });
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [amend, setAmend] = useState(false);
  const [pushAfterCommit, setPushAfterCommit] = useState(false);
  const [localBusy, setBusy] = useState(false);
  const repoBusy = useRepoBusy(props.repoPath);
  const busy = localBusy || repoBusy;
  const confirm = useConfirm();
  const messageRef = useRef(props.setMessage);
  messageRef.current = props.setMessage;
  const [filter, setFilter] = useState("");
  const viewMode = useChangesViewMode();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [ignoreTarget, setIgnoreTarget] = useState<IgnoreTarget | null>(null);
  const [preview, setPreview] = useState<{ side: Side; path: string; file: FileDiff | null } | null>(null);
  const [worktreeFile, setWorktreeFile] = useState<WorktreeFile | null>(null);
  /** Hunk 暂存 / 丢弃后基线变化，递增以重新读取工作区与暂存区内容。 */
  const [worktreeRevision, setWorktreeRevision] = useState(0);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState("");
  const [editorDirty, setEditorDirty] = useState(false);
  const editorPathRef = useRef<string | null>(null);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [commitError, setCommitError] = useState("");
  const [commitProgress, setCommitProgress] = useState<{ phase: OperationPhase; label: string; output?: string } | null>(null);
  const previewRequest = useRef(0);
  const listsRef = useRef<HTMLDivElement>(null);
  /** 每侧列表的多选锚点：Shift+点击从这里扩展范围。 */
  const selectionAnchor = useRef<Record<Side, string | null>>({ staged: null, unstaged: null });
  /** 大文件列表虚拟滚动：只渲染可视区域附近的行。 */
  const listRefs = useRef<Record<Side, HTMLDivElement | null>>({ staged: null, unstaged: null });
  const [listView, setListView] = useState<Record<Side, { top: number; height: number }>>({
    staged: { top: 0, height: 320 },
    unstaged: { top: 0, height: 320 },
  });
  const commitTitleRef = useRef<HTMLInputElement>(null);
  const initialPathApplied = useRef(false);
  const scopePath = props.scopePath ?? null;
  const inScope = (path: string) => !scopePath || path === scopePath || path.startsWith(`${scopePath}/`);
  const listSplit = props.listSplit ?? 0.5;
  const scoped = (entries: StatusEntry[]) => entries.filter((entry) => inScope(entry.path));
  const scopedStaged = useMemo(
    () => status.staged.filter((entry) => inScope(entry.path)),
    [status.staged, scopePath],
  );
  const unstagedData = useMemo(
    () => buildChangeListData(status.unstaged, scopePath, filter, viewMode, collapsed),
    [status.unstaged, scopePath, filter, viewMode, collapsed],
  );
  const stagedData = useMemo(
    () => buildChangeListData(status.staged, scopePath, filter, viewMode, collapsed),
    [status.staged, scopePath, filter, viewMode, collapsed],
  );
  const listData: Record<Side, ChangeListData> = { staged: stagedData, unstaged: unstagedData };

  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      setListView((prev) => {
        let next = prev;
        for (const side of ["staged", "unstaged"] as const) {
          const height = listRefs.current[side]?.clientHeight;
          if (height && height !== prev[side].height) {
            next = { ...next, [side]: { ...next[side], height } };
          }
        }
        return next;
      });
    });
    for (const side of ["staged", "unstaged"] as const) {
      const element = listRefs.current[side];
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  const scrollRowIntoView = (side: Side, path: string) => {
    const container = listRefs.current[side];
    const index = listData[side].rowIndexByPath.get(path);
    if (!container || index === undefined) return;
    const top = index * CHANGE_ROW_HEIGHT;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (top + CHANGE_ROW_HEIGHT > container.scrollTop + container.clientHeight) {
      container.scrollTop = top + CHANGE_ROW_HEIGHT - container.clientHeight;
    }
  };

  useEffect(() => {
    if (!preview) return;
    scrollRowIntoView(preview.side, preview.path);
    // 只跟随预览路径切换；列表数据刷新不主动改变滚动位置。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.side, preview?.path]);

  useEffect(() => {
    if (props.focusCommitSignal) commitTitleRef.current?.focus();
  }, [props.focusCommitSignal]);

  const showPreview = async (side: Side, path: string, background = false) => {
    if (!background && worktreeFile && editorDirty && (side !== "unstaged" || path !== worktreeFile.path)) {
      props.setMessage("请先保存或放弃当前文件修改");
      return;
    }
    const request = ++previewRequest.current;
    setPreviewError("");
    if (!background) setPreview({ side, path, file: null });
    try {
      const oldPath = (side === "staged" ? status.staged : status.unstaged).find((entry) => entry.path === path)?.oldPath;
      const diffs = await api.getWorktreeFileDiff(repoPath, side === "staged", path, oldPath);
      if (request !== previewRequest.current) return;
      const file = diffs.find((d) => d.path === path || d.oldPath === path) ?? null;
      if (!file) {
        if (!background) setPreviewError("文件差异已改变或消失，请刷新后重选。");
        return;
      }
      setPreview((current) => {
        if (!current || current.side !== side || current.path !== path) return current;
        if (current.file && sameDiff(current.file, file)) return current;
        return { ...current, file };
      });
    } catch (e) {
      if (request !== previewRequest.current) return;
      if (background) props.setMessage(`刷新文件差异失败：${String(e)}`);
      else { setPreviewError(String(e)); props.setMessage(String(e)); }
    }
  };

  const previewSide = preview?.side;
  // 「显示完整内容」按需重新读取当前文件；预览本身已带 patch 时 DiffView 直接复用，不重复请求。
  const loadPreviewFile = useCallback(async (file: FileDiff, fullContext: boolean) => {
    if (!previewSide) return null;
    const diffs = await api.getWorktreeFileDiff(repoPath, previewSide === "staged", file.path, file.oldPath, fullContext);
    return diffs.find((d) => d.path === file.path || d.oldPath === file.path) ?? null;
  }, [repoPath, previewSide]);

  const statusPathSets = useMemo(() => ({
    staged: new Set(status.staged.map((entry) => entry.path)),
    unstaged: new Set(status.unstaged.map((entry) => entry.path)),
  }), [status.staged, status.unstaged]);
  useEffect(() => {
    previewRequest.current += 1;
    setSelected((prev) => {
      const prune = (current: Set<string>, available: Set<string>) => {
        let kept: Set<string> | null = null;
        for (const path of current) {
          if (!available.has(path)) {
            if (!kept) kept = new Set(current);
            kept.delete(path);
          }
        }
        return kept ?? current;
      };
      const staged = prune(prev.staged, statusPathSets.staged);
      const unstaged = prune(prev.unstaged, statusPathSets.unstaged);
      return staged === prev.staged && unstaged === prev.unstaged ? prev : { staged, unstaged };
    });
    if (!preview) return;
    const entries = preview.side === "staged" ? status.staged : status.unstaged;
    if (!entries.some((entry) => entry.path === preview.path)) {
      setPreview(null);
      setPreviewError("");
      return;
    }
    // 初次读取失败时保留错误并等待用户重新选择，避免每次轮询都闪回加载态。
    if (!preview.file && previewError) return;
    // 后台重取当前文件；保留已有 patch，避免轮询时面板闪成 spinner 并重置 DiffView。
    void showPreview(preview.side, preview.path, preview.file !== null);
  }, [status, props.refreshVersion]);

  useEffect(() => {
    props.onDirtyChange(title.trim().length > 0 || body.trim().length > 0 || editorDirty);
  }, [body, title, editorDirty, props.onDirtyChange]);

  useEffect(() => {
    if (initialPathApplied.current || !props.initialPath) return;
    const side: Side = status.staged.some((entry) => entry.path === props.initialPath) ? "staged" : "unstaged";
    const entry = (side === "staged" ? status.staged : status.unstaged).find((item) => item.path === props.initialPath);
    if (!entry) return;
    initialPathApplied.current = true;
    setSelected((prev) => ({ ...prev, [side]: new Set(prev[side]).add(entry.path) }));
    void showPreview(side, entry.path);
    // 仅在初次清单到达时预选；后续刷新不覆盖用户当前选择。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, props.initialPath]);

  const run = async (action: () => Promise<unknown>, success: string, historyChanged = false, progress?: { running: string; done: string; failed: string }): Promise<boolean> => {
    if (busy) return false;
    setBusy(true); setCommitError("");
    if (progress) setCommitProgress({ phase: "running", label: progress.running });
    try {
      const result = await action();
      props.setMessage(success);
      if (progress) setCommitProgress({ phase: "done", label: progress.done, output: typeof result === "string" ? result.trim() : undefined });
      props.onRefresh(historyChanged);
      return true;
    } catch (e) {
      setCommitError(String(e));
      props.setMessage(String(e));
      if (progress) setCommitProgress({ phase: "error", label: progress.failed });
      return false;
    } finally { setBusy(false); }
  };
  const toggleSelected = (side: Side, path: string) => setSelected((prev) => {
    const next = new Set(prev[side]);
    if (next.has(path)) next.delete(path); else next.add(path);
    return { ...prev, [side]: next };
  });
  /** 批量操作范围 = 当前行选中；多选（Ctrl / Shift / Ctrl+A / Space）取代了勾选框。 */
  const targetPaths = (side: Side) => selected[side];
  /** 常规列表多选：Ctrl / Meta 切换行选中，Shift 从锚点扩展范围，普通点击只预览并单选。 */
  const onRowClick = (event: ReactMouseEvent<HTMLDivElement>, side: Side, entry: StatusEntry, visible: StatusEntry[]) => {
    event.currentTarget.closest<HTMLElement>(".changes-items")?.focus({ preventScroll: true });
    if (worktreeFile && editorDirty && (side !== "unstaged" || entry.path !== worktreeFile.path)) { props.setMessage("请先保存或放弃当前文件修改"); return; }
    if (entry.status === "conflicted") { props.onOpenConflict(); return; }
    if (event.shiftKey) {
      const anchor = selectionAnchor.current[side];
      setSelected((prev) => ({ ...prev, [side]: rangeSelection(visible.map((item) => item.path), anchor, entry.path) }));
      if (!anchor) selectionAnchor.current[side] = entry.path;
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      selectionAnchor.current[side] = entry.path;
      toggleSelected(side, entry.path);
      return;
    }
    selectionAnchor.current[side] = entry.path;
    setSelected((prev) => ({ ...prev, [side]: new Set([entry.path]) }));
    void showPreview(side, entry.path);
  };
  const stagePaths = (side: Side, paths: string[]) => {
    const entries = side === "staged" ? status.staged : status.unstaged;
    const conflicted = paths.filter((path) => entries.some((entry) => entry.path === path && entry.status === "conflicted"));
    const safePaths = paths.filter((path) => !conflicted.includes(path));
    const conflictHint = conflicted.length > 0 ? `${conflicted.length} 个冲突文件未${side === "staged" ? "取消暂存" : "暂存"}，请进入冲突中心解决` : "";
    if (safePaths.length === 0) {
      return props.setMessage(conflictHint || "先选择要操作的文件");
    }
    previewRequest.current += 1;
    setPreview(null);
    void run(
      () => side === "unstaged" ? api.stageFiles(repoPath, safePaths) : api.unstageFiles(repoPath, safePaths),
      `${side === "unstaged" ? "已暂存" : "已取消暂存"} ${safePaths.length} 个文件${conflictHint ? `；${conflictHint}` : ""}`,
    );
  };
  const toggleAmend = async (next: boolean) => {
    setAmend(next);
    setCommitError("");
    if (next && !title.trim() && !body.trim()) {
      try {
        const headCommit = await api.getCommit(repoPath, "HEAD");
        const lines = headCommit.message.split(/\r?\n/);
        const firstLine = (lines[0] ?? "").trim();
        const rest = lines.slice(1).join("\n").trim();
        setTitle((current) => current.trim() ? current : firstLine);
        setBody((current) => current.trim() ? current : rest);
      } catch {
        // 空仓库或无 HEAD 时忽略自动填充
      }
    }
  };

  const applyHunk = (file: FileDiff, hunkIndex: number, mode: "stage" | "unstage" | "discard", patchText?: string) => {
    const patch = patchText ?? extractHunkPatch(file, hunkIndex);
    if (!patch) {
      props.setMessage("无法提取当前差异块补丁");
      return;
    }
    // Hunk 操作改变 index / 工作区，重新读取基线，避免原地编辑的差异停留在旧快照。
    const refreshWorktree = (ok: boolean) => { if (ok) { editorPathRef.current = null; setWorktreeRevision((value) => value + 1); } };
    if (mode === "discard") {
      void confirm({
        title: `丢弃 ${file.path} 的第 ${hunkIndex + 1} 处差异块？`,
        body: "该差异块的未暂存修改将从工作区移除，无法通过 Git 恢复。",
        confirmLabel: "丢弃差异块",
        danger: true,
      }).then((ok) => {
        if (!ok) return;
        void run(
          () => api.applyDiffPatch(repoPath, patch, false, true),
          `已丢弃 ${file.path} 的差异块 #${hunkIndex + 1}`,
        ).then(refreshWorktree);
      });
      return;
    }
    const isUnstage = mode === "unstage";
    void run(
      () => api.applyDiffPatch(repoPath, patch, true, isUnstage),
      `${isUnstage ? "已取消暂存" : "已暂存"} ${file.path} 的差异块 #${hunkIndex + 1}`,
    ).then(refreshWorktree);
  };

  /** 还原更改：已暂存 + 未暂存一并恢复到 HEAD；新增文件按 deleteNew 删除。 */
  const restorePaths = (paths: string[], deleteNew: boolean, label: string) => {
    if (paths.length === 0) return props.setMessage("没有可还原的变更");
    void confirm({
      title: `还原 ${label} 的更改？`,
      body: deleteNew
        ? "已暂存与未暂存的修改都将恢复到 HEAD，新增文件 / 目录将被删除。此操作无法通过 Git 恢复。"
        : "已暂存与未暂存的修改都将恢复到 HEAD。此操作无法通过 Git 恢复。",
      confirmLabel: "还原更改",
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      previewRequest.current += 1;
      setPreview(null);
      void run(() => api.resetChanges(repoPath, paths, deleteNew), `已还原 ${label} 的更改`);
    });
  };

  /** 目录下（两侧合并去重）的全部变更路径，供目录右键批量操作；冲突文件除外。 */
  const pathsUnder = (dir: string) => {
    const prefix = `${dir}/`;
    const paths = new Set<string>();
    for (const entry of [...status.staged, ...status.unstaged]) {
      if (entry.status !== "conflicted" && entry.path.startsWith(prefix)) paths.add(entry.path);
    }
    return [...paths];
  };
  const sidePathsUnder = (side: Side, dir: string) => scoped(side === "staged" ? status.staged : status.unstaged)
    .filter((entry) => entry.path.startsWith(`${dir}/`))
    .map((entry) => entry.path);
  /** 右键批量范围：右键行在所在侧多选内时作用于整个选择，否则只作用于该行。 */
  const menuEntries = (side: Side, entry: StatusEntry) => {
    const entries = side === "staged" ? status.staged : status.unstaged;
    const targets = selected[side].has(entry.path) ? selected[side] : new Set([entry.path]);
    return entries.filter((item) => targets.has(item.path));
  };
  /** 只有未暂存的工作区文本文件可在 Diff 新侧原地编辑；已暂存 / 历史 Diff 始终只读。 */
  const canEditPreview = preview?.side === "unstaged" && !!preview.file
    && preview.file.status !== "deleted"
    && preview.file.status !== "conflicted"
    && !preview.file.isBinary
    && !preview.file.truncated;

  // 未暂存文本文件读取工作区内容与暂存区基线，供 DiffView 在本地重算差异并原地编辑；
  // 同一文件的状态刷新不重载，避免覆盖未保存草稿。
  useEffect(() => {
    const file = preview?.file;
    if (!file || !canEditPreview) {
      editorPathRef.current = null;
      setWorktreeFile(null);
      setEditorDirty(false);
      setEditorError("");
      return;
    }
    if (editorPathRef.current === file.path && worktreeFile) return;
    editorPathRef.current = file.path;
    setWorktreeFile(null);
    setEditorDirty(false);
    setEditorError("");
    let alive = true;
    setEditorBusy(true);
    Promise.all([
      api.readWorktreeFile(repoPath, file.path),
      api.readIndexFile(repoPath, file.oldPath ?? file.path).catch(() => null),
    ]).then(([worktree, baseline]) => {
      if (!alive) return;
      if (worktree.binary) {
        setEditorError("二进制文件不支持在面板内编辑");
        return;
      }
      if (!baseline || baseline.binary || baseline.truncated) {
        setEditorError(!baseline
          ? "暂存区版本读取失败，暂时只能查看只读差异。"
          : baseline.binary
            ? "暂存区版本为二进制文件，暂时只能查看只读差异。"
            : "暂存区版本超过 2 MiB，暂时只能查看只读差异。");
        return;
      }
      setWorktreeFile({
        path: file.path,
        content: worktree.content,
        baseline: baseline.content,
        fingerprint: worktree.fingerprint,
      });
      setEditorDirty(false);
    }).catch((reason) => {
      if (!alive) return;
      setEditorError(String(reason));
      messageRef.current(String(reason));
    }).finally(() => {
      if (alive) setEditorBusy(false);
    });
    return () => { alive = false; };
    // worktreeFile 只在文件路径变化时重新读取；轮询刷新不能覆盖草稿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.file?.path, canEditPreview, repoPath, worktreeRevision]);

  const saveWorktreeFile = async (content: string) => {
    if (!worktreeFile || editorBusy) return;
    setEditorBusy(true); setEditorError("");
    try {
      const result = await api.saveWorktreeFile(repoPath, worktreeFile.path, content, worktreeFile.fingerprint);
      // 新指纹让 DiffView 重挂，撤销栈从保存点重新开始，同时刷新差异。
      setWorktreeFile((current) => current ? { ...current, content, fingerprint: result.fingerprint } : current);
      setEditorDirty(false);
      props.setMessage("文件已保存");
      props.onRefresh();
    } catch (reason) {
      setEditorError(String(reason));
      props.setMessage(String(reason));
    } finally {
      setEditorBusy(false);
    }
  };

  const doCommit = () => {
    if (busy) return;
    if (!amend && scopedStaged.length === 0) { setCommitProgress(null); const message = scopePath ? `目录 ${scopePath} 下没有已暂存的变更` : "没有已暂存的变更"; setCommitError(message); return props.setMessage(message); }
    if (!title.trim()) { setCommitProgress(null); const message = "提交标题不能为空"; setCommitError(message); return props.setMessage(message); }
    const message = title.trim() + (body.trim() ? `\n\n${body.trim()}` : "");
    if (!pushAfterCommit) {
      void run(async () => {
        const result = await api.commit(repoPath, message, amend, scopePath);
        setTitle(""); setBody(""); setAmend(false);
        return result;
      }, amend ? "修正提交 (Amend) 完成" : "提交完成", true, {
        running: amend ? "正在修正提交…" : "正在提交…",
        done: amend ? "修正提交完成" : "提交完成",
        failed: amend ? "修正提交失败" : "提交失败",
      });
      return;
    }
    void (async () => {
      setBusy(true); setCommitError("");
      setCommitProgress({ phase: "running", label: amend ? "正在修正提交…" : "正在提交…" });
      let committed = false;
      try {
        await api.commit(repoPath, message, amend, scopePath);
        committed = true;
        setTitle(""); setBody(""); setAmend(false);
        setCommitProgress({ phase: "running", label: "正在推送…" });
        const info = await api.getPushInfo(repoPath);
        if (!info.hasUpstream) {
          const reason = "提交已完成，但当前分支没有 upstream；请使用 Push 对话框选择远程与目标分支后再推送。";
          setCommitError(reason);
          props.setMessage(reason);
          setCommitProgress({ phase: "error", label: "提交完成，未推送（无 upstream）" });
          props.onRefresh(true);
          return;
        }
        const output = await api.push(repoPath, undefined, undefined, info);
        props.setMessage("提交并推送完成");
        setCommitProgress({ phase: "done", label: "提交并推送完成", output: output.trim() || undefined });
        props.onRefresh(true);
      } catch (reason) {
        const text = String(reason);
        const failure = committed ? `提交已完成，但推送失败：${text}` : text;
        setCommitError(failure);
        props.setMessage(failure);
        setCommitProgress({ phase: "error", label: committed ? "提交完成，推送失败" : amend ? "修正提交失败" : "提交失败" });
        if (committed) props.onRefresh(true);
      } finally {
        setBusy(false);
      }
    })();
  };

  const listKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>, side: Side, data: ChangeListData) => {
    const visible = data.visibleFiles;
    if ((event.target as HTMLElement).closest("input, button, textarea, select")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      // 常规列表交互：Ctrl+A 选中当前（过滤后且未被折叠）列表的全部文件。
      event.preventDefault();
      setSelected((prev) => ({ ...prev, [side]: new Set(visible.map((entry) => entry.path)) }));
      return;
    }
    if (visible.length === 0) return;
    const index = preview?.side === side ? visible.findIndex((entry) => entry.path === preview.path) : -1;
    const openMenuAt = (target: StatusEntry, element: HTMLElement | null) => {
      const rect = element?.getBoundingClientRect();
      setMenu({ x: rect?.left ?? 40, y: rect?.bottom ?? 80, side, kind: "file", entry: target });
    };
    if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
      event.preventDefault();
      const target = visible[index < 0 ? 0 : index];
      const row = [...event.currentTarget.querySelectorAll<HTMLElement>(".changes-item")].find((element) => element.dataset.path === target.path);
      if (row) openMenuAt(target, row);
      else {
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ x: rect.left + 40, y: rect.top + 40, side, kind: "file", entry: target });
      }
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (index < 0) return;
      if (event.key === " ") {
        selectionAnchor.current[side] = visible[index].path;
        toggleSelected(side, visible[index].path);
      } else void showPreview(side, visible[index].path);
      return;
    }
    let next = index;
    if (event.key === "ArrowDown") next = Math.min(visible.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index < 0 ? 0 : index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = visible.length - 1;
    else return;
    event.preventDefault();
    const target = visible[next];
    if (!target) return;
    void showPreview(side, target.path);
    scrollRowIntoView(side, target.path);
  };

  const resizeLists = (delta: number) => {
    if (!props.onListSplit) return;
    const height = listsRef.current?.clientHeight ?? 1;
    props.onListSplit(Math.min(0.85, Math.max(0.15, listSplit + delta / Math.max(1, height))));
  };

  const renderList = (side: Side, data: ChangeListData) => {
    const { rows, visibleFiles, scopedEntries } = data;
    const view = listView[side];
    const first = Math.max(0, Math.floor(view.top / CHANGE_ROW_HEIGHT) - CHANGE_LIST_OVERSCAN);
    const last = Math.min(rows.length, Math.ceil((view.top + Math.max(view.height, 1)) / CHANGE_ROW_HEIGHT) + CHANGE_LIST_OVERSCAN);
    const activeRowIndex = preview?.side === side ? data.rowIndexByPath.get(preview.path) : undefined;
    const activeRow = activeRowIndex !== undefined && rows[activeRowIndex]?.kind === "file"
      ? rows[activeRowIndex] as Extract<FileTreeRow<StatusEntry>, { kind: "file" }>
      : undefined;
    const stageLabel = side === "staged" ? "取消暂存" : "暂存";
    return <section className="changes-list">
      <div className="changes-list-header">
        <strong>{side === "staged" ? "已暂存" : "未暂存"}<span className="count-badge">{scopedEntries.length}</span></strong>
        <div className="changes-stage-actions">
          <button
            type="button"
            className="icon-button changes-stage-button"
            disabled={busy || targetPaths(side).size === 0}
            title={`${stageLabel}选中文件（${targetPaths(side).size}）`}
            aria-label={`${stageLabel}选中文件`}
            onClick={() => stagePaths(side, [...targetPaths(side)])}
          >
            <Icon name={side === "staged" ? "chevron-up" : "chevron-down"} size={16} />
          </button>
          <button
            type="button"
            className="icon-button changes-stage-button"
            disabled={busy || scopedEntries.length === 0}
            title={`${stageLabel}全部文件（${scopedEntries.length}）`}
            aria-label={`${stageLabel}全部文件`}
            onClick={() => stagePaths(side, scopedEntries.map((entry) => entry.path))}
          >
            <Icon name={side === "staged" ? "chevrons-up" : "chevrons-down"} size={16} />
          </button>
        </div>
      </div>
      <div
        className="changes-items"
        ref={(element) => { listRefs.current[side] = element; }}
        role="listbox"
        aria-label={side === "staged" ? "已暂存文件" : "未暂存文件"}
        aria-activedescendant={activeRow ? `changes-${side}-${activeRow.index}` : undefined}
        tabIndex={0}
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          setListView((prev) => prev[side].top === top ? prev : { ...prev, [side]: { ...prev[side], top } });
        }}
        onKeyDown={(event) => listKeyDown(event, side, data)}
      >
        <div className="changes-virtual-list" style={{ height: rows.length * CHANGE_ROW_HEIGHT }}>
          {rows.slice(first, last).map((row, offset) => {
            const rowIndex = first + offset;
            const position = { top: rowIndex * CHANGE_ROW_HEIGHT };
            if (row.kind === "dir") {
              const folded = collapsed.has(row.path);
              return (
                <div key={`${side}-dir-${row.path}`} className="changes-virtual-row" style={position}>
                  <button
                    className="file-tree-dir"
                    tabIndex={-1}
                    title={row.path}
                    onClick={() => setCollapsed((prev) => { const next = new Set(prev); if (next.has(row.path)) next.delete(row.path); else next.add(row.path); return next; })}
                    onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, side, kind: "dir", dir: row.path }); }}
                  >
                    <TreeIndents depth={row.depth} />
                    <TreeDisclosure folded={folded} />
                    <TreeFolderIcon folded={folded} />
                    <span className="tree-dir-name">{row.path.split("/").pop()}</span>
                  </button>
                </div>
              );
            }
            const { name, dir } = splitFilePath(row.value.path);
            return (
              <div key={`${side}-${row.value.path}`} className="changes-virtual-row" style={position}>
                <div
                  id={`changes-${side}-${row.index}`}
                  className={`changes-item mode-${viewMode}${selected[side].has(row.value.path) ? " selected" : ""}${preview?.path === row.value.path && preview.side === side ? " preview" : ""}${row.value.status === "conflicted" ? " conflicted" : ""}`}
                  data-path={row.value.path}
                  role="option"
                  aria-selected={selected[side].has(row.value.path)}
                  onClick={(event) => onRowClick(event, side, row.value, visibleFiles)}
                  onDoubleClick={() => { if (row.value.status !== "conflicted") stagePaths(side, [row.value.path]); }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    // 右击未选中的行时切换为单选；右击多选内的行保留整个选择供批量操作。
                    if (!selected[side].has(row.value.path)) {
                      selectionAnchor.current[side] = row.value.path;
                      setSelected((prev) => ({ ...prev, [side]: new Set([row.value.path]) }));
                    }
                    setMenu({ x: e.clientX, y: e.clientY, side, kind: "file", entry: row.value });
                  }}
                  title={row.value.path}
                >
                  <TreeIndents depth={fileRowIndent(row.depth)} />
                  <span className={`file-status status-${row.value.status}`}>{row.value.status === "conflicted" ? "!" : row.value.status[0].toUpperCase()}</span>
                  <span className="file-path">{viewMode === "path" ? row.value.path : name}</span>
                  {viewMode === "file-dir" && dir && <span className="file-dir">{dir}</span>}
                  {row.value.status === "conflicted" && <Icon name="conflict" size={14} />}
                </div>
              </div>
            );
          })}
        </div>
        {visibleFiles.length === 0 && <div className="panel-hint">{scopedEntries.length === 0 ? "（空）" : "无匹配文件"}</div>}
      </div>
    </section>;
  };

  const contextEntries = menu?.kind === "file" ? menuEntries(menu.side, menu.entry) : [];
  const contextActionable = contextEntries.filter((entry) => entry.status !== "conflicted");
  const contextUntracked = menu?.kind === "file" && menu.side === "unstaged"
    ? contextEntries.filter((entry) => entry.status === "new") : [];
  const contextDiscardable = menu?.kind === "file" && menu.side === "unstaged"
    ? contextEntries.filter((entry) => entry.status !== "new" && entry.status !== "conflicted") : [];
  const contextHasNew = contextActionable.some((entry) => entry.status === "new");

  return (
    <div className="changes-panel">
      <div className="changes-left" style={{ width: props.width }}>
        {props.error && <InlineError message={props.error} />}
        <div className="changes-filter"><Icon name="search" size={14} /><input aria-label="过滤变更文件" placeholder="过滤文件…" value={filter} onChange={(e) => setFilter(e.target.value)} />{filter && <button type="button" className="filter-clear" aria-label="清除文件过滤" title="清除文件过滤" onClick={() => setFilter("")}><Icon name="close" size={12} /></button>}<button type="button" className="icon-button changes-refresh-button" disabled={busy} aria-label="刷新工作区变更" title="刷新工作区变更" onClick={() => { setCommitError(""); props.onRefresh(); }}><Icon name="refresh" size={14} /></button><FileListViewControl /></div>
        {props.conflictCount > 0 && <button className="conflict-banner" onClick={props.onOpenConflict}><Icon name="conflict" /><span>{props.conflictCount} 个冲突待解决</span><strong>进入解决 →</strong></button>}
        <div className="changes-lists" ref={listsRef}>
          <div className="changes-list-slot" style={{ flex: `0 0 ${listSplit * 100}%` }}>
            {renderList("unstaged", unstagedData)}
          </div>
          <SplitHandle direction="horizontal" label="调整未暂存 / 已暂存列表高度" onResize={resizeLists} onReset={() => props.onListSplit?.(0.5)} />
          <div className="changes-list-slot" style={{ flex: 1 }}>
            {renderList("staged", stagedData)}
          </div>
        </div>
        <div className="commit-box">
          {commitError && <InlineError message={commitError} />}
          {commitProgress && <OperationProgress phase={commitProgress.phase} label={commitProgress.label} output={commitProgress.output} />}
          <input ref={commitTitleRef} aria-label="提交标题" title="提交标题：提交信息首行，显示在提交图与日志列表中；建议 50 字符以内，用一句话概括本次改动" placeholder="提交标题（必填）" disabled={busy} value={title} onChange={(e) => { setTitle(e.target.value); setCommitError(""); }} onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); doCommit(); }
          }} />
          <div className="commit-title-count">
            <span>{title.length > 50 ? "标题建议不超过 50 字符 · " : ""}{title.length}/50</span>
          </div>
          <textarea aria-label="提交正文" title="提交正文：可选详细说明，位于标题后的空行；写清原因、影响与验证方式，不会显示在日志列表首行" placeholder="提交正文（可选）" disabled={busy} value={body} onChange={(e) => { setBody(e.target.value); setCommitError(""); }} rows={3} onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); doCommit(); }
          }} />
          <div className="commit-actions">
            <div className="commit-options">
              <label className="amend-checkbox" title="修正上一次提交（git commit --amend）">
                <input type="checkbox" disabled={busy} checked={amend} onChange={(e) => void toggleAmend(e.target.checked)} />
                <span>修正上次提交 (Amend)</span>
              </label>
              <label className="amend-checkbox" title="提交成功后立即推送到当前分支的 upstream；没有 upstream 时不会自动选择远程">
                <input type="checkbox" disabled={busy} checked={pushAfterCommit} onChange={(e) => setPushAfterCommit(e.target.checked)} />
                <span>提交后直接推送 (Push)</span>
              </label>
            </div>
            <button className="primary commit-button" disabled={busy || (!amend && scopedStaged.length === 0)} onClick={doCommit}>{busy ? <span className="spinner" /> : <Icon name="check" />}{amend ? (pushAfterCommit ? `修正提交并推送 (${scopedStaged.length})` : `修正提交 (${scopedStaged.length})`) : (pushAfterCommit ? `提交并推送 (${scopedStaged.length})` : `提交 (${scopedStaged.length})`)}</button>
          </div>
        </div>
      </div>
      <SplitHandle direction="vertical" label="调整变更文件列表宽度" onResize={(delta) => props.onWidth(Math.max(0, props.width + delta))} onReset={() => props.onWidth(420)} />
      <div className="changes-preview">
        {preview?.file && <div className="preview-slot">
          <DiffView
            key={`${preview.side}:${preview.path}:${worktreeFile?.fingerprint ?? (canEditPreview ? "loading" : "readonly")}`}
            files={[preview.file]}
            loadFile={loadPreviewFile}
            highlightEnabled={props.highlightEnabled}
            onFileAction={props.onFileAction}
            showFileHeader={false}
            showStats
            notice={!worktreeFile && canEditPreview ? editorError : undefined}
            editing={canEditPreview && worktreeFile ? {
              path: worktreeFile.path,
              content: worktreeFile.content,
              baseline: worktreeFile.baseline,
              fingerprint: worktreeFile.fingerprint,
              saving: editorBusy,
              error: editorError,
              onSave: (content) => void saveWorktreeFile(content),
              onDirtyChange: setEditorDirty,
            } satisfies WorktreeEditing : undefined}
            hunkActions={preview.file.status !== "conflicted" ? {
              staged: preview.side === "staged",
              busy,
              onStageHunk: (f, idx, patchText) => applyHunk(f, idx, preview.side === "staged" ? "unstage" : "stage", patchText),
              onDiscardHunk: preview.side === "unstaged" && preview.file.status !== "new" ? (f, idx, patchText) => applyHunk(f, idx, "discard", patchText) : undefined,
            } : undefined}
          />
        </div>}
        {preview && !preview.file && (previewError
          ? <div className="empty-state" role="alert">{previewError}</div>
          : <div className="empty-state"><span className="spinner" /><span>diff 加载中…</span></div>)}
        {!preview && <div className="empty-state"><Icon name="file" size={28} /><strong>选择一个文件</strong><span>查看工作区或暂存区差异</span></div>}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} ariaLabel={menu.kind === "dir" ? `目录 ${menu.dir} 操作` : `${menu.entry.path} 操作`} items={menu.kind === "dir" ? [
        { id: "stage-dir", label: menu.side === "staged" ? "取消暂存目录下全部文件" : "暂存目录下全部文件", onSelect: () => stagePaths(menu.side, sidePathsUnder(menu.side, menu.dir)) },
        { id: "sep-restore", separator: true },
        { id: "restore-dir", label: "还原更改…", danger: true, onSelect: () => {
          const paths = pathsUnder(menu.dir);
          const hasNew = [...status.staged, ...status.unstaged].some((entry) => entry.path.startsWith(`${menu.dir}/`) && entry.status === "new");
          restorePaths(paths, hasNew, `目录 ${menu.dir}`);
        } },
        ...(menu.side === "unstaged" ? [
          { id: "sep-ignore", separator: true },
          { id: "ignore-dir", label: "添加到 ignore…", onSelect: () => setIgnoreTarget({ relativePath: menu.dir, scope: "directory" }) },
        ] : []),
      ] : [
        ...(menu.entry.status !== "conflicted"
          ? [{ id: "stage", label: `${menu.side === "staged" ? "取消暂存" : "暂存"}${contextActionable.length > 1 ? ` ${contextActionable.length} 个文件` : ""}`, disabled: contextActionable.length === 0, onSelect: () => stagePaths(menu.side, contextActionable.map((entry) => entry.path)) }]
          : [{ id: "resolve", label: "解决冲突", icon: "conflict" as const, onSelect: props.onOpenConflict }]),
        { id: "open", label: "打开文件", icon: "external", onSelect: () => props.onPathAction("open", menu.entry.path) },
        { id: "reveal", label: "在文件管理器中显示", icon: "folder", onSelect: () => props.onPathAction("reveal", menu.entry.path) },
        { id: "copy", label: "复制相对路径", icon: "copy", onSelect: () => props.onPathAction("copy-path", menu.entry.path) },
        ...(menu.entry.status !== "conflicted" ? [
          { id: "sep-restore", separator: true },
          { id: "restore", label: contextActionable.length > 1 ? `还原 ${contextActionable.length} 个文件的更改…` : "还原更改…", danger: true, disabled: contextActionable.length === 0, onSelect: () => restorePaths(contextActionable.map((entry) => entry.path), contextHasNew, contextActionable.length > 1 ? `${contextActionable.length} 个文件` : menu.entry.path) },
        ] : []),
        ...(menu.side === "unstaged" ? [
          { id: "sep-ignore", separator: true },
          { id: "ignore-file", label: "添加到 ignore…", onSelect: () => setIgnoreTarget({ relativePath: menu.entry.path, scope: "file" }) },
          ...(menu.entry.path.includes(".") && !menu.entry.path.endsWith(".") ? [{
            id: "ignore-ext",
            label: `忽略同类后缀 (*.${menu.entry.path.split(".").pop()})…`,
            onSelect: () => setIgnoreTarget({ relativePath: menu.entry.path, scope: "file", initialPattern: `*.${menu.entry.path.split(".").pop()}` }),
          }] : []),
          ...(contextUntracked.length > 0 || contextDiscardable.length > 0 ? [{ id: "sep", separator: true }] : []),
          ...(contextUntracked.length > 0 ? [{ id: "delete", label: contextUntracked.length > 1 ? `删除 ${contextUntracked.length} 个未跟踪文件…` : "删除未跟踪文件…", danger: true, onSelect: () => props.onDiscard(contextUntracked.map((entry) => entry.path), true) }] : []),
          ...(contextDiscardable.length > 0 ? [{ id: "discard", label: contextDiscardable.length > 1 ? `丢弃 ${contextDiscardable.length} 个文件的未暂存变更…` : "丢弃未暂存变更…", danger: true, onSelect: () => props.onDiscard(contextDiscardable.map((entry) => entry.path), false) }] : []),
        ] : []),
      ]} />}
      {ignoreTarget && <IgnorePathDialog
        repoPath={repoPath}
        relativePath={ignoreTarget.relativePath}
        scope={ignoreTarget.scope}
        initialPattern={ignoreTarget.initialPattern}
        onClose={() => setIgnoreTarget(null)}
        onChanged={() => props.onRefresh()}
        setMessage={props.setMessage}
      />}
    </div>
  );
}
