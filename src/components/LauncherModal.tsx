import React, { useEffect, useRef, useState } from "react";
import { Calculator, Command, ArrowRightLeft, Search, Terminal, X } from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type { LauncherResult, ModuleId, ProfileId } from "../types";

interface LauncherModalProps {
  onClose: () => void;
  onOpenModule: (mod: ModuleId) => void;
  onSelectProfile: (profile: ProfileId) => void;
  onRequestRestoreWin11: () => void;
}

const LauncherModal: React.FC<LauncherModalProps> = ({
  onClose,
  onOpenModule,
  onSelectProfile,
  onRequestRestoreWin11,
}) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LauncherResult[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [cmdOutput, setCmdOutput] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!isTauriEnv()) {
        setResults([
          {
            id: "demo-1",
            kind: "action",
            title: "Portapapeles Visual",
            subtitle: "Historial con categorías y copiado sin formato",
            payload: "module:clipboard",
          },
          {
            id: "demo-2",
            kind: "action",
            title: "Convertidor Universal Offline",
            subtitle: "Word a PDF, MP4 a MP3/WAV, PNG/JPG/WebP, MD a HTML",
            payload: "module:converter",
          },
        ]);
        return;
      }
      try {
        const list = await api.searchLauncher(query);
        if (!cancelled) {
          setResults(list);
          setActiveIndex(0);
        }
      } catch {
        // ignore transient query errors
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [query]);

  const executeItem = async (item: LauncherResult) => {
    if (item.copy_value) {
      if (isTauriEnv()) {
        await api.copyPlainText(item.copy_value);
      } else {
        await navigator.clipboard?.writeText(item.copy_value);
      }
      setCmdOutput(`Copiado al portapapeles: ${item.copy_value}`);
      return;
    }

    if (item.payload.startsWith("module:")) {
      const mod = item.payload.replace("module:", "") as ModuleId;
      onClose();
      onOpenModule(mod);
      return;
    }

    if (item.payload.startsWith("profile:")) {
      const prof = item.payload.replace("profile:", "") as ProfileId;
      onSelectProfile(prof);
      onClose();
      return;
    }

    if (item.payload === "system:restore") {
      onClose();
      onRequestRestoreWin11();
      return;
    }

    if (item.payload.startsWith("launch:")) {
      const target = item.payload.replace("launch:", "");
      if (isTauriEnv()) {
        await api.launchAppTarget(target);
      }
      onClose();
      return;
    }

    if (item.payload.startsWith("cmd:")) {
      const cmd = item.payload.replace("cmd:", "");
      if (isTauriEnv()) {
        try {
          const out = await api.runLauncherCommand(cmd);
          setCmdOutput(out);
        } catch (err) {
          setCmdOutput(String(err));
        }
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => Math.min(results.length - 1, prev + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
    } else if (e.key === "Enter" && results[activeIndex]) {
      e.preventDefault();
      executeItem(results[activeIndex]);
    }
  };

  const renderIcon = (kind: LauncherResult["kind"]) => {
    switch (kind) {
      case "calc":
        return <Calculator size={17} color="#22d3ee" />;
      case "unit":
        return <ArrowRightLeft size={17} color="#14b8a6" />;
      case "command":
        return <Terminal size={17} color="#38bdf8" />;
      default:
        return <Command size={17} color="#22d3ee" />;
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel launcher-panel"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1 }}>
            <Search size={18} color="#22d3ee" />
            <input
              ref={inputRef}
              className="aether-input"
              style={{ border: "none", background: "transparent", padding: "4px 0", fontSize: 15 }}
              placeholder="Buscar acciones, '= 24*12', '10 km a mi', o '> ipconfig'..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setCmdOutput(null);
              }}
            />
          </div>
          <button className="btn-ghost" onClick={onClose} title="Cerrar (Esc)">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 8 }}>
          {cmdOutput && (
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 12,
                background: "rgba(6, 12, 20, 0.9)",
                border: "1px solid rgba(34, 211, 238, 0.25)",
                color: "#67e8f9",
                fontSize: 12,
                maxHeight: 160,
                overflow: "auto",
                whiteSpace: "pre-wrap",
              }}
            >
              {cmdOutput}
            </pre>
          )}

          {results.map((item, idx) => (
            <button
              key={item.id}
              className="list-card"
              onClick={() => executeItem(item)}
              style={{
                width: "100%",
                textAlign: "left",
                cursor: "pointer",
                borderColor:
                  idx === activeIndex ? "rgba(34, 211, 238, 0.55)" : "rgba(56, 224, 240, 0.11)",
                background:
                  idx === activeIndex ? "rgba(20, 184, 166, 0.14)" : "rgba(14, 21, 32, 0.65)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                {renderIcon(item.kind)}
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "#eef6fb" }}>
                    {item.title}
                  </div>
                  <div className="muted">{item.subtitle}</div>
                </div>
              </div>
              <span className="pill" style={{ fontSize: 11 }}>
                {item.copy_value ? "Copiar" : "Abrir"}
              </span>
            </button>
          ))}

          {results.length === 0 && (
            <div className="muted" style={{ textAlign: "center", padding: "20px 0" }}>
              Sin coincidencias. Prueba con `= sqrt(144)`, `30 c a f` o `&gt; whoami`.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default LauncherModal;
