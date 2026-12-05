import { invoke } from "@tauri-apps/api/core";
import { compressUploadImage } from "./upload-image";
import type {
  CompleteLibraryUploadRequest,
  CompleteLibraryUploadResponse,
  CreateLibraryDeliveryRequest,
  DroppedLocalEntry,
  InitLibraryUploadRequest,
  InitLibraryUploadResponse,
  LibraryArtifactDetail,
  LibraryArtifactsListQuery,
  LibraryArtifactsListResponse,
  LibraryArtifactSummary,
  LibraryDeliveriesListResponse,
  LibraryDeliverySummary,
  LibraryDirectUploadTarget,
  LibraryFetchedPreview,
  LibraryHtmlBundleInput,
  LibraryRuntimeInfo,
  LibraryStorageConfigResponse,
  LibraryTag,
  LibraryUploadMetadata,
  LibraryVersionSummary,
  LibraryWindowFilter,
  RestoreLibraryVersionResponse,
  TestLibraryStorageConfigRequest,
  TestLibraryStorageConfigResponse,
  UpdateLibraryArtifactRequest,
  UpdateLibraryStorageConfigRequest,
} from "./types";

const LIBRARY_PREFIX = "/task-sprite/library";
const STORAGE_CONFIG = `${LIBRARY_PREFIX}/storage-config`;

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

function libraryRequest<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  return invoke<T>("library_request", {
    method,
    path,
    body: body === undefined ? null : body,
  });
}

export function buildSandboxUrl(apiBase: string, previewUrl: string): string {
  const trimmedPreview = previewUrl.trim();
  if (/^https?:\/\//i.test(trimmedPreview)) {
    return trimmedPreview;
  }
  const base = apiBase.trim().replace(/\/+$/, "");
  const suffix = trimmedPreview.startsWith("/") ? trimmedPreview : `/${trimmedPreview}`;
  return `${base}${suffix}`;
}

export function buildShareUrl(publicShareBase: string, token: string): string {
  const base = publicShareBase.trim().replace(/\/+$/, "");
  const cleanToken = token.trim().replace(/^\/+/, "");
  return `${base}/${encodeURIComponent(cleanToken)}`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(""));
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const bytes = base64ToBytes(base64);
  return new Blob([bytes.buffer as ArrayBuffer], { type: mimeType || "application/octet-stream" });
}

export function base64ToFile(base64: string, fileName: string, mimeType: string): File {
  const bytes = base64ToBytes(base64);
  return new File([bytes.buffer as ArrayBuffer], fileName, {
    type: mimeType || "application/octet-stream",
  });
}

async function fileToBytes(file: File): Promise<Uint8Array> {
  const buffer = await file.arrayBuffer();
  return new Uint8Array(buffer);
}

function buildMultipartBody(
  fields: Record<string, string>,
  fileName: string,
  mimeType: string,
  fileBytes: Uint8Array,
): { body: Uint8Array; contentType: string } {
  const boundary = `----TaskSpriteLibrary${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];

  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key.replace(/"/g, '\\"')}"\r\n\r\n${value}\r\n`,
      ),
    );
  }

  const safeName = fileName.replace(/[\r\n"]/g, "_");
  const safeType = mimeType || "application/octet-stream";
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${safeType}\r\n\r\n`,
    ),
  );
  chunks.push(fileBytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

  const totalLength = chunks.reduce((sum, part) => sum + part.length, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of chunks) {
    combined.set(part, offset);
    offset += part.length;
  }
  return {
    body: combined,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function uploadToDirectTarget(
  target: LibraryDirectUploadTarget,
  file: File,
): Promise<unknown> {
  const bytes = await fileToBytes(file);
  if (target.method === "POST" && target.fields && Object.keys(target.fields).length > 0) {
    const { body, contentType } = buildMultipartBody(
      target.fields,
      file.name,
      file.type || "application/octet-stream",
      bytes,
    );
    return invoke<unknown>("library_upload_binary", {
      method: "POST",
      urlOrPath: target.url,
      bytesBase64: bytesToBase64(body),
      filePath: null,
      headers: {
        ...(target.headers ?? {}),
        "Content-Type": contentType,
      },
    });
  }

  const headers: Record<string, string> = { ...(target.headers ?? {}) };
  if (!headers["Content-Type"] && file.type) {
    headers["Content-Type"] = file.type;
  }
  return invoke<unknown>("library_upload_binary", {
    method: target.method,
    urlOrPath: target.url,
    bytesBase64: bytesToBase64(bytes),
    filePath: null,
    headers: Object.keys(headers).length > 0 ? headers : null,
  });
}

function normalizeRelativePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .trim();
}

function encodeRelativePath(relativePath: string): string {
  return normalizeRelativePath(relativePath)
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function detectHtmlEntryPath(paths: string[], preferred?: string): string | undefined {
  if (preferred) {
    const cleanPreferred = normalizeRelativePath(preferred);
    if (paths.includes(cleanPreferred)) return cleanPreferred;
  }
  const exactIndex = paths.find((p) => p.toLowerCase() === "index.html" || p.toLowerCase() === "index.htm");
  if (exactIndex) return exactIndex;
  const nestedIndex = paths.find((p) => /(?:^|\/)index\.html?$/i.test(p));
  if (nestedIndex) return nestedIndex;
  return paths.find((p) => /\.html?$/i.test(p));
}

export function getRuntimeInfo(): Promise<LibraryRuntimeInfo> {
  return invoke<LibraryRuntimeInfo>("library_runtime_info");
}

function getStorageConfig(): Promise<LibraryStorageConfigResponse> {
  return libraryRequest("GET", STORAGE_CONFIG);
}

function updateStorageConfig(request: UpdateLibraryStorageConfigRequest): Promise<LibraryStorageConfigResponse> {
  return libraryRequest("PUT", STORAGE_CONFIG, request);
}

function testStorageConfig(request: TestLibraryStorageConfigRequest): Promise<TestLibraryStorageConfigResponse> {
  return libraryRequest("POST", `${STORAGE_CONFIG}/test`, request);
}

function resetStorageConfig(): Promise<LibraryStorageConfigResponse> {
  return libraryRequest("DELETE", STORAGE_CONFIG);
}

export async function listTags(): Promise<LibraryTag[]> {
  const response = await libraryRequest<{ tags: LibraryTag[] }>("GET", `${LIBRARY_PREFIX}/tags`);
  return response.tags ?? [];
}

export function createTag(name: string): Promise<LibraryTag> {
  return libraryRequest<LibraryTag>("POST", `${LIBRARY_PREFIX}/tags`, { name });
}

export function renameTag(tagId: string, name: string): Promise<LibraryTag> {
  return libraryRequest<LibraryTag>("PATCH", `${LIBRARY_PREFIX}/tags/${enc(tagId)}`, { name });
}

export function deleteTag(tagId: string): Promise<{ deleted: true; id: string }> {
  return libraryRequest<{ deleted: true; id: string }>("DELETE", `${LIBRARY_PREFIX}/tags/${enc(tagId)}`);
}

export async function listArtifacts(
  query?: LibraryArtifactsListQuery,
): Promise<LibraryArtifactSummary[]> {
  const params = new URLSearchParams();
  if (query?.projectTag) params.set("projectTag", query.projectTag);
  if (query?.tagId) params.set("tagId", query.tagId);
  if (query?.taskId) params.set("taskId", query.taskId);
  if (query?.q) params.set("q", query.q);
  if (query?.includeDeleted) params.set("includeDeleted", "true");
  const qs = params.toString();
  const path = qs ? `${LIBRARY_PREFIX}/artifacts?${qs}` : `${LIBRARY_PREFIX}/artifacts`;
  const response = await libraryRequest<LibraryArtifactsListResponse>("GET", path);
  return response.artifacts ?? [];
}

export function getArtifact(artifactId: string): Promise<LibraryArtifactDetail> {
  return libraryRequest<LibraryArtifactDetail>("GET", `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}`);
}

export function updateArtifact(
  artifactId: string,
  patch: UpdateLibraryArtifactRequest,
): Promise<LibraryArtifactDetail> {
  return libraryRequest<LibraryArtifactDetail>(
    "PATCH",
    `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}`,
    patch,
  );
}

export function deleteArtifact(
  artifactId: string,
): Promise<{ deleted: true; id: string; deletedAt: string }> {
  return libraryRequest<{ deleted: true; id: string; deletedAt: string }>(
    "DELETE",
    `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}`,
  );
}

export function initUpload(request: InitLibraryUploadRequest): Promise<InitLibraryUploadResponse> {
  return libraryRequest<InitLibraryUploadResponse>("POST", `${LIBRARY_PREFIX}/uploads/init`, request);
}

export function completeUpload(
  versionId: string,
  request?: CompleteLibraryUploadRequest,
): Promise<CompleteLibraryUploadResponse> {
  return libraryRequest<CompleteLibraryUploadResponse>(
    "POST",
    `${LIBRARY_PREFIX}/uploads/${enc(versionId)}/complete`,
    request ?? {},
  );
}

export function abortUpload(
  versionId: string,
): Promise<{ aborted: true; versionId: string; artifactId: string }> {
  return libraryRequest<{ aborted: true; versionId: string; artifactId: string }>(
    "POST",
    `${LIBRARY_PREFIX}/uploads/${enc(versionId)}/abort`,
    {},
  );
}

export async function uploadSingleFile(
  file: File,
  metadata?: LibraryUploadMetadata,
): Promise<CompleteLibraryUploadResponse> {
  const uploadFile = await compressUploadImage(file);
  const init = await initUpload({
    artifactId: metadata?.artifactId,
    title: metadata?.title,
    description: metadata?.description,
    projectTag: metadata?.projectTag,
    taskId: metadata?.taskId,
    tagIds: metadata?.tagIds,
    note: metadata?.note,
    fileName: uploadFile.name,
    mimeType: uploadFile.type || undefined,
    sizeBytes: uploadFile.size,
    uploadMode: "single",
  });

  try {
    await uploadToDirectTarget(init.contentUpload, uploadFile);
    return await completeUpload(init.versionId);
  } catch (error) {
    await abortUpload(init.versionId).catch(() => undefined);
    throw error;
  }
}

export async function uploadHtmlBundle(
  input: LibraryHtmlBundleInput,
  metadata?: LibraryUploadMetadata,
): Promise<CompleteLibraryUploadResponse> {
  if ("zipFile" in input) {
    const { zipFile, htmlEntryPath } = input;
    const init = await initUpload({
      artifactId: metadata?.artifactId,
      title: metadata?.title,
      description: metadata?.description,
      projectTag: metadata?.projectTag,
      taskId: metadata?.taskId,
      tagIds: metadata?.tagIds,
      note: metadata?.note,
      fileName: zipFile.name,
      mimeType: zipFile.type || "application/zip",
      kind: "html",
      sizeBytes: zipFile.size,
      uploadMode: "html_zip",
      htmlEntryPath,
    });

    try {
      await uploadToDirectTarget(init.contentUpload, zipFile);
      return await completeUpload(init.versionId, htmlEntryPath ? { htmlEntryPath } : undefined);
    } catch (error) {
      await abortUpload(init.versionId).catch(() => undefined);
      throw error;
    }
  }

  if (input.files.length === 0) {
    throw new Error("请至少选择一个 HTML 原型文件");
  }
  const paths = input.files.map((item) => normalizeRelativePath(item.path || item.file.name));
  const entryPath = detectHtmlEntryPath(paths, input.htmlEntryPath);
  if (!entryPath) {
    throw new Error("所选文件夹或文件列表中未找到 .html / .htm 入口文件");
  }

  const normalizedFiles = [];
  for (const [index, item] of input.files.entries()) {
    const file = await compressUploadImage(item.file, true);
    normalizedFiles.push({ path: paths[index], file, mimeType: (file === item.file ? item.mimeType : undefined) || file.type || undefined });
  }

  const entryFile = normalizedFiles.find((f) => f.path === entryPath);
  const totalBytes = normalizedFiles.reduce((sum, item) => sum + item.file.size, 0);
  const bundleFileName = input.bundleName || entryPath.split("/").pop() || "index.html";

  const init = await initUpload({
    artifactId: metadata?.artifactId,
    title: metadata?.title,
    description: metadata?.description,
    projectTag: metadata?.projectTag,
    taskId: metadata?.taskId,
    tagIds: metadata?.tagIds,
    note: metadata?.note,
    fileName: bundleFileName,
    mimeType: entryFile?.mimeType || "text/html",
    kind: "html",
    sizeBytes: totalBytes,
    uploadMode: "html_files",
    htmlEntryPath: entryPath,
    assets: normalizedFiles.map((item) => ({
      path: item.path,
      mimeType: item.mimeType,
      sizeBytes: item.file.size,
    })),
  });

  try {
    const assetBase = (
      init.assetUploadBaseUrl ?? `${LIBRARY_PREFIX}/uploads/${enc(init.versionId)}/assets`
    ).replace(/\/+$/, "");

    for (const item of normalizedFiles) {
      const bytes = await fileToBytes(item.file);
      const targetPath = `${assetBase}/${encodeRelativePath(item.path)}`;
      const headers: Record<string, string> = {};
      if (item.mimeType) {
        headers["Content-Type"] = item.mimeType;
      }
      await invoke<unknown>("library_upload_binary", {
        method: "PUT",
        urlOrPath: targetPath,
        bytesBase64: bytesToBase64(bytes),
        filePath: null,
        headers: Object.keys(headers).length > 0 ? headers : null,
      });
    }

    return await completeUpload(init.versionId, { htmlEntryPath: entryPath });
  } catch (error) {
    await abortUpload(init.versionId).catch(() => undefined);
    throw error;
  }
}

export function fetchPreview(
  artifactId: string,
  versionId: string,
  options?: { meta?: boolean; mode?: "raw" },
): Promise<LibraryFetchedPreview> {
  const params = new URLSearchParams();
  if (options?.meta) params.set("meta", "1");
  if (options?.mode) params.set("mode", options.mode);
  const qs = params.toString();
  const basePath = `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/preview`;
  const path = qs ? `${basePath}?${qs}` : basePath;
  return invoke<LibraryFetchedPreview>("library_fetch_binary", { path });
}

export function retryPreview(
  artifactId: string,
  versionId: string,
): Promise<LibraryVersionSummary> {
  return libraryRequest<LibraryVersionSummary>(
    "POST",
    `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/retry-preview`,
    {},
  );
}

export function saveOriginal(
  artifactId: string,
  versionId: string,
  suggestedName: string,
): Promise<string | null> {
  const path = `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/original`;
  return invoke<string | null>("library_save_original", { path, suggestedName });
}

export function restoreVersion(
  artifactId: string,
  versionId: string,
  note?: string | null,
): Promise<RestoreLibraryVersionResponse> {
  return libraryRequest<RestoreLibraryVersionResponse>(
    "POST",
    `${LIBRARY_PREFIX}/artifacts/${enc(artifactId)}/versions/${enc(versionId)}/restore`,
    note === undefined ? {} : { note },
  );
}

export async function listDeliveries(): Promise<LibraryDeliverySummary[]> {
  const response = await libraryRequest<LibraryDeliveriesListResponse>(
    "GET",
    `${LIBRARY_PREFIX}/deliveries`,
  );
  return response.deliveries ?? [];
}

export function createDelivery(
  request: CreateLibraryDeliveryRequest,
): Promise<LibraryDeliverySummary> {
  return libraryRequest<LibraryDeliverySummary>("POST", `${LIBRARY_PREFIX}/deliveries`, request);
}

export function revokeDelivery(deliveryId: string): Promise<LibraryDeliverySummary> {
  return libraryRequest<LibraryDeliverySummary>(
    "POST",
    `${LIBRARY_PREFIX}/deliveries/${enc(deliveryId)}/revoke`,
    {},
  );
}

export function readDroppedPaths(paths: string[]): Promise<DroppedLocalEntry[]> {
  return invoke<DroppedLocalEntry[]>("library_read_dropped_paths", { paths });
}

export function openLibraryWindow(filter?: LibraryWindowFilter | null): Promise<void> {
  return invoke<void>("open_library_window", { filter: filter ?? null });
}

export function isLibraryWindowOpen(): Promise<boolean> {
  return invoke<boolean>("is_library_window_open");
}

export function focusTaskFromLibrary(taskId: string): Promise<void> {
  return invoke<void>("focus_task_from_library", { taskId });
}

export const libraryApi = {
  getRuntimeInfo,
  getStorageConfig,
  updateStorageConfig,
  testStorageConfig,
  resetStorageConfig,
  listTags,
  createTag,
  renameTag,
  deleteTag,
  listArtifacts,
  getArtifact,
  updateArtifact,
  deleteArtifact,
  initUpload,
  completeUpload,
  abortUpload,
  uploadSingleFile,
  uploadHtmlBundle,
  fetchPreview,
  retryPreview,
  saveOriginal,
  restoreVersion,
  listDeliveries,
  createDelivery,
  revokeDelivery,
  readDroppedPaths,
  openLibraryWindow,
  isLibraryWindowOpen,
  focusTaskFromLibrary,
  buildSandboxUrl,
  buildShareUrl,
};
