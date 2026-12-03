import type { BranchInfo, PushInfo, RefLabel } from "./types";

export interface HistoryRefs {
  headBranch: string | null;
  headOid: string | null;
  upstreamName: string | null;
  upstreamBranch: BranchInfo | null;
  /** 按提交 OID 分组的分支徽标；当前分支 kind=head，远程分支 kind=remote。 */
  byOid: Map<string, RefLabel[]>;
}

/**
 * View history 的分支 / 远程标签：当前分支挂 head，配置的 upstream 挂 remote；
 * 未配置 upstream 时回退到同名远程分支，保证仍能看出是否已推送。
 */
export function buildHistoryRefs(
  branches: readonly BranchInfo[],
  pushInfo: PushInfo | null,
  fallback: { branch: string | null; oid: string | null },
): HistoryRefs {
  const headBranch = pushInfo?.branch ?? fallback.branch ?? null;
  const headOid = pushInfo?.headOid ?? fallback.oid ?? null;
  const upstreamName = pushInfo?.upstream ?? null;
  const upstreamBranch = upstreamName
    ? branches.find((branch) => branch.isRemote && branch.name === upstreamName) ?? null
    : null;
  const byOid = new Map<string, RefLabel[]>();
  const add = (oid: string | null | undefined, ref: RefLabel) => {
    if (!oid) return;
    const refs = byOid.get(oid) ?? [];
    if (!refs.some((item) => item.name === ref.name)) refs.push(ref);
    byOid.set(oid, refs);
  };
  if (headBranch) add(headOid, { name: headBranch, kind: "head" });
  else if (headOid) add(headOid, { name: "HEAD", kind: "head" });
  if (upstreamBranch) {
    add(upstreamBranch.oid, { name: upstreamBranch.name, kind: "remote" });
  } else if (!upstreamName && headBranch) {
    for (const branch of branches) {
      if (branch.isRemote && branch.name.endsWith(`/${headBranch}`)) {
        add(branch.oid, { name: branch.name, kind: "remote" });
      }
    }
  }
  return { headBranch, headOid, upstreamName, upstreamBranch, byOid };
}
