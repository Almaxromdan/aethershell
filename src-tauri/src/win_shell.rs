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
pub struct DockWindowItem {
    pub hwnd: isize,
    pub title: String,
    pub process_name: String,
    #[serde(default)]
    pub exe_path: String,
    pub is_foreground: bool,
    pub is_minimized: bool,
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PickedColor {
    pub hex: String,
    pub rgb: String,
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PinnedTaskbarApp {
    pub name: String,
    pub target_path: String,
    pub icon_data_url: Option<String>,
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
        "AetherShell Dock",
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
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, GetMonitorInfoW,
        GetObjectW, GetPixel, MonitorFromWindow, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
        BI_RGB, DIB_RGB_COLORS, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN, SHFILEINFOW, SHGFI_ICON,
        SHGFI_LARGEICON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DestroyIcon, EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetCursorPos,
        GetForegroundWindow, GetIconInfo, GetWindowLongW, GetWindowRect, GetWindowTextLengthW,
        GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed,
        PostMessageW, SendMessageTimeoutW, SetForegroundWindow, SetWindowPos, ShowWindow,
        GWL_STYLE, HWND_BROADCAST, HWND_TOPMOST, ICONINFO, SMTO_ABORTIFHUNG, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, SW_HIDE, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE, SW_SHOW, WM_CLOSE,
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
            let mut sec_hwnd = FindWindowExW(
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                secondary_class.as_ptr(),
                std::ptr::null(),
            );
            while !sec_hwnd.is_null() {
                ShowWindow(sec_hwnd, SW_HIDE);
                sec_hwnd = FindWindowExW(
                    std::ptr::null_mut(),
                    sec_hwnd,
                    secondary_class.as_ptr(),
                    std::ptr::null(),
                );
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
            let mut sec_hwnd = FindWindowExW(
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                secondary_class.as_ptr(),
                std::ptr::null(),
            );
            while !sec_hwnd.is_null() {
                ShowWindow(sec_hwnd, SW_SHOW);
                sec_hwnd = FindWindowExW(
                    std::ptr::null_mut(),
                    sec_hwnd,
                    secondary_class.as_ptr(),
                    std::ptr::null(),
                );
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
                        windows_sys::Win32::UI::WindowsAndMessaging::SWP_NOZORDER
                            | SWP_NOACTIVATE,
                    );
                }
                restored += 1;
            }
        }
        restored
    }

    fn get_process_full_path_by_pid(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
            if handle.is_null() {
                return String::new();
            }
            let mut buf = vec![0u16; 320];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok == 0 || size == 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..size as usize])
        }
    }

    pub fn find_process_and_title_by_pid(target_pid: u32) -> (String, String) {
        struct SearchCtx {
            pid: u32,
            title: String,
        }
        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if IsWindowVisible(hwnd) == 0 {
                return TRUE;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let ctx = &mut *(lparam as *mut SearchCtx);
            if pid != ctx.pid {
                return TRUE;
            }
            let len = GetWindowTextLengthW(hwnd);
            if len > 0 {
                let mut buf = vec![0u16; (len + 1) as usize];
                let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
                if copied > 0 {
                    let t = String::from_utf16_lossy(&buf[..copied as usize]);
                    if !t.trim().is_empty() {
                        ctx.title = t;
                        return FALSE;
                    }
                }
            }
            TRUE
        }
        let full_path = get_process_full_path_by_pid(target_pid);
        let proc_name = std::path::Path::new(&full_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let mut ctx = SearchCtx {
            pid: target_pid,
            title: String::new(),
        };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut SearchCtx as LPARAM);
        }
        (proc_name, ctx.title)
    }

    unsafe fn hicon_to_data_url(
        hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON,
    ) -> Option<String> {
        use std::io::Cursor;
        if hicon.is_null() {
            return None;
        }
        let mut icon_info: ICONINFO = std::mem::zeroed();
        let ok_info = GetIconInfo(hicon, &mut icon_info) != 0;
        let mut out: Option<String> = None;
        if ok_info && !icon_info.hbmColor.is_null() {
            let mut bmp: BITMAP = std::mem::zeroed();
            if GetObjectW(
                icon_info.hbmColor as _,
                std::mem::size_of::<BITMAP>() as i32,
                &mut bmp as *mut _ as _,
            ) != 0
                && bmp.bmWidth > 0
                && bmp.bmHeight > 0
            {
                let w = bmp.bmWidth as u32;
                let h = bmp.bmHeight as u32;
                let mut bi: BITMAPINFO = std::mem::zeroed();
                bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
                bi.bmiHeader.biWidth = bmp.bmWidth;
                bi.bmiHeader.biHeight = -bmp.bmHeight; // top-down
                bi.bmiHeader.biPlanes = 1;
                bi.bmiHeader.biBitCount = 32;
                bi.bmiHeader.biCompression = BI_RGB;
                let mut pixels = vec![0u8; (w * h * 4) as usize];
                let hdc = CreateCompatibleDC(std::ptr::null_mut());
                if !hdc.is_null() {
                    let rows = GetDIBits(
                        hdc,
                        icon_info.hbmColor,
                        0,
                        h,
                        pixels.as_mut_ptr() as _,
                        &mut bi,
                        DIB_RGB_COLORS,
                    );
                    DeleteDC(hdc);
                    if rows > 0 {
                        for px in pixels.chunks_exact_mut(4) {
                            px.swap(0, 2);
                        }
                        if let Some(img) = image::RgbaImage::from_raw(w, h, pixels) {
                            let mut png_bytes = Vec::new();
                            if img
                                .write_to(
                                    &mut Cursor::new(&mut png_bytes),
                                    image::ImageFormat::Png,
                                )
                                .is_ok()
                            {
                                out = Some(crate::island_info::image_data_url(&png_bytes));
                            }
                        }
                    }
                }
            }
        }
        if !icon_info.hbmColor.is_null() {
            DeleteObject(icon_info.hbmColor as _);
        }
        if !icon_info.hbmMask.is_null() {
            DeleteObject(icon_info.hbmMask as _);
        }
        DestroyIcon(hicon);
        out
    }

    fn extract_exe_icon_data_url(exe_path: &str) -> Option<String> {
        use std::collections::HashMap;
        use std::sync::{Mutex, OnceLock};

        static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
        let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        if let Ok(g) = cache.lock() {
            if let Some(cached) = g.get(exe_path) {
                return cached.clone();
            }
        }

        #[link(name = "shell32")]
        extern "system" {
            fn ExtractIconExW(
                lpszFile: *const u16,
                nIconIndex: i32,
                phiconLarge: *mut windows_sys::Win32::UI::WindowsAndMessaging::HICON,
                phiconSmall: *mut windows_sys::Win32::UI::WindowsAndMessaging::HICON,
                nIcons: u32,
            ) -> u32;
            fn SHGetFileInfoW(
                pszPath: *const u16,
                dwFileAttributes: u32,
                psfi: *mut SHFILEINFOW,
                cbFileInfo: u32,
                uFlags: u32,
            ) -> usize;
        }

        let computed = unsafe {
            let wide = to_wide(exe_path);
            let mut hicon: windows_sys::Win32::UI::WindowsAndMessaging::HICON =
                std::ptr::null_mut();
            let count = ExtractIconExW(wide.as_ptr(), 0, &mut hicon, std::ptr::null_mut(), 1);
            if count > 0 && !hicon.is_null() {
                hicon_to_data_url(hicon)
            } else {
                let mut shfi: SHFILEINFOW = std::mem::zeroed();
                let ok = SHGetFileInfoW(
                    wide.as_ptr(),
                    0,
                    &mut shfi,
                    std::mem::size_of::<SHFILEINFOW>() as u32,
                    SHGFI_ICON | SHGFI_LARGEICON,
                );
                if ok != 0 && !shfi.hIcon.is_null() {
                    hicon_to_data_url(shfi.hIcon)
                } else {
                    None
                }
            }
        };

        if let Ok(mut g) = cache.lock() {
            g.insert(exe_path.to_string(), computed.clone());
        }
        computed
    }

    pub fn list_pinned_taskbar_apps() -> Vec<PinnedTaskbarApp> {
        use std::sync::{Mutex, OnceLock};
        use std::time::{Duration, Instant};

        static PINNED_CACHE: OnceLock<Mutex<(Instant, Vec<PinnedTaskbarApp>)>> = OnceLock::new();
        let cache = PINNED_CACHE.get_or_init(|| {
            Mutex::new((
                Instant::now() - Duration::from_secs(60),
                Vec::new(),
            ))
        });
        if let Ok(guard) = cache.lock() {
            if guard.0.elapsed() < Duration::from_secs(30) && !guard.1.is_empty() {
                return guard.1.clone();
            }
        }

        let mut items = Vec::new();
        if let Some(appdata) = dirs::data_dir() {
            let dir = appdata
                .join("Microsoft")
                .join("Internet Explorer")
                .join("Quick Launch")
                .join("User Pinned")
                .join("TaskBar");
            if let Ok(entries) = std::fs::read_dir(&dir) {
                let mut paths: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        p.extension()
                            .and_then(|s| s.to_str())
                            .map(|ext| ext.eq_ignore_ascii_case("lnk"))
                            .unwrap_or(false)
                    })
                    .collect();
                paths.sort();

                for lnk_path in paths {
                    let name = lnk_path
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default();
                    if name.trim().is_empty() || name.eq_ignore_ascii_case("AetherShell") {
                        continue;
                    }
                    let resolved = std::fs::read(&lnk_path)
                        .ok()
                        .and_then(|bytes| parse_lnk_local_base_path(&bytes));
                    let target_path = resolved
                        .clone()
                        .unwrap_or_else(|| lnk_path.to_string_lossy().to_string());
                    let icon_data_url = resolved
                        .as_deref()
                        .and_then(extract_exe_icon_data_url)
                        .or_else(|| extract_exe_icon_data_url(&lnk_path.to_string_lossy()));

                    items.push(PinnedTaskbarApp {
                        name,
                        target_path,
                        icon_data_url,
                    });
                }
            }
        }

        if let Ok(mut guard) = cache.lock() {
            *guard = (Instant::now(), items.clone());
        }
        items
    }

    pub fn trim_process_working_set() {
        unsafe {
            let _ = EmptyWorkingSet(GetCurrentProcess());
        }
    }

    pub fn list_dock_windows() -> Vec<DockWindowItem> {
        struct DockCtx {
            fg: HWND,
            own_pid: u32,
            items: Vec<DockWindowItem>,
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
            let ctx = &mut *(lparam as *mut DockCtx);
            if pid == 0 || pid == ctx.own_pid {
                return TRUE;
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if copied <= 0 {
                return TRUE;
            }
            let title = String::from_utf16_lossy(&buf[..copied as usize]);
            if !is_capturable_window(&title, 200, 200, false) {
                return TRUE;
            }
            let full_path = get_process_full_path_by_pid(pid);
            let proc_name = std::path::Path::new(&full_path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if proc_name.eq_ignore_ascii_case("TextInputHost.exe")
                || proc_name.eq_ignore_ascii_case("ApplicationFrameHost.exe")
            {
                return TRUE;
            }
            let icon_data_url = if !full_path.is_empty() {
                extract_exe_icon_data_url(&full_path)
            } else {
                None
            };
            ctx.items.push(DockWindowItem {
                hwnd: hwnd as isize,
                title,
                process_name: proc_name,
                exe_path: full_path,
                is_foreground: hwnd == ctx.fg,
                is_minimized: IsIconic(hwnd) != 0,
                icon_data_url,
            });
            TRUE
        }
        let mut ctx = DockCtx {
            fg: unsafe { GetForegroundWindow() },
            own_pid: std::process::id(),
            items: Vec::new(),
        };
        unsafe {
            EnumWindows(Some(cb), &mut ctx as *mut DockCtx as LPARAM);
        }
        ctx.items.truncate(28);
        ctx.items
    }

    pub fn focus_or_toggle_window(hwnd_raw: isize) -> Result<(), String> {
        if hwnd_raw == 0 {
            return Err("Ventana inválida".into());
        }
        unsafe {
            let hwnd = hwnd_raw as HWND;
            let fg = GetForegroundWindow();
            if hwnd == fg && IsIconic(hwnd) == 0 {
                ShowWindow(hwnd, SW_MINIMIZE);
            } else {
                if IsIconic(hwnd) != 0 {
                    ShowWindow(hwnd, SW_RESTORE);
                }
                SetForegroundWindow(hwnd);
            }
        }
        Ok(())
    }

    pub fn close_dock_window(hwnd_raw: isize) -> Result<(), String> {
        if hwnd_raw == 0 {
            return Err("Ventana inválida".into());
        }
        unsafe {
            if PostMessageW(hwnd_raw as HWND, WM_CLOSE, 0, 0) == 0 {
                return Err("No se pudo cerrar la ventana".into());
            }
        }
        Ok(())
    }

    pub fn set_dock_window_minimized(hwnd_raw: isize, minimize: bool) -> Result<(), String> {
        if hwnd_raw == 0 {
            return Err("Ventana inválida".into());
        }
        unsafe {
            let hwnd = hwnd_raw as HWND;
            if minimize {
                ShowWindow(hwnd, SW_MINIMIZE);
            } else {
                ShowWindow(hwnd, SW_RESTORE);
                SetForegroundWindow(hwnd);
            }
        }
        Ok(())
    }

    fn brightness_cache() -> &'static std::sync::Mutex<(std::time::Instant, Option<u8>)> {
        use std::sync::{Mutex, OnceLock};
        use std::time::{Duration, Instant};
        static CACHE: OnceLock<Mutex<(Instant, Option<u8>)>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new((Instant::now() - Duration::from_secs(60), None)))
    }

    pub fn get_screen_brightness() -> Option<u8> {
        use std::process::Command;
        use std::time::Duration;

        if let Ok(guard) = brightness_cache().lock() {
            if guard.0.elapsed() < Duration::from_secs(15) {
                return guard.1;
            }
        }

        let out = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1).CurrentBrightness",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok();

        let val = out.and_then(|o| {
            if !o.status.success() {
                return None;
            }
            String::from_utf8_lossy(&o.stdout).trim().parse::<u8>().ok()
        });

        if let Ok(mut guard) = brightness_cache().lock() {
            *guard = (std::time::Instant::now(), val);
        }
        val
    }

    pub fn set_screen_brightness(level: u8) -> Result<(), String> {
        use std::process::Command;
        let clamped = level.min(100);
        if let Ok(mut guard) = brightness_cache().lock() {
            *guard = (std::time::Instant::now(), Some(clamped));
        }
        let ps = format!(
            "$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1; if ($null -eq $m) {{ exit 2 }}; Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{{Timeout=1; Brightness={clamped}}} | Out-Null"
        );
        let out = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("No se pudo ajustar brillo: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err("Monitor externo sin control WMI de brillo".into())
        }
    }

    pub fn pick_cursor_color(delay_ms: Option<u64>) -> Result<PickedColor, String> {
        if let Some(ms) = delay_ms {
            if ms > 0 {
                std::thread::sleep(std::time::Duration::from_millis(ms.min(5000)));
            }
        }
        unsafe {
            let mut pt = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut pt) == 0 {
                return Err("No se pudo leer la posición del cursor".into());
            }
            let hdc = GetDC(std::ptr::null_mut());
            if hdc.is_null() {
                return Err("No se pudo capturar la pantalla".into());
            }
            let color = GetPixel(hdc, pt.x, pt.y);
            ReleaseDC(std::ptr::null_mut(), hdc);
            if color == u32::MAX {
                return Err("No se pudo muestrear el píxel".into());
            }
            let r = (color & 0xFF) as u8;
            let g = ((color >> 8) & 0xFF) as u8;
            let b = ((color >> 16) & 0xFF) as u8;
            let hex = format!("#{:02X}{:02X}{:02X}", r, g, b);
            let rgb = format!("rgb({r}, {g}, {b})");
            if let Ok(mut cb) = arboard::Clipboard::new() {
                let _ = cb.set_text(hex.clone());
            }
            Ok(PickedColor {
                hex,
                rgb,
                x: pt.x,
                y: pt.y,
            })
        }
    }

    pub fn launch_screen_snip() -> Result<(), String> {
        use std::process::Command;
        Command::new("cmd.exe")
            .args(["/c", "start", "", "ms-screenclip:"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("No se pudo abrir Recorte: {e}"))?;
        Ok(())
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
                if target.starts_with("http://")
                    || target.starts_with("https://")
                    || target.starts_with("ms-settings:")
                    || std::path::Path::new(target).exists()
                    || target.to_lowercase().ends_with(".exe")
                    || target.to_lowercase().ends_with(".lnk")
                {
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

    pub fn find_process_and_title_by_pid(_target_pid: u32) -> (String, String) {
        (String::new(), String::new())
    }
    pub fn list_dock_windows() -> Vec<DockWindowItem> {
        Vec::new()
    }
    pub fn list_pinned_taskbar_apps() -> Vec<PinnedTaskbarApp> {
        Vec::new()
    }
    pub fn trim_process_working_set() {}
    pub fn focus_or_toggle_window(_hwnd_raw: isize) -> Result<(), String> {
        Ok(())
    }
    pub fn close_dock_window(_hwnd_raw: isize) -> Result<(), String> {
        Ok(())
    }
    pub fn set_dock_window_minimized(_hwnd_raw: isize, _minimize: bool) -> Result<(), String> {
        Ok(())
    }
    pub fn get_screen_brightness() -> Option<u8> {
        None
    }
    pub fn set_screen_brightness(_level: u8) -> Result<(), String> {
        Ok(())
    }
    pub fn pick_cursor_color(_delay_ms: Option<u64>) -> Result<PickedColor, String> {
        Ok(PickedColor {
            hex: "#000000".into(),
            rgb: "rgb(0, 0, 0)".into(),
            x: 0,
            y: 0,
        })
    }
    pub fn launch_screen_snip() -> Result<(), String> {
        Ok(())
    }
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
    capture_windows, close_dock_window, cursor_position, detect_fullscreen_or_game,
    find_process_and_title_by_pid, focus_or_toggle_window, get_screen_brightness, hide_taskbar,
    is_fast_boot_enabled, is_taskbar_hidden, launch_screen_snip, launch_system_target,
    list_dock_windows, list_pinned_taskbar_apps, pick_cursor_color, restore_taskbar,
    restore_taskbar_if_hidden, restore_windows, set_dock_window_minimized, set_fast_boot,
    set_screen_brightness, set_topmost_rect_no_activate, set_windows_taskbar_light_theme,
    trim_process_working_set,
};

/// Parses MS-SHLLINK (.lnk) binary data to extract `LocalBasePath` / `LocalBasePathUnicode`.
pub fn parse_lnk_local_base_path(data: &[u8]) -> Option<String> {
    if data.len() < 76 || data[0..4] != [0x4C, 0x00, 0x00, 0x00] {
        return None;
    }
    let flags = u32::from_le_bytes(data[20..24].try_into().ok()?);
    let mut pos = 76usize;
    if (flags & 0x01) != 0 {
        if pos + 2 > data.len() {
            return None;
        }
        let id_list_size = u16::from_le_bytes(data[pos..pos + 2].try_into().ok()?) as usize;
        pos += 2 + id_list_size;
    }
    if (flags & 0x02) == 0 || pos + 28 > data.len() {
        return None;
    }
    let link_info_size = u32::from_le_bytes(data[pos..pos + 4].try_into().ok()?) as usize;
    let link_info_hdr = u32::from_le_bytes(data[pos + 4..pos + 8].try_into().ok()?) as usize;
    let link_info_flags = u32::from_le_bytes(data[pos + 8..pos + 12].try_into().ok()?);
    if (link_info_flags & 0x01) == 0 || pos + link_info_size > data.len() {
        return None;
    }
    if link_info_hdr >= 0x24 && pos + 32 <= data.len() {
        let off_u = u32::from_le_bytes(data[pos + 28..pos + 32].try_into().ok()?) as usize;
        if off_u > 0 && pos + off_u < pos + link_info_size {
            let slice = &data[pos + off_u..pos + link_info_size];
            let mut u16s = Vec::new();
            for pair in slice.chunks_exact(2) {
                let ch = u16::from_le_bytes([pair[0], pair[1]]);
                if ch == 0 {
                    break;
                }
                u16s.push(ch);
            }
            let s = String::from_utf16_lossy(&u16s);
            if !s.trim().is_empty() {
                return Some(s);
            }
        }
    }
    let off_a = u32::from_le_bytes(data[pos + 16..pos + 20].try_into().ok()?) as usize;
    if off_a > 0 && pos + off_a < pos + link_info_size {
        let slice = &data[pos + off_a..pos + link_info_size];
        let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
        let s = String::from_utf8_lossy(&slice[..end]).to_string();
        if !s.trim().is_empty() {
            return Some(s);
        }
    }
    None
}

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
