import { useEffect, useState } from "react";
import type { CommitDetail, ContainedInfo } from "../types";
import { formatDate } from "../api";
import Icon from "../ui/Icon";

interface Props {
  commit: CommitDetail | null;
  contained: ContainedInfo | null;
  loading: boolean;
  onCopy?: (text: string, label: string) => void;
  onFilterRef?: (name: string) => void;
  onOpenCommit?: (oid: string) => void;
}

function RefButtons({ names, onFilterRef }: { names: string[]; onFilterRef?: (name: string) => void }) {
  return <span className="contained-list">{names.map((name) => onFilterRef
    ? <button type="button" className="ref-link" key={name} onClick={() => onFilterRef(name)}>{name}</button>
    : <span key={name}>{name}</span>)}</span>;
}

/** 提交主题与正文分离：主题常驻顶部，正文与元数据作为次要信息按需展开。 */
function messageParts(message: string): { subject: string; body: string } {
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  const subjectIndex = lines.findIndex((line) => line.trim().length > 0);
  return {
    subject: subjectIndex >= 0 ? lines[subjectIndex].trim() : "(无提交信息)",
    body: subjectIndex >= 0 ? lines.slice(subjectIndex + 1).join("\n").trim() : "",
  };
}

export default function CommitInfo({ commit, contained, loading, onCopy, onFilterRef, onOpenCommit }: Props) {
  const [expanded, setExpanded] = useState(false);
  // 切换提交时回到折叠态，避免上一条提交的展开状态延续到新选择。
  useEffect(() => setExpanded(false), [commit?.oid]);
  if (loading) return <div className="panel-hint">提交信息加载中…</div>;
  if (!commit) return <div className="panel-hint">选择一个提交查看详情</div>;
  const { subject, body } = messageParts(commit.message);
  return (
    <div className="commit-info">
      {body
        ? <button
          type="button"
          className="commit-summary"
          aria-expanded={expanded}
          title={expanded ? "收起提交正文" : "展开完整提交信息"}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="commit-summary-text">{subject}</span>
          <Icon name={expanded ? "chevron-up" : "chevron-down"} size={14} />
        </button>
        : <div className="commit-summary static"><span className="commit-summary-text">{subject}</span></div>}
      {expanded && body && <pre className="commit-message-body">{body}</pre>}
      <div className="commit-meta">
        <div><span className="meta-label">提交</span><code className="commit-oid" title={commit.oid}>{commit.oid}</code>{onCopy && <button type="button" className="link-button" onClick={() => onCopy(commit.oid, "完整 SHA")}>复制</button>}</div>
        <div>
          <span className="meta-label">作者</span>
          {commit.authorName} &lt;{commit.authorEmail}&gt; · {formatDate(commit.authorTime)}
          {onCopy && <button type="button" className="link-button" onClick={() => onCopy(commit.authorEmail, "作者邮箱")}>复制邮箱</button>}
        </div>
        <div>
          <span className="meta-label">提交者</span>
          {commit.committerName} · {formatDate(commit.committerTime)}
        </div>
        {commit.parents.length > 0 && (
          <div>
            <span className="meta-label">父提交</span>
            {commit.parents.map((p) => onOpenCommit
              ? <button type="button" className="parent-oid ref-link" key={p} title={p} onClick={() => onOpenCommit(p)}>{p.slice(0, 7)}</button>
              : <code key={p} className="parent-oid" title={p}>{p.slice(0, 7)}</code>)}
          </div>
        )}
        {contained?.describe && (
          <div><span className="meta-label">最近标签</span>{contained.describe}</div>
        )}
        {contained && contained.branches.length > 0 && (
          <div><span className="meta-label">包含于分支</span><RefButtons names={contained.branches} onFilterRef={onFilterRef} /></div>
        )}
        {contained && contained.tags.length > 0 && (
          <div><span className="meta-label">包含于标签</span><RefButtons names={contained.tags} onFilterRef={onFilterRef} /></div>
        )}
      </div>
    </div>
  );
}
