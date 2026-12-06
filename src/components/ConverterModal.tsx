import React, { useEffect, useState } from "react";
import { FileType, RefreshCw, Upload, X } from "lucide-react";
import { api, isTauriEnv, pickFiles } from "../lib/tauri";
import type { ConversionResult, ConverterCapabilities } from "../types";

interface ConverterModalProps {
  initialFiles?: string[];
  onClose: () => void;
}

const presets = [
  { label: "Word (.docx/.doc) → PDF", target: "pdf", hint: "Usa Word/LibreOffice o motor Rust integrado" },
  { label: "Video (MP4/MKV) → MP3", target: "mp3", hint: "Requiere FFmpeg en el sistema" },
  { label: "Video (MP4/MKV) → WAV", target: "wav", hint: "Audio sin compresión PCM" },
  { label: "Imagen → PNG", target: "png", hint: "Conversión offline nativa en Rust" },
  { label: "Imagen → JPG", target: "jpg", hint: "Conversión offline nativa en Rust" },
  { label: "Imagen → WebP", target: "webp", hint: "Conversión offline nativa en Rust" },
  { label: "Markdown / TXT → HTML", target: "html", hint: "Documento HTML5 con estilo oscuro" },
];

const ConverterModal: React.FC<ConverterModalProps> = ({ initialFiles, onClose }) => {
  const [selectedFiles, setSelectedFiles] = useState<string[]>(initialFiles ?? []);
  const [targetFormat, setTargetFormat] = useState("pdf");
  const [caps, setCaps] = useState<ConverterCapabilities | null>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ConversionResult[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isTauriEnv()) {
      api.getConverterCapabilities().then(setCaps).catch(() => {});
    }
  }, []);

  const handleBrowse = async () => {
    const files = await pickFiles(true);
    if (files.length > 0) {
      setSelectedFiles(files);
      setErrorMsg(null);
    }
  };

  const handleConvert = async () => {
    if (selectedFiles.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    const out: ConversionResult[] = [];
    try {
      for (const filePath of selectedFiles) {
        const res = await api.convertOfflineFile(filePath, targetFormat);
        out.push(res);
      }
      setResults(out);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <FileType size={18} color="#22d3ee" />
            <strong style={{ fontSize: 15 }}>Convertidor Universal Offline</strong>
          </div>
          <button className="btn-ghost" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="tabs-row">
            <span className="pill pill-cyan">Imágenes & Markdown: 100% Nativo Rust</span>
            <span className="pill">Word → PDF: {caps?.office_or_libreoffice_available ? "Motor listo" : "Motor Rust integrado"}</span>
            <span className={`pill ${caps?.ffmpeg_available ? "pill-cyan" : "pill-warn"}`}>
              Video → Audio: {caps?.ffmpeg_available ? "FFmpeg detectado" : "FFmpeg opcional no detectado"}
            </span>
          </div>

          <div className="dropzone-box" onClick={handleBrowse}>
            <Upload size={22} color="#22d3ee" />
            <div style={{ fontWeight: 600, marginTop: 8 }}>
              Haz clic para seleccionar archivos a convertir offline
            </div>
            <div className="muted" style={{ marginTop: 4 }}>
              Soporta .docx, .doc, .mp4, .mkv, .png, .jpg, .webp, .md y .txt
            </div>
          </div>

          {selectedFiles.length > 0 && (
            <div className="list-card" style={{ flexDirection: "column", alignItems: "stretch" }}>
              <strong style={{ fontSize: 13 }}>Archivos seleccionados ({selectedFiles.length})</strong>
              <div className="muted mono" style={{ fontSize: 11.5 }}>
                {selectedFiles.join("\n")}
              </div>
            </div>
          )}

          <div>
            <div className="widget-title" style={{ marginBottom: 8 }}>
              Formato de salida
            </div>
            <div className="profile-grid">
              {presets.map((p) => (
                <button
                  key={p.target + p.label}
                  className={`profile-tile ${targetFormat === p.target ? "active" : ""}`}
                  onClick={() => setTargetFormat(p.target)}
                >
                  <div className="profile-tile-name">{p.label}</div>
                  <div className="profile-tile-sub">{p.hint}</div>
                </button>
              ))}
            </div>
          </div>

          {errorMsg && (
            <div className="pill pill-warn" style={{ borderRadius: 12, padding: 12 }}>
              {errorMsg}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <button
              className="btn-primary"
              disabled={busy || selectedFiles.length === 0}
              onClick={handleConvert}
            >
              <RefreshCw size={14} /> {busy ? "Convirtiendo..." : `Convertir a .${targetFormat.toUpperCase()}`}
            </button>
          </div>

          {results.map((r) => (
            <div key={r.output_path} className="list-card">
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{r.message}</div>
                <div className="muted mono" style={{ fontSize: 11.5 }}>
                  {r.output_path}
                </div>
              </div>
              <span className="pill pill-cyan">{r.engine}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default ConverterModal;
