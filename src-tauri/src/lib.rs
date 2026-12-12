mod clipboard_mgr;
mod converter;
mod files_ops;
mod island_info;
mod launcher;
mod sys_monitor;
mod win_shell;

use clipboard_mgr::{copy_plain_text_to_system, ClipboardEntry, ClipboardStore};
use converter::{check_capabilities, convert_file_offline, ConversionResult, ConverterCapabilities};
use files_ops::{
    analyze_disk_space, apply_batch_rename, apply_downloads_organize, preview_batch_rename,
    preview_downloads_organize, BatchRenameRule, DiskAnalysis, OrganizePlan, RenamePreviewItem,
};
use island_info::{
    empty_media, get_system_volume, new_island_cache, read_bluetooth_batteries, seek_media,
    send_media_control, set_system_volume, spawn_island_background_worker, toggle_system_mute,
    BluetoothBattery, IslandLiveState, PowerBatteryInfo, SharedIslandCache,
};
use launcher::{query_launcher, LauncherResult};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sys_monitor::{
    capture_system_snapshot, purge_ram_memory, MonitorState, RamPurgeReport, SystemSnapshot,
};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, Size, State,
    WebviewWindow,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use win_shell::{
    capture_windows, close_dock_window as win_close_dock_window, detect_fullscreen_or_game,
    focus_or_toggle_window, get_screen_brightness as win_get_screen_brightness, hide_taskbar,
    is_fast_boot_enabled, is_taskbar_hidden, launch_screen_snip as win_launch_screen_snip,
    launch_system_target, list_dock_windows,
    list_pinned_taskbar_apps as scan_pinned_taskbar_apps,
    pick_cursor_color as win_pick_cursor_color, restore_taskbar, restore_taskbar_if_hidden,
    restore_windows, set_dock_window_minimized as win_set_dock_window_minimized, set_fast_boot,
    set_screen_brightness as win_set_screen_brightness, set_topmost_rect_no_activate,
    set_windows_taskbar_light_theme, trim_process_working_set, DockWindowItem, PickedColor,
    PinnedTaskbarApp, ShellIntegrationStatus, WindowGeometry, WindowLayoutSnapshot,
};

struct AppRuntimeState {
    launched_fast_boot: bool,
    low_power_override: Arc<AtomicBool>,
    auto_hide_fullscreen: Arc<AtomicBool>,
    last_organize_moves: Mutex<Vec<(String, String)>>,
    spotlight_payload: Mutex<SpotlightOpenPayload>,
    layouts_file: PathBuf,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct SpotlightOpenPayload {
    module: String,
    dropped_files: Vec<String>,
}

impl Default for SpotlightOpenPayload {
    fn default() -> Self {
        Self {
            module: "launcher".into(),
            dropped_files: Vec::new(),
        }
    }
}

static ISLAND_EDGE: AtomicU8 = AtomicU8::new(0); // 0 top, 1 bottom, 2 left, 3 right
static FS_ACTIVE: AtomicBool = AtomicBool::new(false);
static DOCK_VISIBLE: AtomicBool = AtomicBool::new(true);
static UNIFIED_BAR_ACTIVE: AtomicBool = AtomicBool::new(true);

fn position_dock_window(window: &WebviewWindow, logical_w: f64) -> Result<(), String> {
    let logical_h = 62.0_f64;
    let monitor = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());
    if let Some(mon) = monitor {
        let scale = mon.scale_factor();
        let taskbar_replaced = is_taskbar_hidden() || DOCK_VISIBLE.load(Ordering::Relaxed);
        let (area_x, area_y, area_w, area_h) = if taskbar_replaced {
            let mp = mon.position();
            let ms = mon.size();
            (mp.x, mp.y, ms.width as i32, ms.height as i32)
        } else {
            let work = mon.work_area();
            (
                work.position.x,
                work.position.y,
                work.size.width as i32,
                work.size.height as i32,
            )
        };
        let max_logical_w = ((area_w as f64 / scale) * 0.88).max(460.0);
        let w_clamped = logical_w.clamp(380.0, max_logical_w);
        let phys_w = (w_clamped * scale).round() as i32;
        let phys_h = (logical_h * scale).round() as i32;
        let margin = (10.0 * scale).round() as i32;
        let x = area_x + (area_w - phys_w) / 2;
        let y = area_y + area_h - phys_h - margin;
        #[cfg(windows)]
        if let Ok(hwnd) = window.hwnd() {
            if set_topmost_rect_no_activate(hwnd.0 as isize, x, y, phys_w, phys_h) {
                return Ok(());
            }
        }
        let _ = window.set_size(Size::Logical(LogicalSize::new(w_clamped, logical_h)));
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
    Ok(())
}

#[tauri::command]
fn set_dock_mode(
    enabled: bool,
    width: Option<f64>,
    unified: Option<bool>,
    app: AppHandle,
) -> Result<(), String> {
    let is_unified = unified.unwrap_or_else(|| UNIFIED_BAR_ACTIVE.load(Ordering::SeqCst));
    UNIFIED_BAR_ACTIVE.store(is_unified, Ordering::SeqCst);
    DOCK_VISIBLE.store(enabled, Ordering::SeqCst);

    if enabled {
        hide_taskbar();
        if is_unified {
            if let Some(dock) = app.get_webview_window("dock") {
                let _ = dock.hide();
            }
        } else if let Some(dock) = app.get_webview_window("dock") {
            let _ = position_dock_window(&dock, width.unwrap_or(720.0));
            let _ = dock.show();
        }
    } else {
        restore_taskbar();
        if let Some(dock) = app.get_webview_window("dock") {
            let _ = dock.hide();
        }
    }
    Ok(())
}

#[tauri::command]
fn resize_dock_window(width: f64, app: AppHandle) -> Result<(), String> {
    if !DOCK_VISIBLE.load(Ordering::Relaxed) || UNIFIED_BAR_ACTIVE.load(Ordering::Relaxed) {
        return Ok(());
    }
    if let Some(dock) = app.get_webview_window("dock") {
        if dock.is_visible().unwrap_or(false) {
            let _ = position_dock_window(&dock, width);
        }
    }
    Ok(())
}

#[tauri::command]
async fn list_dock_windows_cmd() -> Vec<DockWindowItem> {
    tauri::async_runtime::spawn_blocking(list_dock_windows)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn list_pinned_taskbar_apps() -> Vec<PinnedTaskbarApp> {
    tauri::async_runtime::spawn_blocking(scan_pinned_taskbar_apps)
        .await
        .unwrap_or_default()
}

#[tauri::command]
fn focus_dock_window(hwnd: isize) -> Result<(), String> {
    focus_or_toggle_window(hwnd)
}

#[tauri::command]
fn close_dock_window(hwnd: isize) -> Result<(), String> {
    win_close_dock_window(hwnd)
}

#[tauri::command]
fn set_dock_window_minimized(hwnd: isize, minimize: bool) -> Result<(), String> {
    win_set_dock_window_minimized(hwnd, minimize)
}

#[tauri::command]
async fn get_screen_brightness() -> Option<u8> {
    tauri::async_runtime::spawn_blocking(win_get_screen_brightness)
        .await
        .unwrap_or(None)
}

#[tauri::command]
async fn set_screen_brightness(level: u8) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || win_set_screen_brightness(level))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pick_cursor_color(delay_ms: Option<u64>) -> Result<PickedColor, String> {
    tauri::async_runtime::spawn_blocking(move || win_pick_cursor_color(delay_ms))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch_screen_snip() -> Result<(), String> {
    win_launch_screen_snip()
}

#[tauri::command]
fn set_island_geometry(mode: String, edge: String, app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        position_island_window(&win, &mode, &edge)?;
        if mode == "compact" || mode == "unified-compact" || mode == "unified-hidden" {
            trim_process_working_set();
        }
    }
    Ok(())
}

fn island_dims(mode: &str, _edge: &str) -> (f64, f64) {
    match mode {
        "expanded" => (460.0, 265.0),
        "unified-expanded" => (960.0, 275.0),
        "unified-compact" | "unified-hidden" => (960.0, 62.0),
        _ => (220.0, 36.0),
    }
}

fn position_island_window(window: &WebviewWindow, mode: &str, edge: &str) -> Result<(), String> {
    let is_unified_mode =
        mode == "unified-compact" || mode == "unified-expanded" || mode == "unified-hidden";
    let edge_id = if edge == "bottom" { 1 } else { 0 };
    ISLAND_EDGE.store(if is_unified_mode { 1 } else { edge_id }, Ordering::SeqCst);

    let monitor = if is_unified_mode {
        window
            .primary_monitor()
            .ok()
            .flatten()
            .or_else(|| window.current_monitor().ok().flatten())
    } else {
        window
            .current_monitor()
            .map_err(|e| e.to_string())?
            .or_else(|| window.primary_monitor().ok().flatten())
    };

    if let Some(mon) = monitor {
        let scale = mon.scale_factor();
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let work = mon.work_area();

        let (logical_w, logical_h) = if is_unified_mode {
            let max_bar_w = ((mon_size.width as f64 / scale) * 0.88).clamp(620.0, 1480.0);
            if mode == "unified-expanded" {
                (max_bar_w, 275.0)
            } else {
                (max_bar_w, 62.0)
            }
        } else {
            island_dims(mode, edge)
        };

        let phys_w = (logical_w * scale).round() as i32;
        let phys_h = (logical_h * scale).round() as i32;
        let mw = mon_size.width as i32;
        let cx = mon_pos.x + (mw - phys_w) / 2;
        let work_cx = work.position.x + (work.size.width as i32 - phys_w) / 2;
        let (x, y) = if is_unified_mode {
            let margin = (10.0 * scale).round() as i32;
            (cx, mon_pos.y + mon_size.height as i32 - phys_h - margin)
        } else if edge_id == 1 {
            let dock_active =
                DOCK_VISIBLE.load(Ordering::Relaxed) && !UNIFIED_BAR_ACTIVE.load(Ordering::Relaxed);
            let dock_reserve = if dock_active {
                (82.0 * scale).round() as i32
            } else {
                0
            };
            let bottom_y = if dock_active || is_taskbar_hidden() {
                mon_pos.y + mon_size.height as i32
            } else {
                work.position.y + work.size.height as i32
            };
            (work_cx, bottom_y - phys_h - dock_reserve)
        } else {
            (cx, mon_pos.y)
        };

        #[cfg(windows)]
        if let Ok(hwnd) = window.hwnd() {
            if set_topmost_rect_no_activate(hwnd.0 as isize, x, y, phys_w, phys_h) {
                return Ok(());
            }
        }

        window
            .set_size(Size::Logical(LogicalSize::new(logical_w, logical_h)))
            .map_err(|e| e.to_string())?;
        window
            .set_position(PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    } else {
        let (logical_w, logical_h) = island_dims(mode, edge);
        window
            .set_size(Size::Logical(LogicalSize::new(logical_w, logical_h)))
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
async fn seek_media_position(seconds: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || seek_media(seconds))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_media_thumbnail(cache: State<'_, SharedIslandCache>) -> Option<String> {
    cache.read().ok().and_then(|g| g.thumbnail.clone())
}

#[tauri::command]
async fn get_system_volume_level() -> Result<f32, String> {
    tauri::async_runtime::spawn_blocking(get_system_volume)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_system_volume_level(level: f32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_system_volume(level))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn toggle_system_mute_cmd() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(toggle_system_mute)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn sync_windows_taskbar_theme(light: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_windows_taskbar_light_theme(light))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_bluetooth_batteries() -> Vec<BluetoothBattery> {
    tauri::async_runtime::spawn_blocking(read_bluetooth_batteries)
        .await
        .unwrap_or_default()
}

#[tauri::command]
fn get_spotlight_payload(state: State<'_, AppRuntimeState>) -> SpotlightOpenPayload {
    state
        .spotlight_payload
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn open_spotlight_module(
    module: String,
    dropped_files: Option<Vec<String>>,
    state: State<'_, AppRuntimeState>,
    app: AppHandle,
) -> Result<(), String> {
    let payload = SpotlightOpenPayload {
        module: module.clone(),
        dropped_files: dropped_files.unwrap_or_default(),
    };
    if let Ok(mut guard) = state.spotlight_payload.lock() {
        *guard = payload.clone();
    }

    if let Some(win) = app.get_webview_window("spotlight") {
        let (w, h) = if module == "launcher" {
            (680.0_f64, 460.0_f64)
        } else if module == "restore" || module == "ergo_break" {
            (500.0_f64, 300.0_f64)
        } else {
            (880.0_f64, 600.0_f64)
        };
        let _ = win.set_size(Size::Logical(LogicalSize::new(w, h)));
        let _ = win.center();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to("spotlight", "aether://open-spotlight", payload);
    }
    Ok(())
}

#[tauri::command]
fn close_spotlight(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("spotlight") {
        let _ = win.hide();
    }
    Ok(())
}

#[tauri::command]
fn sync_shell_event(event_name: String, payload: serde_json::Value, app: AppHandle) {
    let _ = app.emit(&event_name, payload);
}

#[tauri::command]
async fn purge_ram(monitor: State<'_, Arc<MonitorState>>) -> Result<RamPurgeReport, String> {
    let mon = monitor.inner().clone();
    tauri::async_runtime::spawn_blocking(move || purge_ram_memory(&mon))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_island_live(cache: State<'_, SharedIslandCache>) -> IslandLiveState {
    if let Ok(guard) = cache.read() {
        if let Some(ref live) = guard.live {
            return live.clone();
        }
    }
    IslandLiveState {
        media: empty_media(),
        power: PowerBatteryInfo {
            has_battery: false,
            battery_percent: 100,
            is_charging: true,
            device_label: "Windows 11".into(),
        },
    }
}

#[tauri::command]
async fn control_media(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || send_media_control(&action))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_shell_status(state: State<'_, AppRuntimeState>) -> ShellIntegrationStatus {
    ShellIntegrationStatus {
        taskbar_hidden: is_taskbar_hidden(),
        fast_boot_enabled: is_fast_boot_enabled(),
        launched_fast_boot: state.launched_fast_boot,
        fullscreen_or_game_detected: FS_ACTIVE.load(Ordering::Relaxed),
    }
}

#[tauri::command]
fn set_auto_hide_fullscreen(enabled: bool, state: State<'_, AppRuntimeState>, app: AppHandle) {
    state.auto_hide_fullscreen.store(enabled, Ordering::SeqCst);
    if !enabled {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.show();
        }
    }
}

#[tauri::command]
fn toggle_taskbar_hidden(hide: bool) -> bool {
    if hide {
        hide_taskbar()
    } else {
        restore_taskbar()
    }
}

#[tauri::command]
fn set_fast_boot_mode(enabled: bool) -> Result<bool, String> {
    set_fast_boot(enabled)
}

#[tauri::command]
fn set_profile_power_mode(profile: String, state: State<'_, AppRuntimeState>, app: AppHandle) {
    let is_light = profile == "game" || profile == "focus";
    state.low_power_override.store(is_light, Ordering::SeqCst);
    let _ = app.emit("aether://profile-changed", profile);
}

#[tauri::command]
fn restore_windows_shell(app: AppHandle) -> Result<(), String> {
    DOCK_VISIBLE.store(false, Ordering::SeqCst);
    if let Some(dock) = app.get_webview_window("dock") {
        let _ = dock.hide();
    }
    restore_taskbar();
    let _ = set_fast_boot(false);
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn get_system_snapshot(
    full_processes: Option<bool>,
    monitor: State<'_, Arc<MonitorState>>,
    runtime: State<'_, AppRuntimeState>,
) -> Result<SystemSnapshot, String> {
    let mon = monitor.inner().clone();
    let light = if full_processes.unwrap_or(false) {
        false
    } else {
        runtime.low_power_override.load(Ordering::Relaxed) || FS_ACTIVE.load(Ordering::Relaxed)
    };
    tauri::async_runtime::spawn_blocking(move || capture_system_snapshot(&mon, light))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn search_launcher(query: String) -> Vec<LauncherResult> {
    query_launcher(&query)
}

#[tauri::command]
async fn run_launcher_shell_command(cmd: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let out = {
            use std::os::windows::process::CommandExt;
            Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", &cmd])
                .creation_flags(0x0800_0000)
                .output()
                .map_err(|e| format!("Error al ejecutar: {e}"))?
        };

        #[cfg(not(windows))]
        let out = Command::new("sh")
            .args(["-c", &cmd])
            .output()
            .map_err(|e| format!("Error al ejecutar: {e}"))?;

        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if out.status.success() {
            Ok(if stdout.is_empty() {
                "Comando ejecutado correctamente.".into()
            } else {
                stdout
            })
        } else {
            Err(if stderr.is_empty() { stdout } else { stderr })
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn launch_app_target(target: String) -> Result<String, String> {
    launch_system_target(&target)
}

#[tauri::command]
async fn get_clipboard_history(
    store: State<'_, Arc<ClipboardStore>>,
) -> Result<Vec<ClipboardEntry>, String> {
    let cb = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = cb.poll_system_clipboard();
        cb.list()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_clipboard_pin(id: String, store: State<'_, Arc<ClipboardStore>>) -> Vec<ClipboardEntry> {
    store.toggle_pin(&id)
}

#[tauri::command]
fn delete_clipboard_item(id: String, store: State<'_, Arc<ClipboardStore>>) -> Vec<ClipboardEntry> {
    store.delete_entry(&id)
}

#[tauri::command]
fn clear_clipboard_unpinned(store: State<'_, Arc<ClipboardStore>>) -> Vec<ClipboardEntry> {
    store.clear_unpinned()
}

#[tauri::command]
async fn copy_plain_text(
    text: String,
    store: State<'_, Arc<ClipboardStore>>,
) -> Result<(), String> {
    let cb = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        copy_plain_text_to_system(&text)?;
        let _ = cb.record_text(text);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_converter_capabilities() -> Result<ConverterCapabilities, String> {
    tauri::async_runtime::spawn_blocking(check_capabilities)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn convert_offline_file(
    input_path: String,
    target_format: String,
) -> Result<ConversionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        convert_file_offline(&input_path, &target_format)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn preview_rename_batch(paths: Vec<String>, rule: BatchRenameRule) -> Vec<RenamePreviewItem> {
    preview_batch_rename(&paths, &rule)
}

#[tauri::command]
async fn execute_rename_batch(items: Vec<RenamePreviewItem>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || apply_batch_rename(&items))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn preview_downloads(custom_dir: Option<String>) -> Result<OrganizePlan, String> {
    tauri::async_runtime::spawn_blocking(move || preview_downloads_organize(custom_dir.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn execute_downloads_organize(
    plan: OrganizePlan,
    runtime: State<'_, AppRuntimeState>,
) -> Result<usize, String> {
    let moved = tauri::async_runtime::spawn_blocking(move || apply_downloads_organize(&plan))
        .await
        .map_err(|e| e.to_string())??;
    let count = moved.len();
    if let Ok(mut guard) = runtime.last_organize_moves.lock() {
        *guard = moved;
    }
    Ok(count)
}

#[tauri::command]
fn undo_downloads_organize(runtime: State<'_, AppRuntimeState>) -> Result<usize, String> {
    let moves = {
        let mut guard = runtime
            .last_organize_moves
            .lock()
            .map_err(|_| "Error interno de estado".to_string())?;
        std::mem::take(&mut *guard)
    };
    let mut restored = 0usize;
    for (orig, current) in moves {
        if std::path::Path::new(&current).exists() && fs::rename(&current, &orig).is_ok() {
            restored += 1;
        }
    }
    Ok(restored)
}

#[tauri::command]
async fn analyze_disk(dir_path: Option<String>) -> Result<DiskAnalysis, String> {
    tauri::async_runtime::spawn_blocking(move || analyze_disk_space(dir_path.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_open_windows() -> Result<Vec<WindowGeometry>, String> {
    tauri::async_runtime::spawn_blocking(capture_windows)
        .await
        .map_err(|e| e.to_string())
}

fn read_saved_layouts(path: &std::path::Path) -> Vec<WindowLayoutSnapshot> {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<Vec<WindowLayoutSnapshot>>(&raw) {
            return parsed;
        }
    }
    Vec::new()
}

#[tauri::command]
fn list_saved_layouts(runtime: State<'_, AppRuntimeState>) -> Vec<WindowLayoutSnapshot> {
    read_saved_layouts(&runtime.layouts_file)
}

#[tauri::command]
fn save_window_layout(
    name: String,
    runtime: State<'_, AppRuntimeState>,
) -> Result<Vec<WindowLayoutSnapshot>, String> {
    let windows = capture_windows();
    let mut list = read_saved_layouts(&runtime.layouts_file);
    let snap = WindowLayoutSnapshot {
        id: format!("layout-{}", chrono::Local::now().timestamp_millis()),
        name: if name.trim().is_empty() {
            "Espacio de trabajo".into()
        } else {
            name.trim().into()
        },
        created_at: chrono::Local::now().format("%d/%m %H:%M").to_string(),
        windows,
    };
    list.insert(0, snap);
    if let Some(parent) = runtime.layouts_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let json =
        serde_json::to_string_pretty(&list).map_err(|e| format!("Error serializando: {e}"))?;
    fs::write(&runtime.layouts_file, json)
        .map_err(|e| format!("No se pudo guardar layout: {e}"))?;
    Ok(list)
}

#[tauri::command]
fn apply_window_layout(
    layout_id: String,
    runtime: State<'_, AppRuntimeState>,
) -> Result<usize, String> {
    let list = read_saved_layouts(&runtime.layouts_file);
    let target = list
        .into_iter()
        .find(|l| l.id == layout_id)
        .ok_or_else(|| "Layout no encontrado".to_string())?;
    Ok(restore_windows(&target.windows))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        restore_taskbar_if_hidden();
        default_hook(info);
    }));

    let launched_fast_boot = std::env::args().any(|a| a == "--fast-boot");
    let data_dir = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("AetherShell");
    let layouts_file = data_dir.join("window_layouts.json");

    let clipboard_store = Arc::new(ClipboardStore::default());
    let monitor_state = Arc::new(MonitorState::default());
    let island_cache = new_island_cache();
    let low_power_flag = Arc::new(AtomicBool::new(false));
    let auto_hide_flag = Arc::new(AtomicBool::new(true));

    // Spawn dedicated MTA worker for SMTC media & battery (never blocks UI thread)
    spawn_island_background_worker(island_cache.clone(), low_power_flag.clone());

    let low_power_for_runtime = low_power_flag.clone();
    let auto_hide_for_runtime = auto_hide_flag.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        let payload = SpotlightOpenPayload {
                            module: "launcher".into(),
                            dropped_files: Vec::new(),
                        };
                        if let Some(st) = app.try_state::<AppRuntimeState>() {
                            if let Ok(mut guard) = st.spotlight_payload.lock() {
                                *guard = payload.clone();
                            }
                        }
                        if let Some(win) = app.get_webview_window("spotlight") {
                            let is_vis = win.is_visible().unwrap_or(false);
                            if is_vis {
                                let _ = win.hide();
                            } else {
                                let _ = win.set_size(Size::Logical(LogicalSize::new(680.0, 460.0)));
                                let _ = win.center();
                                let _ = win.show();
                                let _ = win.set_focus();
                                let _ = app.emit_to("spotlight", "aether://open-spotlight", payload);
                            }
                        }
                    }
                })
                .build(),
        )
        .manage(AppRuntimeState {
            launched_fast_boot,
            low_power_override: low_power_for_runtime,
            auto_hide_fullscreen: auto_hide_for_runtime,
            last_organize_moves: Mutex::new(Vec::new()),
            spotlight_payload: Mutex::new(SpotlightOpenPayload::default()),
            layouts_file,
        })
        .manage(clipboard_store.clone())
        .manage(monitor_state)
        .manage(island_cache)
        .setup(move |app| {
            if DOCK_VISIBLE.load(Ordering::SeqCst) {
                hide_taskbar();
            }
            if let Some(win) = app.get_webview_window("main") {
                let init_mode = if UNIFIED_BAR_ACTIVE.load(Ordering::SeqCst) {
                    "unified-compact"
                } else {
                    "compact"
                };
                let _ = position_island_window(&win, init_mode, "top");
            }
            if let Some(dock) = app.get_webview_window("dock") {
                if UNIFIED_BAR_ACTIVE.load(Ordering::SeqCst) {
                    let _ = dock.hide();
                } else {
                    let _ = position_dock_window(&dock, 720.0);
                }
            }

            let _ = app.global_shortcut().register("Alt+Space");

            let handle = app.handle().clone();
            let cb_ref = clipboard_store.clone();
            let auto_hide_worker = auto_hide_flag.clone();
            let low_power_worker = low_power_flag.clone();

            std::thread::spawn(move || {
                let mut was_fs = false;
                loop {
                    let fs_now = detect_fullscreen_or_game();
                    if fs_now != was_fs {
                        was_fs = fs_now;
                        FS_ACTIVE.store(fs_now, Ordering::SeqCst);
                        low_power_worker.store(fs_now, Ordering::Relaxed);
                        if auto_hide_worker.load(Ordering::Relaxed) {
                            if let Some(w) = handle.get_webview_window("main") {
                                if fs_now {
                                    let _ = w.hide();
                                } else {
                                    let _ = w.show();
                                }
                            }
                        }
                        let _ = handle.emit("aether://power-mode", fs_now);
                    }

                    if !fs_now {
                        if let Some(entry) = cb_ref.poll_system_clipboard() {
                            let _ = handle.emit("aether://clipboard-updated", entry);
                        }
                    }

                    let sleep_ms = if fs_now { 2200 } else { 950 };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            });

            // Edge-peek while true fullscreen game/video is active
            let peek_handle = app.handle().clone();
            let auto_hide_peek = auto_hide_flag.clone();
            std::thread::spawn(move || {
                let mut peeking = false;
                let mut last_inside = std::time::Instant::now();
                loop {
                    if !FS_ACTIVE.load(Ordering::Relaxed) || !auto_hide_peek.load(Ordering::Relaxed)
                    {
                        peeking = false;
                        std::thread::sleep(Duration::from_millis(1000));
                        continue;
                    }
                    std::thread::sleep(Duration::from_millis(220));
                    let Some((cx, cy)) = win_shell::cursor_position() else {
                        continue;
                    };
                    let Some(win) = peek_handle.get_webview_window("main") else {
                        continue;
                    };
                    let Some(mon) = win.primary_monitor().ok().flatten() else {
                        continue;
                    };
                    let mp = mon.position();
                    let ms = mon.size();
                    let (mx, my) = (mp.x, mp.y);
                    let (mw, mh) = (ms.width as i32, ms.height as i32);
                    let band = 3;
                    let at_edge = if ISLAND_EDGE.load(Ordering::Relaxed) == 1 {
                        cy >= my + mh - band && (cx - (mx + mw / 2)).abs() < 340
                    } else {
                        cy <= my + band && (cx - (mx + mw / 2)).abs() < 340
                    };
                    if !peeking {
                        if at_edge {
                            let _ = win.show();
                            peeking = true;
                            last_inside = std::time::Instant::now();
                        }
                    } else {
                        let inside = match (win.outer_position(), win.outer_size()) {
                            (Ok(p), Ok(s)) => {
                                cx >= p.x - 24
                                    && cx <= p.x + s.width as i32 + 24
                                    && cy >= p.y - 24
                                    && cy <= p.y + s.height as i32 + 24
                            }
                            _ => false,
                        };
                        if inside || at_edge {
                            last_inside = std::time::Instant::now();
                        } else if last_inside.elapsed() > Duration::from_millis(1600) {
                            let _ = win.hide();
                            peeking = false;
                        }
                    }
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_dock_mode,
            resize_dock_window,
            list_dock_windows_cmd,
            list_pinned_taskbar_apps,
            focus_dock_window,
            close_dock_window,
            set_dock_window_minimized,
            get_screen_brightness,
            set_screen_brightness,
            pick_cursor_color,
            launch_screen_snip,
            seek_media_position,
            get_media_thumbnail,
            get_system_volume_level,
            set_system_volume_level,
            toggle_system_mute_cmd,
            sync_windows_taskbar_theme,
            get_bluetooth_batteries,
            get_spotlight_payload,
            set_island_geometry,
            open_spotlight_module,
            close_spotlight,
            sync_shell_event,
            purge_ram,
            get_island_live,
            control_media,
            get_shell_status,
            set_auto_hide_fullscreen,
            toggle_taskbar_hidden,
            set_fast_boot_mode,
            set_profile_power_mode,
            restore_windows_shell,
            get_system_snapshot,
            search_launcher,
            run_launcher_shell_command,
            launch_app_target,
            get_clipboard_history,
            toggle_clipboard_pin,
            delete_clipboard_item,
            clear_clipboard_unpinned,
            copy_plain_text,
            get_converter_capabilities,
            convert_offline_file,
            preview_rename_batch,
            execute_rename_batch,
            preview_downloads,
            execute_downloads_organize,
            undo_downloads_organize,
            analyze_disk,
            list_open_windows,
            list_saved_layouts,
            save_window_layout,
            apply_window_layout,
        ])
        .build(tauri::generate_context!())
        .expect("error al construir AetherShell");

    app.run(|_app_handle, event| {
        if let RunEvent::Exit = event {
            restore_taskbar_if_hidden();
        }
    });
}
