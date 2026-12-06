import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  MemoryStick,
  Moon,
  Power,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type {
  AppSettings,
  IslandEdge,
  IslandTab,
  RamPurgeReport,
  ShellIntegrationStatus,
} from "../types";

const EDGE_OPTIONS: Array<{ id: IslandEdge; label: string; hint: string }> = [
  { id: "top", label: "Arriba", hint: "Notch superior (estilo iPhone)" },
  { id: "bottom", label: "Abajo", hint: "Pegada al borde inferior" },
  { id: "left", label: "Izquierda", hint: "Píldora vertical lateral" },
  { id: "right", label: "Derecha", hint: "Píldora vertical lateral" },
];

interface SettingsModalProps {
  settings: AppSettings;
  shellStatus: ShellIntegrationStatus;
  onUpdateSettings: (next: AppSettings) => void;
  onToggleTaskbar: () => void;
  onToggleFastBoot: () => void;
  onRequestRestoreWin11: () => void;
  onClose: () => void;
}

const TAB_LABELS: Record<IslandTab, string> = {
  media: "Música (SMTC)",
  dropzone: "Dropzone",
  system: "Sistema y RAM",
  calendar: "Agenda y 20-20-20",
  apps: "Módulos y Apps",
};

const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  shellStatus,
  onUpdateSettings,
  onToggleTaskbar,
  onToggleFastBoot,
  onRequestRestoreWin11,
  onClose,
}) => {
  const [purgeReport, setPurgeReport] = useState<RamPurgeReport | null>(null);
  const [purging, setPurging] = useState(false);

  const moveTab = (index: number, delta: -1 | 1) => {
    const nextOrder = [...settings.tabOrder];
    const target = index + delta;
    if (target < 0 || target >= nextOrder.length) return;
    [nextOrder[index], nextOrder[target]] = [nextOrder[target], nextOrder[index]];
    onUpdateSettings({ ...settings, tabOrder: nextOrder });
  };

  const toggleTabVisibility = (tab: IslandTab) => {
    const isHidden = settings.hiddenTabs.includes(tab);
    const nextHidden = isHidden
      ? settings.hiddenTabs.filter((t) => t !== tab)
      : [...settings.hiddenTabs, tab];
    // Always keep at least 1 tab visible
    if (nextHidden.length >= settings.tabOrder.length) return;
    onUpdateSettings({ ...settings, hiddenTabs: nextHidden });
  };

  const handlePurgeRam = async () => {
    if (!isTauriEnv()) return;
    setPurging(true);
    try {
      const rep = await api.purgeRam();
      setPurgeReport(rep);
    } finally {
      setPurging(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Settings size={18} />
            <strong style={{ fontSize: 15 }}>Configuración de AetherShell</strong>
          </div>
          <button className="btn-ghost" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          {/* Appearance: Dark Pure Black vs Light Glass + Transparency */}
          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Apariencia y transparencia
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <button
                className={`profile-tile ${settings.theme === "dark" ? "active" : ""}`}
                onClick={() => onUpdateSettings({ ...settings, theme: "dark" })}
              >
                <div className="profile-tile-name">
                  <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <Moon size={14} /> Negro Translúcido
                  </span>
                </div>
                <div className="profile-tile-sub">Vidrio negro puro de alto contraste</div>
              </button>

              <button
                className={`profile-tile ${settings.theme === "light" ? "active" : ""}`}
                onClick={() => onUpdateSettings({ ...settings, theme: "light" })}
              >
                <div className="profile-tile-name">
                  <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <Sun size={14} /> Claro Cristal
                  </span>
                </div>
                <div className="profile-tile-sub">Vidrio esmerilado claro y luminoso</div>
              </button>
            </div>

            <div className="list-card" style={{ marginTop: 10 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Nivel de opacidad del vidrio</div>
                <div className="muted">
                  Actual: {Math.round(settings.glassOpacity * 100)}% (más bajo = más transparente)
                </div>
              </div>
              <input
                type="range"
                min={0.42}
                max={0.92}
                step={0.04}
                value={settings.glassOpacity}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, glassOpacity: parseFloat(e.target.value) })
                }
                style={{ width: 170, accentColor: "var(--accent)" }}
              />
            </div>

            <div className="list-card" style={{ marginTop: 8 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  Sincronizar barra de tareas de Windows 11 con el tema
                </div>
                <div className="muted">
                  Cambia automáticamente la barra de Windows a modo claro u oscuro junto con AetherShell
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.syncTaskbarTheme}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, syncTaskbarTheme: e.target.checked })
                }
              />
            </div>
          </div>

          {/* Island screen edge */}
          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Posición de la Isla en la pantalla
            </div>
            <div className="profile-grid">
              {EDGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  className={`profile-tile ${settings.edge === opt.id ? "active" : ""}`}
                  onClick={() => onUpdateSettings({ ...settings, edge: opt.id })}
                >
                  <div className="profile-tile-name">{opt.label}</div>
                  <div className="profile-tile-sub">{opt.hint}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Interchangeable & Reorderable Island Tabs */}
          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Opciones intercambiables de la Isla Dinámica
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {settings.tabOrder.map((tab, idx) => {
                const visible = !settings.hiddenTabs.includes(tab);
                return (
                  <div key={tab} className="list-card" style={{ padding: "8px 12px" }}>
                    <span style={{ fontSize: 13, fontWeight: 600, opacity: visible ? 1 : 0.45 }}>
                      {TAB_LABELS[tab]}
                    </span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        className="btn-ghost"
                        style={{ padding: "4px 8px" }}
                        disabled={idx === 0}
                        onClick={() => moveTab(idx, -1)}
                        title="Subir orden"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        className="btn-ghost"
                        style={{ padding: "4px 8px" }}
                        disabled={idx === settings.tabOrder.length - 1}
                        onClick={() => moveTab(idx, 1)}
                        title="Bajar orden"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        className="btn-ghost"
                        style={{ padding: "4px 9px" }}
                        onClick={() => toggleTabVisibility(tab)}
                        title={visible ? "Ocultar pestaña" : "Mostrar pestaña"}
                      >
                        {visible ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* RAM Debug / Purge Mode */}
          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Depuración de RAM
            </div>
            <div className="list-card" style={{ flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  Liberar memoria inactiva (Working Set Trim)
                </div>
                <div className="muted">
                  {purgeReport
                    ? `Liberados ${purgeReport.freed_mb} MB (${purgeReport.before_used_gb} GB → ${purgeReport.after_used_gb} GB · ${purgeReport.trimmed_processes} procesos)`
                    : "Recorta caché de procesos en segundo plano sin cerrar tus aplicaciones"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={settings.autoPurgeRam}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, autoPurgeRam: e.target.checked })
                    }
                  />
                  Auto (&gt;82%)
                </label>
                <button className="btn-primary" disabled={purging} onClick={handlePurgeRam}>
                  <MemoryStick size={14} /> {purging ? "Depurando..." : "Depurar RAM"}
                </button>
              </div>
            </div>
          </div>

          {/* Windows 11 Integration */}
          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Integración segura con Windows 11
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="btn-ghost" onClick={onToggleTaskbar}>
                {shellStatus.taskbar_hidden ? "Mostrar barra de Windows 11" : "Ocultar barra de Windows 11"}
              </button>
              <button className="btn-ghost" onClick={onToggleFastBoot}>
                Inicio rápido (--fast-boot): {shellStatus.fast_boot_enabled ? "Activado" : "Desactivado"}
              </button>
              <button
                className="btn-ghost"
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    dockEnabled: !settings.dockEnabled,
                  })
                }
              >
                Burbuja Dock flotante inferior: {settings.dockEnabled ? "Activada" : "Oculta"}
              </button>
              <button
                className="btn-ghost"
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    unifiedBar: !settings.unifiedBar,
                  })
                }
              >
                Barra y Isla unificadas abajo: {settings.unifiedBar ? "Activada (1 ventana)" : "Separadas"}
              </button>
              <button
                className="btn-ghost"
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    autoHideFullscreen: !settings.autoHideFullscreen,
                  })
                }
              >
                Auto-ocultar en pantalla completa: {settings.autoHideFullscreen ? "Sí" : "No"}
              </button>
              <button
                className="topbar-btn topbar-btn-restore"
                style={{ marginLeft: "auto" }}
                onClick={onRequestRestoreWin11}
              >
                <Power size={13} /> Restaurar Win11
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsModal;
