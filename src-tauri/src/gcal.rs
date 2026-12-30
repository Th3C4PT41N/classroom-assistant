use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use chrono_tz::Tz;
use rand::RngCore;
use reqwest::{Client, Method, StatusCode};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use url::Url;

use crate::classes::{parse_schedule_json, ScheduleSlot};
use crate::curriculum::{load_manifest, load_textbook_curriculum};
use crate::db::DbState;
use crate::holidays::load_holiday_ranges;
use crate::progression::{
    compute_lesson_states, compute_projected_slots, day_str_to_weekday, flatten_curriculum,
    is_holiday, load_class_logs, FlattenedLesson,
};

// Windows Credential Manager service & entry names (secrets are never stored in SQLite or logs)
const KEYRING_SERVICE: &str = "com.classroomassistant.app.gcal";
const KR_CLIENT_SECRET: &str = "gcal_client_secret";
const KR_ACCESS_TOKEN: &str = "gcal_access_token";
const KR_REFRESH_TOKEN: &str = "gcal_refresh_token";

// SQLite settings keys (non-sensitive preferences & metadata only)
const KEY_CLIENT_ID: &str = "gcal_client_id";
const KEY_CALENDAR_ID: &str = "gcal_calendar_id";
const KEY_HORIZON_WEEKS: &str = "gcal_horizon_weeks";
const KEY_DURATION_MIN: &str = "gcal_session_duration_min";
const KEY_TIMEZONE: &str = "gcal_timezone";
const KEY_AUTO_SYNC: &str = "gcal_auto_sync";
const KEY_LAST_SYNC_AT: &str = "gcal_last_sync_at";
const KEY_CONNECTED_EMAIL: &str = "gcal_connected_email";
const KEY_LAST_ERROR: &str = "gcal_last_error";
const KEY_TOKEN_EXPIRES_AT: &str = "gcal_token_expires_at";

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const GOOGLE_CAL_API: &str = "https://www.googleapis.com/calendar/v3";
const GCAL_SCOPE: &str = "https://www.googleapis.com/auth/calendar.app.created";
const CALENDAR_SUMMARY: &str = "Classroom Assistant";
const OAUTH_TIMEOUT_SECS: u64 = 120;
const SESSION_EXPIRED_MSG: &str = "Session expired — please reconnect Google Calendar";

#[derive(Default)]
pub struct GcalSyncState {
    pub sync_lock: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GcalStatus {
    pub connected: bool,
    pub has_client_id: bool,
    pub client_id: String,
    pub client_id_masked: Option<String>,
    pub has_client_secret: bool,
    pub calendar_id: Option<String>,
    pub horizon_weeks: u32,
    pub session_duration_min: u32,
    pub timezone: String,
    pub auto_sync: bool,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
    pub connected_email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GcalConfigInput {
    pub client_id: String,
    pub client_secret: Option<String>,
    pub horizon_weeks: u32,
    pub session_duration_min: u32,
    pub timezone: String,
    pub auto_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SyncSummary {
    pub created: usize,
    pub updated: usize,
    pub deleted: usize,
    pub unchanged: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesiredEvent {
    pub sync_key: String,
    pub class_id: String,
    pub session_date: String,
    pub start_time: String,
    pub lesson_id: Option<String>,
    pub title: String,
    pub description: String,
    pub start_iso: String,
    pub end_iso: String,
    pub timezone: String,
    pub color_id: String,
    pub payload_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExistingSyncRow {
    pub sync_key: String,
    pub session_date: String,
    pub google_event_id: String,
    pub payload_hash: String,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ReconciliationPlan {
    pub to_create: Vec<DesiredEvent>,
    pub to_update: Vec<(DesiredEvent, String)>,
    pub to_delete: Vec<ExistingSyncRow>,
    pub unchanged: usize,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct TokenErrorResponse {
    error: Option<String>,
    error_description: Option<String>,
}

// --- Keyring Helpers ---

fn kr_get(account: &str) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, account)
        .map_err(|e| format!("Failed to access Windows Credential Manager: {e}"))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Failed to read credential '{account}': {e}")),
    }
}

fn kr_set(account: &str, value: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, account)
        .map_err(|e| format!("Failed to access Windows Credential Manager: {e}"))?;
    entry
        .set_password(value)
        .map_err(|e| format!("Failed to save credential '{account}': {e}"))
}

fn kr_delete(account: &str) -> Result<(), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, account)
        .map_err(|e| format!("Failed to access Windows Credential Manager: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Failed to delete credential '{account}': {e}")),
    }
}

// --- SQLite Settings Helpers ---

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
    .map_err(|e| format!("Failed to write setting '{key}': {e}"))?;
    Ok(())
}

fn remove_setting(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM settings WHERE key = ?1", params![key])
        .map_err(|e| format!("Failed to remove setting '{key}': {e}"))?;
    Ok(())
}

fn mask_client_id(client_id: &str) -> Option<String> {
    let trimmed = client_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 12 {
        return Some("••••••••".to_string());
    }
    let prefix: String = chars.iter().take(6).collect();
    let suffix: String = chars.iter().skip(chars.len() - 6).collect();
    Some(format!("{prefix}…{suffix}"))
}

fn load_status_from_db(state: &DbState) -> Result<GcalStatus, String> {
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;

    let client_id = read_setting(&conn, KEY_CLIENT_ID)?.unwrap_or_default();
    let calendar_id = read_setting(&conn, KEY_CALENDAR_ID)?.filter(|s| !s.trim().is_empty());
    let horizon_weeks = read_setting(&conn, KEY_HORIZON_WEEKS)?
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|&w| w >= 1 && w <= 26)
        .unwrap_or(4);
    let session_duration_min = read_setting(&conn, KEY_DURATION_MIN)?
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|&m| m >= 10 && m <= 360)
        .unwrap_or(55);
    let timezone = read_setting(&conn, KEY_TIMEZONE)?
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let auto_sync = read_setting(&conn, KEY_AUTO_SYNC)?
        .map(|s| s == "true" || s == "1")
        .unwrap_or(false);
    let last_sync_at = read_setting(&conn, KEY_LAST_SYNC_AT)?.filter(|s| !s.trim().is_empty());
    let connected_email =
        read_setting(&conn, KEY_CONNECTED_EMAIL)?.filter(|s| !s.trim().is_empty());
    let last_error = read_setting(&conn, KEY_LAST_ERROR)?.filter(|s| !s.trim().is_empty());

    let has_client_secret = kr_get(KR_CLIENT_SECRET)?
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_refresh = kr_get(KR_REFRESH_TOKEN)?
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_access = kr_get(KR_ACCESS_TOKEN)?
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    let connected = (has_refresh || has_access) && !client_id.trim().is_empty();

    Ok(GcalStatus {
        connected,
        has_client_id: !client_id.trim().is_empty(),
        client_id_masked: mask_client_id(&client_id),
        client_id,
        has_client_secret,
        calendar_id,
        horizon_weeks,
        session_duration_min,
        timezone,
        auto_sync,
        last_sync_at,
        last_error,
        connected_email,
    })
}

fn set_last_error(state: &DbState, err: Option<&str>) {
    if let Ok(conn) = state.conn.lock() {
        match err {
            Some(msg) if !msg.trim().is_empty() => {
                let _ = write_setting(&conn, KEY_LAST_ERROR, msg);
            }
            _ => {
                let _ = remove_setting(&conn, KEY_LAST_ERROR);
            }
        }
    }
}

// --- Pure Deterministic Helpers ---

pub fn deterministic_color_id(class_id: &str) -> String {
    let digest = Sha256::digest(class_id.as_bytes());
    let idx = (digest[0] % 11) + 1;
    idx.to_string()
}

pub fn compute_payload_hash(
    title: &str,
    description: &str,
    start_iso: &str,
    end_iso: &str,
    timezone: &str,
    color_id: &str,
) -> String {
    let mut hasher = Sha256::new();
    for field in [title, description, start_iso, end_iso, timezone, color_id] {
        hasher.update(field.as_bytes());
        hasher.update(b"\x1f");
    }
    let bytes = hasher.finalize();
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn format_grade_label(grade: &str) -> &str {
    match grade {
        "common_core" => "Common Core",
        "1st_bac" => "1st Year Bac",
        "2nd_bac" => "2nd Year Bac",
        other => other,
    }
}

fn parse_hhmm(raw: &str) -> Option<NaiveTime> {
    let trimmed = raw.trim();
    NaiveTime::parse_from_str(trimmed, "%H:%M")
        .or_else(|_| NaiveTime::parse_from_str(trimmed, "%H:%M:%S"))
        .ok()
}

fn format_local_datetime(date: NaiveDate, time: NaiveTime) -> String {
    NaiveDateTime::new(date, time).format("%Y-%m-%dT%H:%M:%S").to_string()
}

fn build_description(
    grade: &str,
    textbook_title: &str,
    unit_theme: Option<&str>,
    lesson_type: Option<&str>,
    sub_points: &[String],
    resource_labels: &[String],
) -> String {
    let mut lines = vec![
        format!("Grade: {}", format_grade_label(grade)),
        format!("Textbook: {textbook_title}"),
    ];
    if let Some(theme) = unit_theme {
        if !theme.trim().is_empty() {
            lines.push(format!("Unit: {theme}"));
        }
    }
    if let Some(ltype) = lesson_type {
        if !ltype.trim().is_empty() {
            lines.push(format!("Type: {ltype}"));
        }
    }
    if !sub_points.is_empty() {
        lines.push("Target Points:".to_string());
        for pt in sub_points {
            let trimmed = pt.trim();
            if !trimmed.is_empty() {
                lines.push(format!("• {trimmed}"));
            }
        }
    }
    if !resource_labels.is_empty() {
        lines.push(format!("Resources: {}", resource_labels.join(", ")));
    }
    lines.join("\n")
}

#[allow(clippy::too_many_arguments)]
fn make_desired_event(
    class_id: &str,
    class_name: &str,
    grade: &str,
    textbook_title: &str,
    date: NaiveDate,
    slot_start_str: &str,
    slot_end_opt: Option<&str>,
    duration_min: u32,
    _tz: Tz,
    tz_name: &str,
    color_id: &str,
    lesson: Option<&FlattenedLesson>,
    title_override: Option<&str>,
    prefix: &str,
    resource_labels: &[String],
) -> Result<DesiredEvent, String> {
    let start_time_val = parse_hhmm(slot_start_str)
        .ok_or_else(|| format!("Invalid start_time '{slot_start_str}' for class '{class_name}'"))?;
    let fallback_end = start_time_val + Duration::minutes(duration_min as i64);
    let end_time_val = slot_end_opt
        .and_then(parse_hhmm)
        .filter(|et| *et > start_time_val)
        .unwrap_or(fallback_end);

    let end_date = if end_time_val < start_time_val {
        date + Duration::days(1)
    } else {
        date
    };

    // Naive wall-clock dateTime paired with explicit IANA timeZone avoids offset/DST conflicts
    let start_iso = format_local_datetime(date, start_time_val);
    let end_iso = format_local_datetime(end_date, end_time_val);
    let session_date = date.format("%Y-%m-%d").to_string();
    let normalized_start = start_time_val.format("%H:%M").to_string();

    let display_title = lesson
        .map(|l| l.title.as_str())
        .or(title_override)
        .unwrap_or("Class Session");
    let title = format!("{prefix}{class_name} — {display_title}");

    let sub_points = lesson.map(|l| l.sub_points.as_slice()).unwrap_or(&[]);
    let description = build_description(
        grade,
        textbook_title,
        lesson.map(|l| l.theme.as_str()),
        lesson.map(|l| l.lesson_type.as_str()),
        sub_points,
        resource_labels,
    );

    let sync_key = format!("{class_id}|{session_date}|{normalized_start}");
    let payload_hash = compute_payload_hash(
        &title,
        &description,
        &start_iso,
        &end_iso,
        tz_name,
        color_id,
    );

    Ok(DesiredEvent {
        sync_key,
        class_id: class_id.to_string(),
        session_date,
        start_time: normalized_start,
        lesson_id: lesson.map(|l| l.lesson_id.clone()),
        title,
        description,
        start_iso,
        end_iso,
        timezone: tz_name.to_string(),
        color_id: color_id.to_string(),
        payload_hash,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn project_class_events(
    class_id: &str,
    class_name: &str,
    grade: &str,
    textbook_title: &str,
    schedule: &[ScheduleSlot],
    flat_lessons: &[FlattenedLesson],
    logs: &[crate::progression::SessionLogRecord],
    holidays: &[(NaiveDate, NaiveDate)],
    resources_by_lesson: &HashMap<String, Vec<String>>,
    today: NaiveDate,
    horizon_weeks: u32,
    duration_min: u32,
    tz: Tz,
    tz_name: &str,
) -> Result<Vec<DesiredEvent>, String> {
    if schedule.is_empty() {
        return Ok(Vec::new());
    }

    let horizon_end = today + Duration::days((horizon_weeks as i64) * 7);
    let today_str = today.format("%Y-%m-%d").to_string();
    let color_id = deterministic_color_id(class_id);
    let summary = compute_lesson_states(flat_lessons, logs);

    let lesson_by_id: HashMap<&str, &FlattenedLesson> = flat_lessons
        .iter()
        .map(|l| (l.lesson_id.as_str(), l))
        .collect();

    // Map (weekday, start_time) -> optional end_time
    let mut end_time_lookup: HashMap<(chrono::Weekday, String), Option<String>> = HashMap::new();
    for slot in schedule {
        if let Some(wd) = day_str_to_weekday(&slot.day) {
            end_time_lookup.insert((wd, slot.start_time.trim().to_string()), slot.end_time.clone());
        }
    }

    let mut events = Vec::new();

    // Today's completed/inserted sessions keep a "✓ " marker instead of being deleted.
    let today_done_logs: Vec<&crate::progression::SessionLogRecord> = logs
        .iter()
        .filter(|l| {
            l.session_date == today_str
                && (l.status == "completed" || l.status == "inserted")
        })
        .collect();

    let mut consumed_today_slots = 0_usize;
    if !today_done_logs.is_empty() && !is_holiday(today, holidays) {
        let wd = today.weekday();
        let mut today_slots: Vec<&ScheduleSlot> = schedule
            .iter()
            .filter(|s| day_str_to_weekday(&s.day) == Some(wd))
            .collect();
        today_slots.sort_by(|a, b| a.start_time.cmp(&b.start_time));

        for (slot, log) in today_slots.iter().zip(today_done_logs.iter()) {
            let lesson_opt = log
                .lesson_id
                .as_deref()
                .and_then(|id| lesson_by_id.get(id).copied());
            let res_labels = lesson_opt
                .and_then(|l| resources_by_lesson.get(&l.lesson_id))
                .map(|v| v.as_slice())
                .unwrap_or(&[]);
            let title_override = log.custom_title.as_deref().unwrap_or("Custom Session");
            let ev = make_desired_event(
                class_id,
                class_name,
                grade,
                textbook_title,
                today,
                &slot.start_time,
                slot.end_time.as_deref(),
                duration_min,
                tz,
                tz_name,
                &color_id,
                lesson_opt,
                Some(title_override),
                "✓ ",
                res_labels,
            )?;
            events.push(ev);
            consumed_today_slots += 1;
        }
    }

    // Remaining unfinished lessons projected across the horizon (skipping holidays)
    let remaining_lessons: Vec<(usize, &FlattenedLesson)> = flat_lessons
        .iter()
        .enumerate()
        .filter(|(idx, _)| {
            summary.statuses[*idx] != "completed" && summary.statuses[*idx] != "skipped"
        })
        .collect();

    if remaining_lessons.is_empty() {
        return Ok(events);
    }

    let projected_slots = compute_projected_slots(
        schedule,
        holidays,
        today,
        consumed_today_slots,
        remaining_lessons.len(),
    );

    for ((lesson_idx, lesson), (date_str, start_time)) in
        remaining_lessons.into_iter().zip(projected_slots.into_iter())
    {
        let Ok(date) = NaiveDate::parse_from_str(&date_str, "%Y-%m-%d") else {
            continue;
        };
        if date > horizon_end {
            break;
        }

        let end_opt = end_time_lookup
            .get(&(date.weekday(), start_time.clone()))
            .and_then(|o| o.as_deref());

        let is_active_carry_over =
            summary.current_index == Some(lesson_idx) && summary.is_carry_over;
        let prefix = if is_active_carry_over {
            "[Carry-over] "
        } else {
            ""
        };
        let res_labels = resources_by_lesson
            .get(&lesson.lesson_id)
            .map(|v| v.as_slice())
            .unwrap_or(&[]);

        let ev = make_desired_event(
            class_id,
            class_name,
            grade,
            textbook_title,
            date,
            &start_time,
            end_opt,
            duration_min,
            tz,
            tz_name,
            &color_id,
            Some(lesson),
            None,
            prefix,
            res_labels,
        )?;
        events.push(ev);
    }

    Ok(events)
}

pub fn plan_reconciliation(
    desired: &[DesiredEvent],
    existing: &[ExistingSyncRow],
    today_str: &str,
) -> ReconciliationPlan {
    let mut plan = ReconciliationPlan::default();
    let existing_by_key: HashMap<&str, &ExistingSyncRow> = existing
        .iter()
        .filter(|r| r.session_date.as_str() >= today_str)
        .map(|r| (r.sync_key.as_str(), r))
        .collect();

    let mut seen_keys: HashSet<&str> = HashSet::new();

    for ev in desired {
        if ev.session_date.as_str() < today_str {
            continue;
        }
        seen_keys.insert(ev.sync_key.as_str());
        match existing_by_key.get(ev.sync_key.as_str()) {
            None => plan.to_create.push(ev.clone()),
            Some(row) if row.payload_hash != ev.payload_hash => {
                plan.to_update.push((ev.clone(), row.google_event_id.clone()));
            }
            Some(_) => plan.unchanged += 1,
        }
    }

    for row in existing {
        if row.session_date.as_str() >= today_str && !seen_keys.contains(row.sync_key.as_str()) {
            plan.to_delete.push(row.clone());
        }
    }

    plan
}

// --- OAuth 2.0 PKCE Helpers ---

fn random_base64url(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(&buf)
}

fn sha256_base64url(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

fn build_http_response(status_line: &str, title: &str, message: &str) -> String {
    let body = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{font-family:system-ui,sans-serif;background:#0a0a0d;color:#f5f6fa;\
         display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}}\
         .card{{background:#131418;border:1px solid rgba(255,255,255,0.08);border-radius:16px;\
         padding:32px 36px;max-width:420px;text-align:center;}}\
         h1{{font-size:20px;margin:0 0 10px;color:#639bff;}}p{{font-size:14px;color:#8b90a0;margin:0;}}</style>\
         </head><body><div class=\"card\"><h1>{title}</h1><p>{message}</p></div></body></html>"
    );
    format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

async fn wait_for_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
) -> Result<String, String> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(OAUTH_TIMEOUT_SECS);

    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err("Google sign-in timed out after 120 seconds.".to_string());
        }
        let remaining = deadline - now;

        let accept_res = tokio::time::timeout(remaining, listener.accept())
            .await
            .map_err(|_| "Google sign-in timed out after 120 seconds.".to_string())?;
        let (mut stream, _) =
            accept_res.map_err(|e| format!("OAuth loopback listener error: {e}"))?;

        let mut buf = [0u8; 4096];
        let n = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut buf))
            .await
            .map_err(|_| "Timed out reading OAuth callback request.".to_string())?
            .map_err(|e| format!("Failed reading OAuth callback: {e}"))?;

        let request = String::from_utf8_lossy(&buf[..n]);
        let first_line = request.lines().next().unwrap_or("");
        let path = first_line.split_whitespace().nth(1).unwrap_or("/");

        if path.starts_with("/favicon.ico") {
            let _ = stream
                .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                .await;
            continue;
        }

        let full_url = format!("http://127.0.0.1{path}");
        let parsed = Url::parse(&full_url)
            .map_err(|e| format!("Invalid OAuth callback URL: {e}"))?;

        let mut code: Option<String> = None;
        let mut state: Option<String> = None;
        let mut err_param: Option<String> = None;

        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "code" => code = Some(v.into_owned()),
                "state" => state = Some(v.into_owned()),
                "error" => err_param = Some(v.into_owned()),
                _ => {}
            }
        }

        if let Some(err) = err_param {
            let html = build_http_response(
                "400 Bad Request",
                "Authorization Cancelled",
                "Google authorization was cancelled or denied. You may close this tab.",
            );
            let _ = stream.write_all(html.as_bytes()).await;
            return Err(format!("Google authorization failed: {err}"));
        }

        if state.as_deref() != Some(expected_state) {
            let html = build_http_response(
                "400 Bad Request",
                "Security Check Failed",
                "Invalid OAuth state parameter. Please try connecting again.",
            );
            let _ = stream.write_all(html.as_bytes()).await;
            return Err("OAuth state validation failed.".to_string());
        }

        if let Some(auth_code) = code.filter(|c| !c.trim().is_empty()) {
            let html = build_http_response(
                "200 OK",
                "Connected",
                "Connected to Classroom Assistant — you may close this tab.",
            );
            let _ = stream.write_all(html.as_bytes()).await;
            return Ok(auth_code);
        }

        let html = build_http_response(
            "400 Bad Request",
            "Missing Code",
            "No authorization code was returned by Google. You may close this tab.",
        );
        let _ = stream.write_all(html.as_bytes()).await;
        return Err("No authorization code returned by Google.".to_string());
    }
}

fn clear_tokens_and_mark_expired(db_state: &DbState, msg: &str) {
    let _ = kr_delete(KR_ACCESS_TOKEN);
    let _ = kr_delete(KR_REFRESH_TOKEN);
    if let Ok(conn) = db_state.conn.lock() {
        let _ = remove_setting(&conn, KEY_TOKEN_EXPIRES_AT);
        let _ = write_setting(&conn, KEY_LAST_ERROR, msg);
    }
}

async fn refresh_access_token(client: &Client, db_state: &DbState) -> Result<String, String> {
    let (client_id, client_secret) = {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let cid = read_setting(&conn, KEY_CLIENT_ID)?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Google OAuth Client ID is not configured.".to_string())?;
        let csec = kr_get(KR_CLIENT_SECRET)?;
        (cid, csec)
    };

    let refresh_token = kr_get(KR_REFRESH_TOKEN)?
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            clear_tokens_and_mark_expired(db_state, SESSION_EXPIRED_MSG);
            SESSION_EXPIRED_MSG.to_string()
        })?;

    let mut params = vec![
        ("client_id", client_id.as_str()),
        ("refresh_token", refresh_token.as_str()),
        ("grant_type", "refresh_token"),
    ];
    if let Some(ref secret) = client_secret {
        if !secret.trim().is_empty() {
            params.push(("client_secret", secret.as_str()));
        }
    }

    let resp = client
        .post(GOOGLE_TOKEN_URL)
        .form(&params)
        .send()
        .await
        .map_err(|e| format!("Network error refreshing Google token: {e}"))?;

    if !resp.status().is_success() {
        let text = resp.text().await.unwrap_or_default();
        let parsed: Option<TokenErrorResponse> = serde_json::from_str(&text).ok();
        if parsed
            .as_ref()
            .and_then(|e| e.error.as_deref())
            == Some("invalid_grant")
        {
            clear_tokens_and_mark_expired(db_state, SESSION_EXPIRED_MSG);
            return Err(SESSION_EXPIRED_MSG.to_string());
        }
        let detail = parsed
            .and_then(|e| e.error_description.or(e.error))
            .unwrap_or_else(|| "token refresh failed".to_string());
        return Err(format!("Failed to refresh Google access token: {detail}"));
    }

    let token: TokenResponse = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse token refresh response: {e}"))?;

    kr_set(KR_ACCESS_TOKEN, &token.access_token)?;
    if let Some(new_refresh) = token.refresh_token.filter(|s| !s.trim().is_empty()) {
        kr_set(KR_REFRESH_TOKEN, &new_refresh)?;
    }
    let expires_at = Utc::now().timestamp() + token.expires_in.unwrap_or(3600);
    {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        write_setting(&conn, KEY_TOKEN_EXPIRES_AT, &expires_at.to_string())?;
    }

    Ok(token.access_token)
}

async fn get_valid_access_token(client: &Client, db_state: &DbState) -> Result<String, String> {
    let expires_at: Option<i64> = {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        read_setting(&conn, KEY_TOKEN_EXPIRES_AT)?.and_then(|s| s.parse::<i64>().ok())
    };

    let needs_refresh = match expires_at {
        Some(ts) => Utc::now().timestamp() + 60 >= ts,
        None => true,
    };

    if !needs_refresh {
        if let Some(tok) = kr_get(KR_ACCESS_TOKEN)?.filter(|s| !s.trim().is_empty()) {
            return Ok(tok);
        }
    }

    refresh_access_token(client, db_state).await
}

async fn gcal_request(
    client: &Client,
    db_state: &DbState,
    method: Method,
    url: &str,
    body: Option<&serde_json::Value>,
) -> Result<reqwest::Response, String> {
    let mut token = get_valid_access_token(client, db_state).await?;
    let mut attempt = 0;

    loop {
        let mut req = client.request(method.clone(), url).bearer_auth(&token);
        if let Some(json_body) = body {
            req = req.json(json_body);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Google Calendar network error: {e}"))?;

        if resp.status() == StatusCode::UNAUTHORIZED && attempt == 0 {
            attempt += 1;
            token = refresh_access_token(client, db_state).await?;
            continue;
        }
        return Ok(resp);
    }
}

async fn create_secondary_calendar(
    client: &Client,
    db_state: &DbState,
    timezone: &str,
) -> Result<String, String> {
    let body = serde_json::json!({
        "summary": CALENDAR_SUMMARY,
        "description": "Synced lesson schedule managed by Classroom Assistant.",
        "timeZone": timezone,
    });
    let resp = gcal_request(
        client,
        db_state,
        Method::POST,
        &format!("{GOOGLE_CAL_API}/calendars"),
        Some(&body),
    )
    .await?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Failed to create '{CALENDAR_SUMMARY}' calendar ({status}): {text}"
        ));
    }

    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse calendar creation response: {e}"))?;
    let cal_id = val
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "Google Calendar response did not include a calendar id.".to_string())?;

    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    write_setting(&conn, KEY_CALENDAR_ID, &cal_id)?;
    Ok(cal_id)
}

async fn ensure_calendar_exists(
    client: &Client,
    db_state: &DbState,
    timezone: &str,
) -> Result<(String, bool), String> {
    let existing_id = {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        read_setting(&conn, KEY_CALENDAR_ID)?.filter(|s| !s.trim().is_empty())
    };

    if let Some(cal_id) = existing_id {
        let encoded = urlencoding_path(&cal_id);
        let resp = gcal_request(
            client,
            db_state,
            Method::GET,
            &format!("{GOOGLE_CAL_API}/calendars/{encoded}"),
            None,
        )
        .await?;

        if resp.status().is_success() {
            if let Ok(val) = resp.json::<serde_json::Value>().await {
                let remote_tz = val.get("timeZone").and_then(|v| v.as_str()).unwrap_or("");
                if !remote_tz.eq_ignore_ascii_case(timezone) {
                    let patch_body = serde_json::json!({ "timeZone": timezone });
                    let _ = gcal_request(
                        client,
                        db_state,
                        Method::PATCH,
                        &format!("{GOOGLE_CAL_API}/calendars/{encoded}"),
                        Some(&patch_body),
                    )
                    .await;
                }
            }
            return Ok((cal_id, false));
        }
        if resp.status() != StatusCode::NOT_FOUND && resp.status() != StatusCode::GONE {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "Failed to verify Google Calendar ({status}): {text}"
            ));
        }
    }

    let new_id = create_secondary_calendar(client, db_state, timezone).await?;
    Ok((new_id, true))
}

fn urlencoding_path(segment: &str) -> String {
    url::form_urlencoded::byte_serialize(segment.as_bytes()).collect()
}

fn event_json_body(ev: &DesiredEvent) -> serde_json::Value {
    serde_json::json!({
        "summary": ev.title,
        "description": ev.description,
        "colorId": ev.color_id,
        "start": {
            "dateTime": ev.start_iso,
            "timeZone": ev.timezone,
        },
        "end": {
            "dateTime": ev.end_iso,
            "timeZone": ev.timezone,
        }
    })
}

fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
}

// --- Tauri Commands ---

#[tauri::command]
pub fn gcal_get_status(state: State<'_, DbState>) -> Result<GcalStatus, String> {
    load_status_from_db(&state)
}

#[tauri::command]
pub fn gcal_save_config(
    state: State<'_, DbState>,
    input: GcalConfigInput,
) -> Result<GcalStatus, String> {
    let tz_trimmed = input.timezone.trim();
    if tz_trimmed.parse::<Tz>().is_err() {
        return Err(format!(
            "Invalid IANA timezone '{tz_trimmed}' (example: 'Africa/Casablanca' or 'UTC')."
        ));
    }

    let horizon_weeks = input.horizon_weeks.clamp(1, 26);
    let duration_min = input.session_duration_min.clamp(10, 360);
    let client_id = input.client_id.trim().to_string();

    if let Some(secret) = input.client_secret {
        let trimmed_secret = secret.trim();
        if !trimmed_secret.is_empty() {
            kr_set(KR_CLIENT_SECRET, trimmed_secret)?;
        }
    }

    {
        let conn = state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        write_setting(&conn, KEY_CLIENT_ID, &client_id)?;
        write_setting(&conn, KEY_HORIZON_WEEKS, &horizon_weeks.to_string())?;
        write_setting(&conn, KEY_DURATION_MIN, &duration_min.to_string())?;
        write_setting(&conn, KEY_TIMEZONE, tz_trimmed)?;
        write_setting(
            &conn,
            KEY_AUTO_SYNC,
            if input.auto_sync { "true" } else { "false" },
        )?;
    }

    load_status_from_db(&state)
}

#[tauri::command]
pub async fn gcal_connect(
    app: AppHandle,
    db_state: State<'_, DbState>,
    sync_state: State<'_, GcalSyncState>,
) -> Result<GcalStatus, String> {
    let _guard = sync_state.sync_lock.lock().await;

    let (client_id, timezone) = {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let cid = read_setting(&conn, KEY_CLIENT_ID)?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                "Enter and save your Google OAuth Client ID before connecting.".to_string()
            })?;
        let tz = read_setting(&conn, KEY_TIMEZONE)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "UTC".to_string());
        (cid, tz)
    };
    let client_secret = kr_get(KR_CLIENT_SECRET)?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to start local OAuth callback listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read local callback port: {e}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/oauth2callback");

    let code_verifier = random_base64url(32);
    let code_challenge = sha256_base64url(&code_verifier);
    let oauth_state = random_base64url(24);

    let mut auth_url = Url::parse(GOOGLE_AUTH_URL)
        .map_err(|e| format!("Invalid Google auth URL: {e}"))?;
    auth_url
        .query_pairs_mut()
        .append_pair("client_id", &client_id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", GCAL_SCOPE)
        .append_pair("code_challenge", &code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &oauth_state)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");

    app.opener()
        .open_url(auth_url.as_str(), None::<&str>)
        .map_err(|e| format!("Failed to open browser for Google sign-in: {e}"))?;

    let auth_code = match wait_for_oauth_callback(listener, &oauth_state).await {
        Ok(c) => c,
        Err(e) => {
            set_last_error(&db_state, Some(&e));
            return Err(e);
        }
    };

    let client = build_http_client()?;
    let mut form_params = vec![
        ("client_id", client_id.as_str()),
        ("code", auth_code.as_str()),
        ("code_verifier", code_verifier.as_str()),
        ("redirect_uri", redirect_uri.as_str()),
        ("grant_type", "authorization_code"),
    ];
    if let Some(ref secret) = client_secret {
        if !secret.trim().is_empty() {
            form_params.push(("client_secret", secret.as_str()));
        }
    }

    let resp = client
        .post(GOOGLE_TOKEN_URL)
        .form(&form_params)
        .send()
        .await
        .map_err(|e| format!("Network error exchanging OAuth code: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let parsed: Option<TokenErrorResponse> = serde_json::from_str(&text).ok();
        let detail = parsed
            .and_then(|e| e.error_description.or(e.error))
            .unwrap_or_else(|| format!("HTTP {status}"));
        let msg = format!("Google token exchange failed: {detail}");
        set_last_error(&db_state, Some(&msg));
        return Err(msg);
    }

    let token: TokenResponse = resp
        .json()
        .await
        .map_err(|e| format!("Failed to parse Google token response: {e}"))?;

    kr_set(KR_ACCESS_TOKEN, &token.access_token)?;
    if let Some(ref_tok) = token.refresh_token.filter(|s| !s.trim().is_empty()) {
        kr_set(KR_REFRESH_TOKEN, &ref_tok)?;
    }

    let expires_at = Utc::now().timestamp() + token.expires_in.unwrap_or(3600);
    {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        write_setting(&conn, KEY_TOKEN_EXPIRES_AT, &expires_at.to_string())?;
        remove_setting(&conn, KEY_LAST_ERROR)?;
    }

    let (_cal_id, recreated) = ensure_calendar_exists(&client, &db_state, &timezone).await?;
    if recreated {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let _ = conn.execute("DELETE FROM calendar_sync_map", []);
    }

    load_status_from_db(&db_state)
}

#[tauri::command]
pub async fn gcal_disconnect(
    db_state: State<'_, DbState>,
    sync_state: State<'_, GcalSyncState>,
) -> Result<GcalStatus, String> {
    let _guard = sync_state.sync_lock.lock().await;

    // Best-effort token revocation (ignore network errors when offline)
    if let Ok(Some(token)) = kr_get(KR_REFRESH_TOKEN).or_else(|_| kr_get(KR_ACCESS_TOKEN)) {
        if let Ok(client) = build_http_client() {
            let _ = client
                .post(GOOGLE_REVOKE_URL)
                .form(&[("token", token.as_str())])
                .send()
                .await;
        }
    }

    kr_delete(KR_ACCESS_TOKEN)?;
    kr_delete(KR_REFRESH_TOKEN)?;

    {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        remove_setting(&conn, KEY_CALENDAR_ID)?;
        remove_setting(&conn, KEY_TOKEN_EXPIRES_AT)?;
        remove_setting(&conn, KEY_CONNECTED_EMAIL)?;
        remove_setting(&conn, KEY_LAST_ERROR)?;
        let _ = conn.execute("DELETE FROM calendar_sync_map", []);
    }

    load_status_from_db(&db_state)
}

#[tauri::command]
pub async fn gcal_sync_now(
    app: AppHandle,
    db_state: State<'_, DbState>,
    sync_state: State<'_, GcalSyncState>,
) -> Result<SyncSummary, String> {
    let _guard = sync_state.sync_lock.lock().await;

    let status = load_status_from_db(&db_state)?;
    if !status.connected {
        return Err("Google Calendar is not connected.".to_string());
    }

    let effective_tz = if status.timezone.trim().is_empty() {
        "UTC".to_string()
    } else {
        status.timezone.trim().to_string()
    };
    let tz: Tz = effective_tz
        .parse()
        .map_err(|_| format!("Invalid configured timezone '{effective_tz}'"))?;

    let client = build_http_client()?;
    let (cal_id, recreated) = match ensure_calendar_exists(&client, &db_state, &effective_tz).await {
        Ok(res) => res,
        Err(e) => {
            set_last_error(&db_state, Some(&e));
            return Err(e);
        }
    };

    if recreated {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute("DELETE FROM calendar_sync_map", [])
            .map_err(|e| format!("Failed to reset calendar sync map: {e}"))?;
    }

    let today = Local::now().date_naive();
    let today_str = today.format("%Y-%m-%d").to_string();

    let manifest = load_manifest(&app)?;
    let title_map: HashMap<String, String> = manifest
        .textbooks
        .into_iter()
        .map(|tb| (tb.id, tb.title))
        .collect();

    let (classes, holidays, logs_by_class, resources_by_tb, existing_rows) = {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        let mut stmt = conn
            .prepare(
                "SELECT id, name, grade, textbook_id, COALESCE(schedule_json, '[]')
                 FROM classes
                 ORDER BY created_at ASC, name COLLATE NOCASE ASC",
            )
            .map_err(|e| format!("Failed to query classes for sync: {e}"))?;
        let classes: Vec<(String, String, String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .map_err(|e| format!("Failed to read classes: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect classes: {e}"))?;

        let holidays = load_holiday_ranges(&conn)?;

        let mut logs_by_class = HashMap::new();
        for (cid, _, _, _, _) in &classes {
            logs_by_class.insert(cid.clone(), load_class_logs(&conn, cid)?);
        }

        // Load resource LABELS only (never local file paths)
        let mut resources_by_tb: HashMap<String, HashMap<String, Vec<String>>> = HashMap::new();
        {
            let mut rstmt = conn
                .prepare("SELECT textbook_id, lesson_id, label FROM lesson_resources ORDER BY label ASC")
                .map_err(|e| format!("Failed to query resource labels: {e}"))?;
            let rrows = rstmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| format!("Failed to read resource labels: {e}"))?;
            for row in rrows {
                let (tb_id, lid, label) =
                    row.map_err(|e| format!("Failed reading resource row: {e}"))?;
                resources_by_tb
                    .entry(tb_id)
                    .or_default()
                    .entry(lid)
                    .or_default()
                    .push(label);
            }
        }

        let mut mstmt = conn
            .prepare(
                "SELECT sync_key, session_date, google_event_id, payload_hash
                 FROM calendar_sync_map
                 WHERE session_date >= ?1",
            )
            .map_err(|e| format!("Failed to query calendar_sync_map: {e}"))?;
        let existing_rows: Vec<ExistingSyncRow> = mstmt
            .query_map(params![today_str], |r| {
                Ok(ExistingSyncRow {
                    sync_key: r.get(0)?,
                    session_date: r.get(1)?,
                    google_event_id: r.get(2)?,
                    payload_hash: r.get(3)?,
                })
            })
            .map_err(|e| format!("Failed to read calendar_sync_map: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to collect calendar_sync_map: {e}"))?;

        (classes, holidays, logs_by_class, resources_by_tb, existing_rows)
    };

    let mut curriculum_cache: HashMap<String, Vec<FlattenedLesson>> = HashMap::new();
    let mut desired: Vec<DesiredEvent> = Vec::new();
    let empty_res_map: HashMap<String, Vec<String>> = HashMap::new();

    for (class_id, class_name, grade, textbook_id, schedule_json) in classes {
        let flat = if let Some(cached) = curriculum_cache.get(&textbook_id) {
            cached.clone()
        } else {
            let units = load_textbook_curriculum(&app, &textbook_id)?;
            let f = flatten_curriculum(&units);
            curriculum_cache.insert(textbook_id.clone(), f.clone());
            f
        };

        let schedule_slots = parse_schedule_json(&schedule_json).unwrap_or_default();
        let logs = logs_by_class.get(&class_id).map(|v| v.as_slice()).unwrap_or(&[]);
        let tb_title = title_map
            .get(&textbook_id)
            .map(|s| s.as_str())
            .unwrap_or(&textbook_id);
        let tb_resources = resources_by_tb.get(&textbook_id).unwrap_or(&empty_res_map);

        let class_events = project_class_events(
            &class_id,
            &class_name,
            &grade,
            tb_title,
            &schedule_slots,
            &flat,
            logs,
            &holidays,
            tb_resources,
            today,
            status.horizon_weeks,
            status.session_duration_min,
            tz,
            &effective_tz,
        )?;
        desired.extend(class_events);
    }

    let plan = plan_reconciliation(&desired, &existing_rows, &today_str);
    let mut summary = SyncSummary {
        unchanged: plan.unchanged,
        ..SyncSummary::default()
    };

    let cal_encoded = urlencoding_path(&cal_id);
    let now_rfc = Utc::now().to_rfc3339();

    // Create missing events
    for ev in plan.to_create {
        let url = format!("{GOOGLE_CAL_API}/calendars/{cal_encoded}/events");
        let body = event_json_body(&ev);
        match gcal_request(&client, &db_state, Method::POST, &url, Some(&body)).await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(event_id) = val.get("id").and_then(|v| v.as_str()) {
                        if let Ok(conn) = db_state.conn.lock() {
                            let _ = conn.execute(
                                "INSERT INTO calendar_sync_map (sync_key, class_id, session_date, start_time, lesson_id, google_event_id, payload_hash, synced_at)
                                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                                 ON CONFLICT(sync_key) DO UPDATE SET
                                    lesson_id = excluded.lesson_id,
                                    google_event_id = excluded.google_event_id,
                                    payload_hash = excluded.payload_hash,
                                    synced_at = excluded.synced_at",
                                params![
                                    ev.sync_key,
                                    ev.class_id,
                                    ev.session_date,
                                    ev.start_time,
                                    ev.lesson_id,
                                    event_id,
                                    ev.payload_hash,
                                    now_rfc
                                ],
                            );
                        }
                        summary.created += 1;
                    } else {
                        summary.errors.push(format!("Create '{}' returned no event id.", ev.title));
                    }
                }
            }
            Ok(resp) => {
                let st = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                summary.errors.push(format!("Create '{}' failed ({st}): {txt}", ev.title));
            }
            Err(e) => {
                if e == SESSION_EXPIRED_MSG {
                    set_last_error(&db_state, Some(&e));
                    return Err(e);
                }
                summary.errors.push(format!("Create '{}': {e}", ev.title));
            }
        }
    }

    // Update changed events (recreate on 404/410)
    for (ev, event_id) in plan.to_update {
        let ev_encoded = urlencoding_path(&event_id);
        let patch_url = format!("{GOOGLE_CAL_API}/calendars/{cal_encoded}/events/{ev_encoded}");
        let body = event_json_body(&ev);

        match gcal_request(&client, &db_state, Method::PATCH, &patch_url, Some(&body)).await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(conn) = db_state.conn.lock() {
                    let _ = conn.execute(
                        "UPDATE calendar_sync_map
                         SET lesson_id = ?1, payload_hash = ?2, synced_at = ?3
                         WHERE sync_key = ?4",
                        params![ev.lesson_id, ev.payload_hash, now_rfc, ev.sync_key],
                    );
                }
                summary.updated += 1;
            }
            Ok(resp)
                if resp.status() == StatusCode::NOT_FOUND
                    || resp.status() == StatusCode::GONE =>
            {
                let post_url = format!("{GOOGLE_CAL_API}/calendars/{cal_encoded}/events");
                match gcal_request(&client, &db_state, Method::POST, &post_url, Some(&body)).await {
                    Ok(pr) if pr.status().is_success() => {
                        if let Ok(val) = pr.json::<serde_json::Value>().await {
                            if let Some(new_id) = val.get("id").and_then(|v| v.as_str()) {
                                if let Ok(conn) = db_state.conn.lock() {
                                    let _ = conn.execute(
                                        "UPDATE calendar_sync_map
                                         SET lesson_id = ?1, google_event_id = ?2, payload_hash = ?3, synced_at = ?4
                                         WHERE sync_key = ?5",
                                        params![ev.lesson_id, new_id, ev.payload_hash, now_rfc, ev.sync_key],
                                    );
                                }
                                summary.updated += 1;
                            }
                        }
                    }
                    Ok(pr) => {
                        let st = pr.status();
                        summary.errors.push(format!("Recreate '{}' failed ({st})", ev.title));
                    }
                    Err(e) => summary.errors.push(format!("Recreate '{}': {e}", ev.title)),
                }
            }
            Ok(resp) => {
                let st = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                summary.errors.push(format!("Update '{}' failed ({st}): {txt}", ev.title));
            }
            Err(e) => {
                if e == SESSION_EXPIRED_MSG {
                    set_last_error(&db_state, Some(&e));
                    return Err(e);
                }
                summary.errors.push(format!("Update '{}': {e}", ev.title));
            }
        }
    }

    // Delete stale future events (ignore 404/410)
    for row in plan.to_delete {
        let ev_encoded = urlencoding_path(&row.google_event_id);
        let del_url = format!("{GOOGLE_CAL_API}/calendars/{cal_encoded}/events/{ev_encoded}");
        match gcal_request(&client, &db_state, Method::DELETE, &del_url, None).await {
            Ok(resp)
                if resp.status().is_success()
                    || resp.status() == StatusCode::NOT_FOUND
                    || resp.status() == StatusCode::GONE =>
            {
                if let Ok(conn) = db_state.conn.lock() {
                    let _ = conn.execute(
                        "DELETE FROM calendar_sync_map WHERE sync_key = ?1",
                        params![row.sync_key],
                    );
                }
                summary.deleted += 1;
            }
            Ok(resp) => {
                let st = resp.status();
                summary.errors.push(format!("Delete '{}' failed ({st})", row.sync_key));
            }
            Err(e) => {
                if e == SESSION_EXPIRED_MSG {
                    set_last_error(&db_state, Some(&e));
                    return Err(e);
                }
                summary.errors.push(format!("Delete '{}': {e}", row.sync_key));
            }
        }
    }

    {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let _ = write_setting(&conn, KEY_LAST_SYNC_AT, &now_rfc);
        if summary.errors.is_empty() {
            let _ = remove_setting(&conn, KEY_LAST_ERROR);
        } else {
            let _ = write_setting(&conn, KEY_LAST_ERROR, &summary.errors[0]);
        }
    }

    Ok(summary)
}

#[tauri::command]
pub async fn gcal_clear_calendar(
    db_state: State<'_, DbState>,
    sync_state: State<'_, GcalSyncState>,
) -> Result<usize, String> {
    let _guard = sync_state.sync_lock.lock().await;

    let status = load_status_from_db(&db_state)?;
    if !status.connected {
        return Err("Google Calendar is not connected.".to_string());
    }

    let cal_id = match status.calendar_id {
        Some(id) if !id.trim().is_empty() => id,
        _ => {
            let conn = db_state
                .conn
                .lock()
                .map_err(|_| "Database lock poisoned".to_string())?;
            let _ = conn.execute("DELETE FROM calendar_sync_map", []);
            let _ = remove_setting(&conn, KEY_LAST_ERROR);
            return Ok(0);
        }
    };

    let client = build_http_client()?;
    let cal_encoded = urlencoding_path(&cal_id);

    let mut event_ids: Vec<String> = Vec::new();
    let mut page_token: Option<String> = None;

    loop {
        let mut list_url = format!(
            "{GOOGLE_CAL_API}/calendars/{cal_encoded}/events?maxResults=250&singleEvents=false"
        );
        if let Some(ref pt) = page_token {
            list_url.push_str("&pageToken=");
            list_url.push_str(&urlencoding_path(pt));
        }

        let resp = match gcal_request(&client, &db_state, Method::GET, &list_url, None).await {
            Ok(r) => r,
            Err(e) => {
                set_last_error(&db_state, Some(&e));
                return Err(e);
            }
        };

        if resp.status() == StatusCode::NOT_FOUND || resp.status() == StatusCode::GONE {
            let conn = db_state
                .conn
                .lock()
                .map_err(|_| "Database lock poisoned".to_string())?;
            let _ = remove_setting(&conn, KEY_CALENDAR_ID);
            let _ = conn.execute("DELETE FROM calendar_sync_map", []);
            let _ = remove_setting(&conn, KEY_LAST_ERROR);
            return Ok(0);
        }

        if !resp.status().is_success() {
            let st = resp.status();
            let txt = resp.text().await.unwrap_or_default();
            let msg = format!("Failed to list Google Calendar events ({st}): {txt}");
            set_last_error(&db_state, Some(&msg));
            return Err(msg);
        }

        let val: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse calendar events list: {e}"))?;

        if let Some(items) = val.get("items").and_then(|v| v.as_array()) {
            for item in items {
                if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                    event_ids.push(id.to_string());
                }
            }
        }

        match val.get("nextPageToken").and_then(|v| v.as_str()) {
            Some(tok) if !tok.is_empty() => page_token = Some(tok.to_string()),
            _ => break,
        }
    }

    let mut deleted = 0_usize;
    let mut errors: Vec<String> = Vec::new();

    for ev_id in event_ids {
        let ev_encoded = urlencoding_path(&ev_id);
        let del_url = format!("{GOOGLE_CAL_API}/calendars/{cal_encoded}/events/{ev_encoded}");
        match gcal_request(&client, &db_state, Method::DELETE, &del_url, None).await {
            Ok(resp)
                if resp.status().is_success()
                    || resp.status() == StatusCode::NOT_FOUND
                    || resp.status() == StatusCode::GONE =>
            {
                deleted += 1;
            }
            Ok(resp) => {
                errors.push(format!("Delete '{ev_id}' failed ({})", resp.status()));
            }
            Err(e) => {
                if e == SESSION_EXPIRED_MSG {
                    set_last_error(&db_state, Some(&e));
                    return Err(e);
                }
                errors.push(format!("Delete '{ev_id}': {e}"));
            }
        }
    }

    {
        let conn = db_state
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute("DELETE FROM calendar_sync_map", [])
            .map_err(|e| format!("Failed to clear calendar sync map: {e}"))?;
        if errors.is_empty() {
            let _ = remove_setting(&conn, KEY_LAST_ERROR);
        } else {
            let _ = write_setting(&conn, KEY_LAST_ERROR, &errors[0]);
        }
    }

    if !errors.is_empty() {
        return Err(format!(
            "Cleared {deleted} event(s), but encountered error: {}",
            errors[0]
        ));
    }

    Ok(deleted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::progression::SessionLogRecord;

    fn sample_lessons() -> Vec<FlattenedLesson> {
        vec![
            FlattenedLesson {
                index: 0,
                unit: 1,
                theme: "Unit 1: Hello".to_string(),
                week_number: 1,
                lesson_id: "opaque_1".to_string(),
                title: "Greeting".to_string(),
                lesson_type: "Speaking".to_string(),
                sub_points: vec!["TB pp. 21-26".to_string(), "Say hello politely".to_string()],
            },
            FlattenedLesson {
                index: 1,
                unit: 1,
                theme: "Unit 1: Hello".to_string(),
                week_number: 1,
                lesson_id: "opaque_2".to_string(),
                title: "Present Simple".to_string(),
                lesson_type: "Grammar".to_string(),
                sub_points: vec!["Affirmative, negative, questions".to_string()],
            },
        ]
    }

    #[test]
    fn color_id_and_hash_are_deterministic() {
        let c1 = deterministic_color_id("class-alpha");
        let c2 = deterministic_color_id("class-alpha");
        assert_eq!(c1, c2);
        let n: u32 = c1.parse().unwrap();
        assert!((1..=11).contains(&n));

        let h1 = compute_payload_hash("T", "D", "2026-12-28T08:30:00Z", "2026-12-28T09:25:00Z", "UTC", &c1);
        let h2 = compute_payload_hash("T", "D", "2026-12-28T08:30:00Z", "2026-12-28T09:25:00Z", "UTC", &c1);
        let h3 = compute_payload_hash("T2", "D", "2026-12-28T08:30:00Z", "2026-12-28T09:25:00Z", "UTC", &c1);
        assert_eq!(h1, h2);
        assert_ne!(h1, h3);
    }

    #[test]
    fn projection_handles_completed_today_overflow_and_holidays() {
        let tz: Tz = "UTC".parse().unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 28).unwrap(); // Monday
        let schedule = vec![
            ScheduleSlot {
                day: "Mon".to_string(),
                start_time: "08:30".to_string(),
                end_time: None,
            },
            ScheduleSlot {
                day: "Wed".to_string(),
                start_time: "10:00".to_string(),
                end_time: Some("11:00".to_string()),
            },
        ];
        // Holiday skips Wed Dec 30
        let holidays = vec![(
            NaiveDate::from_ymd_opt(2026, 12, 30).unwrap(),
            NaiveDate::from_ymd_opt(2026, 12, 30).unwrap(),
        )];
        let logs = vec![
            SessionLogRecord {
                id: "l1".into(),
                class_id: "c1".into(),
                session_date: "2026-12-28".into(),
                lesson_id: Some("opaque_1".into()),
                status: "completed".into(),
                custom_title: None,
                notes: None,
                created_at: "2026-12-28T08:35:00Z".into(),
            },
            SessionLogRecord {
                id: "l2".into(),
                class_id: "c1".into(),
                session_date: "2026-12-28".into(),
                lesson_id: Some("opaque_2".into()),
                status: "overflow".into(),
                custom_title: None,
                notes: None,
                created_at: "2026-12-28T09:00:00Z".into(),
            },
        ];
        let mut res_map = HashMap::new();
        res_map.insert("opaque_2".to_string(), vec!["Grammar Slides".to_string()]);

        let events = project_class_events(
            "c1",
            "TC-1",
            "common_core",
            "Al Massar",
            &schedule,
            &sample_lessons(),
            &logs,
            &holidays,
            &res_map,
            today,
            4,
            55,
            tz,
            "UTC",
        )
        .unwrap();

        assert_eq!(events.len(), 2);
        assert!(events[0].title.starts_with("✓ TC-1 — Greeting"));
        assert_eq!(events[0].session_date, "2026-12-28");
        assert_eq!(events[0].start_iso, "2026-12-28T08:30:00");
        assert_eq!(events[0].end_iso, "2026-12-28T09:25:00");
        assert!(events[0].description.contains("Target Points:\n• TB pp. 21-26\n• Say hello politely"));
        assert!(events[1].title.starts_with("[Carry-over] TC-1 — Present Simple"));
        assert_eq!(events[1].session_date, "2027-01-04");
        assert_eq!(events[1].start_iso, "2027-01-04T08:30:00");
        assert!(events[1].description.contains("Target Points:\n• Affirmative, negative, questions"));
        assert!(events[1].description.contains("Resources: Grammar Slides"));
        assert!(!events[1].description.contains("C:\\"));
    }

    #[test]
    fn reconciliation_preserves_past_rows_and_diffs_future() {
        let tz: Tz = "UTC".parse().unwrap();
        let make = |date: &str, hash: &str| DesiredEvent {
            sync_key: format!("c1|{date}|08:30"),
            class_id: "c1".into(),
            session_date: date.into(),
            start_time: "08:30".into(),
            lesson_id: Some("l1".into()),
            title: "T".into(),
            description: "D".into(),
            start_iso: format!("{date}T08:30:00+00:00"),
            end_iso: format!("{date}T09:25:00+00:00"),
            timezone: tz.name().into(),
            color_id: "1".into(),
            payload_hash: hash.into(),
        };

        let desired = vec![
            make("2026-12-28", "same"),
            make("2026-12-29", "changed_new"),
            make("2026-12-30", "brand_new"),
        ];
        let existing = vec![
            ExistingSyncRow {
                sync_key: "c1|2026-12-27|08:30".into(),
                session_date: "2026-12-27".into(), // past: must never be deleted
                google_event_id: "ev_past".into(),
                payload_hash: "old".into(),
            },
            ExistingSyncRow {
                sync_key: "c1|2026-12-28|08:30".into(),
                session_date: "2026-12-28".into(),
                google_event_id: "ev_same".into(),
                payload_hash: "same".into(),
            },
            ExistingSyncRow {
                sync_key: "c1|2026-12-29|08:30".into(),
                session_date: "2026-12-29".into(),
                google_event_id: "ev_upd".into(),
                payload_hash: "changed_old".into(),
            },
            ExistingSyncRow {
                sync_key: "c1|2027-01-05|08:30".into(),
                session_date: "2027-01-05".into(),
                google_event_id: "ev_stale".into(),
                payload_hash: "stale".into(),
            },
        ];

        let plan = plan_reconciliation(&desired, &existing, "2026-12-28");
        assert_eq!(plan.unchanged, 1);
        assert_eq!(plan.to_create.len(), 1);
        assert_eq!(plan.to_create[0].session_date, "2026-12-30");
        assert_eq!(plan.to_update.len(), 1);
        assert_eq!(plan.to_update[0].1, "ev_upd");
        assert_eq!(plan.to_delete.len(), 1);
        assert_eq!(plan.to_delete[0].google_event_id, "ev_stale");
    }
}
