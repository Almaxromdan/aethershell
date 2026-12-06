use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaNowPlaying {
    pub has_session: bool,
    pub is_playing: bool,
    pub title: String,
    pub artist: String,
    pub source_app: String,
    pub source_label: String,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub can_seek: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowerBatteryInfo {
    pub has_battery: bool,
    pub battery_percent: u8,
    pub is_charging: bool,
    pub device_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

/// Spawns a dedicated MTA background thread so WinRT `.join()` NEVER runs on or blocks the STA UI thread.
pub fn spawn_island_background_worker(cache: SharedIslandCache, low_power: Arc<AtomicBool>) {
    let _ = std::thread::Builder::new()
        .name("aether-mta-media".into())
        .spawn(move || {
            #[cfg(windows)]
            unsafe {
                let _ = windows::Win32::System::Com::CoInitializeEx(
                    None,
                    windows::Win32::System::Com::COINIT_MULTITHREADED,
                );
            }

            loop {
                let media = platform::read_media_now_playing();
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

                let fetched_thumb = if need_thumb {
                    platform::read_media_thumbnail()
                } else {
                    None
                };

                if let Ok(mut guard) = cache.write() {
                    if !media.has_session {
                        guard.track_key.clear();
                        guard.thumbnail = None;
                    } else if need_thumb {
                        guard.track_key = new_key;
                        guard.thumbnail = fetched_thumb;
                    }
                    guard.live = Some(IslandLiveState { media, power });
                }

                let sleep_ms = if low_power.load(Ordering::Relaxed) {
                    3000
                } else {
                    1100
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
        position_sec: 0.0,
        duration_sec: 0.0,
        can_seek: false,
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
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, KEYEVENTF_KEYUP, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE,
        VK_MEDIA_PREV_TRACK,
    };

    fn ensure_mta() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    fn current_session() -> Option<GlobalSystemMediaTransportControlsSession> {
        ensure_mta();
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .join()
            .ok()?;

        let current = manager.GetCurrentSession().ok();
        if let Some(ref s) = current {
            let playing = s
                .GetPlaybackInfo()
                .ok()
                .and_then(|i| i.PlaybackStatus().ok())
                .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                .unwrap_or(false);
            if playing {
                return current;
            }
        }

        if let Ok(sessions) = manager.GetSessions() {
            let count = sessions.Size().unwrap_or(0);
            let mut fallback: Option<GlobalSystemMediaTransportControlsSession> = None;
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
                    if playing {
                        return Some(s);
                    }
                    if fallback.is_none() {
                        fallback = Some(s);
                    }
                }
            }
            if current.is_some() {
                return current;
            }
            return fallback;
        }

        current
    }

    pub fn read_media_now_playing() -> MediaNowPlaying {
        let Some(session) = current_session() else {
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

        if let Ok(props_op) = session.TryGetMediaPropertiesAsync() {
            if let Ok(props) = props_op.join() {
                let raw_title = props.Title().map(|h| h.to_string_lossy()).unwrap_or_default();
                let artist = props.Artist().map(|h| h.to_string_lossy()).unwrap_or_default();
                let title = if raw_title.trim().is_empty() {
                    source_label.clone()
                } else {
                    raw_title
                };
                return MediaNowPlaying {
                    has_session: true,
                    is_playing,
                    title,
                    artist: if artist.trim().is_empty() {
                        source_label.clone()
                    } else {
                        artist
                    },
                    source_app,
                    source_label,
                    position_sec,
                    duration_sec,
                    can_seek,
                };
            }
        }

        MediaNowPlaying {
            has_session: true,
            is_playing,
            title: source_label.clone(),
            artist: source_label.clone(),
            source_app,
            source_label,
            position_sec,
            duration_sec,
            can_seek,
        }
    }

    pub fn read_media_thumbnail() -> Option<String> {
        let session = current_session()?;
        let props = session.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
        let thumb = props.Thumbnail().ok()?;
        let stream = thumb.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()? as u32;
        if size == 0 || size > 4_000_000 {
            return None;
        }
        let reader = DataReader::CreateDataReader(&stream).ok()?;
        reader.LoadAsync(size).ok()?.join().ok()?;
        let mut buf = vec![0u8; size as usize];
        reader.ReadBytes(&mut buf).ok()?;
        Some(image_data_url(&buf))
    }

    pub fn seek_media(seconds: f64) -> Result<(), String> {
        let session =
            current_session().ok_or_else(|| "No hay reproducción activa".to_string())?;
        let start = session
            .GetTimelineProperties()
            .ok()
            .and_then(|t| t.StartTime().ok())
            .map(|d| d.Duration)
            .unwrap_or(0);
        let ticks = start + (seconds.max(0.0) * 10_000_000.0) as i64;
        let ok = session
            .TryChangePlaybackPositionAsync(ticks)
            .map(|o| o.join().unwrap_or(false))
            .unwrap_or(false);
        if ok {
            Ok(())
        } else {
            Err("La aplicación actual no soporta barra de progreso".into())
        }
    }

    pub fn send_media_control(action: &str) -> Result<(), String> {
        if let Some(session) = current_session() {
            let ok = match action {
                "play_pause" => session
                    .TryTogglePlayPauseAsync()
                    .map(|o| o.join().unwrap_or(false))
                    .unwrap_or(false),
                "next" => session
                    .TrySkipNextAsync()
                    .map(|o| o.join().unwrap_or(false))
                    .unwrap_or(false),
                "prev" => session
                    .TrySkipPreviousAsync()
                    .map(|o| o.join().unwrap_or(false))
                    .unwrap_or(false),
                _ => false,
            };
            if ok {
                return Ok(());
            }
        }

        let vk = match action {
            "play_pause" => VK_MEDIA_PLAY_PAUSE as u8,
            "next" => VK_MEDIA_NEXT_TRACK as u8,
            "prev" => VK_MEDIA_PREV_TRACK as u8,
            _ => return Err(format!("Acción multimedia desconocida: {action}")),
        };
        unsafe {
            keybd_event(vk, 0, 0, 0);
            keybd_event(vk, 0, KEYEVENTF_KEYUP, 0);
        }
        Ok(())
    }

    fn endpoint_volume() -> Result<IAudioEndpointVolume, String> {
        ensure_mta();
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
        let script = "Get-PnpDevice -Class Bluetooth -Status OK -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2' -ErrorAction SilentlyContinue; if ($p -and $p.Data -ne $null) { \"$($_.FriendlyName)|$($p.Data)\" } }";
        let out = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .creation_flags(0x0800_0000)
            .output();
        match out {
            Ok(o) => parse_bluetooth_lines(&String::from_utf8_lossy(&o.stdout)),
            Err(_) => Vec::new(),
        }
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

    pub fn read_media_now_playing() -> MediaNowPlaying {
        empty_media()
    }
    pub fn read_media_thumbnail() -> Option<String> {
        None
    }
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
    fn cleans_smtc_app_user_model_ids() {
        assert_eq!(clean_app_id("Spotify.exe"), "Spotify");
        assert_eq!(
            clean_app_id("Microsoft.ZuneMusic_8wekyb3d8bbwe!App"),
            "ZuneMusic"
        );
        assert_eq!(clean_app_id("chrome.exe"), "chrome");
    }

    #[test]
    fn maps_friendly_playback_sources() {
        assert_eq!(friendly_source_name("Spotify.exe"), "Spotify");
        assert_eq!(friendly_source_name("chrome.exe"), "Google Chrome");
        assert_eq!(friendly_source_name("MSEdge"), "Microsoft Edge");
        assert_eq!(
            friendly_source_name("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"),
            "Reproductor de Windows"
        );
    }

    #[test]
    fn encodes_base64_and_detects_image_mime() {
        assert_eq!(base64_encode(b"Man"), "TWFu");
        assert_eq!(base64_encode(b"Ma"), "TWE=");
        assert_eq!(base64_encode(b"M"), "TQ==");
        assert!(
            image_data_url(&[0x89, b'P', b'N', b'G', 1]).starts_with("data:image/png;base64,")
        );
        assert!(image_data_url(&[0xFF, 0xD8, 1]).starts_with("data:image/jpeg;base64,"));
    }

    #[test]
    fn converts_ticks_and_parses_bluetooth_lines() {
        assert!((ticks_to_sec(90_000_000) - 9.0).abs() < 1e-9);
        assert_eq!(ticks_to_sec(-5), 0.0);
        let list = parse_bluetooth_lines("WH-CH720N|78\nMando|abc\nWH-CH720N|78\nTeclado|40\n");
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].percent, 78);
    }
}
