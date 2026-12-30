use chrono::{Local, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;
use uuid::Uuid;

use crate::classes::StudentRecord;
use crate::db::DbState;

const MIN_ROWS: i32 = 1;
const MAX_ROWS: i32 = 8;
const MIN_COLS: i32 = 1;
const MAX_COLS: i32 = 6;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudentSessionEvent {
    pub id: String,
    pub class_id: String,
    pub student_id: String,
    pub session_date: String,
    pub attendance: String,
    pub behavior_color: Option<String>,
    pub participation_count: i32,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeatingSessionResponse {
    pub class_id: String,
    pub class_name: String,
    pub desk_rows: i32,
    pub desk_cols: i32,
    pub session_date: String,
    pub students: Vec<StudentRecord>,
    pub events: Vec<StudentSessionEvent>,
}

fn validate_side(side: &str) -> Result<String, String> {
    let up = side.trim().to_ascii_uppercase();
    match up.as_str() {
        "L" | "R" => Ok(up),
        _ => Err(format!("Invalid seat_side '{side}' (expected 'L' or 'R')")),
    }
}

fn validate_date(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Local::now().format("%Y-%m-%d").to_string());
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .map(|d| d.format("%Y-%m-%d").to_string())
        .map_err(|_| format!("Invalid session_date '{trimmed}' (expected YYYY-MM-DD)"))
}

fn validate_attendance(raw: &str) -> Result<String, String> {
    let lower = raw.trim().to_ascii_lowercase();
    match lower.as_str() {
        "present" | "absent" | "late" => Ok(lower),
        _ => Err(format!(
            "Invalid attendance '{raw}' (expected present, absent, or late)"
        )),
    }
}

fn validate_behavior_color(raw: Option<String>) -> Result<Option<String>, String> {
    match raw {
        None => Ok(None),
        Some(s) => {
            let lower = s.trim().to_ascii_lowercase();
            if lower.is_empty() {
                return Ok(None);
            }
            match lower.as_str() {
                "green" | "yellow" | "red" | "black" => Ok(Some(lower)),
                _ => Err(format!(
                    "Invalid behavior_color '{s}' (expected green, yellow, red, or black)"
                )),
            }
        }
    }
}

pub fn update_class_layout_in_conn(
    conn: &mut Connection,
    class_id: &str,
    desk_rows: i32,
    desk_cols: i32,
) -> Result<usize, String> {
    if !(MIN_ROWS..=MAX_ROWS).contains(&desk_rows) {
        return Err(format!(
            "desk_rows must be between {MIN_ROWS} and {MAX_ROWS}"
        ));
    }
    if !(MIN_COLS..=MAX_COLS).contains(&desk_cols) {
        return Err(format!(
            "desk_cols must be between {MIN_COLS} and {MAX_COLS}"
        ));
    }

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start layout transaction: {e}"))?;

    let updated = tx
        .execute(
            "UPDATE classes SET desk_rows = ?1, desk_cols = ?2 WHERE id = ?3",
            params![desk_rows, desk_cols, class_id],
        )
        .map_err(|e| format!("Failed to update class layout: {e}"))?;

    if updated == 0 {
        return Err(format!("Class not found: {class_id}"));
    }

    // Only unseat students whose coordinates fall outside the new grid bounds.
    let cleared = tx
        .execute(
            "UPDATE students
             SET seat_row = NULL, seat_col = NULL, seat_side = NULL
             WHERE class_id = ?1
               AND seat_row IS NOT NULL
               AND seat_col IS NOT NULL
               AND (seat_row < 0 OR seat_row >= ?2 OR seat_col < 0 OR seat_col >= ?3)",
            params![class_id, desk_rows, desk_cols],
        )
        .map_err(|e| format!("Failed to clear out-of-bounds seats: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit layout update: {e}"))?;

    Ok(cleared)
}

pub fn assign_or_swap_seat_in_conn(
    conn: &mut Connection,
    class_id: &str,
    student_id: &str,
    target_row: i32,
    target_col: i32,
    target_side: &str,
) -> Result<(), String> {
    let side = validate_side(target_side)?;

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start seat swap transaction: {e}"))?;

    let (desk_rows, desk_cols): (i32, i32) = tx
        .query_row(
            "SELECT COALESCE(desk_rows, 4), COALESCE(desk_cols, 4) FROM classes WHERE id = ?1",
            params![class_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("Class not found ({class_id}): {e}"))?;

    if target_row < 0 || target_row >= desk_rows || target_col < 0 || target_col >= desk_cols {
        return Err(format!(
            "Seat ({target_row}, {target_col}, {side}) is outside layout bounds ({desk_rows}x{desk_cols})."
        ));
    }

    let (prev_row, prev_col, prev_side): (Option<i32>, Option<i32>, Option<String>) = tx
        .query_row(
            "SELECT seat_row, seat_col, seat_side FROM students WHERE id = ?1 AND class_id = ?2",
            params![student_id, class_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| format!("Student not found in class ({student_id}): {e}"))?;

    if prev_row == Some(target_row)
        && prev_col == Some(target_col)
        && prev_side.as_deref() == Some(side.as_str())
    {
        return Ok(());
    }

    let occupant_id: Option<String> = tx
        .query_row(
            "SELECT id FROM students
             WHERE class_id = ?1 AND seat_row = ?2 AND seat_col = ?3 AND seat_side = ?4 AND id != ?5",
            params![class_id, target_row, target_col, side, student_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("Failed to check target seat occupant: {e}"))?;

    // Move occupant to the dragged student's previous seat (or NULL / Unseated if from sidebar).
    if let Some(occ_id) = occupant_id {
        tx.execute(
            "UPDATE students SET seat_row = ?1, seat_col = ?2, seat_side = ?3 WHERE id = ?4",
            params![prev_row, prev_col, prev_side, occ_id],
        )
        .map_err(|e| format!("Failed to displace existing occupant: {e}"))?;
    }

    tx.execute(
        "UPDATE students SET seat_row = ?1, seat_col = ?2, seat_side = ?3 WHERE id = ?4",
        params![target_row, target_col, side, student_id],
    )
    .map_err(|e| format!("Failed to assign seat: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit seat assignment: {e}"))
}

pub fn auto_seat_students_in_conn(conn: &mut Connection, class_id: &str) -> Result<usize, String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start auto-seat transaction: {e}"))?;

    let (desk_rows, desk_cols): (i32, i32) = tx
        .query_row(
            "SELECT COALESCE(desk_rows, 4), COALESCE(desk_cols, 4) FROM classes WHERE id = ?1",
            params![class_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| format!("Class not found ({class_id}): {e}"))?;

    let mut occupied: HashSet<(i32, i32, String)> = HashSet::new();
    {
        let mut stmt = tx
            .prepare(
                "SELECT seat_row, seat_col, seat_side FROM students
                 WHERE class_id = ?1 AND seat_row IS NOT NULL AND seat_col IS NOT NULL AND seat_side IS NOT NULL",
            )
            .map_err(|e| format!("Failed to query occupied seats: {e}"))?;
        let rows = stmt
            .query_map(params![class_id], |row| {
                Ok((
                    row.get::<_, i32>(0)?,
                    row.get::<_, i32>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| format!("Failed to read occupied seats: {e}"))?;
        for r in rows {
            occupied.insert(r.map_err(|e| format!("Failed to parse occupied seat: {e}"))?);
        }
    }

    let unseated_ids: Vec<String> = {
        let mut stmt = tx
            .prepare(
                "SELECT id FROM students
                 WHERE class_id = ?1
                   AND (seat_row IS NULL OR seat_col IS NULL OR seat_side IS NULL)
                 ORDER BY roster_order ASC, rowid ASC",
            )
            .map_err(|e| format!("Failed to query unseated students: {e}"))?;
        let ids = stmt
            .query_map(params![class_id], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Failed to read unseated students: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect unseated student ids: {e}"))?;
        ids
    };

    let mut placed = 0_usize;
    let mut id_iter = unseated_ids.into_iter();

    'outer: for r in 0..desk_rows {
        for c in 0..desk_cols {
            for side in ["L", "R"] {
                let key = (r, c, side.to_string());
                if occupied.contains(&key) {
                    continue;
                }
                if let Some(student_id) = id_iter.next() {
                    tx.execute(
                        "UPDATE students SET seat_row = ?1, seat_col = ?2, seat_side = ?3 WHERE id = ?4",
                        params![r, c, side, student_id],
                    )
                    .map_err(|e| format!("Failed to auto-seat student: {e}"))?;
                    placed += 1;
                } else {
                    break 'outer;
                }
            }
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit auto-seating: {e}"))?;

    Ok(placed)
}

pub fn upsert_student_session_event_in_conn(
    conn: &Connection,
    class_id: &str,
    student_id: &str,
    session_date: &str,
    attendance: &str,
    behavior_color: Option<String>,
    participation_count: i32,
    note: Option<String>,
) -> Result<StudentSessionEvent, String> {
    let norm_date = validate_date(session_date)?;
    let norm_att = validate_attendance(attendance)?;
    let norm_color = validate_behavior_color(behavior_color)?;
    let norm_part = participation_count.max(0);
    let norm_note = note
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let new_id = Uuid::new_v4().to_string();

    conn.execute(
        "INSERT INTO student_session_events
            (id, class_id, student_id, session_date, attendance, behavior_color, participation_count, note)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(class_id, student_id, session_date) DO UPDATE SET
            attendance = excluded.attendance,
            behavior_color = excluded.behavior_color,
            participation_count = excluded.participation_count,
            note = excluded.note",
        params![
            new_id,
            class_id,
            student_id,
            norm_date,
            norm_att,
            norm_color,
            norm_part,
            norm_note
        ],
    )
    .map_err(|e| format!("Failed to upsert student session event: {e}"))?;

    let _ = crate::student_insights::try_auto_sync_student_for_date_in_conn(
        conn,
        class_id,
        student_id,
        &norm_date,
    );

    conn.query_row(
        "SELECT id, class_id, student_id, session_date,
                COALESCE(attendance, 'present'), behavior_color,
                COALESCE(participation_count, 0), note
         FROM student_session_events
         WHERE class_id = ?1 AND student_id = ?2 AND session_date = ?3",
        params![class_id, student_id, norm_date],
        |row| {
            Ok(StudentSessionEvent {
                id: row.get(0)?,
                class_id: row.get(1)?,
                student_id: row.get(2)?,
                session_date: row.get(3)?,
                attendance: row.get(4)?,
                behavior_color: row.get(5)?,
                participation_count: row.get(6)?,
                note: row.get(7)?,
            })
        },
    )
    .map_err(|e| format!("Failed to reload student session event: {e}"))
}

#[tauri::command]
pub fn update_class_layout(
    state: State<'_, DbState>,
    class_id: String,
    desk_rows: i32,
    desk_cols: i32,
) -> Result<usize, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    update_class_layout_in_conn(&mut conn, &class_id, desk_rows, desk_cols)
}

#[tauri::command]
pub fn assign_or_swap_seat(
    state: State<'_, DbState>,
    class_id: String,
    student_id: String,
    target_row: i32,
    target_col: i32,
    target_side: String,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    assign_or_swap_seat_in_conn(
        &mut conn,
        &class_id,
        &student_id,
        target_row,
        target_col,
        &target_side,
    )
}

#[tauri::command]
pub fn unseat_student(state: State<'_, DbState>, student_id: String) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute(
        "UPDATE students SET seat_row = NULL, seat_col = NULL, seat_side = NULL WHERE id = ?1",
        params![student_id],
    )
    .map_err(|e| format!("Failed to unseat student: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn auto_seat_students(
    state: State<'_, DbState>,
    class_id: String,
) -> Result<usize, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    auto_seat_students_in_conn(&mut conn, &class_id)
}

#[tauri::command]
pub fn get_seating_session(
    state: State<'_, DbState>,
    class_id: String,
    session_date: String,
) -> Result<SeatingSessionResponse, String> {
    let norm_date = validate_date(&session_date)?;
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;

    let (class_name, desk_rows, desk_cols): (String, i32, i32) = conn
        .query_row(
            "SELECT name, COALESCE(desk_rows, 4), COALESCE(desk_cols, 4) FROM classes WHERE id = ?1",
            params![class_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| format!("Class not found ({class_id}): {e}"))?;

    let mut s_stmt = conn
        .prepare(
            "SELECT id, class_id, full_name, seat_row, seat_col, seat_side,
                    COALESCE(task_flag, 0), task_note, COALESCE(roster_order, 0), massar_code
             FROM students
             WHERE class_id = ?1
             ORDER BY roster_order ASC, rowid ASC",
        )
        .map_err(|e| format!("Failed to prepare seating students query: {e}"))?;
    let students = s_stmt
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
        .map_err(|e| format!("Failed to query seating students: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read seating students: {e}"))?;

    let mut e_stmt = conn
        .prepare(
            "SELECT id, class_id, student_id, session_date,
                    COALESCE(attendance, 'present'), behavior_color,
                    COALESCE(participation_count, 0), note
             FROM student_session_events
             WHERE class_id = ?1 AND session_date = ?2",
        )
        .map_err(|e| format!("Failed to prepare session events query: {e}"))?;
    let events = e_stmt
        .query_map(params![class_id, norm_date], |row| {
            Ok(StudentSessionEvent {
                id: row.get(0)?,
                class_id: row.get(1)?,
                student_id: row.get(2)?,
                session_date: row.get(3)?,
                attendance: row.get(4)?,
                behavior_color: row.get(5)?,
                participation_count: row.get(6)?,
                note: row.get(7)?,
            })
        })
        .map_err(|e| format!("Failed to query session events: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read session events: {e}"))?;

    Ok(SeatingSessionResponse {
        class_id,
        class_name,
        desk_rows,
        desk_cols,
        session_date: norm_date,
        students,
        events,
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn upsert_student_session_event(
    state: State<'_, DbState>,
    class_id: String,
    student_id: String,
    session_date: String,
    attendance: String,
    behavior_color: Option<String>,
    participation_count: i32,
    note: Option<String>,
) -> Result<StudentSessionEvent, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    upsert_student_session_event_in_conn(
        &conn,
        &class_id,
        &student_id,
        &session_date,
        &attendance,
        behavior_color,
        participation_count,
        note,
    )
}

#[tauri::command]
pub fn update_student_task_flag(
    state: State<'_, DbState>,
    student_id: String,
    task_flag: bool,
    task_note: Option<String>,
) -> Result<StudentRecord, String> {
    let flag_int = if task_flag { 1_i32 } else { 0_i32 };
    let norm_note = if task_flag {
        task_note
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        None
    };

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let updated = conn
        .execute(
            "UPDATE students SET task_flag = ?1, task_note = ?2 WHERE id = ?3",
            params![flag_int, norm_note, student_id],
        )
        .map_err(|e| format!("Failed to update task flag: {e}"))?;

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classes::{bulk_add_students_in_conn, create_class_in_conn, CreateClassInput};
    use crate::db::run_migrations;

    fn setup() -> (Connection, String, Vec<StudentRecord>) {
        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        let cls = create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "TC-1".into(),
                grade: "common_core".into(),
                textbook_id: "almassar".into(),
                schedule_json: "[]".into(),
                desk_rows: Some(2),
                desk_cols: Some(2),
            },
        )
        .unwrap();
        let students = bulk_add_students_in_conn(
            &mut conn,
            &cls.id,
            vec!["Amina".into(), "Bilal".into(), "Salma".into()],
        )
        .unwrap();
        (conn, cls.id, students)
    }

    fn get_seat(conn: &Connection, sid: &str) -> (Option<i32>, Option<i32>, Option<String>) {
        conn.query_row(
            "SELECT seat_row, seat_col, seat_side FROM students WHERE id = ?1",
            params![sid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    }

    #[test]
    fn seat_assign_swap_and_displace_are_atomic() {
        let (mut conn, cid, s) = setup();

        // Sidebar -> empty
        assign_or_swap_seat_in_conn(&mut conn, &cid, &s[0].id, 0, 0, "L").unwrap();
        assign_or_swap_seat_in_conn(&mut conn, &cid, &s[1].id, 0, 0, "R").unwrap();
        assert_eq!(get_seat(&conn, &s[0].id), (Some(0), Some(0), Some("L".into())));
        assert_eq!(get_seat(&conn, &s[1].id), (Some(0), Some(0), Some("R".into())));

        // Seated -> occupied swaps both coordinates
        assign_or_swap_seat_in_conn(&mut conn, &cid, &s[0].id, 0, 0, "R").unwrap();
        assert_eq!(get_seat(&conn, &s[0].id), (Some(0), Some(0), Some("R".into())));
        assert_eq!(get_seat(&conn, &s[1].id), (Some(0), Some(0), Some("L".into())));

        // Sidebar -> occupied displaces previous occupant to Unseated (NULL)
        assign_or_swap_seat_in_conn(&mut conn, &cid, &s[2].id, 0, 0, "R").unwrap();
        assert_eq!(get_seat(&conn, &s[2].id), (Some(0), Some(0), Some("R".into())));
        assert_eq!(get_seat(&conn, &s[0].id), (None, None, None));
    }

    #[test]
    fn layout_shrink_clears_only_out_of_bounds_and_auto_seat_fills_gaps() {
        let (mut conn, cid, s) = setup();
        assign_or_swap_seat_in_conn(&mut conn, &cid, &s[0].id, 0, 0, "L").unwrap();
        assign_or_swap_seat_in_conn(&mut conn, &cid, &s[1].id, 1, 1, "R").unwrap();

        let cleared = update_class_layout_in_conn(&mut conn, &cid, 1, 2).unwrap();
        assert_eq!(cleared, 1);
        assert_eq!(get_seat(&conn, &s[0].id), (Some(0), Some(0), Some("L".into())));
        assert_eq!(get_seat(&conn, &s[1].id), (None, None, None));

        // Auto-seat places Bilal then Salma alphabetically into (0,0,R) and (0,1,L)
        let placed = auto_seat_students_in_conn(&mut conn, &cid).unwrap();
        assert_eq!(placed, 2);
        assert_eq!(get_seat(&conn, &s[1].id), (Some(0), Some(0), Some("R".into())));
        assert_eq!(get_seat(&conn, &s[2].id), (Some(0), Some(1), Some("L".into())));
    }

    #[test]
    fn upsert_event_updates_single_row_without_duplicates() {
        let (conn, cid, s) = setup();
        let e1 = upsert_student_session_event_in_conn(
            &conn,
            &cid,
            &s[0].id,
            "2026-12-27",
            "present",
            Some("green".into()),
            1,
            Some("Good start".into()),
        )
        .unwrap();

        let e2 = upsert_student_session_event_in_conn(
            &conn,
            &cid,
            &s[0].id,
            "2026-12-27",
            "late",
            Some("black".into()),
            3,
            None,
        )
        .unwrap();

        assert_eq!(e1.id, e2.id);
        assert_eq!(e2.attendance, "late");
        assert_eq!(e2.behavior_color.as_deref(), Some("black"));
        assert_eq!(e2.participation_count, 3);

        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM student_session_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 1);
    }
}
