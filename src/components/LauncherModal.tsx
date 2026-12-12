import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft,
  Calculator,
  Command,
  Palette,
  Pipette,
  Scissors,
  Search,
  Terminal,
  X,
} from "lucide-react";
import { api, isTauriEnv } from "../lib/tauri";
import type { LauncherResult, ModuleId, ProfileId } from "../types";

interface LauncherModalProps {
  onClose: () => void;
  onOpenModule: (mod: ModuleId) => void;
  onSelectProfile: (profile: ProfileId) => void;
  onToggleTheme: () => void;
  onRequestRestoreWin11: () => void;
}

const LOCAL_TOOLS: LauncherResult[] = [
  {
    id: "tool-eyedropper",
    kind: "action",
    title: "Selector de color (Gotero)",
    subtitle: "Captura el color bajo el cursor en 2 segundos y lo copia en #HEX",
    payload: "action:eyedropper",
  },
  {
    id: "tool-snip",
    kind: "action",
    title: "Recorte de pantalla",
    subtitle: "Abre la herramienta de recorte de Windows (Win + Shift + S)",
    payload: "action:snip",
  },
];
const HINTS = [
  "= sqrt(144)*5",
  "#d4d4d8",
  "timer 5m",
  "10 km a mi",
  "? tauri v2",
  "nota revisar correo",
  "ram",
  "> ipconfig",
];

const LauncherModal: React.FC<LauncherModalProps> = ({
  onClose,
  onOpenModule,
  onSelectProfile,
  onToggleTheme,
  onRequestRestoreWin11,
}) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LauncherResult[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [cmdOutput, setCmdOutput] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onFocus = () => inputRef.current?.focus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!isTauriEnv()) return;
      try {
        const list = await api.searchLauncher(query);
        const q = query.trim().toLowerCase();
        const extra = LOCAL_TOOLS.filter(
          (t) =>
            !q ||
            t.title.toLowerCase().includes(q) ||
            t.subtitle.toLowerCase().includes(q) ||
            q.includes("color") ||
            q.includes("gotero") ||
            q.includes("recorte") ||
            q.includes("snip")
        );
        if (!cancelled) {
          setResults(q ? [...extra, ...list] : [...list, ...extra]);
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
    if (item.payload.startsWith("timer:")) {
      const secs = parseInt(item.payload.replace("timer:", ""), 10);
      if (isTauriEnv() && secs > 0) {
        await api.syncShellEvent("aether://start-timer", secs);
      }
      onClose();
      return;
    }

    if (item.payload.startsWith("note:")) {
      const text = item.payload.replace("note:", "");
      if (isTauriEnv()) {
        await api.copyPlainText(text);
        const list = await api.getClipboardHistory();
        if (list[0]) {
          await api.toggleClipboardPin(list[0].id);
        }
      }
      setCmdOutput(`Nota rápida fijada en tu Portapapeles Visual: "${text}"`);
      return;
    }

    if (item.payload.startsWith("url:")) {
      const url = item.payload.replace("url:", "");
      if (isTauriEnv()) {
        await api.launchAppTarget(url);
      }
      onClose();
      return;
    }

    if (item.payload === "system:purge_ram") {
      if (isTauriEnv()) {
        const rep = await api.purgeRam();
        setCmdOutput(
          `RAM depurada: ${rep.freed_mb} MB liberados (${rep.before_used_gb} GB → ${rep.after_used_gb} GB · ${rep.trimmed_processes} procesos optimizados)`
        );
      }
      return;
    }

    if (item.payload === "system:toggle_theme") {
      onToggleTheme();
      return;
    }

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

    if (item.payload === "action:eyedropper") {
      if (isTauriEnv()) {
        setCmdOutput("Apunta al color deseado en pantalla (2 segundos)...");
        try {
          const picked = await api.pickCursorColor(2000);
          setCmdOutput(`Color copiado al portapapeles: ${picked.hex} (${picked.rgb})`);
        } catch (err) {
          setCmdOutput(String(err));
        }
      }
      return;
    }

    if (item.payload === "action:snip") {
      if (isTauriEnv()) {
        await api.launchScreenSnip().catch(() => {});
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

  const renderIcon = (item: LauncherResult) => {
    if (item.payload.startsWith("color:")) {
      const hex = item.payload.replace("color:", "");
      return <span className="swatch" style={{ background: hex, width: 18, height: 18 }} />;
    }
    switch (item.kind) {
      case "calc":
        return <Calculator size={17} />;
      case "unit":
        return <ArrowRightLeft size={17} />;
      case "command":
        return <Terminal size={17} />;
      default:
        if (item.id === "tool-eyedropper") return <Pipette size={17} />;
        if (item.id === "tool-snip") return <Scissors size={17} />;
        return item.id.includes("color") ? (
          <Palette size={17} />
        ) : (
          <Command size={17} />
        );
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel launcher-panel spotlight-glass"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1 }}>
            <Search size={18} />
            <input
              ref={inputRef}
              className="aether-input"
              style={{ border: "none", background: "transparent", padding: "4px 0", fontSize: 15 }}
              placeholder="Buscar apps, '= cálculo', '#HEX', 'timer 5m', '? web', 'nota ...', 'ram'..."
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
          {!query.trim() && (
            <div className="tabs-row" style={{ marginBottom: 4 }}>
              {HINTS.map((h) => (
                <button
                  key={h}
                  className="tab-chip mono"
                  style={{ fontSize: 11 }}
                  onClick={() => setQuery(h)}
                >
                  {h}
                </button>
              ))}
            </div>
          )}

          {cmdOutput && (
            <pre
              className="mono"
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 12,
                background: "rgba(0, 0, 0, 0.45)",
                border: "1px solid var(--border-active)",
                color: "var(--accent-cyan)",
                fontSize: 12,
                maxHeight: 150,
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
                  idx === activeIndex ? "var(--border-active)" : "var(--border-subtle)",
                background:
                  idx === activeIndex ? "var(--active-bg)" : "var(--bg-elevated)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                {renderIcon(item)}
                <div>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--text-primary)" }}>
                    {item.title}
                  </div>
                  <div className="muted">{item.subtitle}</div>
                </div>
              </div>
              <span className="pill" style={{ fontSize: 11 }}>
                {item.copy_value ? "Copiar" : "Ejecutar"}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export default LauncherModal;
