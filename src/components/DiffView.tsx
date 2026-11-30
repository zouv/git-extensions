import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { FileDiff } from "../types";
import {
  buildFileTreeRows, buildInlineRows, buildSplitRows, diffWindow, fileRowIndent, isHunkRow,
  parsePatch, selectedFileIndex,
} from "../viewState";
import type { FileTreeRow, InlineRow, PatchLine, SplitRow } from "../viewState";
import { getDiffPrefs, setDiffPrefs, subscribeDiffPrefs, updateDiffPrefs } from "../diffPrefs";
import type { DiffMode } from "../diffPrefs";
import { languageForPath } from "../languages";
import type { HighlightResponse } from "../highlight.worker";
import FileListViewControl, { useChangesViewMode } from "./FileListViewControl";
import ContextMenu from "../ui/ContextMenu";
import Icon from "../ui/Icon";
import { splitFilePath, TreeDisclosure, TreeFolderIcon, TreeIndents } from "../ui/FileTree";

const LINE_H = 20;
const MAX_HIGHLIGHT_LINES = 5000;
const MAX_FILE_ROWS = 500;

export type FileAction = "history" | "blame" | "open" | "reveal" | "copy-path";
type LineMenu = { x: number; y: number; path: string; line: number; text: string };

export interface HunkActions {
  staged: boolean;
  busy?: boolean;
  onStageHunk: (file: FileDiff, hunkIndex: number) => void;
  onDiscardHunk?: (file: FileDiff, hunkIndex: number) => void;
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
}

type DisplayRow = FileTreeRow<FileDiff>;

export default function DiffView({ files, loading, highlightEnabled = true, onFileAction, loadFile, showFileHeader = true, showStats = true, hunkActions }: Props) {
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
  const [activeHunk, setActiveHunk] = useState(-1);
  const workerRef = useRef<Worker | null>(null);
  const reqRef = useRef(0);
  const patchRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const selectedPath = useRef<string | null>(null);
  useEffect(() => { setSelected(selectedFileIndex(files, selectedPath.current)); }, [files]);

  const manifestFile = files.length > 0 ? files[Math.min(selected, files.length - 1)] : null;
  const [loaded, setLoaded] = useState<{ source: FileDiff; fullContext: boolean; value: FileDiff | null } | null>(null);
  const [patchError, setPatchError] = useState("");
  const lazySequence = useRef(0);
  const loadedMatches = !!loaded && loaded.source === manifestFile && loaded.fullContext === fullContext;
  // 清单已带 patch（如变更预览）且未要求完整上下文时直接使用，避免重复请求。
  const inlinePatch = !fullContext && !!manifestFile?.patch;
  const file = loadFile ? (loadedMatches ? loaded.value : inlinePatch ? manifestFile : null) : manifestFile;
  const patchLoading = !!loadFile && !!manifestFile && !loadedMatches && !inlinePatch && !patchError;
  useEffect(() => {
    const id = ++lazySequence.current; setPatchError("");
    if (!loadFile || !manifestFile || inlinePatch) return;
    loadFile(manifestFile, fullContext).then((value) => { if (id === lazySequence.current) setLoaded({ source: manifestFile, fullContext, value }); })
      .catch((e) => { if (id === lazySequence.current) { setPatchError(String(e)); setLoaded({ source: manifestFile, fullContext, value: null }); } });
    return () => { lazySequence.current++; };
  }, [manifestFile, loadFile, fullContext, inlinePatch]);

  const parsed = useMemo(() => parsePatch(file?.patch ?? ""), [file]);
  const additions = useMemo(() => parsed.lines.filter((line) => line.kind === "add").length, [parsed]);
  const deletions = useMemo(() => parsed.lines.filter((line) => line.kind === "del").length, [parsed]);
  const contentLines = useMemo(() => parsed.lines.filter((line) => line.kind === "add" || line.kind === "del" || line.kind === "ctx"), [parsed]);
  // 单文件预览不重复显示文件名：隐藏 diff/index/---/+++ 这些标准路径头。
  const visibleLines = useMemo(() => showFileHeader
    ? parsed.lines
    : parsed.lines.filter((line) => !(line.kind === "meta" && /^(diff --git|index |--- |\+\+\+ )/.test(line.text))), [parsed, showFileHeader]);
  const displayRows = useMemo(
    () => diffMode === "inline"
      ? buildInlineRows(visibleLines, collapse, expandedFolds)
      : buildSplitRows(visibleLines, collapse, expandedFolds),
    [collapse, diffMode, expandedFolds, visibleLines],
  );
  const hunkRows = useMemo(() => displayRows.reduce<number[]>((rows, row, index) => {
    if (isHunkRow(row)) rows.push(index);
    return rows;
  }, []), [displayRows]);
  const effectiveWrap = wrap && contentLines.length <= MAX_HIGHLIGHT_LINES;

  useEffect(() => {
    const el = patchRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setViewportH(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, files.length]);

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

  const computeActiveHunk = useCallback(() => {
    const el = patchRef.current;
    if (!el || hunkRows.length === 0) return -1;
    if (effectiveWrap) {
      const headers = [...el.querySelectorAll<HTMLElement>("[data-hunk-row]")];
      let index = -1;
      headers.forEach((header, i) => { if (header.offsetTop <= el.scrollTop + 8) index = i; });
      return index;
    }
    const row = Math.floor(el.scrollTop / LINE_H);
    let index = -1;
    hunkRows.forEach((hunkRow, i) => { if (hunkRow <= row + 1) index = i; });
    return index;
  }, [effectiveWrap, hunkRows]);

  useEffect(() => { setActiveHunk(computeActiveHunk()); }, [computeActiveHunk, displayRows]);

  const goDiff = useCallback((direction: number) => {
    const el = patchRef.current;
    if (!el || hunkRows.length === 0) return;
    const current = computeActiveHunk();
    const next = direction > 0
      ? Math.min(hunkRows.length - 1, current < 0 ? 0 : current + 1)
      : Math.max(0, current < 0 ? 0 : current - 1);
    if (effectiveWrap) {
      const header = el.querySelectorAll<HTMLElement>("[data-hunk-row]")[next];
      if (header) el.scrollTop = Math.max(0, header.offsetTop - 8);
    } else {
      el.scrollTop = Math.max(0, hunkRows[next] * LINE_H - 8);
    }
    setScrollTop(el.scrollTop);
    setActiveHunk(next);
  }, [computeActiveHunk, effectiveWrap, hunkRows]);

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
      if ((event.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (plainNext) {
        const active = document.activeElement as HTMLElement | null;
        if (!root.contains(active) && !(event.target as HTMLElement | null)?.closest(".diff-view")) return;
      }
      event.preventDefault();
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
    setLineMenu({ x: event.clientX, y: event.clientY, path: manifestFile?.path ?? file?.path ?? "", line: lineNo ?? 0, text: line.content });
  };

  const resetPatchScroll = () => { setScrollTop(0); setActiveHunk(-1); if (patchRef.current) patchRef.current.scrollTop = 0; };
  const selectFile = (index: number) => { selectedPath.current = files[index]?.path ?? null; setSelected(index); resetPatchScroll(); };
  // 过滤后若当前选中文件被隐藏，切到第一个匹配文件，避免列表与右侧 patch 脱节。
  useEffect(() => {
    if (!fileFilter.trim() || filteredEntries.length === 0) return;
    if (filteredEntries.some((entry) => entry.index === selected)) return;
    selectedPath.current = filteredEntries[0].file.path;
    setSelected(filteredEntries[0].index);
    setScrollTop(0); setActiveHunk(-1);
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

  const renderContent = (line: PatchLine) => {
    const html = highlight.get(line.sourceIndex);
    const sign = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
    return <>
      <span className="diff-no diff-no-old">{line.oldLine ?? ""}</span>
      <span className="diff-no diff-no-new">{line.newLine ?? ""}</span>
      <span className="diff-sign">{sign}</span>
      {html !== undefined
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
      title="展开未修改片段"
      onClick={() => toggleFold(row.runId)}
    >
      ⋯ {row.count} 行未修改（点击展开）
    </button>
  );

  const renderHunkBar = (line: PatchLine) => {
    const hunkIdx = line.hunkIndex;
    if (!hunkActions || !file || hunkIdx === null) return line.text;
    return (
      <div className="diff-hunk-bar">
        <span className="diff-hunk-header-text">{line.text}</span>
        <span className="diff-hunk-buttons">
          <button
            type="button"
            className="hunk-action-btn"
            disabled={hunkActions.busy}
            onClick={(e) => { e.stopPropagation(); hunkActions.onStageHunk(file, hunkIdx); }}
          >
            {hunkActions.staged ? "取消暂存块" : "暂存块"}
          </button>
          {!hunkActions.staged && hunkActions.onDiscardHunk && (
            <button
              type="button"
              className="hunk-action-btn danger"
              disabled={hunkActions.busy}
              onClick={(e) => { e.stopPropagation(); hunkActions.onDiscardHunk?.(file, hunkIdx); }}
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
    const className = `diff-line line-${line.kind}${effectiveWrap ? " wrapped" : ""}`;
    if (line.kind === "hunk") return <div key={`line-${line.sourceIndex}`} className={className} style={style} data-hunk-row="">{renderHunkBar(line)}</div>;
    if (line.kind === "meta" || line.kind === "note") return <div key={`line-${line.sourceIndex}`} className={className} style={style}>{line.text}</div>;
    return <div key={`line-${line.sourceIndex}`} className={className} style={style} onContextMenu={(e) => openLineMenu(e, line)}>{renderContent(line)}</div>;
  };

  const renderCell = (line: PatchLine | null, side: "old" | "new") => {
    if (!line) return <div className="diff-cell empty" aria-hidden="true" />;
    const lineClass = line.kind === "add" ? " line-add" : line.kind === "del" ? " line-del" : "";
    const lineNo = side === "old" ? line.oldLine : line.newLine;
    const sign = side === "old" ? (line.kind === "del" ? "-" : line.kind === "ctx" ? " " : "") : (line.kind === "add" ? "+" : line.kind === "ctx" ? " " : "");
    const html = highlight.get(line.sourceIndex);
    return (
      <div className={`diff-cell${lineClass}${effectiveWrap ? " wrapped" : ""}`} onContextMenu={(e) => openLineMenu(e, line, side)}>
        <span className="diff-no">{lineNo ?? ""}</span>
        <span className="diff-sign">{sign}</span>
        {html !== undefined ? <span className="diff-text" dangerouslySetInnerHTML={{ __html: html }} /> : <span className="diff-text">{line.content || " "}</span>}
      </div>
    );
  };

  const renderSplitRow = (row: SplitRow, index: number) => {
    if (row.kind === "fold") return renderFold(row, index);
    const style = effectiveWrap ? undefined : { top: index * LINE_H, height: LINE_H };
    if (row.kind === "whole") {
      const line = row.line;
      return <div key={`whole-${line.sourceIndex}`} className={`diff-line line-${line.kind}${effectiveWrap ? " wrapped" : ""}`} style={style} data-hunk-row={line.kind === "hunk" ? "" : undefined}>{line.kind === "hunk" ? renderHunkBar(line) : line.text}</div>;
    }
    return <div key={`pair-${index}`} className={`diff-row${effectiveWrap ? " wrapped" : ""}`} style={style}>{renderCell(row.left, "old")}{renderCell(row.right, "new")}</div>;
  };

  const renderRow = (row: InlineRow | SplitRow, index: number) => (
    diffMode === "inline" ? renderInlineRow(row as InlineRow, index) : renderSplitRow(row as SplitRow, index)
  );

  if (loading) return <div className="empty-state"><span className="spinner" /><span>正在加载差异…</span></div>;
  if (files.length === 0) return <div className="empty-state"><Icon name="changes" size={28} /><strong>无变更内容</strong><span>选择其它提交或文件查看差异。</span></div>;

  const showFileList = showFileHeader && files.length > 1;
  const hasHunks = hunkRows.length > 0;

  return (
    <div className="diff-view" ref={rootRef}>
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
            <button className="icon-button diff-prev" title="上一处差异 (Alt+↑ / p)" aria-label="上一处差异" disabled={!hasHunks || activeHunk <= 0} onClick={() => goDiff(-1)}><Icon name="chevron-down" size={14} /></button>
            <button className="icon-button" title="下一处差异 (Alt+↓ / n)" aria-label="下一处差异" disabled={!hasHunks || activeHunk >= hunkRows.length - 1} onClick={() => goDiff(1)}><Icon name="chevron-down" size={14} /></button>
            <span className="diff-hunk-count" title="当前差异块 / 总数">{hasHunks ? `${Math.max(activeHunk, 0) + 1}/${hunkRows.length}` : "—"}</span>
            <button className={`icon-button${collapse ? " active" : ""}`} aria-pressed={collapse} title="Collapse Unchanged Fragments（折叠未修改片段）" aria-label="折叠未修改片段" onClick={toggleCollapse}><Icon name="collapse" size={14} /></button>
            <button className={`icon-button${wrap ? " active" : ""}`} aria-pressed={wrap} disabled={contentLines.length > MAX_HIGHLIGHT_LINES} title={contentLines.length > MAX_HIGHLIGHT_LINES ? "超大 patch 不支持自动换行" : "Wrap Lines（自动换行）"} aria-label="自动换行" onClick={() => changeWrap(!wrap)}><Icon name="wrap" size={14} /></button>
            {loadFile && <button className={`icon-button${fullContext ? " active" : ""}`} aria-pressed={fullContext} title="Show Full Content（显示完整内容）" aria-label="显示完整内容" onClick={toggleFullContext}><Icon name="full-context" size={14} /></button>}
            <button className="icon-button" title="复制当前 patch" aria-label="复制当前 patch" onClick={() => { if (file) void navigator.clipboard?.writeText(file.patch); }}><Icon name="copy" size={14} /></button>
          </div>
          {file?.truncated && <div className="truncated-hint" role="status">文件或 patch 超过安全限制，未完整显示；请使用外部工具查看。</div>}
          <div className={`diff-patch${effectiveWrap ? " wrap" : ""}`} onScroll={(e) => { setScrollTop(e.currentTarget.scrollTop); setActiveHunk(computeActiveHunk()); }} ref={patchRef}>
            {patchLoading ? <div className="empty-state"><span className="spinner" />正在读取单文件 diff…</div> : patchError ? <div className="empty-state" role="alert">{patchError}</div> : file?.isBinary ? <div className="empty-state"><Icon name="file" size={28} /><span>二进制文件，无法显示文本 diff</span></div> : (
              <div className={`diff-lines${diffMode === "split" ? " split" : ""}${effectiveWrap ? " wrapped" : ""}`} style={effectiveWrap ? undefined : { height: displayRows.length * LINE_H }}>
                {(effectiveWrap ? displayRows : displayRows.slice(start, end)).map((row, i) => renderRow(row, effectiveWrap ? i : start + i))}
              </div>
            )}
            {!patchLoading && !patchError && !file?.isBinary && visibleLines.length === 0 && !file?.truncated && <div className="panel-hint">无文本差异（可能仅权限/路径变化）</div>}
            {wrap && !effectiveWrap && <div className="panel-hint">巨型 patch 使用虚拟滚动，已暂停换行。</div>}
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
