// WebDAV 备份通道：测试连通性 / 上传 / 下载。
//
// 与 WebDAV 前端调用契约保持一致：
// - test：PROPFIND Depth:0（207/200/204 视为可达）
// - put：先 MKCOL 确保目录（405 已存在忽略），再 PUT JSON
// - get：GET 文本；404 返回 Ok(None)（对应"备份文件不存在"）

use std::time::Duration;

use futures_util::StreamExt;
use serde::Serialize;

use super::network;

const MAX_WEBDAV_FILE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct WebDavGetResult {
    pub content: String,
    pub etag: String,
}

/// 按当前配置构建客户端；构建失败时退回直连，避免备份通道被代理配置拖垮
fn client() -> reqwest::Client {
    let settings = network::read_settings();
    network::apply(
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            // WebDAV 备份禁止跟随重定向，避免凭据被转发到非预期站点。
            .redirect(reqwest::redirect::Policy::none()),
        &settings,
    )
    .build()
    .unwrap_or_else(|_| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .expect("构建直连 HTTP 客户端失败")
    })
}

fn validate_https_url(raw: &str) -> Result<(), String> {
    let parsed = reqwest::Url::parse(raw.trim()).map_err(|_| "WebDAV 地址无效".to_string())?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err("WebDAV 只允许使用 HTTPS 地址".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("WebDAV 地址不得包含账号或密码".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("WebDAV 地址不得包含查询参数或片段".to_string());
    }
    Ok(())
}

fn strong_etag(value: &str) -> Result<String, String> {
    let etag = value.trim();
    if etag.is_empty() || etag.starts_with("W/") || etag.contains(['\r', '\n']) {
        return Err("WebDAV 服务器未提供强 ETag，拒绝同步".to_string());
    }
    Ok(etag.to_string())
}

fn join_url(base: &str, rel_path: &str) -> String {
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        rel_path.trim_start_matches('/')
    )
}

fn method_from(name: &[u8]) -> Result<reqwest::Method, String> {
    reqwest::Method::from_bytes(name).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn webdav_test(url: String, username: String, password: String) -> Result<bool, String> {
    validate_https_url(&url)?;
    let response = client()
        .request(method_from(b"PROPFIND")?, &url)
        .basic_auth(&username, Some(&password))
        .header("Depth", "0")
        .send()
        .await
        .map_err(|_| "WebDAV 请求失败".to_string())?;
    let code = response.status().as_u16();
    Ok(code == 207 || code == 200 || code == 204)
}

#[tauri::command]
pub async fn webdav_put(
    url: String,
    username: String,
    password: String,
    path: String,
    content: String,
    expected_etag: Option<String>,
) -> Result<bool, String> {
    validate_https_url(&url)?;
    let base = url.trim_end_matches('/');
    let client = client();

    // 确保父目录存在（失败忽略：已存在时服务器返回 405）
    if let Some((dir, _)) = path.trim_start_matches('/').rsplit_once('/') {
        if !dir.is_empty() {
            let _ = client
                .request(method_from(b"MKCOL")?, join_url(base, dir))
                .basic_auth(&username, Some(&password))
                .send()
                .await;
        }
    }

    let response = client
        .put(join_url(base, &path))
        .basic_auth(&username, Some(&password))
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/json; charset=utf-8",
        )
        .header(
            if let Some(etag) = expected_etag.as_deref() {
                strong_etag(etag)?;
                reqwest::header::IF_MATCH
            } else {
                reqwest::header::IF_NONE_MATCH
            },
            expected_etag
                .as_deref()
                .map(str::to_owned)
                .unwrap_or_else(|| "*".to_string()),
        )
        .body(content)
        .send()
        .await
        .map_err(|_| "WebDAV 请求失败".to_string())?;

    let code = response.status().as_u16();
    if (200..300).contains(&code) {
        Ok(true)
    } else if code == 412 {
        // 条件写入冲突：远端已被其他设备修改，不回退为无条件覆盖。
        Err("WebDAV 远程文件已被其他设备修改，请重新同步".to_string())
    } else {
        Err(format!("WebDAV PUT failed: HTTP {}", code))
    }
}

/// 下载备份文件；文件不存在（404）返回 Ok(None)
#[tauri::command]
pub async fn webdav_get(
    url: String,
    username: String,
    password: String,
    path: String,
) -> Result<Option<WebDavGetResult>, String> {
    validate_https_url(&url)?;
    let response = client()
        .get(join_url(url.trim_end_matches('/'), &path))
        .basic_auth(&username, Some(&password))
        .send()
        .await
        .map_err(|_| "WebDAV 请求失败".to_string())?;

    let code = response.status().as_u16();
    if code == 404 {
        return Ok(None);
    }
    if !(200..300).contains(&code) {
        return Err(format!("WebDAV GET failed: HTTP {}", code));
    }

    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| "WebDAV 服务器未提供强 ETag，拒绝同步".to_string())
        .and_then(strong_etag)?;

    if response
        .content_length()
        .is_some_and(|len| len as usize > MAX_WEBDAV_FILE_BYTES)
    {
        return Err("WebDAV 文件超过大小限制".to_string());
    }
    let mut data = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "WebDAV 响应读取失败".to_string())?;
        if data.len() + chunk.len() > MAX_WEBDAV_FILE_BYTES {
            return Err("WebDAV 文件超过大小限制".to_string());
        }
        data.extend_from_slice(&chunk);
    }
    let text = String::from_utf8(data).map_err(|_| "WebDAV 文件不是有效的 UTF-8".to_string())?;
    Ok(Some(WebDavGetResult {
        content: text,
        etag,
    }))
}

#[cfg(test)]
mod tests {
    use super::{strong_etag, validate_https_url};

    #[test]
    fn webdav_only_accepts_https_without_embedded_credentials() {
        assert!(validate_https_url("https://dav.example.test/AnhePlayer").is_ok());
        assert!(validate_https_url("http://dav.example.test/AnhePlayer").is_err());
        assert!(validate_https_url("https://user:pass@dav.example.test/AnhePlayer").is_err());
        assert!(validate_https_url("https://dav.example.test/AnhePlayer?x=1").is_err());
        assert!(validate_https_url("https://dav.example.test/AnhePlayer#fragment").is_err());
    }

    #[test]
    fn weak_or_missing_etag_is_rejected() {
        assert_eq!(strong_etag("\"abc\"").unwrap(), "\"abc\"");
        assert!(strong_etag("W/\"abc\"").is_err());
        assert!(strong_etag("").is_err());
    }
}
