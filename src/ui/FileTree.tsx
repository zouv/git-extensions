import Icon from "./Icon";

/** 目录树层级缩进：每级 14px，与目录行的折叠箭头 / 文件夹图标列配合。 */
export function TreeIndents({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  return (
    <span className="tree-indents" style={{ width: depth * 14 }} aria-hidden="true">
      {Array.from({ length: depth }, (_, index) => <span className="tree-indent" key={index} />)}
    </span>
  );
}

export function TreeDisclosure({ folded }: { folded: boolean }) {
  return <span className="tree-disclosure"><Icon name={folded ? "chevron-right" : "chevron-down"} size={12} /></span>;
}

export function TreeFolderIcon({ folded }: { folded: boolean }) {
  return <span className="tree-folder-icon"><Icon name={folded ? "folder" : "folder-open"} size={14} /></span>;
}

/** 文件路径拆成文件名与所在目录，供「文件名 + 目录列表」模式复用。 */
export function splitFilePath(path: string): { name: string; dir: string } {
  const slash = path.lastIndexOf("/");
  return slash >= 0
    ? { name: path.slice(slash + 1), dir: path.slice(0, slash) }
    : { name: path, dir: "" };
}
