use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use sysinfo::{Disks, System};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskSummary {
    pub name: String,
    pub mount_point: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub used_percent: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessSummary {
    pub pid: u32,
    pub name: String,
    pub friendly_name: String,
    pub cpu_percent: f32,
    pub memory_mb: f64,
    pub impact_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamPurgeReport {
    pub before_used_gb: f64,
    pub after_used_gb: f64,
    pub freed_mb: f64,
    pub trimmed_processes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemSnapshot {
    pub cpu_percent: f32,
    pub ram_used_gb: f64,
    pub ram_total_gb: f64,
    pub ram_percent: f32,
    pub health_label: String,
    pub health_level: String, // "optimal" | "moderate" | "heavy"
    pub disks: Vec<DiskSummary>,
    pub top_processes: Vec<ProcessSummary>,
}

pub struct MonitorState {
    pub system: Mutex<System>,
}

impl Default for MonitorState {
    fn default() -> Self {
        let mut sys = System::new_all();
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        Self {
            system: Mutex::new(sys),
        }
    }
}

pub fn friendly_process_name(raw_name: &str) -> String {
    let lower = raw_name.to_lowercase();
    match lower.as_str() {
        "chrome.exe" => "Navegador web (Google Chrome)".into(),
        "msedge.exe" => "Navegador web (Microsoft Edge)".into(),
        "brave.exe" => "Navegador web (Brave)".into(),
        "firefox.exe" => "Navegador web (Firefox)".into(),
        "opera.exe" => "Navegador web (Opera)".into(),
        "code.exe" => "Editor de código (VS Code)".into(),
        "explorer.exe" => "Explorador y escritorio de Windows".into(),
        "dwm.exe" => "Compositor visual de ventanas".into(),
        "svchost.exe" => "Servicio interno de Windows".into(),
        "searchhost.exe" => "Buscador del sistema Windows".into(),
        "windowsterminal.exe" => "Terminal de Windows".into(),
        "powershell.exe" => "Consola PowerShell".into(),
        "discord.exe" => "Comunicación (Discord)".into(),
        "spotify.exe" => "Reproductor de música (Spotify)".into(),
        "steam.exe" => "Plataforma de juegos (Steam)".into(),
        "aethershell.exe" => "Interfaz AetherShell".into(),
        "msmpeng.exe" => "Protección Windows Defender".into(),
        _ => raw_name.trim_end_matches(".exe").to_string(),
    }
}

pub fn classify_health(cpu: f32, ram_pct: f32) -> (&'static str, &'static str) {
    if cpu > 82.0 || ram_pct > 88.0 {
        ("Carga elevada · Considera cerrar apps pesadas", "heavy")
    } else if cpu > 52.0 || ram_pct > 72.0 {
        ("Actividad moderada · Funcionamiento estable", "moderate")
    } else {
        ("Óptimo · Equipo fluido y fresco", "optimal")
    }
}

pub fn capture_system_snapshot(state: &MonitorState, light_mode: bool) -> SystemSnapshot {
    let mut sys = state.system.lock().expect("monitor mutex poisoned");
    sys.refresh_cpu_usage();
    sys.refresh_memory();

    let cpu_percent = sys.global_cpu_usage();
    let total_mem = sys.total_memory() as f64;
    let used_mem = sys.used_memory() as f64;
    let ram_total_gb = (total_mem / 1_073_741_824.0 * 10.0).round() / 10.0;
    let ram_used_gb = (used_mem / 1_073_741_824.0 * 10.0).round() / 10.0;
    let ram_percent = if total_mem > 0.0 {
        ((used_mem / total_mem) * 100.0) as f32
    } else {
        0.0
    };

    let (health_label, health_level) = classify_health(cpu_percent, ram_percent);

    // Skip expensive process enumeration when in low-power / game mode
    let mut top_processes = Vec::new();
    if !light_mode {
        sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
        let mut procs: Vec<ProcessSummary> = sys
            .processes()
            .iter()
            .map(|(pid, p)| {
                let name = p.name().to_string_lossy().to_string();
                let mem_mb = (p.memory() as f64 / 1_048_576.0 * 10.0).round() / 10.0;
                let cpu = p.cpu_usage();
                let impact_label = if mem_mb > 900.0 || cpu > 25.0 {
                    "Alto consumo"
                } else if mem_mb > 300.0 || cpu > 8.0 {
                    "Consumo medio"
                } else {
                    "Ligero"
                };
                ProcessSummary {
                    pid: pid.as_u32(),
                    friendly_name: friendly_process_name(&name),
                    name,
                    cpu_percent: (cpu * 10.0).round() / 10.0,
                    memory_mb: mem_mb,
                    impact_label: impact_label.into(),
                }
            })
            .collect();

        procs.sort_by(|a, b| {
            b.memory_mb
                .partial_cmp(&a.memory_mb)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        procs.truncate(10);
        top_processes = procs;
    }

    let disks_info = Disks::new_with_refreshed_list();
    let disks = disks_info
        .list()
        .iter()
        .map(|d| {
            let total = d.total_space() as f64;
            let avail = d.available_space() as f64;
            let total_gb = (total / 1_073_741_824.0 * 10.0).round() / 10.0;
            let free_gb = (avail / 1_073_741_824.0 * 10.0).round() / 10.0;
            let used_percent = if total > 0.0 {
                (((total - avail) / total) * 100.0) as f32
            } else {
                0.0
            };
            DiskSummary {
                name: d.name().to_string_lossy().to_string(),
                mount_point: d.mount_point().to_string_lossy().to_string(),
                total_gb,
                free_gb,
                used_percent,
            }
        })
        .collect();

    SystemSnapshot {
        cpu_percent: (cpu_percent * 10.0).round() / 10.0,
        ram_used_gb,
        ram_total_gb,
        ram_percent: (ram_percent * 10.0).round() / 10.0,
        health_label: health_label.into(),
        health_level: health_level.into(),
        disks,
        top_processes,
    }
}

/// Safely trims unused standby working-set pages across accessible user processes.
pub fn purge_ram_memory(state: &MonitorState) -> RamPurgeReport {
    let before_bytes = {
        let mut sys = state.system.lock().expect("monitor mutex poisoned");
        sys.refresh_memory();
        sys.used_memory()
    };

    #[cfg(windows)]
    let trimmed_processes = {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::ProcessStatus::EmptyWorkingSet;
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
        };

        let pids: Vec<u32> = {
            let mut sys = state.system.lock().expect("monitor mutex poisoned");
            sys.refresh_processes(sysinfo::ProcessesToUpdate::All, false);
            sys.processes().keys().map(|p| p.as_u32()).collect()
        };

        let mut count = 0usize;
        unsafe {
            let _ = EmptyWorkingSet(GetCurrentProcess());
            for pid in pids {
                if pid <= 4 {
                    continue;
                }
                let handle = OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA,
                    0,
                    pid,
                );
                if !handle.is_null() {
                    if EmptyWorkingSet(handle) != 0 {
                        count += 1;
                    }
                    CloseHandle(handle);
                }
            }
        }
        count
    };

    #[cfg(not(windows))]
    let trimmed_processes = 0usize;

    let after_bytes = {
        let mut sys = state.system.lock().expect("monitor mutex poisoned");
        sys.refresh_memory();
        sys.used_memory()
    };

    let before_used_gb = (before_bytes as f64 / 1_073_741_824.0 * 100.0).round() / 100.0;
    let after_used_gb = (after_bytes as f64 / 1_073_741_824.0 * 100.0).round() / 100.0;
    let freed_mb = if before_bytes > after_bytes {
        ((before_bytes - after_bytes) as f64 / 1_048_576.0 * 10.0).round() / 10.0
    } else {
        0.0
    };

    RamPurgeReport {
        before_used_gb,
        after_used_gb,
        freed_mb,
        trimmed_processes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_friendly_process_names() {
        assert_eq!(
            friendly_process_name("chrome.exe"),
            "Navegador web (Google Chrome)"
        );
        assert_eq!(friendly_process_name("custom_app.exe"), "custom_app");
    }

    #[test]
    fn classifies_system_health_levels() {
        assert_eq!(classify_health(20.0, 45.0).1, "optimal");
        assert_eq!(classify_health(60.0, 50.0).1, "moderate");
        assert_eq!(classify_health(90.0, 50.0).1, "heavy");
    }
}
