import Icon from "../ui/Icon";
import InlineError from "../ui/InlineError";

export type OperationPhase = "running" | "done" | "error";

interface Props {
  phase: OperationPhase;
  label: string;
  percent?: number | null;
  command?: string;
  lines?: string[];
  output?: string;
  error?: string;
}

/** 与主界面 Fetch / Pull / Push 面板一致的执行进度：状态行 + 进度条 + Git 输出。 */
export default function OperationProgress({ phase, label, percent = null, command, lines = [], output, error }: Props) {
  const indeterminate = phase === "running" && percent === null;
  return <div className="operation-progress" role="group" aria-label={label}>
    <div className="remote-panel-running">
      {phase === "running"
        ? <><span className="spinner" /> {label}</>
        : phase === "done"
          ? <><Icon name="check" size={14} /> {label}</>
          : <><Icon name="warning" size={14} /> {label}</>}
    </div>
    {command && <code className="remote-panel-command">$ {command}</code>}
    <div
      className={`remote-panel-track${indeterminate ? " indeterminate" : ""}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
    >
      <div className="remote-panel-fill" style={phase === "done" ? { width: "100%" } : percent === null ? undefined : { width: `${percent}%` }} />
    </div>
    {lines.length > 0 && <pre className="remote-panel-log" aria-label="Git 进度输出">{lines.join("\n")}</pre>}
    {output && <pre className="remote-panel-log" aria-label="Git 输出">{output}</pre>}
    {error && <InlineError message={error} />}
  </div>;
}
