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
  Music,
  Pause,
  Pin,
  Play,
  Power,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sliders,
  Terminal,
  Trash2,
  Upload,
  Zap,
} from "lucide-react";
import { api, isTauriEnv, pickFiles, safeListen } from "./lib/tauri";
import type {
  ClipboardEntry,
  IslandLiveState,
  IslandMode,
  IslandTab,
  ModuleId,
  ProfileId,
  ProfileMeta,
  ShellIntegrationStatus,
  SystemSnapshot,
} from "./types";

const LauncherModal = lazy(() => import("./components/LauncherModal"));
const ClipboardModal = lazy(() => import("./components/ClipboardModal"));
const MonitorModal = lazy(() => import("./components/MonitorModal"));
const ConverterModal = lazy(() => import("./components/ConverterModal"));
const FilesModal = lazy(() => import("./components/FilesModal"));
const ErgonomicsModal = lazy(() => import("./components/ErgonomicsModal"));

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
  const [now, setNow] = useState(() => new Date());
  const [expanded, setExpanded] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<IslandTab>("media");
  const [activeProfile, setActiveProfile] = useState<ProfileId>("work");
  const [activeModule, setActiveModule] = useState<ModuleId | null>(null);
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

  // 20-20-20 Ergonomics state
  const [secondsUntilBreak, setSecondsUntilBreak] = useState(WORK_CYCLE_SEC);
  const [ergoEnabled, setErgoEnabled] = useState(true);
  const [breakRemaining, setBreakRemaining] = useState<number | null>(null);
  const [breaksCompleted, setBreaksCompleted] = useState(0);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);

  const collapseTimerRef = useRef<number | null>(null);

  const currentProfileMeta = useMemo(
    () => PROFILES.find((p) => p.id === activeProfile) ?? PROFILES[0],
    [activeProfile]
  );

  const lowPowerActive = fullscreenBusy || activeProfile === "game";

  // Determine exact Island window geometry mode
  const islandMode: IslandMode =
    activeModule !== null || breakRemaining !== null || showRestoreConfirm
      ? "drawer"
      : expanded
        ? "expanded"
        : "compact";

  useEffect(() => {
    if (!isTauriEnv()) return;
    api.setIslandGeometry(islandMode).catch(() => {});
  }, [islandMode]);

  // Live clock
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Load initial status & clipboard
  useEffect(() => {
    if (!isTauriEnv()) return;
    api.getShellStatus().then(setShellStatus).catch(() => {});
    api.getClipboardHistory().then(setClipboard).catch(() => {});
    api.getIslandLive().then(setLiveState).catch(() => {});
  }, []);

  // Native OS file drag-and-drop onto the floating Island
  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setExpanded(true);
          setActiveTab("dropzone");
        } else if (event.payload.type === "drop") {
          const paths = event.payload.paths ?? [];
          if (paths.length > 0) {
            setDroppedFiles((prev) => Array.from(new Set([...prev, ...paths])));
            setExpanded(true);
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
  }, []);

  // Listen to backend Tauri events
  useEffect(() => {
    let unlistenLauncher: (() => void) | undefined;
    let unlistenPower: (() => void) | undefined;
    let unlistenClip: (() => void) | undefined;

    safeListen<void>("aether://toggle-launcher", () => {
      setActiveModule((prev) => (prev === "launcher" ? null : "launcher"));
    }).then((fn) => {
      unlistenLauncher = fn;
    });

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
      unlistenLauncher?.();
      unlistenPower?.();
      unlistenClip?.();
    };
  }, []);

  // In-window Alt+Space fallback shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.code === "Space") {
        e.preventDefault();
        setActiveModule((prev) => (prev === "launcher" ? null : "launcher"));
      } else if (e.key === "Escape" && activeModule === null && expanded) {
        setPinnedOpen(false);
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeModule, expanded]);

  // Poll telemetry & live SMTC/battery state (paused automatically in Game / Fullscreen)
  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;

    const refresh = () => {
      if (lowPowerActive && activeModule !== "monitor" && !expanded) return;
      api
        .getSystemSnapshot()
        .then((s) => {
          if (!cancelled) setSnapshot(s);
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
  }, [currentProfileMeta.telemetryMs, lowPowerActive, activeModule, expanded]);

  // 20-20-20 timer loop
  useEffect(() => {
    if (!ergoEnabled || !currentProfileMeta.ergoActive || lowPowerActive) return;

    const timer = window.setInterval(() => {
      if (breakRemaining !== null) {
        setBreakRemaining((prev) => {
          if (prev === null) return null;
          if (prev <= 1) {
            setBreaksCompleted((c) => c + 1);
            setSecondsUntilBreak(WORK_CYCLE_SEC);
            return null;
          }
          return prev - 1;
        });
      } else {
        setSecondsUntilBreak((prev) => {
          if (prev <= 1) {
            setBreakRemaining(BREAK_SEC);
            return 0;
          }
          return prev - 1;
        });
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [ergoEnabled, currentProfileMeta.ergoActive, lowPowerActive, breakRemaining]);

  const handleMouseEnterIsland = () => {
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
    setExpanded(true);
  };

  const handleMouseLeaveIsland = () => {
    if (pinnedOpen || islandMode === "drawer") return;
    collapseTimerRef.current = window.setTimeout(() => {
      setExpanded(false);
    }, 320);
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
    } else {
      setShellStatus((s) => ({ ...s, taskbar_hidden: nextHide }));
    }
  };

  const handleToggleFastBoot = async () => {
    const next = !shellStatus.fast_boot_enabled;
    if (isTauriEnv()) {
      const enabled = await api.setFastBootMode(next);
      setShellStatus((s) => ({ ...s, fast_boot_enabled: enabled }));
    } else {
      setShellStatus((s) => ({ ...s, fast_boot_enabled: next }));
    }
  };

  const handleMediaAction = async (action: "play_pause" | "next" | "prev") => {
    if (!isTauriEnv()) return;
    await api.controlMedia(action).catch(() => {});
    window.setTimeout(() => {
      api.getIslandLive().then(setLiveState).catch(() => {});
    }, 180);
  };

  const handlePickDropzoneFiles = async () => {
    const picked = await pickFiles(true);
    if (picked.length > 0) {
      setDroppedFiles((prev) => Array.from(new Set([...prev, ...picked])));
      setPinnedOpen(true);
    }
  };

  const openModuleDrawer = (mod: ModuleId) => {
    setActiveModule(mod);
  };

  const closeModuleDrawer = () => {
    setActiveModule(null);
    if (!pinnedOpen) setExpanded(false);
  };

  const timeFormatted = now.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const ergoMins = Math.floor(secondsUntilBreak / 60);
  const ergoSecs = secondsUntilBreak % 60;

  // Mini Calendar Matrix
  const calendarDays = useMemo(() => {
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstDay = new Date(year, month, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<number | null> = Array(startOffset).fill(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    return cells;
  }, [now.getFullYear(), now.getMonth()]);

  // Battery SVG ring geometry
  const ringR = 8;
  const ringCirc = 2 * Math.PI * ringR;
  const ringOffset = ringCirc * (1 - liveState.power.battery_percent / 100);

  return (
    <div className={`island-viewport ${lowPowerActive ? "low-power-mode" : ""}`}>
      {/* Floating Dynamic Island (Compact & Expanded) */}
      {islandMode !== "drawer" && (
        <div
          className={`island-pill ${expanded ? "is-expanded" : "is-compact"}`}
          onMouseEnter={handleMouseEnterIsland}
          onMouseLeave={handleMouseLeaveIsland}
          onClick={() => {
            if (!expanded) setExpanded(true);
          }}
        >
          {!expanded ? (
            /* COMPACT PILL */
            <>
              <div className="island-compact-left">
                <span className="brand-orb" />
                {liveState.media.has_session ? (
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
                {lowPowerActive && <Zap size={13} color="#fbbf24" />}
                <span className="muted mono" style={{ fontSize: 11 }}>
                  {snapshot.cpu_percent.toFixed(0)}%
                </span>
                <div className="ring-wrap" title={`${liveState.power.battery_percent}%`}>
                  <svg width="22" height="22" viewBox="0 0 22 22">
                    <circle
                      cx="11"
                      cy="11"
                      r={ringR}
                      fill="none"
                      stroke="rgba(34, 211, 238, 0.2)"
                      strokeWidth="2.4"
                    />
                    <circle
                      cx="11"
                      cy="11"
                      r={ringR}
                      fill="none"
                      stroke={liveState.power.is_charging ? "#10b981" : "#22d3ee"}
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeDasharray={ringCirc}
                      strokeDashoffset={ringOffset}
                    />
                  </svg>
                </div>
                <ChevronDown size={13} color="#94a8bd" />
              </div>
            </>
          ) : (
            /* EXPANDED DYNAMIC ISLAND */
            <>
              <div className="island-nav">
                <div className="island-tabs">
                  <button
                    className={`island-tab-btn ${activeTab === "media" ? "active" : ""}`}
                    onClick={() => setActiveTab("media")}
                  >
                    <Music size={12} /> Música
                  </button>
                  <button
                    className={`island-tab-btn ${activeTab === "dropzone" ? "active" : ""}`}
                    onClick={() => setActiveTab("dropzone")}
                  >
                    <Upload size={12} /> Dropzone
                    {droppedFiles.length > 0 && ` (${droppedFiles.length})`}
                  </button>
                  <button
                    className={`island-tab-btn ${activeTab === "system" ? "active" : ""}`}
                    onClick={() => setActiveTab("system")}
                  >
                    <Cpu size={12} /> Sistema
                  </button>
                  <button
                    className={`island-tab-btn ${activeTab === "calendar" ? "active" : ""}`}
                    onClick={() => setActiveTab("calendar")}
                  >
                    <Calendar size={12} /> Agenda
                  </button>
                  <button
                    className={`island-tab-btn ${activeTab === "apps" ? "active" : ""}`}
                    onClick={() => setActiveTab("apps")}
                  >
                    <Grid size={12} /> Módulos
                  </button>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <button
                    className="island-tab-btn"
                    style={{
                      padding: "4px 7px",
                      color: pinnedOpen ? "#22d3ee" : undefined,
                    }}
                    onClick={() => setPinnedOpen((p) => !p)}
                    title={pinnedOpen ? "Desfijar isla" : "Mantener isla abierta"}
                  >
                    <Pin size={12} />
                  </button>
                  <button
                    className="island-tab-btn"
                    style={{ padding: "4px 7px" }}
                    onClick={() => {
                      setPinnedOpen(false);
                      setExpanded(false);
                    }}
                    title="Contraer"
                  >
                    <ChevronUp size={13} />
                  </button>
                </div>
              </div>

              <div className="island-content">
                {activeTab === "media" && (
                  <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", height: "100%" }}>
                    <div className="island-media-row">
                      <div className="island-art">
                        <Music size={24} color="#22d3ee" />
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 15, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {liveState.media.has_session ? liveState.media.title : "Sin reproducción activa"}
                        </div>
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          {liveState.media.has_session
                            ? `${liveState.media.artist} · ${liveState.media.source_app}`
                            : "Reproduce música o video en Windows para controlarlo aquí"}
                        </div>
                      </div>
                      <div className={`eq-bars ${liveState.media.is_playing ? "playing" : "paused"}`} style={{ height: 20 }}>
                        <span className="eq-bar" />
                        <span className="eq-bar" />
                        <span className="eq-bar" />
                        <span className="eq-bar" />
                      </div>
                    </div>

                    <div className="island-media-controls">
                      <button className="media-ctrl-btn" onClick={() => handleMediaAction("prev")} title="Anterior">
                        <SkipBack size={16} />
                      </button>
                      <button
                        className="media-ctrl-btn primary"
                        onClick={() => handleMediaAction("play_pause")}
                        title="Reproducir / Pausar"
                      >
                        {liveState.media.is_playing ? <Pause size={18} /> : <Play size={18} />}
                      </button>
                      <button className="media-ctrl-btn" onClick={() => handleMediaAction("next")} title="Siguiente">
                        <SkipForward size={16} />
                      </button>
                    </div>
                  </div>
                )}

                {activeTab === "dropzone" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%", justifyContent: "space-between" }}>
                    <div
                      className="dropzone-box"
                      style={{ padding: "14px 12px" }}
                      onClick={handlePickDropzoneFiles}
                    >
                      <div style={{ fontWeight: 650, fontSize: 13.5 }}>
                        {droppedFiles.length > 0
                          ? `${droppedFiles.length} archivo(s) listos en Dropzone`
                          : "Suelta archivos aquí o haz clic para cargar"}
                      </div>
                      <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                        Convierte offline o renombra en lote sin salir de tu escritorio
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 8, justifyContent: "space-between" }}>
                      <button
                        className="btn-primary"
                        style={{ flex: 1 }}
                        onClick={() => openModuleDrawer("converter")}
                      >
                        <FileType size={14} /> Convertir Offline
                      </button>
                      <button
                        className="btn-primary"
                        style={{ flex: 1 }}
                        onClick={() => openModuleDrawer("files")}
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
                  <div style={{ display: "flex", flexDirection: "column", gap: 9, height: "100%", justifyContent: "space-between" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span className="pill pill-cyan">
                        CPU {snapshot.cpu_percent.toFixed(0)}% · RAM {snapshot.ram_used_gb}/{snapshot.ram_total_gb} GB
                      </span>
                      <span className="pill">
                        <BatteryCharging size={12} color="#10b981" /> {liveState.power.battery_percent}% · {liveState.power.device_label}
                      </span>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
                      {PROFILES.map((p) => (
                        <button
                          key={p.id}
                          className={`profile-tile ${activeProfile === p.id ? "active" : ""}`}
                          style={{ padding: "8px 9px" }}
                          onClick={() => handleSelectProfile(p.id)}
                        >
                          <div style={{ fontSize: 12, fontWeight: 650 }}>{p.label}</div>
                        </button>
                      ))}
                    </div>

                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button className="btn-ghost" style={{ fontSize: 11, padding: "5px 9px" }} onClick={handleToggleTaskbar}>
                        {shellStatus.taskbar_hidden ? "Mostrar Barra Win11" : "Ocultar Barra Win11"}
                      </button>
                      <button className="btn-ghost" style={{ fontSize: 11, padding: "5px 9px" }} onClick={handleToggleFastBoot}>
                        --fast-boot: {shellStatus.fast_boot_enabled ? "ON" : "OFF"}
                      </button>
                      <button
                        className="topbar-btn topbar-btn-restore"
                        style={{ marginLeft: "auto", fontSize: 11 }}
                        onClick={() => setShowRestoreConfirm(true)}
                      >
                        <Power size={12} /> Restaurar Win11
                      </button>
                    </div>
                  </div>
                )}

                {activeTab === "calendar" && (
                  <div style={{ display: "grid", gridTemplateColumns: "1.15fr 1fr", gap: 14, alignItems: "center", height: "100%" }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: "#22d3ee", marginBottom: 4, textTransform: "capitalize" }}>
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

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 650, display: "flex", alignItems: "center", gap: 6 }}>
                        <Eye size={14} color="#22d3ee" /> Regla 20-20-20
                      </div>
                      <div className="hero-time" style={{ fontSize: "1.75rem" }}>
                        {String(ergoMins).padStart(2, "0")}:{String(ergoSecs).padStart(2, "0")}
                      </div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        Pausas completadas hoy: {breaksCompleted}
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          className="btn-primary"
                          style={{ padding: "5px 9px", fontSize: 11 }}
                          onClick={() => setBreakRemaining(BREAK_SEC)}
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
                    <button className="island-app-tile" onClick={() => openModuleDrawer("launcher")}>
                      <Command size={17} color="#22d3ee" />
                      <span>Lanzador</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleDrawer("clipboard")}>
                      <Clipboard size={17} color="#22d3ee" />
                      <span>Portapapeles</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleDrawer("monitor")}>
                      <Activity size={17} color="#14b8a6" />
                      <span>Monitor</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleDrawer("converter")}>
                      <FileType size={17} color="#22d3ee" />
                      <span>Convertidor</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleDrawer("files")}>
                      <FolderKanban size={17} color="#14b8a6" />
                      <span>Descargas/Disco</span>
                    </button>
                    <button className="island-app-tile" onClick={() => openModuleDrawer("ergonomics")}>
                      <Sliders size={17} color="#22d3ee" />
                      <span>Layouts</span>
                    </button>
                    <button className="island-app-tile" onClick={() => api.launchAppTarget("explorer").catch(() => {})}>
                      <Folder size={17} color="#38bdf8" />
                      <span>Explorador</span>
                    </button>
                    <button className="island-app-tile" onClick={() => api.launchAppTarget("terminal").catch(() => {})}>
                      <Terminal size={17} color="#38bdf8" />
                      <span>Terminal</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Lazy-Loaded Module Drawers */}
      <Suspense fallback={null}>
        {activeModule === "launcher" && (
          <LauncherModal
            onClose={closeModuleDrawer}
            onOpenModule={(m) => setActiveModule(m)}
            onSelectProfile={handleSelectProfile}
            onRequestRestoreWin11={() => {
              setActiveModule(null);
              setShowRestoreConfirm(true);
            }}
          />
        )}

        {activeModule === "clipboard" && (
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
            onClose={closeModuleDrawer}
          />
        )}

        {activeModule === "monitor" && (
          <MonitorModal
            snapshot={snapshot}
            profiles={PROFILES}
            activeProfile={activeProfile}
            onSelectProfile={handleSelectProfile}
            onClose={closeModuleDrawer}
          />
        )}

        {activeModule === "converter" && (
          <ConverterModal initialFiles={droppedFiles} onClose={closeModuleDrawer} />
        )}

        {activeModule === "files" && (
          <FilesModal initialFiles={droppedFiles} onClose={closeModuleDrawer} />
        )}

        {activeModule === "ergonomics" && (
          <ErgonomicsModal
            secondsUntilBreak={secondsUntilBreak}
            ergoEnabled={ergoEnabled}
            breaksCompleted={breaksCompleted}
            onToggleErgo={() => setErgoEnabled((v) => !v)}
            onResetErgo={() => setSecondsUntilBreak(WORK_CYCLE_SEC)}
            onStartBreakNow={() => {
              setActiveModule(null);
              setBreakRemaining(BREAK_SEC);
            }}
            onClose={closeModuleDrawer}
          />
        )}
      </Suspense>

      {/* 20-20-20 Eye Break Overlay */}
      {breakRemaining !== null && (
        <div className="modal-backdrop">
          <div className="modal-panel" style={{ alignItems: "center", justifyContent: "center", padding: 32, textAlign: "center", gap: 14 }}>
            <Eye size={44} color="#22d3ee" />
            <h2 style={{ margin: 0, fontSize: 24 }}>Descanso visual 20-20-20</h2>
            <p className="muted" style={{ maxWidth: 420, fontSize: 14 }}>
              Mira un objeto a unos 6 metros de distancia y parpadea suavemente.
            </p>
            <div className="hero-time" style={{ fontSize: "3.2rem" }}>
              {breakRemaining}s
            </div>
            <button
              className="btn-ghost"
              onClick={() => {
                setBreakRemaining(null);
                setSecondsUntilBreak(WORK_CYCLE_SEC);
              }}
            >
              Omitir descanso
            </button>
          </div>
        </div>
      )}

      {/* Safe Restore Win11 Confirmation */}
      {showRestoreConfirm && (
        <div className="modal-backdrop" onClick={() => setShowRestoreConfirm(false)}>
          <div
            className="modal-panel"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 480, maxHeight: 260 }}
          >
            <div className="modal-header">
              <strong style={{ fontSize: 15 }}>Restaurar todo como estaba antes</strong>
            </div>
            <div className="modal-body">
              <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
                Esta acción volverá a mostrar la barra de tareas clásica de Windows 11
                (<span className="mono">Shell_TrayWnd</span>), eliminará el registro de arranque{" "}
                <span className="mono">--fast-boot</span> y cerrará AetherShell limpiamente sin
                modificar archivos del sistema.
              </p>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button className="btn-ghost" onClick={() => setShowRestoreConfirm(false)}>
                  Cancelar
                </button>
                <button
                  className="topbar-btn topbar-btn-restore"
                  style={{ padding: "8px 14px" }}
                  onClick={async () => {
                    if (isTauriEnv()) {
                      await api.restoreWindowsShell();
                    } else {
                      setShowRestoreConfirm(false);
                    }
                  }}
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

export default App;
