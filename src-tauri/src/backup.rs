use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

use crate::db::{run_migrations, DbState};
use crate::shortcuts::{reload_shortcuts_from_db, ShortcutManagerState};

const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";
const REQUIRED_TABLES: &[&str] = &["classes", "students", "session_logs"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbFileInfo {
    pub db_path: String,
    pub size_bytes: u64,
    pub table_count: u32,
}

pub fn validate_sqlite_backup(source_path: &Path) -> Result<(), String> {
    if !source_path.exists() {
        return Err("Selected backup file does not exist.".to_string());
    }

    let meta = std::fs::metadata(source_path)
        .map_err(|e| format!("Failed to read backup file metadata: {e}"))?;
    if meta.len() < 16 {
        return Err("Selected file is not a valid SQLite database (too small).".to_string());
    }

    let mut file = std::fs::File::open(source_path)
        .map_err(|e| format!("Failed to open backup file: {e}"))?;
    let mut header = [0_u8; 16];
    file.read_exact(&mut header)
        .map_err(|e| format!("Failed to read SQLite header: {e}"))?;
    if &header != SQLITE_HEADER {
        return Err("Selected file is not a valid SQLite 3 database (invalid header).".to_string());
    }
    drop(file);

    let conn = Connection::open_with_flags(source_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("Failed to open backup as SQLite database: {e}"))?;

    let integrity: String = conn
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|e| format!("SQLite integrity check failed: {e}"))?;
    if !integrity.eq_ignore_ascii_case("ok") {
        return Err(format!("Backup database integrity check failed: {integrity}"));
    }

    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .map_err(|e| format!("Failed to inspect backup tables: {e}"))?;
    let tables: HashSet<String> = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("Failed to read backup table list: {e}"))?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|e| format!("Failed to collect backup tables: {e}"))?;

    for req in REQUIRED_TABLES {
        if !tables.contains(*req) {
            return Err(format!(
                "Backup database is missing required table '{req}'. Select a valid Classroom Assistant backup."
            ));
        }
    }

    Ok(())
}

pub fn backup_database_in_conn(conn: &Connection, destination_path: &Path) -> Result<u64, String> {
    if destination_path.exists() {
        std::fs::remove_file(destination_path)
            .map_err(|e| format!("Failed to overwrite existing destination file: {e}"))?;
    }

    let dest_str = destination_path
        .to_str()
        .ok_or_else(|| "Destination path contains invalid UTF-8.".to_string())?;

    conn.execute("VACUUM INTO ?1", params![dest_str])
        .map_err(|e| format!("SQLite VACUUM INTO backup failed: {e}"))?;

    let size = std::fs::metadata(destination_path)
        .map_err(|e| format!("Failed to inspect created backup: {e}"))?
        .len();
    Ok(size)
}

fn remove_sidecar_files(db_path: &Path) {
    let base = db_path.to_string_lossy();
    let wal = PathBuf::from(format!("{base}-wal"));
    let shm = PathBuf::from(format!("{base}-shm"));
    let _ = std::fs::remove_file(wal);
    let _ = std::fs::remove_file(shm);
}

#[tauri::command]
pub fn get_db_file_info(state: State<'_, DbState>) -> Result<DbFileInfo, String> {
    let size_bytes = std::fs::metadata(&state.db_path)
        .map(|m| m.len())
        .unwrap_or(0);

    let table_count = {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get::<_, u32>(0),
        )
        .map_err(|e| format!("Failed to count tables: {e}"))?
    };

    Ok(DbFileInfo {
        db_path: state.db_path.clone(),
        size_bytes,
        table_count,
    })
}

#[tauri::command]
pub fn backup_database(
    state: State<'_, DbState>,
    destination_path: String,
) -> Result<u64, String> {
    let dest = PathBuf::from(destination_path.trim());
    if destination_path.trim().is_empty() {
        return Err("Backup destination path is required.".to_string());
    }
    let live = PathBuf::from(&state.db_path);
    if dest == live {
        return Err("Cannot back up directly over the live database file.".to_string());
    }

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    backup_database_in_conn(&conn, &dest)
}

#[tauri::command]
pub fn restore_database(
    app: AppHandle,
    state: State<'_, DbState>,
    shortcut_state: State<'_, ShortcutManagerState>,
    source_path: String,
) -> Result<(), String> {
    let src = PathBuf::from(source_path.trim());
    let live = PathBuf::from(&state.db_path);

    if src == live {
        return Err("Selected file is already the active database.".to_string());
    }

    validate_sqlite_backup(&src)?;

    {
        let mut guard = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        // Flush WAL and release Windows file lock before replacing live DB file.
        let _ = guard.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        let placeholder = Connection::open_in_memory()
            .map_err(|e| format!("Failed to prepare database swap: {e}"))?;
        let old_conn = std::mem::replace(&mut *guard, placeholder);
        drop(old_conn);

        remove_sidecar_files(&live);

        if let Err(copy_err) = std::fs::copy(&src, &live) {
            // Attempt to reopen original live DB cleanly if copy failed
            if let Ok(reopened) = Connection::open(&live) {
                let _ = reopened.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
                *guard = reopened;
            }
            return Err(format!("Failed to copy backup into live database: {copy_err}"));
        }

        let new_conn = Connection::open(&live)
            .map_err(|e| format!("Failed to reopen restored database: {e}"))?;
        new_conn
            .execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
            .map_err(|e| format!("Failed to configure restored database: {e}"))?;
        run_migrations(&new_conn)
            .map_err(|e| format!("Failed to verify schema on restored database: {e}"))?;
        *guard = new_conn;
    }

    reload_shortcuts_from_db(&app, &state, &shortcut_state);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classes::{create_class_in_conn, CreateClassInput};

    #[test]
    fn backup_creates_valid_snapshot_and_rejects_invalid_files() {
        let dir = std::env::temp_dir().join(format!("ca_backup_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let backup_path = dir.join("valid_backup.db");
        let bad_header = dir.join("not_sqlite.db");
        let missing_tables = dir.join("wrong_schema.db");

        // Build valid source DB & snapshot via VACUUM INTO
        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "BackupTest".into(),
                grade: "common_core".into(),
                textbook_id: "almassar".into(),
                schedule_json: "[]".into(),
                desk_rows: None,
                desk_cols: None,
            },
        )
        .unwrap();

        let size = backup_database_in_conn(&conn, &backup_path).unwrap();
        assert!(size > 0);
        validate_sqlite_backup(&backup_path).expect("valid snapshot should pass");

        // Invalid header file rejected
        std::fs::write(&bad_header, b"definitely not a sqlite database file!").unwrap();
        assert!(validate_sqlite_backup(&bad_header).is_err());

        // Valid SQLite missing required tables rejected
        let wrong_conn = Connection::open(&missing_tables).unwrap();
        wrong_conn
            .execute_batch("CREATE TABLE unrelated (id INT PRIMARY KEY);")
            .unwrap();
        drop(wrong_conn);
        assert!(validate_sqlite_backup(&missing_tables).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
