import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  Activity,
  BatteryCharging,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Command,
  Cpu,
  Eye,
  FileType,
  Folder,
  FolderKanban,
  Grid,
  MemoryStick,
  Music,
  Pause,
  Pin,
  Play,
  Power,
  RotateCcw,
  Settings,
  SkipBack,
  SkipForward,
  Sliders,
  Terminal,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { api, getWindowRole, isTauriEnv, pickFiles, safeListen } from "./lib/tauri";
import type {
  AppSettings,
  ClipboardEntry,
  IslandLiveState,
  IslandTab,
  ModuleId,
  ProfileId,
  ProfileMeta,
  RamPurgeReport,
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

const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  glassOpacity: 0.72,
  autoPurgeRam: false,
  tabOrder: ["media", "dropzone", "system", "calendar", "apps"],
  hiddenTabs: [],
};

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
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

const PROFILES: ProfileMeta[] = [
  {
    id: "work",
    label: "Trabajo",
    subtitle: "Telemetría activa · Regla 20-20-20",
    telemetryMs: 2500,
    ergoActive: true,
  },
  {
    id: "focus",
    label: "Enfoque",
    subtitle: "Mínimo ruido · Telemetría suave",
    telemetryMs: 5000,
    ergoActive: true,
  },
  {
    id: "game",
    label: "Juego",
    subtitle: "Pausa animaciones · Eco RAM",
    telemetryMs: 12000,
    ergoActive: false,
  },
  {
    id: "meeting",
    label: "Reunión",
    subtitle: "Silencia pausas en llamadas",
    telemetryMs: 4500,
    ergoActive: false,
  },
];

const INITIAL_SNAPSHOT: SystemSnapshot = {
  cpu_percent: 8.0,
  ram_used_gb: 6.1,
  ram_total_gb: 16.0,
  ram_percent: 38.0,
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
  },
  power: {
    has_battery: true,
    battery_percent: 85,
    is_charging: false,
    device_label: "Windows 11",
  },
};

const WORK_CYCLE_SEC = 20 * 60;
const BREAK_SEC = 20;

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
    taskbar_hidden: true,
    fast_boot_enabled: false,
    launched_fast_boot: false,
    fullscreen_or_game_detected: false,
  });
  const [snapshot, setSnapshot] = useState<SystemSnapshot>(INITIAL_SNAPSHOT);
  const [liveState, setLiveState] = useState<IslandLiveState>(INITIAL_LIVE);
  const [clipboard, setClipboard] = useState<ClipboardEntry[]>([]);
  const [droppedFiles, setDroppedFiles] = useState<string[]>([]);
  const [purgeToast, setPurgeToast] = useState<string | null>(null);

  // Instant Spotlight timer inside Island
  const [customTimerSec, setCustomTimerSec] = useState<number | null>(null);

  // 20-20-20 Ergonomics state
  const [secondsUntilBreak, setSecondsUntilBreak] = useState(WORK_CYCLE_SEC);
  const [ergoEnabled, setErgoEnabled] = useState(true);
  const [breakRemaining, setBreakRemaining] = useState<number | null>(null);
  const [breaksCompleted, setBreaksCompleted] = useState(0);

  // Spotlight window active module
  const [spotlightModule, setSpotlightModule] = useState<
    ModuleId | "restore" | "ergo_break"
  >("launcher");
  const [spotlightFiles, setSpotlightFiles] = useState<string[]>([]);

  const collapseTimerRef = useRef<number | null>(null);
  const retractTimerRef = useRef<number | null>(null);
  const lastAutoPurgeRef = useRef<number>(0);

  const currentProfileMeta = useMemo(
    () => PROFILES.find((p) => p.id === activeProfile) ?? PROFILES[0],
    [activeProfile]
  );

  const lowPowerActive = fullscreenBusy || activeProfile === "game";

  const visibleTabs = useMemo(() => {
    const list = settings.tabOrder.filter((t) => !settings.hiddenTabs.includes(t));
    return list.length > 0 ? list : (["media"] as IslandTab[]);
  }, [settings.tabOrder, settings.hiddenTabs]);

  useEffect(() => {
    if (!visibleTabs.includes(activeTab)) {
      setActiveTab(visibleTabs[0]);
    }
  }, [visibleTabs, activeTab]);

  // Apply pure black / light theme and glass opacity CSS variables
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", settings.theme);
    document.documentElement.style.setProperty("--glass-alpha", String(settings.glassOpacity));
  }, [settings.theme, settings.glassOpacity]);

  const updateSettings = useCallback((next: AppSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
    if (isTauriEnv()) {
      api.syncShellEvent("aether://settings-changed", next).catch(() => {});
    }
  }, []);

  // Sync settings, profile, and instant timers across windows
  useEffect(() => {
    let unlistenSettings: (() => void) | undefined;
    let unlistenTimer: (() => void) | undefined;
    let unlistenOpenSpotlight: (() => void) | undefined;

    safeListen<AppSettings>("aether://settings-changed", (next) => {
      setSettings(next);
    }).then((fn) => {
      unlistenSettings = fn;
    });

    safeListen<number>("aether://start-timer", (secs) => {
      if (typeof secs === "number" && secs > 0) {
        setCustomTimerSec(secs);
      }
    }).then((fn) => {
      unlistenTimer = fn;
    });

    if (windowRole === "spotlight") {
      safeListen<{ module: string; dropped_files: string[] }>(
        "aether://open-spotlight",
        (payload) => {
          setSpotlightModule((payload.module as ModuleId | "restore" | "ergo_break") || "launcher");
          setSpotlightFiles(payload.dropped_files ?? []);
          if (payload.module === "ergo_break") {
            setBreakRemaining(BREAK_SEC);
          }
        }
      ).then((fn) => {
        unlistenOpenSpotlight = fn;
      });
    }

    return () => {
      unlistenSettings?.();
      unlistenTimer?.();
      unlistenOpenSpotlight?.();
    };
  }, [windowRole]);

  // Live clock
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Close centered spotlight window on Escape
  useEffect(() => {
    if (windowRole !== "spotlight") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        api.closeSpotlight().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [windowRole]);

  // Custom timer countdown
  useEffect(() => {
    if (customTimerSec === null) return;
    const id = window.setInterval(() => {
      setCustomTimerSec((prev) => {
        if (prev === null || prev <= 1) return null;
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [customTimerSec !== null]);

  // Load initial status & clipboard
  useEffect(() => {
    if (!isTauriEnv()) return;
    api.getShellStatus().then(setShellStatus).catch(() => {});
    api.getClipboardHistory().then(setClipboard).catch(() => {});
    if (windowRole === "main") {
      api.getIslandLive().then(setLiveState).catch(() => {});
    }
  }, [windowRole]);

  // Native OS file drag-and-drop onto the top-notch Dynamic Island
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
  }, [windowRole]);

  // Listen to backend Tauri events
  useEffect(() => {
    let unlistenPower: (() => void) | undefined;
    let unlistenClip: (() => void) | undefined;

    safeListen<boolean>("aether://power-mode", (busy) => {
      setFullscreenBusy(busy);
    }).then((fn) => {
      unlistenPower = fn;
    });

    safeListen<ClipboardEntry>("aether://clipboard-updated", () => {
      api.getClipboardHistory().then(setClipboard).catch(() => {});
    }).then((fn) => {
      unlistenClip = fn;
    });

    return () => {
      unlistenPower?.();
      unlistenClip?.();
    };
  }, []);

  // Poll telemetry & live SMTC/battery state (main Island window)
  useEffect(() => {
    if (!isTauriEnv() || windowRole !== "main") return;
    let cancelled = false;

    const refresh = () => {
      if (lowPowerActive && !expanded) return;
      api
        .getSystemSnapshot()
        .then((s) => {
          if (cancelled) return;
          setSnapshot(s);
          const nowMs = Date.now();
          if (
            settings.autoPurgeRam &&
            s.ram_percent >= 82 &&
            nowMs - lastAutoPurgeRef.current > 180_000
          ) {
            lastAutoPurgeRef.current = nowMs;
            api.purgeRam().catch(() => {});
          }
        })
        .catch(() => {});
      api
        .getIslandLive()
        .then((live) => {
          if (!cancelled) setLiveState(live);
        })
        .catch(() => {});
    };

    refresh();
    const timer = window.setInterval(refresh, currentProfileMeta.telemetryMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [currentProfileMeta.telemetryMs, lowPowerActive, expanded, windowRole, settings.autoPurgeRam]);

  // 20-20-20 timer loop (main Island window)
  useEffect(() => {
    if (windowRole !== "main" || !ergoEnabled || !currentProfileMeta.ergoActive || lowPowerActive) {
      return;
    }

    const timer = window.setInterval(() => {
      setSecondsUntilBreak((prev) => {
        if (prev <= 1) {
          if (isTauriEnv()) {
            api.openSpotlightModule("ergo_break").catch(() => {});
          }
          return WORK_CYCLE_SEC;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [windowRole, ergoEnabled, currentProfileMeta.ergoActive, lowPowerActive]);

  // 20s break countdown inside Spotlight window
  useEffect(() => {
    if (windowRole !== "spotlight" || spotlightModule !== "ergo_break" || breakRemaining === null) {
      return;
    }
    const id = window.setInterval(() => {
      setBreakRemaining((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          setBreaksCompleted((c) => c + 1);
          api.closeSpotlight().catch(() => {});
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [windowRole, spotlightModule, breakRemaining]);

  const expandIslandSmoothly = () => {
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    if (retractTimerRef.current) {
      window.clearTimeout(retractTimerRef.current);
      retractTimerRef.current = null;
    }
    setIsCollapsing(false);
    if (!expanded) {
      if (isTauriEnv()) {
        api.setIslandGeometry("expanded").catch(() => {});
      }
      setExpanded(true);
    }
  };

  const collapseIslandSmoothly = () => {
    if (!expanded) return;
    setIsCollapsing(true);
    retractTimerRef.current = window.setTimeout(() => {
      setExpanded(false);
      setIsCollapsing(false);
      if (isTauriEnv()) {
        api.setIslandGeometry("compact").catch(() => {});
      }
    }, 230);
  };

  const handleMouseLeaveIsland = () => {
    if (pinnedOpen) return;
    collapseTimerRef.current = window.setTimeout(() => {
      collapseIslandSmoothly();
    }, 340);
  };

  const handleSelectProfile = useCallback(async (id: ProfileId) => {
    setActiveProfile(id);
    if (isTauriEnv()) {
      await api.setProfilePowerMode(id).catch(() => {});
    }
  }, []);

  const handleToggleTaskbar = async () => {
    const nextHide = !shellStatus.taskbar_hidden;
    if (isTauriEnv()) {
      const hidden = await api.toggleTaskbarHidden(nextHide);
      setShellStatus((s) => ({ ...s, taskbar_hidden: hidden }));
    }
  };

  const handleToggleFastBoot = async () => {
    const next = !shellStatus.fast_boot_enabled;
    if (isTauriEnv()) {
      const enabled = await api.setFastBootMode(next);
      setShellStatus((s) => ({ ...s, fast_boot_enabled: enabled }));
    }
  };

  const handleMediaAction = async (action: "play_pause" | "next" | "prev") => {
    if (!isTauriEnv()) return;
    await api.controlMedia(action).catch(() => {});
    window.setTimeout(() => {
      api.getIslandLive().then(setLiveState).catch(() => {});
    }, 180);
  };

  const handleQuickPurgeRam = async () => {
    if (!isTauriEnv()) return;
    const rep: RamPurgeReport = await api.purgeRam();
    setPurgeToast(`RAM depurada: -${rep.freed_mb} MB (${rep.after_used_gb} GB usados)`);
    window.setTimeout(() => setPurgeToast(null), 4000);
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
      api.openSpotlightModule(mod, droppedFiles).catch(() => {});
    } else {
      setSpotlightModule(mod);
    }
    setPinnedOpen(false);
    collapseIslandSmoothly();
  };

  const timeFormatted = now.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const ergoMins = Math.floor(secondsUntilBreak / 60);
  const ergoSecs = secondsUntilBreak % 60;

  const calendarDays = useMemo(() => {
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<number | null> = Array(startOffset).fill(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    return cells;
  }, [now.getFullYear(), now.getMonth()]);

  const ringR = 7.5;
  const ringCirc = 2 * Math.PI * ringR;
  const ringOffset = ringCirc * (1 - liveState.power.battery_percent / 100);

  const tabMeta: Record<IslandTab, { label: string; icon: JSX.Element }> = {
    media: { label: "Música", icon: <Music size={12} /> },
    dropzone: {
      label: droppedFiles.length > 0 ? `Dropzone (${droppedFiles.length})` : "Dropzone",
      icon: <Upload size={12} />,
    },
    system: { label: "Sistema", icon: <Cpu size={12} /> },
    calendar: { label: "Agenda", icon: <Calendar size={12} /> },
    apps: { label: "Módulos", icon: <Grid size={12} /> },
  };

  /* =====================================================================
     WINDOW 2: CENTERED TRANSPARENT SPOTLIGHT & MODULE DRAWERS
     ===================================================================== */
  if (windowRole === "spotlight") {
    const closeCenter = () => {
      if (isTauriEnv()) {
        api.closeSpotlight().catch(() => {});
      }
    };

    const switchSpotlightModule = async (mod: ModuleId | "restore" | "ergo_break") => {
      if (isTauriEnv()) {
        await api.openSpotlightModule(mod, spotlightFiles);
      } else {
        setSpotlightModule(mod);
      }
    };

    return (
      <div className={`island-viewport ${lowPowerActive ? "low-power-mode" : ""}`}>
        <Suspense fallback={null}>
          {spotlightModule === "launcher" && (
            <LauncherModal
              onClose={closeCenter}
              onOpenModule={(m) => switchSpotlightModule(m)}
              onSelectProfile={handleSelectProfile}
              onToggleTheme={() =>
                updateSettings({
                  ...settings,
                  theme: settings.theme === "dark" ? "light" : "dark",
                })
              }
              onRequestRestoreWin11={() => switchSpotlightModule("restore")}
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

          {spotlightModule === "converter" && (
            <ConverterModal initialFiles={spotlightFiles} onClose={closeCenter} />
          )}

          {spotlightModule === "files" && (
            <FilesModal initialFiles={spotlightFiles} onClose={closeCenter} />
          )}

          {spotlightModule === "ergonomics" && (
            <ErgonomicsModal
              secondsUntilBreak={secondsUntilBreak}
              ergoEnabled={ergoEnabled}
              breaksCompleted={breaksCompleted}
              onToggleErgo={() => setErgoEnabled((v) => !v)}
              onResetErgo={() => setSecondsUntilBreak(WORK_CYCLE_SEC)}
              onStartBreakNow={() => {
                setBreakRemaining(BREAK_SEC);
                switchSpotlightModule("ergo_break");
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
              onRequestRestoreWin11={() => switchSpotlightModule("restore")}
              onClose={closeCenter}
            />
          )}
        </Suspense>

        {spotlightModule === "ergo_break" && (
          <div className="modal-backdrop">
            <div
              className="modal-panel"
              style={{
                alignItems: "center",
                justifyContent: "center",
                padding: 28,
                textAlign: "center",
                gap: 12,
              }}
            >
              <Eye size={40} color="var(--accent-cyan)" />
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
                  <span className="mono">Shell_TrayWnd</span>), eliminará{" "}
                  <span className="mono">--fast-boot</span> y cerrará AetherShell limpiamente.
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

  /* =====================================================================
     WINDOW 1: FLUSH TOP-NOTCH DYNAMIC ISLAND
     ===================================================================== */
  return (
    <div className={`island-viewport ${lowPowerActive ? "low-power-mode" : ""}`}>
      <div
        className={`island-pill ${expanded ? "is-expanded" : "is-compact"} ${isCollapsing ? "is-collapsing" : ""}`}
        onMouseEnter={expandIslandSmoothly}
        onMouseLeave={handleMouseLeaveIsland}
        onClick={() => {
          if (!expanded) expandIslandSmoothly();
        }}
      >
        {!expanded ? (
          <>
            <div className="island-compact-left">
              <span className="brand-orb" />
              {customTimerSec !== null ? (
                <span className="island-compact-title mono" style={{ color: "var(--accent-cyan)" }}>
                  ⏱ {Math.floor(customTimerSec / 60)}:
                  {String(customTimerSec % 60).padStart(2, "0")}
                </span>
              ) : liveState.media.has_session ? (
                <>
                  <div className={`eq-bars ${liveState.media.is_playing ? "playing" : "paused"}`}>
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                    <span className="eq-bar" />
                  </div>
                  <span className="island-compact-title">{liveState.media.title}</span>
                </>
              ) : (
                <span className="island-compact-title">
                  {timeFormatted} · {currentProfileMeta.label}
                </span>
              )}
            </div>

            <div className="island-compact-right">
              {lowPowerActive && <Zap size={12} color="#fbbf24" />}
              <span className="muted mono" style={{ fontSize: 11 }}>
                {snapshot.cpu_percent.toFixed(0)}%
              </span>
              <div className="ring-wrap" title={`${liveState.power.battery_percent}%`}>
                <svg width="20" height="20" viewBox="0 0 20 20">
                  <circle
                    cx="10"
                    cy="10"
                    r={ringR}
                    fill="none"
                    stroke="rgba(34, 211, 238, 0.22)"
                    strokeWidth="2.2"
                  />
                  <circle
                    cx="10"
                    cy="10"
                    r={ringR}
                    fill="none"
                    stroke={liveState.power.is_charging ? "#10b981" : "var(--accent-cyan)"}
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeDasharray={ringCirc}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
              </div>
              <ChevronDown size={13} color="var(--text-secondary)" />
            </div>
          </>
        ) : (
          <>
            <div className="island-nav">
              <div className="island-tabs">
                {visibleTabs.map((t) => (
                  <button
                    key={t}
                    className={`island-tab-btn ${activeTab === t ? "active" : ""}`}
                    onClick={() => setActiveTab(t)}
                  >
                    {tabMeta[t].icon} {tabMeta[t].label}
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
                  className="island-tab-btn"
                  style={{
                    padding: "4px 6px",
                    color: pinnedOpen ? "var(--accent-cyan)" : undefined,
                  }}
                  onClick={() => setPinnedOpen((p) => !p)}
                  title={pinnedOpen ? "Desfijar isla" : "Mantener isla abierta"}
                >
                  <Pin size={12} />
                </button>
                <button
                  className="island-tab-btn"
                  style={{ padding: "4px 6px" }}
                  onClick={() => {
                    setPinnedOpen(false);
                    collapseIslandSmoothly();
                  }}
                  title="Contraer"
                >
                  <ChevronUp size={13} />
                </button>
              </div>
            </div>

            <div className="island-content" key={activeTab}>
              {activeTab === "media" && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    height: "100%",
                  }}
                >
                  <div className="island-media-row">
                    <div className="island-art">
                      <Music size={22} color="var(--accent-cyan)" />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 14.5,
                          fontWeight: 700,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {liveState.media.has_session
                          ? liveState.media.title
                          : "Sin reproducción activa"}
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {liveState.media.has_session
                          ? `${liveState.media.artist} · ${liveState.media.source_app}`
                          : "Reproduce música o video en Windows"}
                      </div>
                    </div>
                    <div
                      className={`eq-bars ${liveState.media.is_playing ? "playing" : "paused"}`}
                      style={{ height: 18 }}
                    >
                      <span className="eq-bar" />
                      <span className="eq-bar" />
                      <span className="eq-bar" />
                      <span className="eq-bar" />
                    </div>
                  </div>

                  <div className="island-media-controls">
                    <button
                      className="media-ctrl-btn"
                      onClick={() => handleMediaAction("prev")}
                      title="Anterior"
                    >
                      <SkipBack size={15} />
                    </button>
                    <button
                      className="media-ctrl-btn primary"
                      onClick={() => handleMediaAction("play_pause")}
                      title="Reproducir / Pausar"
                    >
                      {liveState.media.is_playing ? <Pause size={17} /> : <Play size={17} />}
                    </button>
                    <button
                      className="media-ctrl-btn"
                      onClick={() => handleMediaAction("next")}
                      title="Siguiente"
                    >
                      <SkipForward size={15} />
                    </button>
                  </div>
                </div>
              )}

              {activeTab === "dropzone" && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    height: "100%",
                    justifyContent: "space-between",
                  }}
                >
                  <div
                    className="dropzone-box"
                    style={{ padding: "14px 12px" }}
                    onClick={handlePickDropzoneFiles}
                  >
                    <div style={{ fontWeight: 650, fontSize: 13 }}>
                      {droppedFiles.length > 0
                        ? `${droppedFiles.length} archivo(s) listos en Dropzone`
                        : "Suelta archivos aquí o haz clic para cargar"}
                    </div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                      Convierte offline o renombra en lote
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="btn-primary"
                      style={{ flex: 1 }}
                      onClick={() => openModuleInCenter("converter")}
                    >
                      <FileType size={14} /> Convertir Offline
                    </button>
                    <button
                      className="btn-primary"
                      style={{ flex: 1 }}
                      onClick={() => openModuleInCenter("files")}
                    >
                      <FolderKanban size={14} /> Renombrar / Disco
                    </button>
                    {droppedFiles.length > 0 && (
                      <button
                        className="btn-ghost"
                        onClick={() => setDroppedFiles([])}
                        title="Vaciar lista"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {activeTab === "system" && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    height: "100%",
                    justifyContent: "space-between",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <span className="pill pill-cyan">
                      CPU {snapshot.cpu_percent.toFixed(0)}% · RAM {snapshot.ram_used_gb}/
                      {snapshot.ram_total_gb} GB
                    </span>
                    <span className="pill">
                      <BatteryCharging size={12} color="#10b981" />{" "}
                      {liveState.power.battery_percent}%
                    </span>
                  </div>

                  {purgeToast ? (
                    <div className="pill pill-cyan" style={{ justifyContent: "center" }}>
                      {purgeToast}
                    </div>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
                      {PROFILES.map((p) => (
                        <button
                          key={p.id}
                          className={`profile-tile ${activeProfile === p.id ? "active" : ""}`}
                          style={{ padding: "8px 8px" }}
                          onClick={() => handleSelectProfile(p.id)}
                        >
                          <div style={{ fontSize: 12, fontWeight: 650 }}>{p.label}</div>
                        </button>
                      ))}
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      className="btn-primary"
                      style={{ fontSize: 11, padding: "5px 10px" }}
                      onClick={handleQuickPurgeRam}
                    >
                      <MemoryStick size={12} /> Depurar RAM
                    </button>
                    <button
                      className="btn-ghost"
                      style={{ fontSize: 11, padding: "5px 9px" }}
                      onClick={() => openModuleInCenter("settings")}
                    >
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
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1.15fr 1fr",
                    gap: 14,
                    alignItems: "center",
                    height: "100%",
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: "var(--accent-cyan)",
                        marginBottom: 4,
                        textTransform: "capitalize",
                      }}
                    >
                      {now.toLocaleDateString("es-ES", { month: "long", year: "numeric" })}
                    </div>
                    <div className="mini-cal-grid">
                      {["L", "M", "X", "J", "V", "S", "D"].map((d) => (
                        <span key={d} className="muted" style={{ fontSize: 10 }}>
                          {d}
                        </span>
                      ))}
                      {calendarDays.map((day, idx) => (
                        <span
                          key={idx}
                          className={`mini-cal-day ${day === now.getDate() ? "today" : ""}`}
                        >
                          {day ?? ""}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 650,
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <Eye size={13} color="var(--accent-cyan)" /> Regla 20-20-20
                    </div>
                    <div className="hero-time" style={{ fontSize: "1.65rem" }}>
                      {String(ergoMins).padStart(2, "0")}:{String(ergoSecs).padStart(2, "0")}
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className="btn-primary"
                        style={{ padding: "5px 9px", fontSize: 11 }}
                        onClick={() => openModuleInCenter("ergo_break")}
                      >
                        Descansar 20s
                      </button>
                      <button
                        className="btn-ghost"
                        style={{ padding: "5px 8px", fontSize: 11 }}
                        onClick={() => setSecondsUntilBreak(WORK_CYCLE_SEC)}
                      >
                        <RotateCcw size={11} />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "apps" && (
                <div className="island-apps-grid">
                  <button
                    className="island-app-tile"
                    onClick={() => openModuleInCenter("launcher")}
                  >
                    <Command size={16} color="var(--accent-cyan)" />
                    <span>Alt+Espacio</span>
                  </button>
                  <button
                    className="island-app-tile"
                    onClick={() => openModuleInCenter("clipboard")}
                  >
                    <Clipboard size={16} color="var(--accent-cyan)" />
                    <span>Portapapeles</span>
                  </button>
                  <button
                    className="island-app-tile"
                    onClick={() => openModuleInCenter("monitor")}
                  >
                    <Activity size={16} color="var(--accent-teal)" />
                    <span>Monitor/RAM</span>
                  </button>
                  <button
                    className="island-app-tile"
                    onClick={() => openModuleInCenter("converter")}
                  >
                    <FileType size={16} color="var(--accent-cyan)" />
                    <span>Convertidor</span>
                  </button>
                  <button className="island-app-tile" onClick={() => openModuleInCenter("files")}>
                    <FolderKanban size={16} color="var(--accent-teal)" />
                    <span>Descargas</span>
                  </button>
                  <button
                    className="island-app-tile"
                    onClick={() => openModuleInCenter("ergonomics")}
                  >
                    <Sliders size={16} color="var(--accent-cyan)" />
                    <span>Layouts</span>
                  </button>
                  <button
                    className="island-app-tile"
                    onClick={() => api.launchAppTarget("explorer").catch(() => {})}
                  >
                    <Folder size={16} color="var(--accent-cyan)" />
                    <span>Explorador</span>
                  </button>
                  <button
                    className="island-app-tile"
                    onClick={() => api.launchAppTarget("terminal").catch(() => {})}
                  >
                    <Terminal size={16} color="var(--accent-cyan)" />
                    <span>Terminal</span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default App;
