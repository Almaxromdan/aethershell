import React, { useEffect, useRef, useState } from "react";
import {
  Battery,
  BatteryCharging,
  Command,
  Folder,
  Globe,
  Power,
  Settings,
  Terminal,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type { DockWindowItem, PowerBatteryInfo } from "../types";

interface FloatingDockProps {
  timeFormatted: string;
  isMuted: boolean;
  onToggleMute: () => void;
  onOpenModule: (mod: "launcher" | "settings" | "restore") => void;
}

export const FloatingDock: React.FC<FloatingDockProps> = ({
  timeFormatted,
  isMuted,
  onToggleMute,
  onOpenModule,
}) => {
  const [windows, setWindows] = useState<DockWindowItem[]>([]);
  const [power, setPower] = useState<PowerBatteryInfo | null>(null);
  const lastWidthRef = useRef<number>(0);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;

    const pollWindows = () => {
      api
        .listDockWindows()
        .then((list) => {
          if (cancelled) return;
          setWindows(list);
          const base = 420;
          const appsWidth = list.length > 0 ? list.length * 42 : 110;
          const dynamicWidth = Math.min(1080, Math.max(500, base + appsWidth));
          if (dynamicWidth !== lastWidthRef.current) {
            lastWidthRef.current = dynamicWidth;
            api.setDockMode(true, dynamicWidth).catch(() => {});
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
    const winTimer = window.setInterval(pollWindows, 1400);
    const pwrTimer = window.setInterval(pollPower, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(winTimer);
      window.clearInterval(pwrTimer);
    };
  }, []);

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

        <span className="dock-sep" />

        {/* Right: System Tray (Battery, Mute, Clock/Date, Settings, Restore Win11) */}
        {power?.has_battery && (
          <span
            className="dock-tray-pill mono"
            title={`${power.device_label} · ${power.battery_percent}%${power.is_charging ? " (Cargando)" : ""}`}
          >
            {power.is_charging ? <BatteryCharging size={13} /> : <Battery size={13} />}
            <span>{power.battery_percent}%</span>
          </span>
        )}
        <button
          className="dock-btn"
          onClick={onToggleMute}
          title={isMuted ? "Activar sonido" : "Silenciar"}
        >
          {isMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
        <div className="dock-clock-group" title="Hora y fecha del sistema">
          <span className="dock-clock mono">{timeFormatted}</span>
          <span className="dock-date mono">{shortDate}</span>
        </div>
        <button
          className="dock-btn"
          onClick={() => onOpenModule("settings")}
          title="Configuración de AetherShell"
        >
          <Settings size={15} />
        </button>
        <button
          className="dock-btn dock-btn-restore"
          onClick={() => onOpenModule("restore")}
          title="Restaurar barra clásica de Windows 11"
        >
          <Power size={15} />
        </button>
      </div>
    </div>
  );
};
