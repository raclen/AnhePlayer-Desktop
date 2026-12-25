//! 应用内网络策略：读取 appConfig 的 `network.proxy.*`，统一应用到原生 HTTP 客户端与 WebView2。
//!
//! - 默认直连：显式 `no_proxy()`，同时屏蔽系统代理与代理环境变量。
//! - 手动代理：原生客户端注入显式 HTTP 代理，WebView2 通过启动参数注入同一代理。
//! - 局域网（RFC1918）与回环地址始终直连，避免 WebDAV、插件音源被代理拦截。
//! - WebView2 的代理参数只在进程启动时读取，修改配置后需重启应用。

use tauri_plugin_updater::UpdaterBuilder;

use super::app_config;

/// 原生客户端始终直连的地址段（reqwest NoProxy 语法）
const NATIVE_BYPASS: &str = "localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

/// WebView2 始终直连的地址段（Chromium proxy-bypass-list 语法）
#[cfg(target_os = "windows")]
const WEBVIEW_BYPASS: &str = "localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

/// 仅支持 HTTP 代理（含 HTTPS 站点经 CONNECT 隧道）
const PROXY_SCHEME: &str = "http";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxySettings {
    pub enabled: bool,
    pub host: String,
    pub port: String,
    pub username: String,
    pub password: String,
}

impl ProxySettings {
    /// 解析实际使用的主机与端口；兼容用户直接粘贴 `http://host:port` 的情况
    fn endpoint(&self) -> Option<(String, u16)> {
        let raw = self.host.trim().trim_end_matches('/');
        let raw = raw
            .split_once("://")
            .map(|(_, rest)| rest)
            .unwrap_or(raw)
            .trim_end_matches('/');
        // 主机字段里带了端口时优先使用，端口字段有效时以字段为准；
        // IPv6 字面量含多个冒号，不能按「最后一个冒号后是端口」解析
        let (host, embedded) = match raw.rsplit_once(':') {
            Some((host, port)) if raw.matches(':').count() == 1 => (host, port.parse::<u16>().ok()),
            _ => (raw, None),
        };
        let port = self.port.trim().parse::<u16>().ok().or(embedded)?;
        if host.is_empty() || port == 0 {
            return None;
        }
        Some((host.to_string(), port))
    }

    /// 代理是否可用；关闭、主机为空或端口无效时按直连处理
    pub fn is_active(&self) -> bool {
        self.enabled && self.endpoint().is_some()
    }

    /// WebView2 启动参数；未启用代理或地址不完整时返回 None（走直连）
    #[cfg(target_os = "windows")]
    pub fn webview_arguments(&self) -> Option<String> {
        if !self.is_active() {
            return None;
        }
        let (host, port) = self.endpoint()?;
        Some(format!(
            "--proxy-server={PROXY_SCHEME}://{host}:{port} --proxy-bypass-list={WEBVIEW_BYPASS}"
        ))
    }

    fn proxy_url(&self) -> Option<String> {
        let (host, port) = self.endpoint()?;
        Some(format!("{PROXY_SCHEME}://{host}:{port}"))
    }
}

/// 在 WebKit 首次加载外部页面前配置应用自己的网页会话，不修改系统设置。
#[cfg(target_os = "linux")]
pub fn configure_webkit(
    webview: &tauri::WebviewWindow,
    settings: ProxySettings,
    navigate_to: Option<tauri::Url>,
) -> tauri::Result<()> {
    use webkit2gtk::{
        NetworkProxyMode, NetworkProxySettings, WebContextExt, WebViewExt, WebsiteDataManagerExt,
    };

    let window = webview.clone();
    webview.with_webview(move |platform| {
        let view = platform.inner();
        let Some(manager) = view
            .context()
            .and_then(|context| context.website_data_manager())
        else {
            if navigate_to.is_some() {
                let _ = window.close();
            }
            return;
        };
        if let Some(url) = updater_proxy_url(&settings) {
            let bypass: Vec<_> = NATIVE_BYPASS.split(',').collect();
            let mut proxy = NetworkProxySettings::new(Some(url.as_str()), &bypass);
            manager.set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut proxy));
        } else {
            manager.set_network_proxy_settings(NetworkProxyMode::NoProxy, None);
        }
        finish_navigation(&window, navigate_to);
    })
}

#[cfg(target_os = "macos")]
pub fn configure_webkit(
    webview: &tauri::WebviewWindow,
    settings: ProxySettings,
    navigate_to: Option<tauri::Url>,
) -> tauri::Result<()> {
    use objc2::{msg_send, rc::Retained, sel};
    use objc2_foundation::{NSArray, NSObject};
    use objc2_web_kit::WKWebView;
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::sync::OnceLock;

    // Network.framework 的代理 API（nw_proxy_config_*）与 WKWebsiteDataStore.proxyConfigurations
    // 均从 macOS 14 起提供。这里通过 dlopen/dlsym 运行时解析符号，避免 macOS 12/13 启动时因
    // 缺少动态符号直接崩溃；低版本 macOS 仅跳过 WKWebView 代理注入，原生客户端仍走应用内策略。
    type NwEndpointCreateHost =
        unsafe extern "C" fn(host: *const c_char, port: *const c_char) -> *mut NSObject;
    type NwProxyConfigCreateHttpConnect =
        unsafe extern "C" fn(endpoint: *const NSObject, tls: *const NSObject) -> *mut NSObject;
    type NwProxyConfigSetUsernameAndPassword =
        unsafe extern "C" fn(config: *const NSObject, user: *const c_char, password: *const c_char);
    type NwProxyConfigAddExcludedDomain =
        unsafe extern "C" fn(config: *const NSObject, domain: *const c_char);

    struct NetworkProxyApi {
        endpoint_create_host: NwEndpointCreateHost,
        proxy_config_create_http_connect: NwProxyConfigCreateHttpConnect,
        proxy_config_set_username_and_password: NwProxyConfigSetUsernameAndPassword,
        proxy_config_add_excluded_domain: NwProxyConfigAddExcludedDomain,
    }

    const RTLD_LAZY: c_int = 0x1;

    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }

    fn load_network_proxy_api() -> Option<&'static NetworkProxyApi> {
        static API: OnceLock<Option<NetworkProxyApi>> = OnceLock::new();
        API.get_or_init(|| unsafe {
            let handle = dlopen(
                c"/System/Library/Frameworks/Network.framework/Network".as_ptr(),
                RTLD_LAZY,
            );
            if handle.is_null() {
                return None;
            }
            let endpoint = dlsym(handle, c"nw_endpoint_create_host".as_ptr());
            let create = dlsym(handle, c"nw_proxy_config_create_http_connect".as_ptr());
            let set_auth = dlsym(
                handle,
                c"nw_proxy_config_set_username_and_password".as_ptr(),
            );
            let add_excluded = dlsym(handle, c"nw_proxy_config_add_excluded_domain".as_ptr());
            if endpoint.is_null()
                || create.is_null()
                || set_auth.is_null()
                || add_excluded.is_null()
            {
                return None;
            }
            Some(NetworkProxyApi {
                endpoint_create_host: std::mem::transmute::<*mut c_void, NwEndpointCreateHost>(
                    endpoint,
                ),
                proxy_config_create_http_connect: std::mem::transmute::<
                    *mut c_void,
                    NwProxyConfigCreateHttpConnect,
                >(create),
                proxy_config_set_username_and_password: std::mem::transmute::<
                    *mut c_void,
                    NwProxyConfigSetUsernameAndPassword,
                >(set_auth),
                proxy_config_add_excluded_domain: std::mem::transmute::<
                    *mut c_void,
                    NwProxyConfigAddExcludedDomain,
                >(add_excluded),
            })
        })
        .as_ref()
    }

    let window = webview.clone();
    webview.with_webview(move |platform| unsafe {
        // Tauri 保证闭包在主线程，WKWebView 指针只在闭包内使用。
        let view = &*platform.inner().cast::<WKWebView>();
        let store = view.configuration().websiteDataStore();
        let supports_proxy: bool =
            msg_send![&*store, respondsToSelector: sel!(setProxyConfigurations:)];
        if !supports_proxy {
            if settings.is_active() {
                log::warn!(
                    "[network] 当前 macOS 版本不支持 WKWebView 代理配置，网页请求将使用系统默认网络"
                );
            }
            finish_navigation(&window, navigate_to);
            return;
        }
        let proxy = (|| {
            let url = updater_proxy_url(&settings)?;
            let api = load_network_proxy_api()?;
            let host = CString::new(url.host_str()?.trim_matches(['[', ']'])).ok()?;
            let port = CString::new(url.port_or_known_default()?.to_string()).ok()?;
            let endpoint =
                Retained::from_raw((api.endpoint_create_host)(host.as_ptr(), port.as_ptr()))?;
            let config = Retained::from_raw((api.proxy_config_create_http_connect)(
                &*endpoint,
                std::ptr::null(),
            ))?;
            if !settings.username.is_empty() {
                let user = CString::new(settings.username.as_str()).ok()?;
                let password = CString::new(settings.password.as_str()).ok()?;
                (api.proxy_config_set_username_and_password)(
                    &*config,
                    user.as_ptr(),
                    password.as_ptr(),
                );
            }
            for domain in [c"localhost", c"127.0.0.1", c"::1", c".local"] {
                (api.proxy_config_add_excluded_domain)(&*config, domain.as_ptr());
            }
            Some(config)
        })();
        let configs = match proxy.as_deref() {
            Some(proxy) => NSArray::from_slice(&[proxy]),
            None => NSArray::<NSObject>::new(),
        };
        let _: () = msg_send![&*store, setProxyConfigurations: &*configs];
        finish_navigation(&window, navigate_to);
    })
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn finish_navigation(window: &tauri::WebviewWindow, url: Option<tauri::Url>) {
    if let Some(url) = url {
        if let Err(error) = window.navigate(url) {
            log::warn!("[network] 无法打开登录页：{error}");
            let _ = window.close();
        }
    }
}

/// 读取配置里的代理设置；缺失时等同于直连
pub fn read_settings() -> ProxySettings {
    let config = app_config::read_config_value();
    let text = |key: &str| match config.get(key) {
        Some(serde_json::Value::String(value)) => value.clone(),
        Some(serde_json::Value::Number(value)) => value.to_string(),
        _ => String::new(),
    };
    ProxySettings {
        enabled: config
            .get("network.proxy.enabled")
            .and_then(|value| value.as_bool())
            .unwrap_or(false),
        host: text("network.proxy.host"),
        port: text("network.proxy.port"),
        username: text("network.proxy.username"),
        password: text("network.proxy.password"),
    }
}

fn bypass() -> Option<reqwest::NoProxy> {
    reqwest::NoProxy::from_string(NATIVE_BYPASS)
}

fn build_proxy(settings: &ProxySettings) -> Option<reqwest::Proxy> {
    if !settings.is_active() {
        return None;
    }
    let url = settings.proxy_url()?;
    let mut proxy = match reqwest::Proxy::all(url) {
        Ok(proxy) => proxy,
        Err(error) => {
            log::warn!("[network] 代理地址无效，按直连处理: {error}");
            return None;
        }
    };
    if !settings.username.is_empty() {
        proxy = proxy.basic_auth(&settings.username, &settings.password);
    }
    Some(proxy.no_proxy(bypass()))
}

/// 为异步客户端注入网络策略：配置代理时使用显式代理，否则强制直连
pub fn apply(builder: reqwest::ClientBuilder, settings: &ProxySettings) -> reqwest::ClientBuilder {
    match build_proxy(settings) {
        Some(proxy) => builder.proxy(proxy),
        None => builder.no_proxy(),
    }
}

/// 为阻塞客户端注入网络策略，语义与 [`apply`] 一致
pub fn apply_blocking(
    builder: reqwest::blocking::ClientBuilder,
    settings: &ProxySettings,
) -> reqwest::blocking::ClientBuilder {
    match build_proxy(settings) {
        Some(proxy) => builder.proxy(proxy),
        None => builder.no_proxy(),
    }
}

/// 为更新器注入网络策略；更新器只接受 URL，因此认证信息编码进 URL
pub fn apply_updater(builder: UpdaterBuilder, settings: &ProxySettings) -> UpdaterBuilder {
    if let Some(url) = updater_proxy_url(settings) {
        return builder.proxy(url);
    }
    builder.no_proxy()
}

fn updater_proxy_url(settings: &ProxySettings) -> Option<tauri::Url> {
    if !settings.is_active() {
        return None;
    }
    let raw = settings.proxy_url()?;
    let mut url = match tauri::Url::parse(&raw) {
        Ok(url) => url,
        Err(error) => {
            log::warn!("[network] 更新器代理地址无效，按直连处理: {error}");
            return None;
        }
    };
    if !settings.username.is_empty() {
        let _ = url.set_username(&settings.username);
        if !settings.password.is_empty() {
            let _ = url.set_password(Some(&settings.password));
        }
    }
    Some(url)
}
