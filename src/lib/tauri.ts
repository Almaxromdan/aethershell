import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AccentColorId,
  BatchRenameRule,
  BluetoothBattery,
  ClipboardEntry,
  ConversionResult,
  ConverterCapabilities,
  DiskAnalysis,
  DockWindowItem,
  FontFamilyId,
  IslandLiveState,
  IslandEdge,
  IslandMode,
  LauncherResult,
  OrganizePlan,
  PickedColor,
  PinnedTaskbarApp,
  RamPurgeReport,
  RenamePreviewItem,
  ShellIntegrationStatus,
  SystemSnapshot,
  ThemeMode,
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
  listPinnedTaskbarApps: () => safeInvoke<PinnedTaskbarApp[]>("list_pinned_taskbar_apps"),
  focusDockWindow: (hwnd: number) => safeInvoke<void>("focus_dock_window", { hwnd }),
  closeDockWindow: (hwnd: number) => safeInvoke<void>("close_dock_window", { hwnd }),
  setDockWindowMinimized: (hwnd: number, minimize: boolean) =>
    safeInvoke<void>("set_dock_window_minimized", { hwnd, minimize }),
  getScreenBrightness: () => safeInvoke<number | null>("get_screen_brightness"),
  setScreenBrightness: (level: number) =>
    safeInvoke<void>("set_screen_brightness", { level }),
  pickCursorColor: (delayMs?: number) =>
    safeInvoke<PickedColor>("pick_cursor_color", { delayMs }),
  launchScreenSnip: () => safeInvoke<void>("launch_screen_snip"),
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

export const ACCENT_PRESETS: Array<{
  id: AccentColorId;
  label: string;
  swatch: string;
  dark: string;
  light: string;
  soft: string;
}> = [
  { id: "silver", label: "Plata", swatch: "#e4e4e7", dark: "#e4e4e7", light: "#1c1c1e", soft: "rgba(228, 228, 231, 0.20)" },
  { id: "blue", label: "Azul", swatch: "#3b82f6", dark: "#60a5fa", light: "#2563eb", soft: "rgba(59, 130, 246, 0.22)" },
  { id: "emerald", label: "Esmeralda", swatch: "#10b981", dark: "#34d399", light: "#059669", soft: "rgba(16, 185, 129, 0.22)" },
  { id: "amber", label: "Ámbar", swatch: "#f59e0b", dark: "#fbbf24", light: "#d97706", soft: "rgba(245, 158, 11, 0.22)" },
  { id: "violet", label: "Violeta", swatch: "#8b5cf6", dark: "#a78bfa", light: "#7c3aed", soft: "rgba(139, 92, 246, 0.22)" },
  { id: "rose", label: "Rosa", swatch: "#f43f5e", dark: "#fb7185", light: "#e11d48", soft: "rgba(244, 63, 94, 0.22)" },
];

export const FONT_PRESETS: Array<{ id: FontFamilyId; label: string; css: string }> = [
  { id: "system", label: "Windows 11", css: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif' },
  { id: "inter", label: "Inter", css: '"Inter", "Segoe UI Variable", system-ui, sans-serif' },
  { id: "mono", label: "Monoespacio", css: '"JetBrains Mono", "Cascadia Code", "Consolas", monospace' },
  { id: "rounded", label: "Redondeada", css: '"SF Pro Rounded", "Nunito", "Segoe UI Variable", system-ui, sans-serif' },
];

/** Resolve CSS variable values for accent color and font family. */
export function resolvePersonalizationVars(
  accentColor: string,
  fontFamily: FontFamilyId,
  theme: ThemeMode
): { accent: string; accentSoft: string; fontSans: string } {
  const preset = ACCENT_PRESETS.find((p) => p.id === accentColor);
  let accent = preset ? (theme === "light" ? preset.light : preset.dark) : accentColor;
  let accentSoft = preset ? preset.soft : "rgba(228, 228, 231, 0.20)";

  if (!preset && /^#[0-9a-fA-F]{6}$/.test(accentColor)) {
    const r = parseInt(accentColor.slice(1, 3), 16);
    const g = parseInt(accentColor.slice(3, 5), 16);
    const b = parseInt(accentColor.slice(5, 7), 16);
    accent = accentColor;
    accentSoft = `rgba(${r}, ${g}, ${b}, 0.22)`;
  }

  const font = FONT_PRESETS.find((f) => f.id === fontFamily) ?? FONT_PRESETS[0];
  return { accent, accentSoft, fontSans: font.css };
}

/** Reuse cached data-URL icons by process_name so periodic window polls avoid string churn. */
export function cacheWindowIcons(
  list: DockWindowItem[],
  cache: Map<string, string>
): DockWindowItem[] {
  return list.map((w) => {
    const key = w.process_name.toLowerCase();
    if (key) {
      const existing = cache.get(key);
      if (existing) {
        return w.icon_data_url === existing ? w : { ...w, icon_data_url: existing };
      }
      if (w.icon_data_url) {
        if (cache.size > 120) cache.clear();
        cache.set(key, w.icon_data_url);
      }
    }
    return w;
  });
}

/** Match a pinned taskbar shortcut against currently running windows. */
export function matchPinnedWindow(
  app: PinnedTaskbarApp,
  windows: DockWindowItem[]
): DockWindowItem | undefined {
  const exeName = (app.target_path.split(/[/\\]/).pop() ?? "").toLowerCase();
  const appLower = app.name.toLowerCase();
  const matches = windows.filter((w) => {
    const proc = w.process_name.toLowerCase();
    if (exeName && proc === exeName) return true;
    const procStem = proc.replace(/\.exe$/i, "");
    return procStem.length > 1 && appLower.includes(procStem);
  });
  return matches.find((w) => w.is_foreground) ?? matches[0];
}

/** Merge Windows-pinned apps with user-custom pinned apps, excluding unpinned paths. */
export function mergePinnedApps(
  winPinned: PinnedTaskbarApp[],
  customPinned: PinnedTaskbarApp[],
  unpinnedPaths: string[]
): PinnedTaskbarApp[] {
  const blocked = new Set(unpinnedPaths.map((p) => p.toLowerCase()));
  const seen = new Set<string>();
  const out: PinnedTaskbarApp[] = [];
  for (const app of [...winPinned, ...customPinned]) {
    const key = app.target_path.toLowerCase();
    if (!key || blocked.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(app);
  }
  return out;
}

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
