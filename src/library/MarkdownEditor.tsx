import { useEffect, useRef, useState } from "react";
import { message } from "../api";
import { base64ToBytes, libraryApi } from "./api";
import type { CompleteLibraryUploadResponse, LibraryArtifactDetail, LibraryVersionSummary } from "./types";

interface Props {
  artifact: LibraryArtifactDetail;
  version: LibraryVersionSummary;
  onClose: () => void;
  onSaved: (result: CompleteLibraryUploadResponse, previous: LibraryArtifactDetail) => void;
}

export function MarkdownEditor({ artifact, version, onClose, onSaved }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const savingRef = useRef(false);
  const [source, setSource] = useState<string>();
  const [draft, setDraft] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const changed = source !== undefined && draft !== source;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
  }, []);

  useEffect(() => {
    let active = true;
    void libraryApi.fetchPreview(artifact.id, version.id, { mode: "raw" }).then((result) => {
      if (!active) return;
      if (result.type !== "binary" || result.mimeType.split(";")[0] !== "text/markdown") {
        throw new Error("暂时无法读取 Markdown 原文，请重试。");
      }
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(base64ToBytes(result.base64)).replace(/\r\n?/g, "\n");
      } catch {
        throw new Error("这份 Markdown 无法按 UTF-8 读取，请转换编码后重新上传。");
      }
      setSource(content);
      setDraft(content);
    }).catch((reason: unknown) => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [artifact.id, version.id, attempt]);

  async function save() {
    if (savingRef.current || !changed || !draft.length) return;
    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const latest = await libraryApi.getArtifact(artifact.id);
      if (latest.currentVersionId !== version.id) {
        throw new Error("这份资料已有新版本。请先复制此处的修改，再打开当前版本编辑。");
      }
      const file = new File([draft], version.fileName, { type: "text/markdown" });
      const result = await libraryApi.uploadSingleFile(file, { artifactId: artifact.id });
      onSaved(result, latest);
    } catch (reason) {
      setError(message(reason));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="library-overlay">
      <dialog
        ref={dialogRef}
        className="library-dialog library-markdown-editor"
        aria-labelledby="library-markdown-editor-title"
        aria-modal="true"
        onCancel={(event) => {
          event.preventDefault();
          if (!savingRef.current && !changed) onClose();
        }}
      >
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <header>
            <h2 id="library-markdown-editor-title">编辑 Markdown</h2>
          </header>
          <p className="library-muted">{artifact.title} · v{version.versionNumber}</p>
          {source === undefined ? (
            !error && <p role="status">正在读取 Markdown 原文…</p>
          ) : (
            <label className="library-field">
              Markdown 源码
              <textarea autoFocus spellCheck={false} value={draft} readOnly={saving}
                onChange={(event) => setDraft(event.target.value)} />
            </label>
          )}
          {error && <p className="library-error" role="alert">{error}</p>}
          <div className="library-dialog-actions">
            <button className="library-button" type="button" disabled={saving} onClick={onClose}>取消</button>
            {source === undefined && error && (
              <button className="library-button" type="button" onClick={() => {
                setError("");
                setAttempt((current) => current + 1);
              }}>重试</button>
            )}
            <button className="library-button library-primary" type="submit" disabled={saving || !changed || !draft.length}>
              {saving ? "正在保存…" : "保存为新版本"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
