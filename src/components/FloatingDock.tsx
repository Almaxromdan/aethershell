import React, { useEffect, useState } from "react";
import { Command, Folder, Power, Settings, Terminal, Volume2, VolumeX } from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type { DockWindowItem } from "../types";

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

  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;
    const poll = () => {
      api
        .listDockWindows()
        .then((list) => {
          if (cancelled) return;
          setWindows(list);
          const dynamicWidth = Math.min(920, Math.max(430, 310 + list.length * 46));
          api.setDockMode(true, dynamicWidth).catch(() => {});
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 1400);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  return (
    <div className="dock-viewport">
      <div className="bubble-dock">
        {/* Left: Quick Start / Launcher / Explorer / Terminal */}
        <button
          className="dock-btn"
          onClick={() => onOpenModule("launcher")}
          title="Buscador (Alt + Espacio)"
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

        {windows.length > 0 && <span className="dock-sep" />}

        {/* Center: Live running Windows 11 apps with extracted .exe icons */}
        <div className="dock-apps">
          {windows.map((w) => {
            const shortName = w.process_name.replace(/\.exe$/i, "") || w.title.slice(0, 2);
            return (
              <button
                key={w.hwnd}
                className={`dock-btn ${w.is_foreground ? "is-fg" : ""} ${w.is_minimized ? "is-min" : ""}`}
                onClick={() => api.focusDockWindow(w.hwnd).catch(() => {})}
                title={w.title}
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
          })}
        </div>

        <span className="dock-sep" />

        {/* Right: Mini Tray (Mute, Clock, Settings, Restore Win11) */}
        <button
          className="dock-btn"
          onClick={onToggleMute}
          title={isMuted ? "Activar sonido" : "Silenciar"}
        >
          {isMuted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
        <span className="dock-clock mono">{timeFormatted}</span>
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
