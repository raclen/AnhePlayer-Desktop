// 音频标签写入：下载完成后嵌入封面与歌词（lofty 多格式尽力而为）。
//
// - write_audio_meta：封面 URL 由 Rust 侧直接下载（http_request 通道只支持文本，二进制走不了）；
//   歌词与封面按文件主标签格式写入：
//      mp3 → ID3v2（USLT 歌词帧 + APIC 封面帧）
//      m4a → MP4 ilst（©lyr 歌词 + covr 封面）
//      flac/ogg/opus → VorbisComments（UNSYNCEDLYRICS / METADATA_BLOCK_PICTURE）
// - 返回 true 仅表示本次封面已回读确认；封面失败仍保存文本，标签写入失败则保留原文件。

use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::id3::v2::{Frame, FrameId, Id3v2Tag};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::items::Timestamp;
use lofty::tag::{Accessor, ItemKey, Tag, TagExt};
use lofty::TextEncoding;

use super::network;

static TAG_TMP_SEQ: AtomicU64 = AtomicU64::new(0);
const MAX_COVER_BYTES: usize = 10 * 1024 * 1024;
const COVER_TIMEOUT: Duration = Duration::from_secs(5);
const COVER_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

/// 落盘时同时写入的音频文本标签；所有字段可选，旧调用方不传即保持原行为。
#[derive(Default)]
struct TextTags {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    year: Option<u16>,
    track: Option<u32>,
    disc: Option<u32>,
    genre: Option<String>,
}

impl TextTags {
    fn has_any(&self) -> bool {
        self.title.is_some()
            || self.artist.is_some()
            || self.album.is_some()
            || self.year.is_some()
            || self.track.is_some()
            || self.disc.is_some()
            || self.genre.is_some()
    }
}

fn clean_text(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// 只取前四位连续数字作为年份，避免把 "2024-05-01" 整体塞进 ID3 日期字段。
fn parse_year(value: &str) -> Option<u16> {
    let bytes = value.as_bytes();
    for window in bytes.windows(4) {
        if !window.iter().all(u8::is_ascii_digit) {
            continue;
        }
        let Ok(year) = std::str::from_utf8(window).ok()?.parse::<u16>() else {
            continue;
        };
        if (1000..=9999).contains(&year) {
            return Some(year);
        }
    }
    None
}

#[tauri::command]
pub async fn write_audio_meta(
    file_path: String,
    cover_url: Option<String>,
    lyrics: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    year: Option<String>,
    track: Option<u32>,
    disc: Option<u32>,
    genre: Option<String>,
) -> Result<bool, String> {
    let lyrics = clean_text(lyrics);
    let text_tags = TextTags {
        title: clean_text(title),
        artist: clean_text(artist),
        album: clean_text(album),
        year: clean_text(year).and_then(|value| parse_year(&value)),
        track: track.filter(|value| *value > 0),
        disc: disc.filter(|value| *value > 0),
        genre: clean_text(genre),
    };

    // 封面支持在线 URL 或本机已有图片文件路径；失败仅意味着这次只写文本
    let cover = match cover_url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty())
    {
        Some(src) if src.starts_with("http://") || src.starts_with("https://") => {
            download_cover(&src).await.ok()
        }
        Some(src) if Path::new(&src).is_file() => read_local_cover(&src).ok(),
        _ => None,
    };

    if cover.is_none() && lyrics.is_none() && !text_tags.has_any() {
        return Ok(false);
    }

    // lofty 读写是同步 IO，放到阻塞线程池执行
    tauri::async_runtime::spawn_blocking(move || write_tags(&file_path, cover, lyrics, text_tags))
        .await
        .map_err(|e| e.to_string())?
}

fn read_local_cover(path: &str) -> Result<(Vec<u8>, MimeType), String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("封面路径不是普通文件".to_string());
    }
    check_cover_size(meta.len())?;
    // 多读一个字节以检测读取期间增长的文件，不按 metadata 无界分配。
    let mut bytes = Vec::new();
    file.take((MAX_COVER_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let mime = cover_mime(&bytes)?;
    Ok((bytes, mime))
}

fn cover_referer(url: &reqwest::Url) -> Option<&'static str> {
    let host = url.host_str()?;
    let belongs_to =
        |domain: &str| host.eq_ignore_ascii_case(domain) || host.ends_with(&format!(".{domain}"));
    if belongs_to("163.com") || belongs_to("126.net") {
        Some("https://music.163.com/")
    } else if belongs_to("qq.com") || belongs_to("qpic.cn") || belongs_to("gtimg.cn") {
        Some("https://y.qq.com/")
    } else if belongs_to("kuwo.cn") || belongs_to("kuwo.com") {
        Some("https://www.kuwo.cn/")
    } else if belongs_to("kugou.com") {
        Some("https://www.kugou.com/")
    } else if belongs_to("migu.cn") || belongs_to("cmvideo.cn") {
        Some("https://music.migu.cn/")
    } else if belongs_to("douyin.com") || belongs_to("douyincdn.com") || belongs_to("byteimg.com") {
        Some("https://music.douyin.com/")
    } else {
        None
    }
}

pub(crate) async fn download_cover(url: &str) -> Result<(Vec<u8>, MimeType), String> {
    let url = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    let settings = network::read_settings();
    let client = network::apply(
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::limited(5))
            .timeout(COVER_TIMEOUT),
        &settings,
    )
    .build()
    .map_err(|e| e.to_string())?;

    let mut request = client
        .get(url.clone())
        .header(reqwest::header::USER_AGENT, COVER_USER_AGENT)
        .header(reqwest::header::ACCEPT, "image/*");
    if let Some(referer) = cover_referer(&url) {
        request = request.header(reqwest::header::REFERER, referer);
    }
    let mut resp = request.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    if let Some(len) = resp.content_length() {
        check_cover_size(len)?;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        check_cover_size((bytes.len() + chunk.len()) as u64)?;
        bytes.extend_from_slice(&chunk);
    }
    let mime = cover_mime(&bytes)?;
    Ok((bytes, mime))
}

fn check_cover_size(len: u64) -> Result<(), String> {
    if len > MAX_COVER_BYTES as u64 {
        return Err("封面超过 10 MiB 限制".to_string());
    }
    Ok(())
}

/// MIME 只取自图片魔数；响应头与文件/URL 后缀不能证明响应是图片。
fn cover_mime(bytes: &[u8]) -> Result<MimeType, String> {
    check_cover_size(bytes.len() as u64)?;
    if bytes.is_empty() {
        return Err("封面内容为空".to_string());
    }
    if bytes.len() > 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok(MimeType::Jpeg);
    }
    if bytes.len() > 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(MimeType::Png);
    }
    if bytes.len() > 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Ok(MimeType::Gif);
    }
    if bytes.len() > 16
        && bytes.starts_with(b"RIFF")
        && &bytes[8..12] == b"WEBP"
        && matches!(&bytes[12..16], b"VP8 " | b"VP8L" | b"VP8X")
    {
        return Ok(MimeType::from_str("image/webp"));
    }
    Err("封面不是支持的图片内容".to_string())
}

fn write_tags(
    file_path: &str,
    cover: Option<(Vec<u8>, MimeType)>,
    lyrics: Option<String>,
    text_tags: TextTags,
) -> Result<bool, String> {
    let src = Path::new(file_path);
    let parent = src
        .parent()
        .ok_or_else(|| "无法定位音频所在目录".to_string())?;
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty())
        .unwrap_or("tmp");
    let seq = TAG_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".anhe_tag_{}_{}.{}", std::process::id(), seq, ext));

    // 独占创建暂存路径，避免覆盖另一次调用或遗留的副本。
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| e.to_string())?;

    let result = (|| {
        let first = write_tag_copy(
            src,
            &tmp_path,
            cover.as_ref(),
            lyrics.as_deref(),
            &text_tags,
        );
        let cover_written = if cover.is_some() && !matches!(first, Ok(true)) {
            // 格式可能不支持这张图片；从原文件重新开始，保住旧封面和本次文本。
            write_tag_copy(src, &tmp_path, None, lyrics.as_deref(), &text_tags)?
        } else {
            first?
        };
        // 同目录替换失败时不直接复制覆盖，避免 Err 却已截断原文件。
        fs::rename(&tmp_path, src).map_err(|e| format!("替换音频文件失败：{e}"))?;
        Ok(cover_written)
    })();
    let _ = fs::remove_file(&tmp_path);
    result
}

fn write_tag_copy(
    src: &Path,
    tmp_path: &Path,
    cover: Option<&(Vec<u8>, MimeType)>,
    lyrics: Option<&str>,
    text_tags: &TextTags,
) -> Result<bool, String> {
    fs::copy(src, tmp_path).map_err(|e| e.to_string())?;
    let mut tagged = Probe::open(tmp_path)
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| e.to_string())?;

    if cover.is_none() && lyrics.is_none() && !text_tags.has_any() {
        return Ok(false);
    }

    // 无主标签时按文件格式新建（mp3 → ID3v2，m4a → MP4 ilst，flac/ogg → VorbisComments）
    if tagged.primary_tag().is_none() {
        let tag_type = tagged.primary_tag_type();
        tagged.insert_tag(Tag::new(tag_type));
    }

    let is_mp3 = tagged.file_type() == FileType::Mpeg;
    let tag = tagged
        .primary_tag_mut()
        .ok_or_else(|| "无法创建标签容器".to_string())?;

    // 文本标签只在调用方传入非空值时写入，避免把已有标签清空。
    if let Some(value) = &text_tags.title {
        tag.set_title(value.clone());
    }
    if let Some(value) = &text_tags.artist {
        tag.set_artist(value.clone());
    }
    if let Some(value) = &text_tags.album {
        tag.set_album(value.clone());
    }
    if let Some(value) = &text_tags.genre {
        tag.set_genre(value.clone());
    }
    if let Some(value) = text_tags.track {
        tag.set_track(value);
    }
    if let Some(value) = text_tags.disc {
        tag.set_disk(value);
    }
    if let Some(year) = text_tags.year {
        tag.set_date(Timestamp {
            year,
            ..Default::default()
        });
    }

    if let Some(text) = lyrics {
        // UnsyncLyrics：ID3v2 → USLT 帧，MP4 → ©lyr，Vorbis → UNSYNCEDLYRICS
        tag.insert_text(ItemKey::UnsyncLyrics, text.to_string());
    }

    if let Some((data, mime)) = cover {
        // 先清掉同类旧封面再写入，避免重复图
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(
            Picture::unchecked(data.clone())
                .pic_type(PictureType::CoverFront)
                .mime_type(mime.clone())
                .description("Cover")
                .build(),
        );
    }

    if is_mp3 {
        write_compatible_mp3_tag(tmp_path, tag)?;
    } else {
        tagged
            .save_to_path(tmp_path, WriteOptions::default())
            .map_err(|e| e.to_string())?;
    }

    let meta = fs::metadata(tmp_path).map_err(|e| e.to_string())?;
    if meta.len() == 0 {
        return Err("写入后的音频副本为空".to_string());
    }
    let saved = Probe::open(tmp_path)
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| e.to_string())?;
    let tag = saved
        .primary_tag()
        .ok_or_else(|| "写入后的音频缺少主标签".to_string())?;
    verify_requested_tags(tag, lyrics, text_tags)?;
    // MP4 covr 回读的 PictureType 为 Other，按实际图片字节确认，不要求 CoverFront。
    Ok(cover.is_some_and(|(data, _)| tag.pictures().iter().any(|p| p.data() == data)))
}

fn write_compatible_mp3_tag(path: &Path, tag: &Tag) -> Result<(), String> {
    let mut id3 = Id3v2Tag::from(tag.clone());
    // Lofty 的 v2.3 写入会丢弃这些 v2.4 帧，合并参与者信息，并截断复杂日期。
    // 只有可无损表示时才用 v2.3，否则保留 v2.4，不能为缩略图牺牲已有标签。
    let use_v23 = id3.iter().all(|frame| {
        if matches!(
            frame.id_str(),
            "ASPI"
                | "EQU2"
                | "RVA2"
                | "SEEK"
                | "SIGN"
                | "TDEN"
                | "TDRL"
                | "TDTG"
                | "TMOO"
                | "TPRO"
                | "TSOA"
                | "TSOP"
                | "TSOT"
                | "TSST"
                | "TIPL"
                | "TMCL"
        ) {
            return false;
        }
        match frame {
            Frame::Timestamp(value) => {
                value.timestamp
                    == Timestamp {
                        year: value.timestamp.year,
                        ..Default::default()
                    }
            }
            Frame::Text(value) => !value.value.contains('\0'),
            _ => true,
        }
    });
    // 两个版本都显式使用 UTF-16 APIC 描述，避免默认 UTF-8 的 Shell 兼容问题。
    let pictures: Vec<_> = id3
        .iter()
        .filter_map(|frame| match frame {
            Frame::Picture(picture) => Some(picture.clone()),
            _ => None,
        })
        .collect();
    // Lofty 按整个图片帧去重，改编码后不算同一帧；先移除旧 APIC，避免重复封面。
    id3.remove(&FrameId::Valid("APIC".into())).for_each(drop);
    for mut picture in pictures {
        picture.encoding = TextEncoding::UTF16;
        id3.insert(Frame::Picture(picture));
    }
    id3.save_to_path(path, WriteOptions::default().use_id3v23(use_v23))
        .map_err(|e| e.to_string())
}

fn verify_requested_tags(tag: &Tag, lyrics: Option<&str>, text: &TextTags) -> Result<(), String> {
    for (name, expected, actual) in [
        ("标题", text.title.as_deref(), tag.title()),
        ("歌手", text.artist.as_deref(), tag.artist()),
        ("专辑", text.album.as_deref(), tag.album()),
        ("流派", text.genre.as_deref(), tag.genre()),
    ] {
        if expected.is_some() && expected != actual.as_deref() {
            return Err(format!("写入后的{name}校验失败"));
        }
    }
    for (name, matches) in [
        (
            "年份",
            text.year
                .is_none_or(|v| tag.date().is_some_and(|d| d.year == v)),
        ),
        ("音轨", text.track.is_none_or(|v| tag.track() == Some(v))),
        ("碟号", text.disc.is_none_or(|v| tag.disk() == Some(v))),
        (
            "歌词",
            lyrics.is_none_or(|v| tag.get_strings(ItemKey::UnsyncLyrics).any(|s| s == v)),
        ),
    ] {
        if !matches {
            return Err(format!("写入后的{name}校验失败"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::path::PathBuf;
    use std::thread;

    // 1×1 PNG，无需外部文件或图像工具。
    const PNG: &[u8] = &[
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0,
        1, 165, 246, 69, 64, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let repo = Path::new(env!("CARGO_MANIFEST_DIR"))
                .ancestors()
                .find(|p| p.join("src-tauri/src/commands/audio_tag.rs").is_file())
                .expect("测试必须位于桌面仓库内");
            let path = repo.join("temp").join(format!(
                "audio-tag-test-{}-{}",
                std::process::id(),
                TAG_TMP_SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn mp3(&self) -> PathBuf {
            // 四个 MPEG1 Layer III 帧：128 kbps / 44.1 kHz，只供标签读写。
            let path = self.0.join("fixture.mp3");
            let mut data = vec![0; 417 * 4];
            for frame in data.chunks_mut(417) {
                frame[..4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x64]);
            }
            fs::write(&path, data).unwrap();
            path
        }

        fn assert_no_staging_files(&self) {
            assert!(fs::read_dir(&self.0).unwrap().all(|entry| !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".anhe_tag_")));
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn read_tag(path: &Path) -> Tag {
        Probe::open(path)
            .unwrap()
            .read()
            .unwrap()
            .primary_tag()
            .unwrap()
            .clone()
    }

    async fn invoke(
        path: &Path,
        cover: Option<String>,
        lyrics: Option<String>,
    ) -> Result<bool, String> {
        write_audio_meta(
            path.to_string_lossy().into_owned(),
            cover,
            lyrics,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
    }

    // 原始 HTTP 服务可测无 Content-Length 的分块响应；只监听本机，等待与读写均有界。
    fn serve(response: Vec<u8>) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let handle = thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(std::time::Instant::now() < deadline, "未收到封面请求");
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(e) => panic!("{e}"),
                }
            };
            // Windows 的 accepted socket 会继承非阻塞状态；读写超时仅对阻塞流生效。
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            stream
                .set_write_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") && request.len() < 16384 {
                let mut byte = [0];
                if stream.read(&mut byte).unwrap() == 0 {
                    break;
                }
                request.push(byte[0]);
            }
            // 客户端拒绝超大响应时允许提前断开连接。
            let _ = stream.write_all(&response);
            String::from_utf8(request).unwrap()
        });
        (format!("http://{addr}/misleading.jpg"), handle)
    }

    #[test]
    fn image_magic_rejects_error_pages_empty_and_unknown_content() {
        for data in [
            b"".as_slice(),
            b"<!DOCTYPE html><html>error</html>",
            b"{\"error\":403}",
            b"\xff\xd8",
            b"\x89PNG\r\n\x1a\n",
            b"RIFFxxxxWAVEdata",
        ] {
            assert!(cover_mime(data).is_err(), "{data:?}");
        }
    }

    #[test]
    fn image_magic_accepts_jpeg_png_gif_and_webp() {
        assert_eq!(cover_mime(b"\xff\xd8\xff\xe0JFIF").unwrap(), MimeType::Jpeg);
        assert_eq!(cover_mime(PNG).unwrap(), MimeType::Png);
        for sig in [b"GIF87a\x01\x00", b"GIF89a\x01\x00"] {
            assert_eq!(cover_mime(sig).unwrap(), MimeType::Gif);
        }
        assert_eq!(
            cover_mime(b"RIFFxxxxWEBPVP8L\0").unwrap().as_str(),
            "image/webp"
        );
    }

    #[test]
    fn local_cover_uses_magic_and_enforces_size_limit() {
        let dir = TestDir::new();
        let path = dir.0.join("cover.jpg");
        fs::write(&path, PNG).unwrap();
        assert_eq!(
            read_local_cover(path.to_str().unwrap()).unwrap(),
            (PNG.to_vec(), MimeType::Png)
        );
        fs::write(&path, b"<html>not a JPEG</html>").unwrap();
        assert!(read_local_cover(path.to_str().unwrap()).is_err());
        fs::write(&path, b"").unwrap();
        assert!(read_local_cover(path.to_str().unwrap()).is_err());
        let mut file = fs::File::create(&path).unwrap();
        file.write_all(PNG).unwrap();
        file.set_len(MAX_COVER_BYTES as u64).unwrap();
        drop(file);
        assert_eq!(
            read_local_cover(path.to_str().unwrap()).unwrap().0.len(),
            MAX_COVER_BYTES
        );
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len((MAX_COVER_BYTES + 1) as u64)
            .unwrap();
        assert!(read_local_cover(path.to_str().unwrap()).is_err());
        assert!(read_local_cover(dir.0.to_str().unwrap()).is_err());
        assert!(read_local_cover(dir.0.join("missing.png").to_str().unwrap()).is_err());
    }

    #[test]
    fn image_size_rejects_oversize_memory_buffer() {
        let mut data = vec![0; MAX_COVER_BYTES + 1];
        data[..PNG.len()].copy_from_slice(PNG);
        assert!(cover_mime(&data).is_err());
    }

    #[test]
    fn referers_match_platform_domains_only() {
        for (url, expected) in [
            ("https://p1.music.126.net/a", Some("https://music.163.com/")),
            ("https://y.gtimg.cn/a", Some("https://y.qq.com/")),
            ("https://img1.kuwo.cn/a", Some("https://www.kuwo.cn/")),
            ("https://imge.kugou.com/a", Some("https://www.kugou.com/")),
            (
                "https://d.musicapp.migu.cn/a",
                Some("https://music.migu.cn/"),
            ),
            (
                "https://p3.byteimg.com/a",
                Some("https://music.douyin.com/"),
            ),
            ("https://qq.com.invalid/a", None),
            ("https://fakeqq.com/a", None),
        ] {
            assert_eq!(cover_referer(&reqwest::Url::parse(url).unwrap()), expected);
        }
        assert_eq!(COVER_TIMEOUT, Duration::from_secs(5));
    }

    #[tokio::test]
    async fn network_magic_overrides_headers_and_url_extension() {
        let mut response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", PNG.len()).into_bytes();
        response.extend_from_slice(PNG);
        let (url, server) = serve(response);
        assert_eq!(
            download_cover(&url).await.unwrap(),
            (PNG.to_vec(), MimeType::Png)
        );
        let request = server.join().unwrap().to_ascii_lowercase();
        assert!(request.contains("user-agent: mozilla/5.0"));
        assert!(request.contains("accept: image/*"));
    }

    #[tokio::test]
    async fn network_rejects_fake_jpeg_empty_and_http_error() {
        for response in [
            b"HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: 6\r\n\r\n<html>"
                .to_vec(),
            b"HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: 0\r\n\r\n".to_vec(),
            b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n".to_vec(),
        ] {
            let (url, server) = serve(response);
            assert!(download_cover(&url).await.is_err());
            server.join().unwrap();
        }
    }

    #[tokio::test]
    async fn network_rejects_declared_and_chunked_oversize() {
        let (url, server) = serve(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                MAX_COVER_BYTES + 1
            )
            .into_bytes(),
        );
        assert!(download_cover(&url).await.unwrap_err().contains("10 MiB"));
        server.join().unwrap();

        let mut response =
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".to_vec();
        response.extend_from_slice(format!("{:X}\r\n", MAX_COVER_BYTES + 1).as_bytes());
        let offset = response.len();
        response.resize(offset + MAX_COVER_BYTES + 1, 0);
        response[offset..offset + PNG.len()].copy_from_slice(PNG);
        response.extend_from_slice(b"\r\n0\r\n\r\n");
        let (url, server) = serve(response);
        assert!(download_cover(&url).await.unwrap_err().contains("10 MiB"));
        server.join().unwrap();
    }

    #[test]
    fn mp3_text_lyrics_and_cover_are_read_back() {
        let dir = TestDir::new();
        let path = dir.mp3();
        let text = TextTags {
            title: Some("测试标题".into()),
            artist: Some("测试歌手".into()),
            album: Some("测试专辑".into()),
            year: Some(2026),
            track: Some(3),
            disc: Some(2),
            genre: Some("测试流派".into()),
        };
        let lyrics = "[00:01.00]测试歌词";
        assert!(write_tags(
            path.to_str().unwrap(),
            Some((PNG.to_vec(), MimeType::Png)),
            Some(lyrics.into()),
            text
        )
        .unwrap());
        let tag = read_tag(&path);
        assert_eq!(tag.title().as_deref(), Some("测试标题"));
        assert_eq!(tag.get_string(ItemKey::UnsyncLyrics), Some(lyrics));
        assert_eq!(tag.pictures()[0].data(), PNG);
        dir.assert_no_staging_files();
    }

    #[test]
    fn mp3_uses_compatible_id3v23_and_preserves_existing_media() {
        let dir = TestDir::new();
        let path = dir.mp3();
        let mut tagged = Probe::open(&path).unwrap().read().unwrap();
        tagged.insert_tag(Tag::new(lofty::tag::TagType::Id3v2));
        let tag = tagged.primary_tag_mut().unwrap();
        tag.set_title("原有标题".into());
        tag.set_artist("原有歌手".into());
        tag.insert_text(ItemKey::UnsyncLyrics, "原有歌词".into());
        tagged.save_to_path(&path, WriteOptions::default()).unwrap();
        let before = fs::read(&path).unwrap();
        assert_eq!(&before[..4], b"ID3\x04");

        assert!(write_tags(
            path.to_str().unwrap(),
            Some((PNG.to_vec(), MimeType::Png)),
            None,
            TextTags::default(),
        )
        .unwrap());
        let after = fs::read(&path).unwrap();
        assert_eq!(&after[..4], b"ID3\x03");
        let apic = after.windows(4).position(|bytes| bytes == b"APIC").unwrap();
        assert!(matches!(after[apic + 10], 0 | 1));
        let audio_offset = |bytes: &[u8]| {
            10 + bytes[6..10]
                .iter()
                .fold(0usize, |size, byte| (size << 7) | usize::from(*byte))
        };
        assert_eq!(
            &before[audio_offset(&before)..],
            &after[audio_offset(&after)..]
        );
        let tag = read_tag(&path);
        assert_eq!(tag.title().as_deref(), Some("原有标题"));
        assert_eq!(tag.artist().as_deref(), Some("原有歌手"));
        assert_eq!(tag.get_string(ItemKey::UnsyncLyrics), Some("原有歌词"));
        assert_eq!(tag.pictures()[0].data(), PNG);
        dir.assert_no_staging_files();
    }

    #[test]
    fn mp3_keeps_id3v24_only_metadata_and_compatible_pictures() {
        let dir = TestDir::new();
        let path = dir.mp3();
        let mut tagged = Probe::open(&path).unwrap().read().unwrap();
        tagged.insert_tag(Tag::new(lofty::tag::TagType::Id3v2));
        let tag = tagged.primary_tag_mut().unwrap();
        tag.set_title("原有标题".into());
        tag.set_date(Timestamp {
            year: 2024,
            month: Some(12),
            day: Some(13),
            hour: Some(9),
            minute: Some(30),
            second: Some(42),
        });
        for (key, value) in [
            (ItemKey::ReleaseDate, "2024-12-13"),
            (ItemKey::OriginalReleaseDate, "2020-05-06"),
            (ItemKey::Mood, "平静"),
            (ItemKey::AlbumTitleSortOrder, "Album Sort"),
            (ItemKey::TrackArtistSortOrder, "Artist Sort"),
            (ItemKey::TrackTitleSortOrder, "Title Sort"),
            (ItemKey::UnsyncLyrics, "原有歌词"),
        ] {
            tag.insert_text(key, value.into());
        }
        tag.push_picture(
            Picture::unchecked(PNG.to_vec())
                .pic_type(PictureType::CoverBack)
                .mime_type(MimeType::Png)
                .description("原有背面")
                .build(),
        );
        tagged.save_to_path(&path, WriteOptions::default()).unwrap();
        let original = read_tag(&path);
        assert!(write_tags(
            path.to_str().unwrap(),
            Some((PNG.to_vec(), MimeType::Png)),
            None,
            TextTags::default()
        )
        .unwrap());
        let bytes = fs::read(&path).unwrap();
        assert_eq!(&bytes[..4], b"ID3\x04");
        let saved = read_tag(&path);
        for item in original.items() {
            assert!(
                saved.items().any(|value| value == item),
                "丢失原有标签: {item:?}"
            );
        }
        assert_eq!(saved.pictures().len(), 2);
        assert!(saved
            .pictures()
            .iter()
            .any(|picture| picture.pic_type() == PictureType::CoverBack
                && picture.description() == Some("原有背面")));
        let id3 = Id3v2Tag::from(saved);
        assert!(id3
            .iter()
            .filter_map(|frame| match frame {
                Frame::Picture(picture) => Some(picture),
                _ => None,
            })
            .all(|picture| picture.picture.data() == PNG));
        let apic = bytes.windows(4).position(|frame| frame == b"APIC").unwrap();
        assert_eq!(bytes[apic + 10], 1);
        dir.assert_no_staging_files();
    }

    #[tokio::test]
    async fn command_returns_true_only_for_current_cover_and_preserves_existing_tags() {
        let dir = TestDir::new();
        let path = dir.mp3();
        let cover = dir.0.join("cover.jpg");
        fs::write(&cover, PNG).unwrap();
        write_tags(
            path.to_str().unwrap(),
            None,
            Some("已有歌词".into()),
            TextTags {
                title: Some("已有标题".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(
            invoke(&path, Some(cover.to_string_lossy().into_owned()), None)
                .await
                .unwrap()
        );
        fs::write(&cover, b"<html>error</html>").unwrap();
        assert!(!invoke(
            &path,
            Some(cover.to_string_lossy().into_owned()),
            Some("更新歌词".into())
        )
        .await
        .unwrap());
        let tag = read_tag(&path);
        assert_eq!(tag.title().as_deref(), Some("已有标题"));
        assert_eq!(tag.get_string(ItemKey::UnsyncLyrics), Some("更新歌词"));
        assert_eq!(tag.pictures()[0].data(), PNG);
        let before = fs::read(&path).unwrap();
        assert!(!invoke(&path, Some("missing-cover.jpg".into()), None)
            .await
            .unwrap());
        assert_eq!(fs::read(&path).unwrap(), before);
        dir.assert_no_staging_files();
    }

    #[tokio::test]
    async fn invalid_remote_cover_does_not_block_lyrics() {
        let dir = TestDir::new();
        let path = dir.mp3();
        let (url, server) = serve(
            b"HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: 6\r\n\r\n<html>"
                .to_vec(),
        );
        assert!(!invoke(&path, Some(url), Some("安全保存歌词".into()))
            .await
            .unwrap());
        server.join().unwrap();
        assert_eq!(
            read_tag(&path).get_string(ItemKey::UnsyncLyrics),
            Some("安全保存歌词")
        );
    }

    #[test]
    fn failed_tag_write_preserves_original_and_cleans_staging() {
        let dir = TestDir::new();
        let path = dir.0.join("invalid.mp3");
        let original = b"not an audio file; preserve every byte";
        fs::write(&path, original).unwrap();
        assert!(write_tags(
            path.to_str().unwrap(),
            Some((PNG.to_vec(), MimeType::Png)),
            Some("歌词".into()),
            TextTags::default()
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        dir.assert_no_staging_files();
    }

    #[test]
    fn readback_checks_only_requested_fields() {
        let mut tag = Tag::new(lofty::tag::TagType::Id3v2);
        tag.set_title("已有标题".into());
        assert!(verify_requested_tags(&tag, None, &TextTags::default()).is_ok());
        assert!(verify_requested_tags(&tag, Some("未写入的歌词"), &TextTags::default()).is_err());
        assert!(verify_requested_tags(
            &tag,
            None,
            &TextTags {
                title: Some("新标题".into()),
                ..Default::default()
            }
        )
        .is_err());
    }

    #[cfg(windows)]
    #[test]
    fn failed_replace_preserves_original() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = TestDir::new();
        let path = dir.mp3();
        let before = fs::read(&path).unwrap();
        // 允许读取原音频，但禁止写入与删除，稳定模拟播放器占用文件。
        let _locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        assert!(write_tags(
            path.to_str().unwrap(),
            None,
            Some("歌词".into()),
            TextTags::default()
        )
        .is_err());
        assert_eq!(fs::read(&path).unwrap(), before);
        dir.assert_no_staging_files();
    }
}
