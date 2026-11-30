import { useEffect, useState } from "react";
import { api } from "../api";
import type { AheadBehind, ExplorerTarget, PushInfo, RemoteInfo, RepoInfo } from "../types";
import InlineError from "../ui/InlineError";

interface Props {
  target: ExplorerTarget;
  setMessage?: (message: string) => void;
}

/** 仓库配置内容：主窗口弹窗与资源管理器轻量窗口共用。 */
export function RepositorySettingsContent({ repo, setMessage, onChanged }: { repo: RepoInfo; setMessage?: (message: string) => void; onChanged?: () => void }) {
  const repoPath = repo.path;
  const [remotes, setRemotes] = useState<RemoteInfo[] | null>(null);
  const [pushInfo, setPushInfo] = useState<PushInfo | null>(null);
  const [aheadBehind, setAheadBehind] = useState<AheadBehind | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [originUrl, setOriginUrl] = useState("");
  const [savingOrigin, setSavingOrigin] = useState(false);

  const reload = async () => {
    setLoading(true); setError("");
    try {
      const [nextRemotes, nextPush, nextAhead] = await Promise.all([
        api.remoteList(repoPath),
        api.getPushInfo(repoPath).catch(() => null),
        api.getAheadBehind(repoPath).catch(() => null),
      ]);
      setRemotes(nextRemotes);
      setOriginUrl(nextRemotes.find((remote) => remote.name === "origin")?.fetchUrl ?? "");
      setPushInfo(nextPush);
      setAheadBehind(nextAhead);
    } catch (reason) {
      setError(String(reason));
      setMessage?.(String(reason));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void reload(); }, [repoPath]);

  const origin = remotes?.find((remote) => remote.name === "origin") ?? null;

  const saveOriginUrl = async () => {
    const url = originUrl.trim();
    if (!origin || !url || url === origin.fetchUrl || savingOrigin) return;
    setSavingOrigin(true); setError("");
    try {
      await api.remoteSetUrl(repoPath, "origin", url, false);
      setMessage?.("已更新 origin 地址");
      onChanged?.();
      await reload();
    } catch (reason) {
      setError(String(reason));
      setMessage?.(String(reason));
    } finally {
      setSavingOrigin(false);
    }
  };

  return <>
    <div className="repository-settings-actions">
      <button disabled={loading || savingOrigin} onClick={() => void reload()}>刷新</button>
    </div>
    {error && <InlineError message={error} />}
    {loading && !remotes && <div className="empty-state"><span className="spinner" /><span>读取仓库设置…</span></div>}
    <div className="repository-settings-body">
      <section>
        <h4>仓库</h4>
        <dl className="repository-settings-grid">
          <dt>名称</dt><dd>{repo.name}</dd>
          <dt>路径</dt><dd className="mono">{repoPath}</dd>
          <dt>当前分支</dt><dd>{repo.headBranch ?? "detached HEAD"}</dd>
          <dt>HEAD</dt><dd className="mono">{repo.headOid ?? "—"}</dd>
          <dt>状态</dt><dd>{repo.isEmpty ? "空仓库" : "正常仓库"}</dd>
        </dl>
      </section>
      <section>
        <h4>上游 / 同步</h4>
        <dl className="repository-settings-grid">
          <dt>Upstream</dt><dd>{pushInfo?.upstream ?? "未配置"}</dd>
          <dt>推送目标</dt><dd>{pushInfo?.hasUpstream ? pushInfo.branch : "需要显式选择远程和分支"}</dd>
          <dt>Ahead / Behind</dt><dd>{aheadBehind ? `${aheadBehind.ahead} / ${aheadBehind.behind}` : "未配置或无法读取"}</dd>
        </dl>
      </section>
      <section>
        <h4>Origin 地址</h4>
        {origin ? <>
          <div className="branch-create">
            <input aria-label="Origin URL" placeholder="https://example.com/repo.git" disabled={loading || savingOrigin} value={originUrl} onChange={(e) => setOriginUrl(e.target.value)} />
            <button disabled={loading || savingOrigin || !originUrl.trim() || originUrl.trim() === origin.fetchUrl} onClick={() => void saveOriginUrl()}>{savingOrigin ? "保存中…" : "保存地址"}</button>
          </div>
          {origin.pushUrl && origin.pushUrl !== origin.fetchUrl && <p className="panel-hint">独立 Push URL：<span className="mono">{origin.pushUrl}</span>（修改 origin 地址不会覆盖它）。</p>}
        </> : <p className="panel-hint">当前仓库没有名为 origin 的远程。</p>}
      </section>
      <section>
        <h4>远程仓库</h4>
        {remotes && remotes.length === 0 && <p className="panel-hint">当前仓库没有配置远程。</p>}
        {remotes && remotes.length > 0 && <div className="repository-remotes" role="table" aria-label="远程仓库">
          <div className="repository-remotes-row repository-remotes-head" role="row">
            <span role="columnheader">名称</span><span role="columnheader">Fetch URL</span><span role="columnheader">Push URL</span>
          </div>
          {remotes.map((remote) => <div className="repository-remotes-row" role="row" key={remote.name}>
            <span role="cell"><strong>{remote.name}</strong></span>
            <span role="cell" className="mono" title={remote.fetchUrl}>{remote.fetchUrl || "—"}</span>
            <span role="cell" className="mono" title={remote.pushUrl}>{remote.pushUrl || "—"}</span>
          </div>)}
        </div>}
      </section>
      <div className="settings-note">Origin 地址可在此修改；其它远程地址请使用工具栏的「远程管理」；分支、上游和推送目标由 Git 配置决定。</div>
    </div>
  </>;
}

export default function RepositorySettingsWindow({ target, setMessage }: Props) {
  return <div className="repository-settings-window">
    <div className="repository-settings-toolbar">
      <strong>仓库设置</strong>
    </div>
    <RepositorySettingsContent repo={target.repo} setMessage={setMessage} />
  </div>;
}
