export type ProfileId = "work" | "focus" | "game" | "meeting";

export type ModuleId =
  | "launcher"
  | "clipboard"
  | "monitor"
  | "converter"
  | "files"
  | "ergonomics"
  | "settings";

export type ThemeMode = "dark" | "light";

export type AccentColorId =
  | "silver"
  | "blue"
  | "emerald"
  | "amber"
  | "violet"
  | "rose";

export type FontFamilyId = "system" | "inter" | "mono" | "rounded";

export type BorderStyleId = "pill" | "soft" | "sharp";

export type BarScaleId = "compact" | "normal" | "large";

export type AnimSpeedId = "smooth" | "fast" | "reduced";

export interface BarItemsConfig {
  quickApps: boolean;
  runningApps: boolean;
  battery: boolean;
  volume: boolean;
  weather: boolean;
  clock: boolean;
}

export interface AppSettings {
  theme: ThemeMode;
  edge: IslandEdge;
  glassOpacity: number;
  autoPurgeRam: boolean;
  autoHideFullscreen: boolean;
  syncTaskbarTheme: boolean;
  dockEnabled: boolean;
  unifiedBar: boolean;
  autoHideUnifiedBar: boolean;
  doNotDisturb: boolean;
  accentColor: AccentColorId | string;
  fontFamily: FontFamilyId;
  borderStyle: BorderStyleId;
  barScale: BarScaleId;
  clock24h: boolean;
  animSpeed: AnimSpeedId;
  barItems: BarItemsConfig;
  customPinnedApps: PinnedTaskbarApp[];
  unpinnedAppPaths: string[];
  tabOrder: IslandTab[];
  hiddenTabs: IslandTab[];
}

export interface RamPurgeReport {
  before_used_gb: number;
  after_used_gb: number;
  freed_mb: number;
  trimmed_processes: number;
}

export interface ShellIntegrationStatus {
  taskbar_hidden: boolean;
  fast_boot_enabled: boolean;
  launched_fast_boot: boolean;
  fullscreen_or_game_detected: boolean;
}

export interface DiskSummary {
  name: string;
  mount_point: string;
  total_gb: number;
  free_gb: number;
  used_percent: number;
}

export interface ProcessSummary {
  pid: number;
  name: string;
  friendly_name: string;
  cpu_percent: number;
  memory_mb: number;
  impact_label: string;
}

export interface SystemSnapshot {
  cpu_percent: number;
  ram_used_gb: number;
  ram_total_gb: number;
  ram_percent: number;
  health_label: string;
  health_level: "optimal" | "moderate" | "heavy";
  disks: DiskSummary[];
  top_processes: ProcessSummary[];
}

export interface LauncherResult {
  id: string;
  kind: "calc" | "unit" | "action" | "command";
  title: string;
  subtitle: string;
  payload: string;
  copy_value?: string | null;
}

export interface ClipboardEntry {
  id: string;
  content: string;
  preview: string;
  category: "text" | "link" | "color" | "code";
  pinned: boolean;
  timestamp: string;
}

export interface ConverterCapabilities {
  ffmpeg_available: boolean;
  office_or_libreoffice_available: boolean;
}

export interface ConversionResult {
  input_path: string;
  output_path: string;
  engine: string;
  message: string;
}

export interface BatchRenameRule {
  prefix: string;
  suffix: string;
  find_text: string;
  replace_text: string;
  use_numbering: boolean;
  start_number: number;
  case_mode: "keep" | "lower" | "upper" | "slug";
}

export interface RenamePreviewItem {
  original_path: string;
  original_name: string;
  new_name: string;
  new_path: string;
  conflict: boolean;
}

export interface OrganizePlanItem {
  source_path: string;
  file_name: string;
  category: string;
  target_path: string;
  size_bytes: number;
}

export interface OrganizePlan {
  root_dir: string;
  items: OrganizePlanItem[];
  category_counts: Record<string, number>;
  total_bytes: number;
}

export interface DiskNodeStat {
  name: string;
  path: string;
  size_bytes: number;
  percent: number;
  is_dir: boolean;
}

export interface DiskAnalysis {
  root_path: string;
  total_scanned_bytes: number;
  item_count: number;
  top_entries: DiskNodeStat[];
  largest_files: DiskNodeStat[];
}

export interface WindowGeometry {
  hwnd: number;
  title: string;
  process_name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  is_maximized: boolean;
}

export interface WindowLayoutSnapshot {
  id: string;
  name: string;
  created_at: string;
  windows: WindowGeometry[];
}

export interface ProfileMeta {
  id: ProfileId;
  label: string;
  subtitle: string;
  telemetryMs: number;
  ergoActive: boolean;
}

export type IslandMode =
  | "compact"
  | "expanded"
  | "drawer"
  | "unified-compact"
  | "unified-expanded"
  | "unified-hidden";

export type IslandTab = "media" | "dropzone" | "system" | "calendar" | "apps";

export type IslandEdge = "top" | "bottom";

export interface Reminder {
  id: string;
  date: string;
  time: string;
  title: string;
  done: boolean;
  notified: boolean;
}

export interface BluetoothBattery {
  name: string;
  percent: number;
}

export interface MediaNowPlaying {
  has_session: boolean;
  is_playing: boolean;
  title: string;
  artist: string;
  source_app: string;
  source_label: string;
  app_brand: string;
  position_sec: number;
  duration_sec: number;
  can_seek: boolean;
}

export interface DockWindowItem {
  hwnd: number;
  title: string;
  process_name: string;
  is_foreground: boolean;
  is_minimized: boolean;
  icon_data_url?: string | null;
  exe_path?: string;
}

export interface PickedColor {
  hex: string;
  rgb: string;
  x: number;
  y: number;
}

export interface PinnedTaskbarApp {
  name: string;
  target_path: string;
  icon_data_url?: string | null;
}

export interface PowerBatteryInfo {
  has_battery: boolean;
  battery_percent: number;
  is_charging: boolean;
  device_label: string;
}

export interface IslandLiveState {
  media: MediaNowPlaying;
  power: PowerBatteryInfo;
}
