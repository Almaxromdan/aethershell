import React, { useMemo, useState } from "react";
import { Clipboard, Copy, Pin, Trash2, X } from "lucide-react";
import type { ClipboardEntry } from "../types";

interface ClipboardModalProps {
  entries: ClipboardEntry[];
  onCopyPlain: (text: string) => void;
  onTogglePin: (id: string) => void;
  onDelete: (id: string) => void;
  onClearUnpinned: () => void;
  onClose: () => void;
}

const categoryLabels: Record<ClipboardEntry["category"], string> = {
  text: "Texto",
  link: "Enlace",
  color: "Color",
  code: "Código",
};

const ClipboardModal: React.FC<ClipboardModalProps> = ({
  entries,
  onCopyPlain,
  onTogglePin,
  onDelete,
  onClearUnpinned,
  onClose,
}) => {
  const [filter, setFilter] = useState<"all" | ClipboardEntry["category"]>("all");
  const [search, setSearch] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((item) => {
      if (filter !== "all" && item.category !== filter) return false;
      if (q && !item.content.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, filter, search]);

  const handleCopy = (item: ClipboardEntry) => {
    onCopyPlain(item.content);
    setCopiedId(item.id);
    setTimeout(() => setCopiedId(null), 1200);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Clipboard size={18} color="#22d3ee" />
            <strong style={{ fontSize: 15 }}>Portapapeles Visual</strong>
            <span className="pill">{entries.length} elementos</span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-ghost" onClick={onClearUnpinned}>
              <Trash2 size={14} /> Limpiar no fijados
            </button>
            <button className="btn-ghost" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <input
              className="aether-input"
              style={{ flex: 1, minWidth: 220 }}
              placeholder="Buscar en el historial..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="tabs-row">
              {(["all", "text", "link", "color", "code"] as const).map((cat) => (
                <button
                  key={cat}
                  className={`tab-chip ${filter === cat ? "active" : ""}`}
                  onClick={() => setFilter(cat)}
                >
                  {cat === "all" ? "Todos" : categoryLabels[cat]}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {filtered.map((item) => (
              <div key={item.id} className="list-card">
                <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
                  {item.category === "color" && (
                    <span className="swatch" style={{ background: item.content.trim() }} />
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      className={item.category === "code" ? "mono" : ""}
                      style={{
                        fontSize: 13,
                        color: "#eef6fb",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {item.preview}
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 4, alignItems: "center" }}>
                      <span className="pill pill-cyan" style={{ fontSize: 10.5, padding: "2px 8px" }}>
                        {categoryLabels[item.category]}
                      </span>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {item.timestamp}
                      </span>
                      {item.pinned && (
                        <span className="pill" style={{ fontSize: 10.5, padding: "2px 8px" }}>
                          Fijado
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <button
                    className="btn-primary"
                    style={{ padding: "6px 10px", fontSize: 11.5 }}
                    onClick={() => handleCopy(item)}
                    title="Copiar sin formato"
                  >
                    <Copy size={13} /> {copiedId === item.id ? "Copiado" : "Sin formato"}
                  </button>
                  <button
                    className="btn-ghost"
                    style={{
                      padding: "6px 9px",
                      borderColor: item.pinned ? "rgba(34,211,238,0.5)" : undefined,
                    }}
                    onClick={() => onTogglePin(item.id)}
                    title="Fijar / Desfijar"
                  >
                    <Pin size={13} color={item.pinned ? "#22d3ee" : undefined} />
                  </button>
                  <button
                    className="btn-ghost"
                    style={{ padding: "6px 9px" }}
                    onClick={() => onDelete(item.id)}
                    title="Eliminar"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}

            {filtered.length === 0 && (
              <div className="muted" style={{ textAlign: "center", padding: "26px 0" }}>
                No hay elementos en el portapapeles para este filtro.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ClipboardModal;
