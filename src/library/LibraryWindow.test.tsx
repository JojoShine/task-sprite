import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import type { Snapshot, Task } from "../types";
import { LibraryWindow } from "./LibraryWindow";
import type { LibraryArtifactDetail, LibraryFetchedPreview, LibraryStorageConfigResponse, LibraryVersionSummary } from "./types";
import { libraryApi } from "./api";

const state = vi.hoisted(() => ({
  events: new Map<string, (event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, handler) => { state.events.set(name, handler); return () => state.events.delete(name); }),
}));
vi.mock("../api", () => ({ api: { snapshot: vi.fn() }, message: String }));
vi.mock("./api", async (importOriginal) => ({
  ...await importOriginal<typeof import("./api")>(),
  libraryApi: {
    getRuntimeInfo: vi.fn(async () => ({ apiBase: "http://127.0.0.1:3102", publicShareBase: "http://127.0.0.1:4173/share/" })),
    listArtifacts: vi.fn(),
    getArtifact: vi.fn(),
    updateArtifact: vi.fn(),
    deleteArtifact: vi.fn(),
    focusTaskFromLibrary: vi.fn(async () => {}),
    listTags: vi.fn(async () => []),
    listDeliveries: vi.fn(async () => []),
    getStorageConfig: vi.fn(),
    testStorageConfig: vi.fn(),
    updateStorageConfig: vi.fn(),
    resetStorageConfig: vi.fn(),
    uploadSingleFile: vi.fn(),
    uploadHtmlBundle: vi.fn(),
    saveOriginal: vi.fn(),
    fetchPreview: vi.fn(async () => ({ type: "json", payload: { kind: "markdown", previewStatus: "ready", content: "Frozen text" } })),
    createDelivery: vi.fn(),
  },
}));

const defaultSnapshot = { settings: { theme: "light", focusId: null }, tasks: [] } as unknown as Snapshot;
const defaultStorage = {
  mode: "default",
  defaultStorageBackend: "local",
  defaultQuota: { usedBytes: 5_242_880, maxTotalBytes: 52_428_800, maxFileBytes: 5_242_880, remainingBytes: 47_185_920 },
  customUsageBytes: 0,
  customOss: null,
  updatedAt: null,
} satisfies LibraryStorageConfigResponse;

beforeEach(() => {
  vi.mocked(api.snapshot).mockResolvedValue(defaultSnapshot);
  vi.mocked(libraryApi.focusTaskFromLibrary).mockResolvedValue();
  vi.mocked(libraryApi.getStorageConfig).mockReset().mockResolvedValue(defaultStorage);
});

afterEach(() => { cleanup(); state.events.clear(); vi.clearAllMocks(); });
const version = { id: "v1", versionNumber: 1, kind: "markdown", fileName: "brief.md", previewStatus: "ready", uploadStatus: "ready" } as LibraryVersionSummary;
const artifact = { id: "file-1", title: "Brief", projectTag: "Studio", taskId: "task-1", currentVersionId: version.id, currentVersionNumber: 1, currentVersion: version, tags: [], versions: [version], description: null, deletedAt: null, createdAt: "", updatedAt: "" } satisfies LibraryArtifactDetail;

it("saves Markdown source as a new version of the same library artifact", async () => {
  const source = "# Source\n\n```mermaid\nflowchart TB\n    A --> B\n```\n";
  const edited = "# 资料库\n\n```mermaid\nflowchart TB\n    A --> C\n```\n";
  const nextVersion = { ...version, id: "v2", versionNumber: 2 };
  const updated = { ...artifact, currentVersionId: "v2", currentVersionNumber: 2, currentVersion: nextVersion, versions: [nextVersion, version] };
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  const preview = vi.mocked(libraryApi.fetchPreview).getMockImplementation();
  vi.mocked(libraryApi.fetchPreview).mockImplementation((id, revision, options) => options?.mode === "raw"
    ? Promise.resolve({ type: "binary", mimeType: "text/markdown; charset=utf-8", base64: btoa(source), sizeBytes: source.length })
    : preview!(id, revision, options));
  vi.mocked(libraryApi.uploadSingleFile).mockImplementationOnce(async () => {
    vi.mocked(libraryApi.listArtifacts).mockResolvedValue([updated]);
    vi.mocked(libraryApi.getArtifact).mockResolvedValue(updated);
    return { artifact: updated, version: nextVersion };
  });

  try {
    render(<LibraryWindow />);
    fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑正文" }));
    const editor = within(await screen.findByRole("dialog", { name: "编辑 Markdown" }));
    const input = await editor.findByRole("textbox", { name: "Markdown 源码" }) as HTMLTextAreaElement;
    expect(input.value).toBe(source);
    const save = editor.getByRole("button", { name: "保存为新版本" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: edited } });
    fireEvent.click(save);
    await screen.findByText("已保存为 v2");
    expect(libraryApi.fetchPreview).toHaveBeenCalledWith(artifact.id, version.id, { mode: "raw" });
    const [file, metadata] = vi.mocked(libraryApi.uploadSingleFile).mock.calls[0];
    expect(metadata).toEqual({ artifactId: artifact.id });
    expect([file.name, file.type]).toEqual([version.fileName, "text/markdown"]);
    const savedSource = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(file);
    });
    expect(savedSource).toBe(edited);
    expect(libraryApi.uploadSingleFile).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^v1/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /v2.*当前/ })).toBeTruthy();
  } finally {
    if (preview) vi.mocked(libraryApi.fetchPreview).mockImplementation(preview);
  }
});

it("keeps the Markdown draft after an upload failure and when a newer version appears", async () => {
  const source = "# Original";
  const raw: LibraryFetchedPreview = { type: "binary", mimeType: "text/markdown", base64: btoa(source), sizeBytes: source.length };
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.uploadSingleFile).mockRejectedValueOnce("上传失败，请重试");

  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  const edit = await screen.findByRole("button", { name: "编辑正文" });
  vi.mocked(libraryApi.fetchPreview).mockResolvedValueOnce(raw);
  fireEvent.click(edit);
  const editor = within(await screen.findByRole("dialog", { name: "编辑 Markdown" }));
  const input = await editor.findByRole("textbox", { name: "Markdown 源码" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "# Draft" } });
  const save = editor.getByRole("button", { name: "保存为新版本" });
  fireEvent.click(save);
  expect((await editor.findByRole("alert")).textContent).toContain("上传失败");
  expect(input.value).toBe("# Draft");

  vi.mocked(libraryApi.getArtifact).mockResolvedValue({ ...artifact, currentVersionId: "another-version" });
  fireEvent.click(save);
  await editor.findByText(/已有新版本/);
  expect(input.value).toBe("# Draft");
  expect(libraryApi.uploadSingleFile).toHaveBeenCalledTimes(1);
});

it("offers editing only for the current Markdown version", async () => {
  const current = { ...version, id: "v2", versionNumber: 2, kind: "pdf", fileName: "brief.pdf" } satisfies LibraryVersionSummary;
  const withHistory = { ...artifact, currentVersionId: current.id, currentVersionNumber: 2, currentVersion: current, versions: [current, version] };
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([withHistory]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(withHistory);
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  const historical = await screen.findByRole("button", { name: /^v1/ });
  expect(screen.queryByRole("button", { name: "编辑正文" })).toBeNull();
  fireEvent.click(historical);
  await screen.findByRole("button", { name: /回到当前/ });
  expect(screen.queryByRole("button", { name: "编辑正文" })).toBeNull();
});

it.each(["reopen", "focus"] as const)("reloads externally added files on %s", async (event) => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValueOnce([]).mockResolvedValue([{ ...artifact, projectTag: "我的句容" }]);
  render(<LibraryWindow />);
  await screen.findByText("没有符合条件的资料");
  await act(async () => {
    if (event === "reopen") state.events.get("library-context")?.({ payload: null });
    else fireEvent(window, new Event("focus"));
  });
  expect(await screen.findByRole("button", { name: "Brief" })).toBeTruthy();
});

it("refreshes the open detail when its current version changes on the server", async () => {
  const updatedVersion = { ...version, id: "v2", versionNumber: 2 };
  const updated = {
    ...artifact, currentVersionId: updatedVersion.id, currentVersionNumber: 2,
    currentVersion: updatedVersion, versions: [updatedVersion, version],
  };
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  await waitFor(() => expect(libraryApi.fetchPreview).toHaveBeenCalledWith(artifact.id, version.id));

  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([updated]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(updated);
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(libraryApi.fetchPreview).toHaveBeenCalledWith(artifact.id, updatedVersion.id));
});

it("jumps from the Markdown outline to the selected heading even when titles repeat", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.fetchPreview).mockResolvedValueOnce({
    type: "json",
    payload: { versionId: version.id, kind: "markdown", mimeType: "text/markdown", previewStatus: "ready", previewError: null, previewMeta: null, content: "# 文档\n\n## 操作\n\n```\n# 命令\n```\n\n## 操作" },
  });
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  const navigation = await screen.findByRole("navigation", { name: "Markdown 目录" });
  const outline = within(navigation);
  const target = within(screen.getByRole("region", { name: "资料正文" })).getAllByRole("heading", { name: "操作" })[1];
  const scroll = vi.fn();
  Object.defineProperty(target, "scrollIntoView", { value: scroll });
  expect(outline.getAllByRole("button").map((item) => item.textContent)).toEqual(["文档", "操作", "操作"]);
  fireEvent.click(outline.getAllByRole("button", { name: "操作" })[1]);
  expect(document.activeElement).toBe(target);
  expect(scroll).toHaveBeenCalledWith({ block: "start" });
  expect(screen.getByRole("navigation", { name: "Markdown 目录" })).toBe(navigation);
});

it("tests, saves, reopens and resets the library storage configuration", async () => {
  const saved = {
    ...defaultStorage,
    mode: "custom_oss",
    customUsageBytes: 1024,
    customOss: {
      region: "oss-cn-hangzhou", bucket: "test-bucket", endpoint: "https://test-bucket.oss-cn-hangzhou.aliyuncs.com",
      keyPrefix: "", accessKeyIdMasked: "test****4321", hasAccessKeySecret: true,
    },
  } satisfies LibraryStorageConfigResponse;
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([]);
  vi.mocked(libraryApi.testStorageConfig).mockResolvedValue({ ok: true, message: "阿里云 OSS 连接与读写验证通过" });
  vi.mocked(libraryApi.updateStorageConfig).mockResolvedValue(saved);
  vi.mocked(libraryApi.resetStorageConfig).mockResolvedValue(defaultStorage);
  render(<LibraryWindow />);
  expect(await screen.findByText("5 MB / 50 MB")).toBeTruthy();
  const open = () => fireEvent.click(screen.getByRole("button", { name: "存储设置" }));
  open();
  let dialog = within(screen.getByRole("dialog", { name: "存储设置" }));
  await dialog.findByText("单文件上限 5 MB");
  fireEvent.click(dialog.getByRole("radio", { name: "自定义阿里云 OSS" }));
  for (const [name, value] of Object.entries({ Region: "cn-hangzhou", Bucket: "test-bucket", "AccessKey ID": "test-placeholder-id", "AccessKey Secret": "test-placeholder-secret" })) {
    fireEvent.change(dialog.getByLabelText(name), { target: { value } });
  }
  fireEvent.click(dialog.getByRole("button", { name: "测试连接" }));
  await dialog.findByText("阿里云 OSS 连接与读写验证通过");
  expect(libraryApi.testStorageConfig).toHaveBeenLastCalledWith(expect.objectContaining({ bucket: "test-bucket", accessKeySecret: "test-placeholder-secret" }));
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  await dialog.findByText("已保存存储设置");
  expect(libraryApi.updateStorageConfig).toHaveBeenLastCalledWith({ mode: "custom_oss", customOss: expect.objectContaining({ region: "cn-hangzhou", bucket: "test-bucket" }) });
  expect(within(screen.getByLabelText("存储用量")).getByText("已用 1 KB")).toBeTruthy();
  expect((dialog.getByLabelText("AccessKey Secret") as HTMLInputElement).value).toBe("");
  fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
  vi.mocked(libraryApi.getStorageConfig).mockResolvedValue(saved);
  open();
  dialog = within(screen.getByRole("dialog", { name: "存储设置" }));
  await dialog.findByText("已保存 ID：test****4321");
  expect((dialog.getByLabelText("AccessKey ID") as HTMLInputElement).value).toBe("");
  fireEvent.click(dialog.getByRole("button", { name: "测试连接" }));
  await waitFor(() => expect(libraryApi.testStorageConfig).toHaveBeenLastCalledWith({ useSaved: true }));
  await dialog.findByText("阿里云 OSS 连接与读写验证通过");
  fireEvent.click(dialog.getByRole("radio", { name: "默认云空间" }));
  vi.mocked(libraryApi.updateStorageConfig).mockResolvedValue({ ...saved, mode: "default" });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  await dialog.findByText("已切回默认云空间，保留 OSS 配置");
  expect(libraryApi.updateStorageConfig).toHaveBeenLastCalledWith({ mode: "default" });
  fireEvent.click(dialog.getByRole("button", { name: "重置 OSS 配置" }));
  fireEvent.click(dialog.getByRole("button", { name: "确认重置" }));
  await dialog.findByText("已重置为默认云空间");
  expect(libraryApi.resetStorageConfig).toHaveBeenCalled();
});

it("opens storage settings directly from a default quota error and retries a failed settings read", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([]);
  vi.mocked(libraryApi.uploadSingleFile).mockRejectedValueOnce("默认云空间单个文件上限为 5MB，当前文件超过限制。可在「存储设置」中配置自有阿里云 OSS 解除限制。");
  render(<LibraryWindow />);
  await screen.findByText("5 MB / 50 MB");
  vi.mocked(libraryApi.getStorageConfig).mockRejectedValueOnce("synthetic raw upstream credential output");
  fireEvent.change(screen.getByLabelText("上传文件"), { target: { files: [new File(["test"], "test.md")] } });
  const alert = await screen.findByRole("alert");
  fireEvent.click(within(alert).getByRole("button", { name: "打开存储设置" }));
  const dialog = within(screen.getByRole("dialog", { name: "存储设置" }));
  await dialog.findByText("无法读取存储设置，请重试。");
  expect(dialog.queryByText(/synthetic raw/)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "重试" }));
  await dialog.findByText("单文件上限 5 MB");
});

it("offers to switch to default when history protects the saved OSS settings", async () => {
  const saved = {
    ...defaultStorage,
    mode: "custom_oss",
    customOss: {
      region: "oss-cn-hangzhou", bucket: "test-bucket", endpoint: "https://test-bucket.oss-cn-hangzhou.aliyuncs.com",
      keyPrefix: "", accessKeyIdMasked: "test****4321", hasAccessKeySecret: true,
    },
  } satisfies LibraryStorageConfigResponse;
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([]);
  vi.mocked(libraryApi.getStorageConfig).mockResolvedValue(saved);
  vi.mocked(libraryApi.resetStorageConfig).mockRejectedValueOnce("LIBRARY_STORAGE_CONFIG_IN_USE");
  vi.mocked(libraryApi.updateStorageConfig).mockRejectedValueOnce("LIBRARY_STORAGE_LOCATION_IN_USE")
    .mockResolvedValue({ ...saved, mode: "default" });
  render(<LibraryWindow />);
  fireEvent.click(screen.getByRole("button", { name: "存储设置" }));
  const dialog = within(screen.getByRole("dialog", { name: "存储设置" }));
  await dialog.findByText("已保存 ID：test****4321");
  fireEvent.change(dialog.getByLabelText("目录前缀"), { target: { value: "new-prefix" } });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  expect((await dialog.findByRole("alert")).textContent).toContain("保留原存储位置");
  fireEvent.click(dialog.getByRole("button", { name: "重置 OSS 配置" }));
  fireEvent.click(dialog.getByRole("button", { name: "确认重置" }));
  expect((await dialog.findByRole("alert")).textContent).toContain("历史资料或在途上传");
  expect(dialog.queryByText("已重置为默认云空间")).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "切回默认云空间" }));
  expect(libraryApi.updateStorageConfig).toHaveBeenLastCalledWith({ mode: "default" });
  await dialog.findByText("已切回默认云空间，保留 OSS 配置");
  expect(within(screen.getByLabelText("存储用量")).getByText("默认云空间")).toBeTruthy();
});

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
  const latest = { ...version, id: "v2", versionNumber: 2 };
  const revised = { ...artifact, currentVersion: latest, currentVersionId: latest.id, currentVersionNumber: 2, versions: [latest, version] };
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([revised]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(revised);
  vi.mocked(libraryApi.createDelivery).mockResolvedValue({ id: "delivery-1", token: "test_token_1234", title: "Brief", status: "active", items: [], note: null, scopeType: "single", projectTag: null, revokedAt: null, createdAt: "", updatedAt: "", publicPath: "" });
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  await screen.findByRole("heading", { name: "Brief" });
  const history = within(screen.getByRole("complementary", { name: "版本历史" }));
  expect(history.queryByRole("button", { name: "下载" })).toBeNull();
  expect(history.queryByRole("button", { name: "交付" })).toBeNull();
  fireEvent.click(history.getByRole("button", { name: "v1" }));
  fireEvent.click(screen.getByRole("button", { name: "下载原件" }));
  await waitFor(() => expect(libraryApi.saveOriginal).toHaveBeenCalledWith(artifact.id, version.id, version.fileName));
  fireEvent.click(screen.getByRole("button", { name: "交付此版本" }));
  const scope = screen.getByRole("combobox", { name: "范围" });
  expect(scope.tagName).toBe("BUTTON");
  fireEvent.click(screen.getByRole("button", { name: "生成链接" }));
  await waitFor(() => expect(libraryApi.createDelivery).toHaveBeenCalledWith(expect.objectContaining({
    scopeType: "single",
    items: [{ artifactId: "file-1", versionId: "v1" }],
  })));
  const link = await screen.findByLabelText("公开交付链接") as HTMLInputElement;
  expect(link.value).toBe("http://127.0.0.1:4173/share/?token=test_token_1234");
  const writeText = vi.fn(async () => {});
  const previousClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "复制链接" })); });
    expect(writeText).toHaveBeenCalledWith(link.value);
    expect(screen.getByText("链接已复制")).toBeTruthy();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByText("链接已复制")).toBeNull();
    expect(screen.getByLabelText("公开交付链接")).toBe(link);
  } finally {
    vi.useRealTimers();
    if (previousClipboard) Object.defineProperty(navigator, "clipboard", previousClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("offers deletion in the detail toolbar, allows canceling, and clears a deleted file from the selection", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValueOnce([artifact]).mockResolvedValue([]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.deleteArtifact).mockRejectedValueOnce(new Error("暂时无法删除"))
    .mockResolvedValue({ deleted: true, id: artifact.id, deletedAt: "" });
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择 Brief" }));
  expect(screen.getByText("已选 1 项")).toBeTruthy();

  fireEvent.click(await screen.findByRole("button", { name: "删除资料" }));
  let confirmation = within(screen.getByRole("dialog", { name: "删除资料" }));
  expect(confirmation.getByText(/已创建的交付链接仍可访问/)).toBeTruthy();
  fireEvent.click(confirmation.getByRole("button", { name: "取消" }));
  expect(libraryApi.deleteArtifact).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "删除资料" }));
  confirmation = within(screen.getByRole("dialog", { name: "删除资料" }));
  fireEvent.click(confirmation.getByRole("button", { name: "确认删除" }));
  expect((await confirmation.findByRole("alert")).textContent).toContain("暂时无法删除");
  expect(screen.getByRole("button", { name: "Brief" })).toBeTruthy();
  expect(screen.getByText("已选 1 项")).toBeTruthy();

  fireEvent.click(confirmation.getByRole("button", { name: "确认删除" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Brief" })).toBeNull());
  expect(libraryApi.deleteArtifact).toHaveBeenCalledTimes(2);
  expect(libraryApi.deleteArtifact).toHaveBeenCalledWith(artifact.id);
  expect(screen.queryByText("已选 1 项")).toBeNull();
  expect(screen.queryByRole("dialog", { name: "删除资料" })).toBeNull();
});

it("uses the library listbox for metadata choices and submits the selected task", async () => {
  const task = { id: "task-2", title: "核对资料", projectTag: "Studio" } as Task;
  vi.mocked(api.snapshot).mockResolvedValue({ ...defaultSnapshot, tasks: [task] });
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.updateArtifact).mockResolvedValue({ ...artifact, taskId: task.id });
  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "Brief" }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑属性" }));
  const dialog = within(screen.getByRole("dialog", { name: "资料库操作" }));
  const linkedTask = dialog.getByRole("combobox", { name: "关联任务" });
  expect(linkedTask.tagName).toBe("BUTTON");
  fireEvent.keyDown(linkedTask, { key: "ArrowDown" });
  fireEvent.keyDown(linkedTask, { key: "End" });
  fireEvent.keyDown(linkedTask, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(libraryApi.updateArtifact).toHaveBeenCalledWith(artifact.id, expect.objectContaining({ taskId: task.id })));
});

it("filters artifacts via sidebar project list, tag chips, and toolbar search clear", async () => {
  const tagDesign = { id: "tag-1", name: "设计稿", createdAt: "", updatedAt: "" };
  const secondVersion = { ...version, id: "v2", fileName: "spec.md" } as LibraryVersionSummary;
  const secondArtifact = {
    ...artifact,
    id: "file-2",
    title: "Spec",
    projectTag: "Mobile",
    taskId: null,
    currentVersionId: secondVersion.id,
    currentVersion: secondVersion,
    tags: [tagDesign],
    versions: [secondVersion],
  } satisfies LibraryArtifactDetail;
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact, secondArtifact]);
  vi.mocked(libraryApi.listTags).mockResolvedValue([tagDesign]);
  render(<LibraryWindow />);

  await screen.findByRole("button", { name: "Brief" });
  expect(screen.getByRole("button", { name: "Spec" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /Mobile/ }));
  expect(screen.queryByRole("button", { name: "Brief" })).toBeNull();
  expect(screen.getByRole("button", { name: "Spec" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /全部项目/ }));
  expect(screen.getByRole("button", { name: "Brief" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "设计稿" }));
  expect(screen.queryByRole("button", { name: "Brief" })).toBeNull();
  expect(screen.getByRole("button", { name: "Spec" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "全部标签" }));
  expect(screen.getByRole("button", { name: "Brief" })).toBeTruthy();

  const search = screen.getByLabelText("搜索资料");
  fireEvent.change(search, { target: { value: "Brief" } });
  expect(screen.queryByRole("button", { name: "Spec" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
  expect(screen.getByRole("button", { name: "Spec" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "管理标签" }));
  expect(screen.getByRole("heading", { name: "管理标签" })).toBeTruthy();
});

function makeFolderFile(content: string, name: string, relativePath: string, type: string): File {
  const file = new File([content], name, { type });
  Object.defineProperty(file, "webkitRelativePath", { value: relativePath, configurable: true });
  return file;
}

it("removes sidebar folder upload button and toggles unified top-right upload menu", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  render(<LibraryWindow />);
  await screen.findByRole("button", { name: "Brief" });

  expect(screen.queryByRole("button", { name: "上传原型文件夹" })).toBeNull();
  expect(screen.queryByRole("menu", { name: "上传方式" })).toBeNull();

  const trigger = screen.getByRole("button", { name: "上传" });
  fireEvent.click(trigger);

  expect(screen.getByRole("menu", { name: "上传方式" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "上传文件" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "上传文件夹" })).toBeTruthy();

  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu", { name: "上传方式" })).toBeNull();

  fireEvent.click(trigger);
  expect(screen.getByRole("menu", { name: "上传方式" })).toBeTruthy();
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("menu", { name: "上传方式" })).toBeNull();
});

it("uploads a folder containing index.html as a single html_files prototype bundle", async () => {
  const htmlVersion = { ...version, id: "v-html", kind: "html", fileName: "index.html" } as LibraryVersionSummary;
  const htmlArtifact = {
    ...artifact,
    id: "file-html",
    title: "proto-demo",
    currentVersionId: htmlVersion.id,
    currentVersion: htmlVersion,
    versions: [htmlVersion],
  } satisfies LibraryArtifactDetail;
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(htmlArtifact);
  vi.mocked(libraryApi.uploadHtmlBundle).mockResolvedValue({ artifact: htmlArtifact, version: htmlVersion });

  render(<LibraryWindow />);
  await screen.findByRole("button", { name: "Brief" });

  const files = [
    makeFolderFile("junk", ".DS_Store", "proto-demo/.DS_Store", "application/octet-stream"),
    makeFolderFile("<h1>Hi</h1>", "index.html", "proto-demo/index.html", "text/html"),
    makeFolderFile("body{}", "app.css", "proto-demo/assets/app.css", "text/css"),
  ];
  fireEvent.change(screen.getByLabelText("上传文件夹"), { target: { files } });

  await waitFor(() => expect(libraryApi.uploadHtmlBundle).toHaveBeenCalledTimes(1));
  expect(libraryApi.uploadSingleFile).not.toHaveBeenCalled();
  const [bundleInput, meta] = vi.mocked(libraryApi.uploadHtmlBundle).mock.calls[0];
  expect("files" in bundleInput).toBe(true);
  if ("files" in bundleInput) {
    expect(bundleInput.bundleName).toBe("proto-demo");
    expect(bundleInput.htmlEntryPath).toBe("index.html");
    expect(bundleInput.files.map((item) => item.path)).toEqual(["assets/app.css", "index.html"]);
  }
  expect(meta).toEqual({ title: "proto-demo" });
});

it("batch-uploads a regular folder containing PDF, Markdown, and image as multiple single artifacts", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.uploadSingleFile).mockResolvedValue({ artifact, version });

  render(<LibraryWindow />);
  await screen.findByRole("button", { name: "Brief" });

  fireEvent.click(screen.getByRole("button", { name: /Studio/ }));

  const pdfFile = makeFolderFile("%PDF-1.7", "report.pdf", "deliverables/report.pdf", "application/pdf");
  const mdFile = makeFolderFile("# notes", "notes.md", "deliverables/docs/notes.md", "text/markdown");
  const pngFile = makeFolderFile("png", "cover.png", "deliverables/cover.png", "image/png");
  const dsStore = makeFolderFile("junk", ".DS_Store", "deliverables/.DS_Store", "application/octet-stream");

  fireEvent.change(screen.getByLabelText("上传文件夹"), {
    target: { files: [dsStore, pdfFile, mdFile, pngFile] },
  });

  await waitFor(() => expect(libraryApi.uploadSingleFile).toHaveBeenCalledTimes(3));
  expect(libraryApi.uploadHtmlBundle).not.toHaveBeenCalled();
  expect(vi.mocked(libraryApi.uploadSingleFile).mock.calls.map(([file, meta]) => [file.name, meta])).toEqual([
    ["cover.png", { projectTag: "Studio" }],
    ["notes.md", { projectTag: "Studio" }],
    ["report.pdf", { projectTag: "Studio" }],
  ]);
  await screen.findByText("已上传 3 个文件");
});

it("shows clear message for empty folder and continues remaining files if one single upload fails", async () => {
  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([artifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(artifact);
  vi.mocked(libraryApi.uploadSingleFile)
    .mockRejectedValueOnce(new Error("网络错误"))
    .mockResolvedValueOnce({ artifact, version });

  render(<LibraryWindow />);
  await screen.findByRole("button", { name: "Brief" });

  const hiddenOnly = makeFolderFile("junk", ".DS_Store", "empty/.DS_Store", "application/octet-stream");
  fireEvent.change(screen.getByLabelText("上传文件夹"), { target: { files: [hiddenOnly] } });
  await screen.findByText("文件夹中没有可上传的文件");

  const first = makeFolderFile("a", "a.pdf", "docs/a.pdf", "application/pdf");
  const second = makeFolderFile("b", "b.md", "docs/b.md", "text/markdown");
  fireEvent.change(screen.getByLabelText("上传文件夹"), { target: { files: [first, second] } });

  await waitFor(() => expect(libraryApi.uploadSingleFile).toHaveBeenCalledTimes(2));
  await screen.findByText(/已上传 1 个文件，1 个文件上传失败/);
});

const sampleTasks: Task[] = [
  {
    id: "task-alpha",
    title: "官网改版评审",
    description: "",
    projectTag: "官网项目",
    priority: "high",
    status: "todo",
    dueDate: null,
    dueTime: null,
    createdAt: "2026-12-01T08:00:00Z",
    updatedAt: "2026-12-04T09:00:00Z",
    completedAt: null,
  },
  {
    id: "task-beta",
    title: "整理季度复盘",
    description: "",
    projectTag: "复盘项目",
    priority: "med",
    status: "completed",
    dueDate: null,
    dueTime: null,
    createdAt: "2026-12-01T08:00:00Z",
    updatedAt: "2026-12-03T09:00:00Z",
    completedAt: "2026-12-03T10:00:00Z",
  },
];

it("renders both file and folder upload buttons in empty state and triggers plan B folder upload", async () => {
  const htmlVersion = { ...version, id: "v-empty-html", kind: "html", fileName: "index.html" } as LibraryVersionSummary;
  const htmlArtifact = {
    ...artifact,
    id: "file-empty-html",
    title: "landing-demo",
    taskId: null,
    projectTag: null,
    currentVersionId: htmlVersion.id,
    currentVersion: htmlVersion,
    versions: [htmlVersion],
  } satisfies LibraryArtifactDetail;
  vi.mocked(libraryApi.listArtifacts).mockResolvedValueOnce([]).mockResolvedValue([htmlArtifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(htmlArtifact);
  vi.mocked(libraryApi.uploadHtmlBundle).mockResolvedValue({ artifact: htmlArtifact, version: htmlVersion });

  render(<LibraryWindow />);
  await screen.findByText("没有符合条件的资料");

  const emptySection = screen.getByLabelText("资料列表");
  const fileBtn = within(emptySection).getByRole("button", { name: "上传文件" });
  const folderBtn = within(emptySection).getByRole("button", { name: "上传文件夹" });
  expect(fileBtn).toBeTruthy();
  expect(folderBtn).toBeTruthy();

  const folderInput = screen.getByLabelText("上传文件夹") as HTMLInputElement;
  const clickSpy = vi.spyOn(folderInput, "click");
  fireEvent.click(folderBtn);
  expect(clickSpy).toHaveBeenCalledTimes(1);

  const files = [
    makeFolderFile("<h1>Landing</h1>", "index.html", "landing-demo/index.html", "text/html"),
    makeFolderFile("body{}", "style.css", "landing-demo/style.css", "text/css"),
  ];
  fireEvent.change(folderInput, { target: { files } });

  await waitFor(() => expect(libraryApi.uploadHtmlBundle).toHaveBeenCalledTimes(1));
  const [bundleInput, meta] = vi.mocked(libraryApi.uploadHtmlBundle).mock.calls[0];
  expect("files" in bundleInput && bundleInput.bundleName).toBe("landing-demo");
  expect(meta).toEqual({ title: "landing-demo" });
});

it("links an artifact to a task via searchable picker, inherits projectTag, jumps to task, and unlinks", async () => {
  const unlinkedArtifact = {
    ...artifact,
    id: "file-unlinked",
    title: "视觉规范",
    projectTag: null,
    taskId: null,
  } satisfies LibraryArtifactDetail;
  const linkedArtifact = {
    ...unlinkedArtifact,
    projectTag: "官网项目",
    taskId: "task-alpha",
  } satisfies LibraryArtifactDetail;
  const unlinkedAfter = {
    ...linkedArtifact,
    taskId: null,
  } satisfies LibraryArtifactDetail;

  vi.mocked(api.snapshot).mockResolvedValue({
    ...defaultSnapshot,
    workflows: { "task-alpha": { state: "working", steps: [] } },
    tasks: sampleTasks,
  } as unknown as Snapshot);
  vi.mocked(libraryApi.listArtifacts)
    .mockResolvedValueOnce([unlinkedArtifact])
    .mockResolvedValueOnce([linkedArtifact])
    .mockResolvedValueOnce([unlinkedAfter]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(unlinkedArtifact);
  vi.mocked(libraryApi.updateArtifact)
    .mockResolvedValueOnce(linkedArtifact)
    .mockResolvedValueOnce(unlinkedAfter);

  render(<LibraryWindow />);
  fireEvent.click(await screen.findByRole("button", { name: "视觉规范" }));
  await screen.findByRole("heading", { name: "视觉规范" });

  fireEvent.click(screen.getByRole("button", { name: "关联任务" }));
  const picker = screen.getByRole("dialog", { name: "选择关联任务" });
  const searchInput = within(picker).getByLabelText("搜索任务");
  fireEvent.change(searchInput, { target: { value: "官网" } });

  expect(within(picker).queryByText("整理季度复盘")).toBeNull();
  const option = within(picker).getByRole("option", { name: /官网改版评审/ });
  expect(option.textContent).toContain("进行中");
  expect(option.textContent).toContain("官网项目");

  fireEvent.click(option);
  await waitFor(() => expect(libraryApi.updateArtifact).toHaveBeenCalledWith("file-unlinked", {
    taskId: "task-alpha",
    projectTag: "官网项目",
  }));

  const detailSection = screen.getByLabelText("资料详情");
  const jumpButton = await within(detailSection).findByRole("button", { name: "官网改版评审" });
  const listSection = screen.getByLabelText("资料列表");
  await within(listSection).findByText("官网改版评审");

  fireEvent.click(jumpButton);
  await waitFor(() => expect(libraryApi.focusTaskFromLibrary).toHaveBeenCalledWith("task-alpha"));

  fireEvent.click(within(detailSection).getByRole("button", { name: "取消关联" }));
  await waitFor(() => expect(libraryApi.updateArtifact).toHaveBeenLastCalledWith("file-unlinked", {
    taskId: null,
  }));
  await within(detailSection).findByRole("button", { name: "关联任务" });
});

it("shows task filter bar with clear button and inherits taskId and task projectTag on upload", async () => {
  vi.mocked(api.snapshot).mockResolvedValue({
    ...defaultSnapshot,
    tasks: sampleTasks,
  } as unknown as Snapshot);
  const taskArtifact = {
    ...artifact,
    id: "file-task",
    title: "评审纪要",
    taskId: "task-alpha",
    projectTag: "官网项目",
  } satisfies LibraryArtifactDetail;
  const otherArtifact = {
    ...artifact,
    id: "file-other",
    title: "其他文档",
    taskId: null,
    projectTag: "Studio",
  } satisfies LibraryArtifactDetail;

  vi.mocked(libraryApi.listArtifacts).mockResolvedValue([taskArtifact, otherArtifact]);
  vi.mocked(libraryApi.getArtifact).mockResolvedValue(taskArtifact);
  vi.mocked(libraryApi.uploadSingleFile).mockResolvedValue({ artifact: taskArtifact, version });

  render(<LibraryWindow />);
  await screen.findByRole("button", { name: "其他文档" });

  state.events.get("library-context")?.({ payload: { taskId: "task-alpha" } });

  const listSection = screen.getByLabelText("资料列表");
  await within(listSection).findByRole("button", { name: "显示全部" });
  expect(within(listSection).queryByRole("button", { name: "其他文档" })).toBeNull();
  expect(within(listSection).getAllByText("官网改版评审").length).toBeGreaterThanOrEqual(1);

  const file = new File(["# notes"], "notes.md", { type: "text/markdown" });
  fireEvent.change(screen.getByLabelText("上传文件"), { target: { files: [file] } });

  await waitFor(() => expect(libraryApi.uploadSingleFile).toHaveBeenCalledWith(file, {
    taskId: "task-alpha",
    projectTag: "官网项目",
  }));

  fireEvent.click(within(listSection).getByRole("button", { name: "显示全部" }));
  await screen.findByRole("button", { name: "其他文档" });
});
