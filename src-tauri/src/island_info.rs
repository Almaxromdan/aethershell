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

#[cfg(windows)]
static GLOBAL_CACHE: std::sync::OnceLock<SharedIslandCache> = std::sync::OnceLock::new();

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
    #[cfg(windows)]
    let _ = GLOBAL_CACHE.set(cache.clone());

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

/// Strips browser tab audio-indicator suffixes/icons (e.g. " - Audio playing", " - Reproduciendo audio", "🔊").
pub fn strip_tab_audio_suffix(raw: &str) -> String {
    let mut t = raw
        .trim()
        .trim_start_matches(['🔊', '🔇'])
        .trim_end_matches(['🔊', '🔇'])
        .trim()
        .to_string();

    let audio_suffixes = [
        " - audio playing",
        " - reproduciendo audio",
        " - audio muted",
        " - audio silenciado",
        " - playing audio",
        " - muted",
    ];
    loop {
        let lower = t.to_lowercase();
        let mut stripped_any = false;
        for suf in audio_suffixes {
            if lower.ends_with(suf) {
                let new_len = t.len().saturating_sub(suf.len());
                t = t[..new_len].trim().to_string();
                stripped_any = true;
                break;
            }
        }
        if !stripped_any {
            break;
        }
    }
    t
}

pub fn tab_has_audio_indicator(raw: &str) -> bool {
    let lower = raw.to_lowercase();
    raw.contains('🔊')
        || lower.contains("audio playing")
        || lower.contains("reproduciendo audio")
        || lower.contains("playing audio")
}

pub fn clean_browser_media_title(raw_title: &str) -> (String, Option<&'static str>) {
    let mut t = strip_tab_audio_suffix(raw_title);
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
    t = strip_tab_audio_suffix(&t);
    if let Some(stripped) = t.strip_suffix(" - YouTube Music") {
        return (stripped.trim().to_string(), Some("YouTube Music"));
    }
    if let Some(stripped) = t.strip_suffix(" - YouTube") {
        return (stripped.trim().to_string(), Some("YouTube"));
    }
    (t, None)
}

/// Finds the best matching background media tab index from a list of browser `TabItem` names.
pub fn find_matching_background_tab_index(
    tab_names: &[String],
    remembered_title: Option<&str>,
) -> Option<usize> {
    let rem_lower = remembered_title
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let mut best: Option<(u8, usize)> = None;

    for (idx, raw) in tab_names.iter().enumerate() {
        let stripped = strip_tab_audio_suffix(raw);
        let (cleaned, _) = clean_browser_media_title(&stripped);
        let cleaned_lower = cleaned.to_lowercase();
        let has_audio = tab_has_audio_indicator(raw);
        let tscore = score_media_window_title(&stripped);

        let matches_remembered = rem_lower
            .as_ref()
            .map(|r| !cleaned_lower.is_empty() && (cleaned_lower == *r || cleaned_lower.contains(r) || r.contains(&cleaned_lower)))
            .unwrap_or(false);

        let score = if matches_remembered && has_audio {
            6
        } else if matches_remembered {
            5
        } else if has_audio && tscore >= 2 {
            4
        } else if tscore >= 2 {
            3
        } else if has_audio {
            2
        } else {
            0
        };

        if score > 0 && best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, idx));
        }
    }

    best.map(|(_, idx)| idx)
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
#[cfg(test)]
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
#[cfg(test)]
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

pub fn is_browser_process(proc_name: &str) -> bool {
    let stem = proc_name.trim().to_lowercase();
    let stem = stem.trim_end_matches(".exe");
    matches!(
        stem,
        "brave" | "chrome" | "msedge" | "opera" | "firefox" | "vivaldi" | "arc" | "chromium"
    )
}

pub fn is_generic_player_title(title: &str) -> bool {
    let lower = title.trim().to_lowercase();
    lower.is_empty()
        || matches!(
            lower.as_str(),
            "spotify"
                | "spotify free"
                | "spotify premium"
                | "vlc media player"
                | "reproductor multimedia vlc"
                | "apple music"
                | "itunes"
                | "tidal"
                | "deezer"
        )
}

pub fn build_media_from_window_title(
    proc_name: &str,
    win_title: &str,
    peak: f32,
    is_playing: bool,
) -> MediaNowPlaying {
    let source_label = friendly_source_name(proc_name);
    let (cleaned_title, platform_hint) = clean_browser_media_title(win_title);
    let title = if cleaned_title.is_empty() {
        source_label.clone()
    } else {
        cleaned_title
    };
    let app_brand = if platform_hint.is_some() {
        "youtube".into()
    } else {
        detect_app_brand(proc_name, win_title, "")
    };
    let final_source = if let Some(plat) = platform_hint {
        format!("{plat} · {source_label}")
    } else {
        source_label.clone()
    };
    MediaNowPlaying {
        has_session: true,
        is_playing,
        title,
        artist: final_source.clone(),
        source_app: clean_app_id(proc_name),
        source_label: final_source,
        app_brand,
        position_sec: 0.0,
        duration_sec: 0.0,
        can_seek: false,
        audio_peak: peak.clamp(0.0, 1.0),
    }
}

/// Updates a remembered paused `MediaNowPlaying` from the window's current title,
/// preserving the previous track if the player shows a generic title (e.g. "Spotify Premium")
/// or if a browser switched to a non-media tab.
pub fn apply_paused_window_title(
    media: &mut MediaNowPlaying,
    proc_name: &str,
    raw_window_title: &mut String,
    cur_title: &str,
) {
    let trimmed = cur_title.trim();
    if trimmed.is_empty() || is_generic_player_title(trimmed) {
        return;
    }
    if is_browser_process(proc_name) && score_media_window_title(trimmed) < 2 {
        return;
    }
    *raw_window_title = trimmed.to_string();
    let updated = build_media_from_window_title(proc_name, trimmed, 0.0, media.is_playing);
    media.title = updated.title;
    media.artist = updated.artist;
    media.source_label = updated.source_label;
    media.app_brand = updated.app_brand;
}

/// Returns the Win32 virtual-key sequence to send to a focused media target window.
pub fn shortcut_keys_for_target(proc_name: &str, live_title: &str, action: &str) -> Vec<u16> {
    const VK_SHIFT: u16 = 0x10;
    const VK_CONTROL: u16 = 0x11;
    const VK_SPACE: u16 = 0x20;
    const VK_LEFT: u16 = 0x25;
    const VK_RIGHT: u16 = 0x27;
    const VK_K: u16 = 0x4B;
    const VK_N: u16 = 0x4E;
    const VK_P: u16 = 0x50;

    if is_browser_process(proc_name) {
        let lower = live_title.to_lowercase();
        if lower.contains(" - youtube music") {
            return match action {
                "play_pause" => vec![VK_SPACE],
                "next" => vec![VK_SHIFT, VK_N],
                "prev" => vec![VK_SHIFT, VK_P],
                _ => Vec::new(),
            };
        }
        if lower.contains(" - youtube") {
            return match action {
                "play_pause" => vec![VK_K],
                "next" => vec![VK_SHIFT, VK_N],
                "prev" => vec![VK_SHIFT, VK_P],
                _ => Vec::new(),
            };
        }
        return match action {
            "play_pause" => vec![VK_SPACE],
            "next" => vec![VK_SHIFT, VK_RIGHT],
            "prev" => vec![VK_SHIFT, VK_LEFT],
            _ => Vec::new(),
        };
    }

    let lower_proc = proc_name.trim().to_lowercase();
    if lower_proc.contains("vlc") {
        return match action {
            "play_pause" => vec![VK_SPACE],
            "next" => vec![VK_N],
            "prev" => vec![VK_P],
            _ => Vec::new(),
        };
    }

    match action {
        "play_pause" => vec![VK_SPACE],
        "next" => vec![VK_CONTROL, VK_RIGHT],
        "prev" => vec![VK_CONTROL, VK_LEFT],
        _ => Vec::new(),
    }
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
        keybd_event, MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VK_MEDIA_NEXT_TRACK,
        VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK,
    };

    struct RememberedMedia {
        media: MediaNowPlaying,
        hwnd: isize,
        proc_name: String,
        raw_window_title: String,
        optimistic_playing: Option<bool>,
        grace_until: Option<std::time::Instant>,
    }

    static REMEMBERED_MEDIA: std::sync::OnceLock<std::sync::Mutex<Option<RememberedMedia>>> =
        std::sync::OnceLock::new();

    fn remembered_media_lock() -> &'static std::sync::Mutex<Option<RememberedMedia>> {
        REMEMBERED_MEDIA.get_or_init(|| std::sync::Mutex::new(None))
    }

    fn write_live_media_to_global_cache(media: MediaNowPlaying) {
        if let Some(cache) = GLOBAL_CACHE.get() {
            if let Ok(mut guard) = cache.write() {
                if let Some(ref mut live) = guard.live {
                    live.media = media;
                }
            }
        }
    }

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

    fn is_window_valid(hwnd: isize) -> bool {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::IsWindow;
        hwnd != 0 && unsafe { IsWindow(hwnd as HWND) != 0 }
    }

    fn get_hwnd_title(hwnd: isize) -> String {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowTextLengthW, GetWindowTextW};
        if hwnd == 0 {
            return String::new();
        }
        unsafe {
            let h = hwnd as HWND;
            let len = GetWindowTextLengthW(h);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32);
            if copied > 0 {
                String::from_utf16_lossy(&buf[..copied as usize])
                    .trim()
                    .to_string()
            } else {
                String::new()
            }
        }
    }

    /// Enumerates visible top-level `(hwnd, title)` pairs (in Z-order), optionally filtered
    /// by process executable filename (`target_proc_name`) or PID (`target_pid`).
    fn enum_visible_windows(
        target_proc_name: Option<&str>,
        target_pid: Option<u32>,
    ) -> Vec<(isize, String, String)> {
        use windows_sys::Win32::Foundation::{CloseHandle, BOOL, FALSE, HWND, LPARAM, TRUE};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
            IsWindowVisible,
        };

        struct SearchCtx {
            target_proc_lower: Option<String>,
            target_pid: Option<u32>,
            items: Vec<(isize, String, String)>,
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
            let ctx = &mut *(lparam as *mut SearchCtx);
            if let Some(wanted_pid) = ctx.target_pid {
                if pid != wanted_pid {
                    return TRUE;
                }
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
            if let Some(ref wanted) = ctx.target_proc_lower {
                if proc_name.to_lowercase() != *wanted {
                    return TRUE;
                }
            }

            let mut title_buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            if copied > 0 {
                let title = String::from_utf16_lossy(&title_buf[..copied as usize]);
                let trimmed = title.trim();
                if !trimmed.is_empty() {
                    ctx.items
                        .push((hwnd as isize, proc_name, trimmed.to_string()));
                }
            }
            TRUE
        }

        let mut ctx = SearchCtx {
            target_proc_lower: target_proc_name
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty()),
            target_pid,
            items: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut SearchCtx as LPARAM);
        }
        ctx.items
    }

    fn find_top_external_window() -> isize {
        let own_pid = std::process::id();
        use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, TRUE};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            EnumWindows, GetWindowTextLengthW, GetWindowThreadProcessId, IsIconic,
            IsWindowVisible,
        };

        struct Ctx {
            own_pid: u32,
            found: isize,
        }

        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return TRUE;
            }
            if GetWindowTextLengthW(hwnd) <= 0 {
                return TRUE;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let ctx = &mut *(lparam as *mut Ctx);
            if pid == 0 || pid == ctx.own_pid {
                return TRUE;
            }
            let title = get_hwnd_title(hwnd as isize);
            if title.is_empty() || title == "Program Manager" {
                return TRUE;
            }
            ctx.found = hwnd as isize;
            0 // FALSE: stop at topmost external window
        }

        let mut ctx = Ctx { own_pid, found: 0 };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut Ctx as LPARAM);
        }
        ctx.found
    }

    fn restore_foreground_hwnd(hwnd: isize) {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
        if is_window_valid(hwnd) {
            unsafe {
                SetForegroundWindow(hwnd as HWND);
            }
        }
    }

    fn uia_find_browser_tabs(
        hwnd: isize,
    ) -> Vec<(windows::Win32::UI::Accessibility::IUIAutomationElement, String, bool)> {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
        use windows::Win32::System::Variant::VARIANT;
        use windows::Win32::UI::Accessibility::{
            CUIAutomation, IUIAutomation, IUIAutomationLegacyIAccessiblePattern,
            IUIAutomationSelectionItemPattern, TreeScope_Descendants, UIA_ControlTypePropertyId,
            UIA_LegacyIAccessiblePatternId, UIA_SelectionItemPatternId, UIA_TabItemControlTypeId,
        };

        init_winrt_mta();
        let mut out = Vec::new();
        unsafe {
            let Ok(uia): Result<IUIAutomation, _> =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            else {
                return out;
            };
            let Ok(root) = uia.ElementFromHandle(HWND(hwnd as *mut _)) else {
                return out;
            };
            let var = VARIANT::from(UIA_TabItemControlTypeId.0);
            let Ok(cond) = uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &var) else {
                return out;
            };
            let Ok(arr) = root.FindAll(TreeScope_Descendants, &cond) else {
                return out;
            };
            let len = arr.Length().unwrap_or(0);
            for i in 0..len {
                let Ok(el) = arr.GetElement(i) else {
                    continue;
                };
                let name = el
                    .CurrentName()
                    .map(|b| b.to_string())
                    .unwrap_or_default()
                    .trim()
                    .to_string();
                if name.is_empty() {
                    continue;
                }
                let selected = el
                    .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                        UIA_SelectionItemPatternId,
                    )
                    .ok()
                    .and_then(|p| p.CurrentIsSelected().ok())
                    .map(|b| b.as_bool())
                    .unwrap_or(false)
                    || el
                        .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                            UIA_LegacyIAccessiblePatternId,
                        )
                        .ok()
                        .and_then(|p| p.CurrentState().ok())
                        .map(|st| (st & 0x2) != 0)
                        .unwrap_or(false);
                out.push((el, name, selected));
            }
        }
        out
    }

    fn activate_uia_tab(el: &windows::Win32::UI::Accessibility::IUIAutomationElement) -> bool {
        use windows::Win32::UI::Accessibility::{
            IUIAutomationLegacyIAccessiblePattern, IUIAutomationSelectionItemPattern,
            UIA_LegacyIAccessiblePatternId, UIA_SelectionItemPatternId,
        };
        unsafe {
            if let Ok(pat) = el.GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                UIA_LegacyIAccessiblePatternId,
            ) {
                if pat.DoDefaultAction().is_ok() {
                    return true;
                }
            }
            if let Ok(pat) =
                el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
            {
                if pat.Select().is_ok() {
                    return true;
                }
            }
        }
        false
    }

    fn find_background_media_tab_title(hwnd: isize, remembered_title: Option<&str>) -> Option<String> {
        let tabs = uia_find_browser_tabs(hwnd);
        if tabs.is_empty() {
            return None;
        }
        let names: Vec<String> = tabs.iter().map(|(_, n, _)| n.clone()).collect();
        let idx = find_matching_background_tab_index(&names, remembered_title)?;
        Some(strip_tab_audio_suffix(&names[idx]))
    }

    fn resolve_media_window_hwnd_and_title(pid: u32, proc_name: &str) -> (isize, String) {
        if let Some((hwnd, _, title)) = enum_visible_windows(None, Some(pid)).into_iter().next() {
            if !is_browser_process(proc_name) || score_media_window_title(&title) >= 2 {
                return (hwnd, title);
            }
        }
        if proc_name.trim().is_empty() {
            return (0, String::new());
        }
        let candidates = enum_visible_windows(Some(proc_name), None);
        let mut best: Option<(u8, isize, String)> = None;
        for (hwnd, _, title) in candidates {
            let score = score_media_window_title(&title);
            if best.as_ref().map(|(s, _, _)| score > *s).unwrap_or(true) {
                best = Some((score, hwnd, title));
                if score == 3 {
                    break;
                }
            }
        }
        if let Some((score, hwnd, title)) = best {
            if is_browser_process(proc_name) && score < 2 {
                if let Some(bg_tab_title) = find_background_media_tab_title(hwnd, None) {
                    return (hwnd, bg_tab_title);
                }
            }
            return (hwnd, title);
        }
        (0, String::new())
    }

    fn find_best_media_window_for_proc(proc_name: &str) -> Option<(isize, String)> {
        let candidates = enum_visible_windows(Some(proc_name), None);
        let mut best: Option<(u8, isize, String)> = None;
        for (hwnd, _, title) in candidates {
            let score = score_media_window_title(&title);
            if score >= 2 && best.as_ref().map(|(s, _, _)| score > *s).unwrap_or(true) {
                best = Some((score, hwnd, title));
                if score == 3 {
                    break;
                }
            }
        }
        best.map(|(_, h, t)| (h, t))
    }

    fn find_fallback_media_window() -> Option<(isize, String, String)> {
        let candidates = enum_visible_windows(None, None);
        let mut best: Option<(u8, isize, String, String)> = None;
        for (hwnd, proc_name, title) in candidates {
            let proc_lower = proc_name.to_lowercase();
            let dedicated = proc_lower.contains("spotify")
                || proc_lower.contains("vlc")
                || proc_lower.contains("tidal")
                || proc_lower.contains("applemusic")
                || proc_lower.contains("itunes")
                || proc_lower.contains("aimp")
                || proc_lower.contains("foobar");
            let tscore = score_media_window_title(&title);
            if tscore < 2 && !dedicated {
                continue;
            }
            let rank = if tscore == 3 {
                4
            } else if dedicated {
                3
            } else {
                2
            };
            if best.as_ref().map(|(r, _, _, _)| rank > *r).unwrap_or(true) {
                best = Some((rank, hwnd, proc_name, title));
            }
        }
        best.map(|(_, h, p, t)| (h, p, t))
    }

    /// Fallback when SMTC has no session: inspects active WASAPI audio sessions + window titles,
    /// and retains the paused media session as long as its player/browser window still exists.
    pub fn fallback_active_audio_media() -> MediaNowPlaying {
        init_winrt_mta();
        let active_audio: Option<(u32, f32)> = unsafe {
            let enumerator: Option<IMMDeviceEnumerator> = CoCreateInstance(
                &MMDeviceEnumerator,
                None::<&windows::core::IUnknown>,
                CLSCTX_ALL,
            )
            .ok();
            enumerator
                .and_then(|e| e.GetDefaultAudioEndpoint(eRender, eMultimedia).ok())
                .and_then(|d| d.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None).ok())
                .and_then(|m| m.GetSessionEnumerator().ok())
                .and_then(|list| {
                    let count = list.GetCount().unwrap_or(0);
                    let own_pid = std::process::id();
                    let mut best_pid: Option<(u32, f32)> = None;
                    for idx in 0..count {
                        let Ok(ctrl) = list.GetSession(idx) else {
                            continue;
                        };
                        if ctrl.GetState().ok() != Some(AudioSessionStateActive) {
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
                    best_pid
                })
        };

        if let Some((pid, peak)) = active_audio {
            let (proc_name, _) = crate::win_shell::find_process_and_title_by_pid(pid);
            let (hwnd, win_title) = resolve_media_window_hwnd_and_title(pid, &proc_name);
            let mut media = build_media_from_window_title(&proc_name, &win_title, peak, true);
            if let Ok(mut guard) = remembered_media_lock().lock() {
                if let Some(ref rem) = *guard {
                    let grace_active = rem
                        .grace_until
                        .map(|t| std::time::Instant::now() < t)
                        .unwrap_or(false);
                    if grace_active && rem.optimistic_playing == Some(false) {
                        media.is_playing = false;
                        media.audio_peak = 0.0;
                        return media;
                    }
                }
                *guard = Some(RememberedMedia {
                    media: media.clone(),
                    hwnd,
                    proc_name,
                    raw_window_title: win_title,
                    optimistic_playing: None,
                    grace_until: None,
                });
            }
            return media;
        }

        // No active audio: retain paused session while its player/browser window exists
        if let Ok(mut guard) = remembered_media_lock().lock() {
            if let Some(ref mut rem) = *guard {
                if is_window_valid(rem.hwnd) {
                    let cur_title = get_hwnd_title(rem.hwnd);
                    apply_paused_window_title(
                        &mut rem.media,
                        &rem.proc_name,
                        &mut rem.raw_window_title,
                        &cur_title,
                    );
                    let grace_active = rem
                        .grace_until
                        .map(|t| std::time::Instant::now() < t)
                        .unwrap_or(false);
                    rem.media.is_playing = grace_active && rem.optimistic_playing == Some(true);
                    rem.media.audio_peak = 0.0;
                    rem.media.has_session = true;
                    return rem.media.clone();
                } else {
                    *guard = None;
                }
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

    fn focus_hwnd_for_shortcut(hwnd: isize) {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
            SetForegroundWindow, ShowWindow, SW_RESTORE,
        };

        let target = hwnd as HWND;
        unsafe {
            if IsIconic(target) != 0 {
                ShowWindow(target, SW_RESTORE);
            }
            let fg = GetForegroundWindow();
            let fg_tid = if !fg.is_null() {
                GetWindowThreadProcessId(fg, std::ptr::null_mut())
            } else {
                0
            };
            let cur_tid = GetCurrentThreadId();
            let attached = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
            BringWindowToTop(target);
            SetForegroundWindow(target);
            if attached {
                AttachThreadInput(cur_tid, fg_tid, 0);
            }

            let start = std::time::Instant::now();
            while start.elapsed() < Duration::from_millis(80) {
                if GetForegroundWindow() == target {
                    break;
                }
                std::thread::sleep(Duration::from_millis(8));
            }
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    fn send_key_combo(keys: &[u16]) {
        if keys.is_empty() {
            return;
        }
        unsafe {
            let mut inputs = Vec::with_capacity(keys.len() * 2);
            for &vk in keys {
                let scan = MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) as u16;
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: scan,
                            dwFlags: 0,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
            }
            for &vk in keys.iter().rev() {
                let scan = MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) as u16;
                inputs.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: scan,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
            }
            SendInput(
                inputs.len() as u32,
                inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }
    }

    fn send_appcommand_to_hwnd(hwnd: isize, cmd: u32) -> bool {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_APPCOMMAND,
        };
        let mut result: usize = 0;
        let lparam = ((cmd << 16) as u32) as isize;
        let sent = unsafe {
            SendMessageTimeoutW(
                hwnd as HWND,
                WM_APPCOMMAND,
                hwnd as usize,
                lparam,
                SMTO_ABORTIFHUNG,
                150,
                &mut result,
            )
        };
        sent != 0 && result != 0
    }

    fn send_global_media_key(action: &str) {
        let vk = match action {
            "play_pause" => VK_MEDIA_PLAY_PAUSE,
            "next" => VK_MEDIA_NEXT_TRACK,
            "prev" => VK_MEDIA_PREV_TRACK,
            _ => return,
        };
        unsafe {
            keybd_event(vk as u8, 0, KEYEVENTF_EXTENDEDKEY, 0);
            keybd_event(vk as u8, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, 0);
        }
    }

    pub fn send_media_control(action: &str) -> Result<(), String> {
        let cmd = match action {
            "play_pause" => 14u32,
            "next" => 11u32,
            "prev" => 12u32,
            _ => return Err(format!("Acción multimedia desconocida: {action}")),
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

        // Tier 2: Resolve target (hwnd, proc_name) from REMEMBERED_MEDIA or fallback scan
        let mut target: Option<(isize, String)> = {
            if let Ok(mut guard) = remembered_media_lock().lock() {
                if let Some(ref rem) = *guard {
                    if is_window_valid(rem.hwnd) {
                        Some((rem.hwnd, rem.proc_name.clone()))
                    } else {
                        *guard = None;
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        };

        if target.is_none() {
            if let Some((hwnd, proc_name, title)) = find_fallback_media_window() {
                let media = build_media_from_window_title(&proc_name, &title, 0.0, false);
                if let Ok(mut guard) = remembered_media_lock().lock() {
                    *guard = Some(RememberedMedia {
                        media,
                        hwnd,
                        proc_name: proc_name.clone(),
                        raw_window_title: title,
                        optimistic_playing: None,
                        grace_until: None,
                    });
                }
                target = Some((hwnd, proc_name));
            }
        }

        let prev_external_hwnd = find_top_external_window();
        let remembered_title = remembered_media_lock()
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|r| r.media.title.clone()));

        let mut active_hwnd: isize = 0;
        let mut captured_updated_title: Option<String> = None;

        if let Some((mut hwnd, proc_name)) = target {
            if is_browser_process(&proc_name) {
                let mut live_title = get_hwnd_title(hwnd);
                if score_media_window_title(&live_title) < 2 {
                    if let Some((better_hwnd, better_title)) =
                        find_best_media_window_for_proc(&proc_name)
                    {
                        hwnd = better_hwnd;
                        live_title = better_title;
                    }
                }
                active_hwnd = hwnd;

                if score_media_window_title(&live_title) >= 2 {
                    // Case A: Media tab is already active
                    focus_hwnd_for_shortcut(hwnd);
                    let keys = shortcut_keys_for_target(&proc_name, &live_title, action);
                    send_key_combo(&keys);
                    if prev_external_hwnd != 0 && prev_external_hwnd != hwnd {
                        std::thread::sleep(Duration::from_millis(35));
                        restore_foreground_hwnd(prev_external_hwnd);
                    }
                } else {
                    // Case B: Media is in a background browser tab -> switch via UIA, actuate, switch back!
                    let tabs = uia_find_browser_tabs(hwnd);
                    let tab_names: Vec<String> = tabs.iter().map(|(_, n, _)| n.clone()).collect();
                    let orig_idx = tabs
                        .iter()
                        .position(|(_, _, sel)| *sel)
                        .or_else(|| {
                            let prefix = clean_browser_media_title(&live_title).0.to_lowercase();
                            if prefix.is_empty() {
                                None
                            } else {
                                tab_names
                                    .iter()
                                    .position(|n| n.to_lowercase().contains(&prefix))
                            }
                        });
                    let media_idx =
                        find_matching_background_tab_index(&tab_names, remembered_title.as_deref());

                    if let Some(m_idx) = media_idx {
                        focus_hwnd_for_shortcut(hwnd);
                        if activate_uia_tab(&tabs[m_idx].0) {
                            std::thread::sleep(Duration::from_millis(50));
                            let new_live_title = get_hwnd_title(hwnd);
                            if score_media_window_title(&new_live_title) >= 2 {
                                let keys =
                                    shortcut_keys_for_target(&proc_name, &new_live_title, action);
                                send_key_combo(&keys);
                                if action == "next" || action == "prev" {
                                    std::thread::sleep(Duration::from_millis(140));
                                    let updated = get_hwnd_title(hwnd);
                                    if score_media_window_title(&updated) >= 2 {
                                        captured_updated_title = Some(updated);
                                    }
                                } else {
                                    std::thread::sleep(Duration::from_millis(45));
                                }
                            }
                            if let Some(o_idx) = orig_idx {
                                if o_idx != m_idx {
                                    let _ = activate_uia_tab(&tabs[o_idx].0);
                                }
                            }
                            if prev_external_hwnd != 0 && prev_external_hwnd != hwnd {
                                std::thread::sleep(Duration::from_millis(20));
                                restore_foreground_hwnd(prev_external_hwnd);
                            }
                        } else {
                            let _ = send_appcommand_to_hwnd(hwnd, cmd);
                            send_global_media_key(action);
                        }
                    } else {
                        let _ = send_appcommand_to_hwnd(hwnd, cmd);
                        send_global_media_key(action);
                    }
                }
            } else {
                active_hwnd = hwnd;
                if !send_appcommand_to_hwnd(hwnd, cmd) {
                    let live_title = get_hwnd_title(hwnd);
                    focus_hwnd_for_shortcut(hwnd);
                    let keys = shortcut_keys_for_target(&proc_name, &live_title, action);
                    send_key_combo(&keys);
                    if prev_external_hwnd != 0 && prev_external_hwnd != hwnd {
                        std::thread::sleep(Duration::from_millis(35));
                        restore_foreground_hwnd(prev_external_hwnd);
                    }
                }
            }
        } else {
            send_global_media_key(action);
        }

        // Optimistic state & immediate cache update so UI stays responsive
        if (action == "next" || action == "prev") && captured_updated_title.is_none() {
            std::thread::sleep(Duration::from_millis(300));
        }
        if let Ok(mut guard) = remembered_media_lock().lock() {
            if let Some(ref mut rem) = *guard {
                if active_hwnd != 0 && is_window_valid(active_hwnd) {
                    rem.hwnd = active_hwnd;
                }
                if action == "play_pause" {
                    rem.media.is_playing = !rem.media.is_playing;
                    rem.optimistic_playing = Some(rem.media.is_playing);
                    rem.grace_until =
                        Some(std::time::Instant::now() + Duration::from_millis(1800));
                    if !rem.media.is_playing {
                        rem.media.audio_peak = 0.0;
                    }
                } else {
                    rem.media.is_playing = true;
                    rem.optimistic_playing = Some(true);
                    rem.grace_until =
                        Some(std::time::Instant::now() + Duration::from_millis(2200));
                    if let Some(updated) = captured_updated_title {
                        apply_paused_window_title(
                            &mut rem.media,
                            &rem.proc_name,
                            &mut rem.raw_window_title,
                            &updated,
                        );
                    } else if is_window_valid(rem.hwnd) {
                        let new_title = get_hwnd_title(rem.hwnd);
                        apply_paused_window_title(
                            &mut rem.media,
                            &rem.proc_name,
                            &mut rem.raw_window_title,
                            &new_title,
                        );
                    }
                }
                write_live_media_to_global_cache(rem.media.clone());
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
    fn shortcut_keys_for_target_covers_browsers_and_native_players() {
        assert_eq!(
            shortcut_keys_for_target("brave.exe", "Daft Punk - YouTube - Brave", "play_pause"),
            vec![0x4B] // 'K'
        );
        assert_eq!(
            shortcut_keys_for_target("chrome.exe", "Daft Punk - YouTube - Google Chrome", "next"),
            vec![0x10, 0x4E] // Shift + N
        );
        assert_eq!(
            shortcut_keys_for_target("msedge.exe", "Daft Punk - YouTube - Microsoft Edge", "prev"),
            vec![0x10, 0x50] // Shift + P
        );
        assert_eq!(
            shortcut_keys_for_target("brave.exe", "Song - YouTube Music - Brave", "play_pause"),
            vec![0x20] // Space
        );
        assert_eq!(
            shortcut_keys_for_target("Spotify.exe", "Gorillaz - DARE", "next"),
            vec![0x11, 0x27] // Ctrl + Right
        );
        assert_eq!(
            shortcut_keys_for_target("Spotify.exe", "Gorillaz - DARE", "prev"),
            vec![0x11, 0x25] // Ctrl + Left
        );
        assert_eq!(
            shortcut_keys_for_target("vlc.exe", "Movie.mkv - VLC media player", "next"),
            vec![0x4E] // 'N'
        );
        assert_eq!(
            shortcut_keys_for_target("vlc.exe", "Movie.mkv - VLC media player", "prev"),
            vec![0x50] // 'P'
        );
    }

    #[test]
    fn apply_paused_window_title_retains_track_on_generic_or_non_media_tab() {
        let mut media = build_media_from_window_title(
            "Spotify.exe",
            "Gorillaz - DARE",
            0.0,
            false,
        );
        let mut raw = "Gorillaz - DARE".to_string();

        // Spotify pausing changes window title to "Spotify Premium" -> must preserve track
        apply_paused_window_title(&mut media, "Spotify.exe", &mut raw, "Spotify Premium");
        assert_eq!(media.title, "Gorillaz - DARE");
        assert_eq!(raw, "Gorillaz - DARE");

        // Browser switching to a non-media tab while paused -> must preserve YouTube track
        let mut yt_media = build_media_from_window_title(
            "brave.exe",
            "UWAIE - KAPO - YouTube - Brave",
            0.0,
            false,
        );
        let mut yt_raw = "UWAIE - KAPO - YouTube - Brave".to_string();
        apply_paused_window_title(&mut yt_media, "brave.exe", &mut yt_raw, "GitHub - Brave");
        assert_eq!(yt_media.title, "UWAIE - KAPO");

        // Switching to a new YouTube video updates the remembered track
        apply_paused_window_title(
            &mut yt_media,
            "brave.exe",
            &mut yt_raw,
            "Instant Crush - YouTube - Brave",
        );
        assert_eq!(yt_media.title, "Instant Crush");
    }

    #[test]
    fn strips_tab_audio_suffixes_and_matches_background_media_tabs() {
        assert_eq!(
            strip_tab_audio_suffix("UWAIE - KAPO - YouTube - Audio playing"),
            "UWAIE - KAPO - YouTube"
        );
        assert_eq!(
            clean_browser_media_title("Daft Punk - Instant Crush - YouTube - Reproduciendo audio - Brave"),
            ("Daft Punk - Instant Crush".to_string(), Some("YouTube"))
        );
        assert_eq!(
            strip_tab_audio_suffix("🔊 Lo-fi Beats - YouTube Music - Audio muted"),
            "Lo-fi Beats - YouTube Music"
        );

        let tabs = vec![
            "GitHub - Pull Requests".to_string(),
            "UWAIE - KAPO - YouTube - Audio playing".to_string(),
            "Documentation - Rust".to_string(),
        ];
        assert_eq!(
            find_matching_background_tab_index(&tabs, Some("UWAIE - KAPO")),
            Some(1)
        );
        assert_eq!(find_matching_background_tab_index(&tabs, None), Some(1));
        assert_eq!(
            find_matching_background_tab_index(&["GitHub".to_string(), "Docs".to_string()], None),
            None
        );
    }
}
