use image::ImageFormat;
use pulldown_cmark::{html, Options, Parser};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use zip::ZipArchive;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionResult {
    pub input_path: String,
    pub output_path: String,
    pub engine: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConverterCapabilities {
    pub ffmpeg_available: bool,
    pub office_or_libreoffice_available: bool,
}

pub fn check_capabilities() -> ConverterCapabilities {
    let ffmpeg_available = find_ffmpeg().is_some();
    let office_or_libreoffice_available = find_soffice().is_some() || cfg!(windows);
    ConverterCapabilities {
        ffmpeg_available,
        office_or_libreoffice_available,
    }
}

pub fn convert_file_offline(
    input_path: &str,
    target_format: &str,
) -> Result<ConversionResult, String> {
    let input = Path::new(input_path);
    if !input.exists() {
        return Err(format!("El archivo no existe: {input_path}"));
    }

    let ext = input
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let target = target_format.trim().trim_start_matches('.').to_lowercase();
    let output = build_output_path(input, &target);

    match (ext.as_str(), target.as_str()) {
        ("png" | "jpg" | "jpeg" | "webp", "png" | "jpg" | "jpeg" | "webp") => {
            convert_image(input, &output, &target)?;
            Ok(ConversionResult {
                input_path: input_path.into(),
                output_path: output.display().to_string(),
                engine: "Rust Image Codec (offline)".into(),
                message: format!("Imagen convertida a {}", target.to_uppercase()),
            })
        }
        ("md" | "markdown" | "txt", "html") => {
            convert_markdown_or_txt_to_html(input, &output, ext == "md" || ext == "markdown")?;
            Ok(ConversionResult {
                input_path: input_path.into(),
                output_path: output.display().to_string(),
                engine: "Rust pulldown-cmark (offline)".into(),
                message: "Documento convertido a HTML5 autocontenido".into(),
            })
        }
        ("doc" | "docx", "pdf") => {
            let engine = convert_word_to_pdf(input, &output)?;
            Ok(ConversionResult {
                input_path: input_path.into(),
                output_path: output.display().to_string(),
                engine,
                message: "Documento Word exportado a PDF".into(),
            })
        }
        ("mp4" | "mkv" | "mov" | "avi" | "webm", "mp3" | "wav") => {
            convert_video_to_audio(input, &output, &target)?;
            Ok(ConversionResult {
                input_path: input_path.into(),
                output_path: output.display().to_string(),
                engine: "FFmpeg (offline)".into(),
                message: format!("Audio extraído a {}", target.to_uppercase()),
            })
        }
        _ => Err(format!(
            "Conversión no soportada: .{ext} -> .{target}"
        )),
    }
}

fn build_output_path(input: &Path, target_ext: &str) -> PathBuf {
    let parent = input.parent().unwrap_or_else(|| Path::new("."));
    let stem = input
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "output".into());
    let mut candidate = parent.join(format!("{stem}.{target_ext}"));
    if candidate == input || candidate.exists() {
        candidate = parent.join(format!("{stem}_aether.{target_ext}"));
    }
    candidate
}

fn convert_image(input: &Path, output: &Path, target: &str) -> Result<(), String> {
    let img = image::open(input).map_err(|e| format!("No se pudo leer la imagen: {e}"))?;
    let format = match target {
        "png" => ImageFormat::Png,
        "jpg" | "jpeg" => ImageFormat::Jpeg,
        "webp" => ImageFormat::WebP,
        _ => return Err(format!("Formato de imagen no soportado: {target}")),
    };
    if format == ImageFormat::Jpeg {
        let rgb = img.to_rgb8();
        rgb.save_with_format(output, format)
            .map_err(|e| format!("Error al guardar JPG: {e}"))?;
    } else {
        img.save_with_format(output, format)
            .map_err(|e| format!("Error al guardar {target}: {e}"))?;
    }
    Ok(())
}

pub fn render_markdown_document_html(source: &str, title: &str, is_markdown: bool) -> String {
    let body = if is_markdown {
        let mut opts = Options::empty();
        opts.insert(Options::ENABLE_TABLES);
        opts.insert(Options::ENABLE_STRIKETHROUGH);
        opts.insert(Options::ENABLE_TASKLISTS);
        let parser = Parser::new_ext(source, opts);
        let mut out = String::new();
        html::push_html(&mut out, parser);
        out
    } else {
        let escaped = source
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        format!("<pre class=\"plain-text\">{escaped}</pre>")
    };

    format!(
        r#"<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{title}</title>
  <style>
    body {{
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      background: #070a0f;
      color: #e2e8f0;
      max-width: 860px;
      margin: 48px auto;
      padding: 32px;
      line-height: 1.65;
      border: 1px solid rgba(34, 211, 238, 0.2);
      border-radius: 16px;
    }}
    h1, h2, h3 {{ color: #22d3ee; }}
    a {{ color: #14b8a6; }}
    code, pre {{ background: #0f172a; padding: 2px 6px; border-radius: 6px; }}
    pre {{ padding: 16px; overflow-x: auto; }}
    table {{ border-collapse: collapse; width: 100%; }}
    th, td {{ border: 1px solid #1e293b; padding: 8px 12px; text-align: left; }}
  </style>
</head>
<body>
{body}
</body>
</html>"#
    )
}

fn convert_markdown_or_txt_to_html(
    input: &Path,
    output: &Path,
    is_markdown: bool,
) -> Result<(), String> {
    let raw = fs::read_to_string(input)
        .map_err(|e| format!("No se pudo leer el texto: {e}"))?;
    let title = input
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Documento".into());
    let doc = render_markdown_document_html(&raw, &title, is_markdown);
    fs::write(output, doc).map_err(|e| format!("Error al escribir HTML: {e}"))?;
    Ok(())
}

fn find_soffice() -> Option<PathBuf> {
    let candidates = [
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    ];
    for c in candidates {
        let p = PathBuf::from(c);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn find_ffmpeg() -> Option<String> {
    let mut cmd = Command::new("ffmpeg");
    cmd.arg("-version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    if cmd.output().is_ok() {
        return Some("ffmpeg".into());
    }
    let common = [
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
    ];
    for c in common {
        if Path::new(c).exists() {
            return Some(c.into());
        }
    }
    None
}

fn convert_word_to_pdf(input: &Path, output: &Path) -> Result<String, String> {
    // 1. Try LibreOffice if installed
    if let Some(soffice) = find_soffice() {
        let out_dir = output.parent().unwrap_or_else(|| Path::new("."));
        let status = Command::new(soffice)
            .args(["--headless", "--convert-to", "pdf", "--outdir"])
            .arg(out_dir)
            .arg(input)
            .status();
        if let Ok(s) = status {
            if s.success() {
                let default_out = out_dir.join(format!(
                    "{}.pdf",
                    input.file_stem().unwrap_or_default().to_string_lossy()
                ));
                if default_out != *output && default_out.exists() {
                    let _ = fs::rename(&default_out, output);
                }
                if output.exists() {
                    return Ok("LibreOffice Headless (offline)".into());
                }
            }
        }
    }

    // 2. Try Microsoft Word COM Automation on Windows
    #[cfg(windows)]
    {
        let in_str = input.display().to_string().replace('\'', "''");
        let out_str = output.display().to_string().replace('\'', "''");
        let ps = format!(
            "$w = New-Object -ComObject Word.Application; $w.Visible = $false; \
             try {{ $d = $w.Documents.Open('{in_str}', $false, $true); \
             $d.SaveAs([ref]'{out_str}', [ref]17); $d.Close($false); }} \
             finally {{ $w.Quit(); }}"
        );
        use std::os::windows::process::CommandExt;
        if let Ok(status) = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .creation_flags(0x0800_0000)
            .status()
        {
            if status.success() && output.exists() {
                return Ok("Microsoft Word COM (offline)".into());
            }
        }
    }

    // 3. Built-in pure-Rust .docx -> PDF fallback (no external software required)
    let ext = input
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if ext == "docx" {
        let paragraphs = extract_docx_paragraphs(input)?;
        let pdf_bytes = build_minimal_pdf(&paragraphs);
        fs::write(output, pdf_bytes).map_err(|e| format!("Error al escribir PDF: {e}"))?;
        return Ok("Motor Rust DOCX->PDF integrado (offline)".into());
    }

    Err("Para convertir archivos .doc antiguos se requiere Microsoft Word o LibreOffice instalado.".into())
}

pub fn extract_docx_paragraphs(path: &Path) -> Result<Vec<String>, String> {
    let file = fs::File::open(path).map_err(|e| format!("No se pudo abrir .docx: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Archivo .docx inválido: {e}"))?;
    let mut xml_file = archive
        .by_name("word/document.xml")
        .map_err(|_| "El archivo .docx no contiene word/document.xml".to_string())?;
    let mut xml = String::new();
    xml_file
        .read_to_string(&mut xml)
        .map_err(|e| format!("Error leyendo XML de .docx: {e}"))?;

    Ok(parse_docx_xml_text(&xml))
}

pub fn parse_docx_xml_text(xml: &str) -> Vec<String> {
    let mut paragraphs = Vec::new();
    for part in xml.split("</w:p>") {
        let mut line = String::new();
        let mut rest = part;
        while let Some(idx) = rest.find("<w:t") {
            let after_open = &rest[idx..];
            if let Some(gt) = after_open.find('>') {
                let content_start = &after_open[gt + 1..];
                if let Some(end_t) = content_start.find("</w:t>") {
                    line.push_str(&unescape_xml(&content_start[..end_t]));
                    rest = &content_start[end_t + 6..];
                    continue;
                }
            }
            break;
        }
        let cleaned = line.trim().to_string();
        if !cleaned.is_empty() {
            paragraphs.push(cleaned);
        }
    }
    if paragraphs.is_empty() {
        paragraphs.push("(Documento sin texto visible)".into());
    }
    paragraphs
}

fn unescape_xml(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

/// Builds a valid multi-page PDF 1.4 document with wrapped paragraphs.
pub fn build_minimal_pdf(paragraphs: &[String]) -> Vec<u8> {
    let mut lines: Vec<String> = Vec::new();
    for p in paragraphs {
        let mut current = String::new();
        for word in p.split_whitespace() {
            if current.len() + word.len() + 1 > 82 {
                lines.push(current);
                current = word.to_string();
            } else {
                if !current.is_empty() {
                    current.push(' ');
                }
                current.push_str(word);
            }
        }
        if !current.is_empty() {
            lines.push(current);
        }
        lines.push(String::new());
    }

    let lines_per_page = 46usize;
    let chunks: Vec<&[String]> = if lines.is_empty() {
        vec![&[]]
    } else {
        lines.chunks(lines_per_page).collect()
    };

    let mut pdf = Vec::<u8>::new();
    pdf.extend_from_slice(b"%PDF-1.4\n");

    let mut offsets: Vec<usize> = Vec::new();
    let mut obj_id = 1usize;

    let pages_obj_id = 2usize;
    let font_obj_id = 3usize;
    let mut page_ids = Vec::new();
    let mut content_streams: Vec<Vec<u8>> = Vec::new();

    for chunk in &chunks {
        let mut stream = String::from("BT\n/F1 11 Tf\n54 750 Td\n15 TL\n");
        for line in *chunk {
            let safe = sanitize_pdf_text(line);
            stream.push_str(&format!("({safe}) Tj T*\n"));
        }
        stream.push_str("ET\n");
        content_streams.push(stream.into_bytes());
    }

    // Reserve IDs: 1 = Catalog, 2 = Pages, 3 = Font, then pairs (Page, Content)
    let mut next_id = 4usize;
    for _ in 0..chunks.len() {
        page_ids.push(next_id);
        next_id += 2;
    }

    let kids_str: String = page_ids
        .iter()
        .map(|id| format!("{id} 0 R"))
        .collect::<Vec<_>>()
        .join(" ");

    // Obj 1: Catalog
    offsets.push(pdf.len());
    pdf.extend_from_slice(format!("{obj_id} 0 obj\n<< /Type /Catalog /Pages {pages_obj_id} 0 R >>\nendobj\n").as_bytes());
    obj_id += 1;

    // Obj 2: Pages
    offsets.push(pdf.len());
    pdf.extend_from_slice(
        format!(
            "{obj_id} 0 obj\n<< /Type /Pages /Kids [ {kids_str} ] /Count {} >>\nendobj\n",
            page_ids.len()
        )
        .as_bytes(),
    );
    obj_id += 1;

    // Obj 3: Font
    offsets.push(pdf.len());
    pdf.extend_from_slice(
        format!("{obj_id} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n").as_bytes(),
    );

    for (i, stream) in content_streams.iter().enumerate() {
        let p_id = page_ids[i];
        let c_id = p_id + 1;

        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{p_id} 0 obj\n<< /Type /Page /Parent {pages_obj_id} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 {font_obj_id} 0 R >> >> /Contents {c_id} 0 R >>\nendobj\n"
            )
            .as_bytes(),
        );

        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!("{c_id} 0 obj\n<< /Length {} >>\nstream\n", stream.len()).as_bytes(),
        );
        pdf.extend_from_slice(stream);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
    }

    let xref_offset = pdf.len();
    let total_objs = offsets.len() + 1;
    pdf.extend_from_slice(format!("xref\n0 {total_objs}\n0000000000 65535 f \n").as_bytes());
    for off in offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {total_objs} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
        )
        .as_bytes(),
    );
    pdf
}

fn sanitize_pdf_text(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        match ch {
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            '\\' => out.push_str("\\\\"),
            c if c.is_ascii() => out.push(c),
            'á' => out.push('a'),
            'é' => out.push('e'),
            'í' => out.push('i'),
            'ó' => out.push('o'),
            'ú' => out.push('u'),
            'ñ' => out.push('n'),
            'Á' => out.push('A'),
            'É' => out.push('E'),
            'Í' => out.push('I'),
            'Ó' => out.push('O'),
            'Ú' => out.push('U'),
            'Ñ' => out.push('N'),
            _ => out.push('?'),
        }
    }
    out
}

fn convert_video_to_audio(input: &Path, output: &Path, target: &str) -> Result<(), String> {
    let ffmpeg = find_ffmpeg().ok_or_else(|| {
        "FFmpeg no está instalado en el PATH. Instálalo (winget install Gyan.FFmpeg) para extraer audio MP3/WAV desde video.".to_string()
    })?;

    let mut cmd = Command::new(ffmpeg);
    cmd.arg("-y").arg("-i").arg(input).arg("-vn");
    if target == "mp3" {
        cmd.args(["-acodec", "libmp3lame", "-q:a", "2"]);
    } else {
        cmd.args(["-acodec", "pcm_s16le"]);
    }
    cmd.arg(output);

    let out = cmd
        .output()
        .map_err(|e| format!("Error ejecutando FFmpeg: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("FFmpeg falló: {stderr}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_markdown_to_self_contained_html() {
        let html = render_markdown_document_html("# AetherShell\n\nTexto **en negrita**", "Prueba", true);
        assert!(html.contains("<h1>AetherShell</h1>"));
        assert!(html.contains("<strong>en negrita</strong>"));
        assert!(html.contains("<!doctype html>"));
    }

    #[test]
    fn parses_docx_xml_and_builds_valid_pdf_header() {
        let xml = r#"<w:document><w:body><w:p><w:r><w:t>Hola </w:t></w:r><w:r><w:t>AetherShell</w:t></w:r></w:p><w:p><w:r><w:t>Segunda linea</w:t></w:r></w:p></w:body></w:document>"#;
        let paras = parse_docx_xml_text(xml);
        assert_eq!(paras, vec!["Hola AetherShell", "Segunda linea"]);

        let pdf = build_minimal_pdf(&paras);
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.starts_with("%PDF-1.4"));
        assert!(text.contains("%%EOF"));
        assert!(text.contains("(Hola AetherShell)"));
    }
}
