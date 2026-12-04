import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { FolderOpen, FolderSimple, X } from "@phosphor-icons/react";
import { message } from "../api";
import { base64ToFile, libraryApi } from "../library/api";
import { classifyFolderUpload, shouldSkipEntryName } from "../library/folderUpload";
import type {
  CompleteLibraryUploadResponse,
  DroppedLocalEntry,
  LibraryArtifactSummary,
  LibraryWindowFilter,
} from "../library/types";

type LibraryEntryVisualState = "idle" | "dragOver" | "uploading" | "delivered" | "duplicate" | "error";

interface LibraryEntryBubble {
  kind: "delivered" | "duplicate" | "error";
  text: string;
  actionLabel?: string;
  filter?: LibraryWindowFilter;
  duplicateNames?: string[];
  autoHideMs?: number;
}

type ArtifactWithLegacyFilename = LibraryArtifactSummary & {
  originalFilename?: string | null;
};

const DELIVERED_HIDE_MS = 5000;
const DUPLICATE_HIDE_MS = 8000;

function matchesArtifactName(item: ArtifactWithLegacyFilename, targetName: string): boolean {
  const normalized = targetName.trim().toLowerCase();
  if (!normalized) return false;
  const candidates = [item.title, item.currentVersion?.fileName, item.originalFilename];
  return candidates.some((value) => typeof value === "string" && value.trim().toLowerCase() === normalized);
}

async function checkDuplicateName(name: string): Promise<boolean> {
  const trimmed = name.trim();
  if (!trimmed) return false;
  try {
    const existing = await libraryApi.listArtifacts({ q: trimmed });
    return existing.some((item) => matchesArtifactName(item as ArtifactWithLegacyFilename, trimmed));
  } catch {
    // 查重失败不阻断上传，静默降级为直接新建
    return false;
  }
}

async function uploadDroppedEntry(entry: DroppedLocalEntry): Promise<CompleteLibraryUploadResponse> {
  if (entry.mode === "html_files") {
    const files = entry.files.map((item) => {
      const leafName = item.relativePath.split("/").pop() || item.relativePath;
      return {
        path: item.relativePath,
        file: base64ToFile(item.base64Data, leafName, item.mimeType),
        mimeType: item.mimeType,
      };
    });
    return libraryApi.uploadHtmlBundle(
      {
        files,
        htmlEntryPath: entry.entryPath ?? undefined,
        bundleName: entry.name,
      },
      { title: entry.name },
    );
  }

  const first = entry.files[0];
  if (!first) {
    throw new Error(`未找到可上传的文件内容：${entry.name}`);
  }
  const file = base64ToFile(first.base64Data, entry.name || first.relativePath, first.mimeType);
  if (entry.mode === "html_zip") {
    return libraryApi.uploadHtmlBundle(
      {
        zipFile: file,
        htmlEntryPath: entry.entryPath ?? undefined,
      },
      { title: entry.name },
    );
  }

  return libraryApi.uploadSingleFile(file, { title: entry.name });
}

interface Html5UploadTask {
  name: string;
  run: () => Promise<CompleteLibraryUploadResponse>;
}

function buildHtml5UploadTasks(fileList: File[]): Html5UploadTask[] {
  const withRelative = fileList.filter((file) => Boolean(file.webkitRelativePath && file.webkitRelativePath.includes("/")));
  if (withRelative.length > 0 && withRelative.length === fileList.length) {
    const plan = classifyFolderUpload(withRelative);
    if (plan.kind === "empty") {
      throw new Error("文件夹中没有可上传的文件");
    }
    if (plan.kind === "html_files") {
      const rootName = plan.bundleName || "HTML 原型";
      return [
        {
          name: rootName,
          run: () =>
            libraryApi.uploadHtmlBundle(
              { files: plan.assets, htmlEntryPath: plan.entryPath, bundleName: rootName },
              { title: rootName },
            ),
        },
      ];
    }
    return plan.files.map(({ file }) => ({
      name: file.name,
      run: () =>
        /\.zip$/i.test(file.name)
          ? libraryApi.uploadHtmlBundle({ zipFile: file }, { title: file.name })
          : libraryApi.uploadSingleFile(file, { title: file.name }),
    }));
  }

  return fileList
    .filter((file) => !shouldSkipEntryName(file.name))
    .map((file) => ({
      name: file.name,
      run: () =>
        /\.zip$/i.test(file.name)
          ? libraryApi.uploadHtmlBundle({ zipFile: file }, { title: file.name })
          : libraryApi.uploadSingleFile(file, { title: file.name }),
    }));
}

function formatErrorMessage(error: unknown): string {
  const raw = message(error).trim();
  return raw || "上传失败，请稍后重试";
}

export function PetMailbox() {
  const [visualState, setVisualState] = useState<LibraryEntryVisualState>("idle");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [bubble, setBubble] = useState<LibraryEntryBubble | null>(null);
  const [bubbleHovered, setBubbleHovered] = useState(false);

  const uploadingRef = useRef(false);
  const dragDepthRef = useRef(0);
  const mountedRef = useRef(true);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remainingMsRef = useRef<number>(0);
  const timerStartedAtRef = useRef<number>(0);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const dismissBubble = useCallback(() => {
    clearHideTimer();
    remainingMsRef.current = 0;
    setBubble(null);
    setBubbleHovered(false);
    setVisualState((current) => (current === "uploading" || current === "dragOver" ? current : "idle"));
  }, [clearHideTimer]);

  const showBubble = useCallback(
    (next: LibraryEntryBubble) => {
      clearHideTimer();
      setBubbleHovered(false);
      remainingMsRef.current = next.autoHideMs ?? 0;
      setBubble(next);
      setVisualState(next.kind);
    },
    [clearHideTimer],
  );

  // Auto-hide countdown with pause-on-hover support
  useEffect(() => {
    clearHideTimer();
    if (!bubble || !bubble.autoHideMs) return;
    if (bubbleHovered) {
      if (timerStartedAtRef.current > 0) {
        const elapsed = Date.now() - timerStartedAtRef.current;
        remainingMsRef.current = Math.max(200, remainingMsRef.current - elapsed);
        timerStartedAtRef.current = 0;
      }
      return;
    }
    const waitMs = remainingMsRef.current > 0 ? remainingMsRef.current : bubble.autoHideMs;
    remainingMsRef.current = waitMs;
    timerStartedAtRef.current = Date.now();
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      remainingMsRef.current = 0;
      timerStartedAtRef.current = 0;
      if (mountedRef.current) {
        setBubble(null);
        setVisualState((current) => (current === "uploading" || current === "dragOver" ? current : "idle"));
      }
    }, waitMs);

    return clearHideTimer;
  }, [bubble, bubbleHovered, clearHideTimer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHideTimer();
    };
  }, [clearHideTimer]);

  const runUploads = useCallback(
    async (tasks: Html5UploadTask[]) => {
      if (tasks.length === 0 || uploadingRef.current) return;
      uploadingRef.current = true;
      dragDepthRef.current = 0;
      clearHideTimer();
      setBubble(null);
      setVisualState("uploading");

      const uploadedNames: string[] = [];
      const duplicateNames: string[] = [];
      let lastArtifactId: string | undefined;

      try {
        for (const task of tasks) {
          const isDuplicate = await checkDuplicateName(task.name);
          const result = await task.run();
          uploadedNames.push(task.name);
          if (isDuplicate) {
            duplicateNames.push(task.name);
          }
          if (result?.artifact?.id) {
            lastArtifactId = result.artifact.id;
          }
        }

        if (!mountedRef.current) return;

        if (duplicateNames.length > 0) {
          const text =
            uploadedNames.length === 1
              ? `已新建《${uploadedNames[0]}》（资料库已有同名文件）`
              : `已新建 ${uploadedNames.length} 份资料（资料库已有同名文件：${duplicateNames.join("、")}）`;
          showBubble({
            kind: "duplicate",
            text,
            actionLabel: "打开查看",
            duplicateNames,
            filter: {
              q: duplicateNames[0],
              ...(lastArtifactId ? { artifactId: lastArtifactId } : {}),
            },
            autoHideMs: DUPLICATE_HIDE_MS,
          });
        } else {
          const text =
            uploadedNames.length === 1
              ? `已投递《${uploadedNames[0]}》`
              : `已投递 ${uploadedNames.length} 个文件`;
          showBubble({
            kind: "delivered",
            text,
            actionLabel: "打开",
            filter: lastArtifactId ? { artifactId: lastArtifactId } : { q: uploadedNames[0] },
            autoHideMs: DELIVERED_HIDE_MS,
          });
        }
      } catch (error) {
        if (!mountedRef.current) return;
        showBubble({
          kind: "error",
          text: `投递失败：${formatErrorMessage(error)}`,
        });
      } finally {
        uploadingRef.current = false;
      }
    },
    [clearHideTimer, showBubble],
  );

  const handleNativeDropPaths = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0 || uploadingRef.current) return;
      uploadingRef.current = true;
      dragDepthRef.current = 0;
      clearHideTimer();
      setBubble(null);
      setVisualState("uploading");

      try {
        const entries = await libraryApi.readDroppedPaths(paths);
        if (!mountedRef.current) return;
        if (!entries || entries.length === 0) {
          uploadingRef.current = false;
          setVisualState("idle");
          return;
        }
        uploadingRef.current = false;
        const tasks: Html5UploadTask[] = entries.map((entry) => ({
          name: entry.name,
          run: () => uploadDroppedEntry(entry),
        }));
        await runUploads(tasks);
      } catch (error) {
        uploadingRef.current = false;
        if (!mountedRef.current) return;
        showBubble({
          kind: "error",
          text: `投递失败：${formatErrorMessage(error)}`,
        });
      }
    },
    [clearHideTimer, runUploads, showBubble],
  );

  // Tauri native drag-and-drop listener (gracefully ignored outside Tauri)
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    try {
      const webview = getCurrentWebview();
      if (webview && typeof webview.onDragDropEvent === "function") {
        void webview
          .onDragDropEvent((event) => {
            if (!active) return;
            const payload = event.payload;
            if (payload.type === "enter" || payload.type === "over") {
              if (!uploadingRef.current) {
                setVisualState("dragOver");
              }
            } else if (payload.type === "leave") {
              if (!uploadingRef.current) {
                setVisualState((current) => (current === "dragOver" ? "idle" : current));
              }
            } else if (payload.type === "drop") {
              if (!uploadingRef.current) {
                setVisualState((current) => (current === "dragOver" ? "idle" : current));
              }
              if (Array.isArray(payload.paths) && payload.paths.length > 0) {
                void handleNativeDropPaths(payload.paths);
              }
            }
          })
          .then((off) => {
            if (active) unlisten = off;
            else off();
          })
          .catch(() => {
            // Non-Tauri / test environment fallback
          });
      }
    } catch {
      // Non-Tauri / browser preview environment fallback
    }

    return () => {
      active = false;
      unlisten?.();
    };
  }, [handleNativeDropPaths]);

  // Sync library window open/closed state with Tauri runtime (gracefully ignored outside Tauri)
  useEffect(() => {
    let active = true;
    let visibilityVersion = 0;
    let unlisten: (() => void) | undefined;

    const parseOpen = (payload: unknown): boolean | undefined => {
      if (typeof payload === "boolean") return payload;
      if (payload && typeof payload === "object" && "open" in payload) {
        const value = (payload as { open?: unknown }).open;
        if (typeof value === "boolean") return value;
      }
      return undefined;
    };

    try {
      void listen<{ open?: boolean } | boolean>("library-visibility", (event) => {
        if (!active) return;
        const next = parseOpen(event.payload);
        if (typeof next === "boolean") {
          visibilityVersion += 1;
          setLibraryOpen(next);
        }
      })
        .then((off) => {
          if (active) unlisten = off;
          else off();
        })
        .catch(() => {
          // Non-Tauri / test environment fallback
        });
    } catch {
      // Non-Tauri / browser preview environment fallback
    }

    const versionAtQuery = visibilityVersion;
    try {
      void libraryApi
        .isLibraryWindowOpen()
        .then((open) => {
          if (active && typeof open === "boolean" && versionAtQuery === visibilityVersion) {
            setLibraryOpen(open);
          }
        })
        .catch(() => {
          // Non-Tauri / test environment fallback
        });
    } catch {
      // Non-Tauri / browser preview environment fallback
    }

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.blur();
    void libraryApi
      .toggleLibraryWindow()
      .then((open) => {
        if (mountedRef.current && typeof open === "boolean") {
          setLibraryOpen(open);
        }
      })
      .catch((error) => {
        if (mountedRef.current) {
          showBubble({
            kind: "error",
            text: `打开失败：${formatErrorMessage(error)}`,
          });
        }
      });
  };

  const stopPointer = (e: PointerEvent<HTMLElement>) => {
    e.stopPropagation();
  };

  const stopContextMenu = (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation();
  };

  const handleDragEnter = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    if (!uploadingRef.current) {
      setVisualState("dragOver");
    }
  };

  const handleDragOver = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "copy";
    }
    if (!uploadingRef.current && visualState !== "dragOver") {
      setVisualState("dragOver");
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0 && !uploadingRef.current) {
      setVisualState((current) => (current === "dragOver" ? "idle" : current));
    }
  };

  const handleDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    if (!uploadingRef.current) {
      setVisualState((current) => (current === "dragOver" ? "idle" : current));
    }
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    try {
      const tasks = buildHtml5UploadTasks(files);
      void runUploads(tasks);
    } catch (error) {
      showBubble({
        kind: "error",
        text: `投递失败：${formatErrorMessage(error)}`,
      });
    }
  };

  const handleOpenBubbleTarget = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const filter = bubble?.filter;
    dismissBubble();
    void libraryApi.openLibraryWindow(filter ?? null).catch(() => {});
  };

  const isDragOver = visualState === "dragOver";

  return (
    <div
      className={`pet-library-entry is-${visualState}`}
      data-testid="pet-mailbox-root"
      data-state={visualState}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={stopPointer}
      onContextMenu={stopContextMenu}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <span className="pet-library-divider" aria-hidden="true" />

      {bubble && (
        <div
          className={`pet-library-bubble is-${bubble.kind}`}
          data-testid="pet-mailbox-bubble"
          data-duplicate={bubble.kind === "duplicate" ? "true" : undefined}
          data-error={bubble.kind === "error" ? "true" : undefined}
          role={bubble.kind === "error" ? "alert" : "status"}
          onMouseEnter={() => setBubbleHovered(true)}
          onMouseLeave={() => setBubbleHovered(false)}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={stopPointer}
        >
          <div className="pet-library-bubble-head">
            {bubble.kind === "duplicate" && (
              <span className="pet-library-dup-badge" aria-label="同名提醒">
                ! 同名
              </span>
            )}
            <p className="pet-library-bubble-text">{bubble.text}</p>
            <button
              type="button"
              className="pet-library-bubble-close"
              aria-label="关闭提示"
              onClick={(e) => {
                e.stopPropagation();
                dismissBubble();
              }}
            >
              <X size={12} weight="bold" />
            </button>
          </div>
          {bubble.actionLabel && (
            <div className="pet-library-bubble-actions">
              <button
                type="button"
                className="pet-library-bubble-open"
                onClick={handleOpenBubbleTarget}
              >
                {bubble.actionLabel}
              </button>
            </div>
          )}
        </div>
      )}

      {isDragOver && (
        <span className="pet-library-tag" aria-live="polite">
          松手投递
        </span>
      )}
      {visualState === "uploading" && (
        <span className="pet-library-tag" aria-live="polite">
          投递中…
        </span>
      )}

      <button
        type="button"
        className={`pet-library-button is-${visualState}${libraryOpen ? " is-open" : ""}`}
        data-testid="pet-mailbox-button"
        data-folder-open={isDragOver || libraryOpen ? "true" : "false"}
        data-library-open={libraryOpen ? "true" : "false"}
        aria-pressed={libraryOpen}
        aria-label={
          libraryOpen
            ? "资料库已打开：点击关闭，或拖入文件/HTML目录直接投递"
            : "资料库：点击打开，或拖入文件/HTML目录直接投递"
        }
        title={
          libraryOpen
            ? "点击关闭资料库，或拖入文件/HTML目录直接投递"
            : "资料库：点击打开，或拖入文件/HTML目录直接投递"
        }
        onClick={handleClick}
        onPointerDown={stopPointer}
      >
        {isDragOver || libraryOpen ? (
          <FolderOpen size={14} weight={isDragOver ? "duotone" : "regular"} className="pet-library-icon" aria-hidden="true" />
        ) : (
          <FolderSimple size={14} weight="regular" className="pet-library-icon" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export { PetMailbox as PetLibraryEntry };
