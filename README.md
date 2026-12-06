# AetherShell

Interfaz de escritorio futurista y suite de productividad offline para **Windows 11**, construida con **Tauri v2 (Rust + React/TypeScript + CSS puro)** y empaquetada como instalador nativo `.exe` (NSIS).

## Características

- **Estética Obsidian & Cyan/Teal**: Superficies oscuras con vidrio difuminado (`backdrop-filter`), animaciones aceleradas por GPU (`transform`/`opacity`), carga diferida de módulos (`React.lazy`) y pausa automática en pantalla completa / Modo Juego.
- **Integración Segura con Windows 11**:
  - Oculta de forma reversible `Shell_TrayWnd` al iniciar.
  - Registro opcional de arranque inmediato (`--fast-boot` en `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`).
  - Botón **Restaurar Win11** (y protección automática al salir o ante fallos) que devuelve la barra de tareas clásica y quita el inicio automático sin modificar archivos del sistema.
- **Módulos Integrados**:
  1. **Lanzador Inteligente (`Alt + Espacio`)**: calculadora instantánea (`= ...`), conversor de unidades, comandos (`> ...`) y acciones.
  2. **Portapapeles Visual**: historial categorizado (texto, enlaces, colores `#HEX`, código), fijado y copiado sin formato.
  3. **Monitor Simplificado y Perfiles**: CPU, RAM, discos y procesos en lenguaje claro + perfiles (*Trabajo*, *Enfoque*, *Juego*, *Reunión*).
  4. **Convertidor Universal Offline**: Word (`.doc`/`.docx`) a PDF, video a MP3/WAV (con FFmpeg), imágenes PNG/JPG/WebP entre sí y Markdown/TXT a HTML.
  5. **Dropzone, Descargas y Disco**: renombrado en lote con vista previa, organizador de Descargas en modo *dry-run* con deshacer y analizador visual de espacio en disco.
  6. **Ergonomía 20-20-20 y Layouts de Ventanas**: recordatorios de descanso visual y captura/restauración de geometría de ventanas.

## Desarrollo y Pruebas

```bash
npm install
npm run build
cd src-tauri
cargo test
```

## Compilación de Instalador `.exe` (NSIS)

```bash
npm run tauri build -- --bundles nsis
```

El workflow `.github/workflows/release.yml` compila y publica automáticamente el instalador `.exe` en **GitHub Releases** al subir un tag `v*` (por ejemplo, `v0.1.0`).
