import { useCallback, useEffect, useState } from "react";
import { message } from "../api";
import { libraryApi } from "./api";
import type { LibraryStorageConfigResponse, LibraryStorageMode, UpdateLibraryStorageConfigRequest } from "./types";

export function formatStorageBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = Math.min(units.length - 1, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return `${(bytes / 1024 ** unit).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ${units[unit]}`;
}

const connectionErrors = [
  "阿里云 OSS 鉴权失败：AccessKey ID 无效或不存在",
  "阿里云 OSS 鉴权失败：AccessKey Secret 不匹配",
  "未找到目标 Bucket，请检查 Bucket 名称与 Region 是否一致",
  "阿里云 OSS 权限不足：请确认当前 AccessKey 具备该 Bucket 的读写与删除权限",
  "阿里云 OSS 探针读取失败，请检查 Bucket 的读取权限",
];

const storageConfigInUse = "LIBRARY_STORAGE_CONFIG_IN_USE";
const storageLocationInUse = "LIBRARY_STORAGE_LOCATION_IN_USE";

const validationErrors = [
  "请先在设置中激活授权后使用资料库",
  "阿里云 OSS Region 格式无效（示例：cn-hangzhou 或 oss-cn-hangzhou）",
  "Bucket 名称格式无效：仅支持小写字母、数字和短横线，长度 3~63 位且不能以短横线开头或结尾",
  "OSS Endpoint 格式无效",
  "OSS Endpoint 必须是合法的 HTTPS URL",
  "OSS Endpoint 必须使用 https:// 协议",
  "OSS Endpoint 不能包含凭据、查询参数或锚点",
  "OSS Endpoint 不能包含路径，请改用目录前缀（keyPrefix）",
  "OSS Endpoint 不支持非标准端口",
  "OSS Endpoint 禁止使用 IP 地址或非法主机名",
  "OSS Endpoint 禁止使用 IP 字面量地址",
  "OSS Endpoint 禁止指向本地或内网地址",
  "OSS Endpoint 必须为阿里云公网域名（以 .aliyuncs.com 结尾）",
  "OSS Endpoint 域名格式无效",
  "目录前缀（keyPrefix）包含非法字符",
  "目录前缀（keyPrefix）长度不能超过 200 个字符",
  "目录前缀（keyPrefix）不能包含 ..、. 或连续斜杠",
  "AccessKey ID 长度须在 6~128 位之间且不能包含空白字符",
  "AccessKey Secret 长度须在 6~128 位之间且不能包含空白字符",
];

function storageError(reason: unknown, fallback: string): string {
  const detail = message(reason);
  return validationErrors.includes(detail) ? detail : fallback;
}

function draftFrom(config: LibraryStorageConfigResponse) {
  const saved = config.customOss;
  const region = saved?.region ?? "";
  const bucket = saved?.bucket ?? "";
  const generatedEndpoint = `https://${bucket}.oss-${region.replace(/^oss-/, "")}.aliyuncs.com`;
  return {
    region,
    bucket,
    endpoint: saved?.endpoint === generatedEndpoint ? "" : (saved?.endpoint ?? ""),
    keyPrefix: saved?.keyPrefix ?? "",
    accessKeyId: "",
    accessKeySecret: "",
  };
}

function customInput(draft: ReturnType<typeof draftFrom>): NonNullable<UpdateLibraryStorageConfigRequest["customOss"]> {
  const { region, bucket, endpoint, keyPrefix, accessKeyId, accessKeySecret } = draft;
  return {
    region: region.trim(),
    bucket: bucket.trim(),
    endpoint: endpoint.trim(),
    keyPrefix: keyPrefix.trim(),
    ...(accessKeyId.trim() ? { accessKeyId: accessKeyId.trim() } : {}),
    ...(accessKeySecret.trim() ? { accessKeySecret: accessKeySecret.trim() } : {}),
  };
}

export function StorageSettings({ onClose, onConfig }: {
  onClose: () => void;
  onConfig: (value: LibraryStorageConfigResponse) => void;
}) {
  const [config, setConfig] = useState<LibraryStorageConfigResponse>();
  const [mode, setMode] = useState<LibraryStorageMode>("default");
  const [draft, setDraft] = useState<ReturnType<typeof draftFrom>>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string; canSwitchToDefault?: boolean }>();
  const [confirmReset, setConfirmReset] = useState(false);

  const applyConfig = useCallback((value: LibraryStorageConfigResponse) => {
    setConfig(value);
    setMode(value.mode);
    setDraft(draftFrom(value));
    onConfig(value);
  }, [onConfig]);

  useEffect(() => {
    let active = true;
    void libraryApi.getStorageConfig().then((value) => {
      if (active) applyConfig(value);
    }).catch((reason) => {
      if (active) setFeedback({ ok: false, text: storageError(reason, "无法读取存储设置，请重试。") });
    });
    return () => { active = false; };
  }, [attempt, applyConfig]);

  const saved = config?.customOss;
  const canUseOss = Boolean(draft?.region.trim() && draft.bucket.trim()
    && (draft.accessKeyId.trim() || saved?.accessKeyIdMasked)
    && (draft.accessKeySecret.trim() || saved?.hasAccessKeySecret));

  async function run(label: string, fallback: string, action: () => Promise<void>) {
    setBusy(label);
    setFeedback(undefined);
    try { await action(); }
    catch (reason) {
      const code = message(reason);
      if (code === storageConfigInUse) {
        setFeedback({
          ok: false,
          text: "历史资料或在途上传仍使用此 OSS 配置。保留配置可继续读取历史资料和公开交付。",
          canSwitchToDefault: config?.mode === "custom_oss",
        });
      } else if (code === storageLocationInUse) {
        setFeedback({ ok: false, text: "历史资料或在途上传仍使用此 OSS。请保留原存储位置，可在同一位置更新访问凭据。" });
      } else {
        setFeedback({ ok: false, text: storageError(reason, fallback) });
      }
    }
    finally { setBusy(""); }
  }

  function changeField(field: keyof ReturnType<typeof draftFrom>, value: string) {
    setDraft((current) => current && { ...current, [field]: value });
    setFeedback(undefined);
  }

  function testConnection() {
    if (!config || !draft || !canUseOss) return;
    const original = draftFrom(config);
    const unchanged = saved && Object.entries(draft).every(([field, value]) => value === original[field as keyof typeof draft]);
    void run("正在测试连接…", "无法测试 OSS 连接，请检查设置后重试。", async () => {
      const result = await libraryApi.testStorageConfig(unchanged ? { useSaved: true } : customInput(draft));
      setFeedback({ ok: result.ok, text: result.ok ? "阿里云 OSS 连接与读写验证通过"
        : connectionErrors.find((item) => item === result.message) ?? "阿里云 OSS 连接验证失败，请检查配置和网络。" });
    });
  }

  function save(targetMode = mode) {
    if (!draft || (targetMode === "custom_oss" && !canUseOss)) return;
    void run("正在保存…", "无法保存存储设置，请重试。", async () => {
      const value = await libraryApi.updateStorageConfig(targetMode === "default" ? { mode: targetMode } : { mode: targetMode, customOss: customInput(draft) });
      applyConfig(value);
      const switchedWithOss = config?.mode === "custom_oss" && value.mode === "default" && value.customOss;
      setFeedback({ ok: true, text: switchedWithOss ? "已切回默认云空间，保留 OSS 配置" : "已保存存储设置" });
    });
  }

  function reset() {
    void run("正在重置…", "无法重置存储设置，请重试。", async () => {
      try { applyConfig(await libraryApi.resetStorageConfig()); }
      finally { setConfirmReset(false); }
      setFeedback({ ok: true, text: "已重置为默认云空间" });
    });
  }

  return (
    <div className="library-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="library-dialog library-storage-dialog" role="dialog" aria-modal="true" aria-labelledby="library-storage-heading"
        onKeyDown={(event) => { if (event.key === "Escape" && !busy) onClose(); }}>
        <header>
          <h2 id="library-storage-heading">存储设置</h2>
          <button className="library-button" autoFocus disabled={!!busy} onClick={onClose}>关闭</button>
        </header>
        {!config && !feedback && <p className="library-muted" role="status">正在读取存储设置…</p>}
        {config && draft && (
          <form onSubmit={(event) => { event.preventDefault(); save(); }} autoComplete="off">
            <fieldset disabled={!!busy || confirmReset} className="library-storage-modes">
              <legend>新上传使用</legend>
              <label>
                <input type="radio" name="library-storage-mode" aria-labelledby="library-storage-default" aria-describedby="library-storage-default-usage" checked={mode === "default"} onChange={() => { setMode("default"); setFeedback(undefined); }} />
                <span><strong id="library-storage-default">默认云空间</strong><small id="library-storage-default-usage">{formatStorageBytes(config.defaultQuota.usedBytes)} / {formatStorageBytes(config.defaultQuota.maxTotalBytes)} · <span>单文件上限 {formatStorageBytes(config.defaultQuota.maxFileBytes)}</span></small></span>
              </label>
              <label>
                <input type="radio" name="library-storage-mode" aria-labelledby="library-storage-oss" aria-describedby="library-storage-oss-usage" checked={mode === "custom_oss"} onChange={() => { setMode("custom_oss"); setFeedback(undefined); }} />
                <span><strong id="library-storage-oss">自定义阿里云 OSS</strong><small id="library-storage-oss-usage">已用 {formatStorageBytes(config.customUsageBytes)}</small></span>
              </label>
            </fieldset>
            {mode === "default" && saved && <p className="library-muted">OSS 配置仍已保存，供历史资料和公开交付读取。</p>}
            {mode === "custom_oss" && (
              <fieldset className="library-storage-fields" disabled={!!busy || confirmReset}>
                <label className="library-field">Region<input value={draft.region} placeholder="cn-hangzhou" onChange={(e) => changeField("region", e.target.value)} /></label>
                <label className="library-field">Bucket<input value={draft.bucket} onChange={(e) => changeField("bucket", e.target.value)} /></label>
                <label className="library-field">Endpoint<input value={draft.endpoint} type="url" placeholder="留空时自动生成" onChange={(e) => changeField("endpoint", e.target.value)} /></label>
                <label className="library-field">目录前缀<input value={draft.keyPrefix} placeholder="选填" onChange={(e) => changeField("keyPrefix", e.target.value)} /></label>
                <div>
                  <label className="library-field">AccessKey ID<input type="password" autoComplete="new-password" value={draft.accessKeyId} onChange={(e) => changeField("accessKeyId", e.target.value)} /></label>
                  {saved?.accessKeyIdMasked && <small>已保存 ID：{saved.accessKeyIdMasked}</small>}
                </div>
                <div>
                  <label className="library-field">AccessKey Secret<input type="password" autoComplete="new-password" value={draft.accessKeySecret} onChange={(e) => changeField("accessKeySecret", e.target.value)} /></label>
                  {saved?.hasAccessKeySecret && <small>已保存 Secret，留空沿用</small>}
                </div>
              </fieldset>
            )}
            {confirmReset ? (
              <div>
                <p className="library-muted">重置会切回默认云空间。历史资料和在途上传均未引用此 OSS 时，才会清除已保存的配置。</p>
                <div className="library-dialog-actions">
                  <button type="button" className="library-button" disabled={!!busy} onClick={() => setConfirmReset(false)}>取消重置</button>
                  <button type="button" className="library-button" disabled={!!busy} onClick={reset}>确认重置</button>
                </div>
              </div>
            ) : (
              <div className="library-dialog-actions">
                {mode === "custom_oss" && <button type="button" className="library-button" disabled={!!busy || !canUseOss} onClick={testConnection}>测试连接</button>}
                <button type="submit" className="library-button library-primary" disabled={!!busy || (mode === "custom_oss" && !canUseOss)}>保存</button>
                {saved && <button type="button" className="library-button" disabled={!!busy} onClick={() => { setFeedback(undefined); setConfirmReset(true); }}>重置 OSS 配置</button>}
              </div>
            )}
          </form>
        )}
        {busy && <p className="library-muted" role="status">{busy}</p>}
        {feedback && <p className={feedback.ok ? "library-muted" : "library-storage-feedback library-error"} role={feedback.ok ? "status" : "alert"}>{feedback.text}</p>}
        {feedback?.canSwitchToDefault && <button type="button" className="library-button" disabled={!!busy} onClick={() => save("default")}>切回默认云空间</button>}
        {!config && feedback && <button className="library-button" onClick={() => { setFeedback(undefined); setAttempt(attempt + 1); }}>重试</button>}
      </section>
    </div>
  );
}
