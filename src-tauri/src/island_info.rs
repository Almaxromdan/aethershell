use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaNowPlaying {
    pub has_session: bool,
    pub is_playing: bool,
    pub title: String,
    pub artist: String,
    pub source_app: String,
    pub source_label: String,
    pub app_brand: String,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub can_seek: bool,
    #[serde(default)]
    pub audio_peak: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PowerBatteryInfo {
    pub has_battery: bool,
    pub battery_percent: u8,
    pub is_charging: bool,
    pub device_label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IslandLiveState {
    pub media: MediaNowPlaying,
    pub power: PowerBatteryInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BluetoothBattery {
    pub name: String,
    pub percent: u8,
}

#[derive(Default)]
pub struct CachedIslandData {
    pub live: Option<IslandLiveState>,
    pub thumbnail: Option<String>,
    pub track_key: String,
}

pub type SharedIslandCache = Arc<RwLock<CachedIslandData>>;

pub fn new_island_cache() -> SharedIslandCache {
    Arc::new(RwLock::new(CachedIslandData {
        live: Some(IslandLiveState {
            media: empty_media(),
            power: PowerBatteryInfo {
                has_battery: false,
                battery_percent: 100,
                is_charging: true,
                device_label: "Windows 11".into(),
            },
        }),
        thumbnail: None,
        track_key: String::new(),
    }))
}

pub fn spawn_island_background_worker(cache: SharedIslandCache, low_power: Arc<AtomicBool>) {
    let _ = std::thread::Builder::new()
        .name("aether-mta-media".into())
        .spawn(move || {
            #[cfg(windows)]
            platform::init_winrt_mta();

            #[cfg(windows)]
            let mut smtc_mgr: Option<
                windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager,
            > = None;
            #[cfg(windows)]
            let mut last_smtc_probe: Option<std::time::Instant> = None;

            loop {
                #[cfg(windows)]
                let media = {
                    if smtc_mgr.is_none()
                        && last_smtc_probe
                            .map(|t| t.elapsed() >= Duration::from_secs(30))
                            .unwrap_or(true)
                    {
                        last_smtc_probe = Some(std::time::Instant::now());
                        smtc_mgr = platform::acquire_smtc_manager();
                    }
                    let from_smtc = smtc_mgr
                        .as_ref()
                        .map(platform::read_media_from_manager)
                        .unwrap_or_else(empty_media);
                    if from_smtc.has_session {
                        from_smtc
                    } else {
                        platform::fallback_active_audio_media()
                    }
                };

                #[cfg(not(windows))]
                let media = empty_media();

                let power = platform::read_power_battery();
                let new_key = if media.has_session {
                    format!("{}|{}|{}", media.title, media.artist, media.source_app)
                } else {
                    String::new()
                };

                let need_thumb = if !media.has_session {
                    false
                } else if let Ok(guard) = cache.read() {
                    guard.track_key != new_key
                } else {
                    false
                };

                #[cfg(windows)]
                let fetched_thumb = if need_thumb {
                    smtc_mgr
                        .as_ref()
                        .and_then(platform::read_thumbnail_from_manager)
                } else {
                    None
                };
                #[cfg(not(windows))]
                let fetched_thumb: Option<String> = None;

                let next_live = IslandLiveState { media, power };
                let unchanged = !need_thumb
                    && cache
                        .read()
                        .ok()
                        .and_then(|g| g.live.as_ref().map(|prev| *prev == next_live))
                        .unwrap_or(false);

                if !unchanged {
                    if let Ok(mut guard) = cache.write() {
                        if !next_live.media.has_session {
                            guard.track_key.clear();
                            guard.thumbnail = None;
                        } else if need_thumb {
                            guard.track_key = new_key;
                            guard.thumbnail = fetched_thumb;
                        }
                        guard.live = Some(next_live);
                    }
                }

                let sleep_ms = if low_power.load(Ordering::Relaxed) {
                    2500
                } else {
                    1200
                };
                std::thread::sleep(Duration::from_millis(sleep_ms));
            }
        });
}

pub fn empty_media() -> MediaNowPlaying {
    MediaNowPlaying {
        has_session: false,
        is_playing: false,
        title: String::new(),
        artist: String::new(),
        source_app: String::new(),
        source_label: String::new(),
        app_brand: "music".into(),
        position_sec: 0.0,
        duration_sec: 0.0,
        can_seek: false,
        audio_peak: 0.0,
    }
}

pub fn clean_app_id(raw: &str) -> String {
    let base = raw.split('!').next().unwrap_or(raw);
    let trimmed = base.trim_end_matches(".exe").trim_end_matches(".EXE");
    let segment = trimmed.rsplit('.').next().unwrap_or(trimmed);
    let clean = segment.split('_').next().unwrap_or(segment);
    if !clean.is_empty() && clean.len() < 28 {
        return clean.to_string();
    }
    trimmed.to_string()
}

pub fn friendly_source_name(raw: &str) -> String {
    let lower = raw.to_lowercase();
    let table: [(&str, &str); 22] = [
        ("spotify", "Spotify"),
        ("msedge", "Microsoft Edge"),
        ("edge", "Microsoft Edge"),
        ("chrome", "Google Chrome"),
        ("firefox", "Firefox"),
        ("brave", "Brave"),
        ("opera", "Opera"),
        ("vlc", "VLC"),
        ("zunemusic", "Reproductor de Windows"),
        ("zunevideo", "Películas y TV"),
        ("mediaplayer", "Reproductor multimedia"),
        ("applemusic", "Apple Music"),
        ("itunes", "iTunes"),
        ("tidal", "TIDAL"),
        ("deezer", "Deezer"),
        ("amazonmusic", "Amazon Music"),
        ("aimp", "AIMP"),
        ("foobar", "foobar2000"),
        ("potplayer", "PotPlayer"),
        ("netflix", "Netflix"),
        ("discord", "Discord"),
        ("telegram", "Telegram"),
    ];
    for (needle, label) in table {
        if lower.contains(needle) {
            return label.to_string();
        }
    }
    let cleaned = clean_app_id(raw);
    if cleaned.is_empty() {
        "Multimedia".into()
    } else {
        cleaned
    }
}

pub fn detect_app_brand(source_raw: &str, title: &str, artist: &str) -> String {
    let s = source_raw.to_lowercase();
    let t = title.to_lowercase();
    let a = artist.to_lowercase();
    if s.contains("spotify") {
        return "spotify".into();
    }
    if t.contains("youtube") || a.contains("youtube") {
        return "youtube".into();
    }
    if s.contains("brave") {
        return "brave".into();
    }
    if s.contains("chrome") {
        return "chrome".into();
    }
    if s.contains("edge") || s.contains("msedge") {
        return "edge".into();
    }
    if s.contains("opera") {
        return "opera".into();
    }
    if s.contains("firefox") {
        return "firefox".into();
    }
    if s.contains("vlc") {
        return "vlc".into();
    }
    if s.contains("applemusic") || s.contains("itunes") {
        return "applemusic".into();
    }
    if s.contains("discord") {
        return "discord".into();
    }
    "music".into()
}

pub fn clean_browser_media_title(raw_title: &str) -> (String, Option<&'static str>) {
    let mut t = raw_title.trim().to_string();
    let browser_suffixes = [
        " - Google Chrome",
        " - Brave",
        " - Microsoft Edge",
        " - Opera GX",
        " - Opera",
        " - Mozilla Firefox",
        " - Vivaldi",
        " - Arc",
        " - Chromium",
    ];
    for suf in browser_suffixes {
        if let Some(stripped) = t.strip_suffix(suf) {
            t = stripped.trim().to_string();
            break;
        }
    }
    if let Some(stripped) = t.strip_suffix(" - YouTube Music") {
        return (stripped.trim().to_string(), Some("YouTube Music"));
    }
    if let Some(stripped) = t.strip_suffix(" - YouTube") {
        return (stripped.trim().to_string(), Some("YouTube"));
    }
    (t, None)
}

fn score_media_window_title(title: &str) -> u8 {
    let lower = title.to_lowercase();
    if lower.contains(" - youtube music") || lower.contains(" - youtube") {
        return 3;
    }
    let media_hints = [
        "spotify",
        "soundcloud",
        "twitch",
        "netflix",
        "deezer",
        "tidal",
        "apple music",
        "prime video",
        "▶",
    ];
    if media_hints.iter().any(|h| lower.contains(h)) {
        return 2;
    }
    1
}

/// Picks the most likely media-playing window title from visible windows of a process.
pub fn pick_best_browser_window_title(titles: &[String]) -> Option<String> {
    let mut best: Option<(u8, &str)> = None;
    for raw in titles {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let score = score_media_window_title(trimmed);
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, trimmed));
            if score == 3 {
                break;
            }
        }
    }
    best.map(|(_, t)| t.to_string())
}

/// Resolves a window title from an audio PID, falling back to process-name window enumeration
/// when the WASAPI session belongs to a headless browser audio subprocess.
pub fn resolve_media_window_title<F>(
    direct_title: &str,
    proc_name: &str,
    enumerate_by_proc: F,
) -> String
where
    F: FnOnce(&str) -> Vec<String>,
{
    if !direct_title.trim().is_empty() {
        return direct_title.trim().to_string();
    }
    if proc_name.trim().is_empty() {
        return String::new();
    }
    let candidates = enumerate_by_proc(proc_name);
    pick_best_browser_window_title(&candidates).unwrap_or_default()
}

/// Maps a media control action string to its Win32 `WM_APPCOMMAND` command ID.
pub fn appcommand_for_action(action: &str) -> Option<u32> {
    match action {
        "play_pause" => Some(14), // APPCOMMAND_MEDIA_PLAY_PAUSE
        "next" => Some(11),       // APPCOMMAND_MEDIA_NEXTTRACK
        "prev" => Some(12),       // APPCOMMAND_MEDIA_PREVIOUSTRACK
        _ => None,
    }
}

fn is_known_media_or_browser_proc(proc_lower: &str) -> bool {
    [
        "spotify.exe",
        "vlc.exe",
        "tidal.exe",
        "applemusic.exe",
        "deezer.exe",
        "aimp.exe",
        "foobar2000.exe",
        "potplayermini64.exe",
        "potplayer.exe",
        "brave.exe",
        "chrome.exe",
        "msedge.exe",
        "opera.exe",
        "firefox.exe",
        "vivaldi.exe",
        "arc.exe",
    ]
    .iter()
    .any(|p| *p == proc_lower)
}

/// Picks the best target window handle from `(hwnd, proc_name, window_title)` candidates
/// for targeted `WM_APPCOMMAND` delivery.
pub fn pick_best_media_hwnd_candidate(
    candidates: &[(isize, String, String)],
    active_proc: Option<&str>,
) -> Option<isize> {
    let active_lower = active_proc
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let mut best: Option<(u8, isize)> = None;

    for (hwnd, proc_name, title) in candidates {
        let proc_lower = proc_name.trim().to_lowercase();
        let trimmed_title = title.trim();
        if trimmed_title.is_empty() || proc_lower.is_empty() {
            continue;
        }
        let matches_active = active_lower
            .as_ref()
            .map(|a| a == &proc_lower || proc_lower.trim_end_matches(".exe") == a.trim_end_matches(".exe"))
            .unwrap_or(false);
        let known = is_known_media_or_browser_proc(&proc_lower);
        if !matches_active && !known {
            continue;
        }

        let title_score = score_media_window_title(trimmed_title);
        let dedicated = proc_lower.contains("spotify")
            || proc_lower.contains("vlc")
            || proc_lower.contains("tidal")
            || proc_lower.contains("applemusic")
            || proc_lower.contains("aimp")
            || proc_lower.contains("foobar");

        let score = if matches_active && title_score == 3 {
            6
        } else if matches_active && (title_score == 2 || dedicated) {
            5
        } else if title_score == 3 || (matches_active && known) {
            4
        } else if dedicated || title_score == 2 {
            3
        } else if known {
            2
        } else {
            1
        };

        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, *hwnd));
        }
    }

    best.map(|(_, h)| h)
}

pub fn ticks_to_sec(ticks: i64) -> f64 {
    if ticks <= 0 {
        0.0
    } else {
        ticks as f64 / 10_000_000.0
    }
}

pub fn base64_encode(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            T[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn image_data_url(bytes: &[u8]) -> String {
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/png"
    };
    format!("data:{mime};base64,{}", base64_encode(bytes))
}

pub fn parse_bluetooth_lines(raw: &str) -> Vec<BluetoothBattery> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut parts = line.trim().rsplitn(2, '|');
        let pct = parts.next().unwrap_or("").trim();
        let name = parts.next().unwrap_or("").trim();
        if name.is_empty() {
            continue;
        }
        if let Ok(p) = pct.parse::<u32>() {
            if p <= 100 && !out.iter().any(|b: &BluetoothBattery| b.name == name) {
                out.push(BluetoothBattery {
                    name: name.to_string(),
                    percent: p as u8,
                });
            }
        }
    }
    out
}

#[cfg(windows)]
mod platform {
    use super::*;
    use windows::core::Interface;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY,
        KEYEVENTF_KEYUP, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK,
    };

    static SMTC_COOLDOWN_UNTIL: std::sync::atomic::AtomicU64 =
        std::sync::atomic::AtomicU64::new(0);

    fn now_epoch_secs() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    pub fn init_winrt_mta() {
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    macro_rules! await_async {
        ($op:expr, $timeout_ms:expr) => {{
            let op = &$op;
            let start = std::time::Instant::now();
            let limit = Duration::from_millis($timeout_ms);
            loop {
                match op.Status() {
                    Ok(st) if st.0 == 1 => break op.GetResults().ok(),
                    Ok(st) if st.0 != 0 => break None,
                    Err(_) => break None,
                    _ => {}
                }
                if start.elapsed() >= limit {
                    break None;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
        }};
    }

    pub fn acquire_smtc_manager() -> Option<GlobalSystemMediaTransportControlsSessionManager> {
        let now = now_epoch_secs();
        if now < SMTC_COOLDOWN_UNTIL.load(Ordering::Relaxed) {
            return None;
        }
        init_winrt_mta();
        let op = match GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
            Ok(op) => op,
            Err(_) => {
                SMTC_COOLDOWN_UNTIL.store(now_epoch_secs() + 30, Ordering::Relaxed);
                return None;
            }
        };
        let mgr = await_async!(op, 600);
        if mgr.is_none() {
            SMTC_COOLDOWN_UNTIL.store(now_epoch_secs() + 30, Ordering::Relaxed);
        } else {
            SMTC_COOLDOWN_UNTIL.store(0, Ordering::Relaxed);
        }
        mgr
    }

    fn is_dedicated_music_app(raw_id: &str) -> bool {
        let lower = raw_id.to_lowercase();
        [
            "spotify",
            "tidal",
            "applemusic",
            "youtubemusic",
            "youtube-music",
            "ytmusic",
            "deezer",
            "aimp",
            "foobar",
            "zunemusic",
        ]
        .iter()
        .any(|needle| lower.contains(needle))
    }

    fn pick_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Option<GlobalSystemMediaTransportControlsSession> {
        let current = manager.GetCurrentSession().ok();
        let current_id = current
            .as_ref()
            .and_then(|s| s.SourceAppUserModelId().ok())
            .map(|h| h.to_string_lossy())
            .unwrap_or_default();

        if let Ok(sessions) = manager.GetSessions() {
            let count = sessions.Size().unwrap_or(0);
            let mut best: Option<(u8, GlobalSystemMediaTransportControlsSession)> = None;
            for idx in 0..count {
                if let Ok(s) = sessions.GetAt(idx) {
                    let playing = s
                        .GetPlaybackInfo()
                        .ok()
                        .and_then(|i| i.PlaybackStatus().ok())
                        .map(|st| {
                            st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing
                        })
                        .unwrap_or(false);
                    let id = s
                        .SourceAppUserModelId()
                        .map(|h| h.to_string_lossy())
                        .unwrap_or_default();
                    let music = is_dedicated_music_app(&id);
                    let is_current = !current_id.is_empty() && id == current_id;
                    // Lower rank = higher priority: playing > paused, music app > browser, current > other
                    let rank = (if playing { 0 } else { 4 })
                        + (if music { 0 } else { 2 })
                        + (if is_current { 0 } else { 1 });
                    if best.as_ref().map(|(r, _)| rank < *r).unwrap_or(true) {
                        best = Some((rank, s));
                    }
                }
            }
            if let Some((_, s)) = best {
                return Some(s);
            }
        }

        current
    }

    fn read_output_audio_peak() -> f32 {
        init_winrt_mta();
        unsafe {
            let Ok(enumerator): Result<IMMDeviceEnumerator, _> = CoCreateInstance(
                &MMDeviceEnumerator,
                None::<&windows::core::IUnknown>,
                CLSCTX_ALL,
            ) else {
                return 0.0;
            };
            let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) else {
                return 0.0;
            };
            let Ok(meter): Result<IAudioMeterInformation, _> = device.Activate(CLSCTX_ALL, None)
            else {
                return 0.0;
            };
            meter.GetPeakValue().unwrap_or(0.0).clamp(0.0, 1.0)
        }
    }

    pub fn read_media_from_manager(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> MediaNowPlaying {
        let Some(session) = pick_session(manager) else {
            return empty_media();
        };

        let raw_id = session
            .SourceAppUserModelId()
            .map(|h| h.to_string_lossy())
            .unwrap_or_default();
        let source_app = clean_app_id(&raw_id);
        let source_label = friendly_source_name(&raw_id);

        let info = session.GetPlaybackInfo().ok();
        let is_playing = info
            .as_ref()
            .and_then(|i| i.PlaybackStatus().ok())
            .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            .unwrap_or(false);
        let can_seek = info
            .as_ref()
            .and_then(|i| i.Controls().ok())
            .and_then(|c| c.IsPlaybackPositionEnabled().ok())
            .unwrap_or(false);

        let (position_sec, duration_sec) = session
            .GetTimelineProperties()
            .ok()
            .map(|t| {
                let start = t.StartTime().map(|d| d.Duration).unwrap_or(0);
                let end = t.EndTime().map(|d| d.Duration).unwrap_or(0);
                let pos = t.Position().map(|d| d.Duration).unwrap_or(0);
                (ticks_to_sec(pos - start), ticks_to_sec(end - start))
            })
            .unwrap_or((0.0, 0.0));

        let audio_peak = if is_playing {
            read_output_audio_peak()
        } else {
            0.0
        };

        if let Ok(props_op) = session.TryGetMediaPropertiesAsync() {
            if let Some(props) = await_async!(props_op, 250) {
                let raw_title = props.Title().map(|h| h.to_string_lossy()).unwrap_or_default();
                let artist = props.Artist().map(|h| h.to_string_lossy()).unwrap_or_default();
                let (cleaned_title, platform_hint) = clean_browser_media_title(&raw_title);
                let title = if cleaned_title.is_empty() {
                    source_label.clone()
                } else {
                    cleaned_title
                };
                let app_brand = if platform_hint.is_some() {
                    "youtube".into()
                } else {
                    detect_app_brand(&raw_id, &raw_title, &artist)
                };
                let final_source = if let Some(plat) = platform_hint {
                    format!("{plat} · {source_label}")
                } else {
                    source_label.clone()
                };
                return MediaNowPlaying {
                    has_session: true,
                    is_playing,
                    title,
                    artist: if artist.trim().is_empty() {
                        final_source.clone()
                    } else {
                        artist
                    },
                    source_app,
                    source_label: final_source,
                    app_brand,
                    position_sec,
                    duration_sec,
                    can_seek,
                    audio_peak,
                };
            }
        }

        let app_brand = detect_app_brand(&raw_id, "", "");
        MediaNowPlaying {
            has_session: true,
            is_playing,
            title: source_label.clone(),
            artist: source_label.clone(),
            source_app,
            source_label,
            app_brand,
            position_sec,
            duration_sec,
            can_seek,
            audio_peak,
        }
    }

    /// Enumerates visible top-level window titles (in Z-order) belonging to processes
    /// whose executable filename matches `target_proc_name` (case-insensitive).
    fn find_window_titles_by_process_name(target_proc_name: &str) -> Vec<String> {
        use windows_sys::Win32::Foundation::{CloseHandle, BOOL, FALSE, HWND, LPARAM, TRUE};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
            IsWindowVisible,
        };

        struct SearchCtx {
            target_lower: String,
            titles: Vec<String>,
        }

        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if IsWindowVisible(hwnd) == 0 {
                return TRUE;
            }
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return TRUE;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 {
                return TRUE;
            }

            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if handle.is_null() {
                return TRUE;
            }
            let mut path_buf = vec![0u16; 320];
            let mut size = path_buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, path_buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return TRUE;
            }

            let full_path = String::from_utf16_lossy(&path_buf[..size as usize]);
            let proc_name = std::path::Path::new(&full_path)
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();

            let ctx = &mut *(lparam as *mut SearchCtx);
            if proc_name != ctx.target_lower {
                return TRUE;
            }

            let mut title_buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            if copied > 0 {
                let title = String::from_utf16_lossy(&title_buf[..copied as usize]);
                let trimmed = title.trim();
                if !trimmed.is_empty() {
                    ctx.titles.push(trimmed.to_string());
                }
            }
            TRUE
        }

        let target_lower = target_proc_name.trim().to_lowercase();
        if target_lower.is_empty() {
            return Vec::new();
        }
        let mut ctx = SearchCtx {
            target_lower,
            titles: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut SearchCtx as LPARAM);
        }
        ctx.titles
    }

    /// Fallback when SMTC has no session: inspects active WASAPI audio sessions + window titles.
    pub fn fallback_active_audio_media() -> MediaNowPlaying {
        init_winrt_mta();
        unsafe {
            let Ok(enumerator): Result<IMMDeviceEnumerator, _> = CoCreateInstance(
                &MMDeviceEnumerator,
                None::<&windows::core::IUnknown>,
                CLSCTX_ALL,
            ) else {
                return empty_media();
            };
            let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) else {
                return empty_media();
            };
            let Ok(mgr): Result<IAudioSessionManager2, _> = device.Activate(CLSCTX_ALL, None)
            else {
                return empty_media();
            };
            let Ok(list) = mgr.GetSessionEnumerator() else {
                return empty_media();
            };
            let count = list.GetCount().unwrap_or(0);
            let own_pid = std::process::id();

            let mut best_pid: Option<(u32, f32)> = None;
            for idx in 0..count {
                let Ok(ctrl) = list.GetSession(idx) else {
                    continue;
                };
                let state = ctrl.GetState().ok();
                if state != Some(AudioSessionStateActive) {
                    continue;
                }
                let Ok(ctrl2): Result<IAudioSessionControl2, _> = ctrl.cast() else {
                    continue;
                };
                if ctrl2.IsSystemSoundsSession() == windows::Win32::Foundation::S_OK {
                    continue;
                }
                let pid = ctrl2.GetProcessId().unwrap_or(0);
                if pid == 0 || pid == own_pid {
                    continue;
                }
                let peak = ctrl
                    .cast::<IAudioMeterInformation>()
                    .ok()
                    .and_then(|m| m.GetPeakValue().ok())
                    .unwrap_or(0.0);
                if peak > 0.0001 && best_pid.map(|(_, p)| peak > p).unwrap_or(true) {
                    best_pid = Some((pid, peak));
                }
            }

            if let Some((pid, peak)) = best_pid {
                let (proc_name, direct_title) = crate::win_shell::find_process_and_title_by_pid(pid);
                let win_title = resolve_media_window_title(
                    &direct_title,
                    &proc_name,
                    find_window_titles_by_process_name,
                );
                let source_label = friendly_source_name(&proc_name);
                let (cleaned_title, platform_hint) = clean_browser_media_title(&win_title);
                let title = if cleaned_title.is_empty() {
                    source_label.clone()
                } else {
                    cleaned_title
                };
                let app_brand = if platform_hint.is_some() {
                    "youtube".into()
                } else {
                    detect_app_brand(&proc_name, &win_title, "")
                };
                let final_source = if let Some(plat) = platform_hint {
                    format!("{plat} · {source_label}")
                } else {
                    source_label.clone()
                };
                return MediaNowPlaying {
                    has_session: true,
                    is_playing: true,
                    title,
                    artist: final_source.clone(),
                    source_app: clean_app_id(&proc_name),
                    source_label: final_source,
                    app_brand,
                    position_sec: 0.0,
                    duration_sec: 0.0,
                    can_seek: false,
                    audio_peak: peak.clamp(0.0, 1.0),
                };
            }
        }
        empty_media()
    }

    pub fn read_thumbnail_from_manager(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Option<String> {
        let session = pick_session(manager)?;
        let props_op = session.TryGetMediaPropertiesAsync().ok()?;
        let props = await_async!(props_op, 250)?;
        let thumb = props.Thumbnail().ok()?;
        let stream_op = thumb.OpenReadAsync().ok()?;
        let stream = await_async!(stream_op, 300)?;
        let size = stream.Size().ok()? as u32;
        if size == 0 || size > 4_000_000 {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        let load_op = reader.LoadAsync(size).ok()?;
        await_async!(load_op, 300)?;
        let mut buf = vec![0u8; size as usize];
        reader.ReadBytes(&mut buf).ok()?;
        Some(image_data_url(&buf))
    }

    pub fn seek_media(seconds: f64) -> Result<(), String> {
        let mgr = acquire_smtc_manager().ok_or_else(|| "SMTC no disponible".to_string())?;
        let session = pick_session(&mgr).ok_or_else(|| "No hay reproducción activa".to_string())?;
        let start = session
            .GetTimelineProperties()
            .ok()
            .and_then(|t| t.StartTime().ok())
            .map(|d| d.Duration)
            .unwrap_or(0);
        let ticks = start + (seconds.max(0.0) * 10_000_000.0) as i64;
        let ok = session
            .TryChangePlaybackPositionAsync(ticks)
            .ok()
            .and_then(|o| await_async!(o, 250))
            .unwrap_or(false);
        if ok {
            Ok(())
        } else {
            Err("La aplicación actual no soporta barra de progreso".into())
        }
    }

    fn active_audio_process_name() -> Option<String> {
        let active = fallback_active_audio_media();
        if active.has_session && !active.source_app.is_empty() {
            Some(active.source_app)
        } else {
            None
        }
    }

    fn find_best_media_hwnd() -> Option<windows_sys::Win32::Foundation::HWND> {
        use windows_sys::Win32::Foundation::{CloseHandle, BOOL, FALSE, HWND, LPARAM, TRUE};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
            IsWindowVisible,
        };

        struct Ctx {
            candidates: Vec<(isize, String, String)>,
        }

        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if IsWindowVisible(hwnd) == 0 {
                return TRUE;
            }
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return TRUE;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 {
                return TRUE;
            }
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if handle.is_null() {
                return TRUE;
            }
            let mut path_buf = vec![0u16; 320];
            let mut size = path_buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, path_buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return TRUE;
            }
            let full_path = String::from_utf16_lossy(&path_buf[..size as usize]);
            let proc_name = std::path::Path::new(&full_path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if proc_name.is_empty() {
                return TRUE;
            }

            let mut title_buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            if copied > 0 {
                let title = String::from_utf16_lossy(&title_buf[..copied as usize]);
                if !title.trim().is_empty() {
                    let ctx = &mut *(lparam as *mut Ctx);
                    ctx.candidates.push((hwnd as isize, proc_name, title));
                }
            }
            TRUE
        }

        let mut ctx = Ctx {
            candidates: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut Ctx as LPARAM);
        }
        let active_proc = active_audio_process_name();
        pick_best_media_hwnd_candidate(&ctx.candidates, active_proc.as_deref())
            .map(|h| h as windows_sys::Win32::Foundation::HWND)
    }

    pub fn send_media_control(action: &str) -> Result<(), String> {
        let Some(cmd) = appcommand_for_action(action) else {
            return Err(format!("Acción multimedia desconocida: {action}"));
        };

        // Tier 1: SMTC direct session control (when SMTC is responsive)
        if let Some(mgr) = acquire_smtc_manager() {
            if let Some(session) = pick_session(&mgr) {
                let ok = match action {
                    "play_pause" => session
                        .TryTogglePlayPauseAsync()
                        .ok()
                        .and_then(|o| await_async!(o, 400))
                        .unwrap_or(false),
                    "next" => session
                        .TrySkipNextAsync()
                        .ok()
                        .and_then(|o| await_async!(o, 400))
                        .unwrap_or(false),
                    "prev" => session
                        .TrySkipPreviousAsync()
                        .ok()
                        .and_then(|o| await_async!(o, 400))
                        .unwrap_or(false),
                    _ => false,
                };
                if ok {
                    return Ok(());
                }
            }
        }

        // Tier 2: Targeted WM_APPCOMMAND to the active browser/media player HWND
        if let Some(hwnd) = find_best_media_hwnd() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_APPCOMMAND,
            };
            let mut result: usize = 0;
            let lparam = ((cmd << 16) as u32) as isize;
            let sent = unsafe {
                SendMessageTimeoutW(
                    hwnd,
                    WM_APPCOMMAND,
                    hwnd as usize,
                    lparam,
                    SMTO_ABORTIFHUNG,
                    150,
                    &mut result,
                )
            };
            if sent != 0 && result != 0 {
                return Ok(());
            }
        }

        // Tier 3: Global SendInput with KEYEVENTF_EXTENDEDKEY, falling back to keybd_event
        let vk = match action {
            "play_pause" => VK_MEDIA_PLAY_PAUSE,
            "next" => VK_MEDIA_NEXT_TRACK,
            "prev" => VK_MEDIA_PREV_TRACK,
            _ => return Err(format!("Acción multimedia desconocida: {action}")),
        };
        unsafe {
            let inputs = [
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: 0,
                            dwFlags: KEYEVENTF_EXTENDEDKEY,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                },
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: 0,
                            dwFlags: KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                },
            ];
            let sent_count = SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
            if sent_count == 0 {
                keybd_event(vk as u8, 0, 0, 0);
                keybd_event(vk as u8, 0, KEYEVENTF_KEYUP, 0);
            }
        }
        Ok(())
    }

    fn endpoint_volume() -> Result<IAudioEndpointVolume, String> {
        init_winrt_mta();
        unsafe {
            let enumerator: IMMDeviceEnumerator = CoCreateInstance(
                &MMDeviceEnumerator,
                None::<&windows::core::IUnknown>,
                CLSCTX_ALL,
            )
            .map_err(|e| e.to_string())?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .map_err(|e| e.to_string())?;
            let vol: IAudioEndpointVolume =
                device.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
            Ok(vol)
        }
    }

    pub fn get_system_volume() -> Result<f32, String> {
        let vol = endpoint_volume()?;
        unsafe { vol.GetMasterVolumeLevelScalar().map_err(|e| e.to_string()) }
    }

    pub fn set_system_volume(level: f32) -> Result<(), String> {
        let vol = endpoint_volume()?;
        unsafe {
            vol.SetMasterVolumeLevelScalar(level.clamp(0.0, 1.0), std::ptr::null())
                .map_err(|e| e.to_string())
        }
    }

    pub fn toggle_system_mute() -> Result<bool, String> {
        let vol = endpoint_volume()?;
        unsafe {
            let muted = vol.GetMute().map_err(|e| e.to_string())?.as_bool();
            let next = !muted;
            vol.SetMute(next, std::ptr::null()).map_err(|e| e.to_string())?;
            Ok(next)
        }
    }

    pub fn read_bluetooth_batteries() -> Vec<BluetoothBattery> {
        use std::os::windows::process::CommandExt;
        use std::sync::{Mutex, OnceLock};

        struct BtCache {
            fetched_at: Option<std::time::Instant>,
            items: Vec<BluetoothBattery>,
        }

        static BT_CACHE: OnceLock<Mutex<BtCache>> = OnceLock::new();
        let cache = BT_CACHE.get_or_init(|| {
            Mutex::new(BtCache {
                fetched_at: None,
                items: Vec::new(),
            })
        });

        if let Ok(guard) = cache.lock() {
            if guard
                .fetched_at
                .map(|t| t.elapsed() < Duration::from_secs(120))
                .unwrap_or(false)
            {
                return guard.items.clone();
            }
        }

        let script = "Get-PnpDevice -Class Bluetooth -Status OK -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2' -ErrorAction SilentlyContinue; if ($p -and $p.Data -ne $null) { \"$($_.FriendlyName)|$($p.Data)\" } }";
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(0x0800_0000)
            .output();
        let items = match out {
            Ok(o) => parse_bluetooth_lines(&String::from_utf8_lossy(&o.stdout)),
            Err(_) => Vec::new(),
        };

        if let Ok(mut guard) = cache.lock() {
            guard.fetched_at = Some(std::time::Instant::now());
            guard.items = items.clone();
        }
        items
    }

    pub fn read_power_battery() -> PowerBatteryInfo {
        unsafe {
            let mut status: SYSTEM_POWER_STATUS = std::mem::zeroed();
            if GetSystemPowerStatus(&mut status) == 0 {
                return PowerBatteryInfo {
                    has_battery: false,
                    battery_percent: 100,
                    is_charging: true,
                    device_label: "PC de escritorio".into(),
                };
            }

            let no_battery = (status.BatteryFlag & 128) != 0 || status.BatteryLifePercent == 255;
            let is_charging = status.ACLineStatus == 1 || (status.BatteryFlag & 8) != 0;
            let pct = if no_battery {
                100
            } else {
                status.BatteryLifePercent.min(100)
            };

            PowerBatteryInfo {
                has_battery: !no_battery,
                battery_percent: pct,
                is_charging,
                device_label: if no_battery {
                    "Energía AC · Windows 11".into()
                } else if is_charging {
                    "Cargando batería".into()
                } else {
                    "Batería del equipo".into()
                },
            }
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn seek_media(_seconds: f64) -> Result<(), String> {
        Ok(())
    }
    pub fn send_media_control(_action: &str) -> Result<(), String> {
        Ok(())
    }
    pub fn get_system_volume() -> Result<f32, String> {
        Ok(0.5)
    }
    pub fn set_system_volume(_level: f32) -> Result<(), String> {
        Ok(())
    }
    pub fn toggle_system_mute() -> Result<bool, String> {
        Ok(false)
    }
    pub fn read_bluetooth_batteries() -> Vec<BluetoothBattery> {
        Vec::new()
    }
    pub fn read_power_battery() -> PowerBatteryInfo {
        PowerBatteryInfo {
            has_battery: false,
            battery_percent: 100,
            is_charging: true,
            device_label: "Simulación".into(),
        }
    }
}

pub use platform::{
    get_system_volume, read_bluetooth_batteries, seek_media, send_media_control, set_system_volume,
    toggle_system_mute,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_app_brand_and_cleans_browser_titles() {
        let (title, plat) = clean_browser_media_title("UWAIE - KAPO (Video Oficial) - YouTube - Brave");
        assert_eq!(title, "UWAIE - KAPO (Video Oficial)");
        assert_eq!(plat, Some("YouTube"));
        assert_eq!(detect_app_brand("brave.exe", "Video - YouTube", ""), "youtube");
        assert_eq!(detect_app_brand("Spotify.exe", "DARE", "Gorillaz"), "spotify");
        assert_eq!(detect_app_brand("chrome.exe", "Podcast", ""), "chrome");
    }

    #[test]
    fn cleans_smtc_app_user_model_ids() {
        assert_eq!(clean_app_id("Spotify.exe"), "Spotify");
        assert_eq!(clean_app_id("Microsoft.ZuneMusic_8wekyb3d8bbwe!App"), "ZuneMusic");
    }

    #[test]
    fn maps_friendly_playback_sources() {
        assert_eq!(friendly_source_name("Spotify.exe"), "Spotify");
        assert_eq!(friendly_source_name("chrome.exe"), "Google Chrome");
        assert_eq!(friendly_source_name("brave.exe"), "Brave");
    }

    #[test]
    fn resolves_browser_audio_subprocess_to_media_window_title() {
        // Simulates Chromium WASAPI audio subprocess (empty direct_title, proc_name = "brave.exe")
        let resolved = resolve_media_window_title("", "brave.exe", |proc_name| {
            assert_eq!(proc_name, "brave.exe");
            vec![
                "GitHub - Pull Requests - Brave".into(),
                "Daft Punk - Instant Crush - YouTube - Brave".into(),
            ]
        });
        assert_eq!(resolved, "Daft Punk - Instant Crush - YouTube - Brave");
        let (title, plat) = clean_browser_media_title(&resolved);
        assert_eq!(title, "Daft Punk - Instant Crush");
        assert_eq!(plat, Some("YouTube"));

        // Direct window title (e.g. Spotify/VLC main process) is preserved without re-enumerating
        let direct = resolve_media_window_title("Gorillaz - DARE", "Spotify.exe", |_| {
            panic!("should not enumerate when direct_title is present");
        });
        assert_eq!(direct, "Gorillaz - DARE");
    }

    #[test]
    fn picks_best_browser_window_title_by_media_priority() {
        let candidates = vec![
            "Docs - Google Chrome".to_string(),
            "Stream - Twitch - Google Chrome".to_string(),
            "Lo-fi Hip Hop - YouTube Music - Google Chrome".to_string(),
        ];
        assert_eq!(
            pick_best_browser_window_title(&candidates).as_deref(),
            Some("Lo-fi Hip Hop - YouTube Music - Google Chrome")
        );

        // Falls back to first non-empty window in Z-order if no media keyword matches
        let generic = vec![
            "   ".to_string(),
            "New Tab - Opera".to_string(),
            "Settings - Opera".to_string(),
        ];
        assert_eq!(
            pick_best_browser_window_title(&generic).as_deref(),
            Some("New Tab - Opera")
        );
        assert_eq!(pick_best_browser_window_title(&[]), None);
    }

    #[test]
    fn cleans_browser_media_titles_for_all_supported_browsers() {
        assert_eq!(
            clean_browser_media_title("Mix 2026 - YouTube - Google Chrome"),
            ("Mix 2026".to_string(), Some("YouTube"))
        );
        assert_eq!(
            clean_browser_media_title("Midnight City - YouTube Music - Microsoft Edge"),
            ("Midnight City".to_string(), Some("YouTube Music"))
        );
        assert_eq!(
            clean_browser_media_title("Chill Beats - YouTube - Opera GX"),
            ("Chill Beats".to_string(), Some("YouTube"))
        );
        assert_eq!(
            clean_browser_media_title("Ambient Study - YouTube - Vivaldi"),
            ("Ambient Study".to_string(), Some("YouTube"))
        );
        assert_eq!(
            clean_browser_media_title("SoundCloud Track - Mozilla Firefox"),
            ("SoundCloud Track".to_string(), None)
        );
    }

    #[test]
    fn appcommand_for_action_maps_all_media_actions() {
        assert_eq!(appcommand_for_action("play_pause"), Some(14));
        assert_eq!(appcommand_for_action("next"), Some(11));
        assert_eq!(appcommand_for_action("prev"), Some(12));
        assert_eq!(appcommand_for_action("unknown"), None);
    }

    #[test]
    fn pick_best_media_hwnd_candidate_prioritizes_active_media() {
        let candidates = vec![
            (101, "Code.exe".into(), "Visual Studio Code".into()),
            (102, "chrome.exe".into(), "Docs - Google Chrome".into()),
            (103, "brave.exe".into(), "Daft Punk - Instant Crush - YouTube - Brave".into()),
            (104, "Spotify.exe".into(), "Spotify Free".into()),
        ];
        // Active audio from brave.exe picks the YouTube Brave window
        assert_eq!(pick_best_media_hwnd_candidate(&candidates, Some("brave")), Some(103));
        // Active audio from Spotify picks Spotify
        assert_eq!(pick_best_media_hwnd_candidate(&candidates, Some("Spotify")), Some(104));
        // No active audio still prefers YouTube window over generic Chrome Docs
        assert_eq!(pick_best_media_hwnd_candidate(&candidates, None), Some(103));
    }
}
