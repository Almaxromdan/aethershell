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
use island_info::{get_island_live_state, send_media_control, IslandLiveState};
use launcher::{query_launcher, LauncherResult};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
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
    capture_windows, detect_fullscreen_or_game, hide_taskbar, is_fast_boot_enabled,
    is_taskbar_hidden, launch_system_target, restore_taskbar, restore_taskbar_if_hidden,
    restore_windows, set_fast_boot, ShellIntegrationStatus, WindowGeometry, WindowLayoutSnapshot,
};

struct AppRuntimeState {
    launched_fast_boot: bool,
    low_power_override: AtomicBool,
    last_organize_moves: Mutex<Vec<(String, String)>>,
    layouts_file: PathBuf,
}

#[derive(Clone, serde::Serialize)]
struct SpotlightOpenPayload {
    module: String,
    dropped_files: Vec<String>,
}

#[tauri::command]
fn set_island_geometry(mode: String, app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        position_island_window(&win, &mode)?;
    }
    Ok(())
}

fn position_island_window(window: &WebviewWindow, mode: &str) -> Result<(), String> {
    let (logical_w, logical_h, top_offset_logical) = match mode {
        "expanded" => (560.0_f64, 248.0_f64, 0.0_f64),
        _ => (320.0_f64, 40.0_f64, 0.0_f64),
    };

    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten());

    window
        .set_size(Size::Logical(LogicalSize::new(logical_w, logical_h)))
        .map_err(|e| e.to_string())?;

    if let Some(mon) = monitor {
        let scale = mon.scale_factor();
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let phys_w = (logical_w * scale).round() as i32;
        let x = mon_pos.x + ((mon_size.width as i32 - phys_w) / 2);
        let y = mon_pos.y + (top_offset_logical * scale).round() as i32;
        window
            .set_position(PhysicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
fn open_spotlight_module(
    module: String,
    dropped_files: Option<Vec<String>>,
    app: AppHandle,
) -> Result<(), String> {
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
        let _ = app.emit_to(
            "spotlight",
            "aether://open-spotlight",
            SpotlightOpenPayload {
                module,
                dropped_files: dropped_files.unwrap_or_default(),
            },
        );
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
fn purge_ram(monitor: State<'_, MonitorState>) -> RamPurgeReport {
    purge_ram_memory(&monitor)
}

#[tauri::command]
fn get_island_live() -> IslandLiveState {
    get_island_live_state()
}

#[tauri::command]
fn control_media(action: String) -> Result<(), String> {
    send_media_control(&action)
}

#[tauri::command]
fn get_shell_status(state: State<'_, AppRuntimeState>) -> ShellIntegrationStatus {
    ShellIntegrationStatus {
        taskbar_hidden: is_taskbar_hidden(),
        fast_boot_enabled: is_fast_boot_enabled(),
        launched_fast_boot: state.launched_fast_boot,
        fullscreen_or_game_detected: detect_fullscreen_or_game(),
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
fn set_profile_power_mode(profile: String, state: State<'_, AppRuntimeState>) {
    let is_light = profile == "game" || profile == "focus";
    state.low_power_override.store(is_light, Ordering::SeqCst);
}

#[tauri::command]
fn restore_windows_shell(app: AppHandle) -> Result<(), String> {
    restore_taskbar();
    let _ = set_fast_boot(false);
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn get_system_snapshot(
    monitor: State<'_, MonitorState>,
    runtime: State<'_, AppRuntimeState>,
) -> SystemSnapshot {
    let light = runtime.low_power_override.load(Ordering::SeqCst) || detect_fullscreen_or_game();
    capture_system_snapshot(&monitor, light)
}

#[tauri::command]
fn search_launcher(query: String) -> Vec<LauncherResult> {
    query_launcher(&query)
}

#[tauri::command]
fn run_launcher_shell_command(cmd: String) -> Result<String, String> {
    #[cfg(windows)]
    let out = Command::new("powershell")
        .args(["-NoProfile", "-Command", &cmd])
        .output()
        .map_err(|e| format!("Error al ejecutar: {e}"))?;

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
}

#[tauri::command]
fn launch_app_target(target: String) -> Result<String, String> {
    launch_system_target(&target)
}

#[tauri::command]
fn get_clipboard_history(store: State<'_, Arc<ClipboardStore>>) -> Vec<ClipboardEntry> {
    let _ = store.poll_system_clipboard();
    store.list()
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
fn copy_plain_text(text: String, store: State<'_, Arc<ClipboardStore>>) -> Result<(), String> {
    copy_plain_text_to_system(&text)?;
    let _ = store.record_text(text);
    Ok(())
}

#[tauri::command]
fn get_converter_capabilities() -> ConverterCapabilities {
    check_capabilities()
}

#[tauri::command]
fn convert_offline_file(
    input_path: String,
    target_format: String,
) -> Result<ConversionResult, String> {
    convert_file_offline(&input_path, &target_format)
}

#[tauri::command]
fn preview_rename_batch(
    paths: Vec<String>,
    rule: BatchRenameRule,
) -> Vec<RenamePreviewItem> {
    preview_batch_rename(&paths, &rule)
}

#[tauri::command]
fn execute_rename_batch(items: Vec<RenamePreviewItem>) -> Result<usize, String> {
    apply_batch_rename(&items)
}

#[tauri::command]
fn preview_downloads(custom_dir: Option<String>) -> Result<OrganizePlan, String> {
    preview_downloads_organize(custom_dir.as_deref())
}

#[tauri::command]
fn execute_downloads_organize(
    plan: OrganizePlan,
    runtime: State<'_, AppRuntimeState>,
) -> Result<usize, String> {
    let moved = apply_downloads_organize(&plan)?;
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
fn analyze_disk(dir_path: Option<String>) -> Result<DiskAnalysis, String> {
    analyze_disk_space(dir_path.as_deref())
}

#[tauri::command]
fn list_open_windows() -> Vec<WindowGeometry> {
    capture_windows()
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
    // Safety net: always restore Windows 11 taskbar on unexpected panic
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
    let monitor_state = MonitorState::default();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        if let Some(win) = app.get_webview_window("spotlight") {
                            let is_vis = win.is_visible().unwrap_or(false);
                            if is_vis {
                                let _ = win.hide();
                            } else {
                                let _ = win.set_size(Size::Logical(LogicalSize::new(680.0, 460.0)));
                                let _ = win.center();
                                let _ = win.show();
                                let _ = win.set_focus();
                                let _ = app.emit_to(
                                    "spotlight",
                                    "aether://open-spotlight",
                                    SpotlightOpenPayload {
                                        module: "launcher".into(),
                                        dropped_files: Vec::new(),
                                    },
                                );
                            }
                        }
                    }
                })
                .build(),
        )
        .manage(AppRuntimeState {
            launched_fast_boot,
            low_power_override: AtomicBool::new(false),
            last_organize_moves: Mutex::new(Vec::new()),
            layouts_file,
        })
        .manage(clipboard_store.clone())
        .manage(monitor_state)
        .setup(move |app| {
            // Position floating Dynamic Island at top-center of primary monitor
            if let Some(win) = app.get_webview_window("main") {
                let _ = position_island_window(&win, "compact");
            }

            // Safely hide native Windows 11 taskbar (reversible)
            hide_taskbar();

            // Register global Alt+Space shortcut
            let _ = app.global_shortcut().register("Alt+Space");

            // Lightweight background loop for fullscreen/game detection & clipboard sequence polling
            let handle = app.handle().clone();
            let cb_ref = clipboard_store.clone();
            std::thread::spawn(move || {
                let mut was_paused = false;
                loop {
                    let fullscreen_busy = detect_fullscreen_or_game();
                    if fullscreen_busy != was_paused {
                        was_paused = fullscreen_busy;
                        let _ = handle.emit("aether://power-mode", fullscreen_busy);
                    }

                    if !fullscreen_busy {
                        if let Some(entry) = cb_ref.poll_system_clipboard() {
                            let _ = handle.emit("aether://clipboard-updated", entry);
                        }
                    }

                    // Sleep longer when paused/fullscreen to save CPU and keep PC cool
                    let sleep_ms = if fullscreen_busy { 2500 } else { 900 };
                    std::thread::sleep(Duration::from_millis(sleep_ms));
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_island_geometry,
            open_spotlight_module,
            close_spotlight,
            sync_shell_event,
            purge_ram,
            get_island_live,
            control_media,
            get_shell_status,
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
