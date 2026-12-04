import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LibraryWindow } from "./LibraryWindow";
import type { LibraryArtifactDetail, LibraryVersionSummary } from "./types";
import { libraryApi } from "./api";

const state = vi.hoisted(() => ({
  events: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, handler) => { state.events.set(name, handler); return () => state.events.delete(name); }),
}));
vi.mock("../api", () => ({ api: { snapshot: vi.fn(async () => ({ settings: { theme: "light" }, tasks: [] })) }, message: String }));
vi.mock("./api", async (importOriginal) => ({
  ...await importOriginal<typeof import("./api")>(),
  libraryApi: {
    getRuntimeInfo: vi.fn(async () => ({ apiBase: "http://127.0.0.1:3102", publicShareBase: "http://127.0.0.1:4173/share/" })),
    listArtifacts: vi.fn(),
    getArtifact: vi.fn(),
    listTags: vi.fn(async () => []),
    listDeliveries: vi.fn(async () => []),
    uploadSingleFile: vi.fn(),
    saveOriginal: vi.fn(),
    fetchPreview: vi.fn(async () => ({ type: "json", payload: { kind: "markdown", previewStatus: "ready", content: "Frozen text" } })),
    createDelivery: vi.fn(),
  },
}));

afterEach(() => { cleanup(); state.events.clear(); vi.clearAllMocks(); });
const version = { id: "v1", versionNumber: 1, kind: "markdown", fileName: "brief.md", previewStatus: "ready", uploadStatus: "ready" } as LibraryVersionSummary;
const artifact = { id: "file-1", title: "Brief", projectTag: "Studio", taskId: "task-1", currentVersionId: version.id, currentVersionNumber: 1, currentVersion: version, tags: [], versions: [version], description: null, deletedAt: null, createdAt: "", updatedAt: "" } satisfies LibraryArtifactDetail;

it("shows a task-filtered library and carries the task context into uploads", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.uploadSingleFile).mockResolvedValue({ artifact, version });
  render(<LibraryWindow />);
  await screen.findByRole("button", { name: "Brief" });
  state.events.get("library-context")?.({ payload: { taskId: "task-1", projectTag: "Studio" } });
  await screen.findByRole("button", { name: "清除任务筛选" });
  const file = new File(["# brief"], "brief.md", { type: "text/markdown" });
  fireEvent.change(screen.getByLabelText("上传文件"), { target: { files: [file] } });
  await waitFor(() => expect(libraryApi.uploadSingleFile).toHaveBeenCalledWith(file, { taskId: "task-1", projectTag: "Studio" }));
});

it("freezes the previewed version into the public share", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.createDelivery).mockResolvedValue({ id: "delivery-1", token: "test_token_1234", title: "Brief", status: "active", items: [], note: null, scopeType: "single", projectTag: null, revokedAt: null, createdAt: "", updatedAt: "", publicPath: "" });
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  await screen.findByRole("heading", { name: "Brief" });
  fireEvent.click(screen.getByRole("button", { name: /^创建交付$/ }));
  fireEvent.click(screen.getByRole("button", { name: "生成链接" }));
  await waitFor(() => expect(libraryApi.createDelivery).toHaveBeenCalledWith(expect.objectContaining({
    scopeType: "single",
    items: [{ artifactId: "file-1", versionId: "v1" }],
  })));
  const link = await screen.findByLabelText("公开交付链接") as HTMLInputElement;
  expect(link.value).toBe("http://127.0.0.1:4173/share/?token=test_token_1234");
});
