// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { uploadHtmlBundle, uploadSingleFile } from "./api";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const drawImage = vi.fn();
const toBlob = vi.fn();
const canvas = { width: 0, height: 0, toBlob, getContext: () => ({ drawImage }) };
const createElement = vi.fn(() => canvas);
const initBody = () => vi.mocked(invoke).mock.calls.find(([, args]) =>
  (args as { path?: string }).path?.endsWith("/uploads/init"),
)?.[1] as { body: Record<string, unknown> };
const uploadArgs = () => vi.mocked(invoke).mock.calls.find(([command]) => command === "library_upload_binary")?.[1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("document", { createElement });
  vi.stubGlobal("Image", class { naturalWidth = 3840; naturalHeight = 1920; async decode() {} });
  vi.mocked(invoke).mockImplementation(async (_command, args) =>
    (args as { path?: string }).path?.endsWith("/uploads/init")
      ? { versionId: "v1", contentUpload: { method: "PUT", url: "/upload" } } : {});
  toBlob.mockImplementation((done: BlobCallback, type: string) => done(new Blob(["smaller"], { type })));
});

afterEach(() => vi.unstubAllGlobals());

it("compresses a photograph before quota checks and uploads the same bytes it declared", async () => {
  await uploadSingleFile(new File(["original photo"], "photo.jpg", { type: "image/jpeg" }));
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2560, 1280);
  expect(initBody().body).toMatchObject({ fileName: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 7 });
  expect(uploadArgs()).toMatchObject({ bytesBase64: btoa("smaller"), headers: { "Content-Type": "image/jpeg" } });
});

it("sends the encoder's actual format and keeps a smaller original", async () => {
  const makePhoto = (data: string) => new File([data], "photo.bmp", { type: "image/bmp" });
  toBlob.mockImplementationOnce((done: BlobCallback) => done(new Blob(["smaller"], { type: "image/png" })));
  await uploadSingleFile(makePhoto("original bitmap"));
  expect(initBody().body).toMatchObject({ fileName: "photo.png", mimeType: "image/png", sizeBytes: 7 });
  vi.mocked(invoke).mockClear();
  await uploadSingleFile(makePhoto("tiny"));
  expect(initBody().body).toMatchObject({ fileName: "photo.bmp", mimeType: "image/bmp", sizeBytes: 4 });
});

it("resizes again when the WebView's PNG fallback exceeds the default per-file quota", async () => {
  const size = 6 * 1024 * 1024;
  toBlob.mockImplementationOnce((done: BlobCallback) => done(new Blob([new Uint8Array(size)], { type: "image/png" })));
  await uploadSingleFile(new File([new Uint8Array(size + 1)], "screen.bmp", { type: "image/bmp" }));
  expect(drawImage).toHaveBeenCalledTimes(2);
  expect(drawImage.mock.calls[1][3]).toBeLessThan(drawImage.mock.calls[0][3]);
  expect(initBody().body).toMatchObject({ sizeBytes: 7 });
});

it("keeps documents and animated images intact", async () => {
  for (const [fileName, mimeType] of [["report.pdf", "application/pdf"], ["motion.gif", "image/gif"]]) {
    vi.mocked(invoke).mockClear();
    await uploadSingleFile(new File(["original"], fileName, { type: mimeType }));
    expect(initBody().body).toMatchObject({ fileName, mimeType, sizeBytes: 8 });
    expect(uploadArgs()).toMatchObject({ bytesBase64: btoa("original") });
  }
  expect(createElement).not.toHaveBeenCalled();
});

it("preserves animated PNG and WebP even when the picker reports the static MIME type", async () => {
  const png = new Uint8Array(24);
  png.set(new TextEncoder().encode("acTL"), 12);
  const webp = new Uint8Array(21);
  webp.set(new TextEncoder().encode("WEBPVP8X"), 8);
  webp[20] = 2;
  for (const file of [new File([png], "motion.png", { type: "image/png" }), new File([webp], "motion.webp", { type: "image/webp" })]) {
    vi.mocked(invoke).mockClear();
    await uploadSingleFile(file);
    expect(initBody().body).toMatchObject({ fileName: file.name, mimeType: file.type, sizeBytes: file.size });
  }
  expect(createElement).not.toHaveBeenCalled();
});

it("optimizes a loose HTML asset without changing the URL in the prototype", async () => {
  const page = new File(["index"], "index.html", { type: "text/html" });
  const photo = new File(["original photo"], "photo.jpg", { type: "image/jpeg" });
  await uploadHtmlBundle({ files: [{ path: "index.html", file: page }, { path: "images/photo.jpg", file: photo }] });
  expect(initBody().body).toMatchObject({ sizeBytes: 12, assets: [
    { path: "index.html", sizeBytes: 5 }, { path: "images/photo.jpg", mimeType: "image/jpeg", sizeBytes: 7 },
  ] });
  expect(invoke).toHaveBeenCalledWith("library_upload_binary", expect.objectContaining({
    urlOrPath: expect.stringMatching(/assets\/images\/photo\.jpg$/), bytesBase64: btoa("smaller"),
  }));
});
