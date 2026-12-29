import { useState } from "react";
import { api } from "../api";
import { useRepoBusy } from "../useRepoBusy";
import Dialog from "../ui/Dialog";
import { useDirtyClose } from "../ui/useDirtyClose";
import { useConfirm } from "../ui/Confirm";

interface Props {
  repoPath: string;
  onClose: () => void;
  onChanged: () => void;
  setMessage: (message: string) => void;
}

export default function CheckoutRevisionDialog({ repoPath, onClose, onChanged, setMessage }: Props) {
  const [revision, setRevision] = useState("");
  const [oid, setOid] = useState<string | null>(null);
  const [force, setForce] = useState(false);
  const [localBusy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const repoBusy = useRepoBusy(repoPath);
  const busy = localBusy || repoBusy;
  const confirm = useConfirm();
  const close = useDirtyClose(revision.trim().length > 0 || force, busy, onClose);

  const submit = async () => {
    if (busy || !revision.trim()) return;
    setBusy(true); setError(null);
    try {
      // 输入变化后未手动解析时，提交动作直接解析并切换，无需用户先点解析。
      const targetOid = oid ?? await api.resolveRevision(repoPath, revision.trim());
      setOid(targetOid);
      if (force) {
        const ok = await confirm({
          title: "强制切换并丢弃本地修改？",
          body: "git switch --force 会丢弃与目标提交冲突的本地修改，未跟踪文件不保证保留。",
          confirmLabel: "强制切换",
          danger: true,
          requireAck: true,
          ackLabel: "我确认丢弃当前未提交修改",
        });
        if (!ok) { setBusy(false); return; }
      }
      await api.checkoutRevision(repoPath, targetOid, force);
      setMessage(`已切换到 ${targetOid.slice(0, 12)}（detached HEAD）`);
      onChanged(); onClose();
    } catch (e) { setError(String(e)); setMessage(String(e)); }
    finally { setBusy(false); }
  };

  return <Dialog title="切换到指定提交" onClose={close} busy={busy} footer={<>
    <button disabled={busy} onClick={close}>取消</button>
    <button className="primary" disabled={busy || !revision.trim()} onClick={() => void submit()}>
      {busy ? "处理中…" : oid ? `切换到 ${oid.slice(0, 7)}` : "解析并切换"}
    </button>
  </>}>
    <form className="dialog-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="dialog-field"><span>提交、分支、标签或 revision 表达式</span>
        <input data-autofocus disabled={busy} value={revision} onChange={(e) => { setRevision(e.target.value); setOid(null); setError(null); }} placeholder="HEAD~1、完整 OID、标签…" />
      </label>
      {oid && <section className="dialog-section">
        <div className="dialog-section-head"><strong>解析结果</strong></div>
        <div className="mono">{oid}</div>
        <div className="settings-note">切换后将进入 detached HEAD（游离头指针）。</div>
      </section>}
      <label className="checkbox-row"><input type="checkbox" disabled={busy} checked={force} onChange={(e) => setForce(e.target.checked)} /><span>强制切换并重置本地冲突修改 (<code>--force</code>)</span></label>
      <div className="settings-note">{force ? "勾选强制后会丢弃与目标冲突的本地修改。" : "Git 会阻止覆盖与当前本地修改冲突的文件。"}</div>
      {error && <div className="inline-error" role="alert">{error}</div>}
    </form>
  </Dialog>;
}
