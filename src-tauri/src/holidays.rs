use chrono::NaiveDate;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::db::DbState;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HolidayRecord {
    pub id: String,
    pub date_start: String,
    pub date_end: String,
    pub label: String,
}

fn validate_and_normalize_dates(
    date_start: &str,
    date_end: &str,
) -> Result<(String, String), String> {
    let start_str = date_start.trim();
    let start = NaiveDate::parse_from_str(start_str, "%Y-%m-%d")
        .map_err(|_| format!("Invalid start date '{start_str}' (expected YYYY-MM-DD)"))?;

    let end_str = if date_end.trim().is_empty() {
        start_str
    } else {
        date_end.trim()
    };
    let end = NaiveDate::parse_from_str(end_str, "%Y-%m-%d")
        .map_err(|_| format!("Invalid end date '{end_str}' (expected YYYY-MM-DD)"))?;

    if end < start {
        return Err("End date cannot be earlier than start date.".to_string());
    }

    Ok((
        start.format("%Y-%m-%d").to_string(),
        end.format("%Y-%m-%d").to_string(),
    ))
}

pub fn load_holiday_ranges(conn: &Connection) -> Result<Vec<(NaiveDate, NaiveDate)>, String> {
    let mut stmt = conn
        .prepare("SELECT date_start, date_end FROM holidays ORDER BY date_start ASC")
        .map_err(|e| format!("Failed to prepare holiday ranges query: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("Failed to query holiday ranges: {e}"))?;

    let mut ranges = Vec::new();
    for row in rows {
        let (s, e) = row.map_err(|err| format!("Failed to read holiday row: {err}"))?;
        if let (Ok(sd), Ok(ed)) = (
            NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d"),
            NaiveDate::parse_from_str(e.trim(), "%Y-%m-%d"),
        ) {
            ranges.push((sd, if ed < sd { sd } else { ed }));
        }
    }
    Ok(ranges)
}

#[tauri::command]
pub fn list_holidays(state: State<'_, DbState>) -> Result<Vec<HolidayRecord>, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, date_start, date_end, label
             FROM holidays
             ORDER BY date_start ASC, date_end ASC, label COLLATE NOCASE ASC",
        )
        .map_err(|e| format!("Failed to prepare holidays query: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(HolidayRecord {
                id: row.get(0)?,
                date_start: row.get(1)?,
                date_end: row.get(2)?,
                label: row.get(3)?,
            })
        })
        .map_err(|e| format!("Failed to query holidays: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read holiday rows: {e}"))?;

    Ok(rows)
}

#[tauri::command]
pub fn create_holiday(
    state: State<'_, DbState>,
    date_start: String,
    date_end: String,
    label: String,
) -> Result<HolidayRecord, String> {
    let cleaned_label = label.trim().to_string();
    if cleaned_label.is_empty() {
        return Err("Holiday label is required.".to_string());
    }
    let (norm_start, norm_end) = validate_and_normalize_dates(&date_start, &date_end)?;
    let id = Uuid::new_v4().to_string();

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute(
        "INSERT INTO holidays (id, date_start, date_end, label) VALUES (?1, ?2, ?3, ?4)",
        params![id, norm_start, norm_end, cleaned_label],
    )
    .map_err(|e| format!("Failed to create holiday: {e}"))?;

    Ok(HolidayRecord {
        id,
        date_start: norm_start,
        date_end: norm_end,
        label: cleaned_label,
    })
}

#[tauri::command]
pub fn update_holiday(
    state: State<'_, DbState>,
    id: String,
    date_start: String,
    date_end: String,
    label: String,
) -> Result<HolidayRecord, String> {
    let cleaned_label = label.trim().to_string();
    if cleaned_label.is_empty() {
        return Err("Holiday label is required.".to_string());
    }
    let (norm_start, norm_end) = validate_and_normalize_dates(&date_start, &date_end)?;

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let updated = conn
        .execute(
            "UPDATE holidays SET date_start = ?1, date_end = ?2, label = ?3 WHERE id = ?4",
            params![norm_start, norm_end, cleaned_label, id],
        )
        .map_err(|e| format!("Failed to update holiday: {e}"))?;

    if updated == 0 {
        return Err(format!("Holiday not found: {id}"));
    }

    Ok(HolidayRecord {
        id,
        date_start: norm_start,
        date_end: norm_end,
        label: cleaned_label,
    })
}

#[tauri::command]
pub fn delete_holiday(state: State<'_, DbState>, id: String) -> Result<(), String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute("DELETE FROM holidays WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete holiday: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_single_day_and_range_holidays() {
        let single = validate_and_normalize_dates("2026-11-18", "").unwrap();
        assert_eq!(single, ("2026-11-18".into(), "2026-11-18".into()));

        let range = validate_and_normalize_dates("2026-12-06", "2026-12-13").unwrap();
        assert_eq!(range, ("2026-12-06".into(), "2026-12-13".into()));

        let reversed = validate_and_normalize_dates("2026-12-13", "2026-12-06");
        assert!(reversed.is_err());
    }
}
