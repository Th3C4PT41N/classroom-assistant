use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{Manager, State};

pub struct DbState {
    pub conn: Mutex<Connection>,
    pub db_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbStatus {
    pub db_path: String,
    pub table_count: u32,
    pub tables: Vec<String>,
}

pub const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS classes (
    id TEXT PRIMARY KEY,
    name TEXT,
    grade TEXT,
    textbook_id TEXT,
    schedule_json TEXT,
    desk_rows INT DEFAULT 4,
    desk_cols INT DEFAULT 4,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY,
    class_id TEXT,
    full_name TEXT,
    seat_row INT,
    seat_col INT,
    seat_side TEXT,
    task_flag INT DEFAULT 0,
    task_note TEXT,
    roster_order INTEGER DEFAULT 0,
    massar_code TEXT
);

CREATE TABLE IF NOT EXISTS session_logs (
    id TEXT PRIMARY KEY,
    class_id TEXT,
    session_date TEXT,
    lesson_id TEXT,
    status TEXT,
    custom_title TEXT,
    notes TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS holidays (
    id TEXT PRIMARY KEY,
    date_start TEXT,
    date_end TEXT,
    label TEXT
);

CREATE TABLE IF NOT EXISTS student_session_events (
    id TEXT PRIMARY KEY,
    class_id TEXT,
    student_id TEXT,
    session_date TEXT,
    attendance TEXT DEFAULT 'present',
    behavior_color TEXT,
    participation_count INT DEFAULT 0,
    note TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sse_unique
    ON student_session_events(class_id, student_id, session_date);

CREATE TABLE IF NOT EXISTS grade_columns (
    id TEXT PRIMARY KEY,
    class_id TEXT,
    semester INT,
    name TEXT,
    weight REAL DEFAULT 25.0,
    max_score REAL DEFAULT 20.0,
    sort_order INT,
    system_role TEXT
);

CREATE TABLE IF NOT EXISTS student_extra_scores (
    student_id TEXT NOT NULL,
    semester INTEGER NOT NULL,
    behavior_override REAL,
    participation_override REAL,
    homework_score REAL,
    notebook_score REAL,
    updated_at TEXT,
    PRIMARY KEY(student_id, semester)
);

CREATE TABLE IF NOT EXISTS grades (
    student_id TEXT,
    column_id TEXT,
    score REAL,
    PRIMARY KEY(student_id, column_id)
);

CREATE TABLE IF NOT EXISTS lesson_resources (
    id TEXT PRIMARY KEY,
    textbook_id TEXT,
    lesson_id TEXT,
    label TEXT,
    file_path TEXT,
    resource_type TEXT
);

CREATE TABLE IF NOT EXISTS calendar_sync_map (
    sync_key TEXT PRIMARY KEY,
    class_id TEXT NOT NULL,
    session_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    lesson_id TEXT,
    google_event_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS massar_templates (
    class_id TEXT NOT NULL,
    semester INTEGER NOT NULL,
    stored_path TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    sheet_class_label TEXT,
    template_semester INTEGER,
    subject_code TEXT,
    student_count INTEGER,
    imported_at TEXT NOT NULL,
    PRIMARY KEY(class_id, semester)
);

CREATE TABLE IF NOT EXISTS massar_column_mappings (
    class_id TEXT NOT NULL,
    semester INTEGER NOT NULL,
    massar_marker TEXT NOT NULL,
    grade_column_ids_json TEXT NOT NULL DEFAULT '[]',
    combine_mode TEXT NOT NULL DEFAULT 'avg_equal',
    overwrite_existing INTEGER DEFAULT 0,
    PRIMARY KEY(class_id, semester, massar_marker)
);
"#;

fn migrate_students_roster_order(conn: &Connection) -> Result<(), rusqlite::Error> {
    let mut has_column = false;
    {
        let mut stmt = conn.prepare("PRAGMA table_info(students)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col_name in rows {
            if col_name? == "roster_order" {
                has_column = true;
                break;
            }
        }
    }

    if !has_column {
        conn.execute_batch("ALTER TABLE students ADD COLUMN roster_order INTEGER DEFAULT 0;")?;
    }

    // Backfill any students whose roster_order is NULL or <= 0 sequentially per class_id
    let class_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT class_id FROM students WHERE COALESCE(roster_order, 0) <= 0",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        out
    };

    for class_id in class_ids {
        let mut next_order: i32 = conn.query_row(
            "SELECT COALESCE(MAX(roster_order), 0) FROM students WHERE class_id = ?1",
            params![class_id],
            |row| row.get(0),
        )?;

        let pending_ids: Vec<String> = {
            let mut stmt = conn.prepare(
                "SELECT id FROM students
                 WHERE class_id = ?1 AND COALESCE(roster_order, 0) <= 0
                 ORDER BY rowid ASC",
            )?;
            let rows = stmt.query_map(params![class_id], |row| row.get::<_, String>(0))?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            out
        };

        for sid in pending_ids {
            next_order += 1;
            conn.execute(
                "UPDATE students SET roster_order = ?1 WHERE id = ?2",
                params![next_order, sid],
            )?;
        }
    }

    Ok(())
}

fn migrate_legacy_grade_weights(conn: &Connection) -> Result<(), rusqlite::Error> {
    let groups: Vec<(String, i32)> = {
        let mut stmt = conn.prepare("SELECT DISTINCT class_id, semester FROM grade_columns")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?)))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        out
    };

    for (class_id, semester) in groups {
        let cols: Vec<(String, f64)> = {
            let mut stmt = conn.prepare(
                "SELECT id, COALESCE(weight, 1.0)
                 FROM grade_columns
                 WHERE class_id = ?1 AND semester = ?2
                 ORDER BY sort_order ASC, rowid ASC",
            )?;
            let rows = stmt.query_map(params![class_id, semester], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
            })?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            out
        };

        if cols.is_empty() {
            continue;
        }

        let all_small = cols.iter().all(|(_, w)| *w <= 5.0);
        let sum: f64 = cols.iter().map(|(_, w)| *w).sum();
        if all_small && sum <= 10.0 {
            let count = cols.len();
            let base = ((100.0 / (count as f64)) * 100.0).round() / 100.0;
            let mut assigned = 0.0_f64;
            for (idx, (col_id, _)) in cols.iter().enumerate() {
                let pct = if idx + 1 == count {
                    ((100.0 - assigned) * 100.0).round() / 100.0
                } else {
                    assigned += base;
                    base
                };
                conn.execute(
                    "UPDATE grade_columns SET weight = ?1 WHERE id = ?2",
                    params![pct, col_id],
                )?;
            }
        }
    }

    Ok(())
}

fn migrate_grade_columns_system_role(conn: &Connection) -> Result<(), rusqlite::Error> {
    let mut has_column = false;
    {
        let mut stmt = conn.prepare("PRAGMA table_info(grade_columns)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col_name in rows {
            if col_name? == "system_role" {
                has_column = true;
                break;
            }
        }
    }

    if !has_column {
        conn.execute_batch("ALTER TABLE grade_columns ADD COLUMN system_role TEXT;")?;
    }

    let groups: Vec<(String, i32)> = {
        let mut stmt = conn.prepare("SELECT DISTINCT class_id, semester FROM grade_columns")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)?)))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        out
    };

    for (class_id, semester) in groups {
        let already_linked: i64 = conn.query_row(
            "SELECT COUNT(*) FROM grade_columns
             WHERE class_id = ?1 AND semester = ?2 AND system_role = 'extra'",
            params![class_id, semester],
            |row| row.get(0),
        )?;
        if already_linked > 0 {
            continue;
        }

        let candidate: Option<String> = conn
            .query_row(
                "SELECT id FROM grade_columns
                 WHERE class_id = ?1 AND semester = ?2
                   AND (LOWER(TRIM(name)) LIKE '%participation%' OR LOWER(TRIM(name)) LIKE '%extra%')
                 ORDER BY sort_order ASC, rowid ASC
                 LIMIT 1",
                params![class_id, semester],
                |row| row.get(0),
            )
            .optional()?;

        if let Some(col_id) = candidate {
            conn.execute(
                "UPDATE grade_columns SET system_role = 'extra' WHERE id = ?1",
                params![col_id],
            )?;
        }
    }

    Ok(())
}

fn migrate_students_massar_code(conn: &Connection) -> Result<(), rusqlite::Error> {
    let mut has_column = false;
    {
        let mut stmt = conn.prepare("PRAGMA table_info(students)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col_name in rows {
            if col_name? == "massar_code" {
                has_column = true;
                break;
            }
        }
    }

    if !has_column {
        conn.execute_batch("ALTER TABLE students ADD COLUMN massar_code TEXT;")?;
    }
    Ok(())
}

pub fn run_migrations(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(SCHEMA_SQL)?;
    migrate_students_roster_order(conn)?;
    migrate_legacy_grade_weights(conn)?;
    migrate_grade_columns_system_role(conn)?;
    migrate_students_massar_code(conn)?;
    Ok(())
}

pub fn init_db(app: &tauri::AppHandle) -> Result<DbState, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;

    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    let db_path = app_data_dir.join("classroom_assistant.db");
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open SQLite database at {}: {e}", db_path.display()))?;

    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Failed to configure SQLite pragmas: {e}"))?;

    run_migrations(&conn).map_err(|e| format!("Failed to run database migrations: {e}"))?;

    Ok(DbState {
        conn: Mutex::new(conn),
        db_path: db_path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn get_setting(state: State<'_, DbState>, key: String) -> Result<Option<String>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read setting: {e}"))
}

#[tauri::command]
pub fn set_setting(
    state: State<'_, DbState>,
    key: String,
    value: String,
) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("Failed to write setting: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn get_all_settings(state: State<'_, DbState>) -> Result<HashMap<String, String>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare("SELECT key, value FROM settings")
        .map_err(|e| format!("Failed to prepare settings query: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("Failed to query settings: {e}"))?;

    let mut result = HashMap::new();
    for row in rows {
        let (k, v) = row.map_err(|e| format!("Failed to read settings row: {e}"))?;
        result.insert(k, v);
    }
    Ok(result)
}

#[tauri::command]
pub fn delete_setting(state: State<'_, DbState>, key: String) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute("DELETE FROM settings WHERE key = ?1", params![key])
        .map_err(|e| format!("Failed to delete setting: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn get_db_status(state: State<'_, DbState>) -> Result<DbStatus, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT name FROM sqlite_master
             WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             ORDER BY name ASC",
        )
        .map_err(|e| format!("Failed to inspect schema: {e}"))?;
    let tables = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| format!("Failed to list tables: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read table names: {e}"))?;

    Ok(DbStatus {
        db_path: state.db_path.clone(),
        table_count: tables.len() as u32,
        tables,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_are_idempotent_and_create_all_tables() {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        run_migrations(&conn).expect("first migration run");
        run_migrations(&conn).expect("second migration run");

        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_master
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
                 ORDER BY name ASC",
            )
            .unwrap();
        let tables: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();

        let expected = vec![
            "calendar_sync_map",
            "classes",
            "grade_columns",
            "grades",
            "holidays",
            "lesson_resources",
            "massar_column_mappings",
            "massar_templates",
            "session_logs",
            "settings",
            "student_extra_scores",
            "student_session_events",
            "students",
        ];
        assert_eq!(tables, expected);

        let has_idx: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_sse_unique'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(has_idx, 1);
    }

    #[test]
    fn additive_migrations_preserve_legacy_data_and_convert_weights() {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        // Simulate a legacy pre-upgrade database without roster_order and with 1.0 multiplier weights
        conn.execute_batch(
            r#"
            CREATE TABLE classes (
                id TEXT PRIMARY KEY, name TEXT, grade TEXT, textbook_id TEXT,
                schedule_json TEXT, desk_rows INT DEFAULT 4, desk_cols INT DEFAULT 4, created_at TEXT
            );
            CREATE TABLE students (
                id TEXT PRIMARY KEY, class_id TEXT, full_name TEXT,
                seat_row INT, seat_col INT, seat_side TEXT, task_flag INT DEFAULT 0, task_note TEXT
            );
            CREATE TABLE grade_columns (
                id TEXT PRIMARY KEY, class_id TEXT, semester INT, name TEXT,
                weight REAL DEFAULT 1.0, max_score REAL DEFAULT 20.0, sort_order INT
            );
            INSERT INTO classes VALUES ('c1', 'TC-1', 'common_core', 'almassar', '[]', 4, 4, '2026-01-01');
            INSERT INTO students VALUES ('s1', 'c1', 'Zineb', NULL, NULL, NULL, 0, NULL);
            INSERT INTO students VALUES ('s2', 'c1', 'Adam', NULL, NULL, NULL, 0, NULL);
            INSERT INTO grade_columns VALUES ('g1', 'c1', 1, 'Quiz 1', 1.0, 20.0, 1);
            INSERT INTO grade_columns VALUES ('g2', 'c1', 1, 'Quiz 2', 1.0, 20.0, 2);
            INSERT INTO grade_columns VALUES ('g3', 'c1', 1, 'Global Exam', 1.0, 20.0, 3);
            INSERT INTO grade_columns VALUES ('g4', 'c1', 1, 'Participation', 1.0, 20.0, 4);
            "#,
        )
        .unwrap();

        run_migrations(&conn).expect("first additive migration");
        run_migrations(&conn).expect("idempotent second additive migration");

        let orders: Vec<(String, i32)> = {
            let mut stmt = conn
                .prepare("SELECT full_name, roster_order FROM students ORDER BY roster_order ASC")
                .unwrap();
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(|r| r.unwrap())
                .collect()
        };
        assert_eq!(orders, vec![("Zineb".into(), 1), ("Adam".into(), 2)]);

        let weights: Vec<f64> = {
            let mut stmt = conn
                .prepare("SELECT weight FROM grade_columns WHERE class_id = 'c1' AND semester = 1 ORDER BY sort_order ASC")
                .unwrap();
            stmt.query_map([], |r| r.get(0))
                .unwrap()
                .map(|r| r.unwrap())
                .collect()
        };
        assert_eq!(weights, vec![25.0, 25.0, 25.0, 25.0]);

        let roles: Vec<(String, Option<String>)> = {
            let mut stmt = conn
                .prepare("SELECT id, system_role FROM grade_columns WHERE class_id = 'c1' AND semester = 1 ORDER BY sort_order ASC")
                .unwrap();
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .map(|r| r.unwrap())
                .collect()
        };
        assert_eq!(
            roles,
            vec![
                ("g1".into(), None),
                ("g2".into(), None),
                ("g3".into(), None),
                ("g4".into(), Some("extra".into())),
            ]
        );

        let has_massar_code: bool = {
            let mut stmt = conn.prepare("PRAGMA table_info(students)").unwrap();
            let cols: Vec<String> = stmt
                .query_map([], |r| r.get(1))
                .unwrap()
                .map(|r| r.unwrap())
                .collect();
            cols.iter().any(|c| c == "massar_code")
        };
        assert!(has_massar_code);
    }
}
