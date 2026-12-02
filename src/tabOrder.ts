/** 页签拖拽排序的纯函数：插入位置只由其他页签的中心点决定，拖拽中的页签不参与计算。 */

export interface TabRect {
  left: number;
  width: number;
}

/** 指针在多少个其他页签中心点右侧；结果即移除拖拽页签后的插入下标。 */
export function insertionIndex(rects: readonly TabRect[], clientX: number): number {
  return rects.filter((rect) => clientX > rect.left + rect.width / 2).length;
}

/** 按插入下标重排路径；下标基于移除拖拽项之后的列表，并自动夹紧到有效范围。 */
export function movePath(paths: readonly string[], fromPath: string, index: number): string[] {
  const from = paths.indexOf(fromPath);
  if (from < 0) return [...paths];
  const rest = paths.filter((path) => path !== fromPath);
  const at = Math.max(0, Math.min(index, rest.length));
  rest.splice(at, 0, fromPath);
  return rest;
}

/** 把路径插入指定下标；路径已在列表中时先移除（跨分组拖拽时目标组不含该路径）。 */
export function insertPath(paths: readonly string[], path: string, index: number): string[] {
  const rest = paths.filter((item) => item !== path);
  const at = Math.max(0, Math.min(index, rest.length));
  rest.splice(at, 0, path);
  return rest;
}

export interface GroupSpan {
  left: number;
  right: number;
}

/** 指针命中的分组下标：落在分组矩形内即命中，落在间隙 / 两侧时取水平距离最近的组；无分组返回 -1。 */
export function groupIndexAt(spans: readonly GroupSpan[], clientX: number): number {
  let best = -1;
  let bestDistance = Infinity;
  spans.forEach((span, index) => {
    const distance = clientX < span.left ? span.left - clientX : clientX > span.right ? clientX - span.right : 0;
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

/** 用重排后的子集替换原数组中满足 belongs 的槽位，其余元素位置不变。 */
export function replaceFiltered<T>(items: readonly T[], replacement: readonly T[], belongs: (item: T) => boolean): T[] {
  const indices: number[] = [];
  items.forEach((item, index) => { if (belongs(item)) indices.push(index); });
  if (indices.length !== replacement.length) return [...items];
  const next = [...items];
  indices.forEach((index, i) => { next[index] = replacement[i]; });
  return next;
}
