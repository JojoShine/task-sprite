import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { File, FileDoc, FileHtml, FileImage, FilePdf, FilePpt, FileXls, ListBullets } from "@phosphor-icons/react";
import { base64ToBlob, buildSandboxUrl, libraryApi } from "./api";
import { renderSafeMarkdown } from "./markdown";
import type { LibraryArtifactDetail, LibraryArtifactKind, LibraryFetchedPreview, LibraryVersionSummary } from "./types";

const PdfPreview = lazy(() => import("./PdfPreview"));

export function ArtifactKindIcon({ kind, size = 20 }: { kind: LibraryArtifactKind; size?: number }) {
  const Icon = { docx: FileDoc, xlsx: FileXls, pptx: FilePpt, pdf: FilePdf, image: FileImage, html: FileHtml, markdown: File, other: File }[kind];
  return <Icon size={size} />;
}
export function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 1) return "0 B";
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
export function formatShortTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

interface Props {
  artifact: LibraryArtifactDetail | null;
  viewingVersion: LibraryVersionSummary | null;
  isHistorical: boolean;
  onBackToCurrent: () => void;
  onDownloadOriginal: () => Promise<void> | void;
  onRetryPreview: () => Promise<void> | void;
  onOpenDelivery: () => void;
  onToggleVersions: () => void;
  versionsOpen: boolean;
  onEditMetadata?: () => void;
  onJumpToTask?: (taskId: string) => void;
  onUploadNewVersion?: () => void;
}

export function PreviewPane({ artifact, viewingVersion: version, isHistorical, onBackToCurrent, onDownloadOriginal, onRetryPreview, onOpenDelivery, onToggleVersions, versionsOpen }: Props) {
  const [preview, setPreview] = useState<LibraryFetchedPreview>();
  const [objectUrl, setObjectUrl] = useState("");
  const [apiBase, setApiBase] = useState("");
  const [error, setError] = useState("");
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headings, setHeadings] = useState<HTMLHeadingElement[]>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const article = useRef<HTMLElement>(null);
  const outline = useRef<HTMLDivElement>(null);
  const outlineToggle = useRef<HTMLButtonElement>(null);
  const artifactId = artifact?.id;
  const versionId = version?.id;
  const payload = preview?.type === "json" ? preview.payload : undefined;
  const markdown = payload?.kind === "markdown" && payload.previewStatus === "ready" ? payload.content ?? "" : null;
  const markdownHtml = useMemo(() => markdown === null ? null : { __html: renderSafeMarkdown(markdown) }, [markdown]);

  useEffect(() => { void libraryApi.getRuntimeInfo().then(({ apiBase }) => setApiBase(apiBase)).catch(() => {}); }, []);
  useEffect(() => {
    if (!artifactId || !versionId) return;
    let current = true;
    let url = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    setPreview(undefined);
    setObjectUrl("");
    setError("");
    setSheetIndex(0);
    const load = () => {
      void libraryApi.fetchPreview(artifactId, versionId).then((result) => {
        if (!current) return;
        setPreview(result);
        if (result.type === "binary") {
          if (!result.mimeType.startsWith("application/pdf")) {
            url = URL.createObjectURL(base64ToBlob(result.base64, result.mimeType));
            setObjectUrl(url);
          }
        } else if (["processing", "pending"].includes(result.payload.previewStatus)) {
          timer = setTimeout(load, 1400);
        }
      }).catch((reason: unknown) => { if (current) setError(String(reason)); });
    };
    load();
    return () => { current = false; if (timer) clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [artifactId, versionId, version?.previewStatus]);

  useLayoutEffect(() => {
    const sections = article.current?.querySelectorAll<HTMLHeadingElement>(":scope > :is(h1, h2, h3, h4, h5, h6)") ?? [];
    setHeadings(Array.from(sections).filter((heading) => heading.textContent?.trim()));
    setOutlineOpen(false);
  }, [markdownHtml, versionId]);

  useEffect(() => {
    if (!outlineOpen) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !outline.current?.contains(event.target)) setOutlineOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [outlineOpen]);

  if (!artifact || !version) return <p className="library-empty">这份资料还没有版本。</p>;
  const sheet = payload?.workbook?.sheets[sheetIndex];
  const url = payload?.sandboxUrl ?? payload?.previewUrl;
  const topLevel = headings.reduce((level, heading) => Math.min(level, Number(heading.tagName[1])), 6);
  return (
    <div className="library-preview-pane">
      <div className="library-preview-toolbar">
        <strong><ArtifactKindIcon kind={version.kind} size={15} /> v{version.versionNumber}</strong>
        {markdownHtml && headings.length > 0 && <div className="library-upload-menu-wrap" ref={outline} onKeyDown={(event) => {
          if (event.key !== "Escape" || !outlineOpen) return;
          event.stopPropagation();
          setOutlineOpen(false);
          outlineToggle.current?.focus();
        }}>
          <button ref={outlineToggle} type="button" className="library-button" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}><ListBullets size={14} aria-hidden="true" />目录</button>
          {outlineOpen && <nav className="library-upload-menu library-markdown-menu" aria-label="Markdown 目录">
            {headings.map((heading, index) => (
              <button key={index} type="button" className="library-upload-menu-item" style={{ paddingInlineStart: 10 + 12 * (Number(heading.tagName[1]) - topLevel) }} onClick={() => {
                setOutlineOpen(false);
                heading.tabIndex = -1;
                heading.focus({ preventScroll: true });
                heading.scrollIntoView({ block: "start" });
              }}>{heading.textContent?.trim()}</button>
            ))}
          </nav>}
        </div>}
        {isHistorical && <button className="library-button" onClick={onBackToCurrent}>回到当前版本</button>}
        <button className="library-button" onClick={() => void onDownloadOriginal()}>下载原件</button>
        <button className="library-button" onClick={onOpenDelivery}>交付此版本</button>
        <button className="library-button" aria-pressed={versionsOpen} onClick={onToggleVersions}>版本历史</button>
      </div>
      <div className="library-preview-content" role="region" aria-label="资料正文" tabIndex={0}>
        {error ? <p role="alert">{error}</p> : !preview ? <p>正在加载预览…</p> :
          preview.type === "binary" ? preview.mimeType.startsWith("application/pdf")
            ? <Suspense fallback={<p>正在加载 PDF…</p>}><PdfPreview key={version.id} base64={preview.base64} title={artifact.title} /></Suspense>
            : objectUrl && (preview.mimeType.startsWith("image/")
              ? <img className="library-preview-image" src={objectUrl} alt={artifact.title} />
              : <iframe className="library-preview-frame" title={artifact.title} src={objectUrl} />) :
          payload?.previewStatus === "failed" ? <><p>暂时无法生成预览。</p><button className="library-button" onClick={() => void onRetryPreview()}>重新生成</button></> :
          payload?.previewStatus !== "ready" ? <p>预览正在准备…</p> :
          payload.kind === "html" && url && apiBase
            ? <iframe className="library-preview-frame library-prototype-frame" title={artifact.title} sandbox="allow-scripts allow-forms allow-modals" referrerPolicy="no-referrer" src={buildSandboxUrl(apiBase, url)} /> :
          markdownHtml ? <article className="library-markdown" ref={article} dangerouslySetInnerHTML={markdownHtml} /> :
          payload.kind === "xlsx" && sheet ? <div className="library-sheet">
            <div className="library-preview-toolbar">{payload.workbook?.sheets.map((item, index) => <button className="library-button" key={item.name} aria-pressed={index === sheetIndex} onClick={() => setSheetIndex(index)}>{item.name}</button>)}</div>
            {(sheet.truncatedRows || sheet.truncatedCols) && <p>部分单元格已省略，可下载原件查看。</p>}
            <table><tbody>{sheet.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((value, index) => <td key={index}>{value == null ? "" : String(value)}</td>)}</tr>)}</tbody></table>
          </div> : <p>此文件没有可用预览，可下载原件查看。</p>}
      </div>
    </div>
  );
}
