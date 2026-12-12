import React, { useEffect, useRef, useState } from "react";
import {
  Battery,
  BatteryCharging,
  Command,
  Folder,
  Globe,
  Settings,
  Terminal,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  api,
  cacheWindowIcons,
  isTauriEnv,
  matchPinnedWindow,
  mergePinnedApps,
  resolvePersonalizationVars,
  safeListen,
} from "../lib/tauri";
import type {
  AppSettings,
  BarItemsConfig,
  DockWindowItem,
  PinnedTaskbarApp,
  PowerBatteryInfo,
} from "../types";

interface FloatingDockProps {
  timeFormatted: string;
  isMuted: boolean;
  onToggleMute: () => void;
  onOpenModule: (mod: "launcher" | "settings" | "restore") => void;
}

const DEFAULT_BAR_ITEMS: BarItemsConfig = {
  quickApps: true,
  runningApps: true,
  battery: true,
  volume: true,
  weather: true,
  clock: true,
};

function readDockSettings(): {
  dockActive: boolean;
  barItems: BarItemsConfig;
  customPinnedApps: PinnedTaskbarApp[];
  unpinnedAppPaths: string[];
} {
  try {
    const raw = localStorage.getItem("aethershell.settings.v1");
    if (!raw) {
      return {
        dockActive: false,
        barItems: DEFAULT_BAR_ITEMS,
        customPinnedApps: [],
        unpinnedAppPaths: [],
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const dockEnabled = parsed.dockEnabled ?? true;
    const unifiedBar = parsed.unifiedBar ?? true;
    return {
      dockActive: dockEnabled && !unifiedBar,
      barItems: { ...DEFAULT_BAR_ITEMS, ...(parsed.barItems ?? {}) },
      customPinnedApps: Array.isArray(parsed.customPinnedApps) ? parsed.customPinnedApps : [],
      unpinnedAppPaths: Array.isArray(parsed.unpinnedAppPaths) ? parsed.unpinnedAppPaths : [],
    };
  } catch {
    return {
      dockActive: false,
      barItems: DEFAULT_BAR_ITEMS,
      customPinnedApps: [],
      unpinnedAppPaths: [],
    };
  }
}

export const FloatingDock: React.FC<FloatingDockProps> = ({
  timeFormatted,
  isMuted,
  onToggleMute,
  onOpenModule,
}) => {
  const initialCfg = useRef(readDockSettings());
  const [windows, setWindows] = useState<DockWindowItem[]>([]);
  const [pinnedApps, setPinnedApps] = useState<PinnedTaskbarApp[]>([]);
  const [power, setPower] = useState<PowerBatteryInfo | null>(null);
  const [dockActive, setDockActive] = useState<boolean>(initialCfg.current.dockActive);
  const [barItems, setBarItems] = useState<BarItemsConfig>(initialCfg.current.barItems);
  const [customPinned, setCustomPinned] = useState<PinnedTaskbarApp[]>(initialCfg.current.customPinnedApps);
  const [unpinnedPaths, setUnpinnedPaths] = useState<string[]>(initialCfg.current.unpinnedAppPaths);
  const volRef = useRef<number>(0.5);
  const iconCacheRef = useRef<Map<string, string>>(new Map());
  const lastWidthRef = useRef<number>(0);

  const effectivePinnedApps = mergePinnedApps(pinnedApps, customPinned, unpinnedPaths);

  useEffect(() => {
    if (!isTauriEnv()) return;
    api.getSystemVolume().then((v) => { volRef.current = v; }).catch(() => {});
    api
      .listPinnedTaskbarApps()
      .then((apps) => {
        if (Array.isArray(apps)) setPinnedApps(apps);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    safeListen<AppSettings>("aether://settings-changed", (next) => {
      setDockActive(Boolean(next?.dockEnabled) && !Boolean(next?.unifiedBar));
      if (next?.barItems) setBarItems({ ...DEFAULT_BAR_ITEMS, ...next.barItems });
      if (Array.isArray(next?.customPinnedApps)) setCustomPinned(next.customPinnedApps);
      if (Array.isArray(next?.unpinnedAppPaths)) setUnpinnedPaths(next.unpinnedAppPaths);
      if (next) {
        const vars = resolvePersonalizationVars(
          next.accentColor ?? "silver",
          next.fontFamily ?? "system",
          next.theme ?? "dark"
        );
        document.documentElement.style.setProperty("--accent", vars.accent);
        document.documentElement.style.setProperty("--accent-soft", vars.accentSoft);
        document.documentElement.style.setProperty("--font-sans", vars.fontSans);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  useEffect(() => {
    if (!isTauriEnv() || !dockActive) return;
    let cancelled = false;

    const pollWindows = () => {
      api
        .listDockWindows()
        .then((list) => {
          if (cancelled) return;
          const cached = cacheWindowIcons(list, iconCacheRef.current);
          setWindows(cached);
          const screenMax = Math.min(1680, Math.floor((window.screen?.availWidth || 1920) * 0.88));
          const pinnedWidth = Math.max(3, pinnedApps.length) * 38;
          const base = 270 + pinnedWidth;
          const appsWidth = cached.length > 0 ? cached.length * 42 : 110;
          const dynamicWidth = Math.min(screenMax, Math.max(520, base + appsWidth));
          if (dynamicWidth !== lastWidthRef.current) {
            lastWidthRef.current = dynamicWidth;
            api.resizeDockWindow(dynamicWidth).catch(() => {});
          }
        })
        .catch(() => {});
    };

    const pollPower = () => {
      api
        .getIslandLive()
        .then((live) => {
          if (!cancelled) setPower(live.power);
        })
        .catch(() => {});
    };

    pollWindows();
    pollPower();
    const winTimer = window.setInterval(pollWindows, 2000);
    const pwrTimer = window.setInterval(pollPower, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(winTimer);
      window.clearInterval(pwrTimer);
    };
  }, [dockActive, pinnedApps.length]);

  const shortDate = new Intl.DateTimeFormat("es-ES", {
    day: "2-digit",
    month: "2-digit",
  }).format(new Date());

  return (
    <div className="dock-viewport">
      <div className="bubble-dock">
        {/* Left: Start / Launcher & Quick Pinned Apps */}
        <button
          className="dock-btn dock-btn-start"
          onClick={() => onOpenModule("launcher")}
          title="Inicio y Buscador (Alt + Espacio)"
        >
          <Command size={16} />
        </button>
        {barItems.quickApps && (
          effectivePinnedApps.length > 0 ? (
            effectivePinnedApps.map((app) => {
              const matched = matchPinnedWindow(app, windows);
              return (
                <button
                  key={app.target_path}
                  className={`dock-btn ${matched ? (matched.is_foreground ? "is-fg" : "is-pinned-running") : ""}`}
                  onClick={() => {
                    if (matched) api.focusDockWindow(matched.hwnd).catch(() => {});
                    else api.launchAppTarget(app.target_path).catch(() => {});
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

        {barItems.runningApps && (
          <>
            <span className="dock-sep" />
            {/* Center: Live running Windows 11 apps with extracted .exe icons */}
            <div className="dock-apps">
              {windows.length > 0 ? (
                windows.map((w) => {
                  const shortName = w.process_name.replace(/\.exe$/i, "") || w.title.slice(0, 2);
                  return (
                    <button
                      key={w.hwnd}
                      className={`dock-btn ${w.is_foreground ? "is-fg" : ""} ${w.is_minimized ? "is-min" : ""}`}
                      onClick={() => api.focusDockWindow(w.hwnd).catch(() => {})}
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

        <span className="dock-sep" />

        {/* Right: System Tray (Battery, Mute, Clock/Date, Settings) */}
        {barItems.battery && power?.has_battery && (
          <span
            className="dock-tray-pill mono"
            title={`${power.device_label} · ${power.battery_percent}%${power.is_charging ? " (Cargando)" : ""}`}
          >
            {power.is_charging ? <BatteryCharging size={13} /> : <Battery size={13} />}
            <span>{power.battery_percent}%</span>
          </span>
        )}
        {barItems.volume && (
          <button
            className="dock-btn"
            onClick={onToggleMute}
            onWheel={(e) => {
              e.preventDefault();
              const delta = e.deltaY < 0 ? 0.05 : -0.05;
              const next = Math.max(0, Math.min(1, Math.round((volRef.current + delta) * 100) / 100));
              volRef.current = next;
              if (isTauriEnv()) api.setSystemVolume(next).catch(() => {});
            }}
            title={isMuted ? "Activar sonido (rueda para volumen)" : "Silenciar (rueda para volumen)"}
          >
            {isMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </button>
        )}
        {barItems.clock && (
          <div className="dock-clock-group" title="Hora y fecha del sistema">
            <span className="dock-clock mono">{timeFormatted}</span>
            <span className="dock-date mono">{shortDate}</span>
          </div>
        )}
        <button
          className="dock-btn"
          onClick={() => onOpenModule("settings")}
          title="Configuración de AetherShell"
        >
          <Settings size={15} />
        </button>
      </div>
    </div>
  );
};
