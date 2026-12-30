use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;
use uuid::Uuid;

use crate::classes::StudentRecord;
use crate::db::DbState;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GradeColumnRecord {
    pub id: String,
    pub class_id: String,
    pub semester: i32,
    pub name: String,
    pub weight: f64,
    pub max_score: f64,
    pub sort_order: i32,
    #[serde(default)]
    pub system_role: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GradeCellRecord {
    pub student_id: String,
    pub column_id: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GradebookResponse {
    pub class_id: String,
    pub class_name: String,
    pub semester: i32,
    pub columns: Vec<GradeColumnRecord>,
    pub students: Vec<StudentRecord>,
    pub grades: Vec<GradeCellRecord>,
}

fn validate_semester(semester: i32) -> Result<(), String> {
    if semester != 1 && semester != 2 {
        return Err(format!("Invalid semester {semester} (expected 1 or 2)"));
    }
    Ok(())
}

fn validate_column_params(name: &str, weight: f64, max_score: f64) -> Result<String, String> {
    let trimmed = name.trim().to_string();
    if trimmed.is_empty() {
        return Err("Column name cannot be empty.".to_string());
    }
    if !weight.is_finite() || !(0.0..=100.0).contains(&weight) {
        return Err("Weight must be a percentage between 0 and 100.".to_string());
    }
    if !max_score.is_finite() || max_score <= 0.0 {
        return Err("Max score must be a positive number.".to_string());
    }
    Ok(trimmed)
}

pub fn get_gradebook_in_conn(
    conn: &Connection,
    class_id: &str,
    semester: i32,
) -> Result<GradebookResponse, String> {
    validate_semester(semester)?;

    let class_name: String = conn
        .query_row(
            "SELECT name FROM classes WHERE id = ?1",
            params![class_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Class not found ({class_id}): {e}"))?;

    let mut c_stmt = conn
        .prepare(
            "SELECT id, class_id, semester, name,
                    COALESCE(weight, 25.0), COALESCE(max_score, 20.0), COALESCE(sort_order, 0),
                    system_role
             FROM grade_columns
             WHERE class_id = ?1 AND semester = ?2
             ORDER BY sort_order ASC, name COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("Failed to prepare grade columns query: {e}"))?;
    let columns = c_stmt
        .query_map(params![class_id, semester], |row| {
            Ok(GradeColumnRecord {
                id: row.get(0)?,
                class_id: row.get(1)?,
                semester: row.get(2)?,
                name: row.get(3)?,
                weight: row.get(4)?,
                max_score: row.get(5)?,
                sort_order: row.get(6)?,
                system_role: row.get(7)?,
            })
        })
        .map_err(|e| format!("Failed to query grade columns: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read grade columns: {e}"))?;

    let mut s_stmt = conn
        .prepare(
            "SELECT id, class_id, full_name, seat_row, seat_col, seat_side,
                    COALESCE(task_flag, 0), task_note, COALESCE(roster_order, 0), massar_code
             FROM students
             WHERE class_id = ?1
             ORDER BY roster_order ASC, rowid ASC",
        )
        .map_err(|e| format!("Failed to prepare students query: {e}"))?;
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
        .map_err(|e| format!("Failed to query students: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read students: {e}"))?;

    let mut g_stmt = conn
        .prepare(
            "SELECT g.student_id, g.column_id, g.score
             FROM grades g
             INNER JOIN grade_columns c ON c.id = g.column_id
             WHERE c.class_id = ?1 AND c.semester = ?2 AND g.score IS NOT NULL",
        )
        .map_err(|e| format!("Failed to prepare grades query: {e}"))?;
    let grades = g_stmt
        .query_map(params![class_id, semester], |row| {
            Ok(GradeCellRecord {
                student_id: row.get(0)?,
                column_id: row.get(1)?,
                score: row.get(2)?,
            })
        })
        .map_err(|e| format!("Failed to query grades: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read grades: {e}"))?;

    Ok(GradebookResponse {
        class_id: class_id.to_string(),
        class_name,
        semester,
        columns,
        students,
        grades,
    })
}

pub fn create_grade_column_in_conn(
    conn: &Connection,
    class_id: &str,
    semester: i32,
    name: &str,
    weight: f64,
    max_score: f64,
) -> Result<GradeColumnRecord, String> {
    validate_semester(semester)?;
    let norm_name = validate_column_params(name, weight, max_score)?;

    let next_order: i32 = conn
        .query_row(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM grade_columns WHERE class_id = ?1 AND semester = ?2",
            params![class_id, semester],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to compute next sort order: {e}"))?;

    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO grade_columns (id, class_id, semester, name, weight, max_score, sort_order)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, class_id, semester, norm_name, weight, max_score, next_order],
    )
    .map_err(|e| format!("Failed to create grade column: {e}"))?;

    Ok(GradeColumnRecord {
        id,
        class_id: class_id.to_string(),
        semester,
        name: norm_name,
        weight,
        max_score,
        sort_order: next_order,
        system_role: None,
    })
}

pub fn update_grade_column_in_conn(
    conn: &Connection,
    column_id: &str,
    name: &str,
    weight: f64,
    max_score: f64,
) -> Result<GradeColumnRecord, String> {
    let norm_name = validate_column_params(name, weight, max_score)?;
    let updated = conn
        .execute(
            "UPDATE grade_columns SET name = ?1, weight = ?2, max_score = ?3 WHERE id = ?4",
            params![norm_name, weight, max_score, column_id],
        )
        .map_err(|e| format!("Failed to update grade column: {e}"))?;
    if updated == 0 {
        return Err(format!("Grade column not found: {column_id}"));
    }

    conn.query_row(
        "SELECT id, class_id, semester, name,
                COALESCE(weight, 1.0), COALESCE(max_score, 20.0), COALESCE(sort_order, 0),
                system_role
         FROM grade_columns WHERE id = ?1",
        params![column_id],
        |row| {
            Ok(GradeColumnRecord {
                id: row.get(0)?,
                class_id: row.get(1)?,
                semester: row.get(2)?,
                name: row.get(3)?,
                weight: row.get(4)?,
                max_score: row.get(5)?,
                sort_order: row.get(6)?,
                system_role: row.get(7)?,
            })
        },
    )
    .map_err(|e| format!("Failed to reload grade column: {e}"))
}

pub fn reorder_grade_columns_in_conn(
    conn: &mut Connection,
    class_id: &str,
    semester: i32,
    ordered_column_ids: &[String],
) -> Result<(), String> {
    validate_semester(semester)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start reorder transaction: {e}"))?;

    for (idx, col_id) in ordered_column_ids.iter().enumerate() {
        tx.execute(
            "UPDATE grade_columns SET sort_order = ?1 WHERE id = ?2 AND class_id = ?3 AND semester = ?4",
            params![(idx + 1) as i32, col_id, class_id, semester],
        )
        .map_err(|e| format!("Failed to reorder column '{col_id}': {e}"))?;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit column reorder: {e}"))
}

pub fn delete_grade_column_in_conn(conn: &mut Connection, column_id: &str) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start delete column transaction: {e}"))?;

    tx.execute("DELETE FROM grades WHERE column_id = ?1", params![column_id])
        .map_err(|e| format!("Failed to delete column grades: {e}"))?;
    tx.execute("DELETE FROM grade_columns WHERE id = ?1", params![column_id])
        .map_err(|e| format!("Failed to delete grade column: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit column deletion: {e}"))
}

pub fn upsert_grade_in_conn(
    conn: &Connection,
    student_id: &str,
    column_id: &str,
    score: Option<f64>,
) -> Result<(), String> {
    match score {
        None => {
            conn.execute(
                "DELETE FROM grades WHERE student_id = ?1 AND column_id = ?2",
                params![student_id, column_id],
            )
            .map_err(|e| format!("Failed to clear grade: {e}"))?;
            Ok(())
        }
        Some(val) => {
            if !val.is_finite() {
                return Err("Grade score must be a valid finite number.".to_string());
            }
            let max_score: Option<f64> = conn
                .query_row(
                    "SELECT COALESCE(max_score, 20.0) FROM grade_columns WHERE id = ?1",
                    params![column_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| format!("Failed to look up grade column max_score: {e}"))?;

            let max_s = max_score.ok_or_else(|| format!("Grade column not found: {column_id}"))?;
            if val < 0.0 || val > max_s {
                return Err(format!(
                    "Score {val} is out of valid range (0 to {max_s})."
                ));
            }

            conn.execute(
                "INSERT INTO grades (student_id, column_id, score)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(student_id, column_id) DO UPDATE SET score = excluded.score",
                params![student_id, column_id, val],
            )
            .map_err(|e| format!("Failed to save grade: {e}"))?;
            Ok(())
        }
    }
}

fn csv_escape(field: &str) -> String {
    if field.contains(',') || field.contains('"') || field.contains('\n') || field.contains('\r') {
        format!("\"{}\"", field.replace('"', "\"\""))
    } else {
        field.to_string()
    }
}

pub fn build_gradebook_csv(data: &GradebookResponse) -> String {
    let mut score_map: HashMap<(&str, &str), f64> = HashMap::new();
    for g in &data.grades {
        score_map.insert((g.student_id.as_str(), g.column_id.as_str()), g.score);
    }

    let mut out = String::from("\u{FEFF}");

    // Header row
    let mut header = vec!["#".to_string(), "Student Name".to_string()];
    for col in &data.columns {
        let w_str = format!("{:.2}", col.weight).replace(".00", "");
        let m_str = format!("{:.2}", col.max_score).replace(".00", "");
        header.push(csv_escape(&format!("{} ({}%, /{})", col.name, w_str, m_str)));
    }
    header.push("Weighted Average (/20)".to_string());
    out.push_str(&header.join(","));
    out.push('\n');

    let mut col_sums = vec![0.0_f64; data.columns.len()];
    let mut col_counts = vec![0_usize; data.columns.len()];
    let mut overall_sum = 0.0_f64;
    let mut overall_count = 0_usize;

    for student in &data.students {
        let mut row = vec![
            student.roster_order.to_string(),
            csv_escape(&student.full_name),
        ];
        let mut weighted_num = 0.0_f64;
        let mut weighted_den = 0.0_f64;

        for (c_idx, col) in data.columns.iter().enumerate() {
            if let Some(&score) = score_map.get(&(student.id.as_str(), col.id.as_str())) {
                row.push(format!("{:.2}", score));
                if col.max_score > 0.0 && col.weight > 0.0 {
                    weighted_num += (score / col.max_score) * 20.0 * col.weight;
                    weighted_den += col.weight;
                }
                col_sums[c_idx] += score;
                col_counts[c_idx] += 1;
            } else {
                row.push(String::new());
            }
        }

        if weighted_den > 0.0 {
            let avg = weighted_num / weighted_den;
            row.push(format!("{:.2}", avg));
            overall_sum += avg;
            overall_count += 1;
        } else {
            row.push(String::new());
        }

        out.push_str(&row.join(","));
        out.push('\n');
    }

    // Class average footer row
    let mut footer = vec![String::new(), "Class Average".to_string()];
    for (c_idx, &count) in col_counts.iter().enumerate() {
        if count > 0 {
            footer.push(format!("{:.2}", col_sums[c_idx] / (count as f64)));
        } else {
            footer.push(String::new());
        }
    }
    if overall_count > 0 {
        footer.push(format!("{:.2}", overall_sum / (overall_count as f64)));
    } else {
        footer.push(String::new());
    }
    out.push_str(&footer.join(","));
    out.push('\n');

    out
}

#[tauri::command]
pub fn get_gradebook(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
) -> Result<GradebookResponse, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    get_gradebook_in_conn(&conn, &class_id, semester)
}

#[tauri::command]
pub fn create_grade_column(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    name: String,
    weight: f64,
    max_score: f64,
) -> Result<GradeColumnRecord, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    create_grade_column_in_conn(&conn, &class_id, semester, &name, weight, max_score)
}

#[tauri::command]
pub fn update_grade_column(
    state: State<'_, DbState>,
    column_id: String,
    name: String,
    weight: f64,
    max_score: f64,
) -> Result<GradeColumnRecord, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    update_grade_column_in_conn(&conn, &column_id, &name, weight, max_score)
}

#[tauri::command]
pub fn reorder_grade_columns(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    ordered_column_ids: Vec<String>,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    reorder_grade_columns_in_conn(&mut conn, &class_id, semester, &ordered_column_ids)
}

#[tauri::command]
pub fn delete_grade_column(
    state: State<'_, DbState>,
    column_id: String,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    delete_grade_column_in_conn(&mut conn, &column_id)
}

#[tauri::command]
pub fn upsert_grade(
    state: State<'_, DbState>,
    student_id: String,
    column_id: String,
    score: Option<f64>,
) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    upsert_grade_in_conn(&conn, &student_id, &column_id, score)
}

#[tauri::command]
pub fn export_gradebook_csv(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    destination_path: String,
) -> Result<usize, String> {
    let data = {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        get_gradebook_in_conn(&conn, &class_id, semester)?
    };

    let csv = build_gradebook_csv(&data);
    std::fs::write(&destination_path, csv.as_bytes())
        .map_err(|e| format!("Failed to write CSV file: {e}"))?;
    Ok(data.students.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classes::{bulk_add_students_in_conn, create_class_in_conn, CreateClassInput};
    use crate::db::run_migrations;

    #[test]
    fn gradebook_crud_reorder_weighted_csv_and_bom() {
        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();

        let cls = create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "2BAC-PC1".into(),
                grade: "2nd_bac".into(),
                textbook_id: "gateway_2".into(),
                schedule_json: "[]".into(),
                desk_rows: None,
                desk_cols: None,
            },
        )
        .unwrap();
        let students = bulk_add_students_in_conn(
            &mut conn,
            &cls.id,
            vec!["أمينة الإدريسي".into(), "François Léger".into()],
        )
        .unwrap();

        let gb = get_gradebook_in_conn(&conn, &cls.id, 1).unwrap();
        assert_eq!(gb.columns.len(), 4);

        // Add custom column with max_score = 10, weight = 50%
        let col = create_grade_column_in_conn(&conn, &cls.id, 1, "Oral Test", 50.0, 10.0).unwrap();
        assert_eq!(col.sort_order, 5);

        // Out-of-range weight and score rejected
        assert!(create_grade_column_in_conn(&conn, &cls.id, 1, "Bad", 120.0, 20.0).is_err());
        assert!(upsert_grade_in_conn(&conn, &students[0].id, &col.id, Some(12.0)).is_err());

        // Valid scores: 16/20 (w=25%) and 8/10 (normalized 16/20, w=50%) -> avg 16.00
        upsert_grade_in_conn(&conn, &students[0].id, &gb.columns[0].id, Some(16.0)).unwrap();
        upsert_grade_in_conn(&conn, &students[0].id, &col.id, Some(8.0)).unwrap();

        // Clear grade removes row
        upsert_grade_in_conn(&conn, &students[1].id, &col.id, Some(7.0)).unwrap();
        upsert_grade_in_conn(&conn, &students[1].id, &col.id, None).unwrap();

        // Reorder puts Oral Test first
        let mut order: Vec<String> = gb.columns.iter().map(|c| c.id.clone()).collect();
        order.insert(0, col.id.clone());
        reorder_grade_columns_in_conn(&mut conn, &cls.id, 1, &order).unwrap();

        let updated = get_gradebook_in_conn(&conn, &cls.id, 1).unwrap();
        assert_eq!(updated.columns[0].id, col.id);

        let csv = build_gradebook_csv(&updated);
        assert!(csv.starts_with("\u{FEFF}#,Student Name,"));
        assert!(csv.contains("1,أمينة الإدريسي"));
        assert!(csv.contains("2,François Léger"));
        assert!(csv.contains("50%"));
        assert!(csv.contains("16.00"));
        assert!(csv.contains("Class Average"));

        // Delete column removes grades cleanly
        delete_grade_column_in_conn(&mut conn, &col.id).unwrap();
        let after_del: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM grades WHERE column_id = ?1",
                params![col.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(after_del, 0);
    }
}
