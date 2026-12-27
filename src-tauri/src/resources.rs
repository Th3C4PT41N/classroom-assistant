use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use crate::db::DbState;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LessonResourceRecord {
    pub id: String,
    pub textbook_id: String,
    pub lesson_id: String,
    pub label: String,
    pub file_path: String,
    pub resource_type: String,
    pub exists: bool,
}

pub fn infer_resource_type(file_path: &str, hint: &str) -> String {
    if hint.trim().eq_ignore_ascii_case("folder") {
        return "folder".to_string();
    }
    let path = Path::new(file_path);
    if path.is_dir() {
        return "folder".to_string();
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "html" | "htm" => "html".to_string(),
        "pdf" => "pdf".to_string(),
        "doc" | "docx" | "odt" | "rtf" | "txt" | "ppt" | "pptx" | "xls" | "xlsx" => {
            "doc".to_string()
        }
        "mp3" | "wav" | "ogg" | "m4a" | "aac" | "flac" | "wma" => "audio".to_string(),
        _ => "other".to_string(),
    }
}

fn default_label_for_path(file_path: &str) -> String {
    Path::new(file_path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| file_path.to_string())
}

pub fn add_lesson_resource_in_conn(
    conn: &Connection,
    textbook_id: &str,
    lesson_id: &str,
    label: &str,
    file_path: &str,
    resource_type_hint: &str,
) -> Result<LessonResourceRecord, String> {
    let tb = textbook_id.trim();
    let lid = lesson_id.trim();
    let fpath = file_path.trim();
    if tb.is_empty() || lid.is_empty() {
        return Err("textbook_id and lesson_id are required.".to_string());
    }
    if fpath.is_empty() {
        return Err("file_path is required.".to_string());
    }

    let rtype = infer_resource_type(fpath, resource_type_hint);
    let final_label = if label.trim().is_empty() {
        default_label_for_path(fpath)
    } else {
        label.trim().to_string()
    };
    let id = Uuid::new_v4().to_string();

    conn.execute(
        "INSERT INTO lesson_resources (id, textbook_id, lesson_id, label, file_path, resource_type)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, tb, lid, final_label, fpath, rtype],
    )
    .map_err(|e| format!("Failed to save lesson resource: {e}"))?;

    Ok(LessonResourceRecord {
        id,
        textbook_id: tb.to_string(),
        lesson_id: lid.to_string(),
        label: final_label,
        exists: Path::new(fpath).exists(),
        file_path: fpath.to_string(),
        resource_type: rtype,
    })
}

pub fn list_lesson_resources_in_conn(
    conn: &Connection,
    textbook_id: &str,
    lesson_id: Option<&str>,
) -> Result<Vec<LessonResourceRecord>, String> {
    let mut results = Vec::new();
    match lesson_id.filter(|s| !s.trim().is_empty()) {
        Some(lid) => {
            let mut stmt = conn
                .prepare(
                    "SELECT id, textbook_id, lesson_id, label, file_path, resource_type
                     FROM lesson_resources
                     WHERE textbook_id = ?1 AND lesson_id = ?2
                     ORDER BY label COLLATE NOCASE ASC",
                )
                .map_err(|e| format!("Failed to prepare resources query: {e}"))?;
            let rows = stmt
                .query_map(params![textbook_id, lid], |row| {
                    let fpath: String = row.get(4)?;
                    Ok(LessonResourceRecord {
                        id: row.get(0)?,
                        textbook_id: row.get(1)?,
                        lesson_id: row.get(2)?,
                        label: row.get(3)?,
                        exists: Path::new(&fpath).exists(),
                        file_path: fpath,
                        resource_type: row.get(5)?,
                    })
                })
                .map_err(|e| format!("Failed to query resources: {e}"))?;
            for r in rows {
                results.push(r.map_err(|e| format!("Failed to read resource row: {e}"))?);
            }
        }
        None => {
            let mut stmt = conn
                .prepare(
                    "SELECT id, textbook_id, lesson_id, label, file_path, resource_type
                     FROM lesson_resources
                     WHERE textbook_id = ?1
                     ORDER BY lesson_id ASC, label COLLATE NOCASE ASC",
                )
                .map_err(|e| format!("Failed to prepare textbook resources query: {e}"))?;
            let rows = stmt
                .query_map(params![textbook_id], |row| {
                    let fpath: String = row.get(4)?;
                    Ok(LessonResourceRecord {
                        id: row.get(0)?,
                        textbook_id: row.get(1)?,
                        lesson_id: row.get(2)?,
                        label: row.get(3)?,
                        exists: Path::new(&fpath).exists(),
                        file_path: fpath,
                        resource_type: row.get(5)?,
                    })
                })
                .map_err(|e| format!("Failed to query textbook resources: {e}"))?;
            for r in rows {
                results.push(r.map_err(|e| format!("Failed to read resource row: {e}"))?);
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub fn list_lesson_resources(
    state: State<'_, DbState>,
    textbook_id: String,
    lesson_id: Option<String>,
) -> Result<Vec<LessonResourceRecord>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    list_lesson_resources_in_conn(&conn, &textbook_id, lesson_id.as_deref())
}

#[tauri::command]
pub fn add_lesson_resource(
    state: State<'_, DbState>,
    textbook_id: String,
    lesson_id: String,
    label: String,
    file_path: String,
    resource_type: String,
) -> Result<LessonResourceRecord, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    add_lesson_resource_in_conn(
        &conn,
        &textbook_id,
        &lesson_id,
        &label,
        &file_path,
        &resource_type,
    )
}

#[tauri::command]
pub fn relink_lesson_resource(
    state: State<'_, DbState>,
    resource_id: String,
    new_file_path: String,
) -> Result<LessonResourceRecord, String> {
    let fpath = new_file_path.trim().to_string();
    if fpath.is_empty() {
        return Err("New file path cannot be empty.".to_string());
    }
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;

    let existing_type: String = conn
        .query_row(
            "SELECT resource_type FROM lesson_resources WHERE id = ?1",
            params![resource_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Resource not found ({resource_id}): {e}"))?;

    let hint = if Path::new(&fpath).is_dir() {
        "folder"
    } else if existing_type == "folder" && !Path::new(&fpath).is_dir() {
        "file"
    } else {
        ""
    };
    let next_type = infer_resource_type(&fpath, hint);

    conn.execute(
        "UPDATE lesson_resources SET file_path = ?1, resource_type = ?2 WHERE id = ?3",
        params![fpath, next_type, resource_id],
    )
    .map_err(|e| format!("Failed to relink resource: {e}"))?;

    conn.query_row(
        "SELECT id, textbook_id, lesson_id, label, file_path, resource_type
         FROM lesson_resources WHERE id = ?1",
        params![resource_id],
        |row| {
            let fp: String = row.get(4)?;
            Ok(LessonResourceRecord {
                id: row.get(0)?,
                textbook_id: row.get(1)?,
                lesson_id: row.get(2)?,
                label: row.get(3)?,
                exists: Path::new(&fp).exists(),
                file_path: fp,
                resource_type: row.get(5)?,
            })
        },
    )
    .map_err(|e| format!("Failed to reload relinked resource: {e}"))
}

#[tauri::command]
pub fn delete_lesson_resource(
    state: State<'_, DbState>,
    resource_id: String,
) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute("DELETE FROM lesson_resources WHERE id = ?1", params![resource_id])
        .map_err(|e| format!("Failed to delete resource: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn open_local_resource(app: AppHandle, file_path: String) -> Result<(), String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("Resource path is empty.".to_string());
    }
    if !Path::new(trimmed).exists() {
        return Err(format!(
            "File or folder not found on disk: {trimmed}. Use Relink to update its location."
        ));
    }
    app.opener()
        .open_path(trimmed, None::<&str>)
        .map_err(|e| format!("Failed to open '{trimmed}': {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::run_migrations;

    #[test]
    fn infers_all_expected_resource_types() {
        assert_eq!(infer_resource_type("C:/slides/unit1.HTML", ""), "html");
        assert_eq!(infer_resource_type("C:/docs/worksheet.pdf", ""), "pdf");
        assert_eq!(infer_resource_type("C:/docs/plan.docx", ""), "doc");
        assert_eq!(infer_resource_type("C:/docs/deck.pptx", ""), "doc");
        assert_eq!(infer_resource_type("C:/audio/listening.mp3", ""), "audio");
        assert_eq!(infer_resource_type("C:/unit1", "folder"), "folder");
        assert_eq!(infer_resource_type("C:/misc/archive.zip", ""), "other");
    }

    #[test]
    fn resource_crud_checks_live_existence() {
        let conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();

        let missing = add_lesson_resource_in_conn(
            &conn,
            "almassar",
            "opaque_key_1",
            "Missing Slides",
            "C:/definitely_does_not_exist_12345/slides.html",
            "",
        )
        .unwrap();
        assert!(!missing.exists);
        assert_eq!(missing.resource_type, "html");

        let list = list_lesson_resources_in_conn(&conn, "almassar", Some("opaque_key_1")).unwrap();
        assert_eq!(list.len(), 1);
        assert!(!list[0].exists);
    }
}
