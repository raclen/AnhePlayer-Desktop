//! 清理 WebView 登录 Cookie。
//!
//! wry 的 `delete_cookie` 会先用 `cookie::Cookie` 重建原生 Cookie，而该类型会把
//! `.music.163.com` 这类域 Cookie 的前导点剥掉，导致底层存储无法按域匹配并删除失败。
//! 这里直接使用各平台原生 Cookie 对象或原始字段完成删除，避免经过有损转换。

use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::WebviewWindow;

const COOKIE_IO_TIMEOUT: Duration = Duration::from_secs(30);

type DeleteResult = Result<usize, String>;

struct Reply {
    sender: Mutex<Option<tokio::sync::oneshot::Sender<DeleteResult>>>,
}

impl Reply {
    fn new(sender: tokio::sync::oneshot::Sender<DeleteResult>) -> Self {
        Self {
            sender: Mutex::new(Some(sender)),
        }
    }

    fn send(&self, result: DeleteResult) {
        if let Some(sender) = self
            .sender
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            let _ = sender.send(result);
        }
    }
}

#[derive(Clone)]
struct CookieFilter {
    hosts: Vec<String>,
    names: Option<Vec<String>>,
}

impl CookieFilter {
    fn from_urls(urls: &[&str], names: Option<&[&str]>) -> Self {
        let mut hosts: Vec<String> = Vec::new();
        for url in urls {
            let Some(host) = tauri::Url::parse(url)
                .ok()
                .and_then(|parsed| parsed.host_str().map(str::to_ascii_lowercase))
            else {
                continue;
            };
            if !hosts.contains(&host) {
                hosts.push(host);
            }
        }
        Self {
            hosts,
            names: names.map(|names| names.iter().map(|name| (*name).to_string()).collect()),
        }
    }

    fn name_allowed(&self, name: &str) -> bool {
        match &self.names {
            Some(names) => names.iter().any(|allowed| allowed == name),
            None => true,
        }
    }

    fn host_allowed(&self, cookie_domain: &str) -> bool {
        self.hosts
            .iter()
            .any(|host| cookie_domain_matches_host(cookie_domain, host))
    }

    fn allows(&self, cookie_domain: &str, name: &str) -> bool {
        self.name_allowed(name) && self.host_allowed(cookie_domain)
    }
}

/// Cookie 的 Domain 属性是否适用于目标主机：相等，或目标主机是其子域。
fn cookie_domain_matches_host(cookie_domain: &str, host: &str) -> bool {
    let domain = cookie_domain.trim_start_matches('.').to_ascii_lowercase();
    let host = host.to_ascii_lowercase();
    if domain.is_empty() || host.is_empty() {
        return false;
    }
    host == domain || host.ends_with(&format!(".{domain}"))
}

async fn await_reply(receiver: tokio::sync::oneshot::Receiver<DeleteResult>) -> DeleteResult {
    tokio::time::timeout(COOKIE_IO_TIMEOUT, receiver)
        .await
        .map_err(|_| "清理登录状态超时，请稍后重试".to_string())?
        .map_err(|_| "清理登录状态未完成".to_string())?
}

/// 删除目标站点可见的 WebView Cookie。
///
/// `urls` 决定要清理的站点域族；`names` 为 `None` 时删除该站点可见的全部 Cookie，
/// 否则只删除指定名称的 Cookie。返回实际删除的 Cookie 数量。
pub async fn delete_cookies(
    window: &WebviewWindow,
    urls: &[&str],
    names: Option<&[&str]>,
) -> DeleteResult {
    let filter = CookieFilter::from_urls(urls, names);
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let reply = Arc::new(Reply::new(sender));

    #[cfg(target_os = "linux")]
    {
        use std::cell::RefCell;
        use std::collections::{HashSet, VecDeque};
        use std::rc::Rc;
        use webkit2gtk::{CookieManager, CookieManagerExt, WebContextExt, WebViewExt};

        struct LinuxState {
            manager: CookieManager,
            urls: VecDeque<String>,
            filter: CookieFilter,
            pending: Vec<soup::Cookie>,
            seen: HashSet<String>,
            deleted: usize,
            reply: Arc<Reply>,
        }

        fn fail_linux(state: &Rc<RefCell<LinuxState>>, message: String) {
            state.borrow().reply.send(Err(message));
        }

        fn delete_next(state: Rc<RefCell<LinuxState>>) {
            let (manager, mut cookie) = {
                let mut current = state.borrow_mut();
                match current.pending.pop() {
                    Some(cookie) => (current.manager.clone(), cookie),
                    None => {
                        let deleted = current.deleted;
                        drop(current);
                        state.borrow().reply.send(Ok(deleted));
                        return;
                    }
                }
            };
            let next = state.clone();
            manager.delete_cookie(
                &mut cookie,
                None::<&webkit2gtk::gio::Cancellable>,
                move |result| match result {
                    Ok(()) => {
                        next.borrow_mut().deleted += 1;
                        delete_next(next);
                    }
                    Err(error) => fail_linux(&next, format!("删除登录 Cookie 失败：{error}")),
                },
            );
        }

        fn fetch_next(state: Rc<RefCell<LinuxState>>) {
            let (manager, url) = {
                let mut current = state.borrow_mut();
                match current.urls.pop_front() {
                    Some(url) => (current.manager.clone(), url),
                    None => {
                        drop(current);
                        delete_next(state);
                        return;
                    }
                }
            };
            let next = state.clone();
            manager.cookies(
                &url,
                None::<&webkit2gtk::gio::Cancellable>,
                move |result| match result {
                    Ok(cookies) => {
                        {
                            let mut current = next.borrow_mut();
                            for mut cookie in cookies {
                                let name = cookie
                                    .name()
                                    .map(|value| value.to_string())
                                    .unwrap_or_default();
                                let domain = cookie
                                    .domain()
                                    .map(|value| value.to_string())
                                    .unwrap_or_default();
                                if !current.filter.allows(&domain, &name) {
                                    continue;
                                }
                                let path = cookie
                                    .path()
                                    .map(|value| value.to_string())
                                    .unwrap_or_default();
                                // 域字符串必须保留是否带前导点的区别：libsoup 以原始域作为
                                // 哈希键，host-only 与域 Cookie 是两条独立记录。
                                let key = format!(
                                    "{}\0{}\0{}",
                                    domain.to_ascii_lowercase(),
                                    name,
                                    path
                                );
                                if current.seen.insert(key) {
                                    current.pending.push(cookie);
                                }
                            }
                        }
                        fetch_next(next);
                    }
                    Err(error) => fail_linux(&next, format!("读取登录 Cookie 失败：{error}")),
                },
            );
        }

        let target_urls: VecDeque<String> = urls.iter().map(|url| (*url).to_string()).collect();
        let callback_reply = reply.clone();
        let result = window.with_webview(move |webview| {
            let manager = webview
                .inner()
                .context()
                .and_then(|context| context.cookie_manager());
            let Some(manager) = manager else {
                callback_reply.send(Err("无法访问登录 Cookie 存储".to_string()));
                return;
            };
            let state = Rc::new(RefCell::new(LinuxState {
                manager,
                urls: target_urls,
                filter,
                pending: Vec::new(),
                seen: HashSet::new(),
                deleted: 0,
                reply: callback_reply,
            }));
            fetch_next(state);
        });
        if let Err(error) = result {
            return Err(format!("无法访问登录 Cookie 存储：{error}"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        use block2::RcBlock;
        use objc2::rc::Retained;
        use objc2_foundation::{NSArray, NSHTTPCookie};
        use objc2_web_kit::{WKHTTPCookieStore, WKWebView};
        use std::cell::{Cell, RefCell};
        use std::rc::Rc;

        struct MacState {
            store: Retained<WKHTTPCookieStore>,
            pending: RefCell<Vec<Retained<NSHTTPCookie>>>,
            deleted: Cell<usize>,
            reply: Arc<Reply>,
        }

        fn delete_next(state: Rc<MacState>) {
            let Some(cookie) = state.pending.borrow_mut().pop() else {
                state.reply.send(Ok(state.deleted.get()));
                return;
            };
            let next = state.clone();
            let handler = RcBlock::new(move || {
                next.deleted.set(next.deleted.get() + 1);
                delete_next(next.clone());
            });
            unsafe {
                state
                    .store
                    .deleteCookie_completionHandler(&cookie, Some(&handler));
            }
        }

        let callback_reply = reply.clone();
        let result = window.with_webview(move |webview| unsafe {
            let view = &*webview.inner().cast::<WKWebView>();
            let store = view.configuration().websiteDataStore().httpCookieStore();
            let store_for_get = store.clone();
            let handler = RcBlock::new(
                move |cookies: std::ptr::NonNull<NSArray<NSHTTPCookie>>| {
                    let cookies = cookies.as_ref();
                    let mut pending = Vec::new();
                    for index in 0..cookies.count() {
                        let cookie = cookies.objectAtIndex(index);
                        let name = cookie.name().to_string();
                        if !filter.name_allowed(&name) {
                            continue;
                        }
                        let domain = cookie.domain().to_string();
                        if !filter.host_allowed(&domain) {
                            continue;
                        }
                        pending.push(cookie);
                    }
                    let state = Rc::new(MacState {
                        store: store_for_get.clone(),
                        pending: RefCell::new(pending),
                        deleted: Cell::new(0),
                        reply: callback_reply.clone(),
                    });
                    delete_next(state);
                },
            );
            store.getAllCookies(&handler);
        });
        if let Err(error) = result {
            return Err(format!("无法访问登录 Cookie 存储：{error}"));
        }
    }

    #[cfg(target_os = "windows")]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
        use webview2_com::{CoTaskMemPWSTR, GetCookiesCompletedHandler};
        use windows_core::{Interface, PCWSTR, PWSTR};

        let callback_reply = reply.clone();
        let result = window.with_webview(move |webview| unsafe {
            let outcome = (|| -> windows_core::Result<()> {
                let manager = webview
                    .controller()
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_2>()?
                    .CookieManager()?;
                let callback_manager = manager.clone();
                let handler_reply = callback_reply.clone();
                let handler =
                    GetCookiesCompletedHandler::create(Box::new(move |status, cookies| {
                        if let Err(error) = status {
                            handler_reply.send(Err(format!("读取登录 Cookie 失败：{error}")));
                            return Ok(());
                        }
                        let Some(cookies) = cookies else {
                            handler_reply.send(Ok(0));
                            return Ok(());
                        };
                        let outcome = (|| -> windows_core::Result<usize> {
                            let mut count = 0u32;
                            cookies.Count(&mut count)?;
                            let mut deleted = 0usize;
                            for index in 0..count {
                                let cookie = cookies.GetValueAtIndex(index)?;
                                let mut raw_name = PWSTR::null();
                                cookie.Name(&mut raw_name)?;
                                let name = CoTaskMemPWSTR::from(raw_name).to_string();
                                if !filter.name_allowed(&name) {
                                    continue;
                                }
                                let mut raw_domain = PWSTR::null();
                                cookie.Domain(&mut raw_domain)?;
                                let domain = CoTaskMemPWSTR::from(raw_domain).to_string();
                                if !filter.host_allowed(&domain) {
                                    continue;
                                }
                                callback_manager.DeleteCookie(&cookie)?;
                                deleted += 1;
                            }
                            Ok(deleted)
                        })();
                        handler_reply.send(
                            outcome.map_err(|error| format!("删除登录 Cookie 失败：{error}")),
                        );
                        Ok(())
                    }));
                manager.GetCookies(PCWSTR::null(), &handler)?;
                Ok(())
            })();
            if let Err(error) = outcome {
                callback_reply.send(Err(format!("无法访问登录 Cookie 存储：{error}")));
            }
        });
        if let Err(error) = result {
            return Err(format!("无法访问登录 Cookie 存储：{error}"));
        }
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = filter;
        reply.send(Err("当前平台不支持清理登录状态".to_string()));
    }

    await_reply(receiver).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domain_matching_accepts_domain_cookie_and_parent_domain() {
        assert!(cookie_domain_matches_host(".music.163.com", "music.163.com"));
        assert!(cookie_domain_matches_host("music.163.com", "music.163.com"));
        assert!(cookie_domain_matches_host(".163.com", "music.163.com"));
        assert!(cookie_domain_matches_host(".qq.com", "y.qq.com"));
        assert!(cookie_domain_matches_host(".QQ.COM", "Y.QQ.COM"));
    }

    #[test]
    fn domain_matching_rejects_lookalike_hosts() {
        assert!(!cookie_domain_matches_host("evilmusic.163.com", "music.163.com"));
        assert!(!cookie_domain_matches_host(".163.com", "not163.com"));
        assert!(!cookie_domain_matches_host(".music.163.com.evil.test", "music.163.com"));
        assert!(!cookie_domain_matches_host("", "music.163.com"));
    }

    #[test]
    fn filter_selects_requested_hosts_and_names() {
        let filter = CookieFilter::from_urls(
            &["https://music.163.com/", "https://y.qq.com/"],
            Some(&["MUSIC_U", "qqmusic_key"]),
        );
        assert!(filter.allows("music.163.com", "MUSIC_U"));
        assert!(filter.allows(".music.163.com", "MUSIC_U"));
        assert!(filter.allows(".163.com", "MUSIC_U"));
        assert!(filter.allows(".qq.com", "qqmusic_key"));
        assert!(!filter.allows(".example.com", "MUSIC_U"));
        assert!(!filter.allows(".music.163.com", "NMTID"));
    }

    #[test]
    fn filter_without_names_matches_every_cookie_on_target_domains() {
        let filter = CookieFilter::from_urls(&["https://music.163.com"], None);
        assert!(filter.allows(".music.163.com", "MUSIC_U"));
        assert!(filter.allows("music.163.com", "__csrf"));
        assert!(!filter.allows("example.com", "__csrf"));
    }
}
