use chrono::Local;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ClipboardCategory {
    Text,
    Link,
    Color,
    Code,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardEntry {
    pub id: String,
    pub content: String,
    pub preview: String,
    pub category: ClipboardCategory,
    pub pinned: bool,
    pub timestamp: String,
}

pub struct ClipboardStore {
    pub entries: Mutex<Vec<ClipboardEntry>>,
    pub last_sequence: Mutex<u32>,
}

impl Default for ClipboardStore {
    fn default() -> Self {
        Self {
            entries: Mutex::new(Vec::new()),
            last_sequence: Mutex::new(0),
        }
    }
}

pub fn classify_clipboard_text(text: &str) -> ClipboardCategory {
    let trimmed = text.trim();

    // Color: #RGB, #RRGGBB, #RRGGBBAA, rgb(...), hsl(...)
    if is_color_string(trimmed) {
        return ClipboardCategory::Color;
    }

    // Link: http:// or https:// single line
    if !trimmed.contains('\n')
        && (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
    {
        return ClipboardCategory::Link;
    }

    // Code heuristics
    let code_markers = [
        "fn ",
        "function ",
        "const ",
        "let ",
        "import ",
        "export ",
        "class ",
        "SELECT ",
        "CREATE TABLE",
        "=>",
        "{",
        "</",
        "#!/",
    ];
    let has_multiline_code = trimmed.contains('\n')
        && (trimmed.contains(';') || trimmed.contains('{') || trimmed.contains("=>"));
    if has_multiline_code
        || code_markers.iter().any(|m| trimmed.contains(m))
        || ((trimmed.starts_with('{') && trimmed.ends_with('}'))
            || (trimmed.starts_with('[') && trimmed.ends_with(']')))
    {
        return ClipboardCategory::Code;
    }

    ClipboardCategory::Text
}

fn is_color_string(s: &str) -> bool {
    if let Some(hex) = s.strip_prefix('#') {
        return matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let lower = s.to_lowercase();
    (lower.starts_with("rgb(") || lower.starts_with("rgba(") || lower.starts_with("hsl("))
        && lower.ends_with(')')
}

impl ClipboardStore {
    pub fn record_text(&self, text: String) -> Option<ClipboardEntry> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return None;
        }
        let mut guard = self.entries.lock().ok()?;
        if let Some(existing) = guard.first() {
            if existing.content == text {
                return None;
            }
        }
        // Remove duplicate unpinned copy
        guard.retain(|e| e.pinned || e.content != text);

        let category = classify_clipboard_text(&text);
        let preview = if text.chars().count() > 180 {
            let cut: String = text.chars().take(180).collect();
            format!("{cut}...")
        } else {
            text.clone()
        };

        let entry = ClipboardEntry {
            id: format!(
                "clip-{}-{}",
                Local::now().timestamp_millis(),
                guard.len() + 1
            ),
            content: text,
            preview,
            category,
            pinned: false,
            timestamp: Local::now().format("%H:%M:%S").to_string(),
        };

        guard.insert(0, entry.clone());
        // Keep up to 60 items (never dropping pinned)
        if guard.len() > 60 {
            let mut count = 0;
            guard.retain(|e| {
                count += 1;
                e.pinned || count <= 60
            });
        }
        Some(entry)
    }

    pub fn list(&self) -> Vec<ClipboardEntry> {
        let mut items = self
            .entries
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        items.sort_by(|a, b| b.pinned.cmp(&a.pinned));
        items
    }

    pub fn toggle_pin(&self, id: &str) -> Vec<ClipboardEntry> {
        if let Ok(mut guard) = self.entries.lock() {
            if let Some(item) = guard.iter_mut().find(|e| e.id == id) {
                item.pinned = !item.pinned;
            }
        }
        self.list()
    }

    pub fn delete_entry(&self, id: &str) -> Vec<ClipboardEntry> {
        if let Ok(mut guard) = self.entries.lock() {
            guard.retain(|e| e.id != id);
        }
        self.list()
    }

    pub fn clear_unpinned(&self) -> Vec<ClipboardEntry> {
        if let Ok(mut guard) = self.entries.lock() {
            guard.retain(|e| e.pinned);
        }
        self.list()
    }

    pub fn poll_system_clipboard(&self) -> Option<ClipboardEntry> {
        #[cfg(windows)]
        {
            let seq = unsafe {
                windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber()
            };
            if let Ok(mut last) = self.last_sequence.lock() {
                if seq == *last {
                    return None;
                }
                *last = seq;
            }
        }

        let mut cb = arboard::Clipboard::new().ok()?;
        let text = cb.get_text().ok()?;
        self.record_text(text)
    }
}

pub fn copy_plain_text_to_system(text: &str) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| format!("Error de portapapeles: {e}"))?;
    cb.set_text(text.to_string())
        .map_err(|e| format!("No se pudo copiar sin formato: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_clipboard_categories() {
        assert_eq!(classify_clipboard_text("#22d3ee"), ClipboardCategory::Color);
        assert_eq!(
            classify_clipboard_text("rgb(10, 20, 30)"),
            ClipboardCategory::Color
        );
        assert_eq!(
            classify_clipboard_text("https://github.com/tauri-apps/tauri"),
            ClipboardCategory::Link
        );
        assert_eq!(
            classify_clipboard_text("fn main() { println!(\"ok\"); }"),
            ClipboardCategory::Code
        );
        assert_eq!(
            classify_clipboard_text("Recordatorio: revisar notas de reunión"),
            ClipboardCategory::Text
        );
    }

    #[test]
    fn store_pins_and_clears_unpinned() {
        let store = ClipboardStore::default();
        let e1 = store.record_text("Primer texto".into()).unwrap();
        store.record_text("#06b6d4".into()).unwrap();
        store.toggle_pin(&e1.id);
        let after_clear = store.clear_unpinned();
        assert_eq!(after_clear.len(), 1);
        assert_eq!(after_clear[0].content, "Primer texto");
    }
}
