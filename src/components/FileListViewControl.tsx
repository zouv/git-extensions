import { useState, useSyncExternalStore } from "react";
import { getChangesViewMode, setChangesViewMode, subscribeChangesViewMode } from "../changesViewMode";
import type { ChangesViewMode } from "../changesViewMode";
import type { IconName } from "../ui/Icon";
import Icon from "../ui/Icon";
import ContextMenu from "../ui/ContextMenu";

/** 订阅所有文件列表共用的展示方式；组件因此能随菜单选择即时重绘。 */
export function useChangesViewMode(): ChangesViewMode {
  return useSyncExternalStore(subscribeChangesViewMode, getChangesViewMode);
}

export function changesViewIcon(mode: ChangesViewMode): IconName {
  return mode === "tree" ? "folder-tree" : mode === "file-dir" ? "grid" : "list";
}

const ITEMS = [
  { mode: "path" as const, label: "Show as Path List", icon: "list" as const },
  { mode: "file-dir" as const, label: "Show as File and Dir List", icon: "grid" as const },
  { mode: "tree" as const, label: "Show as Filesystem Tree", icon: "folder-tree" as const },
];

/** 文件列表右上角统一的视图切换按钮：图标按钮 + 弹出菜单。 */
export default function FileListViewControl({ className = "" }: { className?: string }) {
  const viewMode = useChangesViewMode();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return <>
    <button
      type="button"
      className={`icon-button file-view-button${className ? ` ${className}` : ""}`}
      title="文件显示方式"
      aria-label="文件显示方式"
      aria-haspopup="menu"
      aria-expanded={menu !== null}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        setMenu({ x: rect.left, y: rect.bottom + 4 });
      }}
    >
      <Icon name={changesViewIcon(viewMode)} size={14} />
    </button>
    {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} ariaLabel="文件显示方式" items={ITEMS.map((item) => ({
      id: `view-${item.mode}`,
      label: item.label,
      icon: item.icon,
      checked: viewMode === item.mode,
      onSelect: () => setChangesViewMode(item.mode),
    }))} />}
  </>;
}
