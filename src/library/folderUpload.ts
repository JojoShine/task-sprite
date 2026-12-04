const DOCUMENT_EXTENSIONS = new Set([
  "docx",
  "xlsx",
  "pptx",
  "pdf",
  "md",
  "markdown",
]);

const WEB_STATIC_EXTENSIONS = new Set([
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "json",
  "map",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "avif",
  "svg",
  "ico",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "wasm",
  "xml",
  "txt",
  "csv",
  "webmanifest",
  "mp3",
  "mp4",
  "webm",
  "ogg",
  "wav",
]);

export interface FolderFileEntry {
  file: File;
  relativePath: string;
}

export type FolderUploadPlan =
  | { kind: "empty" }
  | {
      kind: "html_files";
      bundleName?: string;
      entryPath: string;
      assets: Array<{ file: File; path: string; mimeType?: string }>;
    }
  | {
      kind: "single_batch";
      files: FolderFileEntry[];
    };

export function shouldSkipEntryName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    name.startsWith(".") ||
    name === "__MACOSX" ||
    lower === "thumbs.db" ||
    lower === "desktop.ini"
  );
}

function normalizeRelativePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\/+/g, "/")
    .trim();
}

function getBasename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function getExtensionLower(path: string): string {
  const base = getBasename(path);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function isHtmlPath(path: string): boolean {
  const ext = getExtensionLower(path);
  return ext === "html" || ext === "htm";
}

function isIndexHtmlName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "index.html" || lower === "index.htm";
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function detectRootOrCommonRootIndex(paths: string[]): string | undefined {
  const rootHtml = paths.find((p) => !p.includes("/") && p.toLowerCase() === "index.html");
  if (rootHtml) return rootHtml;
  const rootHtm = paths.find((p) => !p.includes("/") && p.toLowerCase() === "index.htm");
  if (rootHtm) return rootHtm;

  if (paths.length === 0 || !paths.every((p) => p.includes("/"))) {
    return undefined;
  }
  const commonRoot = paths[0].slice(0, paths[0].indexOf("/"));
  if (!commonRoot || !paths.every((p) => p.startsWith(`${commonRoot}/`))) {
    return undefined;
  }

  const commonPrefix = `${commonRoot}/`;
  const subHtml = paths.find((p) => {
    const rest = p.slice(commonPrefix.length);
    return !rest.includes("/") && rest.toLowerCase() === "index.html";
  });
  if (subHtml) return subHtml;
  return paths.find((p) => {
    const rest = p.slice(commonPrefix.length);
    return !rest.includes("/") && rest.toLowerCase() === "index.htm";
  });
}

function detectFallbackHtmlEntryPath(paths: string[]): string | undefined {
  const rootAnyHtml = paths.find((p) => !p.includes("/") && isHtmlPath(p));
  if (rootAnyHtml) return rootAnyHtml;
  const nestedIndex = paths.find((p) => isIndexHtmlName(getBasename(p)));
  if (nestedIndex) return nestedIndex;
  return paths.find(isHtmlPath);
}

export function hasIgnoredPathSegment(relativePath: string): boolean {
  const segments = normalizeRelativePath(relativePath).split("/").filter(Boolean);
  if (segments.length === 0) return true;
  return segments.some(shouldSkipEntryName);
}

export function classifyFolderUpload(files: File[], explicitBundleName?: string): FolderUploadPlan {
  let detectedRootName = explicitBundleName;
  const validEntries: FolderFileEntry[] = [];

  for (const file of files) {
    const rawRel = normalizeRelativePath(file.webkitRelativePath || "");
    let relativePath: string;
    if (rawRel.includes("/")) {
      const slash = rawRel.indexOf("/");
      if (!detectedRootName) {
        detectedRootName = rawRel.slice(0, slash);
      }
      relativePath = normalizeRelativePath(rawRel.slice(slash + 1));
    } else {
      relativePath = normalizeRelativePath(file.name);
    }

    if (!relativePath || hasIgnoredPathSegment(relativePath)) {
      continue;
    }

    validEntries.push({ file, relativePath });
  }

  validEntries.sort((a, b) => comparePaths(a.relativePath, b.relativePath));

  if (validEntries.length === 0) {
    return { kind: "empty" };
  }

  const paths = validEntries.map((item) => item.relativePath);
  const rootOrCommonIndex = detectRootOrCommonRootIndex(paths);
  if (rootOrCommonIndex) {
    return {
      kind: "html_files",
      bundleName: detectedRootName,
      entryPath: rootOrCommonIndex,
      assets: validEntries.map((item) => ({
        file: item.file,
        path: item.relativePath,
        mimeType: item.file.type || undefined,
      })),
    };
  }

  const hasHtml = paths.some(isHtmlPath);
  const hasDocument = paths.some((p) => DOCUMENT_EXTENSIONS.has(getExtensionLower(p)));
  const allWebStatic = paths.every((p) => WEB_STATIC_EXTENSIONS.has(getExtensionLower(p)));

  if (hasHtml && !hasDocument && allWebStatic) {
    const entryPath = detectFallbackHtmlEntryPath(paths);
    if (entryPath) {
      return {
        kind: "html_files",
        bundleName: detectedRootName,
        entryPath,
        assets: validEntries.map((item) => ({
          file: item.file,
          path: item.relativePath,
          mimeType: item.file.type || undefined,
        })),
      };
    }
  }

  return {
    kind: "single_batch",
    files: validEntries,
  };
}
