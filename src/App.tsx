import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  Activity,
  Battery,
  BatteryCharging,
  Bell,
  BellOff,
  Bluetooth,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clipboard,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  Command,
  Cpu,
  Eye,
  FileType,
  Folder,
  FolderKanban,
  Globe,
  Grid,
  Lock,
  MemoryStick,
  Music,
  Pause,
  Pin,
  PinOff,
  Pipette,
  Play,
  Plus,
  Power,
  RotateCcw,
  Scissors,
  Settings,
  SkipBack,
  SkipForward,
  Sliders,
  SlidersHorizontal,
  Sun,
  Terminal,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
} from "lucide-react";
import {
  api,
  cacheWindowIcons,
  getWindowRole,
  isTauriEnv,
  matchPinnedWindow,
  mergePinnedApps,
  pickFiles,
  resolvePersonalizationVars,
  safeListen,
} from "./lib/tauri";
import { extractDominantGlowColor, lookupOnlineAlbumArt } from "./lib/mediaArt";
import { fetchTrackLyrics, getActiveLyricIndex, type LyricsResult } from "./lib/lyrics";
import { fetchLocalWeather, type WeatherSnapshot } from "./lib/weather";
import { AppLogoBadge, getBrandGlowColor } from "./components/AppLogoBadge";
import { FloatingDock } from "./components/FloatingDock";
import type {
  AppSettings,
  BluetoothBattery,
  ClipboardEntry,
  DockWindowItem,
  IslandLiveState,
  IslandTab,
  ModuleId,
  PickedColor,
  PinnedTaskbarApp,
  ProfileId,
  ProfileMeta,
  RamPurgeReport,
  Reminder,
  ShellIntegrationStatus,
  SystemSnapshot,
} from "./types";

const LauncherModal = lazy(() => import("./components/LauncherModal"));
const ClipboardModal = lazy(() => import("./components/ClipboardModal"));
const MonitorModal = lazy(() => import("./components/MonitorModal"));
const ConverterModal = lazy(() => import("./components/ConverterModal"));
const FilesModal = lazy(() => import("./components/FilesModal"));
const ErgonomicsModal = lazy(() => import("./components/ErgonomicsModal"));
const SettingsModal = lazy(() => import("./components/SettingsModal"));

const SETTINGS_KEY = "aethershell.settings.v1";
const REMINDERS_KEY = "aethershell.reminders.v1";

const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  edge: "top",
  glassOpacity: 0.72,
  autoPurgeRam: false,
  autoHideFullscreen: true,
  syncTaskbarTheme: true,
  dockEnabled: true,
  unifiedBar: true,
  autoHideUnifiedBar: true,
  doNotDisturb: false,
  accentColor: "silver",
  fontFamily: "system",
  borderStyle: "pill",
  barScale: "normal",
  clock24h: true,
  animSpeed: "smooth",
  barItems: {
    quickApps: true,
    runningApps: true,
    battery: true,
    volume: true,
    weather: true,
    clock: true,
  },
  customPinnedApps: [],
  unpinnedAppPaths: [],
  tabOrder: ["media", "dropzone", "system", "calendar", "apps"],
  hiddenTabs: [],
};

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const edge = parsed.edge === "bottom" || parsed.edge === "top" ? parsed.edge : DEFAULT_SETTINGS.edge;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      edge,
      barItems: {
        ...DEFAULT_SETTINGS.barItems,
        ...(parsed.barItems ?? {}),
      },
      customPinnedApps: Array.isArray(parsed.customPinnedApps) ? parsed.customPinnedApps : [],
      unpinnedAppPaths: Array.isArray(parsed.unpinnedAppPaths) ? parsed.unpinnedAppPaths : [],
      tabOrder:
        parsed.tabOrder && parsed.tabOrder.length === DEFAULT_SETTINGS.tabOrder.length
          ? parsed.tabOrder
          : DEFAULT_SETTINGS.tabOrder,
      hiddenTabs: Array.isArray(parsed.hiddenTabs) ? parsed.hiddenTabs : [],
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadReminders(): Reminder[] {
  try {
    const raw = localStorage.getItem(REMINDERS_KEY);
    return raw ? (JSON.parse(raw) as Reminder[]) : [];
  } catch {
    return [];
  }
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(r)}` : `${m}:${pad2(r)}`;
}

function parseJump(text: string): number | null {
  const parts = text.trim().split(":").map((p) => Number(p));
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => Number.isNaN(p) || p < 0)) {
    return null;
  }
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function isFormInputFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

const PROFILES: ProfileMeta[] = [
  { id: "work", label: "Trabajo", subtitle: "Telemetría activa · Regla 20-20-20", telemetryMs: 2500, ergoActive: true },
  { id: "focus", label: "Enfoque", subtitle: "Mínimo ruido · Telemetría suave", telemetryMs: 5000, ergoActive: true },
  { id: "game", label: "Juego", subtitle: "Pausa animaciones · Eco RAM", telemetryMs: 12000, ergoActive: false },
  { id: "meeting", label: "Reunión", subtitle: "Silencia pausas en llamadas", telemetryMs: 4500, ergoActive: false },
];

const INITIAL_SNAPSHOT: SystemSnapshot = {
  cpu_percent: 6.0,
  ram_used_gb: 5.8,
  ram_total_gb: 16.0,
  ram_percent: 36.0,
  health_label: "Óptimo · Equipo fluido y fresco",
  health_level: "optimal",
  disks: [],
  top_processes: [],
};

const INITIAL_LIVE: IslandLiveState = {
  media: {
    has_session: false,
    is_playing: false,
    title: "",
    artist: "",
    source_app: "",
    source_label: "",
    app_brand: "music",
    position_sec: 0,
    duration_sec: 0,
    can_seek: false,
  },
  power: { has_battery: true, battery_percent: 100, is_charging: true, device_label: "Windows 11" },
};

const WORK_CYCLE_SEC = 20 * 60;
const BREAK_SEC = 20;
const WEEK_DAYS = ["L", "M", "X", "J", "V", "S", "D"];

interface ErgoSyncState {
  secondsUntilBreak: number;
  ergoEnabled: boolean;
  breaksCompleted: number;
}

export function App() {
  const windowRole = useMemo(() => getWindowRole(), []);
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());

  const [now, setNow] = useState(() => new Date());
  const [expanded, setExpanded] = useState(false);
  const [isCollapsing, setIsCollapsing] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<IslandTab>("media");
  const [activeProfile, setActiveProfile] = useState<ProfileId>("work");
  const [fullscreenBusy, setFullscreenBusy] = useState(false);

  const [shellStatus, setShellStatus] = useState<ShellIntegrationStatus>({
    taskbar_hidden: false,
    fast_boot_enabled: false,
    launched_fast_boot: false,
    fullscreen_or_game_detected: false,
  });
  const [snapshot, setSnapshot] = useState<SystemSnapshot>(INITIAL_SNAPSHOT);
  const [liveState, setLiveState] = useState<IslandLiveState>(INITIAL_LIVE);
  const [liveAt, setLiveAt] = useState(() => Date.now());
  const [thumb, setThumb] = useState<string | null>(null);
  const [clipboard, setClipboard] = useState<ClipboardEntry[]>([]);
  const [droppedFiles, setDroppedFiles] = useState<string[]>([]);
  const [dockWindows, setDockWindows] = useState<DockWindowItem[]>([]);
  const [pinnedApps, setPinnedApps] = useState<PinnedTaskbarApp[]>([]);
  const [islandIdle, setIslandIdle] = useState(false);
  const [dominantGlow, setDominantGlow] = useState<string | null>(null);
  const [lyrics, setLyrics] = useState<LyricsResult | null>(null);
  const [localPlaySec, setLocalPlaySec] = useState(0);
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [brightness, setBrightness] = useState<number | null>(null);
  const [lastPickedColor, setLastPickedColor] = useState<PickedColor | null>(null);
  const [drawerOverlay, setDrawerOverlay] = useState<"none" | "control" | "context">("none");
  const [hoverPreview, setHoverPreview] = useState<{ title: string; process: string; hwnd?: number } | null>(null);
  const [contextTarget, setContextTarget] = useState<{
    kind: "pinned" | "running";
    app?: PinnedTaskbarApp;
    win?: DockWindowItem;
  } | null>(null);
  const iconCacheRef = useRef<Map<string, string>>(new Map());
  const hoverClearTimerRef = useRef<number | null>(null);

  const showHoverPreview = useCallback((info: { title: string; process: string; hwnd?: number }) => {
    if (hoverClearTimerRef.current) {
      window.clearTimeout(hoverClearTimerRef.current);
      hoverClearTimerRef.current = null;
    }
    setHoverPreview(info);
  }, []);

  const scheduleClearHoverPreview = useCallback(() => {
    if (hoverClearTimerRef.current) window.clearTimeout(hoverClearTimerRef.current);
    hoverClearTimerRef.current = window.setTimeout(() => {
      setHoverPreview(null);
    }, 1100);
  }, []);

  // Media extras
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [jumpText, setJumpText] = useState("");
  const [volume, setVolume] = useState(0.5);
  const [isMuted, setIsMuted] = useState(false);
  const [btBatteries, setBtBatteries] = useState<BluetoothBattery[]>([]);
  const btFetchedRef = useRef(0);

  // Toasts
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Instant timer (from Spotlight)
  const [timerEnd, setTimerEnd] = useState<number | null>(null);

  // Agenda
  const [reminders, setReminders] = useState<Reminder[]>(() => loadReminders());
  const remindersRef = useRef<Reminder[]>(reminders);
  const [viewMonth, setViewMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState(() => ymd(new Date()));
  const [remTitle, setRemTitle] = useState("");
  const [remTime, setRemTime] = useState("09:00");

  // 20-20-20
  const [secondsUntilBreak, setSecondsUntilBreak] = useState(WORK_CYCLE_SEC);
  const [ergoEnabled, setErgoEnabled] = useState(true);
  const [breakRemaining, setBreakRemaining] = useState<number | null>(null);
  const [breaksCompleted, setBreaksCompleted] = useState(0);

  // Spotlight window
  const [spotlightModule, setSpotlightModule] = useState<ModuleId | "restore" | "ergo_break">("launcher");
  const [spotlightFiles, setSpotlightFiles] = useState<string[]>([]);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const pinnedRef = useRef(pinnedOpen);
  pinnedRef.current = pinnedOpen;
  const pointerDownRef = useRef(false);
  const collapseTimerRef = useRef<number | null>(null);
  const retractTimerRef = useRef<number | null>(null);
  const unifiedHideTimerRef = useRef<number | null>(null);
  const lastAutoPurgeRef = useRef<number>(0);

  const currentProfileMeta = useMemo(
    () => PROFILES.find((p) => p.id === activeProfile) ?? PROFILES[0],
    [activeProfile]
  );
  const lowPowerActive = fullscreenBusy || activeProfile === "game";
  const unifiedMode = settings.unifiedBar && settings.dockEnabled;
  const personalizationVars = useMemo(
    () => resolvePersonalizationVars(settings.accentColor, settings.fontFamily, settings.theme),
    [settings.accentColor, settings.fontFamily, settings.theme]
  );
  const shellRadius =
    settings.borderStyle === "sharp" ? "8px" : settings.borderStyle === "soft" ? "15px" : "24px";
  const barScale =
    settings.barScale === "compact" ? "0.86" : settings.barScale === "large" ? "1.1" : "1";
  const animSpeed =
    settings.animSpeed === "reduced" ? "0.01" : settings.animSpeed === "fast" ? "0.55" : "1";

  const shellStyle = useMemo(
    () =>
      ({
        "--accent": personalizationVars.accent,
        "--accent-soft": personalizationVars.accentSoft,
        "--font-sans": personalizationVars.fontSans,
        "--shell-radius": shellRadius,
        "--bar-scale": barScale,
        "--anim-speed": animSpeed,
      }) as CSSProperties,
    [personalizationVars, shellRadius, barScale, animSpeed]
  );

  const visibleTabs = useMemo(() => {
    const list = settings.tabOrder.filter((t) => !settings.hiddenTabs.includes(t));
    return list.length > 0 ? list : (["media"] as IslandTab[]);
  }, [settings.tabOrder, settings.hiddenTabs]);

  useEffect(() => {
    if (!visibleTabs.includes(activeTab)) setActiveTab(visibleTabs[0]);
  }, [visibleTabs, activeTab]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    document.documentElement.style.setProperty("--glass-alpha", String(settings.glassOpacity));
    document.documentElement.style.setProperty("--accent", personalizationVars.accent);
    document.documentElement.style.setProperty("--accent-soft", personalizationVars.accentSoft);
    document.documentElement.style.setProperty("--font-sans", personalizationVars.fontSans);
    document.documentElement.style.setProperty("--shell-radius", shellRadius);
    document.documentElement.style.setProperty("--bar-scale", barScale);
    document.documentElement.style.setProperty("--anim-speed", animSpeed);
  }, [settings.theme, settings.glassOpacity, personalizationVars, shellRadius, barScale, animSpeed]);

  // Sync Windows 11 taskbar theme with AetherShell light/dark mode
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main" || !settings.syncTaskbarTheme) return;
    api.syncWindowsTaskbarTheme(settings.theme === "light").catch(() => {});
  }, [settings.theme, settings.syncTaskbarTheme, windowRole]);

  // Sync Floating Bubble Dock / Unified Bar visibility
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main") return;
    api.setDockMode(settings.dockEnabled, undefined, settings.unifiedBar).catch(() => {});
    if (!unifiedMode || !settings.autoHideUnifiedBar) {
      setIslandIdle(false);
    }
    const geomMode = unifiedMode
      ? expandedRef.current
        ? "unified-expanded"
        : "unified-compact"
      : expandedRef.current
        ? "expanded"
        : "compact";
    api.setIslandGeometry(geomMode, settings.edge).catch(() => {});
  }, [settings.dockEnabled, settings.unifiedBar, settings.autoHideUnifiedBar, settings.edge, unifiedMode, windowRole]);

  // Sync auto-hide fullscreen preference to Rust
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main") return;
    api.setAutoHideFullscreen(settings.autoHideFullscreen).catch(() => {});
  }, [settings.autoHideFullscreen, windowRole]);

  // Reposition Island immediately when user changes edge in Settings (classic mode)
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main" || unifiedMode) return;
    api.setIslandGeometry(expandedRef.current ? "expanded" : "compact", settings.edge).catch(() => {});
  }, [settings.edge, unifiedMode, windowRole]);

  // Global pointer-up listener so slider drags never get interrupted by mouseleave
  useEffect(() => {
    const onUp = () => {
      pointerDownRef.current = false;
    };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  const updateSettings = useCallback((next: AppSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    if (isTauriEnv()) api.syncShellEvent("aether://settings-changed", next).catch(() => {});
  }, []);

  const pushToast = useCallback((text: string, ms = 4200) => {
    setToast(text);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), ms);
  }, []);

  const applyLive = useCallback((live: IslandLiveState) => {
    setLiveState(live);
    setLiveAt(Date.now());
  }, []);

  const persistReminders = useCallback((next: Reminder[]) => {
    remindersRef.current = next;
    setReminders(next);
    try {
      localStorage.setItem(REMINDERS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const cancelUnifiedHideTimer = useCallback(() => {
    if (unifiedHideTimerRef.current) {
      window.clearTimeout(unifiedHideTimerRef.current);
      unifiedHideTimerRef.current = null;
    }
  }, []);

  const wakeUnifiedIsland = useCallback(() => {
    cancelUnifiedHideTimer();
    setIslandIdle(false);
  }, [cancelUnifiedHideTimer]);

  const scheduleIslandIdle = useCallback(() => {
    if (!unifiedMode || !settings.autoHideUnifiedBar) return;
    cancelUnifiedHideTimer();
    unifiedHideTimerRef.current = window.setTimeout(() => {
      if (
        !unifiedMode ||
        !settings.autoHideUnifiedBar ||
        expandedRef.current ||
        pinnedRef.current ||
        pointerDownRef.current ||
        isFormInputFocused()
      ) {
        return;
      }
      setIslandIdle(true);
    }, 550);
  }, [cancelUnifiedHideTimer, settings.autoHideUnifiedBar, unifiedMode]);

  const expandIslandSmoothly = useCallback(() => {
    cancelUnifiedHideTimer();
    setIslandIdle(false);
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    if (retractTimerRef.current) {
      window.clearTimeout(retractTimerRef.current);
      retractTimerRef.current = null;
    }
    setIsCollapsing(false);
    if (!expandedRef.current) {
      if (isTauriEnv()) {
        const mode = unifiedMode ? "unified-expanded" : "expanded";
        api.setIslandGeometry(mode, settings.edge).catch(() => {});
      }
      setExpanded(true);
    }
  }, [cancelUnifiedHideTimer, settings.edge, unifiedMode]);

  const collapseIslandSmoothly = useCallback(
    (force = false) => {
      if (!expandedRef.current) return;
      if (!force && (pinnedRef.current || pointerDownRef.current || isFormInputFocused())) {
        return;
      }
      setIsCollapsing(true);
      if (retractTimerRef.current) window.clearTimeout(retractTimerRef.current);
      retractTimerRef.current = window.setTimeout(() => {
        setExpanded(false);
        setIsCollapsing(false);
        if (isTauriEnv()) {
          const mode = unifiedMode ? "unified-compact" : "compact";
          api.setIslandGeometry(mode, settings.edge).catch(() => {});
        }
      }, 210);
    },
    [settings.edge, unifiedMode]
  );

  const scheduleCollapseOnLeave = useCallback(() => {
    if (pinnedRef.current) return;
    if (collapseTimerRef.current) window.clearTimeout(collapseTimerRef.current);
    collapseTimerRef.current = window.setTimeout(() => {
      if (pinnedRef.current || pointerDownRef.current || isFormInputFocused()) return;
      collapseIslandSmoothly(false);
    }, 520);
  }, [collapseIslandSmoothly]);

  // Cross-window events
  useEffect(() => {
    let unSettings: (() => void) | undefined;
    let unTimer: (() => void) | undefined;
    let unProfile: (() => void) | undefined;
    let unErgoSync: (() => void) | undefined;
    let unErgoAction: (() => void) | undefined;
    let unOpen: (() => void) | undefined;

    safeListen<AppSettings>("aether://settings-changed", (next) => setSettings(next)).then((fn) => {
      unSettings = fn;
    });
    safeListen<number>("aether://start-timer", (secs) => {
      if (typeof secs === "number" && secs > 0) setTimerEnd(Date.now() + secs * 1000);
    }).then((fn) => {
      unTimer = fn;
    });
    safeListen<string>("aether://profile-changed", (prof) => {
      if (prof === "work" || prof === "focus" || prof === "game" || prof === "meeting") {
        setActiveProfile(prof);
      }
    }).then((fn) => {
      unProfile = fn;
    });
    safeListen<ErgoSyncState>("aether://ergo-sync", (st) => {
      if (windowRole === "spotlight" && st) {
        setSecondsUntilBreak(st.secondsUntilBreak);
        setErgoEnabled(st.ergoEnabled);
        setBreaksCompleted(st.breaksCompleted);
      }
    }).then((fn) => {
      unErgoSync = fn;
    });
    safeListen<string>("aether://ergo-action", (act) => {
      if (windowRole === "main") {
        if (act === "toggle") setErgoEnabled((v) => !v);
        if (act === "reset") setSecondsUntilBreak(WORK_CYCLE_SEC);
        if (act === "complete") setBreaksCompleted((c) => c + 1);
      }
    }).then((fn) => {
      unErgoAction = fn;
    });

    if (windowRole === "spotlight") {
      safeListen<{ module: string; dropped_files: string[] }>("aether://open-spotlight", (payload) => {
        const mod = (payload.module as ModuleId | "restore" | "ergo_break") || "launcher";
        setSpotlightModule(mod);
        setSpotlightFiles(payload.dropped_files ?? []);
        if (mod === "ergo_break") setBreakRemaining(BREAK_SEC);
        if (isTauriEnv()) {
          api.getShellStatus().then(setShellStatus).catch(() => {});
          api.getClipboardHistory().then(setClipboard).catch(() => {});
        }
      }).then((fn) => {
        unOpen = fn;
      });
    }

    return () => {
      unSettings?.();
      unTimer?.();
      unProfile?.();
      unErgoSync?.();
      unErgoAction?.();
      unOpen?.();
    };
  }, [windowRole]);

  // Spotlight cold-start & window focus sync
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "spotlight") return;
    const syncSpotlight = () => {
      api
        .getSpotlightPayload()
        .then((payload) => {
          const mod = (payload.module as ModuleId | "restore" | "ergo_break") || "launcher";
          setSpotlightModule(mod);
          setSpotlightFiles(payload.dropped_files ?? []);
          if (mod === "ergo_break") setBreakRemaining(BREAK_SEC);
        })
        .catch(() => {});
      api.getShellStatus().then(setShellStatus).catch(() => {});
      api.getClipboardHistory().then(setClipboard).catch(() => {});
    };
    syncSpotlight();
    window.addEventListener("focus", syncSpotlight);
    return () => window.removeEventListener("focus", syncSpotlight);
  }, [windowRole]);

  // Live telemetry polling inside Spotlight when MonitorModal is open
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "spotlight" || spotlightModule !== "monitor") return;
    let cancelled = false;
    const loadFull = () => {
      api
        .getSystemSnapshot(true)
        .then((s) => {
          if (!cancelled) setSnapshot(s);
        })
        .catch(() => {});
    };
    loadFull();
    const id = window.setInterval(loadFull, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [windowRole, spotlightModule]);

  // Clock
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Escape handling
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (windowRole === "spotlight") {
          api.closeSpotlight().catch(() => {});
        } else {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          setPinnedOpen(false);
          collapseIslandSmoothly(true);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [windowRole, collapseIslandSmoothly]);

  // Instant timer completion
  useEffect(() => {
    if (windowRole !== "main" || timerEnd === null) return;
    if (Date.now() >= timerEnd) {
      setTimerEnd(null);
      pushToast("⏱ Temporizador terminado", 8000);
    }
  }, [now, timerEnd, windowRole, pushToast]);

  const dndRef = useRef(settings.doNotDisturb);
  dndRef.current = settings.doNotDisturb;

  const effectivePinnedApps = useMemo(
    () => mergePinnedApps(pinnedApps, settings.customPinnedApps, settings.unpinnedAppPaths),
    [pinnedApps, settings.customPinnedApps, settings.unpinnedAppPaths]
  );

  const openOverlay = useCallback(
    (kind: "control" | "context") => {
      setDrawerOverlay(kind);
      setExpanded(false);
      setIsCollapsing(false);
      if (isTauriEnv() && unifiedMode) {
        api.setIslandGeometry("unified-expanded", settings.edge).catch(() => {});
      }
    },
    [settings.edge, unifiedMode]
  );

  const closeOverlay = useCallback(() => {
    setDrawerOverlay("none");
    setContextTarget(null);
    if (isTauriEnv() && unifiedMode && !expandedRef.current) {
      api.setIslandGeometry("unified-compact", settings.edge).catch(() => {});
    }
  }, [settings.edge, unifiedMode]);

  // Reminder notifications (check each minute)
  useEffect(() => {
    if (windowRole !== "main") return;
    const today = ymd(now);
    const hm = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    const due = remindersRef.current.filter(
      (r) => !r.done && !r.notified && (r.date < today || (r.date === today && r.time <= hm))
    );
    if (due.length > 0) {
      const ids = new Set(due.map((d) => d.id));
      persistReminders(remindersRef.current.map((r) => (ids.has(r.id) ? { ...r, notified: true } : r)));
      if (!dndRef.current) {
        pushToast(`🔔 ${due[0].title}${due.length > 1 ? ` (+${due.length - 1})` : ""}`, 9000);
      }
    }
  }, [now.getMinutes(), now.getHours(), now.getDate(), windowRole, persistReminders, pushToast]);

  // Initial data (main window) + Weather (20m refresh)
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main") return;
    api.getShellStatus().then(setShellStatus).catch(() => {});
    api.getClipboardHistory().then(setClipboard).catch(() => {});
    api.getIslandLive().then(applyLive).catch(() => {});
    api.getSystemVolume().then(setVolume).catch(() => {});
    api
      .listPinnedTaskbarApps()
      .then((apps) => {
        if (Array.isArray(apps)) setPinnedApps(apps);
      })
      .catch(() => {});
    const loadWeather = () => {
      fetchLocalWeather().then((w) => {
        if (w) setWeather(w);
      }).catch(() => {});
    };
    loadWeather();
    const wTimer = window.setInterval(loadWeather, 20 * 60_000);
    return () => window.clearInterval(wTimer);
  }, [windowRole, applyLive]);

  // Album art / video thumbnail follows the current track:
  // 1) SMTC native artwork if present
  // 2) Online iTunes HD album cover if classified as music
  // 3) null -> HD vector browser/platform logo for normal videos
  const mediaKey = liveState.media.has_session
    ? `${liveState.media.title}|${liveState.media.artist}|${liveState.media.source_app}|${liveState.media.app_brand}`
    : "";
  useEffect(() => {
    if (windowRole !== "main" || !isTauriEnv()) return;
    if (!mediaKey) {
      setThumb(null);
      return;
    }
    let cancelled = false;
    const currentMedia = liveState.media;
    const resolveThumb = async () => {
      try {
        const smtcThumb = await api.getMediaThumbnail();
        if (cancelled) return;
        if (smtcThumb) {
          setThumb(smtcThumb);
          return;
        }
        const onlineArt = await lookupOnlineAlbumArt(currentMedia);
        if (!cancelled) {
          setThumb(onlineArt);
        }
      } catch {
        // ignore
      }
    };
    void resolveThumb();
    const retry = window.setTimeout(() => {
      void resolveThumb();
    }, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
    };
  }, [mediaKey, windowRole]);

  // Dominant album color extraction when thumbnail changes
  useEffect(() => {
    if (!thumb) {
      setDominantGlow(null);
      return;
    }
    let cancelled = false;
    extractDominantGlowColor(thumb)
      .then((c) => {
        if (!cancelled) setDominantGlow(c);
      })
      .catch(() => {
        if (!cancelled) setDominantGlow(null);
      });
    return () => {
      cancelled = true;
    };
  }, [thumb]);

  // Live synced lyrics lookup when track changes
  useEffect(() => {
    setLocalPlaySec(0);
    if (!liveState.media.has_session || !liveState.media.title) {
      setLyrics(null);
      return;
    }
    let cancelled = false;
    fetchTrackLyrics(liveState.media.title, liveState.media.artist)
      .then((res) => {
        if (!cancelled) setLyrics(res);
      })
      .catch(() => {
        if (!cancelled) setLyrics(null);
      });
    return () => {
      cancelled = true;
    };
  }, [mediaKey]);

  // Advance local elapsed playback timer for synced lyrics when SMTC position is 0
  useEffect(() => {
    if (!liveState.media.has_session || !liveState.media.is_playing) return;
    const id = window.setInterval(() => {
      setLocalPlaySec((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [liveState.media.has_session, liveState.media.is_playing]);

  // Fetch brightness & volume when Control Center opens
  useEffect(() => {
    if (!isTauriEnv() || drawerOverlay !== "control") return;
    api.getSystemVolume().then(setVolume).catch(() => {});
    api.getScreenBrightness().then(setBrightness).catch(() => setBrightness(null));
  }, [drawerOverlay]);

  // Native drag & drop onto the island
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main") return;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          expandIslandSmoothly();
          setActiveTab("dropzone");
        } else if (event.payload.type === "drop") {
          const paths = event.payload.paths ?? [];
          if (paths.length > 0) {
            setDroppedFiles((prev) => Array.from(new Set([...prev, ...paths])));
            expandIslandSmoothly();
            setPinnedOpen(true);
            setActiveTab("dropzone");
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [windowRole, expandIslandSmoothly]);

  // Backend events
  useEffect(() => {
    let unPower: (() => void) | undefined;
    let unClip: (() => void) | undefined;
    safeListen<boolean>("aether://power-mode", (busy) => setFullscreenBusy(busy)).then((fn) => {
      unPower = fn;
    });
    safeListen<ClipboardEntry>("aether://clipboard-updated", (entry) => {
      api.getClipboardHistory().then(setClipboard).catch(() => {});
      if (windowRole === "main" && entry?.preview && !dndRef.current) {
        pushToast(`📋 ${entry.preview.replace(/\s+/g, " ").slice(0, 34)}`, 2400);
      }
    }).then((fn) => {
      unClip = fn;
    });
    return () => {
      unPower?.();
      unClip?.();
    };
  }, [windowRole, pushToast]);

  // Telemetry + live cached media polling (main window)
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main") return;
    let cancelled = false;
    const mediaTabOpen = expanded && activeTab === "media";

    const refresh = () => {
      if (lowPowerActive && !expanded) return;
      api
        .getSystemSnapshot(false)
        .then((s) => {
          if (cancelled) return;
          setSnapshot(s);
          const nowMs = Date.now();
          if (settings.autoPurgeRam && s.ram_percent >= 82 && nowMs - lastAutoPurgeRef.current > 180_000) {
            lastAutoPurgeRef.current = nowMs;
            api.purgeRam().then((r) => pushToast(`RAM liberada: -${r.freed_mb} MB`)).catch(() => {});
          }
        })
        .catch(() => {});
    };
    const refreshLive = () => {
      if (fullscreenBusy && settings.autoHideFullscreen && !expanded) return;
      api
        .getIslandLive()
        .then((l) => {
          if (!cancelled) applyLive(l);
        })
        .catch(() => {});
    };

    refresh();
    refreshLive();
    const t1 = window.setInterval(refresh, currentProfileMeta.telemetryMs);
    const t2 = window.setInterval(refreshLive, mediaTabOpen ? 1000 : 2000);
    return () => {
      cancelled = true;
      window.clearInterval(t1);
      window.clearInterval(t2);
    };
  }, [currentProfileMeta.telemetryMs, lowPowerActive, fullscreenBusy, settings.autoHideFullscreen, expanded, activeTab, windowRole, settings.autoPurgeRam, applyLive, pushToast]);

  // Running Windows 11 apps polling when Unified Bottom Capsule is active
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main" || !unifiedMode) return;
    let cancelled = false;
    const poll = () => {
      if (fullscreenBusy && settings.autoHideFullscreen && !expanded) return;
      api
        .listDockWindows()
        .then((list) => {
          if (!cancelled) setDockWindows(cacheWindowIcons(list, iconCacheRef.current));
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [windowRole, unifiedMode, fullscreenBusy, settings.autoHideFullscreen, expanded]);

  // System volume when the media tab opens
  useEffect(() => {
    if (windowRole !== "main" || !isTauriEnv() || !expanded || activeTab !== "media") return;
    api.getSystemVolume().then(setVolume).catch(() => {});
  }, [expanded, activeTab, windowRole]);

  // Bluetooth batteries when the system tab opens (cached 60s, async non-blocking)
  useEffect(() => {
    if (windowRole !== "main" || !isTauriEnv() || !expanded || activeTab !== "system") return;
    if (Date.now() - btFetchedRef.current < 60_000) return;
    btFetchedRef.current = Date.now();
    api.getBluetoothBatteries().then(setBtBatteries).catch(() => {});
  }, [expanded, activeTab, windowRole]);

  // 20-20-20 cycle (main window) + broadcast state periodically
  useEffect(() => {
    if (windowRole !== "main" || !ergoEnabled || !currentProfileMeta.ergoActive || lowPowerActive) return;
    const timer = window.setInterval(() => {
      setSecondsUntilBreak((prev) => {
        if (prev <= 1) {
          if (isTauriEnv()) api.openSpotlightModule("ergo_break").catch(() => {});
          return WORK_CYCLE_SEC;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [windowRole, ergoEnabled, currentProfileMeta.ergoActive, lowPowerActive]);

  // 20s countdown in Spotlight
  useEffect(() => {
    if (windowRole !== "spotlight" || spotlightModule !== "ergo_break" || breakRemaining === null) return;
    const id = window.setInterval(() => {
      setBreakRemaining((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          setBreaksCompleted((c) => c + 1);
          if (isTauriEnv()) {
            api.syncShellEvent("aether://ergo-action", "complete").catch(() => {});
            api.closeSpotlight().catch(() => {});
          }
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [windowRole, spotlightModule, breakRemaining]);

  const handleSelectProfile = useCallback(async (id: ProfileId) => {
    setActiveProfile(id);
    if (isTauriEnv()) await api.setProfilePowerMode(id).catch(() => {});
  }, []);

  const handleToggleTaskbar = async () => {
    if (!isTauriEnv()) return;
    const hidden = await api.toggleTaskbarHidden(!shellStatus.taskbar_hidden);
    setShellStatus((s) => ({ ...s, taskbar_hidden: hidden }));
  };

  const handleToggleFastBoot = async () => {
    if (!isTauriEnv()) return;
    const enabled = await api.setFastBootMode(!shellStatus.fast_boot_enabled);
    setShellStatus((s) => ({ ...s, fast_boot_enabled: enabled }));
  };

  const handleMediaAction = async (action: "play_pause" | "next" | "prev") => {
    if (!isTauriEnv()) return;
    if (action === "play_pause") {
      setLiveState((prev) => ({
        ...prev,
        media: { ...prev.media, is_playing: !prev.media.is_playing },
      }));
    }
    try {
      await api.controlMedia(action);
    } catch (err) {
      pushToast(`Error multimedia: ${String(err)}`, 2800);
    }
    window.setTimeout(() => api.getIslandLive().then(applyLive).catch(() => {}), 200);
    window.setTimeout(() => api.getIslandLive().then(applyLive).catch(() => {}), 650);
  };

  const commitSeek = (seconds: number | null) => {
    if (seconds === null || !isTauriEnv()) {
      setSeekDraft(null);
      return;
    }
    setSeekDraft(null);
    api
      .seekMedia(seconds)
      .then(() => {
        window.setTimeout(() => api.getIslandLive().then(applyLive).catch(() => {}), 250);
      })
      .catch((e) => pushToast(String(e), 3000));
  };

  const handleJump = () => {
    const secs = parseJump(jumpText);
    if (secs === null) {
      pushToast("Formato válido: mm:ss", 2500);
      return;
    }
    setJumpText("");
    commitSeek(secs);
  };

  const handleVolume = (v: number) => {
    setVolume(v);
    if (v > 0 && isMuted) setIsMuted(false);
    if (isTauriEnv()) api.setSystemVolume(v).catch(() => {});
  };

  const handleToggleMute = async () => {
    if (!isTauriEnv()) {
      setIsMuted((m) => !m);
      return;
    }
    try {
      const next = await api.toggleSystemMute();
      setIsMuted(next);
    } catch {
      // ignore
    }
  };

  const handleQuickPurgeRam = async () => {
    if (!isTauriEnv()) return;
    const rep: RamPurgeReport = await api.purgeRam();
    pushToast(`RAM liberada: -${rep.freed_mb} MB (${rep.after_used_gb} GB en uso)`);
  };

  const handlePickDropzoneFiles = async () => {
    const picked = await pickFiles(true);
    if (picked.length > 0) {
      setDroppedFiles((prev) => Array.from(new Set([...prev, ...picked])));
      setPinnedOpen(true);
    }
  };

  const openModuleInCenter = (mod: ModuleId | "restore" | "ergo_break") => {
    if (isTauriEnv()) {
      if (mod === "ergonomics") {
        api
          .syncShellEvent("aether://ergo-sync", {
            secondsUntilBreak,
            ergoEnabled,
            breaksCompleted,
          } satisfies ErgoSyncState)
          .catch(() => {});
      }
      api.openSpotlightModule(mod, droppedFiles).catch(() => {});
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setPinnedOpen(false);
    collapseIslandSmoothly(true);
  };

  const addReminder = () => {
    const title = remTitle.trim();
    if (!title) return;
    const r: Reminder = {
      id: `r-${Date.now()}`,
      date: selectedDate,
      time: remTime || "09:00",
      title,
      done: false,
      notified: false,
    };
    persistReminders([...remindersRef.current, r]);
    setRemTitle("");
    pushToast(`Recordatorio guardado · ${r.time}`, 2400);
  };

  const toggleReminder = (id: string) =>
    persistReminders(remindersRef.current.map((r) => (r.id === id ? { ...r, done: !r.done } : r)));
  const deleteReminder = (id: string) => persistReminders(remindersRef.current.filter((r) => r.id !== id));

  const timeFormatted = now.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: !settings.clock24h,
  });
  const ergoMins = Math.floor(secondsUntilBreak / 60);
  const ergoSecs = secondsUntilBreak % 60;
  const timerRemaining = timerEnd === null ? null : Math.max(0, Math.ceil((timerEnd - now.getTime()) / 1000));

  const media = liveState.media;
  const estPos = media.is_playing
    ? Math.min(media.duration_sec || Number.MAX_SAFE_INTEGER, media.position_sec + Math.max(0, now.getTime() - liveAt) / 1000)
    : media.position_sec;
  const seekValue = seekDraft ?? estPos;
  const seekPct = media.duration_sec > 0 ? Math.min(100, (seekValue / media.duration_sec) * 100) : 0;

  const monthCells = useMemo(() => {
    const y = viewMonth.getFullYear();
    const m = viewMonth.getMonth();
    const offset = (new Date(y, m, 1).getDay() + 6) % 7;
    const days = new Date(y, m + 1, 0).getDate();
    const cells: Array<number | null> = Array(offset).fill(null);
    for (let d = 1; d <= days; d++) cells.push(d);
    return cells;
  }, [viewMonth]);

  const pendingByDate = useMemo(() => {
    const map = new Map<string, number>();
    reminders.filter((r) => !r.done).forEach((r) => map.set(r.date, (map.get(r.date) ?? 0) + 1));
    return map;
  }, [reminders]);

  const dayReminders = useMemo(
    () => reminders.filter((r) => r.date === selectedDate).sort((a, b) => a.time.localeCompare(b.time)),
    [reminders, selectedDate]
  );

  const ringR = 7.5;
  const ringCirc = 2 * Math.PI * ringR;
  const ringOffset = ringCirc * (1 - liveState.power.battery_percent / 100);

  const tabMeta: Record<IslandTab, { label: string; icon: JSX.Element }> = {
    media: { label: "Música", icon: <Music size={12} /> },
    dropzone: { label: droppedFiles.length > 0 ? `Dropzone (${droppedFiles.length})` : "Dropzone", icon: <Upload size={12} /> },
    system: { label: "Sistema", icon: <Cpu size={12} /> },
    calendar: { label: "Agenda", icon: <Calendar size={12} /> },
    apps: { label: "Módulos", icon: <Grid size={12} /> },
  };

  /* ===================== FLOATING BUBBLE DOCK ===================== */
  if (windowRole === "dock") {
    return (
      <div className="app-shell" style={shellStyle}>
        <FloatingDock
          timeFormatted={timeFormatted}
          isMuted={isMuted}
          onToggleMute={handleToggleMute}
          onOpenModule={(mod) => {
            if (isTauriEnv()) api.openSpotlightModule(mod, []).catch(() => {});
          }}
        />
      </div>
    );
  }

  /* ===================== CENTERED SPOTLIGHT / DRAWERS ===================== */
  if (windowRole === "spotlight") {
    const closeCenter = () => {
      if (isTauriEnv()) api.closeSpotlight().catch(() => {});
    };
    const switchModule = async (mod: ModuleId | "restore" | "ergo_break") => {
      if (isTauriEnv()) await api.openSpotlightModule(mod, spotlightFiles);
      else setSpotlightModule(mod);
    };

    return (
      <div className={`app-shell island-viewport ${lowPowerActive ? "low-power-mode" : ""}`} style={shellStyle}>
        <Suspense fallback={null}>
          {spotlightModule === "launcher" && (
            <LauncherModal
              onClose={closeCenter}
              onOpenModule={(m) => switchModule(m)}
              onSelectProfile={handleSelectProfile}
              onToggleTheme={() =>
                updateSettings({ ...settings, theme: settings.theme === "dark" ? "light" : "dark" })
              }
              onRequestRestoreWin11={() => switchModule("restore")}
            />
          )}
          {spotlightModule === "clipboard" && (
            <ClipboardModal
              entries={clipboard}
              onCopyPlain={async (text) => {
                if (isTauriEnv()) {
                  await api.copyPlainText(text);
                  setClipboard(await api.getClipboardHistory());
                }
              }}
              onTogglePin={async (id) => {
                if (isTauriEnv()) setClipboard(await api.toggleClipboardPin(id));
              }}
              onDelete={async (id) => {
                if (isTauriEnv()) setClipboard(await api.deleteClipboardItem(id));
              }}
              onClearUnpinned={async () => {
                if (isTauriEnv()) setClipboard(await api.clearClipboardUnpinned());
              }}
              onClose={closeCenter}
            />
          )}
          {spotlightModule === "monitor" && (
            <MonitorModal
              snapshot={snapshot}
              profiles={PROFILES}
              activeProfile={activeProfile}
              onSelectProfile={handleSelectProfile}
              onClose={closeCenter}
            />
          )}
          {spotlightModule === "converter" && <ConverterModal initialFiles={spotlightFiles} onClose={closeCenter} />}
          {spotlightModule === "files" && <FilesModal initialFiles={spotlightFiles} onClose={closeCenter} />}
          {spotlightModule === "ergonomics" && (
            <ErgonomicsModal
              secondsUntilBreak={secondsUntilBreak}
              ergoEnabled={ergoEnabled}
              breaksCompleted={breaksCompleted}
              onToggleErgo={() => {
                setErgoEnabled((v) => !v);
                if (isTauriEnv()) api.syncShellEvent("aether://ergo-action", "toggle").catch(() => {});
              }}
              onResetErgo={() => {
                setSecondsUntilBreak(WORK_CYCLE_SEC);
                if (isTauriEnv()) api.syncShellEvent("aether://ergo-action", "reset").catch(() => {});
              }}
              onStartBreakNow={() => {
                setBreakRemaining(BREAK_SEC);
                switchModule("ergo_break");
              }}
              onClose={closeCenter}
            />
          )}
          {spotlightModule === "settings" && (
            <SettingsModal
              settings={settings}
              shellStatus={shellStatus}
              onUpdateSettings={updateSettings}
              onToggleTaskbar={handleToggleTaskbar}
              onToggleFastBoot={handleToggleFastBoot}
              onRequestRestoreWin11={() => switchModule("restore")}
              onClose={closeCenter}
            />
          )}
        </Suspense>

        {spotlightModule === "ergo_break" && (
          <div className="modal-backdrop">
            <div
              className="modal-panel"
              style={{ alignItems: "center", justifyContent: "center", padding: 28, textAlign: "center", gap: 12 }}
            >
              <Eye size={40} />
              <h2 style={{ margin: 0, fontSize: 22 }}>Descanso visual 20-20-20</h2>
              <p className="muted" style={{ maxWidth: 400, fontSize: 13.5, margin: 0 }}>
                Mira un punto a 6 metros de distancia y relaja la vista.
              </p>
              <div className="hero-time" style={{ fontSize: "2.8rem" }}>
                {breakRemaining ?? BREAK_SEC}s
              </div>
              <button className="btn-ghost" onClick={closeCenter}>
                Omitir descanso
              </button>
            </div>
          </div>
        )}

        {spotlightModule === "restore" && (
          <div className="modal-backdrop" onClick={closeCenter}>
            <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <strong style={{ fontSize: 15 }}>Restaurar todo como estaba antes</strong>
              </div>
              <div className="modal-body">
                <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
                  Esta acción volverá a mostrar la barra clásica de Windows 11 (
                  <span className="mono">Shell_TrayWnd</span>), eliminará <span className="mono">--fast-boot</span> y
                  cerrará AetherShell limpiamente.
                </p>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: "auto" }}>
                  <button className="btn-ghost" onClick={closeCenter}>
                    Cancelar
                  </button>
                  <button
                    className="topbar-btn topbar-btn-restore"
                    style={{ padding: "8px 14px" }}
                    onClick={() => api.restoreWindowsShell().catch(() => {})}
                  >
                    <Power size={14} /> Restaurar Win11 y salir
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  /* ===================== DYNAMIC ISLAND (top / bottom edge) ===================== */
  const pillClass = [
    "island-pill",
    expanded ? "is-expanded" : "is-compact",
    `edge-${settings.edge}`,
    isCollapsing ? "is-collapsing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const CollapseChevron =
    unifiedMode || settings.edge === "bottom" ? ChevronDown : ChevronUp;

  const shortDate = new Intl.DateTimeFormat("es-ES", {
    day: "2-digit",
    month: "2-digit",
  }).format(now);

  const ambientGlowStyle = media.has_session
    ? ({ "--island-glow": dominantGlow || getBrandGlowColor(media.app_brand) } as CSSProperties)
    : undefined;
  const ambientGlowClass = media.has_session
    ? `has-ambient-glow ${media.is_playing ? "is-playing" : ""}`
    : "";

  const lyricPosSec = media.position_sec > 0 ? estPos : localPlaySec;
  const activeLyricIdx =
    lyrics && lyrics.lines.length > 0 ? getActiveLyricIndex(lyrics.lines, lyricPosSec) : -1;
  const activeLyricLine =
    lyrics && lyrics.lines.length > 0
      ? lyrics.lines[activeLyricIdx >= 0 ? activeLyricIdx : 0]?.text ?? ""
      : "";

  const renderWeatherIcon = (kind: WeatherSnapshot["kind"], size = 13) => {
    switch (kind) {
      case "sun":
        return <Sun size={size} />;
      case "rain":
        return <CloudRain size={size} />;
      case "storm":
        return <CloudLightning size={size} />;
      case "snow":
        return <CloudSnow size={size} />;
      default:
        return <Cloud size={size} />;
    }
  };

  const handleVolumeWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    const next = Math.max(0, Math.min(1, Math.round((volume + delta) * 100) / 100));
    handleVolume(next);
    pushToast(`🔊 Volumen: ${Math.round(next * 100)}%`, 1400);
  };

  const expandedIslandContent = (
    <>
            <div className="island-nav">
              <div className="island-tabs">
                {visibleTabs.map((t) => (
                  <button
                    key={t}
                    className={`island-tab-btn ${activeTab === t ? "active" : ""}`}
                    onClick={() => setActiveTab(t)}
                    title={tabMeta[t].label}
                  >
                    {tabMeta[t].icon} <span className="tab-lbl">{tabMeta[t].label}</span>
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                <button
                  className="island-tab-btn"
                  style={{ padding: "4px 6px" }}
                  onClick={() => openModuleInCenter("settings")}
                  title="Configuración de AetherShell"
                >
                  <Settings size={12} />
                </button>
                <button
                  className={`island-tab-btn ${pinnedOpen ? "active" : ""}`}
                  style={{ padding: "4px 6px" }}
                  onClick={() => setPinnedOpen((p) => !p)}
                  title={pinnedOpen ? "Desfijar isla" : "Mantener isla abierta"}
                >
                  <Pin size={12} />
                </button>
                <button
                  className="island-tab-btn"
                  style={{ padding: "4px 6px" }}
                  onClick={() => {
                    if (document.activeElement instanceof HTMLElement) {
                      document.activeElement.blur();
                    }
                    setPinnedOpen(false);
                    collapseIslandSmoothly(true);
                  }}
                  title="Contraer"
                >
                  <CollapseChevron size={13} />
                </button>
              </div>
            </div>

            <div className="island-content" key={activeTab}>
              {activeTab === "media" && (
                <>
                  <div className="island-media-row">
                    <div className="island-art-wrap">
                      <div className="island-art">
                        {media.has_session ? (
                          thumb ? (
                            <img src={thumb} alt="" />
                          ) : (
                            <div className="media-cover-hd">
                              <AppLogoBadge brand={media.app_brand} size={52} variant="cover" />
                            </div>
                          )
                        ) : (
                          <Music size={26} />
                        )}
                      </div>
                      {media.has_session && thumb && <AppLogoBadge brand={media.app_brand} size={24} />}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{ fontSize: 15, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                      >
                        {media.has_session ? media.title : "Sin reproducción activa"}
                      </div>
                      <div className="muted" style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {media.has_session ? media.artist : "Reproduce música o video en Windows"}
                      </div>
                      {media.has_session && (
                        <span className="source-badge">
                          <span className={`eq-bars ${media.is_playing ? "playing" : "paused"}`} style={{ height: 10 }}>
                            <span className="eq-bar" />
                            <span className="eq-bar" />
                            <span className="eq-bar" />
                          </span>
                          {media.is_playing ? "Reproduciendo en" : "En pausa en"} {media.source_label}
                        </span>
                      )}
                      {media.has_session && activeLyricLine && (
                        <div className="island-lyric-line" title={activeLyricLine}>
                          ♪ {activeLyricLine}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="seek-row">
                    <span>{fmtTime(seekValue)}</span>
                    <input
                      className="seek-slider"
                      type="range"
                      min={0}
                      max={Math.max(1, Math.floor(media.duration_sec))}
                      step={1}
                      value={Math.floor(seekValue)}
                      disabled={!media.has_session || !media.can_seek || media.duration_sec <= 0}
                      style={{ "--pct": `${seekPct}%` } as CSSProperties}
                      onChange={(e) => setSeekDraft(Number(e.target.value))}
                      onPointerUp={() => commitSeek(seekDraft)}
                      onKeyUp={() => commitSeek(seekDraft)}
                    />
                    <span>{media.duration_sec > 0 ? fmtTime(media.duration_sec) : "--:--"}</span>
                    <input
                      className="jump-input"
                      placeholder="mm:ss"
                      value={jumpText}
                      disabled={!media.has_session || !media.can_seek}
                      onChange={(e) => setJumpText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleJump();
                      }}
                      title="Ir a un minuto exacto (mm:ss) y pulsa Enter"
                    />
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div className="island-media-controls" style={{ flex: 1 }}>
                      <button
                        type="button"
                        className="media-ctrl-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleMediaAction("prev");
                        }}
                        title="Anterior"
                      >
                        <SkipBack size={15} />
                      </button>
                      <button
                        type="button"
                        className="media-ctrl-btn primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleMediaAction("play_pause");
                        }}
                        title="Reproducir / Pausar"
                      >
                        {media.is_playing ? <Pause size={17} /> : <Play size={17} />}
                      </button>
                      <button
                        type="button"
                        className="media-ctrl-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleMediaAction("next");
                        }}
                        title="Siguiente"
                      >
                        <SkipForward size={15} />
                      </button>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <button
                        className="island-tab-btn"
                        style={{ padding: "3px 5px" }}
                        onClick={handleToggleMute}
                        title={isMuted ? "Activar sonido" : "Silenciar"}
                      >
                        {isMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
                      </button>
                      <input
                        className="vol-slider"
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={isMuted ? 0 : volume}
                        style={{ "--pct": `${(isMuted ? 0 : volume) * 100}%` } as CSSProperties}
                        onChange={(e) => handleVolume(Number(e.target.value))}
                        title="Volumen del sistema"
                      />
                    </div>
                  </div>
                </>
              )}

              {activeTab === "dropzone" && (
                <div className="dropzone-split">
                  <div
                    className="dropzone-box"
                    style={{ padding: "12px", display: "flex", flexDirection: "column", justifyContent: "center" }}
                    onClick={handlePickDropzoneFiles}
                  >
                    <div style={{ fontWeight: 650, fontSize: 12.5 }}>
                      {droppedFiles.length > 0
                        ? `${droppedFiles.length} archivo(s) listos`
                        : "Suelta archivos o haz clic"}
                    </div>
                    {droppedFiles.length === 0 ? (
                      <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                        Word, video, imágenes, Markdown o lotes
                      </div>
                    ) : (
                      <div className="dropzone-file-list">
                        {droppedFiles.map((f) => (
                          <div
                            key={f}
                            className="muted mono"
                            style={{ fontSize: 10.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                          >
                            • {f.split(/[/\\]/).pop()}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 6, justifyContent: "space-between" }}>
                    <button className="btn-primary" style={{ flex: 1 }} onClick={() => openModuleInCenter("converter")}>
                      <FileType size={14} /> Convertir Offline
                    </button>
                    <button className="btn-primary" style={{ flex: 1 }} onClick={() => openModuleInCenter("files")}>
                      <FolderKanban size={14} /> Renombrar / Disco
                    </button>
                    {droppedFiles.length > 0 && (
                      <button className="btn-ghost" style={{ padding: "5px 8px" }} onClick={() => setDroppedFiles([])}>
                        <Trash2 size={13} /> Vaciar lista
                      </button>
                    )}
                  </div>
                </div>
              )}

              {activeTab === "system" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%", justifyContent: "space-between" }}>
                  <div className="sys-bars-row">
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 3 }}>
                        <span className="muted">CPU</span>
                        <strong className="mono">{snapshot.cpu_percent.toFixed(0)}%</strong>
                      </div>
                      <div className="meter-track">
                        <div
                          className={`meter-fill ${snapshot.cpu_percent > 80 ? "meter-fill-danger" : ""}`}
                          style={{ transform: `scaleX(${Math.min(1, snapshot.cpu_percent / 100)})` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 3 }}>
                        <span className="muted">RAM</span>
                        <strong className="mono">
                          {snapshot.ram_used_gb}/{snapshot.ram_total_gb} GB
                        </strong>
                      </div>
                      <div className="meter-track">
                        <div
                          className={`meter-fill ${snapshot.ram_percent > 85 ? "meter-fill-warn" : ""}`}
                          style={{ transform: `scaleX(${Math.min(1, snapshot.ram_percent / 100)})` }}
                        />
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="pill">
                      <BatteryCharging size={12} /> {liveState.power.battery_percent}%
                    </span>
                    {snapshot.disks[0] && (
                      <span className="pill">
                        {snapshot.disks[0].mount_point} {snapshot.disks[0].free_gb} GB libres
                      </span>
                    )}
                    {btBatteries.map((b) => (
                      <span key={b.name} className="pill" title="Batería del dispositivo Bluetooth">
                        <Bluetooth size={12} /> {b.name} {b.percent}%
                      </span>
                    ))}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
                    {PROFILES.map((p) => (
                      <button
                        key={p.id}
                        className={`profile-tile ${activeProfile === p.id ? "active" : ""}`}
                        style={{ padding: "7px 8px" }}
                        onClick={() => handleSelectProfile(p.id)}
                      >
                        <div style={{ fontSize: 11.5, fontWeight: 650 }}>{p.label}</div>
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button className="btn-primary" style={{ fontSize: 11, padding: "5px 10px" }} onClick={handleQuickPurgeRam}>
                      <MemoryStick size={12} /> Depurar RAM
                    </button>
                    <button className="btn-ghost" style={{ fontSize: 11, padding: "5px 9px" }} onClick={() => openModuleInCenter("settings")}>
                      <Settings size={12} /> Config
                    </button>
                    <button
                      className="topbar-btn topbar-btn-restore"
                      style={{ marginLeft: "auto", fontSize: 11 }}
                      onClick={() => openModuleInCenter("restore")}
                    >
                      <Power size={12} /> Restaurar Win11
                    </button>
                  </div>
                </div>
              )}

              {activeTab === "calendar" && (
                <div className="agenda-grid">
                  <div>
                    <div className="cal-head">
                      <button
                        className="island-tab-btn"
                        style={{ padding: "2px 6px" }}
                        onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))}
                      >
                        <ChevronLeft size={13} />
                      </button>
                      <span>{viewMonth.toLocaleDateString("es-ES", { month: "long", year: "numeric" })}</span>
                      <div style={{ display: "flex", gap: 2 }}>
                        <button
                          className="island-tab-btn"
                          style={{ padding: "2px 6px", fontSize: 10.5 }}
                          onClick={() => {
                            const t = new Date();
                            setViewMonth(new Date(t.getFullYear(), t.getMonth(), 1));
                            setSelectedDate(ymd(t));
                          }}
                        >
                          Hoy
                        </button>
                        <button
                          className="island-tab-btn"
                          style={{ padding: "2px 6px" }}
                          onClick={() => setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))}
                        >
                          <ChevronRight size={13} />
                        </button>
                      </div>
                    </div>
                    <div className="mini-cal-grid">
                      {WEEK_DAYS.map((d) => (
                        <span key={d} className="muted" style={{ fontSize: 10 }}>
                          {d}
                        </span>
                      ))}
                      {monthCells.map((day, idx) => {
                        if (day === null) return <span key={`e-${idx}`} />;
                        const dateStr = ymd(new Date(viewMonth.getFullYear(), viewMonth.getMonth(), day));
                        const classes = [
                          "mini-cal-day",
                          dateStr === ymd(now) ? "today" : "",
                          dateStr === selectedDate ? "selected" : "",
                        ]
                          .filter(Boolean)
                          .join(" ");
                        return (
                          <button key={dateStr} className={classes} onClick={() => setSelectedDate(dateStr)}>
                            {day}
                            {pendingByDate.has(dateStr) && <span className="dot" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 6, minHeight: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", gap: 5 }}>
                        <Bell size={12} /> {selectedDate.split("-").reverse().join("/")}
                      </span>
                      {weather && (
                        <span className="pill" style={{ padding: "2px 7px", fontSize: 10.5 }} title={`${weather.city}: ${weather.label}`}>
                          {renderWeatherIcon(weather.kind, 11)} {weather.tempC}°
                        </span>
                      )}
                      <span className="pill" style={{ padding: "2px 8px", fontSize: 10.5 }} title="Regla 20-20-20">
                        <Eye size={11} /> {pad2(ergoMins)}:{pad2(ergoSecs)}
                        <button
                          className="island-tab-btn"
                          style={{ padding: "0 3px" }}
                          onClick={() => setSecondsUntilBreak(WORK_CYCLE_SEC)}
                          title="Reiniciar 20-20-20"
                        >
                          <RotateCcw size={10} />
                        </button>
                        <button
                          className="island-tab-btn"
                          style={{ padding: "0 3px" }}
                          onClick={() => openModuleInCenter("ergo_break")}
                          title="Descansar 20 s ahora"
                        >
                          <Play size={10} />
                        </button>
                      </span>
                    </div>

                    <div className="reminder-list">
                      {dayReminders.length === 0 && (
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          Sin recordatorios este día. Añade uno abajo.
                        </div>
                      )}
                      {dayReminders.map((r) => (
                        <div key={r.id} className={`reminder-item ${r.done ? "done" : ""}`}>
                          <button className="island-tab-btn" style={{ padding: "2px 4px" }} onClick={() => toggleReminder(r.id)} title="Completar">
                            <Check size={12} />
                          </button>
                          <span className="reminder-time">{r.time}</span>
                          <span className="reminder-title">{r.title}</span>
                          <button className="island-tab-btn" style={{ padding: "2px 4px" }} onClick={() => deleteReminder(r.id)} title="Eliminar">
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="reminder-form">
                      <input type="time" value={remTime} onChange={(e) => setRemTime(e.target.value)} />
                      <input
                        type="text"
                        placeholder="Nuevo recordatorio…"
                        value={remTitle}
                        onChange={(e) => setRemTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") addReminder();
                        }}
                      />
                      <button className="btn-primary" style={{ padding: "5px 9px" }} onClick={addReminder} title="Añadir">
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "apps" && (
                <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", height: "100%", gap: 8 }}>
                  <div className="island-apps-grid">
                    <button className="island-app-tile" onClick={() => openModuleInCenter("launcher")}>
                      <Command size={16} />
                      <span>Alt+Espacio</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleInCenter("clipboard")}>
                      <Clipboard size={16} />
                      <span>Portapapeles ({clipboard.length})</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleInCenter("monitor")}>
                      <Activity size={16} />
                      <span>Monitor/RAM</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleInCenter("converter")}>
                      <FileType size={16} />
                      <span>Convertidor</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleInCenter("files")}>
                      <FolderKanban size={16} />
                      <span>Descargas</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleInCenter("ergonomics")}>
                      <Sliders size={16} />
                      <span>Layouts</span>
                    </button>
                    <button className="island-app-tile" onClick={() => api.launchAppTarget("explorer").catch(() => {})}>
                      <Folder size={16} />
                      <span>Explorador</span>
                    </button>
                    <button className="island-app-tile" onClick={() => api.launchAppTarget("terminal").catch(() => {})}>
                      <Terminal size={16} />
                      <span>Terminal</span>
                    </button>
                  </div>
                  {clipboard[0] && (
                    <button
                      className="list-card"
                      style={{ width: "100%", padding: "6px 10px", cursor: "pointer", textAlign: "left" }}
                      onClick={() => openModuleInCenter("clipboard")}
                    >
                      <span className="muted" style={{ fontSize: 11, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        Último copiado: <strong style={{ color: "var(--text-primary)" }}>{clipboard[0].preview}</strong>
                      </span>
                      <span className="pill" style={{ fontSize: 10, padding: "2px 7px" }}>Abrir</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {toast && <div className="island-toast">{toast}</div>}
    </>
  );

  const controlCenterContent = (
    <div className="overlay-drawer-body">
      <div className="island-nav">
        <span style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
          <SlidersHorizontal size={14} /> Centro de Control
        </span>
        <button className="island-tab-btn" style={{ padding: "4px 6px" }} onClick={closeOverlay} title="Cerrar">
          <X size={13} />
        </button>
      </div>
      <div className="cc-sliders">
        <div className="cc-slider-row">
          <button className="island-tab-btn" style={{ padding: "3px 5px" }} onClick={handleToggleMute} title="Silenciar">
            {isMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <input
            className="seek-slider"
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={isMuted ? 0 : volume}
            style={{ "--pct": `${(isMuted ? 0 : volume) * 100}%` } as CSSProperties}
            onChange={(e) => handleVolume(Number(e.target.value))}
          />
          <span className="mono muted" style={{ width: 34, textAlign: "right", fontSize: 11 }}>
            {Math.round((isMuted ? 0 : volume) * 100)}%
          </span>
        </div>
        <div className="cc-slider-row">
          <Sun size={14} style={{ margin: "0 5px", opacity: 0.8 }} />
          {brightness !== null ? (
            <>
              <input
                className="seek-slider"
                type="range"
                min={5}
                max={100}
                step={5}
                value={brightness}
                style={{ "--pct": `${brightness}%` } as CSSProperties}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setBrightness(val);
                  if (isTauriEnv()) api.setScreenBrightness(val).catch(() => {});
                }}
              />
              <span className="mono muted" style={{ width: 34, textAlign: "right", fontSize: 11 }}>
                {brightness}%
              </span>
            </>
          ) : (
            <span className="muted" style={{ fontSize: 11 }}>Brillo externo (monitor DDC/CI)</span>
          )}
        </div>
      </div>
      <div className="cc-tiles-grid">
        <button className="island-app-tile" onClick={() => api.launchAppTarget("ms-settings:network-wifi").catch(() => {})}>
          <Wifi size={15} />
          <span>Wi-Fi</span>
        </button>
        <button className="island-app-tile" onClick={() => api.launchAppTarget("ms-settings:bluetooth").catch(() => {})}>
          <Bluetooth size={15} />
          <span>Bluetooth</span>
        </button>
        <button
          className={`island-app-tile ${settings.doNotDisturb ? "is-active-tile" : ""}`}
          onClick={() => updateSettings({ ...settings, doNotDisturb: !settings.doNotDisturb })}
        >
          {settings.doNotDisturb ? <BellOff size={15} /> : <Bell size={15} />}
          <span>{settings.doNotDisturb ? "No Molestar" : "Alertas On"}</span>
        </button>
        <button
          className="island-app-tile"
          onClick={() => {
            closeOverlay();
            if (isTauriEnv()) api.launchScreenSnip().catch(() => {});
          }}
        >
          <Scissors size={15} />
          <span>Recorte</span>
        </button>
        <button
          className="island-app-tile"
          onClick={async () => {
            if (!isTauriEnv()) return;
            pushToast("🎯 Apunta al color (2s)...", 2000);
            try {
              const picked = await api.pickCursorColor(2000);
              setLastPickedColor(picked);
              pushToast(`🎨 Copiado: ${picked.hex}`, 3200);
            } catch {
              pushToast("Error al capturar color", 2200);
            }
          }}
        >
          {lastPickedColor ? (
            <span className="swatch" style={{ width: 15, height: 15, background: lastPickedColor.hex, borderRadius: "50%" }} />
          ) : (
            <Pipette size={15} />
          )}
          <span>{lastPickedColor ? lastPickedColor.hex : "Gotero"}</span>
        </button>
        <button className="island-app-tile" onClick={() => api.launchAppTarget("lock").catch(() => {})}>
          <Lock size={15} />
          <span>Bloquear</span>
        </button>
      </div>
    </div>
  );

  const contextMenuContent = contextTarget && (
    <div className="overlay-drawer-body">
      <div className="island-nav">
        <span style={{ fontSize: 13, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {contextTarget.app?.name || contextTarget.win?.title || contextTarget.win?.process_name}
        </span>
        <button className="island-tab-btn" style={{ padding: "4px 6px" }} onClick={closeOverlay} title="Cerrar">
          <X size={13} />
        </button>
      </div>
      <div className="cc-tiles-grid" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
        {contextTarget.win && (
          <>
            <button
              className="island-app-tile"
              onClick={() => {
                api.focusDockWindow(contextTarget.win!.hwnd).catch(() => {});
                closeOverlay();
              }}
            >
              <Play size={14} />
              <span>Enfocar ventana</span>
            </button>
            <button
              className="island-app-tile"
              onClick={() => {
                api.setDockWindowMinimized(contextTarget.win!.hwnd, !contextTarget.win!.is_minimized).catch(() => {});
                closeOverlay();
              }}
            >
              <ChevronDown size={14} />
              <span>{contextTarget.win.is_minimized ? "Restaurar" : "Minimizar"}</span>
            </button>
            <button
              className="island-app-tile"
              onClick={() => {
                api.closeDockWindow(contextTarget.win!.hwnd).catch(() => {});
                closeOverlay();
              }}
            >
              <X size={14} />
              <span>Cerrar ventana</span>
            </button>
          </>
        )}
        {(contextTarget.app?.target_path || contextTarget.win?.exe_path) && (
          <button
            className="island-app-tile"
            onClick={() => {
              const target = contextTarget.app?.target_path || contextTarget.win?.exe_path || "";
              if (target) api.launchAppTarget(target).catch(() => {});
              closeOverlay();
            }}
          >
            <Plus size={14} />
            <span>Nueva instancia</span>
          </button>
        )}
        {contextTarget.kind === "pinned" && contextTarget.app && (
          <button
            className="island-app-tile"
            onClick={() => {
              const target = contextTarget.app!.target_path;
              updateSettings({
                ...settings,
                customPinnedApps: settings.customPinnedApps.filter((a) => a.target_path.toLowerCase() !== target.toLowerCase()),
                unpinnedAppPaths: Array.from(new Set([...settings.unpinnedAppPaths, target])),
              });
              closeOverlay();
            }}
          >
            <PinOff size={14} />
            <span>Desanclar de la barra</span>
          </button>
        )}
        {contextTarget.kind === "running" && contextTarget.win?.exe_path && (
          <button
            className="island-app-tile"
            onClick={() => {
              const w = contextTarget.win!;
              const exePath = w.exe_path!;
              const name = w.process_name.replace(/\.exe$/i, "") || w.title.slice(0, 18);
              updateSettings({
                ...settings,
                unpinnedAppPaths: settings.unpinnedAppPaths.filter((p) => p.toLowerCase() !== exePath.toLowerCase()),
                customPinnedApps: [
                  ...settings.customPinnedApps.filter((a) => a.target_path.toLowerCase() !== exePath.toLowerCase()),
                  { name, target_path: exePath, icon_data_url: w.icon_data_url },
                ],
              });
              closeOverlay();
            }}
          >
            <Pin size={14} />
            <span>Anclar a la barra</span>
          </button>
        )}
      </div>
    </div>
  );

  if (unifiedMode) {
    return (
      <div
        className={`app-shell unified-viewport ${lowPowerActive ? "low-power-mode" : ""}`}
        style={shellStyle}
        onMouseLeave={() => {
          scheduleCollapseOnLeave();
          scheduleIslandIdle();
          setHoverPreview(null);
          if (drawerOverlay !== "none") {
            window.setTimeout(() => closeOverlay(), 650);
          }
        }}
        onPointerDown={() => {
          pointerDownRef.current = true;
          cancelUnifiedHideTimer();
          if (collapseTimerRef.current) {
            window.clearTimeout(collapseTimerRef.current);
            collapseTimerRef.current = null;
          }
        }}
      >
        {(expanded || drawerOverlay !== "none") && (
          <div
            className={`island-pill is-expanded edge-bottom unified-drawer ${ambientGlowClass} ${isCollapsing ? "is-collapsing" : ""}`}
            style={ambientGlowStyle}
            onMouseEnter={() => {
              if (expanded) expandIslandSmoothly();
            }}
          >
            {drawerOverlay === "control"
              ? controlCenterContent
              : drawerOverlay === "context"
                ? contextMenuContent
                : expandedIslandContent}
          </div>
        )}

        <div className="unified-bar-capsule">
          {/* Left: Start, Pinned Apps & Running Windows */}
          <div className="unified-bar-left">
            <button
              className="dock-btn dock-btn-start"
              onClick={() => openModuleInCenter("launcher")}
              title="Inicio y Buscador (Alt + Espacio)"
            >
              <Command size={16} />
            </button>
            {settings.barItems.quickApps && (
              effectivePinnedApps.length > 0 ? (
                effectivePinnedApps.map((app) => {
                  const matched = matchPinnedWindow(app, dockWindows);
                  return (
                    <button
                      key={app.target_path}
                      className={`dock-btn ${matched ? (matched.is_foreground ? "is-fg" : "is-pinned-running") : ""}`}
                      onClick={() => {
                        if (matched) api.focusDockWindow(matched.hwnd).catch(() => {});
                        else api.launchAppTarget(app.target_path).catch(() => {});
                      }}
                      onMouseEnter={() =>
                        showHoverPreview({
                          title: matched?.title || app.name,
                          process: matched?.process_name.replace(/\.exe$/i, "") || app.name,
                          hwnd: matched?.hwnd,
                        })
                      }
                      onMouseLeave={scheduleClearHoverPreview}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextTarget({ kind: "pinned", app, win: matched });
                        openOverlay("context");
                      }}
                      title={app.name}
                    >
                      {app.icon_data_url ? (
                        <img className="dock-exe-icon" src={app.icon_data_url} alt="" />
                      ) : (
                        <span style={{ fontSize: 11, fontWeight: 700 }}>
                          {app.name.slice(0, 2).toUpperCase()}
                        </span>
                      )}
                      {matched && <span className="dock-active-dot" />}
                    </button>
                  );
                })
              ) : (
                <>
                  <button
                    className="dock-btn"
                    onClick={() => api.launchAppTarget("explorer").catch(() => {})}
                    title="Explorador de Windows"
                  >
                    <Folder size={16} />
                  </button>
                  <button
                    className="dock-btn"
                    onClick={() => api.launchAppTarget("terminal").catch(() => {})}
                    title="Windows Terminal"
                  >
                    <Terminal size={16} />
                  </button>
                  <button
                    className="dock-btn"
                    onClick={() => api.launchAppTarget("browser").catch(() => {})}
                    title="Navegador web"
                  >
                    <Globe size={16} />
                  </button>
                </>
              )
            )}
            {settings.barItems.runningApps && (
              <>
                <span className="dock-sep" />
                <div className="dock-apps">
                  {dockWindows.length > 0 ? (
                    dockWindows.map((w) => {
                      const shortName = w.process_name.replace(/\.exe$/i, "") || w.title.slice(0, 2);
                      return (
                        <button
                          key={w.hwnd}
                          className={`dock-btn ${w.is_foreground ? "is-fg" : ""} ${w.is_minimized ? "is-min" : ""}`}
                          onClick={() => api.focusDockWindow(w.hwnd).catch(() => {})}
                          onMouseEnter={() =>
                            showHoverPreview({
                              title: w.title || shortName,
                              process: shortName,
                              hwnd: w.hwnd,
                            })
                          }
                          onMouseLeave={scheduleClearHoverPreview}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setContextTarget({ kind: "running", win: w });
                            openOverlay("context");
                          }}
                          title={`${w.title}${shortName ? ` · ${shortName}` : ""}`}
                        >
                          {w.icon_data_url ? (
                            <img className="dock-exe-icon" src={w.icon_data_url} alt="" />
                          ) : (
                            <span style={{ fontSize: 11, fontWeight: 700 }}>
                              {shortName.slice(0, 2).toUpperCase()}
                            </span>
                          )}
                          <span className="dock-active-dot" />
                        </button>
                      );
                    })
                  ) : (
                    <span className="dock-empty-hint">Escritorio limpio</span>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Center: Dynamic Island Pill integrated into the capsule */}
          <div
            role="button"
            tabIndex={0}
            className={`unified-island-center ${ambientGlowClass} ${expanded ? "is-open" : ""} ${islandIdle && !expanded && !toast && !hoverPreview ? "is-island-idle" : ""}`}
            style={ambientGlowStyle}
            onMouseEnter={() => {
              if (hoverClearTimerRef.current) {
                window.clearTimeout(hoverClearTimerRef.current);
                hoverClearTimerRef.current = null;
              }
              wakeUnifiedIsland();
              if (!hoverPreview) expandIslandSmoothly();
            }}
            onMouseLeave={() => {
              if (hoverPreview) scheduleClearHoverPreview();
              scheduleIslandIdle();
            }}
            onClick={() => {
              wakeUnifiedIsland();
              if (drawerOverlay !== "none") closeOverlay();
              if (expanded) {
                setPinnedOpen(false);
                collapseIslandSmoothly(true);
              } else {
                expandIslandSmoothly();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                wakeUnifiedIsland();
                if (expanded) {
                  setPinnedOpen(false);
                  collapseIslandSmoothly(true);
                } else {
                  expandIslandSmoothly();
                }
              }
            }}
            title="Isla Dinámica (clic o pasar cursor para expandir)"
          >
            <div className="island-compact-left">
              {media.has_session ? (
                thumb ? (
                  <div className="compact-logo-wrap">
                    <img className="mini-art" src={thumb} alt="" />
                    <AppLogoBadge brand={media.app_brand} size={15} />
                  </div>
                ) : (
                  <AppLogoBadge brand={media.app_brand} size={22} variant="cover" />
                )
              ) : (
                <span className="brand-orb" />
              )}
              {toast ? (
                <span className="island-compact-title compact-toast">{toast}</span>
              ) : hoverPreview ? (
                <span className="island-compact-title hover-preview-pill">
                  <span className="hover-preview-text">
                    {hoverPreview.title} <span className="muted">· {hoverPreview.process}</span>
                  </span>
                  {hoverPreview.hwnd !== undefined && (
                    <button
                      type="button"
                      className="inline-media-btn hover-close-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.closeDockWindow(hoverPreview.hwnd!).catch(() => {});
                        setHoverPreview(null);
                      }}
                      title="Cerrar ventana"
                    >
                      <X size={10} />
                    </button>
                  )}
                </span>
              ) : timerRemaining !== null ? (
                <span className="island-compact-title mono">
                  ⏱ {Math.floor(timerRemaining / 60)}:{pad2(timerRemaining % 60)}
                </span>
              ) : media.has_session ? (
                <>
                  <div className={`eq-bars ${media.is_playing ? "playing" : "paused"}`}>
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                  </div>
                  <span className="island-compact-title">{media.title}</span>
                </>
              ) : (
                <span className="island-compact-title">
                  {currentProfileMeta.label} · Isla
                </span>
              )}
            </div>

            <div className="island-compact-right">
              {media.has_session && (
                <div className="unified-inline-media" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="inline-media-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleMediaAction("prev");
                    }}
                    title="Anterior"
                  >
                    <SkipBack size={11} />
                  </button>
                  <button
                    type="button"
                    className="inline-media-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleMediaAction("play_pause");
                    }}
                    title={media.is_playing ? "Pausar" : "Reproducir"}
                  >
                    {media.is_playing ? <Pause size={11} /> : <Play size={11} />}
                  </button>
                  <button
                    type="button"
                    className="inline-media-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleMediaAction("next");
                    }}
                    title="Siguiente"
                  >
                    <SkipForward size={11} />
                  </button>
                </div>
              )}
              {lowPowerActive && <Zap size={12} />}
              <span className="muted mono compact-cpu" style={{ fontSize: 11 }}>
                {snapshot.cpu_percent.toFixed(0)}%
              </span>
              <div className="ring-wrap" title={`${liveState.power.battery_percent}%`}>
                <svg width="20" height="20" viewBox="0 0 20 20">
                  <circle className="ring-track" cx="10" cy="10" r={ringR} fill="none" strokeWidth="2.2" />
                  <circle
                    className={`ring-value ${liveState.power.is_charging ? "charging" : ""}`}
                    cx="10"
                    cy="10"
                    r={ringR}
                    fill="none"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeDasharray={ringCirc}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
              </div>
              {expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </div>
          </div>

          {/* Right: System Tray (Weather, Battery, Mute+Wheel, Control Center, Clock/Date, Settings) */}
          <div className="unified-bar-right">
            <span className="dock-sep" />
            {settings.barItems.weather && weather && (
              <span
                className="dock-tray-pill mono"
                title={`${weather.city}: ${weather.label} (${weather.tempC}°C)`}
              >
                {renderWeatherIcon(weather.kind, 13)}
                <span>{weather.tempC}°</span>
              </span>
            )}
            {settings.barItems.battery && liveState.power.has_battery && (
              <span
                className="dock-tray-pill mono"
                title={`${liveState.power.device_label} · ${liveState.power.battery_percent}%${liveState.power.is_charging ? " (Cargando)" : ""}`}
              >
                {liveState.power.is_charging ? <BatteryCharging size={13} /> : <Battery size={13} />}
                <span>{liveState.power.battery_percent}%</span>
              </span>
            )}
            {settings.barItems.volume && (
              <button
                className="dock-btn"
                onClick={handleToggleMute}
                onWheel={handleVolumeWheel}
                title={isMuted ? "Activar sonido (rueda para volumen)" : "Silenciar (rueda para volumen)"}
              >
                {isMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
            )}
            <button
              className={`dock-btn ${drawerOverlay === "control" ? "is-fg" : ""}`}
              onClick={() => (drawerOverlay === "control" ? closeOverlay() : openOverlay("control"))}
              title="Centro de Control (Brillo, Volumen, Wi-Fi, Gotero, Recorte)"
            >
              <SlidersHorizontal size={15} />
            </button>
            {settings.barItems.clock && (
              <div className="dock-clock-group" title="Hora y fecha del sistema">
                <span className="dock-clock mono">{timeFormatted}</span>
                <span className="dock-date mono">{shortDate}</span>
              </div>
            )}
            <button
              className="dock-btn"
              onClick={() => openModuleInCenter("settings")}
              title="Configuración de AetherShell"
            >
              <Settings size={15} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`app-shell island-viewport ${lowPowerActive ? "low-power-mode" : ""}`}
      style={shellStyle}
      onMouseEnter={expandIslandSmoothly}
      onMouseLeave={scheduleCollapseOnLeave}
      onPointerDown={() => {
        pointerDownRef.current = true;
        if (collapseTimerRef.current) {
          window.clearTimeout(collapseTimerRef.current);
          collapseTimerRef.current = null;
        }
      }}
    >
      <div
        className={`${pillClass} ${ambientGlowClass}`}
        style={ambientGlowStyle}
        onClick={() => {
          if (!expanded) expandIslandSmoothly();
        }}
      >
        {!expanded ? (
          <>
            <div className="island-compact-left">
              {media.has_session ? (
                thumb ? (
                  <div className="compact-logo-wrap">
                    <img className="mini-art" src={thumb} alt="" />
                    <AppLogoBadge brand={media.app_brand} size={15} />
                  </div>
                ) : (
                  <AppLogoBadge brand={media.app_brand} size={22} variant="cover" />
                )
              ) : (
                <span className="brand-orb" />
              )}
              {toast ? (
                <span className="island-compact-title compact-toast">{toast}</span>
              ) : timerRemaining !== null ? (
                <span className="island-compact-title mono">
                  ⏱ {Math.floor(timerRemaining / 60)}:{pad2(timerRemaining % 60)}
                </span>
              ) : media.has_session ? (
                <>
                  <div className={`eq-bars ${media.is_playing ? "playing" : "paused"}`}>
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                  </div>
                  <span className="island-compact-title">{media.title}</span>
                </>
              ) : (
                <span className="island-compact-title">
                  {timeFormatted} · {currentProfileMeta.label}
                </span>
              )}
            </div>

            <div className="island-compact-right">
              {lowPowerActive && <Zap size={12} />}
              <span className="muted mono compact-cpu" style={{ fontSize: 11 }}>
                {snapshot.cpu_percent.toFixed(0)}%
              </span>
              <div className="ring-wrap" title={`${liveState.power.battery_percent}%`}>
                <svg width="20" height="20" viewBox="0 0 20 20">
                  <circle className="ring-track" cx="10" cy="10" r={ringR} fill="none" strokeWidth="2.2" />
                  <circle
                    className={`ring-value ${liveState.power.is_charging ? "charging" : ""}`}
                    cx="10"
                    cy="10"
                    r={ringR}
                    fill="none"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeDasharray={ringCirc}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
              </div>
              {settings.edge === "bottom" ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </div>
          </>
        ) : (
          expandedIslandContent
        )}
      </div>
    </div>
  );
}

export default App;
