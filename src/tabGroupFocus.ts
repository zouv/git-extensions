/**
 * Tab 模式收起分组后的活动页签回退规则。
 *
 * 只在「处于展开状态」的分组里寻找：收起分组内的页签不可见，不应成为焦点目标，
 * 也不能为了回退而自动展开用户有意收起的其它分组。
 *
 * 返回 undefined 表示活动仓库不在被收起分组内、无需改变；
 * 返回 string 表示应聚焦的仓库；返回 null 表示组外没有展开分组里的仓库，进入未聚焦状态。
 */
export function focusAfterGroupCollapse(
  groupIds: readonly string[],
  groupOf: (path: string) => string,
  repos: readonly { path: string }[],
  collapsedGroupId: string,
  activePath: string | null,
  isCollapsed: (groupId: string) => boolean,
): string | null | undefined {
  if (!activePath || groupOf(activePath) !== collapsedGroupId) return undefined;
  const index = groupIds.indexOf(collapsedGroupId);
  if (index < 0) return undefined;

  const pathsByGroup = new Map<string, string[]>();
  for (const groupId of groupIds) pathsByGroup.set(groupId, []);
  for (const repo of repos) {
    pathsByGroup.get(groupOf(repo.path))?.push(repo.path);
  }

  // 左侧：从相邻分组段向左找，取最近一个展开分组的最后一个页签。
  for (let at = index - 1; at >= 0; at--) {
    const groupId = groupIds[at];
    if (!groupId || isCollapsed(groupId)) continue;
    const paths = pathsByGroup.get(groupId) ?? [];
    if (paths.length > 0) return paths[paths.length - 1];
  }
  // 左侧没有展开分组里的仓库时向右找，取右侧最近展开分组的第一个页签。
  for (let at = index + 1; at < groupIds.length; at++) {
    const groupId = groupIds[at];
    if (!groupId || isCollapsed(groupId)) continue;
    const paths = pathsByGroup.get(groupId) ?? [];
    if (paths.length > 0) return paths[0];
  }
  return null;
}
