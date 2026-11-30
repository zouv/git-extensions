import { useState } from "react";
import { pickDirectory } from "../nativeDialog";
import Dialog from "../ui/Dialog";
import InlineError from "../ui/InlineError";
import { useDirtyClose } from "../ui/useDirtyClose";

/** 设置仓库目录的结果；ok=false 且无 error 表示用户取消或目录未变化。 */
export interface DirectoryChangeResult {
  ok: boolean;
  error?: string;
}

interface Props {
  repoName: string;
  initialPath: string;
  /** 仓库页签当前是否打开；只影响提示文案。 */
  opened: boolean;
  busy?: boolean;
  onSubmit: (directory: string) => Promise<DirectoryChangeResult>;
  onClose: () => void;
}

/** 组管理器「设置目录…」：支持直接输入路径或调用系统目录选择器。 */
export default function RepositoryDirectoryDialog(props: Props) {
  const [value, setValue] = useState(props.initialPath);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const dirty = value.trim() !== props.initialPath.trim();
  const locked = props.busy || submitting;
  const close = useDirtyClose(dirty, locked, props.onClose);

  const browse = async () => {
    if (locked) return;
    try {
      const path = await pickDirectory("选择 Git 仓库目录");
      if (path) { setValue(path); setError(""); }
    } catch (browseError) {
      setError(String(browseError));
    }
  };

  const submit = async () => {
    const directory = value.trim();
    if (locked || !directory || !dirty) return;
    setSubmitting(true);
    setError("");
    try {
      const result = await props.onSubmit(directory);
      if (result.ok) props.onClose();
      else if (result.error) setError(result.error);
    } catch (submitError) {
      setError(String(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      title={`设置仓库目录 · ${props.repoName}`}
      onClose={close}
      busy={locked}
      footer={<>
        <button disabled={locked} onClick={close}>取消</button>
        <button className="primary" disabled={locked || !value.trim() || !dirty} onClick={() => void submit()}>设置目录</button>
      </>}
    >
      <label className="field-label">仓库目录
        <div className="path-input-row">
          <input
            data-autofocus
            className="repo-path-input"
            placeholder="C:\path\to\project"
            value={value}
            disabled={locked}
            onChange={(event) => { setValue(event.target.value); setError(""); }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void submit();
            }}
          />
          <button type="button" disabled={locked} onClick={() => void browse()}>浏览…</button>
        </div>
      </label>
      <p className="panel-hint">
        直接输入 Git 仓库目录，或用「浏览…」选择。
        {props.opened ? "设置后会以新目录重新打开对应页签。" : "设置后会更新仓库列表中的目录记录。"}
      </p>
      {error && <InlineError message={error} />}
    </Dialog>
  );
}
