use crate::{store::Result, sync_credentials::{self, Credential}, sync_http};
use reqwest::Method;
use serde_json::{json, Value};
use std::{collections::BTreeMap, io::Read, time::Duration};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

const LIBRARY_PREFIX: &str = "/task-sprite/library/";
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;
const MAX_BINARY_BYTES: usize = 64 * 1024 * 1024;
const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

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
    let method = parse_method(&method, &["GET", "POST", "PATCH", "DELETE"])?;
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
}
