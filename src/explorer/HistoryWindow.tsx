import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { api } from "../api";
import { useRepoBusy } from "../useRepoBusy";
import type { BranchInfo, CommitDetail, ContainedInfo, ExplorerTarget, FileContent, FileDiff, PushInfo, Revision, ScopedHistoryEntry } from "../types";
import CommitInfo from "../components/CommitInfo";
import DiffView from "../components/DiffView";
import BlameView from "../components/BlameView";
import RevisionGrid from "../components/RevisionGrid";
import type { RevisionAction } from "../components/RevisionGrid";
import ResetDialog from "../components/ResetDialog";
import { DEFAULT_HISTORY_COLUMNS, DEFAULT_HISTORY_LAYOUT, loadHistoryLayout, saveHistoryLayout } from "../historyLayout";
import type { HistoryLayout } from "../historyLayout";
import { buildHistoryRefs } from "../historyRefs";
import SplitHandle from "../ui/SplitHandle";
import { useConfirm } from "../ui/Confirm";
import { loadSettings } from "../settings";

interface Props {
  target: ExplorerTarget;
  onBusyChange: (busy: boolean) => void;
  /** view-changes 是只读 log/diff 窗口；file-history 还提供提交操作与 Blame。 */
  mode?: "file-history" | "view-changes";
}

export default function HistoryWindow({ target, onBusyChange, mode = "file-history" }: Props) {
  const readOnly = mode === "view-changes";
  const [tab, setTab] = useState<"commit" | "file" | "blame">("commit");
  const [fileContent, setFileContent] = useState<FileContent | null>(null);
  const [fileContentLoading, setFileContentLoading] = useState(false);
  const [fileContentError, setFileContentError] = useState("");
  const [entries, setEntries] = useState<ScopedHistoryEntry[]>([]);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [pushInfo, setPushInfo] = useState<PushInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [contained, setContained] = useState<ContainedInfo | null>(null);
  const [files, setFiles] = useState<FileDiff[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [localBusy, setBusy] = useState(false);
  const [highlightEnabled, setHighlightEnabled] = useState(true);
  const [layout, setLayout] = useState<HistoryLayout>(() => loadHistoryLayout());
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const repoBusy = useRepoBusy(target.repo.path);
  const busy = localBusy || repoBusy;
  const confirm = useConfirm();
  const repoPath = target.repo.path;
  const follow = target.scope === "file";
  const reloadSequence = useRef(0);

  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  useEffect(() => { setHighlightEnabled(loadSettings().highlightEnabled); }, []);
  // 列宽与分栏尺寸都持久化，下次打开沿用；写入值在 saveHistoryLayout 内做范围校验。
  useEffect(() => { saveHistoryLayout(layout); }, [layout]);
  // 切换提交后默认选中第一个变更文件，保持对比面板有内容。
  useEffect(() => { setSelectedFile(files[0]?.path ?? null); }, [files]);

  const reload = useCallback(async () => {
    const sequence = ++reloadSequence.current;
    setLoading(true); setError("");
    try {
      const [next, nextBranches, nextPush] = await Promise.all([
        api.scopedHistory(repoPath, target.relativePath, follow, 1000),
        api.getBranches(repoPath).catch(() => [] as BranchInfo[]),
        api.getPushInfo(repoPath).catch(() => null),
      ]);
      if (sequence !== reloadSequence.current) return;
      setEntries(next);
      setBranches(nextBranches);
      setPushInfo(nextPush);
      setSelected((current) => next.some((entry) => entry.oid === current) ? current : next[0]?.oid ?? null);
    } catch (reason) {
      if (sequence === reloadSequence.current) setError(String(reason));
    } finally {
      if (sequence === reloadSequence.current) setLoading(false);
    }
  }, [follow, repoPath, target.relativePath]);

  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (!selected) { setCommit(null); setFiles([]); return; }
    let alive = true;
    setDetailLoading(true); setError("");
    Promise.all([
      api.getCommit(repoPath, selected),
      api.getCommitFiles(repoPath, selected),
      api.getContainedIn(repoPath, selected).catch(() => null),
    ]).then(([nextCommit, nextFiles, nextContained]) => {
      if (!alive) return;
      setCommit(nextCommit); setFiles(nextFiles); setContained(nextContained);
    }).catch((reason) => { if (alive) setError(String(reason)); })
      .finally(() => { if (alive) setDetailLoading(false); });
    return () => { alive = false; };
  }, [repoPath, selected]);

  useEffect(() => {
    if (tab !== "file" || target.scope !== "file" || !target.relativePath || !selected) {
      setFileContent(null);
      return;
    }
    let alive = true;
    setFileContentLoading(true);
    setFileContentError("");
    api.getFileContent(repoPath, target.relativePath, selected)
      .then((next) => { if (alive) setFileContent(next); })
      .catch((reason) => { if (alive) setFileContentError(String(reason)); })
      .finally(() => { if (alive) setFileContentLoading(false); });
    return () => { alive = false; };
  }, [tab, repoPath, target.scope, target.relativePath, selected]);

  const historyRefs = useMemo(
    () => buildHistoryRefs(branches, pushInfo, { branch: target.repo.headBranch, oid: target.repo.headOid }),
    [branches, pushInfo, target.repo.headBranch, target.repo.headOid],
  );
  const { headBranch, headOid, upstreamName, upstreamBranch, byOid: refsByOid } = historyRefs;
  const headInRange = !!headOid && entries.some((entry) => entry.oid === headOid);
  const upstreamInRange = !!upstreamBranch && entries.some((entry) => entry.oid === upstreamBranch.oid);
  const revisions = useMemo<Revision[]>(() => entries.map((entry, index) => ({
    oid: entry.oid,
    shortId: entry.shortId,
    parents: index + 1 < entries.length ? [entries[index + 1].oid] : [],
    authorName: entry.authorName,
    authorTime: entry.authorTime,
    subject: entry.subject,
    refs: refsByOid.get(entry.oid) ?? [],
    lane: 0,
    parentLanes: index + 1 < entries.length ? [0] : [],
    mergedLanes: [],
    activeLanes: [true],
  })), [entries, refsByOid]);

  const action = async (kind: RevisionAction, oid: string) => {
    if (busy || loading) return;
    if (kind === "diff") { setSelected(oid); return; }
    if (kind === "copy-sha") { await navigator.clipboard?.writeText(oid); return; }
    const revision = entries.find((entry) => entry.oid === oid);
    if (kind === "copy-subject") { await navigator.clipboard?.writeText(revision?.subject ?? ""); return; }
    if (kind === "reset") { setResetTarget(oid); return; }
    if (!["rebase", "cherry-pick", "revert"].includes(kind)) return;
    const descriptions: Record<string, string> = {
      rebase: "将当前分支 rebase 到该提交。执行前要求工作区干净，并会先备份原 HEAD。",
      "cherry-pick": "把该提交应用到当前分支。可能产生冲突。",
      revert: "在当前分支创建一个撤销该提交的新提交。",
    };
    const ok = await confirm({
      title: kind === "rebase" ? "确认 Rebase？" : kind === "cherry-pick" ? "确认 Cherry-pick？" : "确认 Revert？",
      body: <><p>{descriptions[kind]}</p><p className="mono">{oid.slice(0, 12)} {revision?.subject}</p></>,
      confirmLabel: "执行", danger: true, requireAck: true, ackLabel: "我已确认目标提交和当前分支",
    });
    if (!ok) return;
    setBusy(true); setError("");
    try {
      if (kind === "rebase") await api.rebase(repoPath, oid);
      else if (kind === "cherry-pick") await api.cherryPick(repoPath, oid);
      else await api.revert(repoPath, oid);
      await reload();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  const scopeLabel = target.scope === "file" ? "文件" : target.scope === "directory" ? "目录" : "当前分支";
  const canBlame = target.scope === "file" && !!target.relativePath;
  const allowedActions: RevisionAction[] = readOnly
    ? ["diff", "copy-sha", "copy-subject"]
    : ["diff", "copy-sha", "copy-subject", "reset", "rebase", "cherry-pick", "revert"];
  const openMain = async () => {
    try { await api.openRepositoryInMain(repoPath); }
    catch (reason) { setError(`无法转到主窗口：${String(reason)}`); }
  };
  const commitView = tab === "commit";
  const selectedFileDiff = files.find((file) => file.path === selectedFile) ?? null;
  const fileListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (files.length === 0) return;
    const index = files.findIndex((file) => file.path === selectedFile);
    let next = index;
    if (event.key === "ArrowDown") next = Math.min(files.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = files.length - 1;
    else return;
    event.preventDefault();
    setSelectedFile(files[next].path);
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".history-file-item")];
    rows[next]?.focus();
  };
  return <div className="history-window">
    <div className="history-toolbar">
      <div>
        <strong>{scopeLabel}</strong>
        <span className="muted">{target.relativePath ?? target.repo.headBranch ?? "HEAD"}</span>
        {!headInRange && headOid && <span className="history-ref-note" title={headOid}>分支 {headBranch ?? "HEAD"} @{headOid.slice(0, 7)}（范围外）</span>}
        {upstreamName && !upstreamBranch && <span className="history-ref-note" title={`${upstreamName} 的远程跟踪引用尚未获取，请先 Fetch`}>远程 {upstreamName}（尚未获取）</span>}
        {upstreamBranch && upstreamBranch.oid && !upstreamInRange && <span className="history-ref-note" title={upstreamBranch.oid}>远程 {upstreamName} @{upstreamBranch.oid.slice(0, 7)}（范围外）</span>}
      </div>
      <div className="history-toolbar-actions">
        {canBlame && <>
          <button className={tab === "commit" ? "active" : ""} disabled={loading || busy} onClick={() => setTab("commit")}>提交</button>
          <button className={tab === "file" ? "active" : ""} disabled={loading || busy} onClick={() => setTab("file")}>文件</button>
          <button className={tab === "blame" ? "active" : ""} disabled={loading || busy} onClick={() => setTab("blame")}>Blame</button>
        </>}
        <button disabled={loading || busy} onClick={() => void reload()}>刷新</button>
      </div>
    </div>
    {error && <div className="inline-error history-error" role="alert">{error}
      <button onClick={() => void openMain()}>转到主窗口</button>
    </div>}
    <div className="history-window-body">
      <div className={`history-top${commitView ? "" : " full"}`} style={commitView ? { height: layout.topHeight } : undefined}>
        <section className="history-revisions" style={{ width: layout.listWidth }}>
          <RevisionGrid
            revisions={revisions}
            selectedOids={selected ? [selected] : []}
            onSelect={(oid) => setSelected(oid)}
            onContextAction={(kind, revision) => void action(kind, revision.oid)}
            loading={loading}
            allowedActions={allowedActions}
            showColumnHeader
            columnWidths={layout.columns}
            defaultColumnWidths={DEFAULT_HISTORY_COLUMNS}
            onColumnWidthsChange={(columns) => setLayout((prev) => ({ ...prev, columns }))}
          />
        </section>
        <SplitHandle
          direction="vertical"
          label="调整提交列表宽度"
          onResize={(delta) => setLayout((prev) => ({ ...prev, listWidth: Math.max(280, prev.listWidth + delta) }))}
          onReset={() => setLayout((prev) => ({ ...prev, listWidth: DEFAULT_HISTORY_LAYOUT.listWidth }))}
        />
        <section className="history-detail">
          <div className={`history-detail-pane${commitView ? "" : " full"}`} style={commitView ? { height: layout.infoHeight } : undefined}>
            {tab === "file" && canBlame
              ? <div className="history-file-content">
                {fileContentLoading && <div className="panel-hint">加载中…</div>}
                {fileContentError && <div className="inline-error" role="alert">{fileContentError}</div>}
                {fileContent && (fileContent.binary
                  ? <div className="empty-state">二进制文件（{fileContent.size.toLocaleString()} 字节）</div>
                  : <>
                    {fileContent.truncated && <div className="settings-note">文件超过 2 MiB，仅显示前 2 MiB。</div>}
                    <pre>{fileContent.content}</pre>
                  </>)}
              </div>
              : tab === "blame" && canBlame
                ? <div className="history-blame">
                  <BlameView
                    repoPath={repoPath}
                    file={target.relativePath!}
                    onOpenCommit={(oid) => { setTab("commit"); setSelected(oid); }}
                  />
                </div>
                : <CommitInfo commit={commit} contained={contained} loading={detailLoading} />}
          </div>
          {commitView && <>
            <SplitHandle
              direction="horizontal"
              label="调整提交信息高度"
              onResize={(delta) => setLayout((prev) => ({ ...prev, infoHeight: Math.max(100, prev.infoHeight + delta) }))}
              onReset={() => setLayout((prev) => ({ ...prev, infoHeight: DEFAULT_HISTORY_LAYOUT.infoHeight }))}
            />
            <div className="history-files" role="listbox" aria-label="变更文件" tabIndex={0} onKeyDown={fileListKeyDown}>
              {detailLoading && files.length === 0 && <div className="panel-hint"><span className="spinner" /> 正在读取文件列表…</div>}
              {files.length === 0 && !detailLoading && <div className="panel-hint">该提交没有文件变更</div>}
              {files.map((file) => (
                <div
                  key={file.path}
                  className={`history-file-item${file.path === selectedFile ? " selected" : ""}`}
                  role="option"
                  aria-selected={file.path === selectedFile}
                  tabIndex={file.path === selectedFile ? 0 : -1}
                  title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                  onClick={() => setSelectedFile(file.path)}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelectedFile(file.path); } }}
                >
                  <span className={`file-status status-${file.status}`}>{file.status === "conflicted" ? "!" : file.status[0].toUpperCase()}</span>
                  <span className="file-path">{file.path}</span>
                </div>
              ))}
            </div>
          </>}
        </section>
      </div>
      {commitView && <>
        <SplitHandle
          direction="horizontal"
          label="调整对比面板高度"
          onResize={(delta) => setLayout((prev) => ({ ...prev, topHeight: Math.max(200, prev.topHeight + delta) }))}
          onReset={() => setLayout((prev) => ({ ...prev, topHeight: DEFAULT_HISTORY_LAYOUT.topHeight }))}
        />
        <section className="history-diff">
          <DiffView
            files={selectedFileDiff ? [selectedFileDiff] : []}
            loading={detailLoading}
            highlightEnabled={highlightEnabled}

            loadFile={(file, fullContext) => selected
              ? api.getCommitFileDiff(repoPath, selected, file.path, file.oldPath, fullContext)
                .then((diffs) => diffs.find((item) => item.path === file.path || item.oldPath === file.path) ?? null)
              : Promise.resolve(null)}
          />
        </section>
      </>}
    </div>
    {resetTarget && <ResetDialog
      repoPath={repoPath}
      target={resetTarget}
      onClose={() => setResetTarget(null)}
      onChanged={() => void reload()}
      onNotify={(kind, text) => {
        if (kind === "error") setError(text);
        void reload();
      }}
    />}
  </div>;
}
