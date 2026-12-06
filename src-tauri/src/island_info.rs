use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaNowPlaying {
    pub has_session: bool,
    pub is_playing: bool,
    pub title: String,
    pub artist: String,
    pub source_app: String,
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

#[cfg(windows)]
mod platform {
    use super::*;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        keybd_event, KEYEVENTF_KEYUP, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE,
        VK_MEDIA_PREV_TRACK,
    };

    pub fn read_media_now_playing() -> MediaNowPlaying {
        let empty = MediaNowPlaying {
            has_session: false,
            is_playing: false,
            title: String::new(),
            artist: String::new(),
            source_app: String::new(),
        };

        let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() else {
            return empty;
        };
        let Ok(manager) = op.join() else {
            return empty;
        };
        let Ok(session) = manager.GetCurrentSession() else {
            return empty;
        };

        let source_app = session
            .SourceAppUserModelId()
            .map(|h| clean_app_id(&h.to_string_lossy()))
            .unwrap_or_else(|_| "Multimedia".into());

        let is_playing = session
            .GetPlaybackInfo()
            .and_then(|info| info.PlaybackStatus())
            .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            .unwrap_or(false);

        if let Ok(props_op) = session.TryGetMediaPropertiesAsync() {
            if let Ok(props) = props_op.join() {
                let title = props
                    .Title()
                    .map(|h| h.to_string_lossy())
                    .unwrap_or_default();
                let artist = props
                    .Artist()
                    .map(|h| h.to_string_lossy())
                    .unwrap_or_default();

                if !title.trim().is_empty() {
                    return MediaNowPlaying {
                        has_session: true,
                        is_playing,
                        title,
                        artist: if artist.trim().is_empty() {
                            source_app.clone()
                        } else {
                            artist
                        },
                        source_app,
                    };
                }
            }
        }

        empty
    }

    pub fn send_media_control(action: &str) -> Result<(), String> {
        // Try SMTC direct control first, fallback to hardware media key events
        if let Ok(op) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
            if let Ok(manager) = op.join() {
                if let Ok(session) = manager.GetCurrentSession() {
                    let ok = match action {
                        "play_pause" => session.TryTogglePlayPauseAsync().map(|o| o.join().unwrap_or(false)).unwrap_or(false),
                        "next" => session.TrySkipNextAsync().map(|o| o.join().unwrap_or(false)).unwrap_or(false),
                        "prev" => session.TrySkipPreviousAsync().map(|o| o.join().unwrap_or(false)).unwrap_or(false),
                        _ => false,
                    };
                    if ok {
                        return Ok(());
                    }
                }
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
        MediaNowPlaying {
            has_session: false,
            is_playing: false,
            title: String::new(),
            artist: String::new(),
            source_app: String::new(),
        }
    }

    pub fn send_media_control(_action: &str) -> Result<(), String> {
        Ok(())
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

pub fn get_island_live_state() -> IslandLiveState {
    IslandLiveState {
        media: platform::read_media_now_playing(),
        power: platform::read_power_battery(),
    }
}

pub use platform::send_media_control;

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
}
