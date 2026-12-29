import { useState } from "react";
import { api } from "../api";
import { useRepoBusy } from "../useRepoBusy";
import type { CommandOutput } from "../types";
import Dialog from "../ui/Dialog";
import InlineError from "../ui/InlineError";
import { useDirtyClose } from "../ui/useDirtyClose";

interface Props {
  repoPath: string;
  initialFilter: string;
  onClose: () => void;
  onChanged: () => void;
  setMessage: (message: string) => void;
}

/** 对应 Git Extensions 的 FormAddFiles：Filter 是 Git pathspec，Show files
 * 执行 `git add --dry-run`，Add files 执行 `git add`；Force 对应 `-f`。 */
export default function AddFilesDialog({ repoPath, initialFilter, onClose, onChanged, setMessage }: Props) {
  const [filter, setFilter] = useState(initialFilter || ".");
  const [force, setForce] = useState(false);
  const [output, setOutput] = useState<CommandOutput | null>(null);
  const [error, setError] = useState("");
  const [localBusy, setBusy] = useState(false);
  const repoBusy = useRepoBusy(repoPath);
  const busy = localBusy || repoBusy;
  const dirty = filter !== (initialFilter || ".") || force;
  const close = useDirtyClose(dirty, busy, onClose);

  const showFiles = async () => {
    if (busy || !filter.trim()) return;
    setBusy(true); setError(""); setOutput(null);
    try {
      const result = await api.previewAddFiles(repoPath, filter.trim(), force);
      setOutput(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const addFiles = async () => {
    if (busy || !filter.trim()) return;
    setBusy(true); setError(""); setOutput(null);
    try {
      const result = await api.addFiles(repoPath, filter.trim(), force);
      setOutput(result);
      if (result.exitCode === 0) {
        setMessage("Add files 完成");
        onChanged();
        onClose();
        return;
      }
      setError(result.stderr.trim() || result.stdout.trim() || `git add 退出码 ${result.exitCode ?? "未知"}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const outputText = output
    ? [output.stdout.trim(), output.stderr.trim()].filter(Boolean).join("\n") || (output.exitCode === 0 ? "（没有匹配的文件或已全部添加）" : "")
    : "";

  return <Dialog title="添加文件" onClose={close} busy={busy} footer={<>
    <button disabled={busy} onClick={close}>取消</button>
    <button disabled={busy || !filter.trim()} title="执行 git add --dry-run，不修改暂存区" onClick={() => void showFiles()}>仅预览（dry-run）</button>
    <button className="primary" disabled={busy || !filter.trim()} title="执行 git add，把匹配文件加入暂存区" onClick={() => void addFiles()}>执行添加</button>
  </>}>
    <div className="dialog-form">
      <section className="dialog-section">
        <div className="dialog-section-head"><strong>添加范围</strong></div>
        <label className="dialog-field"><span>路径 / 通配符（Git pathspec）</span><input data-autofocus disabled={busy} value={filter} onChange={(e) => { setFilter(e.target.value); setOutput(null); setError(""); }} placeholder="例如 . 或 src/*.ts" /></label>
        <label className="checkbox-row"><input type="checkbox" disabled={busy} checked={force} onChange={(e) => { setForce(e.target.checked); setOutput(null); }} /><span>强制添加被忽略的文件 (<code>-f</code>)</span></label>
      </section>
      {output && <section className="dialog-section">
        <div className="dialog-section-head"><strong>预览结果（未修改暂存区）</strong><span className="muted">退出码 {output.exitCode ?? "未知"}</span></div>
        <div className={`command-output${output.exitCode === 0 ? "" : " command-output-error"}`}>
          <pre>{outputText || "（无输出）"}</pre>
        </div>
      </section>}
      {!output && <div className="settings-note">可先用「仅预览（dry-run）」确认将添加的文件，再点击「执行添加」写入暂存区。</div>}
      {error && <InlineError message={error} />}
    </div>
  </Dialog>;
}
