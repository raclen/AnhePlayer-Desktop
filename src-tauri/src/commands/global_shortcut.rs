//! 系统级快捷键只有一个原生所有者；配置事件不在写锁内读取磁盘或等待主线程。
use super::{app_config, lyric_window};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    str::FromStr,
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Listener, Manager, State, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tokio::sync::oneshot;

const ACTIONS: [&str; 8] = [
    "play/pause",
    "skip-next",
    "skip-previous",
    "volume-up",
    "volume-down",
    "toggle-desktop-lyric",
    "like/dislike",
    "toggle-minimode",
];

#[derive(Clone, Serialize)]
pub struct Registration {
    action: String,
    accelerator: String,
    registered: bool,
    error: Option<&'static str>,
}

#[derive(Clone, Default, Serialize)]
pub struct Status {
    revision: u64,
    enabled: bool,
    suspended: bool,
    registrations: Vec<Registration>,
}

struct Shared {
    config: Value,
    generation: u64,
    capture_epoch: u64,
    suspended: bool,
    published_generation: u64,
    ignore_until: Instant,
    pressed: HashSet<u32>,
    routes: HashMap<u32, String>,
    status: Status,
}

enum Request {
    Apply(Option<oneshot::Sender<Status>>),
    Stop,
}

#[derive(Clone)]
pub struct GlobalShortcutState {
    shared: Arc<Mutex<Shared>>,
    tx: mpsc::Sender<Request>,
}

pub fn is_supported() -> bool {
    !lyric_window::uses_wayland()
}

fn enabled(config: &Value) -> bool {
    config.get("shortCut.enableGlobal").and_then(Value::as_bool) == Some(true)
}

/// 参数只来自允许动作的组合键，不接受 JS 注册任意系统监听器。
fn parse_binding(value: &Value) -> Result<(String, Shortcut), &'static str> {
    let values = value.as_array().ok_or("invalid")?;
    if values.is_empty() || values.len() > 5 {
        return Err("invalid");
    }
    let mut original = Vec::new();
    let mut normalized = Vec::new();
    for value in values {
        let part = value.as_str().ok_or("invalid")?;
        if part.is_empty() || part.len() > 32 {
            return Err("invalid");
        }
        original.push(part);
        let token = match part.to_ascii_lowercase().as_str() {
            " " => "Space",
            // global-hotkey 只识别 Super/Cmd，不接受前端使用的 Meta/Win 别名。
            "win" | "windows" | "meta" => "Super",
            "return" => "Enter",
            "esc" => "Escape",
            "del" => "Delete",
            "+" | "plus" => "Equal",
            "mediatracknext" | "medianexttrack" => "MediaTrackNext",
            "mediatrackprevious" | "mediaprevioustrack" => "MediaTrackPrevious",
            "audiovolumeup" => "AudioVolumeUp",
            "audiovolumedown" => "AudioVolumeDown",
            "audiovolumemute" => "AudioVolumeMute",
            _ => part,
        };
        normalized.push(token.to_string());
    }
    let shortcut = Shortcut::from_str(&normalized.join("+")).map_err(|_| "invalid")?;
    let safe_modifier = shortcut
        .mods
        .intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::META | Modifiers::SUPER);
    let safe_key = matches!(
        shortcut.key,
        Code::F1
            | Code::F2
            | Code::F3
            | Code::F4
            | Code::F5
            | Code::F6
            | Code::F7
            | Code::F8
            | Code::F9
            | Code::F10
            | Code::F11
            | Code::F12
            | Code::F13
            | Code::F14
            | Code::F15
            | Code::F16
            | Code::F17
            | Code::F18
            | Code::F19
            | Code::F20
            | Code::F21
            | Code::F22
            | Code::F23
            | Code::F24
            | Code::MediaPlayPause
            | Code::MediaStop
            | Code::MediaTrackNext
            | Code::MediaTrackPrevious
            | Code::AudioVolumeUp
            | Code::AudioVolumeDown
            | Code::AudioVolumeMute
    );
    if !safe_modifier && !safe_key {
        return Err("invalid");
    }
    if matches!(
        shortcut.key,
        Code::ControlLeft
            | Code::ControlRight
            | Code::AltLeft
            | Code::AltRight
            | Code::ShiftLeft
            | Code::ShiftRight
            | Code::MetaLeft
            | Code::MetaRight
    ) {
        return Err("invalid");
    }
    Ok((original.join("+"), shortcut))
}

fn candidates(config: &Value) -> Vec<(Registration, Option<Shortcut>)> {
    let mut ids = HashSet::new();
    let mut result = Vec::new();
    for action in ACTIONS {
        let Some(value) = config
            .get("shortCut.shortcuts")
            .and_then(|v| v.get(action))
            .and_then(|v| v.get("global"))
        else {
            continue;
        };
        if value.is_null() || value.as_array().is_some_and(Vec::is_empty) {
            continue;
        }
        let (accelerator, shortcut, error) = match parse_binding(value) {
            Ok((text, shortcut)) if ids.insert(shortcut.id()) => (text, Some(shortcut), None),
            Ok((text, _)) => (text, None, Some("duplicate")),
            Err(error) => {
                let text = value
                    .as_array()
                    .map(|parts| {
                        parts
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("+")
                    })
                    .unwrap_or_default();
                (text, None, Some(error))
            }
        };
        result.push((
            Registration {
                action: action.into(),
                accelerator,
                registered: false,
                error,
            },
            shortcut,
        ));
    }
    result
}

/// 所有 OS 调用在此串行 worker 进行。插件自行转交主线程，调用期间不持 Shared 锁。
fn apply(
    app: &AppHandle,
    state: &GlobalShortcutState,
    live: &mut HashMap<u32, (Shortcut, Registration)>,
) -> Status {
    loop {
        let (config, generation, suspended) = {
            let shared = state.shared.lock().unwrap_or_else(|e| e.into_inner());
            (shared.config.clone(), shared.generation, shared.suspended)
        };
        let active = enabled(&config) && !suspended && is_supported();
        let mut desired = candidates(&config);
        let desired_ids: HashSet<u32> = if active {
            desired
                .iter()
                .filter_map(|(_, key)| key.map(|k| k.id()))
                .collect()
        } else {
            HashSet::new()
        };
        let stale: Vec<u32> = live
            .keys()
            .copied()
            .filter(|id| !desired_ids.contains(id))
            .collect();
        let mut failed_removal = Vec::new();
        for id in stale {
            let (shortcut, entry) = live[&id].clone();
            if app.global_shortcut().unregister(shortcut).is_ok() {
                live.remove(&id);
            } else {
                let mut entry = entry;
                entry.registered = true;
                entry.error = Some("unregister_failed");
                failed_removal.push(entry);
            }
        }
        let mut routes = HashMap::new();
        for (entry, shortcut) in &mut desired {
            if !is_supported() && enabled(&config) {
                entry.error = Some("unsupported");
            }
            if !active {
                continue;
            }
            let Some(shortcut) = shortcut else {
                continue;
            };
            let id = shortcut.id();
            if live.contains_key(&id) || app.global_shortcut().register(*shortcut).is_ok() {
                entry.registered = true;
                entry.error = None;
                live.insert(id, (*shortcut, entry.clone()));
                routes.insert(id, entry.action.clone());
            } else {
                entry.error = Some("occupied");
            }
        }
        let status = {
            let mut shared = state.shared.lock().unwrap_or_else(|e| e.into_inner());
            if shared.generation != generation {
                continue;
            }
            shared.published_generation = generation;
            shared.routes = routes;
            shared.pressed.retain(|id| live.contains_key(id));
            let mut registrations: Vec<_> = desired.into_iter().map(|(entry, _)| entry).collect();
            registrations.extend(failed_removal);
            shared.status = Status {
                revision: shared.status.revision.saturating_add(1),
                enabled: enabled(&config),
                suspended,
                registrations,
            };
            shared.status.clone()
        };
        let _ = app.emit("global-shortcut-status", &status);
        return status;
    }
}

pub fn handle_shortcut(
    app: &AppHandle,
    shortcut: &Shortcut,
    event: tauri_plugin_global_shortcut::ShortcutEvent,
) {
    let Some(state) = app.try_state::<GlobalShortcutState>() else {
        return;
    };
    let action = {
        let mut shared = state.shared.lock().unwrap_or_else(|e| e.into_inner());
        if event.state == ShortcutState::Released {
            shared.pressed.remove(&shortcut.id());
            return;
        }
        if !shared.pressed.insert(shortcut.id())
            || shared.suspended
            || !enabled(&shared.config)
            || shared.generation != shared.published_generation
            || Instant::now() < shared.ignore_until
        {
            return;
        }
        shared.routes.get(&shortcut.id()).cloned()
    };
    if let Some(action) = action {
        let _ = app.emit(
            "tauri-command",
            serde_json::json!({ "v": 1, "from": "global-shortcut", "command": action }),
        );
    }
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    let config = app_config::read_config_value();
    let (tx, rx) = mpsc::channel();
    let state = GlobalShortcutState {
        tx,
        shared: Arc::new(Mutex::new(Shared {
            config,
            generation: 1,
            capture_epoch: 0,
            suspended: false,
            published_generation: 0,
            ignore_until: Instant::now(),
            pressed: HashSet::new(),
            routes: HashMap::new(),
            status: Status::default(),
        })),
    };
    app.manage(state.clone());
    let worker_state = state.clone();
    let worker_app = app.clone();
    std::thread::Builder::new()
        .name("global-shortcuts".into())
        .spawn(move || {
            let mut live = HashMap::new();
            while let Ok(request) = rx.recv() {
                match request {
                    Request::Apply(reply) => {
                        let status = apply(&worker_app, &worker_state, &mut live);
                        if let Some(reply) = reply {
                            let _ = reply.send(status);
                        }
                    }
                    Request::Stop => {
                        for (_, (shortcut, _)) in live {
                            let _ = worker_app.global_shortcut().unregister(shortcut);
                        }
                        break;
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;
    let listener_state = state.clone();
    app.listen("app-config-update", move |event| {
        let Ok(payload) = serde_json::from_str::<Value>(event.payload()) else {
            return;
        };
        let Some(patch) = payload.get("patch").and_then(Value::as_object) else {
            return;
        };
        if !patch.is_empty()
            && !patch.contains_key("shortCut.enableGlobal")
            && !patch.contains_key("shortCut.shortcuts")
        {
            return;
        }
        {
            let mut shared = listener_state
                .shared
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if patch.is_empty() {
                shared.config = serde_json::json!({});
            } else {
                if !shared.config.is_object() {
                    shared.config = serde_json::json!({});
                }
                for (key, value) in patch {
                    shared
                        .config
                        .as_object_mut()
                        .unwrap()
                        .insert(key.clone(), value.clone());
                }
            }
            shared.generation = shared.generation.saturating_add(1);
        }
        let _ = listener_state.tx.send(Request::Apply(None));
    });
    state
        .tx
        .send(Request::Apply(None))
        .map_err(|e| e.to_string())
}

fn set_capture(state: &GlobalShortcutState, suspended: bool) -> u64 {
    let mut shared = state.shared.lock().unwrap_or_else(|e| e.into_inner());
    shared.suspended = suspended;
    shared.capture_epoch = shared.capture_epoch.saturating_add(1);
    shared.generation = shared.generation.saturating_add(1);
    if !suspended {
        shared.ignore_until = Instant::now() + Duration::from_millis(250);
    }
    shared.capture_epoch
}

pub fn release_capture(app: &AppHandle) {
    let Some(state) = app.try_state::<GlobalShortcutState>() else {
        return;
    };
    if !state
        .shared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .suspended
    {
        return;
    }
    set_capture(&state, false);
    let _ = state.tx.send(Request::Apply(None));
}

pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<GlobalShortcutState>() else {
        return;
    };
    state
        .shared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .routes
        .clear();
    let _ = state.tx.send(Request::Stop);
}

fn ensure_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("仅主窗口可管理全局快捷键".into());
    }
    Ok(())
}

#[tauri::command]
pub fn global_shortcut_status(
    window: WebviewWindow,
    state: State<'_, GlobalShortcutState>,
) -> Result<Status, String> {
    ensure_main(&window)?;
    let status = state
        .shared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .status
        .clone();
    Ok(status)
}

#[tauri::command]
pub async fn global_shortcut_set_capture(
    window: WebviewWindow,
    state: State<'_, GlobalShortcutState>,
    suspended: bool,
) -> Result<Status, String> {
    ensure_main(&window)?;
    let epoch = set_capture(&state, suspended);
    if suspended {
        let timer_state = state.inner().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(30)).await;
            {
                let mut shared = timer_state.shared.lock().unwrap_or_else(|e| e.into_inner());
                if shared.capture_epoch != epoch || !shared.suspended {
                    return;
                }
                shared.suspended = false;
                shared.generation = shared.generation.saturating_add(1);
                shared.ignore_until = Instant::now() + Duration::from_millis(250);
            }
            let _ = timer_state.tx.send(Request::Apply(None));
        });
    }
    let (tx, rx) = oneshot::channel();
    state
        .tx
        .send(Request::Apply(Some(tx)))
        .map_err(|_| "全局快捷键管理器不可用")?;
    rx.await.map_err(|_| "全局快捷键管理器已关闭".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn explicit_enable_and_safe_keys_only() {
        assert!(!enabled(&json!({})));
        assert!(!enabled(&json!({"shortCut.enableGlobal": "true"})));
        assert!(enabled(&json!({"shortCut.enableGlobal": true})));
        for keys in [
            json!(["P"]),
            json!(["Space"]),
            json!(["Shift", "P"]),
            json!(["Control"]),
            json!(["Ctrl", "P", "Q"]),
        ] {
            assert!(parse_binding(&keys).is_err());
        }
        for keys in [
            json!(["F8"]),
            json!(["MediaPlayPause"]),
            json!(["MediaTrackNext"]),
            json!(["MediaTrackPrevious"]),
            json!(["Ctrl", "P"]),
            json!(["Meta", "P"]),
            json!(["Alt", "ArrowUp"]),
        ] {
            assert!(parse_binding(&keys).is_ok());
        }
    }

    #[test]
    fn aliases_share_identity_and_keep_original_text() {
        let (original, first) = parse_binding(&json!(["Ctrl", "Shift", "P"])).unwrap();
        let (_, second) = parse_binding(&json!(["Shift", "Control", "KeyP"])).unwrap();
        assert_eq!(original, "Ctrl+Shift+P");
        assert_eq!(first.id(), second.id());
        let (_, ctrl) = parse_binding(&json!(["Control", "P"])).unwrap();
        let (_, meta) = parse_binding(&json!(["Meta", "P"])).unwrap();
        assert_ne!(ctrl.id(), meta.id());
        for name in ["Win", "Windows", "Super", "Cmd", "Command"] {
            let (_, alias) = parse_binding(&json!([name, "P"])).unwrap();
            assert_eq!(meta.id(), alias.id(), "{name} 应与 Meta 使用同一物理键");
        }
        let (_, space) = parse_binding(&json!(["Ctrl", " "])).unwrap();
        assert_eq!(space.key, Code::Space);
        for (alias, canonical) in [
            ("MediaNextTrack", "MediaTrackNext"),
            ("MediaPreviousTrack", "MediaTrackPrevious"),
        ] {
            let (_, first) = parse_binding(&json!([alias])).unwrap();
            let (_, second) = parse_binding(&json!([canonical])).unwrap();
            assert_eq!(first.id(), second.id());
        }
    }

    #[test]
    fn only_known_actions_and_canonical_duplicates() {
        let list = candidates(&json!({"shortCut.shortcuts": {
            "play/pause": {"global": ["Ctrl", "P"]},
            "skip-next": {"global": ["Control", "KeyP"]},
            "skip-previous": {"global": null},
            "unknown": {"global": ["Alt", "Q"]}
        }}));
        assert_eq!(list.len(), 2);
        assert!(list[0].1.is_some());
        assert_eq!(list[1].0.error, Some("duplicate"));
        assert!(list[1].1.is_none());
        assert!(candidates(&json!({})).is_empty());
    }
}
