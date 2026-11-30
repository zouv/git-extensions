/** 远程操作进度行的纯函数：生成 operationId、解析 Git 百分比。 */

export function newRemoteOperationId(): string {
  return `remote-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function parseProgressPercent(line: string): number | null {
  const match = /(\d{1,3})%/.exec(line);
  if (!match) return null;
  const value = Number(match[1]);
  return value >= 0 && value <= 100 ? value : null;
}
