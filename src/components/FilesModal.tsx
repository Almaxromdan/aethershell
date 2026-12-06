import React, { useEffect, useState } from "react";
import { FolderKanban, HardDrive, Layers, RotateCcw, Sparkles, Upload, X } from "lucide-react";
import { api, formatBytes, isTauriEnv, pickDirectory, pickFiles } from "../lib/tauri";
import type { BatchRenameRule, DiskAnalysis, OrganizePlan, RenamePreviewItem } from "../types";

interface FilesModalProps {
  initialFiles?: string[];
  onClose: () => void;
}

const FilesModal: React.FC<FilesModalProps> = ({ initialFiles, onClose }) => {
  const [tab, setTab] = useState<"rename" | "downloads" | "disk">("rename");

  // Batch rename state
  const [files, setFiles] = useState<string[]>(initialFiles ?? []);
  const [rule, setRule] = useState<BatchRenameRule>({
    prefix: "",
    suffix: "",
    find_text: "",
    replace_text: "",
    use_numbering: true,
    start_number: 1,
    case_mode: "keep",
  });
  const [renamePreview, setRenamePreview] = useState<RenamePreviewItem[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Downloads organizer state
  const [plan, setPlan] = useState<OrganizePlan | null>(null);

  // Disk analyzer state
  const [diskData, setDiskData] = useState<DiskAnalysis | null>(null);
  const [scanningDisk, setScanningDisk] = useState(false);

  useEffect(() => {
    if (!isTauriEnv() || files.length === 0) {
      setRenamePreview([]);
      return;
    }
    api.previewRenameBatch(files, rule).then(setRenamePreview).catch(() => {});
  }, [files, rule]);

  const handleSelectRenameFiles = async () => {
    const picked = await pickFiles(true);
    if (picked.length > 0) {
      setFiles(picked);
      setStatusMsg(null);
    }
  };

  const handleApplyRename = async () => {
    if (!isTauriEnv() || renamePreview.length === 0) return;
    try {
      const count = await api.executeRenameBatch(renamePreview);
      setStatusMsg(`Se renombraron ${count} archivos correctamente.`);
      setFiles([]);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handlePreviewDownloads = async () => {
    if (!isTauriEnv()) return;
    try {
      const p = await api.previewDownloads();
      setPlan(p);
      setStatusMsg(null);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleApplyDownloads = async () => {
    if (!isTauriEnv() || !plan) return;
    try {
      const moved = await api.executeDownloadsOrganize(plan);
      setStatusMsg(`Organizados ${moved} archivos en ${plan.root_dir}.`);
      setPlan(null);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleUndoDownloads = async () => {
    if (!isTauriEnv()) return;
    const restored = await api.undoDownloadsOrganize();
    setStatusMsg(`Se revirtieron ${restored} archivos a su ubicación original.`);
  };

  const handleAnalyzeDisk = async (pickCustom: boolean) => {
    if (!isTauriEnv()) return;
    let target: string | undefined;
    if (pickCustom) {
      const picked = await pickDirectory();
      if (!picked) return;
      target = picked;
    }
    setScanningDisk(true);
    setStatusMsg(null);
    try {
      const analysis = await api.analyzeDisk(target);
      setDiskData(analysis);
    } catch (e) {
      setStatusMsg(String(e));
    } finally {
      setScanningDisk(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <FolderKanban size={18} color="#22d3ee" />
            <strong style={{ fontSize: 15 }}>Dropzone, Descargas y Disco</strong>
          </div>
          <button className="btn-ghost" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="tabs-row">
            <button
              className={`tab-chip ${tab === "rename" ? "active" : ""}`}
              onClick={() => setTab("rename")}
            >
              <Layers size={13} /> Dropzone Renombrado en Lote
            </button>
            <button
              className={`tab-chip ${tab === "downloads" ? "active" : ""}`}
              onClick={() => setTab("downloads")}
            >
              <Sparkles size={13} /> Organizador de Descargas (Dry-Run)
            </button>
            <button
              className={`tab-chip ${tab === "disk" ? "active" : ""}`}
              onClick={() => setTab("disk")}
            >
              <HardDrive size={13} /> Analizador Visual de Disco
            </button>
          </div>

          {statusMsg && (
            <div className="pill pill-cyan" style={{ borderRadius: 12, padding: "10px 14px" }}>
              {statusMsg}
            </div>
          )}

          {tab === "rename" && (
            <>
              <div className="dropzone-box" onClick={handleSelectRenameFiles}>
                <Upload size={20} color="#22d3ee" />
                <div style={{ fontWeight: 600, marginTop: 6 }}>
                  Seleccionar lote de archivos para renombrar
                </div>
                <div className="muted">
                  Vista previa en tiempo real y detección de colisiones antes de tocar el disco
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
                <input
                  className="aether-input"
                  placeholder="Prefijo (ej. 2026_)"
                  value={rule.prefix}
                  onChange={(e) => setRule({ ...rule, prefix: e.target.value })}
                />
                <input
                  className="aether-input"
                  placeholder="Sufijo"
                  value={rule.suffix}
                  onChange={(e) => setRule({ ...rule, suffix: e.target.value })}
                />
                <input
                  className="aether-input"
                  placeholder="Buscar texto"
                  value={rule.find_text}
                  onChange={(e) => setRule({ ...rule, find_text: e.target.value })}
                />
                <input
                  className="aether-input"
                  placeholder="Reemplazar por"
                  value={rule.replace_text}
                  onChange={(e) => setRule({ ...rule, replace_text: e.target.value })}
                />
                <select
                  className="aether-select"
                  value={rule.case_mode}
                  onChange={(e) =>
                    setRule({ ...rule, case_mode: e.target.value as BatchRenameRule["case_mode"] })
                  }
                >
                  <option value="keep">Mantener mayúsculas</option>
                  <option value="lower">todo minúsculas</option>
                  <option value="upper">TODO MAYÚSCULAS</option>
                  <option value="slug">slug-limpio</option>
                </select>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={rule.use_numbering}
                    onChange={(e) => setRule({ ...rule, use_numbering: e.target.checked })}
                  />
                  Numeración secuencial
                </label>
              </div>

              {renamePreview.length > 0 && (
                <>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
                    {renamePreview.map((item) => (
                      <div key={item.original_path} className="list-card">
                        <span className="muted mono" style={{ fontSize: 12 }}>
                          {item.original_name}
                        </span>
                        <span style={{ color: "#22d3ee" }}>→</span>
                        <span
                          className="mono"
                          style={{
                            fontSize: 12.5,
                            color: item.conflict ? "#fb7185" : "#eef6fb",
                          }}
                        >
                          {item.new_name}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button className="btn-primary" onClick={handleApplyRename}>
                      Aplicar renombrado ({renamePreview.length} archivos)
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {tab === "downloads" && (
            <>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button className="btn-primary" onClick={handlePreviewDownloads}>
                  Generar vista previa (Dry-Run) de Descargas
                </button>
                <button className="btn-ghost" onClick={handleUndoDownloads}>
                  <RotateCcw size={14} /> Deshacer última organización
                </button>
              </div>

              {plan && (
                <>
                  <div className="tabs-row">
                    {Object.entries(plan.category_counts).map(([cat, count]) => (
                      <span key={cat} className="pill pill-cyan">
                        {cat}: {count}
                      </span>
                    ))}
                    <span className="pill">Total: {formatBytes(plan.total_bytes)}</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 250, overflowY: "auto" }}>
                    {plan.items.map((item) => (
                      <div key={item.source_path} className="list-card">
                        <div>
                          <div style={{ fontSize: 13 }}>{item.file_name}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            → Subcarpeta: {item.category}
                          </div>
                        </div>
                        <span className="pill">{formatBytes(item.size_bytes)}</span>
                      </div>
                    ))}
                  </div>
                  {plan.items.length > 0 && (
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <button className="btn-primary" onClick={handleApplyDownloads}>
                        Ejecutar organización ({plan.items.length} archivos)
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {tab === "disk" && (
            <>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button
                  className="btn-primary"
                  disabled={scanningDisk}
                  onClick={() => handleAnalyzeDisk(false)}
                >
                  {scanningDisk ? "Analizando..." : "Analizar carpeta de usuario"}
                </button>
                <button
                  className="btn-ghost"
                  disabled={scanningDisk}
                  onClick={() => handleAnalyzeDisk(true)}
                >
                  Elegir otra carpeta o unidad...
                </button>
              </div>

              {diskData && (
                <>
                  <div className="tabs-row">
                    <span className="pill pill-cyan">Ruta: {diskData.root_path}</span>
                    <span className="pill">
                      Escaneado: {formatBytes(diskData.total_scanned_bytes)} ({diskData.item_count} archivos)
                    </span>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {diskData.top_entries.map((entry) => (
                      <div key={entry.path} className="list-card" style={{ flexDirection: "column", alignItems: "stretch" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                          <strong>{entry.name}</strong>
                          <span>
                            {formatBytes(entry.size_bytes)} ({entry.percent}%)
                          </span>
                        </div>
                        <div className="meter-track">
                          <div
                            className="meter-fill"
                            style={{ transform: `scaleX(${Math.max(0.02, entry.percent / 100)})` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default FilesModal;
