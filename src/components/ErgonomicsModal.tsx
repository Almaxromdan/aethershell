import React, { useEffect, useState } from "react";
import { Eye, LayoutGrid, Play, Plus, RotateCcw, X } from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type { WindowGeometry, WindowLayoutSnapshot } from "../types";

interface ErgonomicsModalProps {
  secondsUntilBreak: number;
  ergoEnabled: boolean;
  breaksCompleted: number;
  onToggleErgo: () => void;
  onResetErgo: () => void;
  onStartBreakNow: () => void;
  onClose: () => void;
}

const ErgonomicsModal: React.FC<ErgonomicsModalProps> = ({
  secondsUntilBreak,
  ergoEnabled,
  breaksCompleted,
  onToggleErgo,
  onResetErgo,
  onStartBreakNow,
  onClose,
}) => {
  const [openWindows, setOpenWindows] = useState<WindowGeometry[]>([]);
  const [layouts, setLayouts] = useState<WindowLayoutSnapshot[]>([]);
  const [layoutName, setLayoutName] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const refreshWindowsAndLayouts = async () => {
    if (!isTauriEnv()) return;
    const [wins, saved] = await Promise.all([
      api.listOpenWindows(),
      api.listSavedLayouts(),
    ]);
    setOpenWindows(wins);
    setLayouts(saved);
  };

  useEffect(() => {
    refreshWindowsAndLayouts();
  }, []);

  const handleSaveLayout = async () => {
    if (!isTauriEnv()) return;
    const updated = await api.saveWindowLayout(layoutName || "Espacio de trabajo");
    setLayouts(updated);
    setLayoutName("");
    setFeedback("Layout de ventanas guardado localmente.");
  };

  const handleRestoreLayout = async (id: string) => {
    if (!isTauriEnv()) return;
    const count = await api.applyWindowLayout(id);
    setFeedback(`Se restauró la posición de ${count} ventanas.`);
  };

  const mins = Math.floor(secondsUntilBreak / 60);
  const secs = secondsUntilBreak % 60;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Eye size={18} color="#22d3ee" />
            <strong style={{ fontSize: 15 }}>Ergonomía 20-20-20 y Layouts de Ventanas</strong>
          </div>
          <button className="btn-ghost" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="list-card" style={{ flexWrap: "wrap" }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 650 }}>
                Regla 20-20-20 · Próximo descanso visual en {String(mins).padStart(2, "0")}:
                {String(secs).padStart(2, "0")}
              </div>
              <div className="muted">
                Cada 20 minutos, mira un punto a 6 metros durante 20 segundos. Pausas completadas hoy:{" "}
                {breaksCompleted}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn-primary" onClick={onStartBreakNow}>
                <Play size={13} /> Descansar 20s ahora
              </button>
              <button className="btn-ghost" onClick={onToggleErgo}>
                {ergoEnabled ? "Pausar" : "Reanudar"}
              </button>
              <button className="btn-ghost" onClick={onResetErgo}>
                <RotateCcw size={13} /> Reiniciar
              </button>
            </div>
          </div>

          {feedback && (
            <div className="pill pill-cyan" style={{ borderRadius: 12, padding: "8px 12px" }}>
              {feedback}
            </div>
          )}

          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              <LayoutGrid size={14} /> Guardar y restaurar layouts de ventanas
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                className="aether-input"
                placeholder="Nombre del layout (ej. Programación Dual)..."
                value={layoutName}
                onChange={(e) => setLayoutName(e.target.value)}
              />
              <button className="btn-primary" style={{ whiteSpace: "nowrap" }} onClick={handleSaveLayout}>
                <Plus size={14} /> Capturar ({openWindows.length} ventanas)
              </button>
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {layouts.map((l) => (
              <div key={l.id} className="list-card">
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>{l.name}</div>
                  <div className="muted">
                    {l.windows.length} ventanas capturadas · {l.created_at}
                  </div>
                </div>
                <button className="btn-primary" onClick={() => handleRestoreLayout(l.id)}>
                  Restaurar layout
                </button>
              </div>
            ))}
            {layouts.length === 0 && (
              <div className="muted">
                Aún no has guardado layouts. Captura las posiciones actuales para restaurarlas con un clic.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ErgonomicsModal;
