const imageTypes: Readonly<Record<string, string>> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", bmp: "image/bmp", avif: "image/avif",
};
const rasterTypes = new Set(Object.values(imageTypes));
const maxEdge = 2560;
const defaultFileLimit = 5 * 1024 * 1024;

async function isAnimated(file: File, type: string): Promise<boolean> {
  if (type === "image/webp") {
    const header = new Uint8Array(await file.slice(0, 21).arrayBuffer());
    return new TextDecoder().decode(header.subarray(8, 16)) === "WEBPVP8X" && Boolean(header[20] & 0x02);
  }
  if (type === "image/png") {
    const chunks = new DataView(await file.arrayBuffer());
    for (let offset = 8; offset + 12 <= chunks.byteLength;) {
      const chunk = chunks.getUint32(offset + 4);
      if (chunk === 0x6163544c) return true; // acTL precedes the first IDAT in an animated PNG.
      if (chunk === 0x49444154) break;
      offset += 12 + chunks.getUint32(offset);
    }
  }
  if (type === "image/avif") {
    const header = new DataView(await file.slice(0, 8).arrayBuffer());
    if (header.byteLength < 8 || header.getUint32(4) !== 0x66747970) return true;
    const length = header.getUint32(0);
    if (length < 16 || length > file.size) return true;
    const brands = new DataView(await file.slice(0, length).arrayBuffer());
    for (let offset = 8; offset + 4 <= length; offset = offset === 8 ? 16 : offset + 4) {
      if (brands.getUint32(offset) === 0x61766973) return true; // The avis brand denotes an AVIF sequence.
    }
  }
  return false;
}

export async function compressUploadImage(file: File, keepFormat = false): Promise<File> {
  const suffix = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  const type = file.type.startsWith("image/") ? file.type : imageTypes[suffix];
  if (!rasterTypes.has(type) || (keepFormat && (type === "image/bmp" || type === "image/avif"))) return file;
  if (await isAnimated(file, type)) return file;

  const source = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const format = keepFormat || type === "image/jpeg" ? type : "image/webp";
    async function encode(scale: number): Promise<Blob> {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const encoded = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, format, 0.86));
      if (!encoded?.size) throw new Error("Image encoding failed");
      return encoded;
    }
    let scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
    let encoded = await encode(scale);
    for (let attempt = 0; !keepFormat && encoded.size > defaultFileLimit && attempt < 2; attempt += 1) {
      scale *= Math.min(0.85, 0.95 * Math.sqrt(defaultFileLimit / encoded.size));
      encoded = await encode(scale);
    }
    if (encoded.size >= file.size || (keepFormat && encoded.type !== type)) return file;
    const name = encoded.type === type
      ? file.name
      : `${file.name.replace(/\.[^.]+$/, "")}.${encoded.type.split("/")[1]}`;
    return new File([encoded], name, { type: encoded.type, lastModified: file.lastModified });
  } catch {
    throw new Error(`无法压缩图片「${file.name}」。请检查文件，或另存为 JPEG / PNG 后重试。`);
  } finally {
    URL.revokeObjectURL(source);
    canvas.width = 0;
    canvas.height = 0;
  }
}
