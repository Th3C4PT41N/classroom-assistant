use chrono::Local;
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::db::DbState;

const VALID_DAYS: &[&str] = &["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const DEFAULT_GRADE_COLUMNS: &[(&str, f64, f64, i32, Option<&str>)] = &[
    ("Quiz 1", 25.0, 20.0, 1, None),
    ("Quiz 2", 25.0, 20.0, 2, None),
    ("Global Exam", 25.0, 20.0, 3, None),
    ("Participation / Extra", 25.0, 20.0, 4, Some("extra")),
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ScheduleSlot {
    pub day: String,
    pub start_time: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassRecord {
    pub id: String,
    pub name: String,
    pub grade: String,
    pub textbook_id: String,
    pub schedule_json: String,
    pub desk_rows: i32,
    pub desk_cols: i32,
    pub created_at: String,
    pub student_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateClassInput {
    pub name: String,
    pub grade: String,
    pub textbook_id: String,
    pub schedule_json: String,
    pub desk_rows: Option<i32>,
    pub desk_cols: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateClassInput {
    pub id: String,
    pub name: String,
    pub grade: String,
    pub textbook_id: String,
    pub schedule_json: String,
    pub desk_rows: Option<i32>,
    pub desk_cols: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudentRecord {
    pub id: String,
    pub class_id: String,
    pub full_name: String,
    pub seat_row: Option<i32>,
    pub seat_col: Option<i32>,
    pub seat_side: Option<String>,
    pub task_flag: i32,
    pub task_note: Option<String>,
    pub roster_order: i32,
    #[serde(default)]
    pub massar_code: Option<String>,
}

pub fn parse_schedule_json(raw: &str) -> Result<Vec<ScheduleSlot>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let slots: Vec<ScheduleSlot> = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid schedule_json: {e}"))?;

    for slot in &slots {
        if !VALID_DAYS.contains(&slot.day.as_str()) {
            return Err(format!(
                "Invalid weekday '{}' in schedule (expected Mon..Sun)",
                slot.day
            ));
        }
        if slot.start_time.trim().is_empty() {
            return Err(format!(
                "Start time is required for scheduled day '{}'",
                slot.day
            ));
        }
    }
    Ok(slots)
}

fn validate_grade(grade: &str) -> Result<(), String> {
    match grade {
        "common_core" | "1st_bac" | "2nd_bac" => Ok(()),
        _ => Err(format!("Unsupported grade key: {grade}")),
    }
}

fn seed_default_grade_columns(tx: &Transaction<'_>, class_id: &str) -> Result<(), rusqlite::Error> {
    for semester in [1_i32, 2_i32] {
        for (name, weight, max_score, sort_order, system_role) in DEFAULT_GRADE_COLUMNS {
            let col_id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO grade_columns (id, class_id, semester, name, weight, max_score, sort_order, system_role)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![col_id, class_id, semester, name, weight, max_score, sort_order, system_role],
            )?;
        }
    }
    Ok(())
}

pub fn create_class_in_conn(
    conn: &mut Connection,
    input: CreateClassInput,
) -> Result<ClassRecord, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Class name is required.".to_string());
    }
    validate_grade(&input.grade)?;
    let textbook_id = input.textbook_id.trim().to_string();
    if textbook_id.is_empty() {
        return Err("Textbook selection is required.".to_string());
    }
    let slots = parse_schedule_json(&input.schedule_json)?;
    let canonical_schedule = serde_json::to_string(&slots)
        .map_err(|e| format!("Failed to serialize schedule: {e}"))?;

    let id = Uuid::new_v4().to_string();
    let created_at = Local::now().to_rfc3339();
    let desk_rows = input.desk_rows.unwrap_or(4).max(1);
    let desk_cols = input.desk_cols.unwrap_or(4).max(1);

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    tx.execute(
        "INSERT INTO classes (id, name, grade, textbook_id, schedule_json, desk_rows, desk_cols, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            name,
            input.grade,
            textbook_id,
            canonical_schedule,
            desk_rows,
            desk_cols,
            created_at
        ],
    )
    .map_err(|e| format!("Failed to create class: {e}"))?;

    seed_default_grade_columns(&tx, &id)
        .map_err(|e| format!("Failed to seed default grade columns: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit class creation: {e}"))?;

    Ok(ClassRecord {
        id,
        name,
        grade: input.grade,
        textbook_id,
        schedule_json: canonical_schedule,
        desk_rows,
        desk_cols,
        created_at,
        student_count: 0,
    })
}

pub fn update_class_in_conn(
    conn: &Connection,
    input: UpdateClassInput,
) -> Result<ClassRecord, String> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err("Class name is required.".to_string());
    }
    validate_grade(&input.grade)?;
    let textbook_id = input.textbook_id.trim().to_string();
    if textbook_id.is_empty() {
        return Err("Textbook selection is required.".to_string());
    }
    let slots = parse_schedule_json(&input.schedule_json)?;
    let canonical_schedule = serde_json::to_string(&slots)
        .map_err(|e| format!("Failed to serialize schedule: {e}"))?;

    let desk_rows = input.desk_rows.unwrap_or(4).max(1);
    let desk_cols = input.desk_cols.unwrap_or(4).max(1);

    let updated = conn
        .execute(
            "UPDATE classes
             SET name = ?1, grade = ?2, textbook_id = ?3, schedule_json = ?4, desk_rows = ?5, desk_cols = ?6
             WHERE id = ?7",
            params![
                name,
                input.grade,
                textbook_id,
                canonical_schedule,
                desk_rows,
                desk_cols,
                input.id
            ],
        )
        .map_err(|e| format!("Failed to update class: {e}"))?;

    if updated == 0 {
        return Err(format!("Class not found: {}", input.id));
    }

    conn.query_row(
        "SELECT c.id, c.name, c.grade, c.textbook_id, c.schedule_json,
                COALESCE(c.desk_rows, 4), COALESCE(c.desk_cols, 4), COALESCE(c.created_at, ''),
                COUNT(s.id)
         FROM classes c
         LEFT JOIN students s ON s.class_id = c.id
         WHERE c.id = ?1
         GROUP BY c.id",
        params![input.id],
        |row| {
            Ok(ClassRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                grade: row.get(2)?,
                textbook_id: row.get(3)?,
                schedule_json: row.get(4)?,
                desk_rows: row.get(5)?,
                desk_cols: row.get(6)?,
                created_at: row.get(7)?,
                student_count: row.get(8)?,
            })
        },
    )
    .map_err(|e| format!("Failed to reload updated class: {e}"))
}

pub fn delete_class_in_conn(conn: &mut Connection, class_id: &str) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    tx.execute(
        "DELETE FROM grades
         WHERE column_id IN (SELECT id FROM grade_columns WHERE class_id = ?1)
            OR student_id IN (SELECT id FROM students WHERE class_id = ?1)",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete class grades: {e}"))?;

    tx.execute(
        "DELETE FROM student_extra_scores
         WHERE student_id IN (SELECT id FROM students WHERE class_id = ?1)",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete student extra scores: {e}"))?;

    tx.execute(
        "DELETE FROM grade_columns WHERE class_id = ?1",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete grade columns: {e}"))?;

    tx.execute(
        "DELETE FROM student_session_events WHERE class_id = ?1",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete session events: {e}"))?;

    tx.execute(
        "DELETE FROM session_logs WHERE class_id = ?1",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete session logs: {e}"))?;

    tx.execute("DELETE FROM students WHERE class_id = ?1", params![class_id])
        .map_err(|e| format!("Failed to delete students: {e}"))?;

    let template_paths: Vec<String> = tx
        .prepare("SELECT stored_path FROM massar_templates WHERE class_id = ?1")
        .map_err(|e| format!("Failed to prepare massar templates cleanup query: {e}"))?
        .query_map(params![class_id], |r| r.get(0))
        .map_err(|e| format!("Failed to query massar templates for cleanup: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read massar template paths: {e}"))?;

    tx.execute(
        "DELETE FROM massar_column_mappings WHERE class_id = ?1",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete massar column mappings: {e}"))?;

    tx.execute(
        "DELETE FROM massar_templates WHERE class_id = ?1",
        params![class_id],
    )
    .map_err(|e| format!("Failed to delete massar templates: {e}"))?;

    tx.execute("DELETE FROM classes WHERE id = ?1", params![class_id])
        .map_err(|e| format!("Failed to delete class: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit class deletion: {e}"))?;

    for path in template_paths {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

pub fn bulk_add_students_in_conn(
    conn: &mut Connection,
    class_id: &str,
    names: Vec<String>,
) -> Result<Vec<StudentRecord>, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    let mut next_order: i32 = tx
        .query_row(
            "SELECT COALESCE(MAX(roster_order), 0) FROM students WHERE class_id = ?1",
            params![class_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to read current roster order: {e}"))?;

    let mut created = Vec::new();
    for raw in names {
        let full_name = raw.trim().to_string();
        if full_name.is_empty() {
            continue;
        }
        next_order += 1;
        let id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO students (id, class_id, full_name, seat_row, seat_col, seat_side, task_flag, task_note, roster_order)
             VALUES (?1, ?2, ?3, NULL, NULL, NULL, 0, NULL, ?4)",
            params![id, class_id, full_name, next_order],
        )
        .map_err(|e| format!("Failed to insert student '{full_name}': {e}"))?;

        created.push(StudentRecord {
            id,
            class_id: class_id.to_string(),
            full_name,
            seat_row: None,
            seat_col: None,
            seat_side: None,
            task_flag: 0,
            task_note: None,
            roster_order: next_order,
            massar_code: None,
        });
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit roster import: {e}"))?;

    Ok(created)
}

pub fn reorder_students_in_conn(
    conn: &mut Connection,
    class_id: &str,
    ordered_student_ids: &[String],
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start reorder transaction: {e}"))?;

    for (idx, student_id) in ordered_student_ids.iter().enumerate() {
        tx.execute(
            "UPDATE students SET roster_order = ?1 WHERE id = ?2 AND class_id = ?3",
            params![(idx + 1) as i32, student_id, class_id],
        )
        .map_err(|e| format!("Failed to update roster order for '{student_id}': {e}"))?;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit student reorder: {e}"))
}

#[tauri::command]
pub fn list_classes(state: State<'_, DbState>) -> Result<Vec<ClassRecord>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT c.id, c.name, c.grade, c.textbook_id, COALESCE(c.schedule_json, '[]'),
                    COALESCE(c.desk_rows, 4), COALESCE(c.desk_cols, 4), COALESCE(c.created_at, ''),
                    COUNT(s.id)
             FROM classes c
             LEFT JOIN students s ON s.class_id = c.id
             GROUP BY c.id
             ORDER BY c.created_at ASC, c.name COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("Failed to prepare classes query: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(ClassRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                grade: row.get(2)?,
                textbook_id: row.get(3)?,
                schedule_json: row.get(4)?,
                desk_rows: row.get(5)?,
                desk_cols: row.get(6)?,
                created_at: row.get(7)?,
                student_count: row.get(8)?,
            })
        })
        .map_err(|e| format!("Failed to query classes: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read class rows: {e}"))?;

    Ok(rows)
}

#[tauri::command]
pub fn create_class(
    state: State<'_, DbState>,
    input: CreateClassInput,
) -> Result<ClassRecord, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    create_class_in_conn(&mut conn, input)
}

#[tauri::command]
pub fn update_class(
    state: State<'_, DbState>,
    input: UpdateClassInput,
) -> Result<ClassRecord, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    update_class_in_conn(&conn, input)
}

#[tauri::command]
pub fn delete_class(state: State<'_, DbState>, class_id: String) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    delete_class_in_conn(&mut conn, &class_id)
}

#[tauri::command]
pub fn list_students(
    state: State<'_, DbState>,
    class_id: String,
) -> Result<Vec<StudentRecord>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, class_id, full_name, seat_row, seat_col, seat_side,
                    COALESCE(task_flag, 0), task_note, COALESCE(roster_order, 0), massar_code
             FROM students
             WHERE class_id = ?1
             ORDER BY roster_order ASC, rowid ASC",
        )
        .map_err(|e| format!("Failed to prepare students query: {e}"))?;

    let rows = stmt
        .query_map(params![class_id], |row| {
            Ok(StudentRecord {
                id: row.get(0)?,
                class_id: row.get(1)?,
                full_name: row.get(2)?,
                seat_row: row.get(3)?,
                seat_col: row.get(4)?,
                seat_side: row.get(5)?,
                task_flag: row.get(6)?,
                task_note: row.get(7)?,
                roster_order: row.get(8)?,
                massar_code: row.get(9)?,
            })
        })
        .map_err(|e| format!("Failed to query students: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read student rows: {e}"))?;

    Ok(rows)
}

#[tauri::command]
pub fn reorder_students(
    state: State<'_, DbState>,
    class_id: String,
    ordered_student_ids: Vec<String>,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    reorder_students_in_conn(&mut conn, &class_id, &ordered_student_ids)
}

#[tauri::command]
pub fn add_student(
    state: State<'_, DbState>,
    class_id: String,
    full_name: String,
) -> Result<StudentRecord, String> {
    let cleaned = full_name.trim().to_string();
    if cleaned.is_empty() {
        return Err("Student name cannot be empty.".to_string());
    }
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut added = bulk_add_students_in_conn(&mut conn, &class_id, vec![cleaned])?;
    added
        .pop()
        .ok_or_else(|| "Failed to insert student.".to_string())
}

#[tauri::command]
pub fn bulk_add_students(
    state: State<'_, DbState>,
    class_id: String,
    names: Vec<String>,
) -> Result<Vec<StudentRecord>, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    bulk_add_students_in_conn(&mut conn, &class_id, names)
}

#[tauri::command]
pub fn rename_student(
    state: State<'_, DbState>,
    student_id: String,
    full_name: String,
) -> Result<StudentRecord, String> {
    let cleaned = full_name.trim().to_string();
    if cleaned.is_empty() {
        return Err("Student name cannot be empty.".to_string());
    }
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;

    let updated = conn
        .execute(
            "UPDATE students SET full_name = ?1 WHERE id = ?2",
            params![cleaned, student_id],
        )
        .map_err(|e| format!("Failed to rename student: {e}"))?;

    if updated == 0 {
        return Err(format!("Student not found: {student_id}"));
    }

    conn.query_row(
        "SELECT id, class_id, full_name, seat_row, seat_col, seat_side,
                COALESCE(task_flag, 0), task_note, COALESCE(roster_order, 0), massar_code
         FROM students WHERE id = ?1",
        params![student_id],
        |row| {
            Ok(StudentRecord {
                id: row.get(0)?,
                class_id: row.get(1)?,
                full_name: row.get(2)?,
                seat_row: row.get(3)?,
                seat_col: row.get(4)?,
                seat_side: row.get(5)?,
                task_flag: row.get(6)?,
                task_note: row.get(7)?,
                roster_order: row.get(8)?,
                massar_code: row.get(9)?,
            })
        },
    )
    .map_err(|e| format!("Failed to reload student: {e}"))
}

#[tauri::command]
pub fn delete_student(state: State<'_, DbState>, student_id: String) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    let class_id: Option<String> = tx
        .query_row(
            "SELECT class_id FROM students WHERE id = ?1",
            params![student_id],
            |row| row.get(0),
        )
        .ok();

    tx.execute("DELETE FROM grades WHERE student_id = ?1", params![student_id])
        .map_err(|e| format!("Failed to delete student grades: {e}"))?;

    tx.execute(
        "DELETE FROM student_extra_scores WHERE student_id = ?1",
        params![student_id],
    )
    .map_err(|e| format!("Failed to delete student extra scores: {e}"))?;
    tx.execute(
        "DELETE FROM student_session_events WHERE student_id = ?1",
        params![student_id],
    )
    .map_err(|e| format!("Failed to delete student events: {e}"))?;
    tx.execute("DELETE FROM students WHERE id = ?1", params![student_id])
        .map_err(|e| format!("Failed to delete student: {e}"))?;

    // Re-compact roster_order sequentially for the class so administrative # numbers have no gaps
    if let Some(cid) = class_id {
        let remaining: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id FROM students WHERE class_id = ?1 ORDER BY roster_order ASC, rowid ASC")
                .map_err(|e| format!("Failed to prepare roster compaction query: {e}"))?;
            let rows = stmt
                .query_map(params![cid], |row| row.get::<_, String>(0))
                .map_err(|e| format!("Failed to read remaining students: {e}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("Failed to collect remaining students: {e}"))?;
            rows
        };
        for (idx, sid) in remaining.iter().enumerate() {
            tx.execute(
                "UPDATE students SET roster_order = ?1 WHERE id = ?2",
                params![(idx + 1) as i32, sid],
            )
            .map_err(|e| format!("Failed to compact roster order: {e}"))?;
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit student deletion: {e}"))
}

#[tauri::command]
pub fn list_absent_student_ids(
    state: State<'_, DbState>,
    class_id: String,
    session_date: Option<String>,
) -> Result<Vec<String>, String> {
    let target_date = session_date
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Local::now().format("%Y-%m-%d").to_string());

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT DISTINCT student_id
             FROM student_session_events
             WHERE class_id = ?1
               AND session_date = ?2
               AND LOWER(COALESCE(attendance, 'present')) = 'absent'",
        )
        .map_err(|e| format!("Failed to prepare absent students query: {e}"))?;

    let rows = stmt
        .query_map(params![class_id, target_date], |row| row.get::<_, String>(0))
        .map_err(|e| format!("Failed to query absent students: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read absent student rows: {e}"))?;

    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::run_migrations;

    #[test]
    fn create_class_seeds_eight_default_grade_columns() {
        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();

        let class = create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "TC-S1".to_string(),
                grade: "common_core".to_string(),
                textbook_id: "almassar".to_string(),
                schedule_json: r#"[{"day":"Mon","start_time":"08:30"}]"#.to_string(),
                desk_rows: None,
                desk_cols: None,
            },
        )
        .expect("class should be created");

        let mut stmt = conn
            .prepare(
                "SELECT semester, name, weight, max_score, sort_order
                 FROM grade_columns WHERE class_id = ?1
                 ORDER BY semester ASC, sort_order ASC",
            )
            .unwrap();
        let cols: Vec<(i32, String, f64, f64, i32)> = stmt
            .query_map(params![class.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .unwrap()
            .map(|r| r.unwrap())
            .collect();

        assert_eq!(cols.len(), 8);
        assert_eq!(cols[0], (1, "Quiz 1".to_string(), 25.0, 20.0, 1));
        assert_eq!(cols[1], (1, "Quiz 2".to_string(), 25.0, 20.0, 2));
        assert_eq!(cols[2], (1, "Global Exam".to_string(), 25.0, 20.0, 3));
        assert_eq!(
            cols[3],
            (1, "Participation / Extra".to_string(), 25.0, 20.0, 4)
        );
        assert_eq!(cols[4].0, 2);
        assert_eq!(cols[7].0, 2);
    }

    #[test]
    fn bulk_add_preserves_order_appends_and_reorders() {
        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();

        let class = create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "1BAC-SE2".to_string(),
                grade: "1st_bac".to_string(),
                textbook_id: "gateway_1".to_string(),
                schedule_json: "[]".to_string(),
                desk_rows: Some(5),
                desk_cols: Some(4),
            },
        )
        .unwrap();

        let batch1 = bulk_add_students_in_conn(
            &mut conn,
            &class.id,
            vec!["  Zineb ".into(), "   ".into(), "Adam".into()],
        )
        .unwrap();
        assert_eq!(batch1.len(), 2);
        assert_eq!(batch1[0].roster_order, 1);
        assert_eq!(batch1[1].roster_order, 2);

        let batch2 = bulk_add_students_in_conn(&mut conn, &class.id, vec!["Malak".into()]).unwrap();
        assert_eq!(batch2[0].roster_order, 3);

        reorder_students_in_conn(
            &mut conn,
            &class.id,
            &[batch2[0].id.clone(), batch1[0].id.clone(), batch1[1].id.clone()],
        )
        .unwrap();

        let first_name: String = conn
            .query_row(
                "SELECT full_name FROM students WHERE class_id = ?1 ORDER BY roster_order ASC LIMIT 1",
                params![class.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(first_name, "Malak");

        delete_class_in_conn(&mut conn, &class.id).unwrap();

        let student_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM students", [], |r| r.get(0))
            .unwrap();
        let col_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM grade_columns", [], |r| r.get(0))
            .unwrap();
        assert_eq!(student_count, 0);
        assert_eq!(col_count, 0);
    }
}
