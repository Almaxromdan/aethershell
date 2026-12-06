use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchRenameRule {
    pub prefix: String,
    pub suffix: String,
    pub find_text: String,
    pub replace_text: String,
    pub use_numbering: bool,
    pub start_number: usize,
    pub case_mode: String, // "keep" | "lower" | "upper" | "slug"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenamePreviewItem {
    pub original_path: String,
    pub original_name: String,
    pub new_name: String,
    pub new_path: String,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizePlanItem {
    pub source_path: String,
    pub file_name: String,
    pub category: String,
    pub target_path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizePlan {
    pub root_dir: String,
    pub items: Vec<OrganizePlanItem>,
    pub category_counts: HashMap<String, usize>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskNodeStat {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub percent: f32,
    pub is_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskAnalysis {
    pub root_path: String,
    pub total_scanned_bytes: u64,
    pub item_count: usize,
    pub top_entries: Vec<DiskNodeStat>,
    pub largest_files: Vec<DiskNodeStat>,
}

pub fn preview_batch_rename(paths: &[String], rule: &BatchRenameRule) -> Vec<RenamePreviewItem> {
    let mut seen_targets = std::collections::HashSet::new();
    let mut out = Vec::new();

    for (idx, raw) in paths.iter().enumerate() {
        let p = Path::new(raw);
        let parent = p.parent().unwrap_or_else(|| Path::new("."));
        let original_name = p
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let stem = p
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let ext = p
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_default();

        let mut new_stem = if !rule.find_text.is_empty() {
            stem.replace(&rule.find_text, &rule.replace_text)
        } else {
            stem
        };

        new_stem = match rule.case_mode.as_str() {
            "lower" => new_stem.to_lowercase(),
            "upper" => new_stem.to_uppercase(),
            "slug" => new_stem
                .to_lowercase()
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                .collect::<String>()
                .trim_matches('-')
                .to_string(),
            _ => new_stem,
        };

        let num_part = if rule.use_numbering {
            format!("_{:03}", rule.start_number + idx)
        } else {
            String::new()
        };

        let new_name = format!("{}{}{}{}{}", rule.prefix, new_stem, rule.suffix, num_part, ext);
        let new_path = parent.join(&new_name);
        let new_path_str = new_path.display().to_string();

        let duplicate_in_batch = !seen_targets.insert(new_path_str.to_lowercase());
        let exists_on_disk = new_path_str != *raw && new_path.exists();

        out.push(RenamePreviewItem {
            original_path: raw.clone(),
            original_name,
            new_name,
            new_path: new_path_str,
            conflict: duplicate_in_batch || exists_on_disk,
        });
    }

    out
}

pub fn apply_batch_rename(items: &[RenamePreviewItem]) -> Result<usize, String> {
    if items.iter().any(|i| i.conflict) {
        return Err("Existen conflictos de nombre en la vista previa; ajusta las reglas antes de aplicar.".into());
    }
    let mut renamed = 0usize;
    for item in items {
        if item.original_path != item.new_path {
            fs::rename(&item.original_path, &item.new_path)
                .map_err(|e| format!("Error al renombrar {}: {e}", item.original_name))?;
            renamed += 1;
        }
    }
    Ok(renamed)
}

pub fn classify_download_category(file_name: &str) -> &'static str {
    let ext = Path::new(file_name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "csv" => {
            "Documentos"
        }
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "ico" => "Imágenes",
        "mp4" | "mkv" | "mov" | "avi" | "webm" => "Videos",
        "mp3" | "wav" | "flac" | "ogg" | "aac" | "m4a" => "Audio",
        "exe" | "msi" | "msix" | "appx" => "Instaladores",
        "zip" | "rar" | "7z" | "tar" | "gz" => "Comprimidos",
        "rs" | "ts" | "tsx" | "js" | "py" | "json" | "html" | "css" | "sql" => "Código",
        _ => "Otros",
    }
}

pub fn preview_downloads_organize(custom_dir: Option<&str>) -> Result<OrganizePlan, String> {
    let root = match custom_dir {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => dirs::download_dir()
            .ok_or_else(|| "No se pudo localizar la carpeta Descargas".to_string())?,
    };
    if !root.exists() {
        return Err(format!("La carpeta no existe: {}", root.display()));
    }

    let entries = fs::read_dir(&root).map_err(|e| format!("Error leyendo carpeta: {e}"))?;
    let mut items = Vec::new();
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut total_bytes = 0u64;

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let file_name = entry.file_name().to_string_lossy().to_string();
        if file_name.starts_with('.') || file_name.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let category = classify_download_category(&file_name).to_string();
        let target_path = root.join(&category).join(&file_name);

        *counts.entry(category.clone()).or_insert(0) += 1;
        total_bytes += size;

        items.push(OrganizePlanItem {
            source_path: path.display().to_string(),
            file_name,
            category,
            target_path: target_path.display().to_string(),
            size_bytes: size,
        });
    }

    Ok(OrganizePlan {
        root_dir: root.display().to_string(),
        items,
        category_counts: counts,
        total_bytes,
    })
}

pub fn apply_downloads_organize(plan: &OrganizePlan) -> Result<Vec<(String, String)>, String> {
    let mut moved_log = Vec::new();
    for item in &plan.items {
        let src = Path::new(&item.source_path);
        if !src.exists() {
            continue;
        }
        let target = PathBuf::from(&item.target_path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("No se pudo crear carpeta {}: {e}", parent.display()))?;
        }
        let final_target = if target.exists() {
            let stem = target
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "file".into());
            let ext = target
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default();
            target
                .parent()
                .unwrap()
                .join(format!("{stem}_dup{ext}"))
        } else {
            target
        };

        fs::rename(src, &final_target)
            .map_err(|e| format!("No se pudo mover {}: {e}", item.file_name))?;
        moved_log.push((
            item.source_path.clone(),
            final_target.display().to_string(),
        ));
    }
    Ok(moved_log)
}

pub fn analyze_disk_space(dir_path: Option<&str>) -> Result<DiskAnalysis, String> {
    let root = match dir_path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => dirs::home_dir().ok_or_else(|| "No se pudo localizar carpeta base".to_string())?,
    };
    if !root.exists() {
        return Err(format!("Ruta no encontrada: {}", root.display()));
    }

    let mut top_buckets: HashMap<PathBuf, u64> = HashMap::new();
    let mut largest_files: Vec<DiskNodeStat> = Vec::new();
    let mut total_bytes = 0u64;
    let mut item_count = 0usize;

    let max_items = 35_000usize; // Cap scan to stay snappy and low-RAM
    for entry in WalkDir::new(&root).max_depth(4).into_iter().flatten() {
        if item_count >= max_items {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        total_bytes += size;
        item_count += 1;

        let path = entry.path();
        if let Ok(rel) = path.strip_prefix(&root) {
            if let Some(first_comp) = rel.components().next() {
                let bucket = root.join(first_comp.as_os_str());
                *top_buckets.entry(bucket).or_insert(0) += size;
            }
        }

        if largest_files.len() < 12 || size > largest_files.last().map(|f| f.size_bytes).unwrap_or(0)
        {
            largest_files.push(DiskNodeStat {
                name: path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default(),
                path: path.display().to_string(),
                size_bytes: size,
                percent: 0.0,
                is_dir: false,
            });
            largest_files.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
            largest_files.truncate(10);
        }
    }

    let denom = total_bytes.max(1) as f32;
    let mut top_entries: Vec<DiskNodeStat> = top_buckets
        .into_iter()
        .map(|(p, sz)| DiskNodeStat {
            name: p
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| p.display().to_string()),
            path: p.display().to_string(),
            size_bytes: sz,
            percent: ((sz as f32 / denom) * 1000.0).round() / 10.0,
            is_dir: p.is_dir(),
        })
        .collect();
    top_entries.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes));
    top_entries.truncate(12);

    for f in &mut largest_files {
        f.percent = ((f.size_bytes as f32 / denom) * 1000.0).round() / 10.0;
    }

    Ok(DiskAnalysis {
        root_path: root.display().to_string(),
        total_scanned_bytes: total_bytes,
        item_count,
        top_entries,
        largest_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_rename_preview_builds_clean_names_and_detects_collisions() {
        let files = vec![
            r"C:\Temp\Foto Vacaciones.jpg".to_string(),
            r"C:\Temp\Otra Foto.jpg".to_string(),
        ];
        let rule = BatchRenameRule {
            prefix: "2026_".into(),
            suffix: "".into(),
            find_text: " ".into(),
            replace_text: "_".into(),
            use_numbering: true,
            start_number: 1,
            case_mode: "slug".into(),
        };
        let prev = preview_batch_rename(&files, &rule);
        assert_eq!(prev[0].new_name, "2026_foto-vacaciones_001.jpg");
        assert_eq!(prev[1].new_name, "2026_otra-foto_002.jpg");
        assert!(!prev[0].conflict);
    }

    #[test]
    fn classifies_download_categories_accurately() {
        assert_eq!(classify_download_category("reporte.pdf"), "Documentos");
        assert_eq!(classify_download_category("setup.exe"), "Instaladores");
        assert_eq!(classify_download_category("wallpaper.webp"), "Imágenes");
        assert_eq!(classify_download_category("backup.7z"), "Comprimidos");
    }
}
