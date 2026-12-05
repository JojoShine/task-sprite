import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Archive, CaretDown, Check, File, FolderOpen, FolderSimple, Gear, LinkSimple, MagnifyingGlass, Plus, Trash, UploadSimple, X } from "@phosphor-icons/react";
import { api, message } from "../api";
import type { Snapshot, Task } from "../types";
import { useTheme } from "../useTheme";
import { taskWorkflow } from "../workflow";
import { libraryApi } from "./api";
import { classifyFolderUpload, shouldSkipEntryName } from "./folderUpload";
import type { LibraryArtifactDetail, LibraryArtifactSummary, LibraryDeliveryScopeType, LibraryDeliverySummary, LibraryRuntimeInfo, LibraryStorageConfigResponse, LibraryTag, LibraryUploadMetadata, LibraryVersionSummary, LibraryWindowFilter, UpdateLibraryArtifactRequest } from "./types";
import { PreviewPane } from "./PreviewPane";
import { LibrarySelect } from "./LibrarySelect";
import { MarkdownEditor } from "./MarkdownEditor";
import { formatStorageBytes, StorageSettings } from "./StorageSettings";
import { VersionInspector } from "./VersionInspector";
import "./library-window.css";

const acceptFiles = ".docx,.xlsx,.pptx,.pdf,.png,.jpg,.jpeg,.gif,.webp,.bmp,.avif,.svg,.md,.markdown,.html,.htm,.zip";
type Dialog = "delivery" | "history" | "metadata" | "tags" | "storage" | "delete" | null;
const copyNotice = "链接已复制";

function getTaskStatusMeta(task: Task, snapshot?: Snapshot): { label: string; rank: number; tone: "active" | "todo" | "done" } {
  if (task.status === "completed") {
    return { label: "已完成", rank: 2, tone: "done" };
  }
  const workflowState = snapshot ? taskWorkflow(snapshot, task).state : "idle";
  if (workflowState === "working") {
    return { label: "进行中", rank: 0, tone: "active" };
  }
  if (workflowState === "waiting") {
    return { label: "等待结果", rank: 0, tone: "active" };
  }
  return { label: "待办", rank: 1, tone: "todo" };
}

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
  const [editingMarkdown, setEditingMarkdown] = useState<{ artifact: LibraryArtifactDetail; version: LibraryVersionSummary }>();
  const [storage, setStorage] = useState<LibraryStorageConfigResponse>();
  const [scope, setScope] = useState<LibraryDeliveryScopeType>("single");
  const [deliveryTitle, setDeliveryTitle] = useState("");
  const [deliveryProject, setDeliveryProject] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [created, setCreated] = useState<LibraryDeliverySummary>();
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [taskPickerOpen, setTaskPickerOpen] = useState(false);
  const [taskQuery, setTaskQuery] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const uploadMenuRef = useRef<HTMLDivElement>(null);
  const taskPickerRef = useRef<HTMLDivElement>(null);
  const taskSearchInputRef = useRef<HTMLInputElement>(null);
  const metadataProjectRef = useRef<HTMLInputElement>(null);
  const uploadVersion = useRef(false);
  const filesRequest = useRef(0);
  const storageRequest = useRef(0);
  const tasks = snapshot?.tasks ?? [];
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const artifact = detail?.id === activeId ? detail : undefined;
  const activeCurrentVersionId = artifacts.find((item) => item.id === activeId)?.currentVersionId;
  const linkedTask = artifact?.taskId ? taskById.get(artifact.taskId) : undefined;
  const activeFilterTask = filter.taskId ? taskById.get(filter.taskId) : undefined;
  const filteredTasks = useMemo(() => {
    const keyword = taskQuery.trim().toLocaleLowerCase();
    return tasks
      .filter((task) => !keyword || task.title.toLocaleLowerCase().includes(keyword) || (task.projectTag?.toLocaleLowerCase().includes(keyword) ?? false))
      .sort((a, b) => {
        const rankDiff = getTaskStatusMeta(a, snapshot).rank - getTaskStatusMeta(b, snapshot).rank;
        if (rankDiff !== 0) return rankDiff;
        const timeA = Date.parse(a.updatedAt || a.createdAt || "") || 0;
        const timeB = Date.parse(b.updatedAt || b.createdAt || "") || 0;
        if (timeA !== timeB) return timeB - timeA;
        return a.title.localeCompare(b.title, "zh-CN");
      });
  }, [tasks, taskQuery, snapshot]);
  const version = artifact?.versions.find((item) => item.id === versionId)
    ?? artifact?.currentVersion ?? undefined;
  const projects = [...new Set([
    ...artifacts.map((item) => item.projectTag),
    ...(snapshot?.tasks.map((task) => task.projectTag) ?? []),
    filter.projectTag,
  ].filter((item): item is string => Boolean(item)))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const projectOptions = projects.map((project) => ({ value: project, label: project }));
  const projectCounts = artifacts.reduce<Record<string, number>>((counts, item) => {
    if (item.projectTag) counts[item.projectTag] = (counts[item.projectTag] ?? 0) + 1;
    return counts;
  }, {});
  const query = filter.q?.trim().toLocaleLowerCase();
  const visible = artifacts.filter((item) =>
    (!filter.taskId || item.taskId === filter.taskId)
    && (!filter.projectTag || filter.taskId || item.projectTag === filter.projectTag)
    && (!filter.tagId || item.tags.some((tag) => tag.id === filter.tagId))
    && (!query || [item.title, item.description, item.currentVersion?.fileName].some((value) => value?.toLocaleLowerCase().includes(query))),
  );

  const refresh = useCallback(async () => {
    const request = ++filesRequest.current;
    const [files, labels, shares] = await Promise.all([
      libraryApi.listArtifacts(), libraryApi.listTags(), libraryApi.listDeliveries(),
    ]);
    if (request !== filesRequest.current) return;
    setArtifacts(files);
    setTags(labels);
    setDeliveries(shares);
  }, []);

  const refreshStorage = useCallback(async () => {
    const request = ++storageRequest.current;
    try {
      const value = await libraryApi.getStorageConfig();
      if (request === storageRequest.current) setStorage(value);
    } catch {
      if (request === storageRequest.current) setStorage(undefined);
    }
  }, []);

  const updateStorage = useCallback((value: LibraryStorageConfigResponse) => {
    storageRequest.current += 1;
    setStorage(value);
  }, []);

  useEffect(() => {
    let active = true;
    const off: (() => void)[] = [];
    const keep = (unlisten: () => void) => { if (active) off.push(unlisten); else unlisten(); };
    const refreshFiles = () => {
      void refresh().catch((reason) => { if (active) setError(message(reason)); });
    };
    window.addEventListener("focus", refreshFiles);
    void listen<Snapshot>("snapshot", ({ payload }) => setSnapshot(payload)).then(keep).catch(() => {});
    void listen<LibraryWindowFilter | null>("library-context", ({ payload }) => {
      setFilter(payload ?? {});
      setActiveId(payload?.artifactId ?? undefined);
      setVersionId(undefined);
      setChecked({});
      setDialog(null);
      void refreshStorage();
      refreshFiles();
    }).then(keep).catch(() => {});
    void api.snapshot().then((value) => { if (active) setSnapshot(value); }).catch(() => {});
    void libraryApi.getRuntimeInfo().then((value) => { if (active) setRuntime(value); }).catch(() => {});
    void refreshStorage();
    void refresh().catch((reason) => { if (active) setError(message(reason)); }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      filesRequest.current += 1;
      storageRequest.current += 1;
      window.removeEventListener("focus", refreshFiles);
      off.forEach((unlisten) => unlisten());
    };
  }, [refresh, refreshStorage]);

  useEffect(() => {
    if (!activeId) return;
    let active = true;
    void libraryApi.getArtifact(activeId).then((file) => {
      if (active) setDetail(file);
    }).catch((reason) => { if (active) setError(message(reason)); });
    return () => { active = false; };
  }, [activeId, activeCurrentVersionId]);

  useEffect(() => {
    if (!uploadMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (uploadMenuRef.current && !uploadMenuRef.current.contains(event.target as Node)) {
        setUploadMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setUploadMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [uploadMenuOpen]);

  useEffect(() => {
    setTaskPickerOpen(false);
    setTaskQuery("");
  }, [activeId]);

  useEffect(() => {
    if (!taskPickerOpen) return;
    taskSearchInputRef.current?.focus();
    const onPointerDown = (event: MouseEvent) => {
      if (taskPickerRef.current && !taskPickerRef.current.contains(event.target as Node)) {
        setTaskPickerOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setTaskPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [taskPickerOpen]);

  useEffect(() => {
    if (notice !== copyNotice) return;
    const timer = window.setTimeout(() => setNotice(""), 2000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    setNotice("");
    try { await work(); } catch (reason) { setError(message(reason)); }
    finally { setBusy(""); }
  }

  function linkArtifactToTask(target: LibraryArtifactDetail, task: Task) {
    setTaskPickerOpen(false);
    setTaskQuery("");
    const patch: UpdateLibraryArtifactRequest = {
      taskId: task.id,
      ...(!target.projectTag && task.projectTag ? { projectTag: task.projectTag } : {}),
    };
    void run("关联任务…", async () => {
      const updated = await libraryApi.updateArtifact(target.id, patch);
      setDetail(updated);
      await refresh();
      setNotice(`已关联任务「${task.title}」`);
    });
  }

  function unlinkArtifactTask(target: LibraryArtifactDetail) {
    setTaskPickerOpen(false);
    setTaskQuery("");
    void run("取消关联…", async () => {
      const updated = await libraryApi.updateArtifact(target.id, { taskId: null });
      setDetail(updated);
      await refresh();
      setNotice("已取消关联任务");
    });
  }

  function openArtifact(id: string) {
    setActiveId(id);
    setVersionId(undefined);
  }

  function chooseFile(asVersion = false) {
    setUploadMenuOpen(false);
    uploadVersion.current = asVersion;
    fileInput.current?.click();
  }

  function chooseFolder() {
    setUploadMenuOpen(false);
    uploadVersion.current = false;
    folderInput.current?.click();
  }

  async function uploadSingleFileBatch(files: File[], fields: LibraryUploadMetadata) {
    let lastResult;
    let succeeded = 0;
    let failed = 0;
    let lastFailure = "";

    for (const file of files) {
      try {
        lastResult = /\.zip$/i.test(file.name)
          ? await libraryApi.uploadHtmlBundle({ zipFile: file }, fields)
          : await libraryApi.uploadSingleFile(file, fields);
        succeeded += 1;
      } catch (reason) {
        failed += 1;
        const failure = message(reason);
        if (!lastFailure.includes("「存储设置」") || failure.includes("「存储设置」")) lastFailure = failure;
      }
    }

    if (lastResult) {
      void refreshStorage();
      const updated = await libraryApi.getArtifact(lastResult.artifact.id);
      setActiveId(updated.id);
      setDetail(updated);
      setVersionId(lastResult.version.id);
    }
    if (succeeded > 0) {
      await refresh();
    }

    if (failed === 0) {
      setNotice(succeeded > 1 ? `已上传 ${succeeded} 个文件` : "已上传");
    } else if (succeeded > 0) {
      setError(`已上传 ${succeeded} 个文件，${failed} 个文件上传失败${lastFailure ? `（${lastFailure}）` : ""}`);
    } else {
      setError(failed > 1
        ? `上传失败（${failed} 个文件未成功${lastFailure ? `：${lastFailure}` : ""}）`
        : (lastFailure || "上传失败"));
    }
  }

  function upload(files: File[], folder = false) {
    const target = uploadVersion.current ? artifact : undefined;
    uploadVersion.current = false;
    const treatAsFolder = folder || (files.length > 0 && files.every((file) => Boolean(file.webkitRelativePath && file.webkitRelativePath.includes("/"))));
    if (!files.length) {
      if (folder) {
        setNotice("");
        setError("文件夹中没有可上传的文件");
      }
      return;
    }
    const resolvedProjectTag = filter.projectTag || (filter.taskId ? taskById.get(filter.taskId)?.projectTag ?? undefined : undefined);
    const fields: LibraryUploadMetadata = target
      ? { artifactId: target.id }
      : {
          ...(filter.taskId ? { taskId: filter.taskId } : {}),
          ...(resolvedProjectTag ? { projectTag: resolvedProjectTag } : {}),
          ...(filter.tagId ? { tagIds: [filter.tagId] } : {}),
        };

    if (treatAsFolder) {
      const plan = classifyFolderUpload(files);
      if (plan.kind === "empty") {
        setNotice("");
        setError("文件夹中没有可上传的文件");
        return;
      }
      void run("上传中…", async () => {
        if (plan.kind === "html_files") {
          const bundleFields: LibraryUploadMetadata = target
            ? fields
            : { ...fields, ...(plan.bundleName ? { title: plan.bundleName } : {}) };
          const result = await libraryApi.uploadHtmlBundle(
            { files: plan.assets, htmlEntryPath: plan.entryPath, bundleName: plan.bundleName },
            bundleFields,
          );
          void refreshStorage();
          const updated = await libraryApi.getArtifact(result.artifact.id);
          setActiveId(updated.id);
          setDetail(updated);
          setVersionId(result.version.id);
          await refresh();
          setNotice("已上传 HTML 原型");
          return;
        }
        await uploadSingleFileBatch(plan.files.map((item) => item.file), fields);
      });
      return;
    }

    const targets = target
      ? files.slice(0, 1)
      : files.filter((file) => !shouldSkipEntryName(file.name));
    if (!targets.length) {
      setNotice("");
      setError("没有可上传的文件");
      return;
    }
    void run("上传中…", async () => {
      await uploadSingleFileBatch(targets, fields);
    });
  }

  async function handleDrop(dataTransfer: DataTransfer) {
    const items = Array.from(dataTransfer.items ?? []);
    const entries = items
      .map((item) => (typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null))
      .filter((entry): entry is FileSystemEntry => entry !== null);

    if (entries.some((entry) => entry.isDirectory)) {
      const collected: File[] = [];
      const readFileEntry = (entry: FileSystemEntry, prefix: string): Promise<void> =>
        new Promise((resolve) => {
          if (shouldSkipEntryName(entry.name)) {
            resolve();
            return;
          }
          if (entry.isFile) {
            (entry as FileSystemFileEntry).file((file) => {
              const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
              Object.defineProperty(file, "webkitRelativePath", { value: relPath, configurable: true });
              collected.push(file);
              resolve();
            }, () => resolve());
            return;
          }
          if (entry.isDirectory) {
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
            const readBatch = () => {
              reader.readEntries(async (batch) => {
                if (!batch.length) {
                  resolve();
                  return;
                }
                for (const child of batch) {
                  await readFileEntry(child, nextPrefix);
                }
                readBatch();
              }, () => resolve());
            };
            readBatch();
            return;
          }
          resolve();
        });

      const isSingleDir = entries.length === 1 && entries[0].isDirectory;
      for (const entry of entries) {
        await readFileEntry(entry, "");
      }
      upload(collected, isSingleDir);
      return;
    }

    upload(Array.from(dataTransfer.files));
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
      setNotice(copyNotice);
    });
  }

  function deleteArtifact(target: LibraryArtifactDetail) {
    void run("删除资料…", async () => {
      await libraryApi.deleteArtifact(target.id);
      setArtifacts((files) => files.filter((file) => file.id !== target.id));
      setChecked((selection) => {
        const remaining = { ...selection };
        delete remaining[target.id];
        return remaining;
      });
      openArtifact("");
      setDialog(null);
      void refreshStorage();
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
  const bannerError = dialog === "delete" ? "" : error;
  const canShare = scope === "project" ? Boolean(deliveryProject) : scope === "selection" ? selectedCount > 0 : Boolean(version);
  return (
    <main className="library-window">
      <header className="library-toolbar">
        <div className="library-brand"><FolderOpen size={22} weight="duotone" /><h1>资料库</h1></div>
        <div className="library-search">
          <MagnifyingGlass className="library-search-icon" size={14} aria-hidden="true" />
          <input
            ref={searchInput}
            type="search"
            aria-label="搜索资料"
            placeholder="搜索资料"
            value={filter.q ?? ""}
            onChange={(event) => setFilter({ ...filter, q: event.target.value })}
          />
          {filter.q && (
            <button
              type="button"
              className="library-search-clear"
              aria-label="清除搜索"
              onClick={() => {
                setFilter({ ...filter, q: "" });
                searchInput.current?.focus();
              }}
            >
              <X size={11} weight="bold" aria-hidden="true" />
            </button>
          )}
        </div>
        <button className="library-button" onClick={() => setDialog("history")}><LinkSimple size={16} />交付记录</button>
        <button className="library-button" disabled={!!busy || Boolean(activeId && !artifact)} onClick={() => askDelivery()}>创建交付</button>
        <div className="library-upload-menu-wrap" ref={uploadMenuRef}>
          <button
            type="button"
            className="library-button library-primary library-upload-trigger"
            disabled={!!busy}
            aria-haspopup="menu"
            aria-expanded={uploadMenuOpen}
            onClick={() => setUploadMenuOpen((open) => !open)}
          >
            <UploadSimple size={16} aria-hidden="true" />
            <span>上传</span>
            <CaretDown size={12} weight="bold" className={uploadMenuOpen ? "library-upload-caret is-open" : "library-upload-caret"} aria-hidden="true" />
          </button>
          {uploadMenuOpen && (
            <div className="library-upload-menu" role="menu" aria-label="上传方式">
              <button
                type="button"
                role="menuitem"
                className="library-upload-menu-item"
                onClick={() => chooseFile(false)}
              >
                <File size={15} aria-hidden="true" />
                <span>上传文件</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="library-upload-menu-item"
                onClick={() => chooseFolder()}
              >
                <FolderOpen size={15} aria-hidden="true" />
                <span>上传文件夹</span>
              </button>
            </div>
          )}
        </div>
        <input ref={fileInput} hidden aria-label="上传文件" type="file" multiple accept={acceptFiles} onChange={(event) => { upload(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ""; }} />
        <input ref={(node) => { folderInput.current = node; node?.setAttribute("webkitdirectory", ""); }} hidden aria-label="上传文件夹" type="file" multiple onChange={(event) => { upload(Array.from(event.currentTarget.files ?? []), true); event.currentTarget.value = ""; }} />
      </header>
      {(bannerError || busy || notice) && <div className={bannerError ? "library-status library-error" : "library-status"} role={bannerError ? "alert" : "status"}>
        {bannerError || busy || notice}
        {error.includes("「存储设置」") && <button type="button" className="library-button library-storage-shortcut" onClick={() => setDialog("storage")}>打开存储设置</button>}
      </div>}
      <div className="library-layout">
        <aside className="library-sidebar">
          <div className="library-sidebar-group" role="region" aria-label="项目筛选">
            <div className="library-sidebar-heading">
              <span>项目</span>
            </div>
            <ul className="library-nav-list">
              <li>
                <button
                  type="button"
                  className={!filter.projectTag ? "library-nav-item is-active" : "library-nav-item"}
                  aria-pressed={!filter.projectTag}
                  onClick={() => setFilter({ ...filter, projectTag: undefined, taskId: undefined })}
                >
                  <Archive size={14} className="library-nav-icon" aria-hidden="true" />
                  <span className="library-nav-label">全部项目</span>
                  <span className="library-nav-count">{artifacts.length}</span>
                </button>
              </li>
              {projects.map((project) => {
                const active = filter.projectTag === project;
                return (
                  <li key={project}>
                    <button
                      type="button"
                      className={active ? "library-nav-item is-active" : "library-nav-item"}
                      aria-pressed={active}
                      title={project}
                      onClick={() => setFilter({ ...filter, projectTag: project, taskId: undefined })}
                    >
                      <FolderSimple size={14} className="library-nav-icon" aria-hidden="true" />
                      <span className="library-nav-label">{project}</span>
                      <span className="library-nav-count">{projectCounts[project] ?? 0}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="library-sidebar-group" role="region" aria-label="标签筛选">
            <div className="library-sidebar-heading">
              <span>标签</span>
              <button
                type="button"
                className="library-sidebar-action"
                aria-label="管理标签"
                onClick={() => setDialog("tags")}
              >
                管理
              </button>
            </div>
            <div className="library-chip-list">
              <button
                type="button"
                className={!filter.tagId ? "library-chip is-active" : "library-chip"}
                aria-pressed={!filter.tagId}
                onClick={() => setFilter({ ...filter, tagId: undefined })}
              >
                全部标签
              </button>
              {tags.map((tag) => {
                const active = filter.tagId === tag.id;
                return (
                  <button
                    type="button"
                    key={tag.id}
                    className={active ? "library-chip is-active" : "library-chip"}
                    aria-pressed={active}
                    title={tag.name}
                    onClick={() => setFilter({ ...filter, tagId: active ? undefined : tag.id })}
                  >
                    {tag.name}
                  </button>
                );
              })}
            </div>
            {tags.length === 0 && <p className="library-sidebar-hint">暂无标签 · 点管理添加</p>}
          </div>
          <div className="library-sidebar-footer">
            {filter.taskId && (
              <button type="button" className="library-button" onClick={() => setFilter({ ...filter, taskId: undefined })}>清除任务筛选</button>
            )}
            {storage && <div className="library-storage-usage" aria-label="存储用量">
              {storage.mode === "default" ? <>
                <strong>默认云空间</strong>
                <progress aria-label="默认云空间用量" max={storage.defaultQuota.maxTotalBytes} value={storage.defaultQuota.usedBytes} />
                <span>{formatStorageBytes(storage.defaultQuota.usedBytes)} / {formatStorageBytes(storage.defaultQuota.maxTotalBytes)}</span>
              </> : <>
                <strong>自定义阿里云 OSS</strong>
                <span>已用 {formatStorageBytes(storage.customUsageBytes)}</span>
              </>}
            </div>}
            <button type="button" className="library-button" aria-haspopup="dialog" disabled={!!busy} onClick={() => setDialog("storage")}><Gear size={15} aria-hidden="true" />存储设置</button>
          </div>
        </aside>
        <section className="library-files" aria-label="资料列表" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (!busy) void handleDrop(event.dataTransfer); }}>
          <div className="library-list-heading"><strong>资料</strong><span>{selectedCount ? `已选 ${selectedCount} 项` : `${visible.length} 项`}</span></div>
          {filter.taskId && (
            <div className="library-task-filter-bar" role="status">
              <div className="library-task-filter-info">
                <LinkSimple size={13} aria-hidden="true" />
                <span className="library-task-filter-text" title={activeFilterTask ? `当前任务：${activeFilterTask.title}` : "当前任务资料"}>
                  {activeFilterTask ? activeFilterTask.title : "当前任务资料"}
                </span>
              </div>
              <button
                type="button"
                className="library-task-filter-clear"
                onClick={() => setFilter({ ...filter, taskId: undefined, projectTag: undefined })}
              >
                显示全部
              </button>
            </div>
          )}
          {visible.map((file) => {
            const fileTask = file.taskId ? taskById.get(file.taskId) : undefined;
            return (
              <div className={file.id === activeId ? "library-file is-active" : "library-file"} key={file.id}>
                <input type="checkbox" aria-label={`选择 ${file.title}`} checked={Boolean(checked[file.id])} disabled={!file.currentVersionId} onChange={() => toggleSelection(file)} />
                <button type="button" aria-label={file.title} onClick={() => openArtifact(file.id)}>
                  <File size={18} />
                  <span className="library-file-meta">
                    <strong>{file.title}</strong>
                    <small>{file.currentVersion?.fileName ?? "未完成上传"}{file.currentVersionNumber > 0 ? ` · v${file.currentVersionNumber}` : ""}</small>
                    {file.taskId && (
                      <span className="library-file-task-badge" title={fileTask ? `关联任务：${fileTask.title}` : "已关联任务"}>
                        <LinkSimple size={11} aria-hidden="true" />
                        <span>{fileTask ? fileTask.title : "已关联任务"}</span>
                      </span>
                    )}
                  </span>
                </button>
              </div>
            );
          })}
          {!visible.length && (
            <div className="library-empty">
              <Archive size={24} />
              <p>{loading ? "正在加载资料…" : "没有符合条件的资料"}</p>
              <div className="library-empty-actions">
                <button type="button" className="library-button" disabled={!!busy} onClick={() => chooseFile()}>
                  <File size={15} aria-hidden="true" />
                  上传文件
                </button>
                <button type="button" className="library-button" disabled={!!busy} onClick={() => chooseFolder()}>
                  <FolderOpen size={15} aria-hidden="true" />
                  上传文件夹
                </button>
              </div>
            </div>
          )}
        </section>
        <section className="library-detail" aria-label="资料详情">
          {artifact ? (
            <>
              <header className="library-detail-header">
                <div className="library-detail-title-group">
                  <h2>{artifact.title}</h2>
                  {artifact.description && <p>{artifact.description}</p>}
                  <div className="library-detail-meta">
                    {artifact.projectTag && (
                      <span className="library-meta-project" title={`项目：${artifact.projectTag}`}>
                        <FolderSimple size={12} aria-hidden="true" />
                        <span>{artifact.projectTag}</span>
                      </span>
                    )}
                    <div className="library-task-link-wrap" ref={taskPickerRef}>
                      {artifact.taskId ? (
                        <div className="library-task-capsule" role="group" aria-label="关联任务">
                          <button
                            type="button"
                            className="library-task-capsule-jump"
                            disabled={!!busy}
                            title={linkedTask ? `跳转到任务：${linkedTask.title}` : "查看已关联任务"}
                            onClick={() => void run("打开任务…", async () => { await libraryApi.focusTaskFromLibrary(artifact.taskId!); })}
                          >
                            <LinkSimple size={12} aria-hidden="true" />
                            <span>{linkedTask ? linkedTask.title : "已关联任务"}</span>
                          </button>
                          <span className="library-task-capsule-divider" aria-hidden="true" />
                          <button
                            type="button"
                            className="library-task-capsule-action"
                            disabled={!!busy}
                            aria-haspopup="dialog"
                            aria-expanded={taskPickerOpen}
                            onClick={() => { setTaskQuery(""); setTaskPickerOpen((open) => !open); }}
                          >
                            更换
                          </button>
                          <button
                            type="button"
                            className="library-task-capsule-action"
                            disabled={!!busy}
                            aria-label="取消关联"
                            title="取消关联任务"
                            onClick={() => unlinkArtifactTask(artifact)}
                          >
                            取消关联
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="library-task-link-trigger"
                          disabled={!!busy}
                          aria-haspopup="dialog"
                          aria-expanded={taskPickerOpen}
                          onClick={() => { setTaskQuery(""); setTaskPickerOpen((open) => !open); }}
                        >
                          <LinkSimple size={13} aria-hidden="true" />
                          <span>关联任务</span>
                        </button>
                      )}
                      {taskPickerOpen && (
                        <div className="library-task-picker" role="dialog" aria-label="选择关联任务">
                          <div className="library-task-picker-search">
                            <MagnifyingGlass size={13} className="library-search-icon" aria-hidden="true" />
                            <input
                              ref={taskSearchInputRef}
                              type="search"
                              aria-label="搜索任务"
                              placeholder="搜索任务标题或项目…"
                              value={taskQuery}
                              onChange={(event) => setTaskQuery(event.target.value)}
                            />
                            {taskQuery && (
                              <button
                                type="button"
                                className="library-search-clear"
                                aria-label="清除任务搜索"
                                onClick={() => {
                                  setTaskQuery("");
                                  taskSearchInputRef.current?.focus();
                                }}
                              >
                                <X size={10} weight="bold" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <div className="library-task-picker-list" role="listbox" aria-label="任务列表">
                            {filteredTasks.length === 0 ? (
                              <p className="library-task-picker-empty">{tasks.length === 0 ? "暂无可关联的任务" : "没有匹配的任务"}</p>
                            ) : filteredTasks.map((task) => {
                              const status = getTaskStatusMeta(task, snapshot);
                              const selected = artifact.taskId === task.id;
                              return (
                                <button
                                  key={task.id}
                                  type="button"
                                  role="option"
                                  aria-selected={selected}
                                  className={selected ? "library-task-option is-selected" : "library-task-option"}
                                  disabled={!!busy}
                                  onClick={() => linkArtifactToTask(artifact, task)}
                                >
                                  <span className="library-task-option-main">
                                    <span className="library-task-option-title">{task.title}</span>
                                    <span className="library-task-option-meta">
                                      <span className={`library-task-status is-${status.tone}`}>{status.label}</span>
                                      {task.projectTag && <span className="library-task-project">{task.projectTag}</span>}
                                    </span>
                                  </span>
                                  {selected && <Check size={14} weight="bold" className="library-task-option-check" aria-hidden="true" />}
                                </button>
                              );
                            })}
                          </div>
                          {artifact.taskId && (
                            <div className="library-task-picker-footer">
                              <button
                                type="button"
                                className="library-task-picker-unlink"
                                disabled={!!busy}
                                onClick={() => unlinkArtifactTask(artifact)}
                              >
                                取消关联当前任务
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <div className="library-detail-actions">
                  {version?.kind === "markdown" && version.uploadStatus === "ready" && version.id === artifact.currentVersionId && (
                    <button type="button" className="library-button" disabled={!!busy}
                      onClick={() => setEditingMarkdown({ artifact, version })}>编辑正文</button>
                  )}
                  <button type="button" className="library-button" onClick={() => setDialog("metadata")}>编辑属性</button>
                  <button type="button" className="library-button library-danger" disabled={!!busy} onClick={() => {
                    setError("");
                    setDialog("delete");
                  }}><Trash size={15} aria-hidden="true" />删除资料</button>
                </div>
              </header>
              <div className={versionsOpen ? "library-artifact-workspace" : "library-artifact-workspace library-preview-only"}>
                <PreviewPane
                  artifact={artifact}
                  viewingVersion={version ?? null}
                  isHistorical={Boolean(version && version.id !== artifact.currentVersionId)}
                  onBackToCurrent={() => setVersionId(undefined)}
                  onDownloadOriginal={() => {
                    if (version) void run("下载原件…", async () => { await libraryApi.saveOriginal(artifact.id, version.id, version.fileName); });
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
                      void refreshStorage();
                      setDetail(await libraryApi.getArtifact(artifact.id));
                      setVersionId(result.version.id);
                      await refresh();
                    });
                  }}
                  onUploadNewVersion={() => chooseFile(true)}
                />
              </div>
            </>
          ) : <div className="library-empty"><File size={28} /><p>{activeId ? "正在打开…" : "选择一份资料开始预览"}</p></div>}
        </section>
      </div>
      {editingMarkdown && (
        <MarkdownEditor
          {...editingMarkdown}
          onClose={() => setEditingMarkdown(undefined)}
          onSaved={(result, latest) => {
            setEditingMarkdown(undefined);
            openArtifact(result.artifact.id);
            setDetail({
              ...result.artifact,
              versions: [result.version, ...latest.versions],
            });
            setArtifacts((files) => files.map((file) => file.id === result.artifact.id ? result.artifact : file));
            setNotice(`已保存为 v${result.version.versionNumber}`);
            void refreshStorage();
            void refresh().catch((reason) => setError(message(reason)));
          }}
        />
      )}
      {dialog === "storage" && <StorageSettings onClose={() => setDialog(null)} onConfig={updateStorage} />}
      {dialog && dialog !== "storage" && <div className="library-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDialog(null); }}>
        <section className="library-dialog" aria-modal="true" role="dialog" aria-label={dialog === "delete" ? "删除资料" : "资料库操作"} aria-describedby={dialog === "delete" ? "library-delete-detail" : undefined} onKeyDown={(event) => { if (event.key === "Escape" && !busy) setDialog(null); }}>
          <header><h2>{dialog === "delivery" ? "创建交付" : dialog === "history" ? "交付记录" : dialog === "metadata" ? "编辑资料" : dialog === "delete" ? "删除资料" : "管理标签"}</h2><button className="library-button" disabled={!!busy} onClick={() => setDialog(null)}>关闭</button></header>
          {dialog === "delivery" && (created ? (
            <><label className="library-field">公开交付链接<input value={shareLink(created)} readOnly /></label><button className="library-button library-primary" disabled={!runtime || !!busy} onClick={() => copyLink(created)}>复制链接</button></>
          ) : (
            <form onSubmit={(event) => { event.preventDefault(); createShare(); }}>
              <label className="library-field">交付标题<input required maxLength={120} value={deliveryTitle} onChange={(event) => setDeliveryTitle(event.target.value)} /></label>
              <div className="library-field">
                <span>范围</span>
                <LibrarySelect label="范围" value={scope} onChange={(next) => setScope(next as LibraryDeliveryScopeType)} options={[
                  { value: "single", label: "当前资料与版本" },
                  { value: "selection", label: `已选资料（${selectedCount}）` },
                  { value: "project", label: "项目资料" },
                ]} />
              </div>
              {scope === "project" && <div className="library-field">
                <span>项目</span>
                <LibrarySelect label="交付项目" value={deliveryProject} onChange={setDeliveryProject}
                  options={[{ value: "", label: "选择项目" }, ...projectOptions]} />
              </div>}
              {scope === "selection" && Object.entries(checked).map(([id, chosen], index) => (
                <div className="library-dialog-row library-share-item" key={id}>
                  <span>{artifacts.find((file) => file.id === id)?.title ?? "资料"}</span>
                  {versionChoices[id]?.length ? <LibrarySelect label={`第 ${index + 1} 项版本`} value={chosen}
                    onChange={(next) => setChecked({ ...checked, [id]: next })}
                    options={versionChoices[id].filter((item) => item.uploadStatus === "ready")
                      .map((item) => ({ value: item.id, label: `v${item.versionNumber}` }))} /> : null}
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
          {dialog === "delete" && artifact && <>
            <p id="library-delete-detail">从资料库中删除「{artifact.title}」？已创建的交付链接仍可访问，可在交付记录中撤销。</p>
            {error && <p className="library-error library-delete-error" role="alert">{error}</p>}
            <div className="library-dialog-actions">
              <button type="button" className="library-button" autoFocus disabled={!!busy} onClick={() => setDialog(null)}>取消</button>
              <button type="button" className="library-button library-danger" disabled={!!busy} onClick={() => deleteArtifact(artifact)}>确认删除</button>
            </div>
          </>}
          {dialog === "metadata" && artifact && <form onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const selectedTaskId = String(values.get("task")) || null;
            const rawProject = String(values.get("project")).trim() || null;
            const inferredProject = !rawProject && selectedTaskId
              ? (taskById.get(selectedTaskId)?.projectTag ?? null)
              : rawProject;
            void run("保存资料…", async () => {
              const updated = await libraryApi.updateArtifact(artifact.id, {
                title: String(values.get("title")), description: String(values.get("description")) || null,
                projectTag: inferredProject, taskId: selectedTaskId,
                tagIds: values.getAll("tag").map(String),
              });
              setDetail(updated); setDialog(null); await refresh();
            });
          }}>
            <label className="library-field">标题<input name="title" defaultValue={artifact.title} required /></label>
            <label className="library-field">说明<textarea name="description" defaultValue={artifact.description ?? ""} /></label>
            <div className="library-field">
              <label htmlFor="library-edit-project">项目</label>
              <div className="library-edit-project">
                <input id="library-edit-project" name="project" ref={metadataProjectRef} defaultValue={artifact.projectTag ?? ""} />
                {projectOptions.length > 0 && <LibrarySelect label="选择已有项目" value=""
                  options={[{ value: "", label: "选择已有项目" }, ...projectOptions]}
                  onChange={(project) => { if (metadataProjectRef.current) metadataProjectRef.current.value = project; }} />}
              </div>
            </div>
            <div className="library-field">
              <span>关联任务</span>
              <LibrarySelect label="关联任务" name="task" defaultValue={artifact.taskId ?? ""}
                options={[{ value: "", label: "无" }, ...tasks.map((task) => ({ value: task.id, label: task.title }))]} />
            </div>
            <fieldset className="library-tags"><legend>标签</legend>{tags.map((tag) => <label key={tag.id}><input type="checkbox" name="tag" value={tag.id} defaultChecked={artifact.tags.some((item) => item.id === tag.id)} />{tag.name}</label>)}</fieldset>
            <div className="library-dialog-actions"><button type="submit" className="library-button library-primary" disabled={!!busy}>保存</button></div>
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
