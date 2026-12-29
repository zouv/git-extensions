import { useEffect, useState } from "react";
import { api } from "../api";
import type { AheadBehind, BranchInfo, ExplorerTarget, PushInfo, RemoteInfo, RepoInfo } from "../types";
import InlineError from "../ui/InlineError";
import Dialog from "../ui/Dialog";


function upstreamDefaults(branch: BranchInfo | undefined, remotes: RemoteInfo[], fallbackBranch: string) {
  const upstream = branch?.upstream ?? "";
  const remote = [...remotes]
    .sort((a, b) => b.name.length - a.name.length)
    .find((item) => upstream.startsWith(`${item.name}/`));
  if (remote) return { remote: remote.name, branch: upstream.slice(remote.name.length + 1) };
  return {
    remote: remotes.find((item) => item.name === "origin")?.name ?? remotes[0]?.name ?? "",
    branch: branch?.name ?? fallbackBranch,
  };
}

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
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [targetBranch, setTargetBranch] = useState("");
  const [upstreamRemote, setUpstreamRemote] = useState("");
  const [upstreamBranch, setUpstreamBranch] = useState("");
  const [newRemoteName, setNewRemoteName] = useState("origin");
  const [newRemoteUrl, setNewRemoteUrl] = useState("");
  const [savingRemoteUpstream, setSavingRemoteUpstream] = useState(false);
  const [upstreamOpen, setUpstreamOpen] = useState(false);

  const reload = async () => {
    setLoading(true); setError("");
    try {
      const [nextRemotes, nextPush, nextAhead, nextBranches] = await Promise.all([
        api.remoteList(repoPath),
        api.getPushInfo(repoPath).catch(() => null),
        api.getAheadBehind(repoPath).catch(() => null),
        api.getBranches(repoPath).catch(() => [] as BranchInfo[]),
      ]);
      setRemotes(nextRemotes);
      setOriginUrl(nextRemotes.find((remote) => remote.name === "origin")?.fetchUrl ?? "");
      setPushInfo(nextPush);
      setAheadBehind(nextAhead);
      const localBranches = nextBranches.filter((branch) => !branch.isRemote);
      setBranches(localBranches);
      const nextTarget = targetBranch && localBranches.some((branch) => branch.name === targetBranch)
        ? targetBranch
        : localBranches.find((branch) => branch.name === repo.headBranch)?.name
          ?? localBranches.find((branch) => branch.isHead)?.name
          ?? localBranches[0]?.name
          ?? "";
      setTargetBranch(nextTarget);
      const defaults = upstreamDefaults(localBranches.find((branch) => branch.name === nextTarget), nextRemotes, nextTarget);
      setUpstreamRemote(defaults.remote);
      setUpstreamBranch(defaults.branch);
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

  const selectBranch = (name: string) => {
    setTargetBranch(name);
    const defaults = upstreamDefaults(branches.find((branch) => branch.name === name), remotes ?? [], name);
    setUpstreamRemote(defaults.remote);
    setUpstreamBranch(defaults.branch);
  };

  const canSetExistingUpstream = Boolean(
    targetBranch && upstreamRemote && !savingRemoteUpstream,
  );

  const saveExistingUpstream = async () => {
    if (!canSetExistingUpstream) return;
    const remoteBranch = upstreamBranch.trim() || targetBranch;
    setSavingRemoteUpstream(true); setError("");
    try {
      await api.setBranchUpstream(repoPath, targetBranch, upstreamRemote, remoteBranch);
      setMessage?.(`已将分支 ${targetBranch} 的上游设为 ${upstreamRemote}/${remoteBranch}`);
      setUpstreamOpen(false);
      onChanged?.();
      await reload();
    } catch (reason) {
      setError(String(reason));
      setMessage?.(String(reason));
    } finally {
      setSavingRemoteUpstream(false);
    }
  };

  const canAddRemoteForBranch = Boolean(
    targetBranch && newRemoteName.trim() && newRemoteUrl.trim() && !savingRemoteUpstream,
  );

  const addRemoteForBranch = async () => {
    if (!canAddRemoteForBranch) return;
    const remoteName = newRemoteName.trim();
    const remoteUrl = newRemoteUrl.trim();
    setSavingRemoteUpstream(true); setError("");
    try {
      await api.remoteAdd(repoPath, remoteName, remoteUrl);
      try {
        await api.setBranchUpstream(repoPath, targetBranch, remoteName);
        setMessage?.(`已添加远程 ${remoteName}，并将分支 ${targetBranch} 的上游设为 ${remoteName}/${targetBranch}`);
        setNewRemoteUrl("");
        setUpstreamOpen(false);
      } catch (reason) {
        setError(`已添加远程 ${remoteName}，但设置分支上游失败：${reason}`);
        setMessage?.(`已添加远程 ${remoteName}，但设置分支上游失败`);
      }
      onChanged?.();
      await reload();
    } catch (reason) {
      setError(String(reason));
      setMessage?.(String(reason));
    } finally {
      setSavingRemoteUpstream(false);
    }
  };

  const closeUpstreamDialog = () => { setUpstreamOpen(false); setError(""); };
  const upstreamDialog = upstreamOpen && <Dialog title="设置分支上游" onClose={closeUpstreamDialog} busy={savingRemoteUpstream} footer={<>
    <button disabled={savingRemoteUpstream} onClick={closeUpstreamDialog}>取消</button>
    {remotes && remotes.length > 0
      ? <button className="primary" disabled={!canSetExistingUpstream} onClick={() => void saveExistingUpstream()}>{savingRemoteUpstream ? "保存中…" : "保存上游"}</button>
      : <button className="primary" disabled={!canAddRemoteForBranch} onClick={() => void addRemoteForBranch()}>{savingRemoteUpstream ? "保存中…" : "添加远程并设置上游"}</button>}
  </>}>
    {error && <InlineError message={error} />}
    {remotes && (branches.length === 0
      ? <p className="panel-hint">当前仓库没有本地分支，无法设置上游。</p>
      : <div className="dialog-form repository-settings-upstream">
        <label>分支
          <select aria-label="分支" data-autofocus disabled={loading || savingRemoteUpstream} value={targetBranch} onChange={(e) => selectBranch(e.target.value)}>
            {branches.map((branch) => <option key={branch.name} value={branch.name}>{branch.name}{branch.isHead ? "（当前）" : ""}</option>)}
          </select>
        </label>
        {remotes.length > 0 ? <>
          <label>远程仓库
            <select aria-label="远程仓库" disabled={loading || savingRemoteUpstream} value={upstreamRemote} onChange={(e) => setUpstreamRemote(e.target.value)}>
              {remotes.map((remote) => <option key={remote.name} value={remote.name}>{remote.name}</option>)}
            </select>
          </label>
          <label>远程分支
            <input aria-label="远程分支" placeholder={targetBranch} disabled={loading || savingRemoteUpstream} value={upstreamBranch} onChange={(e) => setUpstreamBranch(e.target.value)} />
          </label>
          <div className="settings-note">
            {branches.find((branch) => branch.name === targetBranch)?.upstream
              ? `当前上游：${branches.find((branch) => branch.name === targetBranch)?.upstream}`
              : "当前未配置上游"}
            {targetBranch && upstreamRemote ? `，保存后设为 ${upstreamRemote}/${upstreamBranch.trim() || targetBranch}` : ""}
          </div>
        </> : <>
          <div className="settings-note">仓库尚未配置远程。将添加远程仓库，并把 {targetBranch || "所选分支"} 的上游设为「远程名/分支名」。</div>
          <label>远程名
            <input aria-label="远程名" placeholder="origin" disabled={loading || savingRemoteUpstream} value={newRemoteName} onChange={(e) => setNewRemoteName(e.target.value)} />
          </label>
          <label>远程 URL
            <input aria-label="远程 URL" placeholder="https://example.com/repo.git" disabled={loading || savingRemoteUpstream} value={newRemoteUrl} onChange={(e) => setNewRemoteUrl(e.target.value)} />
          </label>
          {targetBranch && newRemoteName.trim() && <div className="settings-note">将设置上游：{newRemoteName.trim()}/{targetBranch}</div>}
        </>}
      </div>)}
  </Dialog>;

  return <>
    {upstreamDialog}
    <div className="repository-settings-actions">
      <button disabled={loading || savingOrigin} onClick={() => void reload()}>刷新</button>
    </div>
    {error && !upstreamOpen && <InlineError message={error} />}
    {loading && !remotes && <div className="empty-state"><span className="spinner" /><span>读取仓库设置…</span></div>}
    <div className="repository-settings-body">
      <section className="repository-settings-section">
        <div className="repository-settings-section-head">
          <h4>仓库信息</h4>
          <span className="settings-note">只读</span>
        </div>
        <dl className="repository-settings-grid">
          <dt>名称</dt><dd>{repo.name}</dd>
          <dt>路径</dt><dd className="mono">{repoPath}</dd>
          <dt>当前分支</dt><dd>{repo.headBranch ?? "detached HEAD"}</dd>
          <dt>HEAD</dt><dd className="mono">{repo.headOid ?? "—"}</dd>
          <dt>状态</dt><dd>{repo.isEmpty ? "空仓库" : "正常仓库"}</dd>
        </dl>
      </section>
      <section className="repository-settings-section">
        <div className="repository-settings-section-head">
          <h4>上游 / 同步</h4>
          <button disabled={loading || !remotes} onClick={() => { setError(""); setUpstreamOpen(true); }}>修改分支上游…</button>
        </div>
        <dl className="repository-settings-grid">
          <dt>Upstream</dt><dd>{pushInfo?.upstream ?? "未配置"}</dd>
          <dt>推送目标</dt><dd>{pushInfo?.hasUpstream ? pushInfo.branch : "需要显式选择远程和分支"}</dd>
          <dt>Ahead / Behind</dt><dd>{aheadBehind ? `${aheadBehind.ahead} / ${aheadBehind.behind}` : "未配置或无法读取"}</dd>
        </dl>
        {remotes && remotes.length === 0 && <p className="panel-hint">当前仓库尚未配置远程，点击「修改分支上游…」可添加远程并设置所选分支的上游。</p>}
      </section>
      <section className="repository-settings-section">
        <div className="repository-settings-section-head"><h4>远程仓库</h4></div>
        <div className="repository-settings-field">
          <label>Origin 地址</label>
          {origin ? <>
            <div className="branch-create">
              <input aria-label="Origin URL" placeholder="https://example.com/repo.git" disabled={loading || savingOrigin} value={originUrl} onChange={(e) => setOriginUrl(e.target.value)} />
              <button disabled={loading || savingOrigin || !originUrl.trim() || originUrl.trim() === origin.fetchUrl} onClick={() => void saveOriginUrl()}>{savingOrigin ? "保存中…" : "保存地址"}</button>
            </div>
            {origin.pushUrl && origin.pushUrl !== origin.fetchUrl && <p className="panel-hint">独立 Push URL：<span className="mono">{origin.pushUrl}</span>（修改 origin 地址不会覆盖它）。</p>}
          </> : <p className="panel-hint">当前仓库没有名为 origin 的远程。</p>}
        </div>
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
        <div className="settings-note">其它远程地址请使用主窗口工具栏的「远程管理」；分支上游通过上方「修改分支上游…」设置。</div>
      </section>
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
