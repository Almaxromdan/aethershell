use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LauncherResult {
    pub id: String,
    pub kind: String, // "calc" | "unit" | "action" | "command"
    pub title: String,
    pub subtitle: String,
    pub payload: String,
    pub copy_value: Option<String>,
}

/// Evaluates a math expression prefixed with `=` or direct math expression.
pub fn evaluate_math_expression(raw: &str) -> Result<f64, String> {
    let trimmed = raw.trim();
    let expr = trimmed.strip_prefix('=').unwrap_or(trimmed).trim();
    if expr.is_empty() {
        return Err("Expresión vacía".into());
    }
    let tokens = tokenize(expr)?;
    let mut pos = 0usize;
    let val = parse_expr(&tokens, &mut pos)?;
    if pos < tokens.len() {
        return Err("Tokens inesperados al final de la expresión".into());
    }
    if val.is_nan() || val.is_infinite() {
        return Err("Resultado indefinido (división por cero o fuera de rango)".into());
    }
    Ok(val)
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Num(f64),
    Ident(String),
    Plus,
    Minus,
    Mul,
    Div,
    Mod,
    Pow,
    LParen,
    RParen,
}

fn tokenize(s: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit() || c == '.' {
            let start = i;
            let mut dots = if c == '.' { 1 } else { 0 };
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                if chars[i] == '.' {
                    dots += 1;
                    if dots > 1 {
                        return Err("Número decimal inválido".into());
                    }
                }
                i += 1;
            }
            let num_str: String = chars[start..i].iter().collect();
            let val: f64 = num_str
                .parse()
                .map_err(|_| format!("Número inválido: {num_str}"))?;
            out.push(Token::Num(val));
            continue;
        }
        if c.is_ascii_alphabetic() {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let ident: String = chars[start..i].iter().collect();
            out.push(Token::Ident(ident.to_lowercase()));
            continue;
        }
        match c {
            '+' => out.push(Token::Plus),
            '-' => out.push(Token::Minus),
            '*' | '×' => out.push(Token::Mul),
            '/' | '÷' => out.push(Token::Div),
            '%' => out.push(Token::Mod),
            '^' => out.push(Token::Pow),
            '(' => out.push(Token::LParen),
            ')' => out.push(Token::RParen),
            _ => return Err(format!("Carácter no soportado: '{c}'")),
        }
        i += 1;
    }
    Ok(out)
}

fn parse_expr(tokens: &[Token], pos: &mut usize) -> Result<f64, String> {
    let mut left = parse_term(tokens, pos)?;
    while *pos < tokens.len() {
        match tokens[*pos] {
            Token::Plus => {
                *pos += 1;
                left += parse_term(tokens, pos)?;
            }
            Token::Minus => {
                *pos += 1;
                left -= parse_term(tokens, pos)?;
            }
            _ => break,
        }
    }
    Ok(left)
}

fn parse_term(tokens: &[Token], pos: &mut usize) -> Result<f64, String> {
    let mut left = parse_power(tokens, pos)?;
    while *pos < tokens.len() {
        match tokens[*pos] {
            Token::Mul => {
                *pos += 1;
                left *= parse_power(tokens, pos)?;
            }
            Token::Div => {
                *pos += 1;
                let right = parse_power(tokens, pos)?;
                if right.abs() < f64::EPSILON {
                    return Err("División por cero".into());
                }
                left /= right;
            }
            Token::Mod => {
                *pos += 1;
                let right = parse_power(tokens, pos)?;
                if right.abs() < f64::EPSILON {
                    return Err("Módulo por cero".into());
                }
                left %= right;
            }
            _ => break,
        }
    }
    Ok(left)
}

fn parse_power(tokens: &[Token], pos: &mut usize) -> Result<f64, String> {
    let base = parse_unary(tokens, pos)?;
    if *pos < tokens.len() && tokens[*pos] == Token::Pow {
        *pos += 1;
        let exp = parse_power(tokens, pos)?;
        return Ok(base.powf(exp));
    }
    Ok(base)
}

fn parse_unary(tokens: &[Token], pos: &mut usize) -> Result<f64, String> {
    if *pos < tokens.len() {
        match tokens[*pos] {
            Token::Minus => {
                *pos += 1;
                return Ok(-parse_unary(tokens, pos)?);
            }
            Token::Plus => {
                *pos += 1;
                return parse_unary(tokens, pos);
            }
            _ => {}
        }
    }
    parse_primary(tokens, pos)
}

fn parse_primary(tokens: &[Token], pos: &mut usize) -> Result<f64, String> {
    if *pos >= tokens.len() {
        return Err("Expresión incompleta".into());
    }
    match &tokens[*pos] {
        Token::Num(n) => {
            let val = *n;
            *pos += 1;
            Ok(val)
        }
        Token::Ident(name) => {
            let fn_name = name.clone();
            *pos += 1;
            if *pos < tokens.len() && tokens[*pos] == Token::LParen {
                *pos += 1;
                let arg = parse_expr(tokens, pos)?;
                if *pos >= tokens.len() || tokens[*pos] != Token::RParen {
                    return Err("Falta paréntesis de cierre".into());
                }
                *pos += 1;
                match fn_name.as_str() {
                    "sqrt" => Ok(arg.sqrt()),
                    "abs" => Ok(arg.abs()),
                    "sin" => Ok(arg.sin()),
                    "cos" => Ok(arg.cos()),
                    "tan" => Ok(arg.tan()),
                    "round" => Ok(arg.round()),
                    "floor" => Ok(arg.floor()),
                    "ceil" => Ok(arg.ceil()),
                    "ln" => Ok(arg.ln()),
                    "log" => Ok(arg.log10()),
                    _ => Err(format!("Función desconocida: {fn_name}")),
                }
            } else {
                match fn_name.as_str() {
                    "pi" => Ok(std::f64::consts::PI),
                    "e" => Ok(std::f64::consts::E),
                    _ => Err(format!("Constante desconocida: {fn_name}")),
                }
            }
        }
        Token::LParen => {
            *pos += 1;
            let val = parse_expr(tokens, pos)?;
            if *pos >= tokens.len() || tokens[*pos] != Token::RParen {
                return Err("Falta paréntesis de cierre".into());
            }
            *pos += 1;
            Ok(val)
        }
        _ => Err("Sintaxis de expresión inválida".into()),
    }
}

pub fn format_number(val: f64) -> String {
    if (val - val.round()).abs() < 1e-9 && val.abs() < 1e15 {
        format!("{}", val.round() as i64)
    } else {
        let s = format!("{val:.6}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// Converts units like `12 km to mi`, `30 c a f`, `4 gb en mb`.
pub fn convert_units(query: &str) -> Option<(String, String)> {
    let normalized = query.trim().to_lowercase();
    let tokens: Vec<&str> = normalized.split_whitespace().collect();
    if tokens.len() != 4 {
        return None;
    }
    let value: f64 = tokens[0].parse().ok()?;
    let from = tokens[1];
    let connector = tokens[2];
    let to = tokens[3];
    if !matches!(connector, "to" | "in" | "a" | "en" | "->") {
        return None;
    }

    // Temperature
    if let Some(res) = convert_temp(value, from, to) {
        return Some((
            format!("{} {}", format_number(res), to.to_uppercase()),
            format!("{} {} = {} {}", tokens[0], from, format_number(res), to),
        ));
    }

    // Factor-based categories: (category, factor_to_base)
    let (cat_from, fac_from) = unit_factor(from)?;
    let (cat_to, fac_to) = unit_factor(to)?;
    if cat_from != cat_to {
        return None;
    }
    let result = value * fac_from / fac_to;
    Some((
        format!("{} {}", format_number(result), to),
        format!("{} {} = {} {}", tokens[0], from, format_number(result), to),
    ))
}

fn convert_temp(val: f64, from: &str, to: &str) -> Option<f64> {
    let f = match from {
        "c" | "celsius" => "c",
        "f" | "fahrenheit" => "f",
        "k" | "kelvin" => "k",
        _ => return None,
    };
    let t = match to {
        "c" | "celsius" => "c",
        "f" | "fahrenheit" => "f",
        "k" | "kelvin" => "k",
        _ => return None,
    };
    let celsius = match f {
        "c" => val,
        "f" => (val - 32.0) * 5.0 / 9.0,
        "k" => val - 273.15,
        _ => unreachable!(),
    };
    let out = match t {
        "c" => celsius,
        "f" => celsius * 9.0 / 5.0 + 32.0,
        "k" => celsius + 273.15,
        _ => unreachable!(),
    };
    Some(out)
}

fn unit_factor(unit: &str) -> Option<(&'static str, f64)> {
    match unit {
        // Length -> meters
        "mm" => Some(("length", 0.001)),
        "cm" => Some(("length", 0.01)),
        "m" | "metro" | "metros" => Some(("length", 1.0)),
        "km" => Some(("length", 1000.0)),
        "in" | "pulgada" | "pulgadas" => Some(("length", 0.0254)),
        "ft" | "pie" | "pies" => Some(("length", 0.3048)),
        "yd" => Some(("length", 0.9144)),
        "mi" | "milla" | "millas" => Some(("length", 1609.344)),

        // Mass -> grams
        "mg" => Some(("mass", 0.001)),
        "g" | "gr" => Some(("mass", 1.0)),
        "kg" => Some(("mass", 1000.0)),
        "oz" => Some(("mass", 28.349523125)),
        "lb" | "lbs" => Some(("mass", 453.59237)),

        // Data -> bytes (binary/IEC-common 1024 for RAM/OS sizing)
        "b" | "bytes" => Some(("data", 1.0)),
        "kb" => Some(("data", 1024.0)),
        "mb" => Some(("data", 1024.0 * 1024.0)),
        "gb" => Some(("data", 1024.0 * 1024.0 * 1024.0)),
        "tb" => Some(("data", 1024.0 * 1024.0 * 1024.0 * 1024.0)),

        // Speed -> m/s
        "m/s" | "ms" => Some(("speed", 1.0)),
        "km/h" | "kmh" | "kph" => Some(("speed", 1.0 / 3.6)),
        "mph" => Some(("speed", 0.44704)),

        // Time -> seconds
        "s" | "sec" | "seg" => Some(("time", 1.0)),
        "min" => Some(("time", 60.0)),
        "h" | "hr" | "hora" | "horas" => Some(("time", 3600.0)),
        "d" | "dia" | "dias" => Some(("time", 86400.0)),

        _ => None,
    }
}

pub fn parse_hex_color(raw: &str) -> Option<(u8, u8, u8, String)> {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix('#')?;
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
        let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
        let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
        let normalized = format!("#{}", hex.to_uppercase());
        return Some((r, g, b, normalized));
    }
    if hex.len() == 3 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        let r = u8::from_str_radix(&hex[0..1].repeat(2), 16).ok()?;
        let g = u8::from_str_radix(&hex[1..2].repeat(2), 16).ok()?;
        let b = u8::from_str_radix(&hex[2..3].repeat(2), 16).ok()?;
        let normalized = format!("#{:02X}{:02X}{:02X}", r, g, b);
        return Some((r, g, b, normalized));
    }
    None
}

pub fn parse_timer_command(raw: &str) -> Option<(u64, String)> {
    let lower = raw.trim().to_lowercase();
    let rest = lower
        .strip_prefix("timer ")
        .or_else(|| lower.strip_prefix("temporizador "))?;
    let token = rest.trim();
    if let Some(m) = token.strip_suffix('m') {
        let mins: u64 = m.trim().parse().ok()?;
        if mins > 0 {
            return Some((mins * 60, format!("{mins} min")));
        }
    } else if let Some(s) = token.strip_suffix('s') {
        let secs: u64 = s.trim().parse().ok()?;
        if secs > 0 {
            return Some((secs, format!("{secs} seg")));
        }
    } else if let Ok(mins) = token.parse::<u64>() {
        if mins > 0 {
            return Some((mins * 60, format!("{mins} min")));
        }
    }
    None
}

pub fn query_launcher(query: &str) -> Vec<LauncherResult> {
    let trimmed = query.trim();
    let mut results = Vec::new();

    // 1. Instant Calculator (= ...)
    if trimmed.starts_with('=') {
        match evaluate_math_expression(trimmed) {
            Ok(val) => {
                let formatted = format_number(val);
                results.push(LauncherResult {
                    id: "calc-res".into(),
                    kind: "calc".into(),
                    title: formatted.clone(),
                    subtitle: format!("Calculadora instantánea · {}", trimmed),
                    payload: "copy".into(),
                    copy_value: Some(formatted),
                });
            }
            Err(err) => {
                results.push(LauncherResult {
                    id: "calc-err".into(),
                    kind: "calc".into(),
                    title: "Sintaxis de cálculo".into(),
                    subtitle: err,
                    payload: "".into(),
                    copy_value: None,
                });
            }
        }
        return results;
    }

    // 2. Color inspector (#HEX -> RGB)
    if let Some((r, g, b, hex_norm)) = parse_hex_color(trimmed) {
        let rgb_str = format!("rgb({r}, {g}, {b})");
        results.push(LauncherResult {
            id: "color-rgb".into(),
            kind: "calc".into(),
            title: format!("{hex_norm}  →  {rgb_str}"),
            subtitle: "Conversor de color · Clic o Enter para copiar RGB".into(),
            payload: format!("color:{hex_norm}"),
            copy_value: Some(rgb_str),
        });
    }

    // 3. Instant Timer (timer 5m / timer 90s)
    if let Some((secs, label)) = parse_timer_command(trimmed) {
        results.push(LauncherResult {
            id: "timer-start".into(),
            kind: "action".into(),
            title: format!("Iniciar temporizador de {label}"),
            subtitle: "Cuenta regresiva en vivo dentro de la Isla Dinámica".into(),
            payload: format!("timer:{secs}"),
            copy_value: None,
        });
    }

    // 4. Quick Note (nota ...)
    if let Some(note_text) = trimmed.strip_prefix("nota ").or_else(|| trimmed.strip_prefix("note ")) {
        let clean = note_text.trim();
        if !clean.is_empty() {
            results.push(LauncherResult {
                id: "quick-note".into(),
                kind: "action".into(),
                title: format!("Guardar nota rápida: {clean}"),
                subtitle: "Fija la nota al instante en tu Portapapeles Visual".into(),
                payload: format!("note:{clean}"),
                copy_value: None,
            });
        }
    }

    // 5. Web Search shortcuts (? query, yt query, gh query)
    if let Some(q) = trimmed.strip_prefix("? ") {
        let q = q.trim();
        if !q.is_empty() {
            let encoded = q.replace(' ', "+");
            results.push(LauncherResult {
                id: "web-google".into(),
                kind: "action".into(),
                title: format!("Buscar en Google: {q}"),
                subtitle: "Abrir búsqueda en tu navegador".into(),
                payload: format!("url:https://www.google.com/search?q={encoded}"),
                copy_value: None,
            });
        }
    } else if let Some(q) = trimmed.strip_prefix("yt ") {
        let q = q.trim();
        if !q.is_empty() {
            let encoded = q.replace(' ', "+");
            results.push(LauncherResult {
                id: "web-yt".into(),
                kind: "action".into(),
                title: format!("Buscar en YouTube: {q}"),
                subtitle: "Abrir resultados en YouTube".into(),
                payload: format!("url:https://www.youtube.com/results?search_query={encoded}"),
                copy_value: None,
            });
        }
    }

    // 6. Unit conversion
    if let Some((answer, desc)) = convert_units(trimmed) {
        results.push(LauncherResult {
            id: "unit-res".into(),
            kind: "unit".into(),
            title: answer.clone(),
            subtitle: format!("Conversor de unidades · {desc}"),
            payload: "copy".into(),
            copy_value: Some(answer),
        });
    }

    // 7. Direct shell command prefix (> ...)
    if let Some(cmd) = trimmed.strip_prefix('>') {
        let cmd_trim = cmd.trim();
        if !cmd_trim.is_empty() {
            results.push(LauncherResult {
                id: "run-cmd".into(),
                kind: "command".into(),
                title: format!("Ejecutar: {cmd_trim}"),
                subtitle: "Ejecutar comando en PowerShell y mostrar salida".into(),
                payload: format!("cmd:{cmd_trim}"),
                copy_value: None,
            });
        }
    }

    // 8. Built-in AetherShell actions & Windows apps
    let catalog = vec![
        (
            "sys:purge_ram",
            "action",
            "Depurar RAM ahora (Liberar memoria inactiva)",
            "Recorta working sets de procesos en segundo plano sin cerrar apps",
            "system:purge_ram",
        ),
        (
            "sys:theme",
            "action",
            "Cambiar tema (Negro Translúcido ↔ Claro Cristal)",
            "Alterna la apariencia de la Isla Dinámica y el Spotlight",
            "system:toggle_theme",
        ),
        (
            "mod:settings",
            "action",
            "Configuración de AetherShell",
            "Tema claro/oscuro, transparencia, pestañas intercambiables y RAM",
            "module:settings",
        ),
        (
            "mod:clipboard",
            "action",
            "Portapapeles Visual",
            "Historial con categorías, fijado y copiado sin formato",
            "module:clipboard",
        ),
        (
            "mod:monitor",
            "action",
            "Monitor de Sistema y Perfiles",
            "CPU, RAM, disco, procesos claros y perfiles de energía",
            "module:monitor",
        ),
        (
            "mod:converter",
            "action",
            "Convertidor Universal Offline",
            "Word a PDF, Video a MP3/WAV, PNG/JPG/WebP y Markdown a HTML",
            "module:converter",
        ),
        (
            "mod:files",
            "action",
            "Dropzone, Descargas y Disco",
            "Renombrado en lote, organizador dry-run y mapa de espacio",
            "module:files",
        ),
        (
            "mod:ergonomics",
            "action",
            "Ergonomía 20-20-20 y Layouts",
            "Asistente visual y restauración de ventanas guardadas",
            "module:ergonomics",
        ),
        (
            "prof:trabajo",
            "action",
            "Perfil: Trabajo",
            "Equilibrio completo con telemetría y alertas 20-20-20",
            "profile:work",
        ),
        (
            "prof:enfoque",
            "action",
            "Perfil: Enfoque",
            "Mínimas distracciones y animaciones suaves",
            "profile:focus",
        ),
        (
            "prof:juego",
            "action",
            "Perfil: Juego (Ultra Ligero)",
            "Pausa animaciones y telemetría para máximo rendimiento",
            "profile:game",
        ),
        (
            "prof:reunion",
            "action",
            "Perfil: Reunión",
            "Silencia recordatorios emergentes durante llamadas",
            "profile:meeting",
        ),
        (
            "app:explorer",
            "action",
            "Explorador de Archivos",
            "Abrir explorador nativo de Windows 11",
            "launch:explorer",
        ),
        (
            "app:terminal",
            "action",
            "Windows Terminal",
            "Abrir consola de comandos",
            "launch:terminal",
        ),
        (
            "app:settings",
            "action",
            "Configuración de Windows",
            "Abrir panel ms-settings:",
            "launch:settings",
        ),
        (
            "app:taskmgr",
            "action",
            "Administrador de Tareas",
            "Abrir Task Manager de Windows",
            "launch:taskmgr",
        ),
        (
            "app:lock",
            "action",
            "Bloquear Pantalla de Windows",
            "Bloquea la sesión actual inmediatamente",
            "launch:lock",
        ),
        (
            "sys:restore",
            "action",
            "Restaurar Win11 (Modo Seguro)",
            "Mostrar barra clásica, quitar fast-boot y cerrar AetherShell",
            "system:restore",
        ),
    ];

    let q_lower = trimmed.to_lowercase();
    for (id, kind, title, subtitle, payload) in catalog {
        if q_lower.is_empty()
            || title.to_lowercase().contains(&q_lower)
            || subtitle.to_lowercase().contains(&q_lower)
            || payload.to_lowercase().contains(&q_lower)
        {
            results.push(LauncherResult {
                id: id.into(),
                kind: kind.into(),
                title: title.into(),
                subtitle: subtitle.into(),
                payload: payload.into(),
                copy_value: None,
            });
        }
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_arithmetic_and_functions() {
        assert!((evaluate_math_expression("= 2 + 3 * 4").unwrap() - 14.0).abs() < 1e-9);
        assert!((evaluate_math_expression("= (10 + 5) * 2").unwrap() - 30.0).abs() < 1e-9);
        assert!((evaluate_math_expression("= sqrt(144) + 2^3").unwrap() - 20.0).abs() < 1e-9);
        assert!(evaluate_math_expression("= 10 / 0").is_err());
    }

    #[test]
    fn converts_units_accurately() {
        let (res, _) = convert_units("10 km a mi").unwrap();
        assert!(res.starts_with("6.2137"));

        let (temp, _) = convert_units("100 c to f").unwrap();
        assert_eq!(temp, "212 F");

        let (data, _) = convert_units("2 gb en mb").unwrap();
        assert_eq!(data, "2048 mb");

        assert!(convert_units("10 km to kg").is_none());
    }

    #[test]
    fn launcher_search_matches_modules_and_math() {
        let calc = query_launcher("= 50 * 4");
        assert_eq!(calc[0].kind, "calc");
        assert_eq!(calc[0].title, "200");

        let mods = query_launcher("portapapeles");
        assert!(mods.iter().any(|r| r.payload == "module:clipboard"));

        let color = query_launcher("#22d3ee");
        assert_eq!(color[0].copy_value.as_deref(), Some("rgb(34, 211, 238)"));

        let timer = query_launcher("timer 5m");
        assert_eq!(timer[0].payload, "timer:300");
    }
}
