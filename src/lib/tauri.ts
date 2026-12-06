import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  BatchRenameRule,
  BluetoothBattery,
  ClipboardEntry,
  ConversionResult,
  ConverterCapabilities,
  DiskAnalysis,
  DockWindowItem,
  IslandLiveState,
  IslandEdge,
  IslandMode,
  LauncherResult,
  OrganizePlan,
  RamPurgeReport,
  RenamePreviewItem,
  ShellIntegrationStatus,
  SystemSnapshot,
  WindowGeometry,
  WindowLayoutSnapshot,
} from "../types";

export const getWindowRole = (): "main" | "dock" | "spotlight" => {
  if (typeof window === "undefined") return "main";
  const w = new URLSearchParams(window.location.search).get("window");
  if (w === "spotlight") return "spotlight";
  if (w === "dock") return "dock";
  return "main";
};

export const isTauriEnv = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function safeInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (!isTauriEnv()) {
    throw new Error(`Tauri IPC no disponible en vista web (${cmd})`);
  }
  return invoke<T>(cmd, args);
}

export async function safeListen<T>(
  event: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (!isTauriEnv()) {
    return () => {};
  }
  return listen<T>(event, (e) => handler(e.payload));
}

export async function pickFiles(multiple = true): Promise<string[]> {
  if (!isTauriEnv()) return [];
  const selected = await open({ multiple, directory: false });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function pickDirectory(): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const selected = await open({ multiple: false, directory: true });
  return typeof selected === "string" ? selected : null;
}

export const api = {
  setDockMode: (enabled: boolean, width?: number, unified?: boolean) =>
    safeInvoke<void>("set_dock_mode", { enabled, width, unified }),
  resizeDockWindow: (width: number) =>
    safeInvoke<void>("resize_dock_window", { width }),
  listDockWindows: () => safeInvoke<DockWindowItem[]>("list_dock_windows_cmd"),
  focusDockWindow: (hwnd: number) => safeInvoke<void>("focus_dock_window", { hwnd }),
  setIslandGeometry: (mode: IslandMode, edge: IslandEdge) =>
    safeInvoke<void>("set_island_geometry", { mode, edge }),
  getSpotlightPayload: () =>
    safeInvoke<{ module: string; dropped_files: string[] }>("get_spotlight_payload"),
  setAutoHideFullscreen: (enabled: boolean) =>
    safeInvoke<void>("set_auto_hide_fullscreen", { enabled }),
  seekMedia: (seconds: number) =>
    safeInvoke<void>("seek_media_position", { seconds }),
  getMediaThumbnail: () => safeInvoke<string | null>("get_media_thumbnail"),
  getSystemVolume: () => safeInvoke<number>("get_system_volume_level"),
  setSystemVolume: (level: number) =>
    safeInvoke<void>("set_system_volume_level", { level }),
  toggleSystemMute: () => safeInvoke<boolean>("toggle_system_mute_cmd"),
  syncWindowsTaskbarTheme: (light: boolean) =>
    safeInvoke<void>("sync_windows_taskbar_theme", { light }),
  getBluetoothBatteries: () =>
    safeInvoke<BluetoothBattery[]>("get_bluetooth_batteries"),
  openSpotlightModule: (module: string, droppedFiles?: string[]) =>
    safeInvoke<void>("open_spotlight_module", { module, droppedFiles }),
  closeSpotlight: () => safeInvoke<void>("close_spotlight"),
  syncShellEvent: (eventName: string, payload: unknown) =>
    safeInvoke<void>("sync_shell_event", { eventName, payload }),
  purgeRam: () => safeInvoke<RamPurgeReport>("purge_ram"),
  getIslandLive: () => safeInvoke<IslandLiveState>("get_island_live"),
  controlMedia: (action: "play_pause" | "next" | "prev") =>
    safeInvoke<void>("control_media", { action }),
  getShellStatus: () => safeInvoke<ShellIntegrationStatus>("get_shell_status"),
  toggleTaskbarHidden: (hide: boolean) =>
    safeInvoke<boolean>("toggle_taskbar_hidden", { hide }),
  setFastBootMode: (enabled: boolean) =>
    safeInvoke<boolean>("set_fast_boot_mode", { enabled }),
  setProfilePowerMode: (profile: string) =>
    safeInvoke<void>("set_profile_power_mode", { profile }),
  restoreWindowsShell: () => safeInvoke<void>("restore_windows_shell"),
  getSystemSnapshot: (fullProcesses = false) =>
    safeInvoke<SystemSnapshot>("get_system_snapshot", { fullProcesses }),
  searchLauncher: (query: string) =>
    safeInvoke<LauncherResult[]>("search_launcher", { query }),
  runLauncherCommand: (cmd: string) =>
    safeInvoke<string>("run_launcher_shell_command", { cmd }),
  launchAppTarget: (target: string) =>
    safeInvoke<string>("launch_app_target", { target }),
  getClipboardHistory: () =>
    safeInvoke<ClipboardEntry[]>("get_clipboard_history"),
  toggleClipboardPin: (id: string) =>
    safeInvoke<ClipboardEntry[]>("toggle_clipboard_pin", { id }),
  deleteClipboardItem: (id: string) =>
    safeInvoke<ClipboardEntry[]>("delete_clipboard_item", { id }),
  clearClipboardUnpinned: () =>
    safeInvoke<ClipboardEntry[]>("clear_clipboard_unpinned"),
  copyPlainText: (text: string) =>
    safeInvoke<void>("copy_plain_text", { text }),
  getConverterCapabilities: () =>
    safeInvoke<ConverterCapabilities>("get_converter_capabilities"),
  convertOfflineFile: (inputPath: string, targetFormat: string) =>
    safeInvoke<ConversionResult>("convert_offline_file", {
      inputPath,
      targetFormat,
    }),
  previewRenameBatch: (paths: string[], rule: BatchRenameRule) =>
    safeInvoke<RenamePreviewItem[]>("preview_rename_batch", { paths, rule }),
  executeRenameBatch: (items: RenamePreviewItem[]) =>
    safeInvoke<number>("execute_rename_batch", { items }),
  previewDownloads: (customDir?: string) =>
    safeInvoke<OrganizePlan>("preview_downloads", { customDir }),
  executeDownloadsOrganize: (plan: OrganizePlan) =>
    safeInvoke<number>("execute_downloads_organize", { plan }),
  undoDownloadsOrganize: () => safeInvoke<number>("undo_downloads_organize"),
  analyzeDisk: (dirPath?: string) =>
    safeInvoke<DiskAnalysis>("analyze_disk", { dirPath }),
  listOpenWindows: () => safeInvoke<WindowGeometry[]>("list_open_windows"),
  listSavedLayouts: () =>
    safeInvoke<WindowLayoutSnapshot[]>("list_saved_layouts"),
  saveWindowLayout: (name: string) =>
    safeInvoke<WindowLayoutSnapshot[]>("save_window_layout", { name }),
  applyWindowLayout: (layoutId: string) =>
    safeInvoke<number>("apply_window_layout", { layoutId }),
};

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024))
  );
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}
