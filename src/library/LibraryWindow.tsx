import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Archive, File, FolderOpen, LinkSimple, MagnifyingGlass, Plus, Tag, UploadSimple } from "@phosphor-icons/react";
import { api, message } from "../api";
import type { Snapshot } from "../types";
import { useTheme } from "../useTheme";
import { libraryApi } from "./api";
import type { LibraryArtifactDetail, LibraryArtifactSummary, LibraryDeliveryScopeType, LibraryDeliverySummary, LibraryRuntimeInfo, LibraryTag, LibraryUploadMetadata, LibraryWindowFilter } from "./types";
import { PreviewPane } from "./PreviewPane";
import { VersionInspector } from "./VersionInspector";
import "./library-window.css";

const acceptFiles = ".docx,.xlsx,.pptx,.pdf,.png,.jpg,.jpeg,.gif,.webp,.bmp,.avif,.svg,.md,.markdown,.html,.htm,.zip";
type Dialog = "delivery" | "history" | "metadata" | "tags" | null;

export function LibraryWindow() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  useTheme(snapshot?.settings.theme, snapshot?.settings.skin, snapshot?.looksExpiresAt);
  const [runtime, setRuntime] = useState<LibraryRuntimeInfo>();
  const [artifacts, setArtifacts] = useState<LibraryArtifactSummary[]>([]);
  const [tags, setTags] = useState<LibraryTag[]>([]);
  const [deliveries, setDeliveries] = useState<LibraryDeliverySummary[]>([]);
  const [filter, setFilter] = useState<LibraryWindowFilter>({});
  const [activeId, setActiveId] = useState<string>();
  const [detail, setDetail] = useState<LibraryArtifactDetail>();
  const [versionId, setVersionId] = useState<string>();
  const [checked, setChecked] = useState<Record<string, string>>({});
  const [versionChoices, setVersionChoices] = useState<Record<string, LibraryArtifactDetail["versions"]>>({});
  const [versionsOpen, setVersionsOpen] = useState(true);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [scope, setScope] = useState<LibraryDeliveryScopeType>("single");
  const [deliveryTitle, setDeliveryTitle] = useState("");
  const [deliveryProject, setDeliveryProject] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [created, setCreated] = useState<LibraryDeliverySummary>();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const uploadVersion = useRef(false);
  const artifact = detail?.id === activeId ? detail : undefined;
  const version = artifact?.versions.find((item) => item.id === versionId)
    ?? artifact?.currentVersion ?? undefined;
  const projects = [...new Set([
    ...artifacts.map((item) => item.projectTag),
    ...(snapshot?.tasks.map((task) => task.projectTag) ?? []),
    filter.projectTag,
  ].filter((item): item is string => Boolean(item)))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const query = filter.q?.trim().toLocaleLowerCase();
  const visible = artifacts.filter((item) =>
    (!filter.taskId || item.taskId === filter.taskId)
    && (!filter.projectTag || filter.taskId || item.projectTag === filter.projectTag)
    && (!filter.tagId || item.tags.some((tag) => tag.id === filter.tagId))
    && (!query || [item.title, item.description, item.currentVersion?.fileName].some((value) => value?.toLocaleLowerCase().includes(query))),
  );

  const refresh = useCallback(async () => {
    const [files, labels, shares] = await Promise.all([
      libraryApi.listArtifacts(), libraryApi.listTags(), libraryApi.listDeliveries(),
    ]);
    setArtifacts(files);
    setTags(labels);
    setDeliveries(shares);
  }, []);

  useEffect(() => {
    let active = true;
    const off: (() => void)[] = [];
    const keep = (unlisten: () => void) => { if (active) off.push(unlisten); else unlisten(); };
    void listen<Snapshot>("snapshot", ({ payload }) => setSnapshot(payload)).then(keep).catch(() => {});
    void listen<LibraryWindowFilter | null>("library-context", ({ payload }) => {
      setFilter(payload ?? {});
      setActiveId(payload?.artifactId ?? undefined);
      setVersionId(undefined);
      setChecked({});
      setDialog(null);
    }).then(keep).catch(() => {});
    void api.snapshot().then((value) => { if (active) setSnapshot(value); }).catch(() => {});
    void libraryApi.getRuntimeInfo().then((value) => { if (active) setRuntime(value); }).catch(() => {});
    void refresh().catch((reason) => { if (active) setError(message(reason)); }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; off.forEach((unlisten) => unlisten()); };
  }, [refresh]);

  useEffect(() => {
    if (!activeId) return;
    let active = true;
    setDetail(undefined);
    void libraryApi.getArtifact(activeId).then((file) => {
      if (active) setDetail(file);
    }).catch((reason) => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [activeId]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    setNotice("");
    try { await work(); } catch (reason) { setError(message(reason)); }
    finally { setBusy(""); }
  }

  function openArtifact(id: string) {
    setActiveId(id);
    setVersionId(undefined);
  }

  function chooseFile(asVersion = false) {
    uploadVersion.current = asVersion;
    fileInput.current?.click();
  }

  function upload(files: File[], folder = false) {
    const target = uploadVersion.current ? artifact : undefined;
    uploadVersion.current = false;
    if (!files.length) return;
    const fields: LibraryUploadMetadata = target
      ? { artifactId: target.id }
      : {
          ...(filter.taskId ? { taskId: filter.taskId } : {}),
          ...(filter.projectTag ? { projectTag: filter.projectTag } : {}),
          ...(filter.tagId ? { tagIds: [filter.tagId] } : {}),
        };
    void run("上传中…", async () => {
      let result;
      if (folder) {
        const assets = files.map((file) => ({ file, path: file.webkitRelativePath.split("/").slice(1).join("/") || file.name }));
        result = await libraryApi.uploadHtmlBundle({ files: assets }, fields);
      } else {
        for (const file of (target ? files.slice(0, 1) : files)) {
          result = /\.zip$/i.test(file.name)
            ? await libraryApi.uploadHtmlBundle({ zipFile: file }, fields)
            : await libraryApi.uploadSingleFile(file, fields);
        }
      }
      if (result) {
        const updated = await libraryApi.getArtifact(result.artifact.id);
        setActiveId(updated.id);
        setDetail(updated);
        setVersionId(result.version.id);
      }
      await refresh();
      setNotice("已上传");
    });
  }

  function toggleSelection(file: LibraryArtifactSummary) {
    const id = file.id === artifact?.id ? version?.id : file.currentVersionId;
    if (!id) return;
    setChecked((previous) => {
      if (!previous[file.id]) return { ...previous, [file.id]: id };
      const next = { ...previous };
      delete next[file.id];
      return next;
    });
  }

  function askDelivery(singleVersion?: string) {
    if (singleVersion) setVersionId(singleVersion);
    setCreated(undefined);
    setDeliveryTitle(artifact?.title ?? filter.projectTag ?? "");
    setDeliveryNote("");
    setDeliveryProject(filter.projectTag ?? artifact?.projectTag ?? projects[0] ?? "");
    setScope(singleVersion ? "single" : Object.keys(checked).length ? "selection" : artifact && version ? "single" : "project");
    setDialog("delivery");
    void Promise.all(Object.keys(checked).map(async (id) => {
      const file = await libraryApi.getArtifact(id);
      return [id, file.versions] as const;
    })).then((versions) => setVersionChoices(Object.fromEntries(versions))).catch((reason) => setError(message(reason)));
  }

  function moveSelection(index: number, offset: number) {
    setChecked((previous) => {
      const rows = Object.entries(previous);
      const target = index + offset;
      if (target < 0 || target >= rows.length) return previous;
      [rows[index], rows[target]] = [rows[target], rows[index]];
      return Object.fromEntries(rows);
    });
  }

  function createShare() {
    void run("生成交付…", async () => {
      const items = scope === "single" && artifact && version
        ? [{ artifactId: artifact.id, versionId: version.id }]
        : scope === "selection"
          ? Object.entries(checked).map(([artifactId, selectedVersion]) => ({ artifactId, versionId: selectedVersion }))
          : undefined;
      const result = await libraryApi.createDelivery({
        title: deliveryTitle.trim(), note: deliveryNote.trim() || null, scopeType: scope,
        ...(scope === "project" ? { projectTag: deliveryProject } : { items }),
      });
      setCreated(result);
      setDeliveries((items) => [result, ...items]);
    });
  }

  function shareLink(item: LibraryDeliverySummary) {
    if (!runtime) return "";
    const url = new URL(runtime.publicShareBase);
    url.searchParams.set("token", item.token);
    return url.href;
  }

  function copyLink(item: LibraryDeliverySummary) {
    void run("复制链接…", async () => {
      await navigator.clipboard.writeText(shareLink(item));
      setNotice("链接已复制");
    });
  }

  function revoke(item: LibraryDeliverySummary) {
    if (!window.confirm("撤销后，访客无法再打开这个交付链接。继续撤销？")) return;
    void run("撤销交付…", async () => {
      const revoked = await libraryApi.revokeDelivery(item.id);
      setDeliveries((items) => items.map((existing) => existing.id === revoked.id ? revoked : existing));
      if (created?.id === revoked.id) setCreated(revoked);
      setNotice("交付链接已撤销");
    });
  }

  const selectedCount = Object.keys(checked).length;
  const canShare = scope === "project" ? Boolean(deliveryProject) : scope === "selection" ? selectedCount > 0 : Boolean(version);
  return (
    <main className="library-window">
      <header className="library-toolbar">
        <div className="library-brand"><FolderOpen size={22} weight="duotone" /><h1>资料库</h1></div>
        <label className="library-search"><MagnifyingGlass size={16} /><input type="search" aria-label="搜索资料" placeholder="搜索资料" value={filter.q ?? ""} onChange={(event) => setFilter({ ...filter, q: event.target.value })} /></label>
        <button className="library-button" onClick={() => setDialog("history")}><LinkSimple size={16} />交付记录</button>
        <button className="library-button" disabled={!!busy || Boolean(activeId && !artifact)} onClick={() => askDelivery()}>创建交付</button>
        <button className="library-button library-primary" disabled={!!busy} onClick={() => chooseFile()}><UploadSimple size={17} />上传</button>
        <input ref={fileInput} hidden aria-label="上传文件" type="file" multiple accept={acceptFiles} onChange={(event) => { upload(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
        <input ref={(node) => { folderInput.current = node; node?.setAttribute("webkitdirectory", ""); }} hidden aria-label="上传 HTML 原型文件夹" type="file" multiple onChange={(event) => { upload(Array.from(event.currentTarget.files ?? []), true); event.currentTarget.value = ""; }} />
      </header>
      {(error || busy || notice) && <div className={error ? "library-status library-error" : "library-status"} role={error ? "alert" : "status"}>{error || busy || notice}</div>}
      <div className="library-layout">
        <aside className="library-sidebar">
          <label className="library-field"><span>项目</span><select value={filter.projectTag ?? ""} onChange={(event) => setFilter({ ...filter, projectTag: event.target.value, taskId: undefined })}><option value="">全部项目</option>{projects.map((project) => <option key={project}>{project}</option>)}</select></label>
          <label className="library-field"><span>标签</span><select value={filter.tagId ?? ""} onChange={(event) => setFilter({ ...filter, tagId: event.target.value })}><option value="">全部标签</option>{tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select></label>
          <button className="library-button" onClick={() => setDialog("tags")}><Tag size={15} />管理标签</button>
          <button className="library-button" disabled={!!busy} onClick={() => { uploadVersion.current = false; folderInput.current?.click(); }}><FolderOpen size={15} />上传原型文件夹</button>
          {filter.taskId && <button className="library-button" onClick={() => setFilter({ ...filter, taskId: undefined })}>清除任务筛选</button>}
        </aside>
        <section className="library-files" aria-label="资料列表" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (!busy) upload(Array.from(event.dataTransfer.files)); }}>
          <div className="library-list-heading"><strong>资料</strong><span>{selectedCount ? `已选 ${selectedCount} 项` : `${visible.length} 项`}</span></div>
          {visible.map((file) => (
            <div className={file.id === activeId ? "library-file is-active" : "library-file"} key={file.id}>
              <input type="checkbox" aria-label={`选择 ${file.title}`} checked={Boolean(checked[file.id])} disabled={!file.currentVersionId} onChange={() => toggleSelection(file)} />
              <button type="button" aria-label={file.title} onClick={() => openArtifact(file.id)}>
                <File size={18} /><span><strong>{file.title}</strong><small>{file.currentVersion?.fileName ?? "未完成上传"}{file.currentVersionNumber > 0 ? ` · v${file.currentVersionNumber}` : ""}</small></span>
              </button>
            </div>
          ))}
          {!visible.length && <div className="library-empty"><Archive size={24} /><p>{loading ? "正在加载资料…" : "没有符合条件的资料"}</p><button className="library-button" onClick={() => chooseFile()}>上传文件</button></div>}
        </section>
        <section className="library-detail" aria-label="资料详情">
          {artifact ? (
            <>
              <header className="library-detail-header">
                <div><h2>{artifact.title}</h2>{artifact.description && <p>{artifact.description}</p>}</div>
                <button className="library-button" onClick={() => setDialog("metadata")}>编辑属性</button>
                {artifact.taskId && <button className="library-button" onClick={() => void run("打开任务…", async () => { await libraryApi.focusTaskFromLibrary(artifact.taskId!); })}>查看任务</button>}
              </header>
              <div className={versionsOpen ? "library-artifact-workspace" : "library-artifact-workspace library-preview-only"}>
                <PreviewPane
                  artifact={artifact}
                  viewingVersion={version ?? null}
                  isHistorical={Boolean(version && version.id !== artifact.currentVersionId)}
                  onBackToCurrent={() => setVersionId(undefined)}
                  onDownloadOriginal={(number) => {
                    const target = number === undefined ? version : artifact.versions.find((item) => item.versionNumber === number);
                    if (target) void run("下载原件…", async () => { await libraryApi.saveOriginal(artifact.id, target.id, target.fileName); });
                  }}
                  onRetryPreview={() => {
                    if (version) void run("重新生成预览…", async () => {
                      await libraryApi.retryPreview(artifact.id, version.id);
                      setDetail(await libraryApi.getArtifact(artifact.id));
                    });
                  }}
                  onOpenDelivery={() => { if (version) askDelivery(version.id); }}
                  onToggleVersions={() => setVersionsOpen((open) => !open)}
                  versionsOpen={versionsOpen}
                  onEditMetadata={() => setDialog("metadata")}
                  onJumpToTask={(taskId) => void run("打开任务…", async () => { await libraryApi.focusTaskFromLibrary(taskId); })}
                  onUploadNewVersion={() => chooseFile(true)}
                />
                <VersionInspector
                  open={versionsOpen}
                  artifact={artifact}
                  viewingVersionNumber={version?.versionNumber ?? 0}
                  busyAction={busy || null}
                  onClose={() => setVersionsOpen(false)}
                  onSelectVersion={(number) => setVersionId(artifact.versions.find((item) => item.versionNumber === number)?.id)}
                  onRestoreVersion={(number) => {
                    const target = artifact.versions.find((item) => item.versionNumber === number);
                    if (target) void run("恢复版本…", async () => {
                      const result = await libraryApi.restoreVersion(artifact.id, target.id);
                      setDetail(await libraryApi.getArtifact(artifact.id));
                      setVersionId(result.version.id);
                      await refresh();
                    });
                  }}
                  onDeliverVersion={(number) => {
                    const target = artifact.versions.find((item) => item.versionNumber === number);
                    if (target) askDelivery(target.id);
                  }}
                  onDownloadVersion={(number) => {
                    const target = artifact.versions.find((item) => item.versionNumber === number);
                    if (target) void run("下载原件…", async () => { await libraryApi.saveOriginal(artifact.id, target.id, target.fileName); });
                  }}
                  onUploadNewVersion={() => chooseFile(true)}
                />
              </div>
            </>
          ) : <div className="library-empty"><File size={28} /><p>{activeId ? "正在打开…" : "选择一份资料开始预览"}</p></div>}
        </section>
      </div>
      {dialog && <div className="library-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDialog(null); }}>
        <section className="library-dialog" aria-modal="true" role="dialog" aria-label="资料库操作" onKeyDown={(event) => { if (event.key === "Escape" && !busy) setDialog(null); }}>
          <header><h2>{dialog === "delivery" ? "创建交付" : dialog === "history" ? "交付记录" : dialog === "metadata" ? "编辑资料" : "管理标签"}</h2><button className="library-button" disabled={!!busy} onClick={() => setDialog(null)}>关闭</button></header>
          {dialog === "delivery" && (created ? (
            <><label className="library-field">公开交付链接<input value={shareLink(created)} readOnly /></label><button className="library-button library-primary" disabled={!runtime || !!busy} onClick={() => copyLink(created)}>复制链接</button></>
          ) : (
            <form onSubmit={(event) => { event.preventDefault(); createShare(); }}>
              <label className="library-field">交付标题<input required maxLength={120} value={deliveryTitle} onChange={(event) => setDeliveryTitle(event.target.value)} /></label>
              <label className="library-field">范围<select value={scope} onChange={(event) => setScope(event.target.value as LibraryDeliveryScopeType)}>
                <option value="single">当前资料与版本</option><option value="selection">已选资料（{selectedCount}）</option><option value="project">项目资料</option>
              </select></label>
              {scope === "project" && <label className="library-field">项目<select value={deliveryProject} onChange={(event) => setDeliveryProject(event.target.value)}><option value="">选择项目</option>{projects.map((project) => <option key={project}>{project}</option>)}</select></label>}
              {scope === "selection" && Object.entries(checked).map(([id, chosen], index) => (
                <div className="library-dialog-row library-share-item" key={id}>
                  <span>{artifacts.find((file) => file.id === id)?.title ?? "资料"}</span>
                  {versionChoices[id]?.length ? <select aria-label={"第 " + (index + 1) + " 项版本"} value={chosen} onChange={(event) => setChecked({ ...checked, [id]: event.target.value })}>
                    {versionChoices[id].filter((item) => item.uploadStatus === "ready").map((item) => <option key={item.id} value={item.id}>v{item.versionNumber}</option>)}
                  </select> : null}
                  <button className="library-button" type="button" disabled={index === 0} onClick={() => moveSelection(index, -1)}>上移</button>
                  <button className="library-button" type="button" disabled={index === selectedCount - 1} onClick={() => moveSelection(index, 1)}>下移</button>
                  <button className="library-button" type="button" onClick={() => setChecked((current) => Object.fromEntries(Object.entries(current).filter(([itemId]) => itemId !== id)))}>移出</button>
                </div>
              ))}
              <label className="library-field">说明<textarea value={deliveryNote} onChange={(event) => setDeliveryNote(event.target.value)} /></label>
              <p className="library-muted">公开链接打开时显示这一刻的资料与版本。</p>
              <button className="library-button library-primary" type="submit" disabled={!canShare || !deliveryTitle.trim() || !!busy}>生成链接</button>
            </form>
          ))}
          {dialog === "history" && <>
            {deliveries.length === 0 && <p className="library-muted">还没有交付链接。</p>}
            {deliveries.map((item) => <div className="library-dialog-row" key={item.id}><span><strong>{item.title}</strong><small>{item.items.length} 个文件 · {item.status === "active" ? "有效" : "已撤销"}</small></span>{item.status === "active" && <><button className="library-button" onClick={() => copyLink(item)} disabled={!!busy || !runtime}>复制链接</button><button className="library-button" disabled={!!busy} onClick={() => revoke(item)}>撤销</button></>}</div>)}
          </>}
          {dialog === "metadata" && artifact && <form onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            void run("保存资料…", async () => {
              const updated = await libraryApi.updateArtifact(artifact.id, {
                title: String(values.get("title")), description: String(values.get("description")) || null,
                projectTag: String(values.get("project")) || null, taskId: String(values.get("task")) || null,
                tagIds: values.getAll("tag").map(String),
              });
              setDetail(updated); setDialog(null); await refresh();
            });
          }}>
            <label className="library-field">标题<input name="title" defaultValue={artifact.title} required /></label>
            <label className="library-field">说明<textarea name="description" defaultValue={artifact.description ?? ""} /></label>
            <label className="library-field">项目<input list="library-project-options" name="project" defaultValue={artifact.projectTag ?? ""} /></label>
            <datalist id="library-project-options">{projects.map((project) => <option key={project} value={project} />)}</datalist>
            <label className="library-field">关联任务<select name="task" defaultValue={artifact.taskId ?? ""}><option value="">无</option>{snapshot?.tasks.map((task) => <option value={task.id} key={task.id}>{task.title}</option>)}</select></label>
            <fieldset className="library-tags"><legend>标签</legend>{tags.map((tag) => <label key={tag.id}><input type="checkbox" name="tag" value={tag.id} defaultChecked={artifact.tags.some((item) => item.id === tag.id)} />{tag.name}</label>)}</fieldset>
            <div className="library-dialog-actions"><button type="submit" className="library-button library-primary" disabled={!!busy}>保存</button><button type="button" className="library-button" disabled={!!busy} onClick={() => {
              if (!window.confirm("从资料库删除这份资料？")) return;
              void run("删除资料…", async () => { await libraryApi.deleteArtifact(artifact.id); openArtifact(""); setDialog(null); await refresh(); });
            }}>删除资料</button></div>
          </form>}
          {dialog === "tags" && <>
            <form className="library-dialog-row" onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const values = new FormData(form);
              void run("新建标签…", async () => { await libraryApi.createTag(String(values.get("name")).trim()); form.reset(); await refresh(); });
            }}><input name="name" aria-label="新标签名称" placeholder="标签名称" required /><button type="submit" className="library-button" disabled={!!busy}><Plus size={15} />新增标签</button></form>
            {tags.map((tag) => <form className="library-dialog-row" key={tag.id} onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              void run("重命名标签…", async () => { await libraryApi.renameTag(tag.id, String(values.get("name")).trim()); await refresh(); });
            }}><input name="name" aria-label={`标签 ${tag.name}`} defaultValue={tag.name} required /><button type="submit" className="library-button" disabled={!!busy}>保存</button><button type="button" className="library-button" disabled={!!busy} onClick={() => {
              if (!window.confirm(`删除标签「${tag.name}」？`)) return;
              void run("删除标签…", async () => { await libraryApi.deleteTag(tag.id); if (filter.tagId === tag.id) setFilter({ ...filter, tagId: undefined }); await refresh(); });
            }}>删除</button></form>)}
          </>}
        </section>
      </div>}
    </main>
  );
}
