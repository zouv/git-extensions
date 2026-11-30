/**
 * Tab 模式页签分组的收起状态：全应用共用一份并持久化。
 * 只记录分组 id；分组被删除后由页签栏在下次渲染时清理。
 */
export const TAB_GROUP_COLLAPSED_KEY = "git-extensions.tabGroupCollapsed.v1";

export function loadCollapsedTabGroups(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TAB_GROUP_COLLAPSED_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const ids = raw
      .filter((id): id is string => typeof id === "string")
      .map((id) => id.trim())
      .filter(Boolean);
    return [...new Set(ids)].slice(0, 256);
  } catch {
    return [];
  }
}

export function saveCollapsedTabGroups(ids: Iterable<string>) {
  try {
    localStorage.setItem(TAB_GROUP_COLLAPSED_KEY, JSON.stringify([...new Set(ids)].sort()));
  } catch {
    // 隐私模式或存储已满不影响当前会话中的展开 / 收起状态。
  }
}
