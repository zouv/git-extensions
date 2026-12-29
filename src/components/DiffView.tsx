import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ClipboardEvent as ReactClipboardEvent, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import type { FileDiff } from "../types";
import {
  activeHunkIndex, buildDiffChangeRanges, buildDiffOverviewRanges, buildFileTreeRows, buildInlineRows, buildSplitRows,
  diffWindow, fileRowIndent, parsePatch, selectedFileIndex,
} from "../viewState";
import type { DiffChangeRange, FileTreeRow, InlineRow, PatchLine, SplitRow } from "../viewState";
import { buildEditablePatch, normalizeEol, parseEditableText, serializeEditableText } from "../diffEdit";
import type { EditableTextModel } from "../diffEdit";
import { getDiffPrefs, setDiffPrefs, subscribeDiffPrefs, updateDiffPrefs } from "../diffPrefs";
import type { DiffMode } from "../diffPrefs";
import { languageForPath } from "../languages";
import type { HighlightResponse } from "../highlight.worker";
import FileListViewControl, { useChangesViewMode } from "./FileListViewControl";
import ContextMenu from "../ui/ContextMenu";
import Icon from "../ui/Icon";
import InlineError from "../ui/InlineError";
import { useConfirm } from "../ui/Confirm";
import { splitFilePath, TreeDisclosure, TreeFolderIcon, TreeIndents } from "../ui/FileTree";

const LINE_H = 20;
const MAX_HIGHLIGHT_LINES = 5000;
const MAX_FILE_ROWS = 500;
const UNDO_GROUP_MS = 400;
const MAX_UNDO_SNAPSHOTS = 200;

export type FileAction = "history" | "blame" | "open" | "reveal" | "copy-path";
type LineMenu = { x: number; y: number; path: string; line: number; text: string };

export interface HunkActions {
  staged: boolean;
  busy?: boolean;
  /** patchText：原地编辑时由本地 diff 生成，确保 hunk 下标与显示一致。 */
  onStageHunk: (file: FileDiff, hunkIndex: number, patchText?: string) => void;
  onDiscardHunk?: (file: FileDiff, hunkIndex: number, patchText?: string) => void;
}

/** 提交界面的工作区文件原地编辑：Diff 新侧直接可改，保存写回工作区。 */
export interface WorktreeEditing {
  path: string;
  /** 工作区完整内容（读取时的基线）。 */
  content: string;
  /** 暂存区完整内容，用于在本地重算差异。 */
  baseline: string;
  /** 保存后变化；同时用于判断内容是否来自同一次读取。 */
  fingerprint: string;
  saving?: boolean;
  error?: string;
  onSave: (content: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

interface Props {
  files: FileDiff[];
  loading?: boolean;
  /** 按需读取单文件 patch；fullContext=true 时返回包含整个文件的完整上下文。 */
  loadFile?: (file: FileDiff, fullContext: boolean) => Promise<FileDiff | null>;
  highlightEnabled?: boolean;
  onFileAction?: (action: FileAction, file: FileDiff) => void;
  /** 单文件预览时隐藏文件标题与文件列表，避免与外部文件列表重复。 */
  showFileHeader?: boolean;
  /** 隐藏文件标题时仍显示增删统计。 */
  showStats?: boolean;
  /** 工作区 / 暂存区预览时的 Hunk 级暂存、取消暂存与丢弃操作。 */
  hunkActions?: HunkActions;
  /** 传入时进入原地编辑：只有提交界面的未暂存 Diff 会传，历史 Diff 始终只读。 */
  editing?: WorktreeEditing;
  /** 编辑数据加载失败等非保存错误，在工具栏下方提示。 */
  notice?: string;
}

type DisplayRow = FileTreeRow<FileDiff>;

export default function DiffView({ files, loading, highlightEnabled = true, onFileAction, loadFile, showFileHeader = true, showStats = true, hunkActions, editing, notice }: Props) {
  const prefs = useSyncExternalStore(subscribeDiffPrefs, getDiffPrefs, getDiffPrefs);
  const { mode: diffMode, wrap, collapse, fullContext } = prefs;
  const [selected, setSelected] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(400);
  const [menu, setMenu] = useState<{ x: number; y: number; file: FileDiff } | null>(null);
  const [lineMenu, setLineMenu] = useState<LineMenu | null>(null);
  const [highlight, setHighlight] = useState<Map<number, string>>(new Map());
  const [fileFilter, setFileFilter] = useState("");
  const viewMode = useChangesViewMode();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expandedFolds, setExpandedFolds] = useState<Set<string>>(new Set());
  const [activeTarget, setActiveTarget] = useState(-1);
  /** 自动换行时行高不定，按实际 DOM 位置记录每行顶部与概览刻线。 */
  const [wrappedRowTops, setWrappedRowTops] = useState<number[]>([]);
  const [wrappedOverview, setWrappedOverview] = useState<Array<{ kind: "add" | "del"; top: number; height: number }>>([]);
  const workerRef = useRef<Worker | null>(null);
  const reqRef = useRef(0);
  const patchRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /** 程序化滚动到目标 hunk 后，让随后的 scroll 事件沿用目标下标而不是重新推断。 */
  const hunkNavRef = useRef<{ index: number; scrollTop: number } | null>(null);
  const selectedPath = useRef<string | null>(null);
  useEffect(() => { setSelected(selectedFileIndex(files, selectedPath.current)); }, [files]);

  const editingKey = editing ? `${editing.path}\u0000${editing.fingerprint}` : "";
  const editingKeyRef = useRef(editingKey);
  const [draft, setDraft] = useState<EditableTextModel | null>(() => editing ? parseEditableText(editing.content) : null);
  /** 只有行数 / 折叠结构变化时才重算本地 patch；普通输入只更新草稿文本。 */
  const [structuralRev, setStructuralRev] = useState(0);
  /** 撤销、还原或结构变化后，把草稿重新同步回 contenteditable DOM。 */
  const [syncRev, setSyncRev] = useState(0);
  const [focusToken, setFocusToken] = useState(0);
  /** 历史栈在 ref 中维护，操作后 bump 一次用于刷新撤销 / 重做按钮。 */
  const [, setHistoryRev] = useState(0);
  const draftRef = useRef<EditableTextModel | null>(draft);
  draftRef.current = draft;
  const initialTextRef = useRef(editing ? serializeEditableText(parseEditableText(editing.content)) : "");
  const historyRef = useRef<EditableTextModel[]>(draft ? [draft] : []);
  const historyCursor = useRef(0);
  const lastEditAt = useRef(0);
  const lastLineRef = useRef(0);
  const focusRequest = useRef<{ lineIndex: number; offset: number } | null>(null);
  const confirm = useConfirm();
  const editActive = !!editing && !!draft;
  const draftText = useMemo(() => draft ? serializeEditableText(draft) : "", [draft]);
  const dirty = editActive && draftText !== initialTextRef.current;
  const canUndo = editActive && historyCursor.current > 0;
  const canRedo = editActive && historyCursor.current < historyRef.current.length - 1;

  useEffect(() => {
    if (editingKeyRef.current === editingKey) return;
    editingKeyRef.current = editingKey;
    const model = editing ? parseEditableText(editing.content) : null;
    initialTextRef.current = editing ? serializeEditableText(parseEditableText(editing.content)) : "";
    draftRef.current = model;
    setDraft(model);
    historyRef.current = model ? [model] : [];
    historyCursor.current = 0;
    lastEditAt.current = 0;
    setHistoryRev((value) => value + 1);
    setStructuralRev((value) => value + 1);
    setSyncRev((value) => value + 1);
  }, [editing, editingKey]);
  useEffect(() => { editing?.onDirtyChange?.(dirty); }, [dirty, editing?.onDirtyChange]);

  const manifestFile = files.length > 0 ? files[Math.min(selected, files.length - 1)] : null;
  const [loaded, setLoaded] = useState<{ source: FileDiff; fullContext: boolean; value: FileDiff | null } | null>(null);
  const [patchError, setPatchError] = useState("");
  const lazySequence = useRef(0);
  const loadedMatches = !!loaded && loaded.source === manifestFile && loaded.fullContext === fullContext;
  // 清单已带 patch（如变更预览）且未要求完整上下文时直接使用，避免重复请求；原地编辑由本地 patch 接管。
  const inlinePatch = !fullContext && !!manifestFile?.patch;
  const file = loadFile ? (loadedMatches ? loaded.value : inlinePatch ? manifestFile : null) : manifestFile;
  const patchLoading = !!loadFile && !!manifestFile && !loadedMatches && !inlinePatch && !patchError && !editActive;
  useEffect(() => {
    const id = ++lazySequence.current; setPatchError("");
    if (!loadFile || !manifestFile || inlinePatch || editActive) return;
    loadFile(manifestFile, fullContext).then((value) => { if (id === lazySequence.current) setLoaded({ source: manifestFile, fullContext, value }); })
      .catch((e) => { if (id === lazySequence.current) { setPatchError(String(e)); setLoaded({ source: manifestFile, fullContext, value: null }); } });
    return () => { lazySequence.current++; };
  }, [manifestFile, loadFile, fullContext, inlinePatch, editActive]);

  const editablePatch = useMemo(() => {
    if (!editActive || !editing || !draft) return null;
    return buildEditablePatch(editing.path, editing.baseline, serializeEditableText(draft), fullContext);
    // 普通输入只改草稿文本，不重建行结构；structuralRev 变化时才用最新草稿重算。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editActive, editing?.path, editing?.baseline, structuralRev, fullContext]);
  const serverParsed = useMemo(() => parsePatch(file?.patch ?? ""), [file]);
  const parsed = editablePatch ?? serverParsed;
  /** 本地 patch 的新侧行数；末尾虚拟行的下标会等于它，需要重建结构后才能变成真实行。 */
  const canonicalNewLineCount = useMemo(() => parsed.lines.reduce(
    (max, line) => line.newIndex != null ? Math.max(max, line.newIndex + 1) : max,
    0,
  ), [parsed]);
  const additions = useMemo(() => parsed.lines.filter((line) => line.kind === "add").length, [parsed]);
  const deletions = useMemo(() => parsed.lines.filter((line) => line.kind === "del").length, [parsed]);
  const contentLines = useMemo(() => parsed.lines.filter((line) => line.kind === "add" || line.kind === "del" || line.kind === "ctx"), [parsed]);
  // 单文件预览不重复显示文件名：隐藏 diff/index/---/+++ 这些标准路径头。
  const visibleLines = useMemo(() => showFileHeader
    ? parsed.lines
    : parsed.lines.filter((line) => !(line.kind === "meta" && /^(diff --git|index |--- |\+\+\+ )/.test(line.text))), [parsed, showFileHeader]);
  // 末尾换行对应的光标位置不在 canonical 行数组里：空文件或「最后一行是空串且无末尾换行」时，
  // 补一行可编辑的末尾行，保证回车后光标能落在这里、继续输入。新侧行下标保持与草稿一致。
  const editableVisibleLines = useMemo(() => {
    if (!editActive || !draft) return visibleLines;
    const trailingIndex = draft.lines.length === 0
      ? 0
      : !draft.trailingNewline && draft.lines[draft.lines.length - 1] === "" ? draft.lines.length - 1 : -1;
    if (trailingIndex < 0) return visibleLines;
    return [...visibleLines, {
      kind: "add" as const,
      text: "+",
      content: "",
      sourceIndex: -1,
      hunkIndex: null,
      oldLine: null,
      newLine: trailingIndex + 1,
      newIndex: trailingIndex,
    } satisfies PatchLine];
  }, [draft, editActive, visibleLines]);
  const displayRows = useMemo(
    () => diffMode === "inline"
      ? buildInlineRows(editableVisibleLines, collapse, expandedFolds)
      : buildSplitRows(editableVisibleLines, collapse, expandedFolds),
    [collapse, diffMode, editableVisibleLines, expandedFolds],
  );
  const changeRanges = useMemo(() => buildDiffChangeRanges(displayRows), [displayRows]);
  const effectiveWrap = wrap && contentLines.length <= MAX_HIGHLIGHT_LINES;
  const overviewRanges = useMemo(() => buildDiffOverviewRanges(displayRows), [displayRows]);
  const targetTops = useMemo(
    () => changeRanges.map((range) => effectiveWrap
      ? (wrappedRowTops[range.start] ?? 0)
      : range.start * LINE_H),
    [changeRanges, effectiveWrap, wrappedRowTops],
  );
  const targetsReady = changeRanges.length > 0
    && (!effectiveWrap || wrappedRowTops.length >= displayRows.length);
  const activeRange: DiffChangeRange | null = activeTarget >= 0 ? changeRanges[activeTarget] ?? null : null;
  const activeHunk = activeRange?.hunkIndex ?? -1;
  const overviewMarkers = useMemo(() => {
    if (effectiveWrap) return wrappedOverview;
    const total = Math.max(1, displayRows.length);
    return overviewRanges.map((range) => ({
      kind: range.kind,
      top: (range.start / total) * 100,
      height: Math.max(((range.end - range.start + 1) / total) * 100, 0.35),
    }));
  }, [displayRows.length, effectiveWrap, overviewRanges, wrappedOverview]);

  useEffect(() => {
    const el = patchRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setViewportH(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, files.length]);

  // 自动换行时行高随内容变化，概览刻线与差异位置必须按真实 DOM 位置测量；
  // 虚拟滚动模式的行高固定为 LINE_H，直接用行下标换算。
  useLayoutEffect(() => {
    if (!effectiveWrap) { setWrappedRowTops([]); setWrappedOverview([]); return; }
    const lines = linesRef.current;
    if (!lines) return;
    const measure = () => {
      const contentHeight = lines.scrollHeight;
      if (!contentHeight) return;
      const positions = new Map<number, { top: number; bottom: number }>();
      const tops = new Array<number>(displayRows.length).fill(0);
      lines.querySelectorAll<HTMLElement>("[data-row-index]").forEach((element) => {
        const index = Number(element.dataset.rowIndex);
        if (!Number.isFinite(index)) return;
        positions.set(index, { top: element.offsetTop, bottom: element.offsetTop + element.offsetHeight });
        if (index >= 0 && index < tops.length) tops[index] = element.offsetTop;
      });
      setWrappedRowTops(tops);
      setWrappedOverview(overviewRanges.flatMap((range) => {
        const start = positions.get(range.start);
        const end = positions.get(range.end);
        if (!start || !end) return [];
        return [{
          kind: range.kind,
          top: (start.top / contentHeight) * 100,
          height: Math.max(((end.bottom - start.top) / contentHeight) * 100, 0.35),
        }];
      }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(lines);
    return () => observer.disconnect();
  }, [effectiveWrap, displayRows, overviewRanges]);

  useEffect(() => {
    const id = ++reqRef.current;
    setHighlight(new Map());
    if (!file || !highlightEnabled || contentLines.length === 0 || contentLines.length > MAX_HIGHLIGHT_LINES) return;
    const language = languageForPath(file.path);
    if (!language) return;
    if (!workerRef.current) workerRef.current = new Worker(new URL("../highlight.worker.ts", import.meta.url), { type: "module" });
    const worker = workerRef.current;
    const targets = contentLines.map((line) => ({ sourceIndex: line.sourceIndex, text: line.content }));
    worker.onmessage = (e: MessageEvent<HighlightResponse>) => {
      if (e.data.id !== reqRef.current) return;
      const map = new Map<number, string>();
      e.data.html.forEach((html, i) => { if (html !== null) map.set(targets[i].sourceIndex, html); });
      setHighlight(map);
    };
    worker.postMessage({ id, language, lines: targets.map((target) => target.text) });
  }, [file, contentLines, highlightEnabled]);

  useEffect(() => () => { workerRef.current?.terminate(); workerRef.current = null; }, []);
  useEffect(() => { setExpandedFolds(new Set()); }, [file]);

  const [filteredEntries, hiddenFiles] = useMemo(() => {
    const query = fileFilter.trim().toLocaleLowerCase();
    const matched = files
      .map((entry, index) => ({ file: entry, index }))
      .filter(({ file: entry }) => !query
        || entry.path.toLocaleLowerCase().includes(query)
        || (entry.oldPath ?? "").toLocaleLowerCase().includes(query));
    return [matched.slice(0, MAX_FILE_ROWS), Math.max(0, matched.length - MAX_FILE_ROWS)] as const;
  }, [fileFilter, files]);

  const rows = useMemo<DisplayRow[]>(() => {
    if (viewMode !== "tree") return filteredEntries.map(({ file: entry, index }) => ({ kind: "file", value: entry, index, depth: 0 }));
    return buildFileTreeRows(filteredEntries.map(({ file: entry, index }) => ({ path: entry.path, index, value: entry })), collapsed);
  }, [collapsed, filteredEntries, viewMode]);

  const { start, end } = diffWindow(displayRows.length, scrollTop, viewportH, LINE_H);
  useEffect(() => {
    const el = patchRef.current;
    if (!el) return;
    const top = effectiveWrap ? el.scrollTop : Math.min(el.scrollTop, Math.max(0, displayRows.length * LINE_H - el.clientHeight));
    el.scrollTop = top; setScrollTop(top);
  }, [displayRows, effectiveWrap]);

  const computeActiveTarget = useCallback(() => {
    const el = patchRef.current;
    if (!el || !targetsReady) return -1;
    return activeHunkIndex(targetTops, el.scrollTop, el.clientHeight, el.scrollHeight);
  }, [targetsReady, targetTops]);

  useEffect(() => { setActiveTarget(computeActiveTarget()); }, [computeActiveTarget, displayRows]);

  const goDiff = useCallback((direction: number) => {
    const el = patchRef.current;
    if (!el || !targetsReady) return;
    // 以当前差异块为游标并循环首尾：差异块不足一屏或位于底部时按钮仍可继续定位。
    const current = activeTarget >= 0 ? activeTarget : activeHunkIndex(targetTops, el.scrollTop, el.clientHeight, el.scrollHeight);
    const count = changeRanges.length;
    const next = current < 0
      ? (direction > 0 ? 0 : count - 1)
      : (current + direction + count) % count;
    // 目标块可能无法滚到顶部：位置夹到最大滚动范围，仍可到达。
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const top = Math.max(0, Math.min(maxScroll, targetTops[next] - 8));
    hunkNavRef.current = { index: next, scrollTop: top };
    el.scrollTop = top;
    setScrollTop(top);
    setActiveTarget(next);
  }, [activeTarget, changeRanges.length, targetTops, targetsReady]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const altArrow = event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown");
      const plainNext = !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "n" || event.key === "p");
      if (!altArrow && !plainNext) return;
      const root = rootRef.current;
      if (!root || root.offsetParent === null) return;
      const modals = document.querySelectorAll(".modal-backdrop");
      const topModal = modals[modals.length - 1];
      if (topModal && !topModal.contains(root)) return;
      if (document.querySelector(".context-menu")) return;
      const target = event.target as HTMLElement | null;
      // 普通输入框保留原生按键；编辑区的 contenteditable 仅放行 Alt+↑/↓ 差异定位。
      if (target?.closest("input, textarea, select")) return;
      if (!altArrow && target?.closest("[contenteditable='true']")) return;
      const active = document.activeElement as HTMLElement | null;
      if (!root.contains(active) && !target?.closest(".diff-view")) return;
      event.preventDefault();
      event.stopPropagation();
      const direction = plainNext ? (event.key === "n" ? 1 : -1) : (event.key === "ArrowUp" ? -1 : 1);
      goDiff(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goDiff]);

  const openLineMenu = (event: ReactMouseEvent, line: PatchLine, side: "old" | "new" | "auto" = "auto") => {
    if (line.kind !== "add" && line.kind !== "del" && line.kind !== "ctx") return;
    event.preventDefault();
    event.stopPropagation();
    const lineNo = side === "old" ? line.oldLine : side === "new" ? line.newLine : line.newLine ?? line.oldLine;
    const text = draft && line.newIndex != null ? draft.lines[line.newIndex] ?? "" : line.content;
    setLineMenu({ x: event.clientX, y: event.clientY, path: manifestFile?.path ?? file?.path ?? "", line: lineNo ?? 0, text });
  };

  const resetPatchScroll = () => { setScrollTop(0); setActiveTarget(-1); if (patchRef.current) patchRef.current.scrollTop = 0; };
  const selectFile = (index: number) => { selectedPath.current = files[index]?.path ?? null; setSelected(index); resetPatchScroll(); };
  // 过滤后若当前选中文件被隐藏，切到第一个匹配文件，避免列表与右侧 patch 脱节。
  useEffect(() => {
    if (!fileFilter.trim() || filteredEntries.length === 0) return;
    if (filteredEntries.some((entry) => entry.index === selected)) return;
    selectedPath.current = filteredEntries[0].file.path;
    setSelected(filteredEntries[0].index);
    setScrollTop(0); setActiveTarget(-1);
    if (patchRef.current) patchRef.current.scrollTop = 0;
  }, [fileFilter]);
  const changeDiffMode = (mode: DiffMode) => { setDiffPrefs({ mode }); setExpandedFolds(new Set()); resetPatchScroll(); };
  const changeWrap = (next: boolean) => setDiffPrefs({ wrap: next });
  const toggleCollapse = () => { updateDiffPrefs((current) => ({ collapse: !current.collapse })); setExpandedFolds(new Set()); resetPatchScroll(); };
  // 完整上下文会重新生成 patch（未修改行全部展开），滚动与折叠状态一并重置。
  const toggleFullContext = () => { updateDiffPrefs((current) => ({ fullContext: !current.fullContext })); setExpandedFolds(new Set()); resetPatchScroll(); };
  const toggleFold = (runId: string) => setExpandedFolds((prev) => {
    const next = new Set(prev);
    if (next.has(runId)) next.delete(runId); else next.add(runId);
    return next;
  });

  const cloneModel = (model: EditableTextModel): EditableTextModel => ({ lines: [...model.lines], trailingNewline: model.trailingNewline });
  const pushHistory = (next: EditableTextModel, structural: boolean) => {
    const now = Date.now();
    const grouped = !structural && now - lastEditAt.current <= UNDO_GROUP_MS;
    // 结构变化（换行 / 合并 / 粘贴）单独成一步，后续输入从新快照继续分组。
    lastEditAt.current = structural ? 0 : now;
    if (grouped && historyRef.current.length > 0) {
      historyRef.current[historyCursor.current] = cloneModel(next);
    } else {
      historyRef.current = [...historyRef.current.slice(0, historyCursor.current + 1), cloneModel(next)];
      historyCursor.current = historyRef.current.length - 1;
      if (historyRef.current.length > MAX_UNDO_SNAPSHOTS) {
        const drop = historyRef.current.length - MAX_UNDO_SNAPSHOTS;
        historyRef.current = historyRef.current.slice(drop);
        historyCursor.current = Math.max(0, historyCursor.current - drop);
      }
    }
    setHistoryRev((value) => value + 1);
  };
  const requestFocus = (lineIndex: number, offset: number) => {
    focusRequest.current = { lineIndex, offset };
    setFocusToken((value) => value + 1);
  };
  const applyDraft = (
    next: EditableTextModel,
    options: { structural?: boolean; sync?: boolean; focus?: { lineIndex: number; offset: number } } = {},
  ) => {
    pushHistory(next, !!options.structural);
    draftRef.current = next;
    setDraft(next);
    if (options.structural) setStructuralRev((value) => value + 1);
    if (options.structural || options.sync) setSyncRev((value) => value + 1);
    if (options.focus) requestFocus(options.focus.lineIndex, options.focus.offset);
  };
  const restoreHistory = (index: number) => {
    const model = cloneModel(historyRef.current[index]);
    draftRef.current = model;
    setDraft(model);
    setStructuralRev((value) => value + 1);
    setSyncRev((value) => value + 1);
    const lineIndex = Math.max(0, Math.min(lastLineRef.current, Math.max(0, model.lines.length - 1)));
    requestFocus(lineIndex, model.lines[lineIndex]?.length ?? 0);
  };
  const undo = () => {
    if (!editActive || historyCursor.current <= 0) return;
    historyCursor.current -= 1;
    lastEditAt.current = 0;
    restoreHistory(historyCursor.current);
  };
  const redo = () => {
    if (!editActive || historyCursor.current >= historyRef.current.length - 1) return;
    historyCursor.current += 1;
    lastEditAt.current = 0;
    restoreHistory(historyCursor.current);
  };
  const saveEditable = () => {
    if (!editing || !dirty || editing.saving) return;
    const text = serializeEditableText(draftRef.current ?? parseEditableText(editing.content));
    const eol = editing.content.includes("\r\n") ? "\r\n" : "\n";
    editing.onSave(eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text);
  };
  const revertEditable = async () => {
    if (!editing || !dirty) return;
    const ok = await confirm({
      title: "放弃未保存的修改？",
      body: `${editing.path} 的修改尚未保存。`,
      confirmLabel: "放弃修改",
      danger: true,
    });
    if (!ok) return;
    const model = parseEditableText(editing.content);
    draftRef.current = model;
    setDraft(model);
    historyRef.current = [model];
    historyCursor.current = 0;
    lastEditAt.current = 0;
    setStructuralRev((value) => value + 1);
    setSyncRev((value) => value + 1);
  };
  const updateLineText = (lineIndex: number, text: string, focus?: { lineIndex: number; offset: number }) => {
    const current = draftRef.current;
    if (!current) return;
    const lines = [...current.lines];
    const appended = lineIndex >= lines.length;
    while (lines.length <= lineIndex) lines.push("");
    lines[lineIndex] = text;
    applyDraft({ ...current, lines }, { structural: appended || lineIndex >= canonicalNewLineCount, sync: true, focus });
  };
  const handleLineInput = (lineIndex: number, raw: string) => {
    const current = draftRef.current;
    if (!current) return;
    lastLineRef.current = lineIndex;
    const text = raw.replace(/\r\n?/g, "\n");
    const lines = [...current.lines];
    const appended = lineIndex >= lines.length;
    while (lines.length <= lineIndex) lines.push("");
    if (text.includes("\n")) {
      // 粘贴 / 输入法一次性插入多行：拆成多行并重建 diff 结构。
      const parts = text.split("\n");
      lines.splice(lineIndex, 1, ...parts);
      applyDraft({ ...current, lines }, {
        structural: true,
        focus: { lineIndex: lineIndex + parts.length - 1, offset: (parts[parts.length - 1] ?? "").length },
      });
      return;
    }
    lines[lineIndex] = text;
    // 纯文本输入不重建结构，也不回写 DOM，避免打断光标 / 输入法；
    // 末尾虚拟行首次输入需要重建为真实行，并恢复光标。
    const structural = appended || lineIndex >= canonicalNewLineCount;
    applyDraft({ ...current, lines }, {
      structural,
      sync: structural,
      focus: structural ? { lineIndex, offset: text.length } : undefined,
    });
  };
  const handleLineKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>, lineIndex: number) => {
    const current = draftRef.current;
    if (!current) return;
    const element = event.currentTarget;
    const lines = [...current.lines];
    while (lines.length <= lineIndex) lines.push("");
    const text = lines[lineIndex] ?? "";
    if (event.key === "Enter") {
      event.preventDefault();
      const offset = caretOffset(element);
      lines[lineIndex] = text.slice(0, offset);
      lines.splice(lineIndex + 1, 0, text.slice(offset));
      applyDraft({ ...current, lines }, { structural: true, focus: { lineIndex: lineIndex + 1, offset: 0 } });
      return;
    }
    if (event.key === "Backspace") {
      if (caretOffset(element) !== 0) return;
      if (lineIndex === 0) { event.preventDefault(); return; }
      event.preventDefault();
      const previous = lines[lineIndex - 1] ?? "";
      lines[lineIndex - 1] = previous + text;
      lines.splice(lineIndex, 1);
      applyDraft({ ...current, lines }, { structural: true, focus: { lineIndex: lineIndex - 1, offset: previous.length } });
      return;
    }
    if (event.key === "Delete") {
      const offset = caretOffset(element);
      if (offset < text.length || lineIndex >= lines.length - 1) return;
      event.preventDefault();
      lines[lineIndex] = text + (lines[lineIndex + 1] ?? "");
      lines.splice(lineIndex + 1, 1);
      applyDraft({ ...current, lines }, { structural: true, focus: { lineIndex, offset: text.length } });
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const offset = caretOffset(element);
      updateLineText(lineIndex, `${text.slice(0, offset)}  ${text.slice(offset)}`, { lineIndex, offset: offset + 2 });
    }
  };
  const handleLinePaste = (event: ReactClipboardEvent<HTMLSpanElement>, lineIndex: number) => {
    const current = draftRef.current;
    if (!current) return;
    // 编辑区只接受纯文本，避免富文本 HTML 注入 contenteditable。
    event.preventDefault();
    const clipboard = event.clipboardData.getData("text");
    if (!clipboard) return;
    const text = current.lines[lineIndex] ?? "";
    const offset = caretOffset(event.currentTarget);
    const parts = normalizeEol(clipboard).split("\n");
    const lines = [...current.lines];
    if (parts.length === 1) {
      lines[lineIndex] = `${text.slice(0, offset)}${parts[0]}${text.slice(offset)}`;
      applyDraft({ ...current, lines }, {
        structural: lineIndex >= canonicalNewLineCount,
        sync: true,
        focus: { lineIndex, offset: offset + parts[0].length },
      });
      return;
    }
    const first = `${text.slice(0, offset)}${parts[0]}`;
    const last = `${parts[parts.length - 1]}${text.slice(offset)}`;
    const inserted = [first, ...parts.slice(1, -1), last];
    lines.splice(lineIndex, 1, ...inserted);
    applyDraft({ ...current, lines }, {
      structural: true,
      focus: { lineIndex: lineIndex + inserted.length - 1, offset: parts[parts.length - 1].length },
    });
  };
  const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!editing) return;
    const target = event.target as HTMLElement | null;
    // 文件过滤等普通输入框保留浏览器原生撤销；只有 Diff 编辑区接管快捷键。
    if (target?.closest("input, textarea, select") && !target.closest("[data-edit-line]")) return;
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === "s") { event.preventDefault(); saveEditable(); }
    else if (key === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    else if (key === "y") { event.preventDefault(); redo(); }
  };
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    const target = linesRef.current?.querySelector<HTMLElement>(`[data-edit-line="${request.lineIndex}"]`)
      ?? linesRef.current?.querySelector<HTMLElement>("[data-edit-line]");
    if (!target) return;
    focusRequest.current = null;
    target.scrollIntoView({ block: "nearest" });
    placeCaret(target, request.offset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusToken]);

  const renderContent = (line: PatchLine) => {
    const html = highlight.get(line.sourceIndex);
    const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
    const editableLine = !!editing && (line.kind === "add" || line.kind === "ctx") && line.newIndex != null;
    return <>
      <span className="diff-no diff-no-old">{line.oldLine ?? ""}</span>
      <span className="diff-no diff-no-new">{line.newLine ?? ""}</span>
      <span className="diff-sign">{sign}</span>
      {editableLine && draft
        ? <EditableText
            lineIndex={line.newIndex as number}
            text={draft.lines[line.newIndex as number] ?? ""}
            syncRev={syncRev}
            onInput={handleLineInput}
            onKeyDown={handleLineKeyDown}
            onPaste={handleLinePaste}
          />
        : html !== undefined
          ? <span className="diff-text" dangerouslySetInnerHTML={{ __html: html }} />
          : <span className="diff-text">{line.content || " "}</span>}
    </>;
  };

  const renderFold = (row: Extract<InlineRow | SplitRow, { kind: "fold" }>, index: number) => (
    <button
      key={`fold-${row.runId}`}
      type="button"
      className={`diff-line line-fold${effectiveWrap ? " wrapped" : ""}`}
      style={effectiveWrap ? undefined : { top: index * LINE_H, height: LINE_H }}
      data-row-index={index}
      title="展开未修改片段"
      onClick={() => toggleFold(row.runId)}
    >
      ⋯ {row.count} 行未修改（点击展开）
    </button>
  );

  /** 原地编辑未修改时，把本地 diff 的 hunk 转成可 apply 的单块补丁；下标与当前显示一致。 */
  const hunkPatchText = (hunkIndex: number): string | undefined => {
    if (!editActive || !manifestFile) return undefined;
    const hunk = parsed.hunks[hunkIndex];
    if (!hunk) return undefined;
    const end = parsed.hunks[hunkIndex + 1]?.row ?? parsed.lines.length;
    const oldPath = manifestFile.oldPath ?? manifestFile.path;
    const headers = [`diff --git a/${oldPath} b/${manifestFile.path}`];
    if (manifestFile.status === "new" || manifestFile.status === "added") headers.push("--- /dev/null", `+++ b/${manifestFile.path}`);
    else if (manifestFile.status === "deleted") headers.push(`--- a/${oldPath}`, "+++ /dev/null");
    else headers.push(`--- a/${oldPath}`, `+++ b/${manifestFile.path}`);
    return `${[...headers, ...parsed.lines.slice(hunk.row, end).map((line) => line.text)].join("\n")}\n`;
  };

  const renderHunkBar = (line: PatchLine) => {
    const hunkIdx = line.hunkIndex;
    // 有未保存修改时本地 hunk 与后端 patch 不一致，先隐藏暂存 / 丢弃块，保存后再操作。
    if (!hunkActions || !file || hunkIdx === null || dirty) return line.text;
    const patchText = hunkPatchText(hunkIdx);
    return (
      <div className="diff-hunk-bar">
        <span className="diff-hunk-header-text">{line.text}</span>
        <span className="diff-hunk-buttons">
          <button
            type="button"
            className="hunk-action-btn"
            disabled={hunkActions.busy}
            onClick={(e) => { e.stopPropagation(); hunkActions.onStageHunk(file, hunkIdx, patchText); }}
          >
            {hunkActions.staged ? "取消暂存块" : "暂存块"}
          </button>
          {!hunkActions.staged && hunkActions.onDiscardHunk && (
            <button
              type="button"
              className="hunk-action-btn danger"
              disabled={hunkActions.busy}
              onClick={(e) => { e.stopPropagation(); hunkActions.onDiscardHunk?.(file, hunkIdx, patchText); }}
            >
              丢弃块…
            </button>
          )}
        </span>
      </div>
    );
  };

  const renderInlineRow = (row: InlineRow, index: number) => {
    if (row.kind === "fold") return renderFold(row, index);
    const line = row.line;
    const style = effectiveWrap ? undefined : { top: index * LINE_H, height: LINE_H };
    const active = line.kind === "hunk" && line.hunkIndex === activeHunk ? " active-hunk" : "";
    const activeChange = !!activeRange && index >= activeRange.start && index <= activeRange.end ? " active-change" : "";
    const className = `diff-line line-${line.kind}${effectiveWrap ? " wrapped" : ""}${active}${activeChange}`;
    if (line.kind === "hunk") return <div key={`line-${line.sourceIndex}`} className={className} style={style} data-row-index={index} data-hunk-row="">{renderHunkBar(line)}</div>;
    if (line.kind === "meta" || line.kind === "note") return <div key={`line-${line.sourceIndex}`} className={className} style={style} data-row-index={index}>{line.text}</div>;
    return <div key={`line-${line.sourceIndex}`} className={className} style={style} data-row-index={index} onContextMenu={(e) => openLineMenu(e, line)}>{renderContent(line)}</div>;
  };

  const renderCell = (line: PatchLine | null, side: "old" | "new") => {
    if (!line) return <div className="diff-cell empty" aria-hidden="true" />;
    const lineClass = line.kind === "add" ? " line-add" : line.kind === "del" ? " line-del" : "";
    const lineNo = side === "old" ? line.oldLine : line.newLine;
    const sign = side === "old" ? (line.kind === "del" ? "-" : line.kind === "ctx" ? " " : "") : (line.kind === "add" ? "+" : line.kind === "ctx" ? " " : "");
    const html = highlight.get(line.sourceIndex);
    // 并排视图只有右侧（新侧）可编辑，左侧基线始终只读。
    const editableLine = !!editing && !!draft && side === "new" && (line.kind === "add" || line.kind === "ctx") && line.newIndex != null;
    return (
      <div className={`diff-cell${lineClass}${effectiveWrap ? " wrapped" : ""}`} onContextMenu={(e) => openLineMenu(e, line, side)}>
        <span className="diff-no">{lineNo ?? ""}</span>
        <span className="diff-sign">{sign}</span>
        {editableLine
          ? <EditableText
              lineIndex={line.newIndex as number}
              text={draft.lines[line.newIndex as number] ?? ""}
              syncRev={syncRev}
              onInput={handleLineInput}
              onKeyDown={handleLineKeyDown}
              onPaste={handleLinePaste}
            />
          : html !== undefined
            ? <span className="diff-text" dangerouslySetInnerHTML={{ __html: html }} />
            : <span className="diff-text">{line.content || " "}</span>}
      </div>
    );
  };

  const renderSplitRow = (row: SplitRow, index: number) => {
    if (row.kind === "fold") return renderFold(row, index);
    const style = effectiveWrap ? undefined : { top: index * LINE_H, height: LINE_H };
    if (row.kind === "whole") {
      const line = row.line;
      const active = line.kind === "hunk" && line.hunkIndex === activeHunk ? " active-hunk" : "";
      return <div key={`whole-${line.sourceIndex}`} className={`diff-line line-${line.kind}${effectiveWrap ? " wrapped" : ""}${active}`} style={style} data-row-index={index} data-hunk-row={line.kind === "hunk" ? "" : undefined}>{line.kind === "hunk" ? renderHunkBar(line) : line.text}</div>;
    }
    const activeChange = !!activeRange && index >= activeRange.start && index <= activeRange.end ? " active-change" : "";
    return <div key={`pair-${index}`} className={`diff-row${effectiveWrap ? " wrapped" : ""}${activeChange}`} style={style} data-row-index={index}>{renderCell(row.left, "old")}{renderCell(row.right, "new")}</div>;
  };

  const renderRow = (row: InlineRow | SplitRow, index: number) => (
    diffMode === "inline" ? renderInlineRow(row as InlineRow, index) : renderSplitRow(row as SplitRow, index)
  );

  if (loading) return <div className="empty-state"><span className="spinner" /><span>正在加载差异…</span></div>;
  if (files.length === 0) return <div className="empty-state"><Icon name="changes" size={28} /><strong>无变更内容</strong><span>选择其它提交或文件查看差异。</span></div>;

  const showFileList = showFileHeader && files.length > 1;
  const hasHunks = changeRanges.length > 0;

  return (
    <div className="diff-view" ref={rootRef} onKeyDown={editing ? handleEditorKeyDown : undefined}>
      <div className="diff-body">
        {showFileList && (
          <div className="diff-file-column">
            <div className="diff-file-header">
              <span>文件 ({filteredEntries.length}{hiddenFiles > 0 ? `/${files.length}` : ""})</span>
              <FileListViewControl />
            </div>
            <div className="diff-file-filter">
              <Icon name="search" size={13} />
              <input aria-label="过滤差异文件" placeholder="过滤文件…" value={fileFilter} onChange={(e) => setFileFilter(e.target.value)} />
              {fileFilter && <button type="button" className="filter-clear" aria-label="清除文件过滤" title="清除文件过滤" onClick={() => setFileFilter("")}><Icon name="close" size={12} /></button>}
            </div>
            {hiddenFiles > 0 && <div className="diff-file-note">仅显示前 {MAX_FILE_ROWS} 个匹配文件，请继续输入以缩小范围。</div>}
            <div className="diff-file-list" role="listbox" aria-label="差异文件">
              {rows.map((row) => {
                if (row.kind === "dir") {
                  const folded = collapsed.has(row.path);
                  return (
                    <button className="diff-directory file-tree-dir" key={`dir-${row.path}`} title={row.path} onClick={() => setCollapsed((prev) => { const next = new Set(prev); if (next.has(row.path)) next.delete(row.path); else next.add(row.path); return next; })}>
                      <TreeIndents depth={row.depth} />
                      <TreeDisclosure folded={folded} />
                      <TreeFolderIcon folded={folded} />
                      <span className="tree-dir-name">{row.path.split("/").pop()}</span>
                    </button>
                  );
                }
                const { name, dir } = splitFilePath(row.value.path);
                return (
                  <div
                    key={`${row.value.path}-${row.index}`}
                    className={`diff-file-item mode-${viewMode}${row.index === selected ? " selected" : ""}`}
                    data-file-index={row.index}
                    role="option"
                    aria-selected={row.index === selected}
                    tabIndex={row.index === selected ? 0 : -1}
                    title={row.value.oldPath ? `${row.value.oldPath} → ${row.value.path}` : row.value.path}
                    onClick={() => selectFile(row.index)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectFile(row.index); } else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const visible = rows.filter((r): r is Extract<DisplayRow, { kind: "file" }> => r.kind === "file"); const current = visible.findIndex((r) => r.index === selected); const next = visible[Math.max(0, Math.min(visible.length - 1, current + (e.key === "ArrowDown" ? 1 : -1)))]?.index ?? selected; selectFile(next); (e.currentTarget.parentElement?.querySelector(`[data-file-index="${next}"]`) as HTMLElement | null)?.focus(); } }}
                    onContextMenu={(e) => {
                      if (!onFileAction) return;
                      e.preventDefault(); selectFile(row.index); setMenu({ x: e.clientX, y: e.clientY, file: row.value });
                    }}
                  >
                    <TreeIndents depth={fileRowIndent(row.depth)} />
                    <span className={`file-status status-${row.value.status}`}>{row.value.status[0].toUpperCase()}</span>
                    <span className="file-path">{viewMode === "path" ? row.value.path : name}</span>
                    {viewMode === "file-dir" && dir && <span className="file-dir">{dir}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        <div className="diff-main">
          <div className="diff-toolbar">
            {showFileHeader && <span className="panel-title">{manifestFile?.path}</span>}
            {showStats && <span className="diff-stat" aria-label={`新增 ${additions} 行，删除 ${deletions} 行`}><span className="diff-stat-add">+{additions}</span><span className="diff-stat-del">−{deletions}</span></span>}
            {showStats && <span className="diff-toolbar-separator" aria-hidden="true" />}
            <div className="diff-mode-group" role="group" aria-label="差异视图模式">
              <button className={`icon-button${diffMode === "inline" ? " active" : ""}`} aria-pressed={diffMode === "inline"} title="Show In-Line（行内差异）" aria-label="行内差异" onClick={() => changeDiffMode("inline")}><Icon name="inline" size={14} /></button>
              <button className={`icon-button${diffMode === "split" ? " active" : ""}`} aria-pressed={diffMode === "split"} title="Show Side-by-Side（并排差异）" aria-label="并排差异" onClick={() => changeDiffMode("split")}><Icon name="split" size={14} /></button>
            </div>
            <button className="icon-button diff-prev" title="上一处差异 (Alt+↑ / p)" aria-label="上一处差异" disabled={!hasHunks} onClick={() => goDiff(-1)}><Icon name="chevron-down" size={14} /></button>
            <button className="icon-button" title="下一处差异 (Alt+↓ / n)" aria-label="下一处差异" disabled={!hasHunks} onClick={() => goDiff(1)}><Icon name="chevron-down" size={14} /></button>
            <span className="diff-hunk-count" title="当前差异块 / 总数">{hasHunks ? `${activeTarget < 0 ? "—" : activeTarget + 1}/${changeRanges.length}` : "—"}</span>
            <button className={`icon-button${collapse ? " active" : ""}`} aria-pressed={collapse} title="Collapse Unchanged Fragments（折叠未修改片段）" aria-label="折叠未修改片段" onClick={toggleCollapse}><Icon name="collapse" size={14} /></button>
            <button className={`icon-button${wrap ? " active" : ""}`} aria-pressed={wrap} disabled={contentLines.length > MAX_HIGHLIGHT_LINES} title={contentLines.length > MAX_HIGHLIGHT_LINES ? "超大 patch 不支持自动换行" : "Wrap Lines（自动换行）"} aria-label="自动换行" onClick={() => changeWrap(!wrap)}><Icon name="wrap" size={14} /></button>
            {loadFile && <button className={`icon-button${fullContext ? " active" : ""}`} aria-pressed={fullContext} title="Show Full Content（显示完整内容）" aria-label="显示完整内容" onClick={toggleFullContext}><Icon name="full-context" size={14} /></button>}
            {editing && <>
              <span className="diff-toolbar-separator" aria-hidden="true" />
              {dirty && <span className="diff-dirty-hint" title="修改尚未保存到工作区">未保存</span>}
              <button className="icon-button" disabled={!canUndo} title="撤销 (Ctrl+Z)" aria-label="撤销" onClick={undo}><Icon name="undo" size={14} /></button>
              <button className="icon-button" disabled={!canRedo} title="重做 (Ctrl+Y)" aria-label="重做" onClick={redo}><Icon name="redo" size={14} /></button>
              <button className="primary diff-save-button" disabled={!dirty || !!editing.saving} title="保存到工作区 (Ctrl+S)" onClick={saveEditable}>
                {editing.saving ? <span className="spinner" /> : <Icon name="check" size={14} />}保存
              </button>
              <button className="icon-button" disabled={!dirty || !!editing.saving} title="放弃修改，恢复读取到的内容" aria-label="放弃修改" onClick={() => void revertEditable()}><Icon name="restore" size={14} /></button>
            </>}
            <button className="icon-button" title="复制当前 patch" aria-label="复制当前 patch" onClick={() => { const text = editActive ? parsed.lines.map((line) => line.text).join("\n") : file?.patch; if (text) void navigator.clipboard?.writeText(text); }}><Icon name="copy" size={14} /></button>
          </div>
          {notice && <InlineError message={notice} />}
          {editing?.error && <InlineError message={editing.error} />}
          {file?.truncated && <div className="truncated-hint" role="status">文件或 patch 超过安全限制，未完整显示；请使用外部工具查看。</div>}
          <div className="diff-patch-wrap">
            <div className={`diff-patch${effectiveWrap ? " wrap" : ""}`} tabIndex={0} aria-label={editing ? "差异编辑区" : "差异内容"} onScroll={(e) => {
              const pending = hunkNavRef.current;
              hunkNavRef.current = null;
              setScrollTop(e.currentTarget.scrollTop);
              setActiveTarget(pending && Math.abs(e.currentTarget.scrollTop - pending.scrollTop) <= 1 ? pending.index : computeActiveTarget());
            }} ref={patchRef}>
              {patchLoading ? <div className="empty-state"><span className="spinner" />正在读取单文件 diff…</div> : patchError ? <div className="empty-state" role="alert">{patchError}</div> : file?.isBinary ? <div className="empty-state"><Icon name="file" size={28} /><span>二进制文件，无法显示文本 diff</span></div> : (
                <div ref={linesRef} className={`diff-lines${diffMode === "split" ? " split" : ""}${effectiveWrap ? " wrapped" : ""}${editing ? " editable" : ""}`} style={effectiveWrap ? undefined : { height: displayRows.length * LINE_H }}>
                  {(effectiveWrap ? displayRows : displayRows.slice(start, end)).map((row, i) => renderRow(row, effectiveWrap ? i : start + i))}
                </div>
              )}
              {!patchLoading && !patchError && !file?.isBinary && editableVisibleLines.length === 0 && !file?.truncated && <div className="panel-hint">无文本差异（可能仅权限/路径变化）</div>}
              {wrap && !effectiveWrap && <div className="panel-hint">巨型 patch 使用虚拟滚动，已暂停换行。</div>}
            </div>
            {overviewMarkers.length > 0 && <div className="diff-overview" aria-hidden="true">
              {overviewMarkers.map((marker, index) => <span
                key={`${marker.kind}-${index}`}
                className={`diff-overview-${marker.kind}`}
                style={{ top: `${marker.top}%`, height: `${marker.height}%` }}
              />)}
            </div>}
          </div>
        </div>
      </div>
      {menu && onFileAction && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} ariaLabel={`${menu.file.path} 操作`} items={[
        { id: "open", label: "打开文件", icon: "external", onSelect: () => onFileAction("open", menu.file) },
        { id: "history", label: "查看文件历史", icon: "history", onSelect: () => onFileAction("history", menu.file) },
        { id: "blame", label: "Blame（逐行归属）", onSelect: () => onFileAction("blame", menu.file) },
        { id: "sep", separator: true },
        { id: "reveal", label: "在文件管理器中显示", icon: "folder", onSelect: () => onFileAction("reveal", menu.file) },
        { id: "copy", label: "复制相对路径", icon: "copy", onSelect: () => onFileAction("copy-path", menu.file) },
      ]} />}
      {lineMenu && <ContextMenu x={lineMenu.x} y={lineMenu.y} onClose={() => setLineMenu(null)} ariaLabel="差异行操作" items={[
        { id: "copy-ref", label: `复制 ${lineMenu.path}:${lineMenu.line}`, icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(`${lineMenu.path}:${lineMenu.line}`); } },
        { id: "copy-text", label: "复制行内容", icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(lineMenu.text); } },
      ]} />}
    </div>
  );
}

interface EditableTextProps {
  lineIndex: number;
  text: string;
  syncRev: number;
  onInput: (lineIndex: number, text: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLSpanElement>, lineIndex: number) => void;
  onPaste: (event: ReactClipboardEvent<HTMLSpanElement>, lineIndex: number) => void;
}

/** contenteditable 行：非受控渲染，只有撤销 / 还原 / 结构变化时才把草稿写回 DOM。 */
function EditableText({ lineIndex, text, syncRev, onInput, onKeyDown, onPaste }: EditableTextProps) {
  const elementRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (element && element.textContent !== text) element.textContent = text;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncRev]);
  return (
    <span
      ref={elementRef}
      className="diff-text diff-text-editable"
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-label={`第 ${lineIndex + 1} 行`}
      data-edit-line={lineIndex}
      onInput={(event) => onInput(lineIndex, event.currentTarget.textContent ?? "")}
      onKeyDown={(event) => onKeyDown(event, lineIndex)}
      onPaste={(event) => onPaste(event, lineIndex)}
    />
  );
}

/** 当前光标在 contenteditable 行内的字符偏移（跨 text 节点累加）。 */
function caretOffset(element: HTMLElement): number {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return 0;
  const current = selection.getRangeAt(0);
  // 选区不在当前行内时（例如刚点过工具栏），按行尾处理，避免 setEnd 越界。
  if (!element.contains(current.endContainer)) return element.textContent?.length ?? 0;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.setEnd(current.endContainer, current.endOffset);
  return range.toString().length;
}

function placeCaret(element: HTMLElement, offset: number): void {
  element.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  let remaining = Math.max(0, offset);
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) {
      range.setStart(node, remaining);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    remaining -= length;
    node = walker.nextNode();
  }
  range.selectNodeContents(element);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}
