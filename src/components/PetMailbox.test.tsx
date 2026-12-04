import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { Pet } from "../Pet";
import { Settings } from "../Settings";
import { api } from "../api";
import { libraryApi } from "../library/api";
import type {
  CompleteLibraryUploadResponse,
  DroppedLocalEntry,
  LibraryArtifactSummary,
} from "../library/types";
import type { Snapshot } from "../types";

type DragDropCallback = (event: { payload: Record<string, unknown> }) => void;
type EventCallback = (event: { payload: unknown }) => void;

const dragDropHandlers: DragDropCallback[] = [];
const eventHandlers = new Map<string, Set<EventCallback>>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: EventCallback) => {
    let set = eventHandlers.get(name);
    if (!set) {
      set = new Set();
      eventHandlers.set(name, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
    };
  }),
}));

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: vi.fn(async (cb: DragDropCallback) => {
      dragDropHandlers.push(cb);
      return () => {
        const idx = dragDropHandlers.indexOf(cb);
        if (idx >= 0) dragDropHandlers.splice(idx, 1);
      };
    }),
  }),
}));

vi.mock("../api", () => ({
  api: {
    toggle: vi.fn(async () => {}),
    save: vi.fn(),
    focus: vi.fn(),
    pause: vi.fn(),
    resizePet: vi.fn(async () => {}),
    petPosition: vi.fn(async () => ({ x: 0, y: 0 })),
    movePet: vi.fn(async () => {}),
    preferences: vi.fn(),
    syncStatus: vi.fn(async () => ({
      bound: false,
      accountId: null,
      enabled: false,
      pending: 0,
      conflicts: [],
      license: null,
    })),
    exportTasks: vi.fn(),
    autostartEnabled: vi.fn(async () => false),
    setAutostart: vi.fn(async (enabled: boolean) => enabled),
  },
  message: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

const baseSnapshot: Snapshot = {
  tasks: [],
  settings: {
    pet: "robot",
    focusId: null,
    notifications: true,
    summaryTime: "09:00",
    quietStart: "23:00",
    quietEnd: "08:00",
    reduceMotion: false,
    showHint: true,
    cardPinned: false,
    theme: "dark",
    petX: null,
    petY: null,
  },
};

function makeArtifactSummary(id: string, title: string, fileName: string): LibraryArtifactSummary {
  return {
    id,
    title,
    description: null,
    projectTag: null,
    taskId: null,
    currentVersionId: `${id}-v1`,
    currentVersionNumber: 1,
    currentVersion: {
      id: `${id}-v1`,
      artifactId: id,
      versionNumber: 1,
      fileName,
      mimeType: "application/pdf",
      kind: "pdf",
      sizeBytes: 128,
      sha256: "abc",
      uploadStatus: "ready",
      previewStatus: "ready",
      previewMimeType: "application/pdf",
      previewMeta: null,
      previewError: null,
      htmlEntryPath: null,
      restoredFromVersionId: null,
      note: null,
      createdAt: "2026-12-04T00:00:00Z",
    },
    tags: [],
    deletedAt: null,
    createdAt: "2026-12-04T00:00:00Z",
    updatedAt: "2026-12-04T00:00:00Z",
  };
}

function makeUploadResponse(id: string, title: string, fileName: string): CompleteLibraryUploadResponse {
  const artifact = makeArtifactSummary(id, title, fileName);
  return {
    artifact,
    version: artifact.currentVersion!,
  };
}

describe("Pet bottom-bar library folder entry", () => {
  beforeEach(() => {
    dragDropHandlers.length = 0;
    eventHandlers.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("renders the library folder icon button inside the bottom status capsule by default and hides it when showLibraryMailbox is false", () => {
    const { container, rerender } = render(
      <Pet snapshot={baseSnapshot} animation={null} onSnapshot={() => {}} />,
    );
    const statusCapsule = container.querySelector(".pet-count");
    const button = screen.getByTestId("pet-mailbox-button");
    expect(statusCapsule).toBeTruthy();
    expect(statusCapsule?.contains(button)).toBe(true);
    expect(statusCapsule?.querySelector(".pet-library-divider")).toBeTruthy();
    expect(button.getAttribute("title")).toBe("资料库：点击打开，或拖入文件/HTML目录直接投递");
    expect(button.getAttribute("data-folder-open")).toBe("false");

    rerender(
      <Pet
        snapshot={{
          ...baseSnapshot,
          settings: { ...baseSnapshot.settings, showLibraryMailbox: false },
        }}
        animation={null}
        onSnapshot={() => {}}
      />,
    );
    expect(screen.queryByTestId("pet-mailbox-button")).toBeNull();
    expect(container.querySelector(".pet-library-divider")).toBeNull();
  });

  it("toggles the library window on folder click, blurs focus, clears active state on second click or window close event, while clicking status text still opens the task panel", async () => {
    vi.spyOn(libraryApi, "isLibraryWindowOpen").mockResolvedValue(false);
    const toggleSpy = vi
      .spyOn(libraryApi, "toggleLibraryWindow")
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    render(<Pet snapshot={baseSnapshot} animation={null} onSnapshot={() => {}} />);

    const button = screen.getByTestId("pet-mailbox-button");
    expect(button.classList.contains("is-open")).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("data-library-open")).toBe("false");

    // First click opens the library and enters active open state without retaining DOM focus
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(toggleSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button.classList.contains("is-open")).toBe(true));
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("data-library-open")).toBe("true");
    expect(button.getAttribute("data-folder-open")).toBe("true");
    expect(document.activeElement).not.toBe(button);
    expect(api.toggle).not.toHaveBeenCalled();

    // Second click closes the library and immediately clears active state
    fireEvent.click(button);
    await waitFor(() => expect(toggleSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(button.classList.contains("is-open")).toBe(false));
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("data-library-open")).toBe("false");
    expect(button.getAttribute("data-folder-open")).toBe("false");
    expect(document.activeElement).not.toBe(button);

    // Re-open, then simulate closing via the native library window close button ("library-visibility": { open: false })
    fireEvent.click(button);
    await waitFor(() => expect(button.classList.contains("is-open")).toBe(true));
    await waitFor(() => expect(eventHandlers.get("library-visibility")?.size ?? 0).toBeGreaterThan(0));

    act(() => {
      for (const handler of eventHandlers.get("library-visibility") ?? []) {
        handler({ payload: { open: false } });
      }
    });
    expect(button.classList.contains("is-open")).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("data-library-open")).toBe("false");
    expect(button.getAttribute("data-folder-open")).toBe("false");

    // Clicking the status metrics still opens the task panel independently
    fireEvent.click(screen.getByRole("status", { name: "任务状态：待办0项，延期0项，正在做0项" }));
    expect(api.toggle).toHaveBeenCalledTimes(1);
    expect(toggleSpy).toHaveBeenCalledTimes(3);
  });

  it("creates a new artifact on HTML5 file drop, switches folder icon to open state on dragOver, shows delivered bubble, and opens library on button click", async () => {
    const listSpy = vi.spyOn(libraryApi, "listArtifacts").mockResolvedValue([]);
    const uploadSpy = vi
      .spyOn(libraryApi, "uploadSingleFile")
      .mockResolvedValue(makeUploadResponse("art-new-1", "方案.pdf", "方案.pdf"));
    const openSpy = vi.spyOn(libraryApi, "openLibraryWindow").mockResolvedValue(undefined);

    render(<Pet snapshot={baseSnapshot} animation={null} onSnapshot={() => {}} />);
    const entryRoot = screen.getByTestId("pet-mailbox-root");
    const folderBtn = screen.getByTestId("pet-mailbox-button");
    const file = new File(["hello"], "方案.pdf", { type: "application/pdf" });

    fireEvent.dragOver(entryRoot, { dataTransfer: { files: [file], dropEffect: "copy" } });
    expect(screen.getByText("松手投递")).toBeTruthy();
    expect(folderBtn.getAttribute("data-folder-open")).toBe("true");

    fireEvent.drop(entryRoot, { dataTransfer: { files: [file] } });

    const bubble = await screen.findByTestId("pet-mailbox-bubble");
    expect(bubble.textContent).toContain("已投递《方案.pdf》");
    expect(bubble.getAttribute("data-duplicate")).toBeNull();
    expect(listSpy).toHaveBeenCalledWith({ q: "方案.pdf" });
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls[0][1]).not.toHaveProperty("artifactId");

    fireEvent.click(screen.getByRole("button", { name: "打开" }));
    expect(openSpy).toHaveBeenCalledWith({ artifactId: "art-new-1" });
    expect(screen.queryByTestId("pet-mailbox-bubble")).toBeNull();
  });

  it("still creates a new artifact when a same-name file exists and shows a clear duplicate warning bubble", async () => {
    vi.spyOn(libraryApi, "listArtifacts").mockResolvedValue([
      makeArtifactSummary("art-old-1", "季度汇报.pdf", "季度汇报.pdf"),
    ]);
    const uploadSpy = vi
      .spyOn(libraryApi, "uploadSingleFile")
      .mockResolvedValue(makeUploadResponse("art-new-2", "季度汇报.pdf", "季度汇报.pdf"));
    const openSpy = vi.spyOn(libraryApi, "openLibraryWindow").mockResolvedValue(undefined);

    render(<Pet snapshot={baseSnapshot} animation={null} onSnapshot={() => {}} />);
    const entryRoot = screen.getByTestId("pet-mailbox-root");
    const file = new File(["new-content"], "季度汇报.pdf", { type: "application/pdf" });

    fireEvent.drop(entryRoot, { dataTransfer: { files: [file] } });

    const bubble = await screen.findByTestId("pet-mailbox-bubble");
    expect(bubble.getAttribute("data-duplicate")).toBe("true");
    expect(bubble.textContent).toContain("已新建《季度汇报.pdf》（资料库已有同名文件）");
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    // Must NEVER overwrite old artifact
    expect(uploadSpy.mock.calls[0][1]?.artifactId).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "打开查看" }));
    expect(openSpy).toHaveBeenCalledWith({ q: "季度汇报.pdf", artifactId: "art-new-2" });
  });

  it("handles Tauri native onDragDropEvent for an HTML directory via library_read_dropped_paths and html_files upload", async () => {
    const droppedEntries: DroppedLocalEntry[] = [
      {
        mode: "html_files",
        name: "landing-demo",
        entryPath: "index.html",
        files: [
          {
            relativePath: "index.html",
            mimeType: "text/html",
            sizeBytes: 24,
            base64Data: btoa("<html><body>Hi</body></html>"),
          },
          {
            relativePath: "assets/app.css",
            mimeType: "text/css",
            sizeBytes: 12,
            base64Data: btoa("body{margin:0}"),
          },
        ],
      },
    ];

    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "library_read_dropped_paths") {
        expect(args).toEqual({ paths: ["/Users/demo/landing-demo"] });
        return droppedEntries;
      }
      return undefined;
    });
    vi.spyOn(libraryApi, "listArtifacts").mockResolvedValue([]);
    const bundleSpy = vi
      .spyOn(libraryApi, "uploadHtmlBundle")
      .mockResolvedValue(makeUploadResponse("art-html-1", "landing-demo", "index.html"));

    render(<Pet snapshot={baseSnapshot} animation={null} onSnapshot={() => {}} />);

    await waitFor(() => expect(dragDropHandlers.length).toBeGreaterThan(0));
    const emitDrag = dragDropHandlers[0];

    act(() => {
      emitDrag({
        payload: { type: "enter", paths: ["/Users/demo/landing-demo"], position: { x: 240, y: 205 } },
      });
    });
    expect(screen.getByText("松手投递")).toBeTruthy();
    expect(screen.getByTestId("pet-mailbox-button").getAttribute("data-folder-open")).toBe("true");

    await act(async () => {
      emitDrag({
        payload: { type: "drop", paths: ["/Users/demo/landing-demo"], position: { x: 240, y: 205 } },
      });
    });

    const bubble = await screen.findByTestId("pet-mailbox-bubble");
    expect(bubble.textContent).toContain("已投递《landing-demo》");
    expect(invoke).toHaveBeenCalledWith("library_read_dropped_paths", {
      paths: ["/Users/demo/landing-demo"],
    });
    expect(bundleSpy).toHaveBeenCalledTimes(1);
    const [bundleInput, metadata] = bundleSpy.mock.calls[0];
    expect("files" in bundleInput).toBe(true);
    if ("files" in bundleInput) {
      expect(bundleInput.bundleName).toBe("landing-demo");
      expect(bundleInput.htmlEntryPath).toBe("index.html");
      expect(bundleInput.files.map((item) => item.path)).toEqual(["index.html", "assets/app.css"]);
    }
    expect(metadata).toEqual({ title: "landing-demo" });
    expect(metadata?.artifactId).toBeUndefined();
  });

  it("shows a clear error bubble without crashing when upload or path reading fails", async () => {
    vi.spyOn(libraryApi, "listArtifacts").mockRejectedValue(new Error("网络波动"));
    vi.spyOn(libraryApi, "uploadSingleFile").mockRejectedValue(new Error("请先登录同步账号"));

    render(<Pet snapshot={baseSnapshot} animation={null} onSnapshot={() => {}} />);
    const entryRoot = screen.getByTestId("pet-mailbox-root");
    const file = new File(["oops"], "失败测试.txt", { type: "text/plain" });

    fireEvent.drop(entryRoot, { dataTransfer: { files: [file] } });

    const bubble = await screen.findByTestId("pet-mailbox-bubble");
    expect(bubble.getAttribute("data-error")).toBe("true");
    expect(bubble.textContent).toContain("投递失败：请先登录同步账号");

    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(screen.queryByTestId("pet-mailbox-bubble")).toBeNull();
  });

  it("exposes a backward-compatible Settings toggle for showing the bottom-bar library entry", async () => {
    vi.mocked(api.preferences).mockResolvedValue({
      ...baseSnapshot,
      settings: { ...baseSnapshot.settings, showLibraryMailbox: false },
    });
    const onChange = vi.fn();

    render(<Settings settings={baseSnapshot.settings} onClose={() => {}} onChange={onChange} />);

    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "底部栏显示资料库入口",
    });
    expect(checkbox.checked).toBe(true);

    fireEvent.click(checkbox);
    await waitFor(() =>
      expect(api.preferences).toHaveBeenCalledWith({ showLibraryMailbox: false }),
    );
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
