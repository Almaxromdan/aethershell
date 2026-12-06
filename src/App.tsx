import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Clipboard,
  Clock,
  Command,
  Copy,
  Cpu,
  Eye,
  FileType,
  Folder,
  FolderKanban,
  Pause,
  Play,
  Power,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  Sliders,
  Terminal,
  Zap,
} from "lucide-react";
import { api, isTauriEnv, safeListen } from "./lib/tauri";
import type {
  ClipboardEntry,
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
    subtitle: "Menos ruido visual · Telemetría suave",
    telemetryMs: 5000,
    ergoActive: true,
  },
  {
    id: "game",
    label: "Juego",
    subtitle: "Pausa animaciones y telemetría · Eco RAM",
    telemetryMs: 12000,
    ergoActive: false,
  },
  {
    id: "meeting",
    label: "Reunión",
    subtitle: "Silencia pausas visuales en llamadas",
    telemetryMs: 4500,
    ergoActive: false,
  },
];

const INITIAL_SNAPSHOT: SystemSnapshot = {
  cpu_percent: 8.4,
  ram_used_gb: 6.2,
  ram_total_gb: 16.0,
  ram_percent: 38.8,
  health_label: "Óptimo · Equipo fluido y fresco",
  health_level: "optimal",
  disks: [{ name: "Windows", mount_point: "C:\\", total_gb: 476, free_gb: 194, used_percent: 59 }],
  top_processes: [],
};

const WORK_CYCLE_SEC = 20 * 60;
const BREAK_SEC = 20;

export function App() {
  const [now, setNow] = useState(() => new Date());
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
  const [clipboard, setClipboard] = useState<ClipboardEntry[]>([]);

  // 20-20-20 Ergonomics state
  const [secondsUntilBreak, setSecondsUntilBreak] = useState(WORK_CYCLE_SEC);
  const [ergoEnabled, setErgoEnabled] = useState(true);
  const [breakRemaining, setBreakRemaining] = useState<number | null>(null);
  const [breaksCompleted, setBreaksCompleted] = useState(0);

  // Restore confirmation dialog
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);

  const currentProfileMeta = useMemo(
    () => PROFILES.find((p) => p.id === activeProfile) ?? PROFILES[0],
    [activeProfile]
  );

  const lowPowerActive = fullscreenBusy || activeProfile === "game";

  // Live clock
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Load initial shell status & clipboard
  useEffect(() => {
    if (!isTauriEnv()) return;
    api.getShellStatus().then(setShellStatus).catch(() => {});
    api.getClipboardHistory().then(setClipboard).catch(() => {});
  }, []);

  // Listen to backend Tauri events (Alt+Space, Power Mode, Clipboard updates)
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
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Telemetry polling (paused/throttled automatically in Game / Fullscreen mode)
  useEffect(() => {
    if (!isTauriEnv()) return;

    let cancelled = false;
    const fetchOnce = () => {
      if (lowPowerActive && activeModule !== "monitor") return;
      api
        .getSystemSnapshot()
        .then((s) => {
          if (!cancelled) setSnapshot(s);
        })
        .catch(() => {});
    };

    fetchOnce();
    const timer = window.setInterval(fetchOnce, currentProfileMeta.telemetryMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [currentProfileMeta.telemetryMs, lowPowerActive, activeModule]);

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

  const handleConfirmRestoreWin11 = async () => {
    if (isTauriEnv()) {
      await api.restoreWindowsShell();
    } else {
      setShowRestoreConfirm(false);
    }
  };

  const handleCopyPlain = async (text: string) => {
    if (isTauriEnv()) {
      await api.copyPlainText(text);
      const list = await api.getClipboardHistory();
      setClipboard(list);
    } else {
      await navigator.clipboard?.writeText(text);
    }
  };

  const timeFormatted = now.toLocaleTimeString("es-ES", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const dateFormatted = now.toLocaleDateString("es-ES", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  const ergoMins = Math.floor(secondsUntilBreak / 60);
  const ergoSecs = secondsUntilBreak % 60;
  const ergoProgress = 1 - secondsUntilBreak / WORK_CYCLE_SEC;

  return (
    <div className={`aether-desktop ${lowPowerActive ? "low-power-mode" : ""}`}>
      {/* Minimalist Top Bar */}
      <header className="topbar">
        <div className="topbar-group">
          <div className="brand-mark">
            <span className="brand-orb" />
            <span>AetherShell</span>
          </div>
          <span className="pill pill-cyan">{currentProfileMeta.label}</span>
          {lowPowerActive && (
            <span className="pill pill-warn">
              <Zap size={12} /> Modo Eco / Juego activo
            </span>
          )}
        </div>

        <div className="topbar-group">
          <span className="pill">
            <Cpu size={13} color="#22d3ee" /> CPU {snapshot.cpu_percent.toFixed(0)}% · RAM{" "}
            {snapshot.ram_percent.toFixed(0)}%
          </span>
          <span className="topbar-clock">{timeFormatted}</span>
          <button
            className="topbar-btn"
            onClick={() => setActiveModule("launcher")}
            title="Lanzador inteligente (Alt + Espacio)"
          >
            <Search size={13} color="#22d3ee" />
            <span>Alt + Espacio</span>
          </button>
          <button
            className="topbar-btn topbar-btn-restore"
            onClick={() => setShowRestoreConfirm(true)}
            title="Devolver la barra clásica de Windows 11 y salir limpio"
          >
            <Power size={13} />
            <span>Restaurar Win11</span>
          </button>
        </div>
      </header>

      {/* Modular Desktop Widgets */}
      <main className="widgets-stage">
        {/* Widget 1: Clock & 20-20-20 Ergonomics Timer */}
        <section className="widget-card col-span-5">
          <div className="widget-header">
            <div className="widget-title">
              <Clock size={15} /> Reloj y Ergonomía 20-20-20
            </div>
            <button
              className="btn-ghost"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={() => setActiveModule("ergonomics")}
            >
              Layouts y stats
            </button>
          </div>

          <div>
            <div className="hero-time">{timeFormatted}</div>
            <div className="hero-date" style={{ textTransform: "capitalize" }}>
              {dateFormatted}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Eye size={14} color="#22d3ee" /> Descanso visual en{" "}
                <strong className="mono">
                  {String(ergoMins).padStart(2, "0")}:{String(ergoSecs).padStart(2, "0")}
                </strong>
              </span>
              <span className="muted">{breaksCompleted} hoy</span>
            </div>
            <div className="meter-track">
              <div
                className="meter-fill"
                style={{ transform: `scaleX(${Math.max(0.03, ergoProgress)})` }}
              />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className="btn-ghost"
                style={{ padding: "5px 10px", fontSize: 11.5 }}
                onClick={() => setErgoEnabled((v) => !v)}
              >
                {ergoEnabled ? <Pause size={12} /> : <Play size={12} />}
                {ergoEnabled ? "Pausar" : "Reanudar"}
              </button>
              <button
                className="btn-ghost"
                style={{ padding: "5px 10px", fontSize: 11.5 }}
                onClick={() => setSecondsUntilBreak(WORK_CYCLE_SEC)}
              >
                <RotateCcw size={12} /> Reiniciar
              </button>
              <button
                className="btn-primary"
                style={{ padding: "5px 10px", fontSize: 11.5, marginLeft: "auto" }}
                onClick={() => setBreakRemaining(BREAK_SEC)}
              >
                Descansar 20s
              </button>
            </div>
          </div>
        </section>

        {/* Widget 2: Profile Selector & Safe Windows 11 Integration */}
        <section className="widget-card col-span-7">
          <div className="widget-header">
            <div className="widget-title">
              <Sliders size={15} /> Selector de Perfiles e Integración Segura
            </div>
            <span className="pill">
              <ShieldCheck size={13} color="#10b981" /> Reversible sin tocar archivos de sistema
            </span>
          </div>

          <div className="profile-grid">
            {PROFILES.map((prof) => (
              <button
                key={prof.id}
                className={`profile-tile ${activeProfile === prof.id ? "active" : ""}`}
                onClick={() => handleSelectProfile(prof.id)}
              >
                <div className="profile-tile-name">
                  <span>{prof.label}</span>
                  {activeProfile === prof.id && (
                    <span className="pill pill-cyan" style={{ fontSize: 10, padding: "2px 7px" }}>
                      Activo
                    </span>
                  )}
                </div>
                <div className="profile-tile-sub">{prof.subtitle}</div>
              </button>
            ))}
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button className="btn-ghost" onClick={handleToggleTaskbar}>
              {shellStatus.taskbar_hidden
                ? "Barra Win11 oculta (Mostrar)"
                : "Barra Win11 visible (Ocultar)"}
            </button>
            <button className="btn-ghost" onClick={handleToggleFastBoot}>
              {shellStatus.fast_boot_enabled
                ? "Inicio --fast-boot: Activado"
                : "Activar inicio --fast-boot"}
            </button>
          </div>
        </section>

        {/* Widget 3: System Health */}
        <section className="widget-card col-span-6">
          <div className="widget-header">
            <div className="widget-title">
              <Activity size={15} /> Salud del Sistema
            </div>
            <button
              className="btn-ghost"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={() => setActiveModule("monitor")}
            >
              Ver procesos
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <strong style={{ fontSize: 15 }}>{snapshot.health_label}</strong>
            <span className="pill pill-cyan">
              {snapshot.disks[0] ? `${snapshot.disks[0].free_gb} GB libres en ${snapshot.disks[0].mount_point}` : "SSD listo"}
            </span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginBottom: 6 }}>
                <span className="muted">Procesador</span>
                <strong>{snapshot.cpu_percent.toFixed(1)}%</strong>
              </div>
              <div className="meter-track">
                <div
                  className={`meter-fill ${snapshot.cpu_percent > 80 ? "meter-fill-danger" : ""}`}
                  style={{ transform: `scaleX(${Math.min(1, snapshot.cpu_percent / 100)})` }}
                />
              </div>
            </div>
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginBottom: 6 }}>
                <span className="muted">Memoria RAM</span>
                <strong>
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
        </section>

        {/* Widget 4: Quick Clipboard & Dropzone */}
        <section className="widget-card col-span-6">
          <div className="widget-header">
            <div className="widget-title">
              <Clipboard size={15} /> Portapapeles y Dropzone Rápido
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                className="btn-ghost"
                style={{ padding: "4px 9px", fontSize: 11.5 }}
                onClick={() => setActiveModule("clipboard")}
              >
                Historial
              </button>
              <button
                className="btn-primary"
                style={{ padding: "4px 10px", fontSize: 11.5 }}
                onClick={() => setActiveModule("files")}
              >
                Dropzone / Disco
              </button>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {clipboard.slice(0, 2).map((entry) => (
              <div key={entry.id} className="list-card" style={{ padding: "8px 12px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                  {entry.category === "color" && (
                    <span className="swatch" style={{ width: 18, height: 18, background: entry.content }} />
                  )}
                  <span
                    style={{
                      fontSize: 12.5,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {entry.preview}
                  </span>
                </div>
                <button
                  className="btn-ghost"
                  style={{ padding: "4px 8px", fontSize: 11 }}
                  onClick={() => handleCopyPlain(entry.content)}
                >
                  <Copy size={12} />
                </button>
              </div>
            ))}

            {clipboard.length === 0 && (
              <div className="muted" style={{ fontSize: 12.5 }}>
                Copia cualquier texto, enlace o #HEX para verlo aquí al instante.
              </div>
            )}
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <button
              className="btn-ghost"
              style={{ flex: 1 }}
              onClick={() => setActiveModule("converter")}
            >
              <FileType size={14} color="#22d3ee" /> Convertidor Offline
            </button>
            <button
              className="btn-ghost"
              style={{ flex: 1 }}
              onClick={() => setActiveModule("files")}
            >
              <FolderKanban size={14} color="#14b8a6" /> Organizar Descargas
            </button>
          </div>
        </section>
      </main>

      {/* macOS-style Frosted Bottom Dock */}
      <div className="dock-wrapper">
        <nav className="dock" aria-label="Dock de AetherShell">
          <button
            className={`dock-item ${activeModule === "launcher" ? "is-active" : ""}`}
            onClick={() => setActiveModule("launcher")}
          >
            <Command />
            <span className="dock-tooltip">Lanzador (Alt + Espacio)</span>
            <span className="dock-dot" />
          </button>

          <button
            className={`dock-item ${activeModule === "clipboard" ? "is-active" : ""}`}
            onClick={() => setActiveModule("clipboard")}
          >
            <Clipboard />
            <span className="dock-tooltip">Portapapeles Visual</span>
            <span className="dock-dot" />
          </button>

          <button
            className={`dock-item ${activeModule === "monitor" ? "is-active" : ""}`}
            onClick={() => setActiveModule("monitor")}
          >
            <Activity />
            <span className="dock-tooltip">Monitor de Sistema</span>
            <span className="dock-dot" />
          </button>

          <button
            className={`dock-item ${activeModule === "converter" ? "is-active" : ""}`}
            onClick={() => setActiveModule("converter")}
          >
            <FileType />
            <span className="dock-tooltip">Convertidor Offline</span>
            <span className="dock-dot" />
          </button>

          <button
            className={`dock-item ${activeModule === "files" ? "is-active" : ""}`}
            onClick={() => setActiveModule("files")}
          >
            <FolderKanban />
            <span className="dock-tooltip">Dropzone, Descargas y Disco</span>
            <span className="dock-dot" />
          </button>

          <button
            className={`dock-item ${activeModule === "ergonomics" ? "is-active" : ""}`}
            onClick={() => setActiveModule("ergonomics")}
          >
            <Eye />
            <span className="dock-tooltip">Ergonomía 20-20-20 y Layouts</span>
            <span className="dock-dot" />
          </button>

          <div className="dock-divider" />

          <button
            className="dock-item external"
            onClick={() => api.launchAppTarget("explorer").catch(() => {})}
          >
            <Folder />
            <span className="dock-tooltip">Explorador de Windows</span>
            <span className="dock-dot" />
          </button>

          <button
            className="dock-item external"
            onClick={() => api.launchAppTarget("terminal").catch(() => {})}
          >
            <Terminal />
            <span className="dock-tooltip">Windows Terminal</span>
            <span className="dock-dot" />
          </button>

          <button
            className="dock-item external"
            onClick={() => api.launchAppTarget("settings").catch(() => {})}
          >
            <Settings />
            <span className="dock-tooltip">Configuración Windows 11</span>
            <span className="dock-dot" />
          </button>
        </nav>
      </div>

      {/* Lazy-Loaded Modules */}
      <Suspense fallback={null}>
        {activeModule === "launcher" && (
          <LauncherModal
            onClose={() => setActiveModule(null)}
            onOpenModule={(m) => setActiveModule(m)}
            onSelectProfile={handleSelectProfile}
            onRequestRestoreWin11={() => setShowRestoreConfirm(true)}
          />
        )}

        {activeModule === "clipboard" && (
          <ClipboardModal
            entries={clipboard}
            onCopyPlain={handleCopyPlain}
            onTogglePin={async (id) => {
              if (isTauriEnv()) setClipboard(await api.toggleClipboardPin(id));
            }}
            onDelete={async (id) => {
              if (isTauriEnv()) setClipboard(await api.deleteClipboardItem(id));
            }}
            onClearUnpinned={async () => {
              if (isTauriEnv()) setClipboard(await api.clearClipboardUnpinned());
            }}
            onClose={() => setActiveModule(null)}
          />
        )}

        {activeModule === "monitor" && (
          <MonitorModal
            snapshot={snapshot}
            profiles={PROFILES}
            activeProfile={activeProfile}
            onSelectProfile={handleSelectProfile}
            onClose={() => setActiveModule(null)}
          />
        )}

        {activeModule === "converter" && (
          <ConverterModal onClose={() => setActiveModule(null)} />
        )}

        {activeModule === "files" && (
          <FilesModal onClose={() => setActiveModule(null)} />
        )}

        {activeModule === "ergonomics" && (
          <ErgonomicsModal
            secondsUntilBreak={secondsUntilBreak}
            ergoEnabled={ergoEnabled}
            breaksCompleted={breaksCompleted}
            onToggleErgo={() => setErgoEnabled((v) => !v)}
            onResetErgo={() => setSecondsUntilBreak(WORK_CYCLE_SEC)}
            onStartBreakNow={() => setBreakRemaining(BREAK_SEC)}
            onClose={() => setActiveModule(null)}
          />
        )}
      </Suspense>

      {/* 20-20-20 Eye Break Overlay */}
      {breakRemaining !== null && (
        <div className="ergo-overlay">
          <Eye size={44} color="#22d3ee" />
          <h2 style={{ margin: 0, fontSize: 26 }}>Descanso visual 20-20-20</h2>
          <p className="muted" style={{ maxWidth: 460, fontSize: 15 }}>
            Mira un objeto a unos 6 metros de distancia y parpadea suavemente.
          </p>
          <div className="hero-time" style={{ fontSize: "3.5rem" }}>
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
      )}

      {/* Safe Restore Win11 Confirmation */}
      {showRestoreConfirm && (
        <div className="modal-backdrop" onClick={() => setShowRestoreConfirm(false)}>
          <div
            className="modal-panel launcher-panel"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 480 }}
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
                  onClick={handleConfirmRestoreWin11}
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
