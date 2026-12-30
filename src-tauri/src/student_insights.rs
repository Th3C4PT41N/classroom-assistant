use chrono::{NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::State;

use crate::classes::StudentRecord;
use crate::db::DbState;
use crate::gradebook::GradeColumnRecord;
use crate::seating::StudentSessionEvent;

const KEY_S1_START: &str = "semester_1_start";
const KEY_S1_END: &str = "semester_1_end";
const KEY_S2_START: &str = "semester_2_start";
const KEY_S2_END: &str = "semester_2_end";
const KEY_EXTRA_RULES: &str = "extra_rules_json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SemesterDateRanges {
    #[serde(default)]
    pub semester_1_start: String,
    #[serde(default)]
    pub semester_1_end: String,
    #[serde(default)]
    pub semester_2_start: String,
    #[serde(default)]
    pub semester_2_end: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExtraRubricRules {
    #[serde(default = "default_absent_delta")]
    pub absent_delta: f64,
    #[serde(default = "default_late_delta")]
    pub late_delta: f64,
    #[serde(default = "default_green_delta")]
    pub green_delta: f64,
    #[serde(default = "default_yellow_delta")]
    pub yellow_delta: f64,
    #[serde(default = "default_red_delta")]
    pub red_delta: f64,
    #[serde(default = "default_black_delta")]
    pub black_delta: f64,
    #[serde(default = "default_participation_target")]
    pub participation_target: i32,
    #[serde(default = "default_rounding")]
    pub rounding: String,
    #[serde(default = "default_auto_sync")]
    pub auto_sync: bool,
    #[serde(default)]
    pub sync_incomplete: bool,
}

fn default_absent_delta() -> f64 {
    -0.5
}
fn default_late_delta() -> f64 {
    -0.25
}
fn default_green_delta() -> f64 {
    0.25
}
fn default_yellow_delta() -> f64 {
    -0.25
}
fn default_red_delta() -> f64 {
    -0.5
}
fn default_black_delta() -> f64 {
    -0.25
}
fn default_participation_target() -> i32 {
    10
}
fn default_rounding() -> String {
    "0.25".to_string()
}
fn default_auto_sync() -> bool {
    true
}

impl Default for ExtraRubricRules {
    fn default() -> Self {
        Self {
            absent_delta: default_absent_delta(),
            late_delta: default_late_delta(),
            green_delta: default_green_delta(),
            yellow_delta: default_yellow_delta(),
            red_delta: default_red_delta(),
            black_delta: default_black_delta(),
            participation_target: default_participation_target(),
            rounding: default_rounding(),
            auto_sync: default_auto_sync(),
            sync_incomplete: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct ExtraRubricSettings {
    pub semester_ranges: SemesterDateRanges,
    pub rules: ExtraRubricRules,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct StudentSessionStats {
    pub absent_count: i32,
    pub late_count: i32,
    pub present_count: i32,
    pub green_count: i32,
    pub yellow_count: i32,
    pub red_count: i32,
    pub black_count: i32,
    pub total_participation: i32,
    pub total_logged_sessions: i32,
}

#[derive(Debug, Clone, Default)]
struct ManualExtraScores {
    behavior_override: Option<f64>,
    participation_override: Option<f64>,
    homework_score: Option<f64>,
    notebook_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtraMatrixRow {
    pub student_id: String,
    pub full_name: String,
    pub roster_order: i32,
    pub stats: StudentSessionStats,
    pub behavior_suggested: f64,
    pub behavior_override: Option<f64>,
    pub behavior_final: f64,
    pub participation_suggested: f64,
    pub participation_override: Option<f64>,
    pub participation_final: f64,
    pub homework_score: Option<f64>,
    pub notebook_score: Option<f64>,
    pub total_20: f64,
    pub is_complete: bool,
    pub saved_gradebook_score: Option<f64>,
    pub sync_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClassExtraMatrixResponse {
    pub class_id: String,
    pub class_name: String,
    pub semester: i32,
    pub settings: ExtraRubricSettings,
    pub columns: Vec<GradeColumnRecord>,
    pub linked_column: Option<GradeColumnRecord>,
    pub rows: Vec<ExtraMatrixRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncExtraResult {
    pub synced_count: usize,
    pub skipped_incomplete: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudentGradeEntry {
    pub column_id: String,
    pub column_name: String,
    pub weight: f64,
    pub max_score: f64,
    pub system_role: Option<String>,
    pub score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudentProfileResponse {
    pub student: StudentRecord,
    pub class_name: String,
    pub grade: String,
    pub textbook_id: String,
    pub semester: i32,
    pub settings: ExtraRubricSettings,
    pub stats: StudentSessionStats,
    pub extra_row: ExtraMatrixRow,
    pub linked_column: Option<GradeColumnRecord>,
    pub grades: Vec<StudentGradeEntry>,
    pub weighted_average: Option<f64>,
    pub events: Vec<StudentSessionEvent>,
}

fn validate_semester(semester: i32) -> Result<(), String> {
    if semester != 1 && semester != 2 {
        return Err(format!("Invalid semester {semester} (expected 1 or 2)."));
    }
    Ok(())
}

fn validate_optional_date(raw: &str, label: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .map_err(|_| format!("{label} must use YYYY-MM-DD format."))?;
    Ok(trimmed.to_string())
}

fn validate_score_5(value: Option<f64>, label: &str) -> Result<Option<f64>, String> {
    match value {
        None => Ok(None),
        Some(v) => {
            if !v.is_finite() || !(0.0..=5.0).contains(&v) {
                return Err(format!("{label} must be between 0 and 5."));
            }
            Ok(Some((v * 100.0).round() / 100.0))
        }
    }
}

fn validate_settings(
    ranges: &SemesterDateRanges,
    rules: &ExtraRubricRules,
) -> Result<(SemesterDateRanges, ExtraRubricRules), String> {
    let s1_start = validate_optional_date(&ranges.semester_1_start, "Semester 1 start date")?;
    let s1_end = validate_optional_date(&ranges.semester_1_end, "Semester 1 end date")?;
    if !s1_start.is_empty() && !s1_end.is_empty() && s1_end < s1_start {
        return Err("Semester 1 end date cannot be before start date.".to_string());
    }

    let s2_start = validate_optional_date(&ranges.semester_2_start, "Semester 2 start date")?;
    let s2_end = validate_optional_date(&ranges.semester_2_end, "Semester 2 end date")?;
    if !s2_start.is_empty() && !s2_end.is_empty() && s2_end < s2_start {
        return Err("Semester 2 end date cannot be before start date.".to_string());
    }

    for (val, label) in [
        (rules.absent_delta, "Absent delta"),
        (rules.late_delta, "Late delta"),
        (rules.green_delta, "Green behavior delta"),
        (rules.yellow_delta, "Yellow behavior delta"),
        (rules.red_delta, "Red behavior delta"),
        (rules.black_delta, "Black behavior delta"),
    ] {
        if !val.is_finite() || !(-5.0..=5.0).contains(&val) {
            return Err(format!("{label} must be between -5 and +5."));
        }
    }

    if rules.participation_target < 1 {
        return Err("Participation target must be at least 1.".to_string());
    }

    let rounding = match rules.rounding.trim() {
        "exact" => "exact".to_string(),
        "0.25" => "0.25".to_string(),
        "0.5" => "0.5".to_string(),
        other => {
            return Err(format!(
                "Invalid rounding mode '{other}' (expected 'exact', '0.25', or '0.5')."
            ))
        }
    };

    Ok((
        SemesterDateRanges {
            semester_1_start: s1_start,
            semester_1_end: s1_end,
            semester_2_start: s2_start,
            semester_2_end: s2_end,
        },
        ExtraRubricRules {
            rounding,
            ..rules.clone()
        },
    ))
}

fn read_setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|e| format!("Failed to read setting '{key}': {e}"))
}

fn write_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("Failed to save setting '{key}': {e}"))?;
    Ok(())
}

pub fn get_extra_rubric_settings_in_conn(conn: &Connection) -> Result<ExtraRubricSettings, String> {
    let semester_ranges = SemesterDateRanges {
        semester_1_start: read_setting(conn, KEY_S1_START)?.unwrap_or_default(),
        semester_1_end: read_setting(conn, KEY_S1_END)?.unwrap_or_default(),
        semester_2_start: read_setting(conn, KEY_S2_START)?.unwrap_or_default(),
        semester_2_end: read_setting(conn, KEY_S2_END)?.unwrap_or_default(),
    };

    let rules = match read_setting(conn, KEY_EXTRA_RULES)? {
        Some(raw) if !raw.trim().is_empty() => {
            serde_json::from_str::<ExtraRubricRules>(&raw).unwrap_or_default()
        }
        _ => ExtraRubricRules::default(),
    };

    Ok(ExtraRubricSettings {
        semester_ranges,
        rules,
    })
}

pub fn save_extra_rubric_settings_in_conn(
    conn: &mut Connection,
    semester_ranges: SemesterDateRanges,
    rules: ExtraRubricRules,
) -> Result<ExtraRubricSettings, String> {
    let (clean_ranges, clean_rules) = validate_settings(&semester_ranges, &rules)?;
    let rules_json = serde_json::to_string(&clean_rules)
        .map_err(|e| format!("Failed to serialize rubric rules: {e}"))?;

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start settings transaction: {e}"))?;
    write_setting(&tx, KEY_S1_START, &clean_ranges.semester_1_start)?;
    write_setting(&tx, KEY_S1_END, &clean_ranges.semester_1_end)?;
    write_setting(&tx, KEY_S2_START, &clean_ranges.semester_2_start)?;
    write_setting(&tx, KEY_S2_END, &clean_ranges.semester_2_end)?;
    write_setting(&tx, KEY_EXTRA_RULES, &rules_json)?;
    tx.commit()
        .map_err(|e| format!("Failed to commit rubric settings: {e}"))?;

    Ok(ExtraRubricSettings {
        semester_ranges: clean_ranges,
        rules: clean_rules,
    })
}

fn semester_bounds(ranges: &SemesterDateRanges, semester: i32) -> (&str, &str) {
    if semester == 1 {
        (
            ranges.semester_1_start.trim(),
            ranges.semester_1_end.trim(),
        )
    } else {
        (
            ranges.semester_2_start.trim(),
            ranges.semester_2_end.trim(),
        )
    }
}

fn date_in_bounds(date: &str, start: &str, end: &str) -> bool {
    if !start.is_empty() && date < start {
        return false;
    }
    if !end.is_empty() && date > end {
        return false;
    }
    true
}

pub fn round_score(val: f64, rounding: &str) -> f64 {
    match rounding {
        "0.25" => (val * 4.0).round() / 4.0,
        "0.5" => (val * 2.0).round() / 2.0,
        _ => (val * 100.0).round() / 100.0,
    }
}

fn round_2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

fn scaled_score_for_column(total_20: f64, max_score: f64) -> f64 {
    if !max_score.is_finite() || max_score <= 0.0 {
        return 0.0;
    }
    round_2(((total_20 / 20.0) * max_score).clamp(0.0, max_score))
}

fn accumulate_event_into_stats(
    stats: &mut StudentSessionStats,
    attendance: &str,
    behavior_color: Option<&str>,
    participation_count: i32,
) {
    stats.total_logged_sessions += 1;
    match attendance {
        "absent" => stats.absent_count += 1,
        "late" => stats.late_count += 1,
        _ => stats.present_count += 1,
    }
    if let Some(color) = behavior_color {
        match color {
            "green" => stats.green_count += 1,
            "yellow" => stats.yellow_count += 1,
            "red" => stats.red_count += 1,
            "black" => stats.black_count += 1,
            _ => {}
        }
    }
    stats.total_participation += participation_count.max(0);
}

fn compute_student_stats_in_conn(
    conn: &Connection,
    class_id: &str,
    student_id: &str,
    date_start: &str,
    date_end: &str,
) -> Result<StudentSessionStats, String> {
    let mut stmt = conn
        .prepare(
            "SELECT session_date, COALESCE(attendance, 'present'), behavior_color, COALESCE(participation_count, 0)
             FROM student_session_events
             WHERE class_id = ?1 AND student_id = ?2",
        )
        .map_err(|e| format!("Failed to prepare session stats query: {e}"))?;

    let rows = stmt
        .query_map(params![class_id, student_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, i32>(3)?,
            ))
        })
        .map_err(|e| format!("Failed to query session stats: {e}"))?;

    let mut stats = StudentSessionStats::default();
    for r in rows {
        let (date, att, color, part) =
            r.map_err(|e| format!("Failed to read session stats row: {e}"))?;
        if date_in_bounds(&date, date_start, date_end) {
            accumulate_event_into_stats(&mut stats, &att, color.as_deref(), part);
        }
    }
    Ok(stats)
}

fn build_extra_row(
    student_id: String,
    full_name: String,
    roster_order: i32,
    stats: StudentSessionStats,
    manual: ManualExtraScores,
    rules: &ExtraRubricRules,
    linked_column: Option<&GradeColumnRecord>,
    saved_gradebook_score: Option<f64>,
) -> ExtraMatrixRow {
    let behavior_raw = 5.0
        + (stats.absent_count as f64) * rules.absent_delta
        + (stats.late_count as f64) * rules.late_delta
        + (stats.green_count as f64) * rules.green_delta
        + (stats.yellow_count as f64) * rules.yellow_delta
        + (stats.red_count as f64) * rules.red_delta
        + (stats.black_count as f64) * rules.black_delta;
    let behavior_suggested = round_2(behavior_raw.clamp(0.0, 5.0));

    let target = (rules.participation_target.max(1)) as f64;
    let participation_suggested = round_2(
        (((stats.total_participation as f64) / target) * 5.0).clamp(0.0, 5.0),
    );

    let behavior_final = manual.behavior_override.unwrap_or(behavior_suggested);
    let participation_final = manual
        .participation_override
        .unwrap_or(participation_suggested);

    let is_complete = manual.homework_score.is_some() && manual.notebook_score.is_some();
    let raw_total = behavior_final
        + participation_final
        + manual.homework_score.unwrap_or(0.0)
        + manual.notebook_score.unwrap_or(0.0);
    let total_20 = round_score(raw_total, &rules.rounding).clamp(0.0, 20.0);

    let sync_status = match linked_column {
        None => "unlinked".to_string(),
        Some(col) => {
            let expected = scaled_score_for_column(total_20, col.max_score);
            if let Some(saved) = saved_gradebook_score {
                if (saved - expected).abs() <= 0.005 {
                    "synced".to_string()
                } else if !is_complete {
                    "draft".to_string()
                } else {
                    "out_of_sync".to_string()
                }
            } else if !is_complete {
                "draft".to_string()
            } else {
                "out_of_sync".to_string()
            }
        }
    };

    ExtraMatrixRow {
        student_id,
        full_name,
        roster_order,
        stats,
        behavior_suggested,
        behavior_override: manual.behavior_override,
        behavior_final,
        participation_suggested,
        participation_override: manual.participation_override,
        participation_final,
        homework_score: manual.homework_score,
        notebook_score: manual.notebook_score,
        total_20,
        is_complete,
        saved_gradebook_score,
        sync_status,
    }
}

fn load_columns_in_conn(
    conn: &Connection,
    class_id: &str,
    semester: i32,
) -> Result<Vec<GradeColumnRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, class_id, semester, name,
                    COALESCE(weight, 25.0), COALESCE(max_score, 20.0), COALESCE(sort_order, 0),
                    system_role
             FROM grade_columns
             WHERE class_id = ?1 AND semester = ?2
             ORDER BY sort_order ASC, name COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("Failed to prepare grade columns query: {e}"))?;
    let cols = stmt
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
        .map_err(|e| format!("Failed to collect grade columns: {e}"))?;
    Ok(cols)
}

fn find_linked_column_in_conn(
    conn: &Connection,
    class_id: &str,
    semester: i32,
) -> Result<Option<GradeColumnRecord>, String> {
    let cols = load_columns_in_conn(conn, class_id, semester)?;
    Ok(cols
        .into_iter()
        .find(|c| c.system_role.as_deref() == Some("extra")))
}

fn load_manual_extra_in_conn(
    conn: &Connection,
    student_id: &str,
    semester: i32,
) -> Result<ManualExtraScores, String> {
    let row = conn
        .query_row(
            "SELECT behavior_override, participation_override, homework_score, notebook_score
             FROM student_extra_scores
             WHERE student_id = ?1 AND semester = ?2",
            params![student_id, semester],
            |r| {
                Ok(ManualExtraScores {
                    behavior_override: r.get(0)?,
                    participation_override: r.get(1)?,
                    homework_score: r.get(2)?,
                    notebook_score: r.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed to load student extra scores: {e}"))?;
    Ok(row.unwrap_or_default())
}

fn load_saved_grade_in_conn(
    conn: &Connection,
    student_id: &str,
    column_id: &str,
) -> Result<Option<f64>, String> {
    conn.query_row(
        "SELECT score FROM grades WHERE student_id = ?1 AND column_id = ?2",
        params![student_id, column_id],
        |r| r.get::<_, Option<f64>>(0),
    )
    .optional()
    .map(|opt| opt.flatten())
    .map_err(|e| format!("Failed to read gradebook cell: {e}"))
}

fn upsert_scaled_grade_in_conn(
    conn: &Connection,
    student_id: &str,
    col: &GradeColumnRecord,
    total_20: f64,
) -> Result<f64, String> {
    let scaled = scaled_score_for_column(total_20, col.max_score);
    conn.execute(
        "INSERT INTO grades (student_id, column_id, score)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(student_id, column_id) DO UPDATE SET score = excluded.score",
        params![student_id, col.id, scaled],
    )
    .map_err(|e| format!("Failed to sync extra score into gradebook: {e}"))?;
    Ok(scaled)
}

pub fn get_class_extra_matrix_in_conn(
    conn: &Connection,
    class_id: &str,
    semester: i32,
) -> Result<ClassExtraMatrixResponse, String> {
    validate_semester(semester)?;

    let class_name: String = conn
        .query_row(
            "SELECT name FROM classes WHERE id = ?1",
            params![class_id],
            |row| row.get(0),
        )
        .map_err(|e| format!("Class not found ({class_id}): {e}"))?;

    let settings = get_extra_rubric_settings_in_conn(conn)?;
    let (date_start, date_end) = semester_bounds(&settings.semester_ranges, semester);

    let columns = load_columns_in_conn(conn, class_id, semester)?;
    let linked_column = columns
        .iter()
        .find(|c| c.system_role.as_deref() == Some("extra"))
        .cloned();

    // Load students sorted by roster_order ASC, name ASC
    let students: Vec<(String, String, i32)> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, full_name, COALESCE(roster_order, 0)
                 FROM students
                 WHERE class_id = ?1
                 ORDER BY roster_order ASC, LOWER(full_name) ASC, rowid ASC",
            )
            .map_err(|e| format!("Failed to prepare students query: {e}"))?;
        let rows = stmt
            .query_map(params![class_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(|e| format!("Failed to query students: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect students: {e}"))?;
        rows
    };

    // Load session events for the class and filter in Rust for clean optional bounds
    let mut stats_map: HashMap<String, StudentSessionStats> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT student_id, session_date, COALESCE(attendance, 'present'),
                        behavior_color, COALESCE(participation_count, 0)
                 FROM student_session_events
                 WHERE class_id = ?1",
            )
            .map_err(|e| format!("Failed to prepare session events query: {e}"))?;
        let ev_rows = stmt
            .query_map(params![class_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i32>(4)?,
                ))
            })
            .map_err(|e| format!("Failed to query session events: {e}"))?;
        for r in ev_rows {
            let (sid, date, att, color, part) =
                r.map_err(|e| format!("Failed to read session event row: {e}"))?;
            if date_in_bounds(&date, date_start, date_end) {
                let entry = stats_map.entry(sid).or_default();
                accumulate_event_into_stats(entry, &att, color.as_deref(), part);
            }
        }
    }

    // Load manual extra scores for semester
    let mut manual_map: HashMap<String, ManualExtraScores> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT e.student_id, e.behavior_override, e.participation_override,
                        e.homework_score, e.notebook_score
                 FROM student_extra_scores e
                 INNER JOIN students s ON s.id = e.student_id
                 WHERE s.class_id = ?1 AND e.semester = ?2",
            )
            .map_err(|e| format!("Failed to prepare extra scores query: {e}"))?;
        let m_rows = stmt
            .query_map(params![class_id, semester], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    ManualExtraScores {
                        behavior_override: row.get(1)?,
                        participation_override: row.get(2)?,
                        homework_score: row.get(3)?,
                        notebook_score: row.get(4)?,
                    },
                ))
            })
            .map_err(|e| format!("Failed to query extra scores: {e}"))?;
        for r in m_rows {
            let (sid, m) = r.map_err(|e| format!("Failed to read extra score row: {e}"))?;
            manual_map.insert(sid, m);
        }
    }

    // Load saved grades for linked column
    let mut saved_map: HashMap<String, f64> = HashMap::new();
    if let Some(ref col) = linked_column {
        let mut stmt = conn
            .prepare(
                "SELECT student_id, score FROM grades WHERE column_id = ?1 AND score IS NOT NULL",
            )
            .map_err(|e| format!("Failed to prepare linked column grades query: {e}"))?;
        let g_rows = stmt
            .query_map(params![col.id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
            })
            .map_err(|e| format!("Failed to query linked column grades: {e}"))?;
        for r in g_rows {
            let (sid, sc) = r.map_err(|e| format!("Failed to read linked grade row: {e}"))?;
            saved_map.insert(sid, sc);
        }
    }

    let rows = students
        .into_iter()
        .map(|(sid, full_name, roster_order)| {
            let stats = stats_map.remove(&sid).unwrap_or_default();
            let manual = manual_map.remove(&sid).unwrap_or_default();
            let saved = saved_map.get(&sid).copied();
            build_extra_row(
                sid,
                full_name,
                roster_order,
                stats,
                manual,
                &settings.rules,
                linked_column.as_ref(),
                saved,
            )
        })
        .collect();

    Ok(ClassExtraMatrixResponse {
        class_id: class_id.to_string(),
        class_name,
        semester,
        settings,
        columns,
        linked_column,
        rows,
    })
}

pub fn upsert_student_extra_scores_in_conn(
    conn: &mut Connection,
    student_id: &str,
    semester: i32,
    behavior_override: Option<f64>,
    participation_override: Option<f64>,
    homework_score: Option<f64>,
    notebook_score: Option<f64>,
) -> Result<ExtraMatrixRow, String> {
    validate_semester(semester)?;
    let beh_ov = validate_score_5(behavior_override, "Behavior override")?;
    let part_ov = validate_score_5(participation_override, "Participation override")?;
    let hw = validate_score_5(homework_score, "Homework score")?;
    let nb = validate_score_5(notebook_score, "Notebook score")?;

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    let (class_id, full_name, roster_order): (String, String, i32) = tx
        .query_row(
            "SELECT class_id, full_name, COALESCE(roster_order, 0) FROM students WHERE id = ?1",
            params![student_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| format!("Student not found ({student_id}): {e}"))?;

    let updated_at = Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO student_extra_scores
            (student_id, semester, behavior_override, participation_override, homework_score, notebook_score, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(student_id, semester) DO UPDATE SET
            behavior_override = excluded.behavior_override,
            participation_override = excluded.participation_override,
            homework_score = excluded.homework_score,
            notebook_score = excluded.notebook_score,
            updated_at = excluded.updated_at",
        params![student_id, semester, beh_ov, part_ov, hw, nb, updated_at],
    )
    .map_err(|e| format!("Failed to save student extra scores: {e}"))?;

    let settings = get_extra_rubric_settings_in_conn(&tx)?;
    let (date_start, date_end) = semester_bounds(&settings.semester_ranges, semester);
    let stats = compute_student_stats_in_conn(&tx, &class_id, student_id, date_start, date_end)?;
    let linked_column = find_linked_column_in_conn(&tx, &class_id, semester)?;
    let manual = ManualExtraScores {
        behavior_override: beh_ov,
        participation_override: part_ov,
        homework_score: hw,
        notebook_score: nb,
    };

    let mut saved_grade = match linked_column.as_ref() {
        Some(col) => load_saved_grade_in_conn(&tx, student_id, &col.id)?,
        None => None,
    };

    let provisional = build_extra_row(
        student_id.to_string(),
        full_name.clone(),
        roster_order,
        stats.clone(),
        manual.clone(),
        &settings.rules,
        linked_column.as_ref(),
        saved_grade,
    );

    if settings.rules.auto_sync && (provisional.is_complete || settings.rules.sync_incomplete) {
        if let Some(ref col) = linked_column {
            let scaled = upsert_scaled_grade_in_conn(&tx, student_id, col, provisional.total_20)?;
            saved_grade = Some(scaled);
        }
    }

    let final_row = build_extra_row(
        student_id.to_string(),
        full_name,
        roster_order,
        stats,
        manual,
        &settings.rules,
        linked_column.as_ref(),
        saved_grade,
    );

    tx.commit()
        .map_err(|e| format!("Failed to commit extra scores: {e}"))?;

    Ok(final_row)
}

pub fn sync_extra_to_gradebook_in_conn(
    conn: &mut Connection,
    class_id: &str,
    semester: i32,
    include_incomplete: bool,
) -> Result<SyncExtraResult, String> {
    let matrix = get_class_extra_matrix_in_conn(conn, class_id, semester)?;
    let linked_col = matrix.linked_column.ok_or_else(|| {
        "No Gradebook column is linked for Participation / Extra in this semester.".to_string()
    })?;

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start sync transaction: {e}"))?;

    let mut synced_count = 0_usize;
    let mut skipped_incomplete = 0_usize;

    for row in &matrix.rows {
        if row.is_complete || include_incomplete {
            upsert_scaled_grade_in_conn(&tx, &row.student_id, &linked_col, row.total_20)?;
            synced_count += 1;
        } else {
            skipped_incomplete += 1;
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit extra rubric sync: {e}"))?;

    Ok(SyncExtraResult {
        synced_count,
        skipped_incomplete,
    })
}

pub fn link_extra_grade_column_in_conn(
    conn: &mut Connection,
    class_id: &str,
    semester: i32,
    column_id: &str,
) -> Result<(), String> {
    validate_semester(semester)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start link transaction: {e}"))?;

    let exists: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM grade_columns WHERE id = ?1 AND class_id = ?2 AND semester = ?3",
            params![column_id, class_id, semester],
            |r| r.get(0),
        )
        .map_err(|e| format!("Failed to verify grade column: {e}"))?;
    if exists == 0 {
        return Err("Selected column does not belong to this class and semester.".to_string());
    }

    tx.execute(
        "UPDATE grade_columns SET system_role = NULL
         WHERE class_id = ?1 AND semester = ?2 AND system_role = 'extra'",
        params![class_id, semester],
    )
    .map_err(|e| format!("Failed to clear previous linked column: {e}"))?;

    tx.execute(
        "UPDATE grade_columns SET system_role = 'extra' WHERE id = ?1",
        params![column_id],
    )
    .map_err(|e| format!("Failed to link grade column: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit column link: {e}"))
}

pub fn try_auto_sync_student_for_date_in_conn(
    conn: &Connection,
    class_id: &str,
    student_id: &str,
    session_date: &str,
) -> Result<(), String> {
    let settings = get_extra_rubric_settings_in_conn(conn)?;
    if !settings.rules.auto_sync {
        return Ok(());
    }

    for semester in [1_i32, 2_i32] {
        let (date_start, date_end) = semester_bounds(&settings.semester_ranges, semester);
        if !date_in_bounds(session_date, date_start, date_end) {
            continue;
        }
        let Some(linked_col) = find_linked_column_in_conn(conn, class_id, semester)? else {
            continue;
        };
        let manual = load_manual_extra_in_conn(conn, student_id, semester)?;
        let stats =
            compute_student_stats_in_conn(conn, class_id, student_id, date_start, date_end)?;
        let row = build_extra_row(
            student_id.to_string(),
            String::new(),
            0,
            stats,
            manual,
            &settings.rules,
            Some(&linked_col),
            None,
        );
        if row.is_complete || settings.rules.sync_incomplete {
            upsert_scaled_grade_in_conn(conn, student_id, &linked_col, row.total_20)?;
        }
    }

    Ok(())
}

pub fn get_student_profile_in_conn(
    conn: &Connection,
    student_id: &str,
    semester: i32,
) -> Result<StudentProfileResponse, String> {
    validate_semester(semester)?;

    let student = conn
        .query_row(
            "SELECT id, class_id, full_name, seat_row, seat_col, seat_side,
                    COALESCE(task_flag, 0), task_note, COALESCE(roster_order, 0), massar_code
             FROM students
             WHERE id = ?1",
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
        .map_err(|e| format!("Student not found ({student_id}): {e}"))?;

    let (class_name, grade, textbook_id): (String, String, String) = conn
        .query_row(
            "SELECT name, grade, textbook_id FROM classes WHERE id = ?1",
            params![student.class_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| format!("Class not found ({}): {e}", student.class_id))?;

    let settings = get_extra_rubric_settings_in_conn(conn)?;
    let (date_start, date_end) = semester_bounds(&settings.semester_ranges, semester);
    let stats =
        compute_student_stats_in_conn(conn, &student.class_id, &student.id, date_start, date_end)?;

    let columns = load_columns_in_conn(conn, &student.class_id, semester)?;
    let linked_column = columns
        .iter()
        .find(|c| c.system_role.as_deref() == Some("extra"))
        .cloned();

    let mut grade_map: HashMap<String, f64> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT column_id, score FROM grades WHERE student_id = ?1 AND score IS NOT NULL")
            .map_err(|e| format!("Failed to prepare student grades query: {e}"))?;
        let rows = stmt
            .query_map(params![student.id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?))
            })
            .map_err(|e| format!("Failed to query student grades: {e}"))?;
        for r in rows {
            let (cid, sc) = r.map_err(|e| format!("Failed to read grade row: {e}"))?;
            grade_map.insert(cid, sc);
        }
    }

    let mut w_num = 0.0_f64;
    let mut w_den = 0.0_f64;
    let grades: Vec<StudentGradeEntry> = columns
        .into_iter()
        .map(|col| {
            let score = grade_map.get(&col.id).copied();
            if let Some(sc) = score {
                if col.max_score > 0.0 && col.weight > 0.0 {
                    w_num += (sc / col.max_score) * 20.0 * col.weight;
                    w_den += col.weight;
                }
            }
            StudentGradeEntry {
                column_id: col.id,
                column_name: col.name,
                weight: col.weight,
                max_score: col.max_score,
                system_role: col.system_role,
                score,
            }
        })
        .collect();
    let weighted_average = if w_den > 0.0 {
        Some(round_2(w_num / w_den))
    } else {
        None
    };

    let manual = load_manual_extra_in_conn(conn, &student.id, semester)?;
    let saved_linked = linked_column
        .as_ref()
        .and_then(|c| grade_map.get(&c.id).copied());
    let extra_row = build_extra_row(
        student.id.clone(),
        student.full_name.clone(),
        student.roster_order,
        stats.clone(),
        manual,
        &settings.rules,
        linked_column.as_ref(),
        saved_linked,
    );

    let events: Vec<StudentSessionEvent> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, class_id, student_id, session_date,
                        COALESCE(attendance, 'present'), behavior_color,
                        COALESCE(participation_count, 0), note
                 FROM student_session_events
                 WHERE student_id = ?1
                 ORDER BY session_date DESC, rowid DESC",
            )
            .map_err(|e| format!("Failed to prepare student history query: {e}"))?;
        let rows = stmt
            .query_map(params![student.id], |row| {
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
            .map_err(|e| format!("Failed to query student history: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect student history: {e}"))?;
        rows
    };

    Ok(StudentProfileResponse {
        student,
        class_name,
        grade,
        textbook_id,
        semester,
        settings,
        stats,
        extra_row,
        linked_column,
        grades,
        weighted_average,
        events,
    })
}

pub fn delete_student_session_event_in_conn(
    conn: &mut Connection,
    event_id: &str,
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start delete event transaction: {e}"))?;

    let info: Option<(String, String, String)> = tx
        .query_row(
            "SELECT class_id, student_id, session_date FROM student_session_events WHERE id = ?1",
            params![event_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("Failed to look up session event: {e}"))?;

    let Some((class_id, student_id, session_date)) = info else {
        return Err(format!("Session event not found: {event_id}"));
    };

    tx.execute(
        "DELETE FROM student_session_events WHERE id = ?1",
        params![event_id],
    )
    .map_err(|e| format!("Failed to delete session event: {e}"))?;

    let _ = try_auto_sync_student_for_date_in_conn(&tx, &class_id, &student_id, &session_date);

    tx.commit()
        .map_err(|e| format!("Failed to commit event deletion: {e}"))
}

fn csv_escape(field: &str) -> String {
    if field.contains(',') || field.contains('"') || field.contains('\n') || field.contains('\r') {
        format!("\"{}\"", field.replace('"', "\"\""))
    } else {
        field.to_string()
    }
}

fn fmt_opt_score(score: Option<f64>) -> String {
    match score {
        Some(v) => format!("{:.2}", v),
        None => String::new(),
    }
}

pub fn build_extra_matrix_csv(data: &ClassExtraMatrixResponse) -> String {
    let mut out = String::from("\u{FEFF}");
    let header = [
        "#",
        "Student Name",
        "Absent",
        "Late",
        "Green",
        "Yellow",
        "Red",
        "Black",
        "Participation (+1)",
        "Behavior (/5)",
        "Homework (/5)",
        "Participation (/5)",
        "Notebook (/5)",
        "Total (/20)",
        "Sync Status",
    ];
    out.push_str(&header.join(","));
    out.push('\n');

    for row in &data.rows {
        let fields = [
            row.roster_order.to_string(),
            csv_escape(&row.full_name),
            row.stats.absent_count.to_string(),
            row.stats.late_count.to_string(),
            row.stats.green_count.to_string(),
            row.stats.yellow_count.to_string(),
            row.stats.red_count.to_string(),
            row.stats.black_count.to_string(),
            row.stats.total_participation.to_string(),
            format!("{:.2}", row.behavior_final),
            fmt_opt_score(row.homework_score),
            format!("{:.2}", row.participation_final),
            fmt_opt_score(row.notebook_score),
            format!("{:.2}", row.total_20),
            csv_escape(&row.sync_status),
        ];
        out.push_str(&fields.join(","));
        out.push('\n');
    }

    out
}

// --- Tauri Commands ---

#[tauri::command]
pub fn get_extra_rubric_settings(
    state: State<'_, DbState>,
) -> Result<ExtraRubricSettings, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    get_extra_rubric_settings_in_conn(&conn)
}

#[tauri::command]
pub fn save_extra_rubric_settings(
    state: State<'_, DbState>,
    semester_ranges: SemesterDateRanges,
    rules: ExtraRubricRules,
) -> Result<ExtraRubricSettings, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    save_extra_rubric_settings_in_conn(&mut conn, semester_ranges, rules)
}

#[tauri::command]
pub fn get_class_extra_matrix(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
) -> Result<ClassExtraMatrixResponse, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    get_class_extra_matrix_in_conn(&conn, &class_id, semester)
}

#[tauri::command]
pub fn upsert_student_extra_scores(
    state: State<'_, DbState>,
    student_id: String,
    semester: i32,
    behavior_override: Option<f64>,
    participation_override: Option<f64>,
    homework_score: Option<f64>,
    notebook_score: Option<f64>,
) -> Result<ExtraMatrixRow, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    upsert_student_extra_scores_in_conn(
        &mut conn,
        &student_id,
        semester,
        behavior_override,
        participation_override,
        homework_score,
        notebook_score,
    )
}

#[tauri::command]
pub fn sync_extra_to_gradebook(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    include_incomplete: bool,
) -> Result<SyncExtraResult, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    sync_extra_to_gradebook_in_conn(&mut conn, &class_id, semester, include_incomplete)
}

#[tauri::command]
pub fn link_extra_grade_column(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    column_id: String,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    link_extra_grade_column_in_conn(&mut conn, &class_id, semester, &column_id)
}

#[tauri::command]
pub fn get_student_profile(
    state: State<'_, DbState>,
    student_id: String,
    semester: i32,
) -> Result<StudentProfileResponse, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    get_student_profile_in_conn(&conn, &student_id, semester)
}

#[tauri::command]
pub fn delete_student_session_event(
    state: State<'_, DbState>,
    event_id: String,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    delete_student_session_event_in_conn(&mut conn, &event_id)
}

#[tauri::command]
pub fn export_extra_matrix_csv(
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
        get_class_extra_matrix_in_conn(&conn, &class_id, semester)?
    };
    let csv = build_extra_matrix_csv(&data);
    std::fs::write(&destination_path, csv.as_bytes())
        .map_err(|e| format!("Failed to write Extra rubric CSV file: {e}"))?;
    Ok(data.rows.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classes::{bulk_add_students_in_conn, create_class_in_conn, CreateClassInput};
    use crate::db::run_migrations;
    use crate::gradebook::get_gradebook_in_conn;
    use crate::seating::upsert_student_session_event_in_conn;

    fn setup_fixture() -> (Connection, String, Vec<String>) {
        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        let cls = create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "1BAC-SE1".into(),
                grade: "1st_bac".into(),
                textbook_id: "ticket_1".into(),
                schedule_json: "[]".into(),
                desk_rows: None,
                desk_cols: None,
            },
        )
        .unwrap();
        let students = bulk_add_students_in_conn(
            &mut conn,
            &cls.id,
            vec!["أمينة الإدريسي".into(), "Karim, Jr.".into()],
        )
        .unwrap();
        let sids = students.into_iter().map(|s| s.id).collect();
        (conn, cls.id, sids)
    }

    #[test]
    fn formulas_clamping_and_rounding_modes() {
        let stats = StudentSessionStats {
            absent_count: 2,
            late_count: 1,
            present_count: 5,
            green_count: 1,
            yellow_count: 1,
            red_count: 0,
            black_count: 1,
            total_participation: 7,
            total_logged_sessions: 8,
        };
        let mut rules = ExtraRubricRules::default();
        // behavior: 5.0 - 1.0 - 0.25 + 0.25 - 0.25 - 0.25 = 3.50
        // part: (7 / 10) * 5 = 3.50
        let manual = ManualExtraScores {
            behavior_override: None,
            participation_override: None,
            homework_score: Some(4.1),
            notebook_score: Some(4.2),
        };
        // raw_total = 3.5 + 3.5 + 4.1 + 4.2 = 15.30
        rules.rounding = "exact".into();
        let r_exact = build_extra_row("s1".into(), "A".into(), 1, stats.clone(), manual.clone(), &rules, None, None);
        assert_eq!(r_exact.behavior_suggested, 3.5);
        assert_eq!(r_exact.participation_suggested, 3.5);
        assert_eq!(r_exact.total_20, 15.3);

        rules.rounding = "0.25".into();
        let r_q = build_extra_row("s1".into(), "A".into(), 1, stats.clone(), manual.clone(), &rules, None, None);
        assert_eq!(r_q.total_20, 15.25);

        rules.rounding = "0.5".into();
        let r_h = build_extra_row("s1".into(), "A".into(), 1, stats.clone(), manual.clone(), &rules, None, None);
        assert_eq!(r_h.total_20, 15.5);

        // Clamping lower and upper bounds
        let extreme = StudentSessionStats {
            absent_count: 20,
            total_participation: 50,
            ..Default::default()
        };
        let r_ext = build_extra_row("s1".into(), "A".into(), 1, extreme, ManualExtraScores::default(), &rules, None, None);
        assert_eq!(r_ext.behavior_suggested, 0.0);
        assert_eq!(r_ext.participation_suggested, 5.0);
        assert!(!r_ext.is_complete);
    }

    #[test]
    fn semester_filter_and_auto_sync_gating_work() {
        let (mut conn, class_id, sids) = setup_fixture();
        let s1 = &sids[0];

        // Configure S1 date range
        save_extra_rubric_settings_in_conn(
            &mut conn,
            SemesterDateRanges {
                semester_1_start: "2026-09-01".into(),
                semester_1_end: "2027-01-31".into(),
                semester_2_start: "2027-02-01".into(),
                semester_2_end: "2027-06-30".into(),
            },
            ExtraRubricRules {
                auto_sync: true,
                sync_incomplete: false,
                ..Default::default()
            },
        )
        .unwrap();

        // One event inside S1, one inside S2
        upsert_student_session_event_in_conn(
            &conn, &class_id, s1, "2026-10-10", "absent", Some("red".into()), 4, Some("Forgot book".into()),
        )
        .unwrap();
        upsert_student_session_event_in_conn(
            &conn, &class_id, s1, "2027-03-05", "late", Some("yellow".into()), 6, None,
        )
        .unwrap();

        let gb = get_gradebook_in_conn(&conn, &class_id, 1).unwrap();
        let extra_col = gb
            .columns
            .iter()
            .find(|c| c.system_role.as_deref() == Some("extra"))
            .expect("extra column seeded")
            .clone();

        // Incomplete row must NOT sync when sync_incomplete == false
        assert!(load_saved_grade_in_conn(&conn, s1, &extra_col.id).unwrap().is_none());

        // Set homework + notebook -> is_complete = true -> auto-syncs!
        // S1 stats: 1 absent (-0.5) + 1 red (-0.5) -> behavior 4.0; 4/10 part -> 2.0
        // hw 4.0 + nb 4.0 = 14.0
        let updated = upsert_student_extra_scores_in_conn(
            &mut conn, s1, 1, None, None, Some(4.0), Some(4.0),
        )
        .unwrap();
        assert!(updated.is_complete);
        assert_eq!(updated.total_20, 14.0);
        assert_eq!(updated.sync_status, "synced");
        assert_eq!(load_saved_grade_in_conn(&conn, s1, &extra_col.id).unwrap(), Some(14.0));

        // Now log another participation event inside S1 -> seating hook auto-syncs Gradebook!
        upsert_student_session_event_in_conn(
            &conn, &class_id, s1, "2026-10-15", "present", Some("green".into()), 6, None,
        )
        .unwrap();
        // S1 stats now: 1 absent (-0.5) + 1 red (-0.5) + 1 green (+0.25) -> 4.25
        // part: 10/10 -> 5.0; hw 4.0 + nb 4.0 -> 17.25
        assert_eq!(load_saved_grade_in_conn(&conn, s1, &extra_col.id).unwrap(), Some(17.25));

        // Delete the 2026-10-15 event -> reverts Gradebook cell to 14.0 automatically!
        let profile = get_student_profile_in_conn(&conn, s1, 1).unwrap();
        assert_eq!(profile.events.len(), 3); // all time returned
        let ev_to_delete = profile
            .events
            .iter()
            .find(|e| e.session_date == "2026-10-15")
            .unwrap()
            .id
            .clone();
        delete_student_session_event_in_conn(&mut conn, &ev_to_delete).unwrap();
        assert_eq!(load_saved_grade_in_conn(&conn, s1, &extra_col.id).unwrap(), Some(14.0));
    }

    #[test]
    fn column_scaling_relinking_batch_sync_and_csv_bom() {
        let (mut conn, class_id, sids) = setup_fixture();
        let gb = get_gradebook_in_conn(&conn, &class_id, 1).unwrap();
        let first_col_id = gb.columns[0].id.clone();

        // Change Quiz 1 max_score to 10 and link it as the extra column
        conn.execute(
            "UPDATE grade_columns SET max_score = 10.0 WHERE id = ?1",
            params![first_col_id],
        )
        .unwrap();
        link_extra_grade_column_in_conn(&mut conn, &class_id, 1, &first_col_id).unwrap();

        let gb_after = get_gradebook_in_conn(&conn, &class_id, 1).unwrap();
        let linked_count = gb_after
            .columns
            .iter()
            .filter(|c| c.system_role.as_deref() == Some("extra"))
            .count();
        assert_eq!(linked_count, 1);

        // Give s1 complete scores (5 beh + 0 part + 5 hw + 5 nb = 15/20 -> 7.5/10)
        upsert_student_extra_scores_in_conn(&mut conn, &sids[0], 1, None, None, Some(5.0), Some(5.0))
            .unwrap();
        assert_eq!(load_saved_grade_in_conn(&conn, &sids[0], &first_col_id).unwrap(), Some(7.5));

        // Batch sync with include_incomplete=false skips s2
        let res = sync_extra_to_gradebook_in_conn(&mut conn, &class_id, 1, false).unwrap();
        assert_eq!(res.synced_count, 1);
        assert_eq!(res.skipped_incomplete, 1);

        // CSV includes BOM and properly escapes commas + Arabic names
        let matrix = get_class_extra_matrix_in_conn(&conn, &class_id, 1).unwrap();
        let csv = build_extra_matrix_csv(&matrix);
        assert!(csv.starts_with("\u{FEFF}#,Student Name,"));
        assert!(csv.contains("1,أمينة الإدريسي"));
        assert!(csv.contains("2,\"Karim, Jr.\""));
        assert!(csv.contains("15.00"));
    }
}
