use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};

static TASKBAR_HIDDEN_BY_US: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShellIntegrationStatus {
    pub taskbar_hidden: bool,
    pub fast_boot_enabled: bool,
    pub launched_fast_boot: bool,
    pub fullscreen_or_game_detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowGeometry {
    pub hwnd: isize,
    pub title: String,
    pub process_name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub is_maximized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowLayoutSnapshot {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub windows: Vec<WindowGeometry>,
}

/// Filters out invisible, system, or empty-title windows for clean layout snapshots.
pub fn is_capturable_window(title: &str, width: i32, height: i32, is_own_window: bool) -> bool {
    if is_own_window || width < 120 || height < 80 {
        return false;
    }
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return false;
    }
    let ignored = [
        "Program Manager",
        "Windows Input Experience",
        "Microsoft Text Input Application",
        "Settings",
        "Configuración",
        "AetherShell",
        "AetherShell Island",
        "AetherShell Spotlight",
    ];
    !ignored.iter().any(|&ex| trimmed.eq_ignore_ascii_case(ex))
}

/// Filters out Windows desktop/shell window classes that cover the monitor without being fullscreen apps.
pub fn is_desktop_or_shell_class(class_name: &str, proc_name: &str) -> bool {
    let cls = class_name.trim();
    let shell_classes = [
        "Progman",
        "WorkerW",
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "Windows.UI.Core.CoreWindow",
        "XamlExplorerHostIslandWindow",
        "ForegroundStaging",
        "MultitaskingViewFrame",
        "TaskListThumbnailWnd",
    ];
    if shell_classes.iter().any(|&c| cls.eq_ignore_ascii_case(c)) {
        return true;
    }
    proc_name.trim().eq_ignore_ascii_case("explorer.exe")
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use windows_sys::Win32::Foundation::{CloseHandle, BOOL, FALSE, HWND, LPARAM, POINT, RECT, TRUE};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowW, GetClassNameW, GetCursorPos, GetForegroundWindow,
        GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, SendMessageTimeoutW,
        SetWindowPos, ShowWindow, GWL_STYLE, HWND_BROADCAST, HWND_TOPMOST, SMTO_ABORTIFHUNG,
        SWP_NOACTIVATE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, SW_MAXIMIZE, SW_RESTORE, SW_SHOW,
        WM_SETTINGCHANGE, WS_CAPTION,
    };
    use winreg::enums::*;
    use winreg::RegKey;

    const RUN_KEY_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const RUN_VALUE_NAME: &str = "AetherShell";
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    pub fn set_windows_taskbar_light_theme(light: bool) -> Result<(), String> {
        const PERSONALIZE_KEY: &str =
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(PERSONALIZE_KEY)
            .map_err(|e| format!("No se pudo abrir Personalize: {e}"))?;
        let val: u32 = if light { 1 } else { 0 };
        key.set_value("SystemUsesLightTheme", &val)
            .map_err(|e| format!("No se pudo actualizar SystemUsesLightTheme: {e}"))?;
        key.set_value("AppsUseLightTheme", &val)
            .map_err(|e| format!("No se pudo actualizar AppsUseLightTheme: {e}"))?;

        unsafe {
            let param = to_wide("ImmersiveColorSet");
            let mut result = 0usize;
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                param.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                250,
                &mut result,
            );
        }
        Ok(())
    }

    pub fn set_topmost_rect_no_activate(hwnd_raw: isize, x: i32, y: i32, w: i32, h: i32) -> bool {
        if hwnd_raw == 0 {
            return false;
        }
        unsafe {
            SetWindowPos(
                hwnd_raw as HWND,
                HWND_TOPMOST,
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            ) != 0
        }
    }

    pub fn hide_taskbar() -> bool {
        unsafe {
            let primary_class = to_wide("Shell_TrayWnd");
            let hwnd = FindWindowW(primary_class.as_ptr(), std::ptr::null());
            if !hwnd.is_null() {
                ShowWindow(hwnd, SW_HIDE);
                TASKBAR_HIDDEN_BY_US.store(true, Ordering::SeqCst);
            }
            let secondary_class = to_wide("Shell_SecondaryTrayWnd");
            let sec_hwnd = FindWindowW(secondary_class.as_ptr(), std::ptr::null());
            if !sec_hwnd.is_null() {
                ShowWindow(sec_hwnd, SW_HIDE);
            }
            TASKBAR_HIDDEN_BY_US.load(Ordering::SeqCst)
        }
    }

    pub fn restore_taskbar() -> bool {
        unsafe {
            let primary_class = to_wide("Shell_TrayWnd");
            let hwnd = FindWindowW(primary_class.as_ptr(), std::ptr::null());
            if !hwnd.is_null() {
                ShowWindow(hwnd, SW_SHOW);
            }
            let secondary_class = to_wide("Shell_SecondaryTrayWnd");
            let sec_hwnd = FindWindowW(secondary_class.as_ptr(), std::ptr::null());
            if !sec_hwnd.is_null() {
                ShowWindow(sec_hwnd, SW_SHOW);
            }
            TASKBAR_HIDDEN_BY_US.store(false, Ordering::SeqCst);
            true
        }
    }

    pub fn restore_taskbar_if_hidden() {
        if TASKBAR_HIDDEN_BY_US.load(Ordering::SeqCst) {
            restore_taskbar();
        }
    }

    pub fn cursor_position() -> Option<(i32, i32)> {
        unsafe {
            let mut p = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut p) != 0 {
                Some((p.x, p.y))
            } else {
                None
            }
        }
    }

    pub fn is_taskbar_hidden() -> bool {
        TASKBAR_HIDDEN_BY_US.load(Ordering::SeqCst)
    }

    pub fn is_fast_boot_enabled() -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(key) = hkcu.open_subkey_with_flags(RUN_KEY_PATH, KEY_READ) {
            let val: Result<String, _> = key.get_value(RUN_VALUE_NAME);
            return val.is_ok();
        }
        false
    }

    pub fn set_fast_boot(enabled: bool) -> Result<bool, String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(RUN_KEY_PATH)
            .map_err(|e| format!("No se pudo abrir registro Run: {e}"))?;

        if enabled {
            let exe: PathBuf = std::env::current_exe()
                .map_err(|e| format!("No se pudo localizar el ejecutable: {e}"))?;
            let cmd = format!("\"{}\" --fast-boot", exe.display());
            key.set_value(RUN_VALUE_NAME, &cmd)
                .map_err(|e| format!("No se pudo registrar arranque rápido: {e}"))?;
            Ok(true)
        } else {
            let _ = key.delete_value(RUN_VALUE_NAME);
            Ok(false)
        }
    }

    fn get_window_class_name(hwnd: HWND) -> String {
        unsafe {
            let mut buf = [0u16; 128];
            let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if len > 0 {
                String::from_utf16_lossy(&buf[..len as usize])
            } else {
                String::new()
            }
        }
    }

    pub fn detect_fullscreen_or_game() -> bool {
        unsafe {
            let mut state = 0i32;
            if SHQueryUserNotificationState(&mut state) == 0
                && state == QUNS_RUNNING_D3D_FULL_SCREEN
            {
                return true;
            }

            let fg = GetForegroundWindow();
            if fg.is_null() || IsWindowVisible(fg) == 0 || IsIconic(fg) != 0 || IsZoomed(fg) != 0 {
                return false;
            }

            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return false;
            }

            let cls = get_window_class_name(fg);
            let proc_name = get_process_name(fg);
            if is_desktop_or_shell_class(&cls, &proc_name) {
                return false;
            }

            // Must be borderless (no WS_CAPTION) to be a true fullscreen video/game
            let style = GetWindowLongW(fg, GWL_STYLE) as u32;
            if (style & WS_CAPTION) != 0 {
                return false;
            }

            let mut win_rect: RECT = std::mem::zeroed();
            if GetWindowRect(fg, &mut win_rect) == 0 {
                return false;
            }

            let mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
            if mon.is_null() {
                return false;
            }

            let mut mon_info: MONITORINFO = std::mem::zeroed();
            mon_info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(mon, &mut mon_info) == 0 {
                return false;
            }

            let mr = mon_info.rcMonitor;
            win_rect.left <= mr.left
                && win_rect.top <= mr.top
                && win_rect.right >= mr.right
                && win_rect.bottom >= mr.bottom
        }
    }

    fn get_process_name(hwnd: HWND) -> String {
        unsafe {
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 {
                return String::new();
            }
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if handle.is_null() {
                return String::new();
            }
            let mut buf = vec![0u16; 260];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return String::new();
            }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            std::path::Path::new(&full)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default()
        }
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return TRUE;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return TRUE;
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if copied <= 0 {
            return TRUE;
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize]);
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return TRUE;
        }
        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;

        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let is_own = pid == std::process::id();

        if is_capturable_window(&title, width, height, is_own) {
            let list = &mut *(lparam as *mut Vec<WindowGeometry>);
            list.push(WindowGeometry {
                hwnd: hwnd as isize,
                title,
                process_name: get_process_name(hwnd),
                x: rect.left,
                y: rect.top,
                width,
                height,
                is_maximized: IsZoomed(hwnd) != 0,
            });
        }
        TRUE
    }

    pub fn capture_windows() -> Vec<WindowGeometry> {
        let mut list: Vec<WindowGeometry> = Vec::new();
        unsafe {
            let ptr = &mut list as *mut Vec<WindowGeometry> as LPARAM;
            EnumWindows(Some(enum_windows_cb), ptr);
        }
        list
    }

    pub fn restore_windows(windows: &[WindowGeometry]) -> usize {
        let mut restored = 0usize;
        unsafe {
            for win in windows {
                let hwnd = win.hwnd as HWND;
                if hwnd.is_null() {
                    continue;
                }
                if win.is_maximized {
                    ShowWindow(hwnd, SW_MAXIMIZE);
                } else {
                    ShowWindow(hwnd, SW_RESTORE);
                    SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        win.x,
                        win.y,
                        win.width,
                        win.height,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
                restored += 1;
            }
        }
        restored
    }

    pub fn launch_system_target(target: &str) -> Result<String, String> {
        use std::process::Command;
        let normalized = target.trim().to_lowercase();
        let (prog, args): (&str, Vec<&str>) = match normalized.as_str() {
            "explorer" => ("explorer.exe", vec![]),
            "terminal" | "wt" => ("cmd.exe", vec!["/c", "start", "", "wt.exe"]),
            "powershell" => ("cmd.exe", vec!["/c", "start", "", "powershell.exe"]),
            "notepad" => ("notepad.exe", vec![]),
            "calc" => ("calc.exe", vec![]),
            "settings" => ("cmd.exe", vec!["/c", "start", "", "ms-settings:"]),
            "taskmgr" => ("taskmgr.exe", vec![]),
            "browser" => ("cmd.exe", vec!["/c", "start", "", "https://"]),
            "lock" => ("rundll32.exe", vec!["user32.dll,LockWorkStation"]),
            _ => {
                if target.starts_with("http://") || target.starts_with("https://") {
                    ("cmd.exe", vec!["/c", "start", "", target])
                } else {
                    return Err(format!("Destino no reconocido: {target}"));
                }
            }
        };

        Command::new(prog)
            .args(&args)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("No se pudo abrir {target}: {e}"))?;
        Ok(format!("Iniciado: {target}"))
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn set_windows_taskbar_light_theme(_light: bool) -> Result<(), String> {
        Ok(())
    }
    pub fn set_topmost_rect_no_activate(_hwnd: isize, _x: i32, _y: i32, _w: i32, _h: i32) -> bool {
        false
    }
    pub fn hide_taskbar() -> bool {
        false
    }
    pub fn restore_taskbar() -> bool {
        true
    }
    pub fn restore_taskbar_if_hidden() {}
    pub fn cursor_position() -> Option<(i32, i32)> {
        None
    }
    pub fn is_taskbar_hidden() -> bool {
        false
    }
    pub fn is_fast_boot_enabled() -> bool {
        false
    }
    pub fn set_fast_boot(_enabled: bool) -> Result<bool, String> {
        Ok(false)
    }
    pub fn detect_fullscreen_or_game() -> bool {
        false
    }
    pub fn capture_windows() -> Vec<WindowGeometry> {
        Vec::new()
    }
    pub fn restore_windows(_windows: &[WindowGeometry]) -> usize {
        0
    }
    pub fn launch_system_target(target: &str) -> Result<String, String> {
        Ok(format!("Simulado en no-Windows: {target}"))
    }
}

pub use platform::{
    capture_windows, cursor_position, detect_fullscreen_or_game, hide_taskbar, is_fast_boot_enabled,
    is_taskbar_hidden, launch_system_target, restore_taskbar, restore_taskbar_if_hidden,
    restore_windows, set_fast_boot, set_topmost_rect_no_activate, set_windows_taskbar_light_theme,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_invalid_and_system_windows() {
        assert!(!is_capturable_window("", 800, 600, false));
        assert!(!is_capturable_window("Program Manager", 1920, 1080, false));
        assert!(!is_capturable_window("AetherShell", 1440, 900, false));
        assert!(!is_capturable_window("AetherShell Island", 320, 40, false));
        assert!(!is_capturable_window("Mi Editor", 1440, 900, true));
        assert!(!is_capturable_window("Mini", 50, 50, false));
        assert!(is_capturable_window(
            "Visual Studio Code",
            1280,
            800,
            false
        ));
    }

    #[test]
    fn excludes_desktop_shell_classes_from_fullscreen_detection() {
        assert!(is_desktop_or_shell_class("Progman", "explorer.exe"));
        assert!(is_desktop_or_shell_class("WorkerW", "explorer.exe"));
        assert!(is_desktop_or_shell_class("CustomHost", "Explorer.exe"));
        assert!(!is_desktop_or_shell_class("Chrome_WidgetWin_1", "chrome.exe"));
    }
}
