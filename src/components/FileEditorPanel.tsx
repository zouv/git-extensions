import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { getDiffPrefs, setDiffPrefs, subscribeDiffPrefs } from "../diffPrefs";
import Icon from "../ui/Icon";
import InlineError from "../ui/InlineError";
import { useConfirm } from "../ui/Confirm";

export interface FileEditorData {
  path: string;
  /** 工作区原始内容（保留原换行风格）。 */
  content: string;
  /** 暂存区基线；用于并排模式左侧只读视图。 */
  baseline: string;
  /** 基线无法完整显示时的说明（二进制 / 截断 / 空文件）。 */
  baselineNote?: string;
  fingerprint: string;
}

interface Props {
  file: FileEditorData;
  busy: boolean;
  error: string;
  onChangeDirty: (dirty: boolean) => void;
  onSave: (content: string) => void;
  onCancel: () => void;
  /** 切换到只读差异视图；编辑是默认视图，不再需要单独的“开启编辑”动作。 */
  onShowDiff?: () => void;
}

const UNDO_GROUP_MS = 400;

function normalizeEol(content: string): string {
  return content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** 提交界面工作区文件编辑器：单调编辑，或并排显示暂存区基线（左侧只读）。 */
export default function FileEditorPanel({ file, busy, error, onChangeDirty, onSave, onCancel, onShowDiff }: Props) {
  const prefs = useSyncExternalStore(subscribeDiffPrefs, getDiffPrefs, getDiffPrefs);
  const mode = prefs.mode;
  const initial = useMemo(() => normalizeEol(file.content), [file.content]);
  const baseline = useMemo(() => normalizeEol(file.baseline), [file.baseline]);
  const eol = file.content.includes("\r\n") ? "\r\n" : "\n";
  const [draft, setDraft] = useState(initial);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const history = useRef<string[]>([initial]);
  const cursor = useRef(0);
  const lastEdit = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLPreElement>(null);
  const confirm = useConfirm();
  const dirty = draft !== initial;

  useEffect(() => { onChangeDirty(dirty); }, [dirty, onChangeDirty]);
  useEffect(() => { textareaRef.current?.focus(); }, [file.path]);

  const syncFlags = () => {
    setCanUndo(cursor.current > 0);
    setCanRedo(cursor.current < history.current.length - 1);
  };

  const update = (next: string) => {
    const now = Date.now();
    if (now - lastEdit.current > UNDO_GROUP_MS) {
      history.current = history.current.slice(0, cursor.current + 1);
      history.current.push(next);
      cursor.current = history.current.length - 1;
    } else {
      // 连续输入合并为一步撤销。
      history.current[cursor.current] = next;
    }
    lastEdit.current = now;
    setDraft(next);
    syncFlags();
  };

  const focusEditor = () => requestAnimationFrame(() => textareaRef.current?.focus());
  const undo = () => {
    if (cursor.current <= 0) return;
    cursor.current -= 1;
    lastEdit.current = 0;
    setDraft(history.current[cursor.current]);
    syncFlags();
    focusEditor();
  };
  const redo = () => {
    if (cursor.current >= history.current.length - 1) return;
    cursor.current += 1;
    lastEdit.current = 0;
    setDraft(history.current[cursor.current]);
    syncFlags();
    focusEditor();
  };
  const save = () => {
    if (!dirty || busy) return;
    onSave(eol === "\r\n" ? draft.replace(/\n/g, "\r\n") : draft);
  };
  const cancel = async () => {
    if (dirty && !await confirm({
      title: "放弃未保存的修改？",
      body: `${file.path} 的编辑内容尚未保存。`,
      confirmLabel: "放弃修改",
      danger: true,
    })) return;
    onCancel();
  };

  const keydown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab" && !event.shiftKey && event.target === textareaRef.current) {
      // 代码编辑习惯：Tab 插入两个空格，不把焦点移出编辑器。
      event.preventDefault();
      const el = textareaRef.current;
      if (!el) return;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      update(`${draft.slice(0, start)}  ${draft.slice(end)}`);
      requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + 2; });
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    else if (key === "y") { event.preventDefault(); redo(); }
    else if (key === "s") { event.preventDefault(); save(); }
  };

  const lineNumbers = useMemo(() => Array.from({ length: draft.split("\n").length }, (_, index) => index + 1).join("\n"), [draft]);

  return (
    <div className="file-editor" onKeyDown={keydown}>
      <div className="diff-toolbar file-editor-toolbar">
        <span className="panel-title" title={file.path}>{file.path}{dirty ? " *" : ""}</span>
        <div className="diff-mode-group" role="group" aria-label="编辑视图模式">
          <button className={`icon-button${mode === "inline" ? " active" : ""}`} aria-pressed={mode === "inline"} title="行内编辑" aria-label="行内编辑" onClick={() => setDiffPrefs({ mode: "inline" })}><Icon name="inline" size={14} /></button>
          <button className={`icon-button${mode === "split" ? " active" : ""}`} aria-pressed={mode === "split"} title="并排编辑（仅右侧可编辑）" aria-label="并排编辑" onClick={() => setDiffPrefs({ mode: "split" })}><Icon name="split" size={14} /></button>
        </div>
        <span className="diff-toolbar-separator" aria-hidden="true" />
        {onShowDiff && <button className="icon-button" title="查看差异" aria-label="查看差异" onClick={onShowDiff}>
          <Icon name="compare" size={14} />
        </button>}
        <button className="icon-button" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={!canUndo} onClick={undo}>
          <Icon name="undo" size={14} />
        </button>
        <button className="icon-button" title="重做 (Ctrl+Y)" aria-label="重做" disabled={!canRedo} onClick={redo}>
          <Icon name="redo" size={14} />
        </button>
        <button className="primary file-editor-save" disabled={!dirty || busy} onClick={save}>{busy ? <span className="spinner" /> : <Icon name="check" size={14} />}保存</button>
        <button disabled={busy} onClick={() => void cancel()}>取消</button>
      </div>
      {error && <InlineError message={error} />}
      <div className={`file-editor-body${mode === "split" ? "" : " inline"}`}>
        {mode === "split" && <div className="file-editor-pane">
          <div className="file-editor-pane-header">暂存区基线（只读）</div>
          {file.baselineNote
            ? <div className="panel-hint">{file.baselineNote}</div>
            : <pre className="file-editor-baseline">{baseline || " "}</pre>}
        </div>}
        <div className="file-editor-pane">
          <div className="file-editor-pane-header">工作区（可编辑）</div>
          <div className="file-editor-edit">
            <pre className="editor-gutter" ref={gutterRef} aria-hidden="true">{lineNumbers}</pre>
            <textarea
              ref={textareaRef}
              className="file-editor-textarea"
              aria-label={`编辑 ${file.path}`}
              wrap="off"
              spellCheck={false}
              value={draft}
              onChange={(event) => update(event.target.value)}
              onScroll={(event) => { if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop; }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
