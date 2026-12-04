use crate::{store::Result, sync_credentials::{self, Credential}, sync_http};
use reqwest::Method;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, io::Read, path::Path, time::Duration};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

const LIBRARY_PREFIX: &str = "/task-sprite/library/";
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;
const MAX_BINARY_BYTES: usize = 64 * 1024 * 1024;
const MAX_DROPPED_DIR_FILES: usize = 200;
const MAX_DROPPED_FILE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_DROPPED_TOTAL_BYTES: u64 = 50 * 1024 * 1024;
const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DroppedLocalFile {
    pub relative_path: String,
    pub mime_type: String,
    pub size_bytes: u64,
    pub base64_data: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DroppedLocalEntry {
    pub mode: String,
    pub name: String,
    pub entry_path: Option<String>,
    pub files: Vec<DroppedLocalFile>,
}

pub fn api_base() -> &'static str {
    sync_http::BASE.strip_suffix("/task-sprite").unwrap_or(sync_http::BASE)
}

pub fn public_share_base() -> String {
    if let Ok(value) = std::env::var("TASK_SPRITE_PUBLIC_SHARE_BASE") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    #[cfg(any(debug_assertions, feature = "local-sync"))]
    { "http://127.0.0.1:4173/share/".into() }
    #[cfg(not(any(debug_assertions, feature = "local-sync")))]
    { "https://tbtparent.me/task-sprite/share/".into() }
}

pub fn runtime_info() -> Value {
    json!({
        "apiBase": api_base(),
        "publicShareBase": public_share_base(),
    })
}

fn validate_library_path(path: &str) -> Result<String> {
    if !path.starts_with(LIBRARY_PREFIX)
        || path.contains("://")
        || path.contains('\\')
        || path.bytes().any(|b| b <= 0x1F || b == 0x7F)
    {
        return Err("无效的资料库接口路径".into());
    }
    let route = path.split('?').next().unwrap_or(path);
    if route.split('/').any(|seg| seg == "..") {
        return Err("无效的资料库接口路径".into());
    }
    Ok(format!("{}{}", api_base(), path))
}

fn resolve_upload_target(url_or_path: &str) -> Result<(String, bool)> {
    if url_or_path.starts_with(LIBRARY_PREFIX) {
        return Ok((validate_library_path(url_or_path)?, true));
    }
    if (url_or_path.starts_with("https://") || url_or_path.starts_with("http://"))
        && !url_or_path.bytes().any(|b| b <= 0x1F || b == 0x7F)
    {
        return Ok((url_or_path.to_string(), false));
    }
    Err("无效的上传目标地址".into())
}

fn build_client(timeout_secs: u64) -> Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法初始化资料库网络连接".into())
}

fn require_credential() -> Result<Credential> {
    sync_credentials::read()?.ok_or_else(|| "请先在设置中激活授权后使用资料库".into())
}

fn parse_method(method: &str, allowed: &[&str]) -> Result<Method> {
    let upper = method.trim().to_ascii_uppercase();
    if !allowed.contains(&upper.as_str()) {
        return Err(format!("不支持的请求方法：{method}"));
    }
    Method::from_bytes(upper.as_bytes()).map_err(|_| format!("无效的请求方法：{method}"))
}

fn read_bounded(response: reqwest::blocking::Response, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    response
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "资料库响应读取失败")?;
    if bytes.len() > limit {
        return Err("资料库响应体积超出限制".into());
    }
    Ok(bytes)
}

fn extract_error(status: u16, body: &[u8]) -> String {
    if let Ok(value) = serde_json::from_slice::<Value>(body) {
        if status == 409 {
            if let Some(code @ ("LIBRARY_STORAGE_CONFIG_IN_USE" | "LIBRARY_STORAGE_LOCATION_IN_USE")) =
                value.get("code").and_then(Value::as_str)
            {
                return code.to_string();
            }
        }
        if let Some(msg) = value
            .get("message")
            .or_else(|| value.get("error"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return msg.to_string();
        }
    }
    format!("资料库服务请求失败（{status}）")
}

pub fn json_request(
    _app: &tauri::AppHandle,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value> {
    let url = validate_library_path(&path)?;
    let method = parse_method(&method, &["GET", "POST", "PUT", "PATCH", "DELETE"])?;
    let cred = require_credential()?;
    let client = build_client(30)?;
    let mut req = client
        .request(method, url)
        .bearer_auth(&cred.token)
        .header("X-Task-Sprite-Account", &cred.account);
    if let Some(payload) = body {
        req = req.json(&payload);
    }
    let response = req.send().map_err(|_| "资料库服务暂时无法连接")?;
    let status = response.status();
    let bytes = read_bounded(response, MAX_JSON_BYTES)?;
    if !status.is_success() {
        return Err(extract_error(status.as_u16(), &bytes));
    }
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(json!({}));
    }
    serde_json::from_slice(&bytes).map_err(|_| "资料库响应解析失败".into())
}

pub fn upload_binary(
    _app: &tauri::AppHandle,
    method: String,
    url_or_path: String,
    bytes_base64: Option<String>,
    file_path: Option<String>,
    headers: Option<BTreeMap<String, String>>,
) -> Result<Value> {
    let (url, attach_device_auth) = resolve_upload_target(&url_or_path)?;
    let method = parse_method(&method, &["PUT", "POST", "PATCH"])?;
    let payload = if let Some(fp) = file_path {
        std::fs::read(&fp).map_err(|e| format!("读取本地文件失败：{e}"))?
    } else if let Some(b64) = bytes_base64 {
        base64_decode(&b64)?
    } else {
        return Err("缺少待上传的文件内容".into());
    };
    let client = build_client(120)?;
    let mut req = client.request(method, url);
    if attach_device_auth {
        let cred = require_credential()?;
        req = req
            .bearer_auth(&cred.token)
            .header("X-Task-Sprite-Account", &cred.account);
    }
    if let Some(extra) = headers {
        for (k, v) in extra {
            req = req.header(&k, &v);
        }
    }
    let response = req.body(payload).send().map_err(|_| "上传文件失败，请检查网络连接")?;
    let status = response.status();
    let bytes = read_bounded(response, MAX_JSON_BYTES)?;
    if !status.is_success() {
        return Err(extract_error(status.as_u16(), &bytes));
    }
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(json!({ "ok": true }));
    }
    Ok(serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({ "ok": true })))
}

pub fn fetch_preview_or_binary(_app: &tauri::AppHandle, path: String) -> Result<Value> {
    let url = validate_library_path(&path)?;
    let cred = require_credential()?;
    let client = build_client(60)?;
    let response = client
        .get(url)
        .bearer_auth(&cred.token)
        .header("X-Task-Sprite-Account", &cred.account)
        .send()
        .map_err(|_| "获取资料库内容失败")?;
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = read_bounded(response, MAX_BINARY_BYTES)?;
    if !status.is_success() {
        return Err(extract_error(status.as_u16(), &bytes));
    }
    if content_type.to_ascii_lowercase().contains("application/json") {
        let payload: Value = serde_json::from_slice(&bytes).map_err(|_| "资料库响应解析失败")?;
        return Ok(json!({ "type": "json", "payload": payload }));
    }
    let mime = content_type.split(';').next().unwrap_or("application/octet-stream").trim();
    Ok(json!({
        "type": "binary",
        "mimeType": mime,
        "base64": base64_encode(&bytes),
        "sizeBytes": bytes.len(),
    }))
}

pub fn save_original_file(
    app: &tauri::AppHandle,
    path: String,
    suggested_name: String,
) -> Result<Option<String>> {
    let url = validate_library_path(&path)?;
    let cred = require_credential()?;
    let mut dialog = app.dialog().file().set_file_name(&suggested_name);
    if let Some(parent) = app.get_webview_window("library") {
        dialog = dialog.set_parent(&parent);
    }
    let Some(file) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let dest = file.into_path().map_err(|e| e.to_string())?;
    let client = build_client(120)?;
    let mut response = client
        .get(url)
        .bearer_auth(&cred.token)
        .header("X-Task-Sprite-Account", &cred.account)
        .send()
        .map_err(|_| "下载原件失败，请检查网络连接")?;
    let status = response.status();
    if !status.is_success() {
        let bytes = read_bounded(response, MAX_JSON_BYTES)?;
        return Err(extract_error(status.as_u16(), &bytes));
    }
    let mut out = std::fs::File::create(&dest).map_err(|e| format!("无法创建目标文件：{e}"))?;
    std::io::copy(&mut response, &mut out).map_err(|e| format!("写入文件失败：{e}"))?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

fn infer_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("svg") => "image/svg+xml",
        Some("md" | "markdown") => "text/markdown",
        Some("txt") => "text/plain",
        Some("csv") => "text/csv",
        Some("html" | "htm") => "text/html",
        Some("css") => "text/css",
        Some("js" | "mjs" | "cjs") => "text/javascript",
        Some("json") => "application/json",
        Some("xml") => "application/xml",
        Some("zip") => "application/zip",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn should_skip_entry_name(name: &str) -> bool {
    name.starts_with('.')
        || name == "__MACOSX"
        || name.eq_ignore_ascii_case("Thumbs.db")
        || name.eq_ignore_ascii_case("desktop.ini")
}

fn is_html_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

fn file_extension_lower(path: &str) -> Option<String> {
    let base = path.rsplit('/').next().unwrap_or(path);
    let dot = base.rfind('.')?;
    if dot == 0 || dot + 1 >= base.len() {
        return None;
    }
    Some(base[dot + 1..].to_ascii_lowercase())
}

fn is_standalone_document_path(path: &str) -> bool {
    matches!(
        file_extension_lower(path).as_deref(),
        Some("docx" | "xlsx" | "pptx" | "pdf" | "md" | "markdown")
    )
}

fn is_web_static_asset_path(path: &str) -> bool {
    matches!(
        file_extension_lower(path).as_deref(),
        Some(
            "html"
                | "htm"
                | "css"
                | "js"
                | "mjs"
                | "cjs"
                | "json"
                | "map"
                | "png"
                | "jpg"
                | "jpeg"
                | "gif"
                | "webp"
                | "bmp"
                | "avif"
                | "svg"
                | "ico"
                | "woff"
                | "woff2"
                | "ttf"
                | "otf"
                | "eot"
                | "wasm"
                | "xml"
                | "txt"
                | "csv"
                | "webmanifest"
                | "mp3"
                | "mp4"
                | "webm"
                | "ogg"
                | "wav"
        )
    )
}

fn detect_root_or_common_root_index(files: &[DroppedLocalFile]) -> Option<String> {
    if let Some(f) = files
        .iter()
        .find(|f| !f.relative_path.contains('/') && f.relative_path.eq_ignore_ascii_case("index.html"))
    {
        return Some(f.relative_path.clone());
    }
    if let Some(f) = files
        .iter()
        .find(|f| !f.relative_path.contains('/') && f.relative_path.eq_ignore_ascii_case("index.htm"))
    {
        return Some(f.relative_path.clone());
    }

    let first = files.first()?;
    let (common_root, _) = first.relative_path.split_once('/')?;
    if common_root.is_empty() {
        return None;
    }
    let common_prefix = format!("{common_root}/");
    if !files.iter().all(|f| f.relative_path.starts_with(&common_prefix)) {
        return None;
    }

    if let Some(f) = files.iter().find(|f| {
        let rest = &f.relative_path[common_prefix.len()..];
        !rest.contains('/') && rest.eq_ignore_ascii_case("index.html")
    }) {
        return Some(f.relative_path.clone());
    }
    files
        .iter()
        .find(|f| {
            let rest = &f.relative_path[common_prefix.len()..];
            !rest.contains('/') && rest.eq_ignore_ascii_case("index.htm")
        })
        .map(|f| f.relative_path.clone())
}

fn detect_html_entry_path(files: &[DroppedLocalFile]) -> Option<String> {
    if let Some(f) = files.iter().find(|f| {
        f.relative_path.eq_ignore_ascii_case("index.html")
            || f.relative_path.eq_ignore_ascii_case("index.htm")
    }) {
        return Some(f.relative_path.clone());
    }
    if let Some(f) = files
        .iter()
        .find(|f| !f.relative_path.contains('/') && is_html_path(&f.relative_path))
    {
        return Some(f.relative_path.clone());
    }
    if let Some(f) = files.iter().find(|f| {
        f.relative_path
            .rsplit('/')
            .next()
            .is_some_and(|n| n.eq_ignore_ascii_case("index.html") || n.eq_ignore_ascii_case("index.htm"))
    }) {
        return Some(f.relative_path.clone());
    }
    files
        .iter()
        .find(|f| is_html_path(&f.relative_path))
        .map(|f| f.relative_path.clone())
}

fn classify_dropped_directory(files: &[DroppedLocalFile]) -> Option<String> {
    if let Some(entry_path) = detect_root_or_common_root_index(files) {
        return Some(entry_path);
    }
    let has_html = files.iter().any(|f| is_html_path(&f.relative_path));
    let has_document = files
        .iter()
        .any(|f| is_standalone_document_path(&f.relative_path));
    let all_web_static = files.iter().all(|f| is_web_static_asset_path(&f.relative_path));
    if has_html && !has_document && all_web_static {
        return detect_html_entry_path(files);
    }
    None
}

fn read_local_file_bounded(path: &Path, display_name: &str, total_bytes: &mut u64) -> Result<Vec<u8>> {
    let meta = std::fs::metadata(path)
        .map_err(|_| format!("无法读取文件信息：{display_name}"))?;
    if !meta.is_file() {
        return Err(format!("不支持的文件类型：{display_name}"));
    }
    let declared_len = meta.len();
    if declared_len > MAX_DROPPED_FILE_BYTES {
        return Err(format!("文件「{display_name}」体积超过 50MB 上限"));
    }
    if total_bytes.saturating_add(declared_len) > MAX_DROPPED_TOTAL_BYTES {
        return Err("拖拽文件总大小超过 50MB 上限".into());
    }
    let file = std::fs::File::open(path)
        .map_err(|e| format!("读取本地文件「{display_name}」失败：{e}"))?;
    let mut bytes = Vec::with_capacity(declared_len as usize);
    file.take(MAX_DROPPED_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取本地文件「{display_name}」失败：{e}"))?;
    let actual_len = bytes.len() as u64;
    if actual_len > MAX_DROPPED_FILE_BYTES {
        return Err(format!("文件「{display_name}」体积超过 50MB 上限"));
    }
    if total_bytes.saturating_add(actual_len) > MAX_DROPPED_TOTAL_BYTES {
        return Err("拖拽文件总大小超过 50MB 上限".into());
    }
    *total_bytes += actual_len;
    Ok(bytes)
}

fn collect_dir_files(
    root_canonical: &Path,
    current_dir: &Path,
    rel_prefix: &str,
    files: &mut Vec<DroppedLocalFile>,
    total_bytes: &mut u64,
) -> Result<()> {
    let mut entries: Vec<std::fs::DirEntry> = std::fs::read_dir(current_dir)
        .map_err(|e| format!("读取文件夹失败：{e}"))?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| format!("读取文件夹条目失败：{e}"))?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let file_name_os = entry.file_name();
        let file_name = file_name_os.to_string_lossy();
        if should_skip_entry_name(&file_name) {
            continue;
        }
        let rel_path = if rel_prefix.is_empty() {
            file_name.into_owned()
        } else {
            format!("{rel_prefix}/{file_name}")
        };
        let child_path = entry.path();
        let file_type = entry
            .file_type()
            .map_err(|e| format!("读取文件类型失败（{rel_path}）：{e}"))?;

        if file_type.is_symlink() {
            let target = std::fs::canonicalize(&child_path)
                .map_err(|_| format!("文件夹内包含无效的符号链接：{rel_path}"))?;
            if !target.starts_with(root_canonical) {
                return Err(format!("文件夹内包含越界符号链接，已拒绝读取：{rel_path}"));
            }
            if target.is_dir() {
                return Err(format!("不支持读取包含目录符号链接的文件夹：{rel_path}"));
            }
            if !target.is_file() {
                continue;
            }
            if files.len() >= MAX_DROPPED_DIR_FILES {
                return Err(format!("拖拽的文件夹内文件数量超过上限（最多 {MAX_DROPPED_DIR_FILES} 个）"));
            }
            let bytes = read_local_file_bounded(&target, &rel_path, total_bytes)?;
            files.push(DroppedLocalFile {
                mime_type: infer_mime_type(&child_path).to_string(),
                size_bytes: bytes.len() as u64,
                base64_data: base64_encode(&bytes),
                relative_path: rel_path,
            });
        } else if file_type.is_dir() {
            collect_dir_files(root_canonical, &child_path, &rel_path, files, total_bytes)?;
        } else if file_type.is_file() {
            if files.len() >= MAX_DROPPED_DIR_FILES {
                return Err(format!("拖拽的文件夹内文件数量超过上限（最多 {MAX_DROPPED_DIR_FILES} 个）"));
            }
            let bytes = read_local_file_bounded(&child_path, &rel_path, total_bytes)?;
            files.push(DroppedLocalFile {
                mime_type: infer_mime_type(&child_path).to_string(),
                size_bytes: bytes.len() as u64,
                base64_data: base64_encode(&bytes),
                relative_path: rel_path,
            });
        }
    }
    Ok(())
}

pub fn read_dropped_paths(paths: Vec<String>) -> Result<Vec<DroppedLocalEntry>> {
    let mut out = Vec::with_capacity(paths.len());
    let mut total_bytes: u64 = 0;

    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("拖拽的文件路径不能为空".into());
        }
        let path = Path::new(trimmed);
        let meta = std::fs::metadata(path)
            .map_err(|_| format!("找不到拖拽的文件或文件夹：{trimmed}"))?;
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("无法识别拖拽路径名称：{trimmed}"))?;

        if meta.is_file() {
            let bytes = read_local_file_bounded(path, &name, &mut total_bytes)?;
            let is_zip = path
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
            let mode = if is_zip { "html_zip" } else { "single" }.to_string();
            out.push(DroppedLocalEntry {
                mode,
                name: name.clone(),
                entry_path: None,
                files: vec![DroppedLocalFile {
                    relative_path: name,
                    mime_type: infer_mime_type(path).to_string(),
                    size_bytes: bytes.len() as u64,
                    base64_data: base64_encode(&bytes),
                }],
            });
        } else if meta.is_dir() {
            let root_canonical = std::fs::canonicalize(path)
                .map_err(|_| format!("无法解析文件夹路径：{trimmed}"))?;
            let mut files = Vec::new();
            collect_dir_files(&root_canonical, &root_canonical, "", &mut files, &mut total_bytes)?;
            files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
            if files.is_empty() {
                return Err("文件夹中没有可上传的文件".into());
            }
            if let Some(entry_path) = classify_dropped_directory(&files) {
                out.push(DroppedLocalEntry {
                    mode: "html_files".to_string(),
                    name,
                    entry_path: Some(entry_path),
                    files,
                });
            } else {
                for file in files {
                    let file_name = file
                        .relative_path
                        .rsplit('/')
                        .next()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&file.relative_path)
                        .to_string();
                    out.push(DroppedLocalEntry {
                        mode: "single".to_string(),
                        name: file_name,
                        entry_path: None,
                        files: vec![file],
                    });
                }
            }
        } else {
            return Err(format!("不支持的拖拽项目：{name}"));
        }
    }

    Ok(out)
}

pub(crate) fn base64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { B64_TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64_TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

pub(crate) fn base64_decode(input: &str) -> Result<Vec<u8>> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.len() % 4 != 0 {
        return Err("Base64 长度无效".into());
    }
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for (idx, chunk) in clean.chunks_exact(4).enumerate() {
        let is_last = (idx + 1) * 4 == clean.len();
        let decode_byte = |b: u8| -> Option<u8> {
            match b {
                b'A'..=b'Z' => Some(b - b'A'),
                b'a'..=b'z' => Some(b - b'a' + 26),
                b'0'..=b'9' => Some(b - b'0' + 52),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            }
        };
        let v0 = decode_byte(chunk[0]).ok_or("Base64 内容无效")? as u32;
        let v1 = decode_byte(chunk[1]).ok_or("Base64 内容无效")? as u32;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        if (pad2 || pad3) && !is_last || (pad2 && !pad3) {
            return Err("Base64 填充无效".into());
        }
        let v2 = if pad2 { 0 } else { decode_byte(chunk[2]).ok_or("Base64 内容无效")? as u32 };
        let v3 = if pad3 { 0 } else { decode_byte(chunk[3]).ok_or("Base64 内容无效")? as u32 };
        let n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
        out.push(((n >> 16) & 0xFF) as u8);
        if !pad2 { out.push(((n >> 8) & 0xFF) as u8); }
        if !pad3 { out.push((n & 0xFF) as u8); }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_conflicts_use_stable_codes_without_echoing_remote_details() {
        for code in ["LIBRARY_STORAGE_CONFIG_IN_USE", "LIBRARY_STORAGE_LOCATION_IN_USE"] {
            let body = json!({ "code": code, "message": "test upstream details" });
            assert_eq!(extract_error(409, body.to_string().as_bytes()), code);
        }
        assert_eq!(
            extract_error(409, br#"{"code":"REQUEST_ERROR","message":"Other conflict"}"#),
            "Other conflict"
        );
    }

    #[test]
    fn runtime_bases_match_build_and_env() {
        #[cfg(any(debug_assertions, feature = "local-sync"))]
        assert_eq!(api_base(), "http://127.0.0.1:3102");
        #[cfg(not(any(debug_assertions, feature = "local-sync")))]
        assert_eq!(api_base(), "https://tbtparent.me/task-sprite/api");

        let prev = std::env::var("TASK_SPRITE_PUBLIC_SHARE_BASE").ok();
        std::env::remove_var("TASK_SPRITE_PUBLIC_SHARE_BASE");
        #[cfg(any(debug_assertions, feature = "local-sync"))]
        assert_eq!(public_share_base(), "http://127.0.0.1:4173/share/");
        #[cfg(not(any(debug_assertions, feature = "local-sync")))]
        assert_eq!(public_share_base(), "https://tbtparent.me/task-sprite/share/");

        std::env::set_var("TASK_SPRITE_PUBLIC_SHARE_BASE", "https://share.example/s/");
        assert_eq!(runtime_info()["publicShareBase"], "https://share.example/s/");
        match prev {
            Some(v) => std::env::set_var("TASK_SPRITE_PUBLIC_SHARE_BASE", v),
            None => std::env::remove_var("TASK_SPRITE_PUBLIC_SHARE_BASE"),
        }
    }

    #[test]
    fn path_prefix_whitelist_prevents_ssrf() {
        let ok = validate_library_path("/task-sprite/library/items?limit=20").unwrap();
        assert_eq!(ok, format!("{}/task-sprite/library/items?limit=20", api_base()));

        for bad in [
            "/task-sprite/sync",
            "https://evil.example/task-sprite/library/items",
            "/task-sprite/library/../../secrets",
            "/task-sprite/library/items\r\nX-Injected: 1",
        ] {
            assert!(validate_library_path(bad).is_err(), "expected reject: {bad}");
        }

        let (api_url, use_auth) = resolve_upload_target("/task-sprite/library/uploads/1").unwrap();
        assert_eq!(api_url, format!("{}/task-sprite/library/uploads/1", api_base()));
        assert!(use_auth);

        let (oss_url, oss_auth) = resolve_upload_target("https://bucket.oss.example/key?sig=1").unwrap();
        assert_eq!(oss_url, "https://bucket.oss.example/key?sig=1");
        assert!(!oss_auth);

        assert!(resolve_upload_target("file:///etc/passwd").is_err());
        assert!(resolve_upload_target("/task-sprite/sync").is_err());
    }

    #[test]
    fn base64_roundtrip_and_invalid_input() {
        let all_bytes: Vec<u8> = (0u8..=255).collect();
        for sample in [b"".as_slice(), b"a", b"ab", b"abc", b"hello library!", &all_bytes] {
            let encoded = base64_encode(sample);
            let decoded = base64_decode(&encoded).unwrap();
            assert_eq!(decoded, sample);
        }
        assert_eq!(base64_decode("a G V s\nb G 8 =").unwrap(), b"hello");
        assert!(base64_decode("abc").is_err());
        assert!(base64_decode("ab=c").is_err());
        assert!(base64_decode("ab*d").is_err());
    }

    #[test]
    fn dropped_single_files_infer_mime_and_zip_mode() {
        let dir = tempfile::tempdir().unwrap();
        let pdf_path = dir.path().join("proposal.pdf");
        let zip_path = dir.path().join("prototype.ZIP");
        let unknown_path = dir.path().join("archive.bin");
        std::fs::write(&pdf_path, b"%PDF-1.7").unwrap();
        std::fs::write(&zip_path, b"PK\x03\x04demo").unwrap();
        std::fs::write(&unknown_path, b"\x00\x01\x02").unwrap();

        let entries = read_dropped_paths(vec![
            pdf_path.to_string_lossy().into_owned(),
            zip_path.to_string_lossy().into_owned(),
            unknown_path.to_string_lossy().into_owned(),
        ])
        .unwrap();

        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].mode, "single");
        assert_eq!(entries[0].name, "proposal.pdf");
        assert_eq!(entries[0].entry_path, None);
        assert_eq!(entries[0].files.len(), 1);
        assert_eq!(entries[0].files[0].relative_path, "proposal.pdf");
        assert_eq!(entries[0].files[0].mime_type, "application/pdf");
        assert_eq!(entries[0].files[0].size_bytes, 8);
        assert_eq!(base64_decode(&entries[0].files[0].base64_data).unwrap(), b"%PDF-1.7");

        assert_eq!(entries[1].mode, "html_zip");
        assert_eq!(entries[1].name, "prototype.ZIP");
        assert_eq!(entries[1].entry_path, None);
        assert_eq!(entries[1].files[0].mime_type, "application/zip");

        assert_eq!(entries[2].mode, "single");
        assert_eq!(entries[2].files[0].mime_type, "application/octet-stream");

        let json_val = serde_json::to_value(&entries[0]).unwrap();
        assert!(json_val.get("entryPath").is_some());
        assert_eq!(json_val["files"][0]["relativePath"], "proposal.pdf");
        assert_eq!(json_val["files"][0]["mimeType"], "application/pdf");
        assert_eq!(json_val["files"][0]["sizeBytes"], 8);
        assert!(json_val["files"][0]["base64Data"].is_string());

        assert_eq!(
            infer_mime_type(Path::new("a.docx")),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        assert_eq!(
            infer_mime_type(Path::new("a.xlsx")),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        assert_eq!(
            infer_mime_type(Path::new("a.pptx")),
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        );
        assert_eq!(infer_mime_type(Path::new("a.md")), "text/markdown");
        assert_eq!(infer_mime_type(Path::new("a.svg")), "image/svg+xml");
        assert_eq!(infer_mime_type(Path::new("a.webp")), "image/webp");
    }

    #[test]
    fn dropped_html_directory_skips_hidden_files_and_detects_index() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("demo-site");
        std::fs::create_dir_all(bundle.join("assets/js")).unwrap();
        std::fs::create_dir_all(bundle.join("__MACOSX")).unwrap();
        std::fs::create_dir_all(bundle.join(".git")).unwrap();

        std::fs::write(bundle.join(".DS_Store"), b"junk").unwrap();
        std::fs::write(bundle.join("__MACOSX/._index.html"), b"junk").unwrap();
        std::fs::write(bundle.join(".git/config"), b"junk").unwrap();
        std::fs::write(bundle.join("about.html"), b"<h1>About</h1>").unwrap();
        std::fs::write(bundle.join("index.html"), b"<h1>Home</h1>").unwrap();
        std::fs::write(bundle.join("assets/style.css"), b"body{}").unwrap();
        std::fs::write(bundle.join("assets/js/app.js"), b"console.log(1)").unwrap();

        let entries = read_dropped_paths(vec![bundle.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(entries.len(), 1);
        let entry = &entries[0];
        assert_eq!(entry.mode, "html_files");
        assert_eq!(entry.name, "demo-site");
        assert_eq!(entry.entry_path.as_deref(), Some("index.html"));

        let rel_paths: Vec<&str> = entry.files.iter().map(|f| f.relative_path.as_str()).collect();
        assert_eq!(
            rel_paths,
            vec!["about.html", "assets/js/app.js", "assets/style.css", "index.html"]
        );
        assert_eq!(entry.files[1].mime_type, "text/javascript");
        assert_eq!(entry.files[2].mime_type, "text/css");
        assert_eq!(entry.files[3].mime_type, "text/html");
    }

    #[test]
    fn dropped_html_directory_supports_single_common_root_and_static_web_without_index() {
        let dir = tempfile::tempdir().unwrap();

        // Single common root directory containing index.html
        let wrapped = dir.path().join("wrapped-proto");
        std::fs::create_dir_all(wrapped.join("dist/assets")).unwrap();
        std::fs::write(wrapped.join("dist/INDEX.HTML"), b"<h1>Dist</h1>").unwrap();
        std::fs::write(wrapped.join("dist/assets/app.js"), b"console.log(2)").unwrap();

        let wrapped_entries =
            read_dropped_paths(vec![wrapped.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(wrapped_entries.len(), 1);
        assert_eq!(wrapped_entries[0].mode, "html_files");
        assert_eq!(wrapped_entries[0].name, "wrapped-proto");
        assert_eq!(wrapped_entries[0].entry_path.as_deref(), Some("dist/INDEX.HTML"));

        // Static web bundle without index.html (only html + css + png)
        let static_web = dir.path().join("landing-static");
        std::fs::create_dir_all(&static_web).unwrap();
        std::fs::write(static_web.join("demo.html"), b"<h1>Demo</h1>").unwrap();
        std::fs::write(static_web.join("style.css"), b"body{}").unwrap();
        std::fs::write(static_web.join("hero.png"), b"\x89PNG").unwrap();

        let static_entries =
            read_dropped_paths(vec![static_web.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(static_entries.len(), 1);
        assert_eq!(static_entries[0].mode, "html_files");
        assert_eq!(static_entries[0].entry_path.as_deref(), Some("demo.html"));
    }

    #[test]
    fn dropped_document_directory_returns_multiple_single_entries() {
        let dir = tempfile::tempdir().unwrap();
        let docs = dir.path().join("project-docs");
        std::fs::create_dir_all(docs.join("sub")).unwrap();
        std::fs::write(docs.join(".DS_Store"), b"junk").unwrap();
        std::fs::write(docs.join("proposal.docx"), b"docx-bytes").unwrap();
        std::fs::write(docs.join("report.pdf"), b"%PDF-1.7").unwrap();
        std::fs::write(docs.join("sub/cover.png"), b"\x89PNG").unwrap();

        let entries = read_dropped_paths(vec![docs.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(entries.len(), 3);
        for entry in &entries {
            assert_eq!(entry.mode, "single");
            assert_eq!(entry.entry_path, None);
            assert_eq!(entry.files.len(), 1);
        }
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["proposal.docx", "report.pdf", "cover.png"]);
    }

    #[test]
    fn dropped_mixed_docx_and_non_index_html_directory_returns_single_entries() {
        let dir = tempfile::tempdir().unwrap();
        let mixed = dir.path().join("mixed-folder");
        std::fs::create_dir_all(&mixed).unwrap();
        std::fs::write(mixed.join("spec.docx"), b"docx-bytes").unwrap();
        std::fs::write(mixed.join("preview.html"), b"<h1>Preview</h1>").unwrap();

        let entries = read_dropped_paths(vec![mixed.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|e| e.mode == "single" && e.entry_path.is_none()));
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["preview.html", "spec.docx"]);
    }

    #[test]
    fn dropped_empty_directory_or_missing_path_returns_clear_error() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty-folder");
        std::fs::create_dir_all(empty.join("__MACOSX")).unwrap();
        std::fs::write(empty.join(".DS_Store"), b"junk").unwrap();
        std::fs::write(empty.join("__MACOSX/._hidden.pdf"), b"junk").unwrap();

        let err = read_dropped_paths(vec![empty.to_string_lossy().into_owned()]).unwrap_err();
        assert_eq!(err, "文件夹中没有可上传的文件");

        let missing = dir.path().join("does-not-exist.pdf");
        let missing_err =
            read_dropped_paths(vec![missing.to_string_lossy().into_owned()]).unwrap_err();
        assert!(missing_err.contains("找不到"), "unexpected error: {missing_err}");
    }

    #[cfg(unix)]
    #[test]
    fn dropped_directory_rejects_symlink_escape() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("secret.txt");
        std::fs::write(&outside, b"top-secret").unwrap();

        let bundle = dir.path().join("escaped-site");
        std::fs::create_dir_all(&bundle).unwrap();
        std::fs::write(bundle.join("index.html"), b"<h1>Hi</h1>").unwrap();
        symlink(&outside, bundle.join("leak.txt")).unwrap();

        let err = read_dropped_paths(vec![bundle.to_string_lossy().into_owned()]).unwrap_err();
        assert!(err.contains("符号链接"), "unexpected error: {err}");
    }
}
