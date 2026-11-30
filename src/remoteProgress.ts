import { useEffect, useRef, useState } from "react";
import { onRemoteProgress } from "./api";
import { newRemoteOperationId, parseProgressPercent } from "./progressFormat";

const MAX_LOG_LINES = 200;

/** 订阅当前操作 id 的 remote-progress；同一阶段的百分比行原地替换。 */
export function useRemoteProgress() {
  const activeOperation = useRef("");
  const [lines, setLines] = useState<string[]>([]);
  const [percent, setPercent] = useState<number | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onRemoteProgress((progress) => {
      if (progress.operationId !== activeOperation.current) return;
      const next = parseProgressPercent(progress.line);
      setLines((prev) => {
        const merged = [...prev];
        if (next !== null && merged.length > 0 && parseProgressPercent(merged[merged.length - 1]) !== null) {
          merged[merged.length - 1] = progress.line;
        } else {
          merged.push(progress.line);
        }
        return merged.slice(-MAX_LOG_LINES);
      });
      if (next !== null) setPercent((prev) => (prev === null ? next : Math.max(prev, next)));
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const begin = () => {
    const id = newRemoteOperationId();
    activeOperation.current = id;
    setLines([]);
    setPercent(null);
    return id;
  };

  const reset = () => {
    activeOperation.current = "";
    setLines([]);
    setPercent(null);
  };

  return { lines, percent, begin, reset };
}
