// WebDAV 备份通道：测试连通性 / 上传 / 下载。
//
// 与 WebDAV 前端调用契约保持一致：
// - test：PROPFIND Depth:0（207/200/204 视为可达）
// - prepare：同步和备份先确定目录并按需创建，恢复只读
// - put：以条件请求写入 JSON
// - get：GET 文本；404 返回 Ok(None)（对应"备份文件不存在"）

use std::time::Duration;

use futures_util::StreamExt;
use serde::Serialize;

use super::network;

const MAX_WEBDAV_FILE_BYTES: usize = 16 * 1024 * 1024;
const BACKUP_DIRECTORY: &str = "AnhePlayer";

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

fn validate_https_url(raw: &str) -> Result<reqwest::Url, String> {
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
    Ok(parsed)
}

fn strong_etag(value: &str) -> Result<String, String> {
    let etag = value.trim_matches([' ', '\t']);
    let quoted = etag
        .strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
        .is_some_and(|inner| {
            inner
                .bytes()
                .all(|byte| byte == 0x21 || (0x23..=0x7e).contains(&byte))
        });
    // 保留坚果云等服务的不带引号版本值，但只接受单个版本值，不接受通配符或列表。
    let opaque = !etag.is_empty()
        && !etag
            .get(..2)
            .is_some_and(|head| head.eq_ignore_ascii_case("W/"))
        && etag
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.~+/:=".contains(&byte));
    if !quoted && !opaque {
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

async fn collection_status(
    client: &reqwest::Client,
    url: &str,
    username: &str,
    password: &str,
) -> Result<u16, String> {
    let response = client
        .request(method_from(b"PROPFIND")?, url)
        .basic_auth(username, Some(password))
        .header("Depth", "0")
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "WebDAV 目录探测失败".to_string())?;
    Ok(response.status().as_u16())
}

fn collection_reachable(code: u16) -> bool {
    matches!(code, 200 | 204 | 207)
}

enum CollectionState {
    Present,
    Missing,
    ProbeUnavailable,
}

async fn probe_collection(
    client: &reqwest::Client,
    url: &str,
    username: &str,
    password: &str,
) -> Result<CollectionState, String> {
    let code = collection_status(client, url, username, password).await?;
    match code {
        404 => Ok(CollectionState::Missing),
        403 | 405 | 501 => Ok(CollectionState::ProbeUnavailable),
        _ if collection_reachable(code) => Ok(CollectionState::Present),
        _ => Err(format!("WebDAV 目录探测失败：HTTP {code}")),
    }
}

async fn prepare_backup_directory(
    client: &reqwest::Client,
    base: &str,
    explicit_parent: Option<&str>,
    username: &str,
    password: &str,
    create_directory: bool,
) -> Result<Option<String>, String> {
    let parent = explicit_parent.unwrap_or(base);
    let directory = format!("{}/", join_url(parent, BACKUP_DIRECTORY));
    match probe_collection(client, &directory, username, password).await? {
        // 个别旧服务禁用目录探测但允许文件操作，只能沿用旧路径，不创建或切换目录。
        CollectionState::ProbeUnavailable => return Ok(Some(base.to_string())),
        CollectionState::Present => {
            if explicit_parent.is_some() {
                let legacy = format!("{}/", join_url(base, BACKUP_DIRECTORY));
                if !matches!(
                    probe_collection(client, &legacy, username, password).await?,
                    CollectionState::Missing
                ) {
                    return Ok(Some(base.to_string()));
                }
            }
            return Ok(Some(parent.to_string()));
        }
        CollectionState::Missing if !create_directory => return Ok(None),
        CollectionState::Missing => {}
    }
    let parent_code = collection_status(client, &format!("{parent}/"), username, password).await?;
    if !collection_reachable(parent_code) {
        return Err(format!(
            "WebDAV 上级目录无法访问：HTTP {parent_code}，请检查 WebDAV 地址和权限"
        ));
    }

    let code = client
        .request(method_from(b"MKCOL")?, &directory)
        .basic_auth(username, Some(password))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "WebDAV 创建 AnhePlayer 目录失败".to_string())?
        .status()
        .as_u16();
    // 并发首次同步时，其他设备可能在探测和创建之间先创建了目录。
    if (200..300).contains(&code)
        || (matches!(code, 405 | 409)
            && matches!(
                probe_collection(client, &directory, username, password).await?,
                CollectionState::Present
            ))
    {
        Ok(Some(parent.to_string()))
    } else {
        Err(format!(
            "WebDAV 创建 AnhePlayer 目录失败：HTTP {code}，请检查目录写入权限"
        ))
    }
}

fn backup_parent_if_explicit<'a>(base: &'a str, parsed: &reqwest::Url) -> Option<&'a str> {
    let suffix = "/AnhePlayer";
    if parsed.path().ends_with(suffix) {
        base.strip_suffix(suffix)
    } else {
        None
    }
}

/// 每次操作解析一次目录，歌单和扩展文件使用同一位置。
#[tauri::command]
pub async fn webdav_prepare(
    url: String,
    username: String,
    password: String,
    create_directory: bool,
) -> Result<Option<String>, String> {
    let base = url.trim().trim_end_matches('/');
    let parsed = validate_https_url(base)?;
    prepare_backup_directory(
        &client(),
        base,
        backup_parent_if_explicit(base, &parsed),
        &username,
        &password,
        create_directory,
    )
    .await
}

#[tauri::command]
pub async fn webdav_test(url: String, username: String, password: String) -> Result<bool, String> {
    let base = url.trim().trim_end_matches('/');
    let parsed = validate_https_url(base)?;
    let client = client();
    let code = collection_status(&client, &format!("{base}/"), &username, &password).await?;
    if code == 404 {
        if let Some(parent) = backup_parent_if_explicit(base, &parsed) {
            return Ok(collection_reachable(
                collection_status(&client, &format!("{parent}/"), &username, &password).await?,
            ));
        }
    }
    Ok(collection_reachable(code))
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
    let (condition, etag) = match expected_etag.as_deref() {
        Some(etag) => (reqwest::header::IF_MATCH, strong_etag(etag)?),
        None => (reqwest::header::IF_NONE_MATCH, "*".to_string()),
    };
    let response = client()
        .put(join_url(&url, &path))
        .basic_auth(&username, Some(&password))
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/json; charset=utf-8",
        )
        .header(condition, etag)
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
        Err(format!("WebDAV PUT 失败：HTTP {code}"))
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
        return Err(format!("WebDAV GET 失败：HTTP {code}"));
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
    use super::{
        backup_parent_if_explicit, prepare_backup_directory, strong_etag, validate_https_url,
    };
    use std::{thread, time::Duration};

    async fn prepare_on_mock_server(
        responses: Vec<(&'static str, &'static str, u16)>,
        explicit_directory: bool,
        create_directory: bool,
    ) -> Result<Option<String>, String> {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", server.server_addr());
        let parent = format!("{origin}/dav");
        let base = if explicit_directory {
            format!("{parent}/AnhePlayer")
        } else {
            parent.clone()
        };
        let worker = thread::spawn(move || {
            for (method, path, code) in responses {
                let request = server
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap()
                    .expect("应在限定时间内收到 WebDAV 请求");
                assert_eq!(request.method().as_str(), method);
                assert_eq!(request.url(), path);
                request.respond(tiny_http::Response::empty(code)).unwrap();
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let result = prepare_backup_directory(
            &client,
            &base,
            explicit_directory.then_some(parent.as_str()),
            "test",
            "unused",
            create_directory,
        )
        .await;
        worker.join().unwrap();
        result.map(|value| value.map(|url| url.strip_prefix(origin.as_str()).unwrap().to_string()))
    }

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
        for invalid in ["*", "w/token", "tag-a,tag-b", "\"a\", \"b\"", "a\nb"] {
            assert!(strong_etag(invalid).is_err());
        }
        assert_eq!(
            strong_etag("opaque-nutstore-tag").unwrap(),
            "opaque-nutstore-tag"
        );
    }

    #[test]
    fn explicit_directory_is_detected_only_in_the_url_path() {
        let url = "https://dav.example.test/dav/AnhePlayer";
        assert_eq!(
            backup_parent_if_explicit(url, &validate_https_url(url).unwrap()),
            Some("https://dav.example.test/dav")
        );
        let url = "https://AnhePlayer";
        assert_eq!(
            backup_parent_if_explicit(url, &validate_https_url(url).unwrap()),
            None
        );
    }

    #[tokio::test]
    async fn missing_directory_is_created_before_any_file_requests() {
        for explicit in [false, true] {
            let result = prepare_on_mock_server(
                vec![
                    ("PROPFIND", "/dav/AnhePlayer/", 404),
                    ("PROPFIND", "/dav/", 207),
                    ("MKCOL", "/dav/AnhePlayer/", 201),
                ],
                explicit,
                true,
            )
            .await;
            assert_eq!(result.unwrap().as_deref(), Some("/dav"));
        }
    }

    #[tokio::test]
    async fn an_explicit_address_uses_existing_legacy_directory_if_present() {
        for (status, selected) in [(404, "/dav"), (207, "/dav/AnhePlayer")] {
            let result = prepare_on_mock_server(
                vec![
                    ("PROPFIND", "/dav/AnhePlayer/", 207),
                    ("PROPFIND", "/dav/AnhePlayer/AnhePlayer/", status),
                ],
                true,
                true,
            )
            .await;
            assert_eq!(result.unwrap().as_deref(), Some(selected));
        }
    }

    #[tokio::test]
    async fn restore_never_creates_a_missing_directory() {
        let result =
            prepare_on_mock_server(vec![("PROPFIND", "/dav/AnhePlayer/", 404)], false, false).await;
        assert_eq!(result.unwrap(), None);
    }

    #[tokio::test]
    async fn create_conflict_is_accepted_only_if_the_directory_now_exists() {
        for (create, check) in [(405, 207), (409, 404)] {
            let result = prepare_on_mock_server(
                vec![
                    ("PROPFIND", "/dav/AnhePlayer/", 404),
                    ("PROPFIND", "/dav/", 207),
                    ("MKCOL", "/dav/AnhePlayer/", create),
                    ("PROPFIND", "/dav/AnhePlayer/", check),
                ],
                false,
                true,
            )
            .await;
            if check == 207 {
                assert_eq!(result.unwrap().as_deref(), Some("/dav"));
            } else {
                assert!(result.unwrap_err().contains("HTTP 409"));
            }
        }
    }

    #[tokio::test]
    async fn unexpected_probe_status_is_not_treated_as_missing() {
        for code in [302, 401, 409] {
            let result =
                prepare_on_mock_server(vec![("PROPFIND", "/dav/AnhePlayer/", code)], false, true)
                    .await;
            assert!(result.unwrap_err().contains(&format!("HTTP {code}")));
        }
    }

    #[tokio::test]
    async fn unavailable_directory_probe_keeps_the_legacy_file_location() {
        for code in [403, 405, 501] {
            let result =
                prepare_on_mock_server(vec![("PROPFIND", "/dav/AnhePlayer/", code)], false, true)
                    .await;
            assert_eq!(result.unwrap().as_deref(), Some("/dav"));
            let result = prepare_on_mock_server(
                vec![
                    ("PROPFIND", "/dav/AnhePlayer/", 207),
                    ("PROPFIND", "/dav/AnhePlayer/AnhePlayer/", code),
                ],
                true,
                true,
            )
            .await;
            assert_eq!(result.unwrap().as_deref(), Some("/dav/AnhePlayer"));
        }
    }
}
