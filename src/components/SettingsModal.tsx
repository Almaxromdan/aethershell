import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  MemoryStick,
  Moon,
  Palette,
  Power,
  Settings,
  Sliders,
  Sun,
  X,
} from "lucide-react";
import { ACCENT_PRESETS, api, FONT_PRESETS, isTauriEnv } from "../lib/tauri";
import type {
  AnimSpeedId,
  AppSettings,
  BarItemsConfig,
  BarScaleId,
  BorderStyleId,
  IslandEdge,
  IslandTab,
  RamPurgeReport,
  ShellIntegrationStatus,
} from "../types";

const BORDER_OPTIONS: Array<{ id: BorderStyleId; label: string; hint: string }> = [
  { id: "pill", label: "Redondeada iOS", hint: "Bordes amplios tipo cápsula (24px)" },
  { id: "soft", label: "Suave", hint: "Esquinas moderadas (15px)" },
  { id: "sharp", label: "Compacta", hint: "Bordes precisos (8px)" },
];

const BAR_SCALE_OPTIONS: Array<{ id: BarScaleId; label: string; hint: string }> = [
  { id: "compact", label: "Compacta", hint: "46 px de alto" },
  { id: "normal", label: "Normal", hint: "54 px de alto" },
  { id: "large", label: "Grande", hint: "60 px de alto" },
];

const ANIM_SPEED_OPTIONS: Array<{ id: AnimSpeedId; label: string; hint: string }> = [
  { id: "smooth", label: "Fluida", hint: "Spring suave (1.0x)" },
  { id: "fast", label: "Rápida", hint: "Respuesta ágil (0.55x)" },
  { id: "reduced", label: "Reducida", hint: "Mínimo movimiento" },
];

const EDGE_OPTIONS: Array<{ id: IslandEdge; label: string; hint: string }> = [
  { id: "top", label: "Arriba", hint: "Notch superior (estilo iPhone)" },
  { id: "bottom", label: "Abajo", hint: "Pegada al borde inferior" },
];

const BAR_ITEM_LABELS: Array<{ key: keyof BarItemsConfig; label: string; hint: string }> = [
  { key: "quickApps", label: "Apps rápidas y ancladas", hint: "Inicio, accesos rápidos y apps fijadas de Windows 11" },
  { key: "runningApps", label: "Ventanas abiertas", hint: "Iconos de programas activos en ejecución" },
  { key: "battery", label: "Batería", hint: "Indicador de carga y porcentaje" },
  { key: "volume", label: "Volumen", hint: "Botón rápido para silenciar o activar audio (soporta rueda)" },
  { key: "weather", label: "Clima local", hint: "Temperatura y condición actual sin permisos de ubicación" },
  { key: "clock", label: "Reloj y fecha", hint: "Hora y fecha del sistema en la derecha" },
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
  const [section, setSection] = useState<"general" | "personalization">("general");
  const [purgeReport, setPurgeReport] = useState<RamPurgeReport | null>(null);
  const [purging, setPurging] = useState(false);

  const toggleBarItem = (key: keyof BarItemsConfig) => {
    onUpdateSettings({
      ...settings,
      barItems: {
        ...settings.barItems,
        [key]: !settings.barItems[key],
      },
    });
  };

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
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button
              type="button"
              className={`island-tab-btn ${section === "general" ? "active" : ""}`}
              onClick={() => setSection("general")}
            >
              <Sliders size={13} /> General
            </button>
            <button
              type="button"
              className={`island-tab-btn ${section === "personalization" ? "active" : ""}`}
              onClick={() => setSection("personalization")}
            >
              <Palette size={13} /> Personalización
            </button>
            <button className="btn-ghost" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {section === "personalization" ? (
            <>
              <div>
                <div className="widget-title" style={{ marginBottom: 8 }}>
                  Color de acento
                </div>
                <div className="accent-swatch-grid">
                  {ACCENT_PRESETS.map((preset) => {
                    const active = settings.accentColor === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`profile-tile accent-tile ${active ? "active" : ""}`}
                        onClick={() => onUpdateSettings({ ...settings, accentColor: preset.id })}
                      >
                        <span className="accent-dot" style={{ background: preset.swatch }} />
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{preset.label}</span>
                      </button>
                    );
                  })}
                  <label className="profile-tile accent-tile" style={{ cursor: "pointer" }}>
                    <input
                      type="color"
                      value={
                        /^#[0-9a-fA-F]{6}$/.test(settings.accentColor)
                          ? settings.accentColor
                          : "#3b82f6"
                      }
                      onChange={(e) => onUpdateSettings({ ...settings, accentColor: e.target.value })}
                      style={{ width: 20, height: 20, border: "none", background: "transparent", padding: 0, cursor: "pointer" }}
                    />
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>Personalizado</span>
                  </label>
                </div>
              </div>

              <div>
                <div className="widget-title" style={{ marginBottom: 8 }}>
                  Tipografía de la interfaz
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  {FONT_PRESETS.map((font) => (
                    <button
                      key={font.id}
                      type="button"
                      className={`profile-tile ${settings.fontFamily === font.id ? "active" : ""}`}
                      style={{ fontFamily: font.css }}
                      onClick={() => onUpdateSettings({ ...settings, fontFamily: font.id })}
                    >
                      <div className="profile-tile-name">{font.label}</div>
                      <div className="profile-tile-sub">Aa Bb Cc · 12:45 · 100%</div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="widget-title" style={{ marginBottom: 8 }}>
                  Estilo de bordes
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                  {BORDER_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`profile-tile ${settings.borderStyle === opt.id ? "active" : ""}`}
                      onClick={() => onUpdateSettings({ ...settings, borderStyle: opt.id })}
                    >
                      <div className="profile-tile-name">{opt.label}</div>
                      <div className="profile-tile-sub">{opt.hint}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="widget-title" style={{ marginBottom: 8 }}>
                  Tamaño de la barra y velocidad de animaciones
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 8 }}>
                  {BAR_SCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`profile-tile ${settings.barScale === opt.id ? "active" : ""}`}
                      onClick={() => onUpdateSettings({ ...settings, barScale: opt.id })}
                    >
                      <div className="profile-tile-name">{opt.label}</div>
                      <div className="profile-tile-sub">{opt.hint}</div>
                    </button>
                  ))}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
                  {ANIM_SPEED_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`profile-tile ${settings.animSpeed === opt.id ? "active" : ""}`}
                      onClick={() => onUpdateSettings({ ...settings, animSpeed: opt.id })}
                    >
                      <div className="profile-tile-name">{opt.label}</div>
                      <div className="profile-tile-sub">{opt.hint}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="widget-title" style={{ marginBottom: 8 }}>
                  Elementos visibles en la barra y reloj
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="list-card" style={{ padding: "8px 12px" }}>
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>Formato de reloj 24 horas</div>
                      <div className="muted">
                        {settings.clock24h ? "Formato 24h (ej. 19:15)" : "Formato 12h (ej. 7:15 p. m.)"}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.clock24h}
                      onChange={(e) =>
                        onUpdateSettings({ ...settings, clock24h: e.target.checked })
                      }
                    />
                  </div>
                  {BAR_ITEM_LABELS.map((item) => (
                    <div key={item.key} className="list-card" style={{ padding: "8px 12px" }}>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>{item.label}</div>
                        <div className="muted">{item.hint}</div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.barItems[item.key]}
                        onChange={() => toggleBarItem(item.key)}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="widget-title" style={{ marginBottom: 8 }}>
                  Comportamiento de la Isla Dinámica
                </div>
                <div className="list-card">
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      Auto-ocultar Isla Dinámica al salir el cursor
                    </div>
                    <div className="muted">
                      Minimiza solo la píldora central de la Isla al salir el cursor, manteniendo la barra siempre visible
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.autoHideUnifiedBar}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, autoHideUnifiedBar: e.target.checked })
                    }
                  />
                </div>
                <div className="list-card" style={{ marginTop: 8 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      Modo No Molestar
                    </div>
                    <div className="muted">
                      Silencia notificaciones emergentes de recordatorios y portapapeles
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.doNotDisturb}
                    onChange={(e) =>
                      onUpdateSettings({ ...settings, doNotDisturb: e.target.checked })
                    }
                  />
                </div>
              </div>
            </>
          ) : (
            <>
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
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default SettingsModal;
