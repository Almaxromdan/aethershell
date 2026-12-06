import React, { useState } from "react";
import { Activity, Cpu, HardDrive, MemoryStick, X } from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type { ProfileId, ProfileMeta, RamPurgeReport, SystemSnapshot } from "../types";

interface MonitorModalProps {
  snapshot: SystemSnapshot;
  profiles: ProfileMeta[];
  activeProfile: ProfileId;
  onSelectProfile: (id: ProfileId) => void;
  onClose: () => void;
}

const MonitorModal: React.FC<MonitorModalProps> = ({
  snapshot,
  profiles,
  activeProfile,
  onSelectProfile,
  onClose,
}) => {
  const [purgeResult, setPurgeResult] = useState<RamPurgeReport | null>(null);
  const [purging, setPurging] = useState(false);

  const handlePurge = async () => {
    if (!isTauriEnv()) return;
    setPurging(true);
    try {
      setPurgeResult(await api.purgeRam());
    } finally {
      setPurging(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Activity size={18} color="#22d3ee" />
            <strong style={{ fontSize: 15 }}>Monitor Simplificado y Depuración RAM</strong>
            <span className="pill pill-cyan">{snapshot.health_label}</span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-primary" disabled={purging} onClick={handlePurge}>
              <MemoryStick size={14} /> {purging ? "Depurando..." : "Depurar RAM"}
            </button>
            <button className="btn-ghost" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {purgeResult && (
            <div className="pill pill-cyan" style={{ borderRadius: 12, padding: "10px 14px" }}>
              Memoria optimizada: {purgeResult.freed_mb} MB liberados ({purgeResult.before_used_gb} GB →{" "}
              {purgeResult.after_used_gb} GB · {purgeResult.trimmed_processes} procesos)
            </div>
          )}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            <div className="list-card" style={{ flexDirection: "column", alignItems: "stretch" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                  <Cpu size={15} color="#22d3ee" /> Procesador
                </span>
                <strong>{snapshot.cpu_percent.toFixed(1)}%</strong>
              </div>
              <div className="meter-track">
                <div
                  className={`meter-fill ${snapshot.cpu_percent > 80 ? "meter-fill-danger" : ""}`}
                  style={{ transform: `scaleX(${Math.min(1, snapshot.cpu_percent / 100)})` }}
                />
              </div>
            </div>

            <div className="list-card" style={{ flexDirection: "column", alignItems: "stretch" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                  <MemoryStick size={15} color="#14b8a6" /> Memoria RAM
                </span>
                <strong>
                  {snapshot.ram_used_gb} / {snapshot.ram_total_gb} GB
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

          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Perfiles de rendimiento
            </div>
            <div className="profile-grid">
              {profiles.map((p) => (
                <button
                  key={p.id}
                  className={`profile-tile ${activeProfile === p.id ? "active" : ""}`}
                  onClick={() => onSelectProfile(p.id)}
                >
                  <div className="profile-tile-name">
                    <span>{p.label}</span>
                    {activeProfile === p.id && (
                      <span className="pill pill-cyan" style={{ fontSize: 10.5 }}>
                        Activo
                      </span>
                    )}
                  </div>
                  <div className="profile-tile-sub">{p.subtitle}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              <HardDrive size={14} /> Unidades de disco
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
              {snapshot.disks.map((d) => (
                <div key={d.mount_point} className="list-card" style={{ flexDirection: "column", alignItems: "stretch" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                    <strong>
                      {d.mount_point} {d.name ? `(${d.name})` : ""}
                    </strong>
                    <span className="muted">{d.free_gb} GB libres</span>
                  </div>
                  <div className="meter-track">
                    <div
                      className="meter-fill"
                      style={{ transform: `scaleX(${Math.min(1, d.used_percent / 100)})` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Procesos principales en lenguaje claro
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {snapshot.top_processes.map((proc) => (
                <div key={proc.pid} className="list-card">
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{proc.friendly_name}</div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      Proceso: {proc.name} · PID {proc.pid}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span className="pill">{proc.memory_mb} MB</span>
                    <span className="pill pill-cyan">{proc.impact_label}</span>
                  </div>
                </div>
              ))}
              {snapshot.top_processes.length === 0 && (
                <div className="muted">
                  Lista de procesos pausada en modo ahorro / Juego para reducir uso de CPU.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MonitorModal;
