import type { LibraryArtifactDetail } from "./types";
import { formatFileSize, formatShortTime } from "./PreviewPane";

interface Props {
  open: boolean;
  artifact: LibraryArtifactDetail;
  viewingVersionNumber: number;
  busyAction?: string | null;
  onClose: () => void;
  onSelectVersion: (versionNumber: number) => void;
  onRestoreVersion: (versionNumber: number) => Promise<void> | void;
  onDeliverVersion: (versionNumber: number) => void;
  onDownloadVersion: (versionNumber: number) => void;
  onUploadNewVersion: () => void;
}
export function VersionInspector({ open, artifact, viewingVersionNumber, busyAction, onClose, onSelectVersion, onRestoreVersion, onDeliverVersion, onDownloadVersion, onUploadNewVersion }: Props) {
  if (!open) return null;
  return <aside className="library-version-inspector" aria-label="版本历史">
    <div className="library-preview-toolbar"><strong>版本历史</strong><button className="library-button" onClick={onClose}>收起</button></div>
    <button className="library-button" disabled={!!busyAction} onClick={onUploadNewVersion}>上传新版本</button>
    <ol>{artifact.versions.filter(({uploadStatus}) => uploadStatus === "ready").map((version) => {
      const current = artifact.currentVersionId === version.id;
      const viewing = viewingVersionNumber === version.versionNumber;
      return <li key={version.id}>
        <button className="library-button" aria-pressed={viewing} onClick={() => onSelectVersion(version.versionNumber)}>
          v{version.versionNumber}{current ? " · 当前" : ""}
        </button>
        <small>{formatShortTime(version.createdAt)} · {formatFileSize(version.sizeBytes)}</small>
        {version.note && <p>{version.note}</p>}
        {viewing && <div className="library-version-actions">
          <button className="library-button" disabled={!!busyAction} onClick={() => onDownloadVersion(version.versionNumber)}>下载</button>
          <button className="library-button" disabled={!!busyAction} onClick={() => onDeliverVersion(version.versionNumber)}>交付</button>
          {!current && <button className="library-button" disabled={!!busyAction} onClick={() => {
            if (window.confirm(`将 v${version.versionNumber} 恢复成一个新版本？`)) void onRestoreVersion(version.versionNumber);
          }}>恢复为新版本</button>}
        </div>}
      </li>;
    })}</ol>
  </aside>;
}
