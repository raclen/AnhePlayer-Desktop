use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// 与 WebView2 DISK_CACHE / CACHE_STORAGE 两种清理类型对应，不统计用户资料。
#[cfg(any(target_os = "windows", test))]
pub fn windows_cache_roots(profile: &Path) -> Vec<PathBuf> {
    [
        profile.join("Cache"),
        profile.join("Code Cache"),
        profile.join("Service Worker").join("CacheStorage"),
    ]
    .into()
}

/// WKWebView 没有公开的缓存字节统计接口，只统计本应用的资源缓存目录。
#[cfg(any(target_os = "macos", test))]
pub fn macos_cache_roots(cache_dir: &Path, webkit_dir: &Path) -> Vec<PathBuf> {
    vec![
        cache_dir.join("WebKit").join("NetworkCache"),
        cache_dir.join("WebKit").join("CacheStorage"),
        cache_dir.join("WebKitCache"),
        webkit_dir.join("WebsiteData").join("FetchCache"),
        webkit_dir.join("WebsiteData").join("CacheStorage"),
    ]
}

pub fn cache_size(roots: &[PathBuf]) -> io::Result<u64> {
    roots.iter().try_fold(0u64, |total, root| {
        // CacheStorage 的父目录也可能被改成 junction，不能只检查最末一级。
        for ancestor in root.ancestors() {
            match fs::symlink_metadata(ancestor) {
                Ok(meta) if is_link(&meta) => return Ok(total),
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        dir_size(root, 0).map(|size| total.saturating_add(size))
    })
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn dir_size(path: &Path, depth: u32) -> io::Result<u64> {
    if depth > 32 {
        return Err(io::Error::other("缓存目录层级过深"));
    }
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    // 不跟随软链接或 Windows junction，防止把应用外的文件误算成可清理缓存。
    if is_link(&meta) {
        return Ok(0);
    }
    if meta.is_file() {
        return Ok(meta.len());
    }
    if !meta.is_dir() {
        return Ok(0);
    }
    fs::read_dir(path)?.try_fold(0u64, |total, entry| {
        let size = dir_size(&entry?.path(), depth + 1)?;
        Ok(total.saturating_add(size))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn fixture() -> PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let root = std::env::current_dir()
            .unwrap()
            .join("temp")
            .join("cache-management")
            .join("native-tests")
            .join(format!(
                "{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write(root: &Path, name: &str, size: usize) {
        let path = root.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![0u8; size]).unwrap();
    }

    fn link_directory(target: &Path, link: &Path) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // junction 不需要管理员软链接权限；所有路径均在项目 temp 测试夹具中。
            let output = std::process::Command::new("cmd.exe")
                .args(["/c", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .creation_flags(0x08000000)
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[test]
    fn windows_only_counts_clearable_cache() {
        let root = fixture();
        write(&root, "Cache/Cache_Data/data_1", 11);
        write(&root, "Code Cache/js/code", 13);
        write(&root, "Service Worker/CacheStorage/resource", 17);
        for name in [
            "Cookies",
            "Local Storage/state",
            "IndexedDB/history",
            "GPUCache/shader",
            "Service Worker/Database/registration",
            "app-config.json",
            "local-music.json",
        ] {
            write(&root, name, 101);
        }
        assert_eq!(cache_size(&windows_cache_roots(&root)).unwrap(), 41);
    }

    #[test]
    fn macos_does_not_count_webkit_user_data() {
        let root = fixture();
        let cache = root.join("Caches/com.anhe.player");
        let webkit = root.join("WebKit/com.anhe.player");
        write(&cache, "WebKit/NetworkCache/resource", 19);
        write(&webkit, "WebsiteData/FetchCache/resource", 23);
        write(&webkit, "WebsiteData/IndexedDB/history", 101);
        write(&webkit, "WebsiteData/LocalStorage/state", 101);
        assert_eq!(cache_size(&macos_cache_roots(&cache, &webkit)).unwrap(), 42);
    }

    #[test]
    fn missing_cache_is_zero() {
        assert_eq!(cache_size(&windows_cache_roots(&fixture())).unwrap(), 0);
    }

    #[test]
    fn nested_files_are_counted() {
        let root = fixture();
        write(&root, "Cache/a/b/c/file", 37);
        assert_eq!(cache_size(&windows_cache_roots(&root)).unwrap(), 37);
    }

    #[test]
    fn linked_directory_is_not_followed() {
        let root = fixture();
        write(&root, "outside/data", 101);
        let target = root.join("outside");
        let link = root.join("Cache");
        link_directory(&target, &link);
        assert_eq!(cache_size(&windows_cache_roots(&root)).unwrap(), 0);
    }

    #[test]
    fn linked_cache_parent_is_not_followed() {
        let root = fixture();
        write(&root, "outside/CacheStorage/data", 101);
        link_directory(&root.join("outside"), &root.join("Service Worker"));
        assert_eq!(cache_size(&windows_cache_roots(&root)).unwrap(), 0);
    }

    #[test]
    fn excessive_depth_is_an_error_not_fake_zero() {
        let root = fixture();
        let name = format!("Cache/{}file", "d/".repeat(33));
        write(&root, &name, 3);
        assert!(cache_size(&windows_cache_roots(&root)).is_err());
    }
}
