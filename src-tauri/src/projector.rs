use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

#[derive(Default)]
pub struct ProjectorStateStore(pub Mutex<Option<Value>>);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OpenProjectorResult {
    pub open: bool,
    pub mode: String,
    pub fallback_notice: Option<String>,
}

fn is_same_monitor(a: &Monitor, b: &Monitor) -> bool {
    a.position() == b.position() && a.size() == b.size()
}

fn describe_monitor(index: usize, monitor: &Monitor, primary: Option<&Monitor>) -> MonitorInfo {
    let size = monitor.size();
    let pos = monitor.position();
    let is_primary = primary
        .map(|p| is_same_monitor(monitor, p))
        .unwrap_or(index == 0);
    let name = monitor
        .name()
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("Display {}", index + 1));

    MonitorInfo {
        index,
        name,
        width: size.width,
        height: size.height,
        x: pos.x,
        y: pos.y,
        scale_factor: monitor.scale_factor(),
        is_primary,
    }
}

fn centered_floating_coords(monitor: Option<&Monitor>) -> (i32, i32) {
    if let Some(m) = monitor {
        let pos = m.position();
        let size = m.size();
        let w = (1024.0 * m.scale_factor()) as i32;
        let h = (600.0 * m.scale_factor()) as i32;
        let x = pos.x + ((size.width as i32 - w).max(0) / 2);
        let y = pos.y + ((size.height as i32 - h).max(0) / 2);
        return (x, y);
    }
    (80, 60)
}

#[tauri::command]
pub fn list_monitors(app: AppHandle) -> Result<Vec<MonitorInfo>, String> {
    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Failed to enumerate monitors: {e}"))?;
    let primary = app.primary_monitor().ok().flatten();

    Ok(monitors
        .iter()
        .enumerate()
        .map(|(idx, m)| describe_monitor(idx, m, primary.as_ref()))
        .collect())
}

#[tauri::command]
pub fn is_projector_open(app: AppHandle) -> bool {
    app.get_webview_window("projector").is_some()
}

enum WindowPlacement {
    BorderlessFullscreen(Monitor),
    Floating { x: i32, y: i32 },
}

fn resolve_placement(
    monitors: &[Monitor],
    primary: Option<&Monitor>,
    monitor_index: Option<usize>,
    preview_mode: bool,
) -> (WindowPlacement, Option<String>) {
    let anchor_monitor = primary.or_else(|| monitors.first());
    let (float_x, float_y) = centered_floating_coords(anchor_monitor);

    if preview_mode {
        return (WindowPlacement::Floating { x: float_x, y: float_y }, None);
    }

    if let Some(idx) = monitor_index {
        if let Some(target) = monitors.get(idx) {
            let target_is_primary = primary
                .map(|p| is_same_monitor(target, p))
                .unwrap_or(monitors.len() == 1);
            if !target_is_primary {
                return (WindowPlacement::BorderlessFullscreen(target.clone()), None);
            }
            let (px, py) = centered_floating_coords(Some(target));
            return (WindowPlacement::Floating { x: px, y: py }, None);
        }

        // Previously selected secondary monitor is no longer connected:
        // gracefully recover to a floating preview window on the primary monitor.
        return (
            WindowPlacement::Floating { x: float_x, y: float_y },
            Some(
                "Selected monitor is no longer connected — opened Projector in Preview Mode on your primary display."
                    .to_string(),
            ),
        );
    }

    // Auto: prefer the first secondary (non-primary) monitor if available
    if let Some(secondary) = monitors.iter().find(|m| {
        primary
            .map(|p| !is_same_monitor(m, p))
            .unwrap_or(false)
    }) {
        return (WindowPlacement::BorderlessFullscreen(secondary.clone()), None);
    }

    // Single-monitor fallback: floating preview window centered on primary display
    (WindowPlacement::Floating { x: float_x, y: float_y }, None)
}

fn apply_placement(win: &WebviewWindow, placement: &WindowPlacement) -> Result<(), String> {
    match placement {
        WindowPlacement::BorderlessFullscreen(monitor) => {
            let pos = monitor.position();
            let size = monitor.size();
            let _ = win.set_fullscreen(false);
            win.set_decorations(false)
                .map_err(|e| format!("Failed to remove decorations: {e}"))?;
            win.set_position(PhysicalPosition::new(pos.x, pos.y))
                .map_err(|e| format!("Failed to position projector window: {e}"))?;
            win.set_size(PhysicalSize::new(size.width, size.height))
                .map_err(|e| format!("Failed to size projector window: {e}"))?;
            win.set_fullscreen(true)
                .map_err(|e| format!("Failed to enter fullscreen: {e}"))?;
        }
        WindowPlacement::Floating { x, y } => {
            let _ = win.set_fullscreen(false);
            win.set_decorations(true)
                .map_err(|e| format!("Failed to enable decorations: {e}"))?;
            win.set_resizable(true)
                .map_err(|e| format!("Failed to enable resize: {e}"))?;
            win.set_size(tauri::LogicalSize::new(1024.0, 600.0))
                .map_err(|e| format!("Failed to size floating projector window: {e}"))?;
            win.set_position(PhysicalPosition::new(*x, *y))
                .map_err(|e| format!("Failed to position floating projector window: {e}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn open_projector_window(
    app: AppHandle,
    state_store: State<'_, ProjectorStateStore>,
    monitor_index: Option<usize>,
    preview_mode: Option<bool>,
) -> Result<OpenProjectorResult, String> {
    let monitors = app
        .available_monitors()
        .map_err(|e| format!("Failed to enumerate monitors: {e}"))?;
    let primary = app.primary_monitor().ok().flatten();
    let (placement, fallback_notice) = resolve_placement(
        &monitors,
        primary.as_ref(),
        monitor_index,
        preview_mode.unwrap_or(false),
    );
    let mode = match placement {
        WindowPlacement::BorderlessFullscreen(_) => "fullscreen".to_string(),
        WindowPlacement::Floating { .. } => "floating".to_string(),
    };

    if let Some(existing) = app.get_webview_window("projector") {
        apply_placement(&existing, &placement)?;
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
    } else {
        let win = WebviewWindowBuilder::new(
            &app,
            "projector",
            WebviewUrl::App("index.html#projector".into()),
        )
        .title("Classroom Assistant — Projector")
        .visible(false)
        .min_inner_size(640.0, 360.0)
        .build()
        .map_err(|e| format!("Failed to create projector window: {e}"))?;

        let app_handle = app.clone();
        win.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                let _ = app_handle.emit_to("main", "projector:status", false);
            }
        });

        apply_placement(&win, &placement)?;
        win.show()
            .map_err(|e| format!("Failed to show projector window: {e}"))?;
    }

    let _ = app.emit_to("main", "projector:status", true);

    let cached_state = state_store
        .0
        .lock()
        .map_err(|_| "Projector state lock poisoned".to_string())?
        .clone();
    if let Some(ref cached) = cached_state {
        let _ = app.emit_to("projector", "projector:update", cached);
    }

    Ok(OpenProjectorResult {
        open: true,
        mode,
        fallback_notice,
    })
}

#[tauri::command]
pub fn close_projector_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("projector") {
        win.close()
            .map_err(|e| format!("Failed to close projector window: {e}"))?;
    }
    let _ = app.emit_to("main", "projector:status", false);
    Ok(())
}

#[tauri::command]
pub fn push_projector_state(
    app: AppHandle,
    state_store: State<'_, ProjectorStateStore>,
    state: Value,
) -> Result<(), String> {
    {
        let mut guard = state_store
            .0
            .lock()
            .map_err(|_| "Projector state lock poisoned".to_string())?;
        *guard = Some(state.clone());
    }

    let _ = app.emit_to("projector", "projector:update", &state);
    Ok(())
}

#[tauri::command]
pub fn get_projector_state(
    state_store: State<'_, ProjectorStateStore>,
) -> Result<Option<Value>, String> {
    let guard = state_store
        .0
        .lock()
        .map_err(|_| "Projector state lock poisoned".to_string())?;
    Ok(guard.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disconnected_monitor_falls_back_gracefully_to_floating() {
        let (placement, notice) = resolve_placement(&[], None, Some(2), false);
        assert!(matches!(placement, WindowPlacement::Floating { .. }));
        assert!(notice.is_some());
    }
}
