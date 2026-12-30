use chrono::{Datelike, Duration, Local, NaiveDate, Weekday};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::{AppHandle, State};
use uuid::Uuid;

use crate::classes::{parse_schedule_json, ScheduleSlot};
use crate::curriculum::{load_manifest, load_textbook_curriculum, CurriculumUnit};
use crate::db::DbState;
use crate::holidays::load_holiday_ranges;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlattenedLesson {
    pub index: usize,
    pub unit: u32,
    pub theme: String,
    pub week_number: u32,
    /// Opaque lesson key — never parse week numbers from it.
    pub lesson_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub lesson_type: String,
    #[serde(default)]
    pub sub_points: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionLogRecord {
    pub id: String,
    pub class_id: String,
    pub session_date: String,
    pub lesson_id: Option<String>,
    pub status: String,
    pub custom_title: Option<String>,
    pub notes: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogSessionInput {
    pub class_id: String,
    pub lesson_id: Option<String>,
    pub status: String,
    pub session_date: Option<String>,
    pub custom_title: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassDashboardCard {
    pub class_id: String,
    pub class_name: String,
    pub grade: String,
    pub textbook_id: String,
    pub textbook_title: String,
    pub student_count: i64,
    pub schedule_slots: Vec<ScheduleSlot>,
    pub current_lesson: Option<FlattenedLesson>,
    pub is_carry_over: bool,
    pub overflow_count: u32,
    pub completed_count: usize,
    pub skipped_count: usize,
    pub total_lessons: usize,
    pub next_scheduled_date: Option<String>,
    pub next_scheduled_time: Option<String>,
    pub inserted_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeLessonItem {
    pub lesson: FlattenedLesson,
    pub status: String,
    pub is_current: bool,
    pub projected_date: Option<String>,
    pub projected_time: Option<String>,
    pub logs: Vec<SessionLogRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeUnitGroup {
    pub unit: u32,
    pub theme: String,
    pub lessons: Vec<TreeLessonItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassCurriculumTree {
    pub class_id: String,
    pub class_name: String,
    pub grade: String,
    pub textbook_id: String,
    pub textbook_title: String,
    pub completed_count: usize,
    pub skipped_count: usize,
    pub total_lessons: usize,
    pub current_lesson_id: Option<String>,
    pub units: Vec<TreeUnitGroup>,
    pub inserted_logs: Vec<SessionLogRecord>,
}

#[derive(Debug, Clone)]
pub struct ProgressionSummary {
    pub statuses: Vec<String>,
    pub current_index: Option<usize>,
    pub completed_count: usize,
    pub skipped_count: usize,
    pub is_carry_over: bool,
    pub current_overflow_count: u32,
    pub logs_by_lesson: HashMap<String, Vec<SessionLogRecord>>,
    pub inserted_logs: Vec<SessionLogRecord>,
}

pub fn flatten_curriculum(units: &[CurriculumUnit]) -> Vec<FlattenedLesson> {
    let mut flat = Vec::new();
    let mut index = 0_usize;
    for unit in units {
        for week in &unit.weeks {
            for lesson in &week.lessons {
                flat.push(FlattenedLesson {
                    index,
                    unit: unit.unit,
                    theme: unit.theme.clone(),
                    week_number: week.week_number,
                    lesson_id: lesson.lesson_id.clone(),
                    title: lesson.title.clone(),
                    lesson_type: lesson.lesson_type.clone(),
                    sub_points: lesson.sub_points.clone(),
                });
                index += 1;
            }
        }
    }
    flat
}

pub fn compute_lesson_states(
    lessons: &[FlattenedLesson],
    logs: &[SessionLogRecord],
) -> ProgressionSummary {
    let mut logs_by_lesson: HashMap<String, Vec<SessionLogRecord>> = HashMap::new();
    let mut inserted_logs = Vec::new();

    for log in logs {
        if log.status == "inserted" {
            inserted_logs.push(log.clone());
            continue;
        }
        if let Some(ref lid) = log.lesson_id {
            logs_by_lesson
                .entry(lid.clone())
                .or_default()
                .push(log.clone());
        }
    }

    let mut statuses = Vec::with_capacity(lessons.len());
    let mut overflow_counts = Vec::with_capacity(lessons.len());
    let mut current_index: Option<usize> = None;
    let mut completed_count = 0_usize;
    let mut skipped_count = 0_usize;

    for (idx, lesson) in lessons.iter().enumerate() {
        let entries = logs_by_lesson.get(&lesson.lesson_id);
        let mut has_completed = false;
        let mut has_skipped = false;
        let mut ov_count = 0_u32;

        if let Some(list) = entries {
            for l in list {
                match l.status.as_str() {
                    "completed" => has_completed = true,
                    "skipped" => has_skipped = true,
                    "overflow" => ov_count += 1,
                    _ => {}
                }
            }
        }

        let status = if has_completed {
            completed_count += 1;
            "completed".to_string()
        } else if has_skipped {
            skipped_count += 1;
            "skipped".to_string()
        } else if ov_count > 0 {
            "overflow".to_string()
        } else {
            "pending".to_string()
        };

        if current_index.is_none() && status != "completed" && status != "skipped" {
            current_index = Some(idx);
        }

        statuses.push(status);
        overflow_counts.push(ov_count);
    }

    let (is_carry_over, current_overflow_count) = match current_index {
        Some(idx) => {
            let ov = overflow_counts[idx];
            (statuses[idx] == "overflow", ov)
        }
        None => (false, 0),
    };

    ProgressionSummary {
        statuses,
        current_index,
        completed_count,
        skipped_count,
        is_carry_over,
        current_overflow_count,
        logs_by_lesson,
        inserted_logs,
    }
}

pub(crate) fn day_str_to_weekday(day: &str) -> Option<Weekday> {
    match day {
        "Mon" => Some(Weekday::Mon),
        "Tue" => Some(Weekday::Tue),
        "Wed" => Some(Weekday::Wed),
        "Thu" => Some(Weekday::Thu),
        "Fri" => Some(Weekday::Fri),
        "Sat" => Some(Weekday::Sat),
        "Sun" => Some(Weekday::Sun),
        _ => None,
    }
}

pub(crate) fn is_holiday(date: NaiveDate, holidays: &[(NaiveDate, NaiveDate)]) -> bool {
    holidays
        .iter()
        .any(|(start, end)| date >= *start && date <= *end)
}

pub fn compute_projected_slots(
    schedule: &[ScheduleSlot],
    holidays: &[(NaiveDate, NaiveDate)],
    today: NaiveDate,
    logs_logged_today: usize,
    count: usize,
) -> Vec<(String, String)> {
    if schedule.is_empty() || count == 0 {
        return Vec::new();
    }

    let mut parsed_slots: Vec<(Weekday, String)> = schedule
        .iter()
        .filter_map(|s| day_str_to_weekday(&s.day).map(|wd| (wd, s.start_time.clone())))
        .collect();
    if parsed_slots.is_empty() {
        return Vec::new();
    }
    parsed_slots.sort_by(|a, b| a.1.cmp(&b.1));

    let mut projected = Vec::with_capacity(count);

    for offset in 0..730_i64 {
        let candidate = today + Duration::days(offset);
        if is_holiday(candidate, holidays) {
            continue;
        }
        let wd = candidate.weekday();
        let mut day_times: Vec<&str> = parsed_slots
            .iter()
            .filter(|(slot_wd, _)| *slot_wd == wd)
            .map(|(_, t)| t.as_str())
            .collect();
        day_times.sort();

        if offset == 0 && logs_logged_today > 0 {
            if logs_logged_today >= day_times.len() {
                continue;
            }
            day_times = day_times[logs_logged_today..].to_vec();
        }

        let date_str = candidate.format("%Y-%m-%d").to_string();
        for start_time in day_times {
            projected.push((date_str.clone(), start_time.to_string()));
            if projected.len() >= count {
                return projected;
            }
        }
    }

    projected
}

pub(crate) fn load_class_logs(conn: &Connection, class_id: &str) -> Result<Vec<SessionLogRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, class_id, session_date, lesson_id, status, custom_title, notes, COALESCE(created_at, '')
             FROM session_logs
             WHERE class_id = ?1
             ORDER BY session_date ASC, created_at ASC",
        )
        .map_err(|e| format!("Failed to prepare session logs query: {e}"))?;

    let rows = stmt
        .query_map(params![class_id], |row| {
            Ok(SessionLogRecord {
                id: row.get(0)?,
                class_id: row.get(1)?,
                session_date: row.get(2)?,
                lesson_id: row.get(3)?,
                status: row.get(4)?,
                custom_title: row.get(5)?,
                notes: row.get(6)?,
                created_at: row.get(7)?,
            })
        })
        .map_err(|e| format!("Failed to query session logs: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read session log rows: {e}"))?;

    Ok(rows)
}

#[tauri::command]
pub fn get_dashboard_queue(
    app: AppHandle,
    state: State<'_, DbState>,
) -> Result<Vec<ClassDashboardCard>, String> {
    let manifest = load_manifest(&app)?;
    let title_map: HashMap<String, String> = manifest
        .textbooks
        .into_iter()
        .map(|tb| (tb.id, tb.title))
        .collect();

    let today = Local::now().date_naive();
    let today_str = today.format("%Y-%m-%d").to_string();

    let (classes, holidays, mut logs_map) = {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        let mut stmt = conn
            .prepare(
                "SELECT c.id, c.name, c.grade, c.textbook_id, COALESCE(c.schedule_json, '[]'), COUNT(s.id)
                 FROM classes c
                 LEFT JOIN students s ON s.class_id = c.id
                 GROUP BY c.id
                 ORDER BY c.created_at ASC, c.name COLLATE NOCASE ASC",
            )
            .map_err(|e| format!("Failed to prepare dashboard classes query: {e}"))?;

        let classes: Vec<(String, String, String, String, String, i64)> = stmt
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .map_err(|e| format!("Failed to query dashboard classes: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read dashboard class rows: {e}"))?;

        let holidays = load_holiday_ranges(&conn)?;

        let mut logs_map = HashMap::new();
        for (class_id, _, _, _, _, _) in &classes {
            logs_map.insert(class_id.clone(), load_class_logs(&conn, class_id)?);
        }

        (classes, holidays, logs_map)
    };

    let mut curriculum_cache: HashMap<String, Vec<FlattenedLesson>> = HashMap::new();
    let mut cards = Vec::with_capacity(classes.len());

    for (class_id, class_name, grade, textbook_id, schedule_json, student_count) in classes {
        let flat = if let Some(cached) = curriculum_cache.get(&textbook_id) {
            cached.clone()
        } else {
            let units = load_textbook_curriculum(&app, &textbook_id)?;
            let f = flatten_curriculum(&units);
            curriculum_cache.insert(textbook_id.clone(), f.clone());
            f
        };

        let logs = logs_map.remove(&class_id).unwrap_or_default();
        let summary = compute_lesson_states(&flat, &logs);
        let schedule_slots = parse_schedule_json(&schedule_json).unwrap_or_default();

        let logs_today = logs
            .iter()
            .filter(|l| l.session_date == today_str)
            .count();

        let next_slot = if summary.current_index.is_some() {
            compute_projected_slots(&schedule_slots, &holidays, today, logs_today, 1)
                .into_iter()
                .next()
        } else {
            None
        };

        let current_lesson = summary.current_index.map(|i| flat[i].clone());
        let textbook_title = title_map
            .get(&textbook_id)
            .cloned()
            .unwrap_or_else(|| textbook_id.clone());

        cards.push(ClassDashboardCard {
            class_id,
            class_name,
            grade,
            textbook_id,
            textbook_title,
            student_count,
            schedule_slots,
            current_lesson,
            is_carry_over: summary.is_carry_over,
            overflow_count: summary.current_overflow_count,
            completed_count: summary.completed_count,
            skipped_count: summary.skipped_count,
            total_lessons: flat.len(),
            next_scheduled_date: next_slot.as_ref().map(|(d, _)| d.clone()),
            next_scheduled_time: next_slot.map(|(_, t)| t),
            inserted_count: summary.inserted_logs.len(),
        });
    }

    Ok(cards)
}

#[tauri::command]
pub fn get_class_curriculum_tree(
    app: AppHandle,
    state: State<'_, DbState>,
    class_id: String,
) -> Result<ClassCurriculumTree, String> {
    let manifest = load_manifest(&app)?;
    let title_map: HashMap<String, String> = manifest
        .textbooks
        .into_iter()
        .map(|tb| (tb.id, tb.title))
        .collect();

    let (class_name, grade, textbook_id, schedule_json, logs, holidays) = {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        let (name, grade, tb_id, sched): (String, String, String, String) = conn
            .query_row(
                "SELECT name, grade, textbook_id, COALESCE(schedule_json, '[]')
                 FROM classes WHERE id = ?1",
                params![class_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .map_err(|e| format!("Class not found ({class_id}): {e}"))?;

        let logs = load_class_logs(&conn, &class_id)?;
        let holidays = load_holiday_ranges(&conn)?;
        (name, grade, tb_id, sched, logs, holidays)
    };

    let units = load_textbook_curriculum(&app, &textbook_id)?;
    let flat = flatten_curriculum(&units);
    let summary = compute_lesson_states(&flat, &logs);
    let schedule_slots = parse_schedule_json(&schedule_json).unwrap_or_default();

    let today = Local::now().date_naive();
    let today_str = today.format("%Y-%m-%d").to_string();
    let logs_today = logs.iter().filter(|l| l.session_date == today_str).count();

    let upcoming_indices: Vec<usize> = flat
        .iter()
        .enumerate()
        .filter(|(idx, _)| {
            summary.statuses[*idx] != "completed" && summary.statuses[*idx] != "skipped"
        })
        .map(|(idx, _)| idx)
        .collect();

    let projected_list = compute_projected_slots(
        &schedule_slots,
        &holidays,
        today,
        logs_today,
        upcoming_indices.len(),
    );

    let mut projected_by_index: HashMap<usize, (String, String)> = HashMap::new();
    for (pos, lesson_idx) in upcoming_indices.into_iter().enumerate() {
        if let Some(slot) = projected_list.get(pos) {
            projected_by_index.insert(lesson_idx, slot.clone());
        }
    }

    let mut grouped: Vec<TreeUnitGroup> = Vec::new();
    for (idx, lesson) in flat.iter().enumerate() {
        let slot = projected_by_index.get(&idx);
        let item = TreeLessonItem {
            lesson: lesson.clone(),
            status: summary.statuses[idx].clone(),
            is_current: summary.current_index == Some(idx),
            projected_date: slot.map(|(d, _)| d.clone()),
            projected_time: slot.map(|(_, t)| t.clone()),
            logs: summary
                .logs_by_lesson
                .get(&lesson.lesson_id)
                .cloned()
                .unwrap_or_default(),
        };

        if let Some(last) = grouped.last_mut() {
            if last.unit == lesson.unit {
                last.lessons.push(item);
                continue;
            }
        }
        grouped.push(TreeUnitGroup {
            unit: lesson.unit,
            theme: lesson.theme.clone(),
            lessons: vec![item],
        });
    }

    let current_lesson_id = summary
        .current_index
        .map(|i| flat[i].lesson_id.clone());

    let textbook_title = title_map
        .get(&textbook_id)
        .cloned()
        .unwrap_or_else(|| textbook_id.clone());

    Ok(ClassCurriculumTree {
        class_id,
        class_name,
        grade,
        textbook_id,
        textbook_title,
        completed_count: summary.completed_count,
        skipped_count: summary.skipped_count,
        total_lessons: flat.len(),
        current_lesson_id,
        units: grouped,
        inserted_logs: summary.inserted_logs,
    })
}

#[tauri::command]
pub fn log_session(
    state: State<'_, DbState>,
    input: LogSessionInput,
) -> Result<SessionLogRecord, String> {
    let status = input.status.trim().to_string();
    match status.as_str() {
        "completed" | "overflow" | "skipped" | "inserted" => {}
        _ => return Err(format!("Invalid session log status: {status}")),
    }

    let lesson_id = input
        .lesson_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let custom_title = input
        .custom_title
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let notes = input
        .notes
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if status == "inserted" {
        if custom_title.is_none() {
            return Err("A title is required for an inserted custom session.".to_string());
        }
    } else if lesson_id.is_none() {
        return Err(format!("lesson_id is required for status '{status}'."));
    }

    let session_date = match input.session_date {
        Some(ref raw) if !raw.trim().is_empty() => {
            let parsed = NaiveDate::parse_from_str(raw.trim(), "%Y-%m-%d")
                .map_err(|_| format!("Invalid session_date '{raw}' (expected YYYY-MM-DD)"))?;
            parsed.format("%Y-%m-%d").to_string()
        }
        _ => Local::now().format("%Y-%m-%d").to_string(),
    };

    let id = Uuid::new_v4().to_string();
    let created_at = Local::now().to_rfc3339();

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute(
        "INSERT INTO session_logs (id, class_id, session_date, lesson_id, status, custom_title, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            id,
            input.class_id,
            session_date,
            lesson_id,
            status,
            custom_title,
            notes,
            created_at
        ],
    )
    .map_err(|e| format!("Failed to insert session log: {e}"))?;

    Ok(SessionLogRecord {
        id,
        class_id: input.class_id,
        session_date,
        lesson_id,
        status,
        custom_title,
        notes,
        created_at,
    })
}

#[tauri::command]
pub fn delete_session_log(state: State<'_, DbState>, log_id: String) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute("DELETE FROM session_logs WHERE id = ?1", params![log_id])
        .map_err(|e| format!("Failed to delete session log: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn jump_to_lesson(
    app: AppHandle,
    state: State<'_, DbState>,
    class_id: String,
    target_lesson_id: String,
) -> Result<(), String> {
    let textbook_id: String = {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT textbook_id FROM classes WHERE id = ?1",
            params![class_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Class not found ({class_id}): {e}"))?
    };

    let units = load_textbook_curriculum(&app, &textbook_id)?;
    let flat = flatten_curriculum(&units);

    let target_idx = flat
        .iter()
        .position(|l| l.lesson_id == target_lesson_id)
        .ok_or_else(|| format!("Lesson not found in textbook: {target_lesson_id}"))?;

    let today_str = Local::now().format("%Y-%m-%d").to_string();
    let now_rfc = Local::now().to_rfc3339();

    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let existing_logs = load_class_logs(&conn, &class_id)?;
    let summary = compute_lesson_states(&flat, &existing_logs);

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start jump transaction: {e}"))?;

    // Clear completion/skip logs on target lesson so it becomes active immediately.
    tx.execute(
        "DELETE FROM session_logs
         WHERE class_id = ?1 AND lesson_id = ?2 AND status IN ('completed', 'skipped')",
        params![class_id, target_lesson_id],
    )
    .map_err(|e| format!("Failed to reset target lesson status: {e}"))?;

    // Mark any prior unfinished lessons as skipped so pointer lands on target.
    for (idx, lesson) in flat.iter().enumerate().take(target_idx) {
        if summary.statuses[idx] != "completed" && summary.statuses[idx] != "skipped" {
            let log_id = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO session_logs (id, class_id, session_date, lesson_id, status, custom_title, notes, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'skipped', NULL, 'Skipped via Jump to Lesson', ?5)",
                params![log_id, class_id, today_str, lesson.lesson_id, now_rfc],
            )
            .map_err(|e| format!("Failed to skip prior lesson: {e}"))?;
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit jump transaction: {e}"))
}

pub fn reset_class_progression_in_conn(
    conn: &mut Connection,
    class_id: &str,
) -> Result<usize, String> {
    let trimmed = class_id.trim();
    if trimmed.is_empty() {
        return Err("class_id is required to reset progression.".to_string());
    }
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start reset progression transaction: {e}"))?;
    let deleted = tx
        .execute(
            "DELETE FROM session_logs WHERE class_id = ?1",
            params![trimmed],
        )
        .map_err(|e| format!("Failed to clear session logs: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit reset progression transaction: {e}"))?;
    Ok(deleted)
}

#[tauri::command]
pub fn reset_class_progression(
    state: State<'_, DbState>,
    class_id: String,
) -> Result<usize, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    reset_class_progression_in_conn(&mut conn, &class_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::curriculum::{CurriculumLesson, CurriculumWeek};

    fn sample_units() -> Vec<CurriculumUnit> {
        vec![CurriculumUnit {
            unit: 1,
            theme: "Unit 1: Sample".to_string(),
            weeks: vec![CurriculumWeek {
                week_number: 1,
                lessons: vec![
                    CurriculumLesson {
                        lesson_id: "opaque_alpha".to_string(),
                        title: "Intro".to_string(),
                        lesson_type: "Intro".to_string(),
                        sub_points: vec![],
                    },
                    CurriculumLesson {
                        lesson_id: "opaque_beta".to_string(),
                        title: "Vocab".to_string(),
                        lesson_type: "Vocabulary".to_string(),
                        sub_points: vec![],
                    },
                    CurriculumLesson {
                        lesson_id: "opaque_gamma".to_string(),
                        title: "Grammar".to_string(),
                        lesson_type: "Grammar".to_string(),
                        sub_points: vec![],
                    },
                ],
            }],
        }]
    }

    fn make_log(id: &str, lesson_id: Option<&str>, status: &str) -> SessionLogRecord {
        SessionLogRecord {
            id: id.to_string(),
            class_id: "c1".to_string(),
            session_date: "2026-12-28".to_string(),
            lesson_id: lesson_id.map(|s| s.to_string()),
            status: status.to_string(),
            custom_title: if status == "inserted" {
                Some("Quiz 1".to_string())
            } else {
                None
            },
            notes: None,
            created_at: "2026-12-28T08:00:00Z".to_string(),
        }
    }

    #[test]
    fn progression_handles_completed_skipped_overflow_and_inserted() {
        let flat = flatten_curriculum(&sample_units());
        assert_eq!(flat.len(), 3);
        assert_eq!(flat[0].lesson_id, "opaque_alpha");

        // Initially lesson 0 is active
        let s0 = compute_lesson_states(&flat, &[]);
        assert_eq!(s0.current_index, Some(0));
        assert!(!s0.is_carry_over);

        // Overflow keeps lesson 0 active and flags carry-over
        let logs_ov = vec![make_log("1", Some("opaque_alpha"), "overflow")];
        let s1 = compute_lesson_states(&flat, &logs_ov);
        assert_eq!(s1.current_index, Some(0));
        assert!(s1.is_carry_over);
        assert_eq!(s1.current_overflow_count, 1);

        // Inserted session does NOT advance pointer
        let logs_ins = vec![
            make_log("1", Some("opaque_alpha"), "overflow"),
            make_log("2", None, "inserted"),
        ];
        let s2 = compute_lesson_states(&flat, &logs_ins);
        assert_eq!(s2.current_index, Some(0));
        assert_eq!(s2.inserted_logs.len(), 1);

        // Completed + skipped advance pointer to lesson 2
        let logs_adv = vec![
            make_log("1", Some("opaque_alpha"), "completed"),
            make_log("2", Some("opaque_beta"), "skipped"),
        ];
        let s3 = compute_lesson_states(&flat, &logs_adv);
        assert_eq!(s3.current_index, Some(2));
        assert_eq!(s3.completed_count, 1);
        assert_eq!(s3.skipped_count, 1);
        assert!(!s3.is_carry_over);
    }

    #[test]
    fn schedule_projection_skips_holidays_and_respects_logged_today() {
        let schedule = vec![
            ScheduleSlot {
                day: "Mon".to_string(),
                start_time: "08:30".to_string(),
                end_time: None,
            },
            ScheduleSlot {
                day: "Wed".to_string(),
                start_time: "10:30".to_string(),
                end_time: None,
            },
        ];
        // Monday 2026-12-28; holiday covers Wed 2026-12-30 through Fri 2027-01-01
        let today = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap();
        let holidays = vec![(
            NaiveDate::from_ymd_opt(2026, 12, 30).unwrap(),
            NaiveDate::from_ymd_opt(2027, 1, 1).unwrap(),
        )];

        // No sessions logged today -> picks Mon Dec 28, then skips Wed Dec 30 holiday, then Mon Jan 4
        let p0 = compute_projected_slots(&schedule, &holidays, today, 0, 2);
        assert_eq!(
            p0,
            vec![
                ("2026-12-28".to_string(), "08:30".to_string()),
                ("2027-01-04".to_string(), "08:30".to_string()),
            ]
        );

        // 1 session already logged today -> advances immediately to Mon Jan 4
        let p1 = compute_projected_slots(&schedule, &holidays, today, 1, 1);
        assert_eq!(p1, vec![("2027-01-04".to_string(), "08:30".to_string())]);
    }

    #[test]
    fn reset_class_progression_clears_only_target_session_logs() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session_logs (id TEXT PRIMARY KEY, class_id TEXT, session_date TEXT, lesson_id TEXT, status TEXT, custom_title TEXT, notes TEXT, created_at TEXT);
             CREATE TABLE students (id TEXT PRIMARY KEY, class_id TEXT, full_name TEXT);
             CREATE TABLE student_session_events (id TEXT PRIMARY KEY, class_id TEXT, student_id TEXT, session_date TEXT, attendance TEXT);
             CREATE TABLE grade_columns (id TEXT PRIMARY KEY, class_id TEXT, semester INT, name TEXT);
             CREATE TABLE grades (student_id TEXT, column_id TEXT, score REAL, PRIMARY KEY(student_id, column_id));
             CREATE TABLE lesson_resources (id TEXT PRIMARY KEY, textbook_id TEXT, lesson_id TEXT, label TEXT, file_path TEXT, resource_type TEXT);",
        )
        .unwrap();

        conn.execute(
            "INSERT INTO session_logs VALUES ('l1', 'c1', '2026-12-01', 'u1_l1', 'completed', NULL, NULL, 't1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session_logs VALUES ('l2', 'c1', '2026-12-02', NULL, 'inserted', 'Quiz', NULL, 't2')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session_logs VALUES ('l3', 'c2', '2026-12-01', 'u1_l1', 'completed', NULL, NULL, 't1')",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO students VALUES ('s1', 'c1', 'Amina')", [])
            .unwrap();
        conn.execute(
            "INSERT INTO student_session_events VALUES ('e1', 'c1', 's1', '2026-12-01', 'present')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO grade_columns VALUES ('gc1', 'c1', 1, 'Quiz 1')",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO grades VALUES ('s1', 'gc1', 16.5)", [])
            .unwrap();
        conn.execute(
            "INSERT INTO lesson_resources VALUES ('r1', 'tb1', 'u1_l1', 'Slides', 'C:/slides.html', 'html')",
            [],
        )
        .unwrap();

        let deleted = reset_class_progression_in_conn(&mut conn, "c1").unwrap();
        assert_eq!(deleted, 2);

        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(
            count("SELECT COUNT(*) FROM session_logs WHERE class_id = 'c1'"),
            0
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM session_logs WHERE class_id = 'c2'"),
            1
        );
        assert_eq!(count("SELECT COUNT(*) FROM students"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM student_session_events"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM grade_columns"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM grades"), 1);
        assert_eq!(count("SELECT COUNT(*) FROM lesson_resources"), 1);
    }
}
