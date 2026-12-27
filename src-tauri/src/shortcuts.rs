use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::db::DbState;

const SHORTCUTS_SETTING_KEY: &str = "shortcuts_config";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutBinding {
    pub action: String,
    pub label: String,
    pub shortcut: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutStatus {
    pub action: String,
    pub label: String,
    pub shortcut: String,
    pub enabled: bool,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutsConfig {
    pub bindings: Vec<ShortcutBinding>,
}

pub fn default_shortcuts_config() -> ShortcutsConfig {
    ShortcutsConfig {
        bindings: vec![
            ShortcutBinding {
                action: "toggle_timer".to_string(),
                label: "Toggle Timer Start / Pause".to_string(),
                shortcut: "Ctrl+Alt+T".to_string(),
                enabled: true,
            },
            ShortcutBinding {
                action: "pick_student".to_string(),
                label: "Pick Random Student".to_string(),
                shortcut: "Ctrl+Alt+P".to_string(),
                enabled: true,
            },
            ShortcutBinding {
                action: "toggle_blackout".to_string(),
                label: "Toggle Projector Blackout Curtain".to_string(),
                shortcut: "Ctrl+Alt+B".to_string(),
                enabled: true,
            },
        ],
    }
}

pub struct ShortcutManagerState {
    #[cfg(desktop)]
    pub active_map: Mutex<HashMap<Shortcut, String>>,
    pub statuses: Mutex<Vec<ShortcutStatus>>,
}

impl Default for ShortcutManagerState {
    fn default() -> Self {
        Self {
            #[cfg(desktop)]
            active_map: Mutex::new(HashMap::new()),
            statuses: Mutex::new(Vec::new()),
        }
    }
}

fn load_config_from_db(db: &DbState) -> ShortcutsConfig {
    let raw: Option<String> = db
        .conn
        .lock()
        .ok()
        .and_then(|conn| {
            conn.query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![SHORTCUTS_SETTING_KEY],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
        });

    raw.and_then(|s| serde_json::from_str::<ShortcutsConfig>(&s).ok())
        .filter(|c| !c.bindings.is_empty())
        .unwrap_or_else(default_shortcuts_config)
}

fn save_config_to_db(db: &DbState, config: &ShortcutsConfig) -> Result<(), String> {
    let serialized = serde_json::to_string(config)
        .map_err(|e| format!("Failed to serialize shortcuts config: {e}"))?;
    let conn = db
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![SHORTCUTS_SETTING_KEY, serialized],
    )
    .map_err(|e| format!("Failed to persist shortcuts config: {e}"))?;
    Ok(())
}

#[cfg(desktop)]
pub fn handle_shortcut_event(app: &AppHandle, shortcut: &Shortcut, state: ShortcutState) {
    if state != ShortcutState::Pressed {
        return;
    }

    let action = app
        .try_state::<ShortcutManagerState>()
        .and_then(|mgr| mgr.active_map.lock().ok().and_then(|m| m.get(shortcut).cloned()));

    if let Some(action_id) = action {
        let _ = app.emit_to("main", "shortcut:triggered", action_id);
    }
}

#[cfg(desktop)]
fn apply_bindings(
    app: &AppHandle,
    mgr: &ShortcutManagerState,
    bindings: &[ShortcutBinding],
) -> Vec<ShortcutStatus> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    let mut active_map = HashMap::new();
    let mut statuses = Vec::with_capacity(bindings.len());

    for b in bindings {
        if !b.enabled {
            statuses.push(ShortcutStatus {
                action: b.action.clone(),
                label: b.label.clone(),
                shortcut: b.shortcut.clone(),
                enabled: false,
                registered: false,
                error: None,
            });
            continue;
        }

        let trimmed = b.shortcut.trim();
        if trimmed.is_empty() {
            statuses.push(ShortcutStatus {
                action: b.action.clone(),
                label: b.label.clone(),
                shortcut: b.shortcut.clone(),
                enabled: true,
                registered: false,
                error: Some("Shortcut key combination cannot be empty.".to_string()),
            });
            continue;
        }

        match Shortcut::from_str(trimmed) {
            Ok(parsed) => {
                if active_map.contains_key(&parsed) {
                    statuses.push(ShortcutStatus {
                        action: b.action.clone(),
                        label: b.label.clone(),
                        shortcut: trimmed.to_string(),
                        enabled: true,
                        registered: false,
                        error: Some(format!(
                            "Duplicate shortcut '{trimmed}' is already assigned to another action."
                        )),
                    });
                    continue;
                }

                match gs.register(parsed) {
                    Ok(_) => {
                        active_map.insert(parsed, b.action.clone());
                        statuses.push(ShortcutStatus {
                            action: b.action.clone(),
                            label: b.label.clone(),
                            shortcut: trimmed.to_string(),
                            enabled: true,
                            registered: true,
                            error: None,
                        });
                    }
                    Err(err) => {
                        statuses.push(ShortcutStatus {
                            action: b.action.clone(),
                            label: b.label.clone(),
                            shortcut: trimmed.to_string(),
                            enabled: true,
                            registered: false,
                            error: Some(format!(
                                "Could not register '{trimmed}' (may already be in use by Windows): {err}"
                            )),
                        });
                    }
                }
            }
            Err(err) => {
                statuses.push(ShortcutStatus {
                    action: b.action.clone(),
                    label: b.label.clone(),
                    shortcut: trimmed.to_string(),
                    enabled: true,
                    registered: false,
                    error: Some(format!("Invalid shortcut format '{trimmed}': {err}")),
                });
            }
        }
    }

    if let Ok(mut guard) = mgr.active_map.lock() {
        *guard = active_map;
    }
    if let Ok(mut guard) = mgr.statuses.lock() {
        *guard = statuses.clone();
    }

    statuses
}

#[cfg(not(desktop))]
fn apply_bindings(
    _app: &AppHandle,
    mgr: &ShortcutManagerState,
    bindings: &[ShortcutBinding],
) -> Vec<ShortcutStatus> {
    let statuses: Vec<ShortcutStatus> = bindings
        .iter()
        .map(|b| ShortcutStatus {
            action: b.action.clone(),
            label: b.label.clone(),
            shortcut: b.shortcut.clone(),
            enabled: b.enabled,
            registered: false,
            error: Some("Global shortcuts are only supported on desktop.".to_string()),
        })
        .collect();
    if let Ok(mut guard) = mgr.statuses.lock() {
        *guard = statuses.clone();
    }
    statuses
}

pub fn init_shortcuts(app: &AppHandle, db: &DbState) -> ShortcutManagerState {
    let config = load_config_from_db(db);
    let mgr = ShortcutManagerState::default();
    let _ = apply_bindings(app, &mgr, &config.bindings);
    mgr
}

pub fn reload_shortcuts_from_db(app: &AppHandle, db: &DbState, mgr: &ShortcutManagerState) {
    let config = load_config_from_db(db);
    let _ = apply_bindings(app, mgr, &config.bindings);
}

#[tauri::command]
pub fn get_shortcuts_status(
    state: State<'_, ShortcutManagerState>,
) -> Result<Vec<ShortcutStatus>, String> {
    let guard = state
        .statuses
        .lock()
        .map_err(|_| "Shortcuts lock poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
pub fn update_shortcuts_config(
    app: AppHandle,
    db: State<'_, DbState>,
    shortcut_state: State<'_, ShortcutManagerState>,
    bindings: Vec<ShortcutBinding>,
) -> Result<Vec<ShortcutStatus>, String> {
    let config = ShortcutsConfig {
        bindings: bindings.clone(),
    };
    save_config_to_db(&db, &config)?;
    Ok(apply_bindings(&app, &shortcut_state, &bindings))
}

#[tauri::command]
pub fn reset_shortcuts_config(
    app: AppHandle,
    db: State<'_, DbState>,
    shortcut_state: State<'_, ShortcutManagerState>,
) -> Result<Vec<ShortcutStatus>, String> {
    let config = default_shortcuts_config();
    save_config_to_db(&db, &config)?;
    Ok(apply_bindings(&app, &shortcut_state, &config.bindings))
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[test]
    fn default_shortcuts_parse_cleanly() {
        let cfg = default_shortcuts_config();
        assert_eq!(cfg.bindings.len(), 3);
        for b in cfg.bindings {
            Shortcut::from_str(&b.shortcut)
                .unwrap_or_else(|e| panic!("failed to parse '{}': {e}", b.shortcut));
        }
    }
}
