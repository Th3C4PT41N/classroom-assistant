use chrono::Utc;
use quick_xml::events::Event;
use quick_xml::{Reader, XmlVersion};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{Manager, State};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::classes::StudentRecord;
use crate::db::DbState;
use crate::gradebook::{get_gradebook_in_conn, GradeColumnRecord};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarDetectedColumn {
    pub marker: String,
    pub col_letter: String,
    pub col_index: u32,
    pub label: String,
    pub absence_col: Option<String>,
    pub is_remarks: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarTemplateInfo {
    pub class_id: String,
    pub semester: i32,
    pub stored_path: String,
    pub original_filename: String,
    pub sheet_class_label: Option<String>,
    pub template_semester: Option<i32>,
    pub subject_code: Option<String>,
    pub track_code: Option<String>,
    pub student_count: i32,
    pub has_export_guid: bool,
    pub imported_at: String,
    pub semester_mismatch: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarColumnMapping {
    pub massar_marker: String,
    pub grade_column_ids: Vec<String>,
    pub combine_mode: String,
    pub overwrite_existing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarCellPreview {
    pub marker: String,
    pub template_value: Option<String>,
    pub computed_value: Option<String>,
    pub exported_value: Option<String>,
    pub action: String,
    pub used_count: usize,
    pub selected_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarRowPreview {
    pub row_number: u32,
    pub massar_id: String,
    pub massar_code: String,
    pub template_name: String,
    pub matched_student_id: Option<String>,
    pub matched_student_name: Option<String>,
    pub match_type: String,
    pub cells: Vec<MassarCellPreview>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarTemplatePreview {
    pub template: MassarTemplateInfo,
    pub detected_columns: Vec<MassarDetectedColumn>,
    pub mappings: Vec<MassarColumnMapping>,
    pub grade_columns: Vec<GradeColumnRecord>,
    pub students: Vec<StudentRecord>,
    pub rows: Vec<MassarRowPreview>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarRowOverride {
    pub row_number: u32,
    pub student_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassarExportSummary {
    pub written_cells: usize,
    pub kept_template_cells: usize,
    pub skipped_unmatched: usize,
    pub output_path: String,
}

#[derive(Debug, Clone)]
struct ParsedTemplateRow {
    row_number: u32,
    massar_id: String,
    massar_code: String,
    template_name: String,
    existing_values: HashMap<String, Option<String>>,
}

#[derive(Debug, Clone)]
struct ParsedTemplate {
    notes_cc_path: String,
    sheet_class_label: Option<String>,
    template_semester: Option<i32>,
    subject_code: Option<String>,
    track_code: Option<String>,
    has_export_guid: bool,
    detected_columns: Vec<MassarDetectedColumn>,
    rows: Vec<ParsedTemplateRow>,
    shared_strings_count: usize,
    _data_a2_value: Option<String>,
}

#[derive(Debug, Clone)]
enum CellPatch {
    Number(String),
    #[allow(dead_code)]
    SharedString(usize),
    Clear,
}

fn validate_semester(semester: i32) -> Result<(), String> {
    if semester != 1 && semester != 2 {
        return Err(format!("Invalid semester {semester} (expected 1 or 2)."));
    }
    Ok(())
}

fn col_letter_to_index(col: &str) -> u32 {
    let mut idx = 0_u32;
    for ch in col.bytes() {
        if ch.is_ascii_alphabetic() {
            idx = idx * 26 + ((ch.to_ascii_uppercase() - b'A') as u32 + 1);
        }
    }
    idx
}

fn index_to_col_letter(mut idx: u32) -> String {
    if idx == 0 {
        return String::new();
    }
    let mut buf = Vec::new();
    while idx > 0 {
        let rem = (idx - 1) % 26;
        buf.push((b'A' + rem as u8) as char);
        idx = (idx - 1) / 26;
    }
    buf.into_iter().rev().collect()
}

fn split_cell_ref(cell_ref: &str) -> Option<(String, u32)> {
    let split_at = cell_ref.find(|c: char| c.is_ascii_digit())?;
    let col = cell_ref[..split_at].to_ascii_uppercase();
    let row = cell_ref[split_at..].parse::<u32>().ok()?;
    if col.is_empty() {
        return None;
    }
    Some((col, row))
}

fn is_massar_marker(val: &str) -> bool {
    let t = val.trim();
    if t.len() < 3 || !t.starts_with('#') || !t.ends_with('#') {
        return false;
    }
    t[1..t.len() - 1].bytes().all(|b| b.is_ascii_digit())
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn decode_general_ref(name: &str) -> Option<String> {
    match name {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        _ if name.starts_with("#x") || name.starts_with("#X") => {
            u32::from_str_radix(&name[2..], 16)
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string())
        }
        _ if name.starts_with('#') => name[1..]
            .parse::<u32>()
            .ok()
            .and_then(char::from_u32)
            .map(|c| c.to_string()),
        _ => None,
    }
}

fn normalize_zip_path(target: &str) -> String {
    let trimmed = target.trim_start_matches('/');
    if trimmed.starts_with("xl/") {
        trimmed.to_string()
    } else {
        format!("xl/{trimmed}")
    }
}

fn read_zip_text<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    entry_name: &str,
) -> Result<Option<String>, String> {
    match archive.by_name(entry_name) {
        Ok(mut f) => {
            let mut s = String::new();
            f.read_to_string(&mut s)
                .map_err(|e| format!("Failed to read '{entry_name}' from workbook: {e}"))?;
            Ok(Some(s))
        }
        Err(zip::result::ZipError::FileNotFound) => Ok(None),
        Err(e) => Err(format!("Failed to open '{entry_name}' in workbook: {e}")),
    }
}

fn resolve_sheet_paths<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<(String, Option<String>), String> {
    let Some(workbook_xml) = read_zip_text(archive, "xl/workbook.xml")? else {
        return Ok(("xl/worksheets/sheet1.xml".to_string(), None));
    };

    let mut name_to_rid: HashMap<String, String> = HashMap::new();
    let mut reader = Reader::from_str(&workbook_xml);
    loop {
        match reader.read_event() {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == "sheet" => {
                let mut sheet_name = None;
                let mut rid = None;
                for attr in e.attributes().flatten() {
                    let key = attr.key.local_name();
                    let val = attr
                        .normalized_value(XmlVersion::Explicit1_0)
                        .map(|s| s.into_owned())
                        .unwrap_or_default();
                    if key.as_ref() == "name" {
                        sheet_name = Some(val);
                    } else if key.as_ref() == "id" {
                        rid = Some(val);
                    }
                }
                if let (Some(n), Some(r)) = (sheet_name, rid) {
                    name_to_rid.insert(n, r);
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Failed to parse xl/workbook.xml: {e}")),
            _ => {}
        }
    }

    let mut rid_to_target: HashMap<String, String> = HashMap::new();
    if let Some(rels_xml) = read_zip_text(archive, "xl/_rels/workbook.xml.rels")? {
        let mut r_reader = Reader::from_str(&rels_xml);
        loop {
            match r_reader.read_event() {
                Ok(Event::Empty(e)) | Ok(Event::Start(e))
                    if e.local_name().as_ref() == "Relationship" =>
                {
                    let mut id = None;
                    let mut target = None;
                    for attr in e.attributes().flatten() {
                        let key = attr.key.local_name();
                        let val = attr
                            .normalized_value(XmlVersion::Explicit1_0)
                            .map(|s| s.into_owned())
                            .unwrap_or_default();
                        if key.as_ref() == "Id" {
                            id = Some(val);
                        } else if key.as_ref() == "Target" {
                            target = Some(val);
                        }
                    }
                    if let (Some(i), Some(t)) = (id, target) {
                        rid_to_target.insert(i, normalize_zip_path(&t));
                    }
                }
                Ok(Event::Eof) => break,
                Err(e) => return Err(format!("Failed to parse workbook relationships: {e}")),
                _ => {}
            }
        }
    }

    let notes_path = name_to_rid
        .get("NotesCC")
        .and_then(|rid| rid_to_target.get(rid))
        .cloned()
        .unwrap_or_else(|| "xl/worksheets/sheet1.xml".to_string());

    let data_path = name_to_rid
        .get("Data")
        .and_then(|rid| rid_to_target.get(rid))
        .cloned();

    Ok((notes_path, data_path))
}

fn parse_shared_strings(xml: &str) -> Result<Vec<String>, String> {
    let mut strings = Vec::new();
    let mut reader = Reader::from_str(xml);
    let mut in_si = false;
    let mut in_t = false;
    let mut current = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                "si" => {
                    in_si = true;
                    current.clear();
                }
                "t" if in_si => in_t = true,
                _ => {}
            },
            Ok(Event::Empty(e)) => {
                if e.local_name().as_ref() == "si" {
                    strings.push(String::new());
                }
            }
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                "t" => in_t = false,
                "si" => {
                    in_si = false;
                    strings.push(std::mem::take(&mut current));
                }
                _ => {}
            },
            Ok(Event::Text(t)) if in_si && in_t => {
                current.push_str(&t);
            }
            Ok(Event::CData(c)) if in_si && in_t => {
                current.push_str(&c);
            }
            Ok(Event::GeneralRef(r)) if in_si && in_t => {
                if let Some(decoded) = decode_general_ref(&r) {
                    current.push_str(&decoded);
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Failed to parse xl/sharedStrings.xml: {e}")),
            _ => {}
        }
    }

    Ok(strings)
}

fn parse_sheet_cells(
    xml: &str,
    shared_strings: &[String],
) -> Result<HashMap<(u32, String), String>, String> {
    let mut cells: HashMap<(u32, String), String> = HashMap::new();
    let mut reader = Reader::from_str(xml);

    let mut current_ref: Option<(String, u32)> = None;
    let mut current_type = String::new();
    let mut in_v = false;
    let mut in_t = false;
    let mut current_val = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                "c" => {
                    let mut r_attr = None;
                    let mut t_attr = String::new();
                    for attr in e.attributes().flatten() {
                        match attr.key.local_name().as_ref() {
                            "r" => {
                                r_attr = attr
                                    .normalized_value(XmlVersion::Explicit1_0)
                                    .ok()
                                    .map(|s| s.into_owned());
                            }
                            "t" => {
                                t_attr = attr
                                    .normalized_value(XmlVersion::Explicit1_0)
                                    .map(|s| s.into_owned())
                                    .unwrap_or_default();
                            }
                            _ => {}
                        }
                    }
                    current_ref = r_attr.as_deref().and_then(split_cell_ref);
                    current_type = t_attr;
                    current_val.clear();
                }
                "v" if current_ref.is_some() => {
                    in_v = true;
                    current_val.clear();
                }
                "t" if current_ref.is_some() && current_type == "inlineStr" => {
                    in_t = true;
                }
                _ => {}
            },
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                "v" => in_v = false,
                "t" => in_t = false,
                "c" => {
                    if let Some((col, row)) = current_ref.take() {
                        let resolved = if current_type == "s" {
                            current_val
                                .trim()
                                .parse::<usize>()
                                .ok()
                                .and_then(|idx| shared_strings.get(idx))
                                .cloned()
                                .unwrap_or_default()
                        } else {
                            std::mem::take(&mut current_val)
                        };
                        if !resolved.is_empty() {
                            cells.insert((row, col), resolved);
                        }
                    }
                    current_type.clear();
                    current_val.clear();
                }
                _ => {}
            },
            Ok(Event::Text(t)) if in_v || in_t => {
                current_val.push_str(&t);
            }
            Ok(Event::GeneralRef(r)) if in_v || in_t => {
                if let Some(decoded) = decode_general_ref(&r) {
                    current_val.push_str(&decoded);
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("Failed to parse worksheet XML: {e}")),
            _ => {}
        }
    }

    Ok(cells)
}

fn parse_massar_xlsx(path: &Path) -> Result<ParsedTemplate, String> {
    let file = File::open(path)
        .map_err(|e| format!("Failed to open Massar template '{}': {e}", path.display()))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Invalid .xlsx ZIP archive '{}': {e}", path.display()))?;

    let (notes_cc_path, data_path) = resolve_sheet_paths(&mut archive)?;

    let shared_strings = match read_zip_text(&mut archive, "xl/sharedStrings.xml")? {
        Some(xml) => parse_shared_strings(&xml)?,
        None => Vec::new(),
    };

    let notes_xml = read_zip_text(&mut archive, &notes_cc_path)?
        .ok_or_else(|| format!("Worksheet '{notes_cc_path}' not found inside template."))?;
    let cells = parse_sheet_cells(&notes_xml, &shared_strings)?;

    let data_a2_value = if let Some(dp) = data_path {
        if let Some(d_xml) = read_zip_text(&mut archive, &dp)? {
            let d_cells = parse_sheet_cells(&d_xml, &shared_strings).unwrap_or_default();
            d_cells.get(&(2, "A".to_string())).cloned()
        } else {
            None
        }
    } else {
        None
    };

    let has_export_guid = cells
        .get(&(5, "E".to_string()))
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    let template_semester = cells.get(&(5, "G".to_string())).and_then(|s| {
        let t = s.trim();
        t.parse::<i32>()
            .ok()
            .or_else(|| t.parse::<f64>().ok().map(|f| f.round() as i32))
    });

    let subject_code = cells
        .get(&(5, "K".to_string()))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let track_code = cells
        .get(&(5, "O".to_string()))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let sheet_class_label = cells
        .get(&(9, "I".to_string()))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // Dynamically detect hidden row 15 markers matching #\d+#
    let mut detected_columns: Vec<MassarDetectedColumn> = Vec::new();
    for ((row, col), val) in &cells {
        if *row == 15 && is_massar_marker(val) {
            let marker = val.trim().to_string();
            let col_index = col_letter_to_index(col);
            let label = cells
                .get(&(16, col.clone()))
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let next_col = index_to_col_letter(col_index + 1);
            let absence_col = cells
                .get(&(17, next_col.clone()))
                .filter(|s| s.trim().contains("التغيب"))
                .map(|_| next_col);
            detected_columns.push(MassarDetectedColumn {
                is_remarks: marker == "#100#",
                marker,
                col_letter: col.clone(),
                col_index,
                label,
                absence_col,
            });
        }
    }
    detected_columns.sort_by_key(|c| c.col_index);

    if detected_columns.is_empty() {
        return Err(
            "No Massar column markers (#1#, #2#, #4#, etc.) found in hidden row 15 of NotesCC."
                .to_string(),
        );
    }

    // Collect student rows starting at row 18 while B or C is non-empty
    let mut candidate_rows: Vec<u32> = cells
        .keys()
        .filter(|(r, c)| *r >= 18 && (c == "B" || c == "C"))
        .map(|(r, _)| *r)
        .collect();
    candidate_rows.sort_unstable();
    candidate_rows.dedup();

    let mut rows = Vec::new();
    for r in candidate_rows {
        let massar_id = cells
            .get(&(r, "B".to_string()))
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let massar_code = cells
            .get(&(r, "C".to_string()))
            .map(|s| s.trim().to_ascii_uppercase())
            .unwrap_or_default();
        if massar_id.is_empty() && massar_code.is_empty() {
            continue;
        }
        let template_name = cells
            .get(&(r, "D".to_string()))
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        let mut existing_values = HashMap::new();
        for col in &detected_columns {
            let v = cells
                .get(&(r, col.col_letter.clone()))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            existing_values.insert(col.marker.clone(), v);
        }
        rows.push(ParsedTemplateRow {
            row_number: r,
            massar_id,
            massar_code,
            template_name,
            existing_values,
        });
    }

    Ok(ParsedTemplate {
        notes_cc_path,
        sheet_class_label,
        template_semester,
        subject_code,
        track_code,
        has_export_guid,
        detected_columns,
        rows,
        shared_strings_count: shared_strings.len(),
        _data_a2_value: data_a2_value,
    })
}

pub fn round_half_to_even_2(val: f64) -> f64 {
    let r = (val * 100.0).round_ties_even() / 100.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

pub fn format_excel_number(val: f64) -> String {
    let clamped = val.clamp(0.0, 20.0);
    let rounded = round_half_to_even_2(clamped);
    let s = format!("{:.2}", rounded);
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "-0" {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn compute_combined_score(
    selected_cols: &[&GradeColumnRecord],
    student_grades: &HashMap<&str, f64>,
    combine_mode: &str,
) -> (Option<f64>, usize, usize) {
    let valid_cols: Vec<&&GradeColumnRecord> = selected_cols
        .iter()
        .filter(|c| c.max_score.is_finite() && c.max_score > 0.0)
        .collect();
    if valid_cols.is_empty() {
        return (None, 0, 0);
    }

    if combine_mode == "single" {
        let col = valid_cols[0];
        return match student_grades.get(col.id.as_str()).copied() {
            Some(score) => {
                let norm = ((score / col.max_score) * 20.0).clamp(0.0, 20.0);
                (Some(round_half_to_even_2(norm)), 1, 1)
            }
            None => (None, 0, 1),
        };
    }

    let selected_count = valid_cols.len();
    let mut norms: Vec<(f64, f64)> = Vec::new();
    for col in valid_cols {
        if let Some(score) = student_grades.get(col.id.as_str()).copied() {
            let norm = (score / col.max_score) * 20.0;
            norms.push((norm, col.weight.max(0.0)));
        }
    }

    let used_count = norms.len();
    if used_count == 0 {
        return (None, 0, selected_count);
    }

    let raw = if combine_mode == "avg_weighted" {
        let w_den: f64 = norms.iter().map(|(_, w)| *w).sum();
        if w_den > 0.0 {
            let w_num: f64 = norms.iter().map(|(n, w)| n * w).sum();
            w_num / w_den
        } else {
            norms.iter().map(|(n, _)| *n).sum::<f64>() / (used_count as f64)
        }
    } else {
        norms.iter().map(|(n, _)| *n).sum::<f64>() / (used_count as f64)
    };

    (
        Some(round_half_to_even_2(raw.clamp(0.0, 20.0))),
        used_count,
        selected_count,
    )
}

fn build_default_mappings(
    detected_columns: &[MassarDetectedColumn],
    grade_columns: &[GradeColumnRecord],
) -> Vec<MassarColumnMapping> {
    let mut mappings = Vec::new();
    for col in detected_columns {
        let (ids, mode) = match col.marker.as_str() {
            "#1#" => {
                let quiz_ids: Vec<String> = grade_columns
                    .iter()
                    .filter(|gc| {
                        let lower = gc.name.to_lowercase();
                        lower.contains("quiz")
                            && gc.system_role.as_deref() != Some("extra")
                            && !lower.contains("global")
                    })
                    .map(|gc| gc.id.clone())
                    .collect();
                (quiz_ids, "avg_equal".to_string())
            }
            "#2#" => {
                let global_id = grade_columns
                    .iter()
                    .find(|gc| gc.name.to_lowercase().contains("global"))
                    .or_else(|| {
                        grade_columns.iter().find(|gc| {
                            let lower = gc.name.to_lowercase();
                            lower.contains("exam") && !lower.contains("quiz")
                        })
                    })
                    .map(|gc| gc.id.clone());
                (global_id.into_iter().collect(), "single".to_string())
            }
            "#4#" => {
                let extra_id = grade_columns
                    .iter()
                    .find(|gc| gc.system_role.as_deref() == Some("extra"))
                    .or_else(|| {
                        grade_columns.iter().find(|gc| {
                            let lower = gc.name.to_lowercase();
                            lower.contains("participation") || lower.contains("extra")
                        })
                    })
                    .map(|gc| gc.id.clone());
                (extra_id.into_iter().collect(), "single".to_string())
            }
            _ => (Vec::new(), "single".to_string()),
        };

        mappings.push(MassarColumnMapping {
            massar_marker: col.marker.clone(),
            grade_column_ids: ids,
            combine_mode: mode,
            overwrite_existing: false,
        });
    }
    mappings
}

fn load_saved_mappings(
    conn: &Connection,
    class_id: &str,
    semester: i32,
) -> Result<Vec<MassarColumnMapping>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT massar_marker, grade_column_ids_json, combine_mode, COALESCE(overwrite_existing, 0)
             FROM massar_column_mappings
             WHERE class_id = ?1 AND semester = ?2",
        )
        .map_err(|e| format!("Failed to prepare massar mappings query: {e}"))?;
    let rows = stmt
        .query_map(params![class_id, semester], |r| {
            let ids_json: String = r.get(1)?;
            let ids: Vec<String> = serde_json::from_str(&ids_json).unwrap_or_default();
            let ow: i32 = r.get(3)?;
            Ok(MassarColumnMapping {
                massar_marker: r.get(0)?,
                grade_column_ids: ids,
                combine_mode: r.get(2)?,
                overwrite_existing: ow != 0,
            })
        })
        .map_err(|e| format!("Failed to query massar mappings: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read massar mappings: {e}"))?;
    Ok(rows)
}

fn resolve_effective_mappings(
    conn: &Connection,
    class_id: &str,
    semester: i32,
    detected_columns: &[MassarDetectedColumn],
    grade_columns: &[GradeColumnRecord],
) -> Result<Vec<MassarColumnMapping>, String> {
    let saved = load_saved_mappings(conn, class_id, semester)?;
    if saved.is_empty() {
        return Ok(build_default_mappings(detected_columns, grade_columns));
    }

    let valid_col_ids: HashSet<&str> = grade_columns.iter().map(|c| c.id.as_str()).collect();
    let saved_map: HashMap<String, MassarColumnMapping> = saved
        .into_iter()
        .map(|m| (m.massar_marker.clone(), m))
        .collect();
    let defaults = build_default_mappings(detected_columns, grade_columns);
    let default_map: HashMap<String, MassarColumnMapping> = defaults
        .into_iter()
        .map(|m| (m.massar_marker.clone(), m))
        .collect();

    Ok(detected_columns
        .iter()
        .map(|dc| {
            if let Some(mut m) = saved_map.get(&dc.marker).cloned() {
                m.grade_column_ids
                    .retain(|id| valid_col_ids.contains(id.as_str()));
                m
            } else {
                default_map
                    .get(&dc.marker)
                    .cloned()
                    .unwrap_or(MassarColumnMapping {
                        massar_marker: dc.marker.clone(),
                        grade_column_ids: Vec::new(),
                        combine_mode: "single".to_string(),
                        overwrite_existing: false,
                    })
            }
        })
        .collect())
}

fn normalize_name(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn match_students(
    template_rows: &[ParsedTemplateRow],
    students: &[StudentRecord],
    overrides: &HashMap<u32, Option<String>>,
) -> Vec<(Option<String>, String)> {
    let mut results: Vec<(Option<String>, String)> =
        vec![(None, "unmatched".to_string()); template_rows.len()];
    let mut used_students: HashSet<String> = HashSet::new();

    // Apply explicit overrides first
    let student_id_set: HashSet<&str> = students.iter().map(|s| s.id.as_str()).collect();
    for (idx, row) in template_rows.iter().enumerate() {
        if let Some(ov) = overrides.get(&row.row_number) {
            if let Some(sid) = ov {
                if student_id_set.contains(sid.as_str()) {
                    results[idx] = (Some(sid.clone()), "manual".to_string());
                    used_students.insert(sid.clone());
                } else {
                    results[idx] = (None, "unmatched".to_string());
                }
            } else {
                results[idx] = (None, "unmatched".to_string());
            }
        }
    }

    // Pass 1: exact_code
    for (idx, row) in template_rows.iter().enumerate() {
        if overrides.contains_key(&row.row_number) || row.massar_code.is_empty() {
            continue;
        }
        if let Some(st) = students.iter().find(|s| {
            !used_students.contains(&s.id)
                && s.massar_code
                    .as_deref()
                    .map(|c| c.trim().to_ascii_uppercase())
                    .as_deref()
                    == Some(row.massar_code.as_str())
        }) {
            results[idx] = (Some(st.id.clone()), "exact_code".to_string());
            used_students.insert(st.id.clone());
        }
    }

    // Pass 2: exact_name
    for (idx, row) in template_rows.iter().enumerate() {
        if overrides.contains_key(&row.row_number)
            || results[idx].0.is_some()
            || row.template_name.is_empty()
        {
            continue;
        }
        let target_norm = normalize_name(&row.template_name);
        if let Some(st) = students
            .iter()
            .find(|s| !used_students.contains(&s.id) && normalize_name(&s.full_name) == target_norm)
        {
            results[idx] = (Some(st.id.clone()), "exact_name".to_string());
            used_students.insert(st.id.clone());
        }
    }

    // Pass 3: by_order (1-based position matching roster_order)
    for (idx, row) in template_rows.iter().enumerate() {
        if overrides.contains_key(&row.row_number) || results[idx].0.is_some() {
            continue;
        }
        let pos = (idx + 1) as i32;
        if let Some(st) = students
            .iter()
            .find(|s| !used_students.contains(&s.id) && s.roster_order == pos)
        {
            results[idx] = (Some(st.id.clone()), "by_order".to_string());
            used_students.insert(st.id.clone());
        }
    }

    results
}

fn build_preview_rows(
    parsed: &ParsedTemplate,
    mappings: &[MassarColumnMapping],
    grade_columns: &[GradeColumnRecord],
    students: &[StudentRecord],
    grade_lookup: &HashMap<&str, HashMap<&str, f64>>,
    overrides: &HashMap<u32, Option<String>>,
) -> Vec<MassarRowPreview> {
    let matches = match_students(&parsed.rows, students, overrides);
    let col_map: HashMap<&str, &GradeColumnRecord> =
        grade_columns.iter().map(|c| (c.id.as_str(), c)).collect();
    let student_map: HashMap<&str, &StudentRecord> =
        students.iter().map(|s| (s.id.as_str(), s)).collect();
    let mapping_map: HashMap<&str, &MassarColumnMapping> = mappings
        .iter()
        .map(|m| (m.massar_marker.as_str(), m))
        .collect();

    parsed
        .rows
        .iter()
        .enumerate()
        .map(|(idx, row)| {
            let (matched_id, match_type) = matches[idx].clone();
            let matched_name = matched_id
                .as_deref()
                .and_then(|id| student_map.get(id))
                .map(|s| s.full_name.clone());
            let st_grades = matched_id
                .as_deref()
                .and_then(|id| grade_lookup.get(id));

            let cells = parsed
                .detected_columns
                .iter()
                .map(|dc| {
                    let tpl_val = row
                        .existing_values
                        .get(&dc.marker)
                        .cloned()
                        .flatten();
                    let Some(mapping) = mapping_map.get(dc.marker.as_str()) else {
                        return MassarCellPreview {
                            marker: dc.marker.clone(),
                            exported_value: tpl_val.clone(),
                            template_value: tpl_val,
                            computed_value: None,
                            action: "unmapped".to_string(),
                            used_count: 0,
                            selected_count: 0,
                        };
                    };

                    if mapping.grade_column_ids.is_empty() || dc.is_remarks {
                        return MassarCellPreview {
                            marker: dc.marker.clone(),
                            exported_value: tpl_val.clone(),
                            template_value: tpl_val,
                            computed_value: None,
                            action: "unmapped".to_string(),
                            used_count: 0,
                            selected_count: 0,
                        };
                    }

                    let selected_cols: Vec<&GradeColumnRecord> = mapping
                        .grade_column_ids
                        .iter()
                        .filter_map(|id| col_map.get(id.as_str()).copied())
                        .collect();

                    let (computed_num, used_count, selected_count) = match st_grades {
                        Some(gm) => {
                            compute_combined_score(&selected_cols, gm, &mapping.combine_mode)
                        }
                        None => (None, 0, selected_cols.len()),
                    };

                    match computed_num {
                        Some(num) => {
                            let formatted = format_excel_number(num);
                            MassarCellPreview {
                                marker: dc.marker.clone(),
                                template_value: tpl_val,
                                computed_value: Some(formatted.clone()),
                                exported_value: Some(formatted),
                                action: "write".to_string(),
                                used_count,
                                selected_count,
                            }
                        }
                        None => {
                            if mapping.overwrite_existing && matched_id.is_some() {
                                MassarCellPreview {
                                    marker: dc.marker.clone(),
                                    template_value: tpl_val,
                                    computed_value: None,
                                    exported_value: None,
                                    action: "clear".to_string(),
                                    used_count,
                                    selected_count,
                                }
                            } else {
                                MassarCellPreview {
                                    marker: dc.marker.clone(),
                                    exported_value: tpl_val.clone(),
                                    template_value: tpl_val,
                                    computed_value: None,
                                    action: "keep".to_string(),
                                    used_count,
                                    selected_count,
                                }
                            }
                        }
                    }
                })
                .collect();

            MassarRowPreview {
                row_number: row.row_number,
                massar_id: row.massar_id.clone(),
                massar_code: row.massar_code.clone(),
                template_name: row.template_name.clone(),
                matched_student_id: matched_id,
                matched_student_name: matched_name,
                match_type,
                cells,
            }
        })
        .collect()
}

fn extract_attr(tag_slice: &str, attr_name: &str) -> Option<String> {
    let needle = format!("{attr_name}=\"");
    if let Some(pos) = tag_slice.find(&needle) {
        let start = pos + needle.len();
        let rest = &tag_slice[start..];
        let end = rest.find('"')?;
        return Some(rest[..end].to_string());
    }
    let sq_needle = format!("{attr_name}='");
    if let Some(pos) = tag_slice.find(&sq_needle) {
        let start = pos + sq_needle.len();
        let rest = &tag_slice[start..];
        let end = rest.find('\'')?;
        return Some(rest[..end].to_string());
    }
    None
}

fn format_patched_cell(col_letter: &str, row_num: u32, style: Option<&str>, patch: &CellPatch) -> String {
    let s_attr = style
        .map(|s| format!(" s=\"{s}\""))
        .unwrap_or_default();
    match patch {
        CellPatch::Number(num) => format!("<c r=\"{col_letter}{row_num}\"{s_attr}><v>{num}</v></c>"),
        CellPatch::SharedString(idx) => {
            format!("<c r=\"{col_letter}{row_num}\"{s_attr} t=\"s\"><v>{idx}</v></c>")
        }
        CellPatch::Clear => format!("<c r=\"{col_letter}{row_num}\"{s_attr}/>"),
    }
}

fn patch_row_inner(
    inner: &str,
    row_num: u32,
    row_patches: &HashMap<String, CellPatch>,
    fallback_styles: &HashMap<String, String>,
) -> Result<String, String> {
    let mut cells: BTreeMap<u32, (String, Option<String>, String)> = BTreeMap::new();
    let mut reader = Reader::from_str(inner);
    let mut pos_before = 0_usize;

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Empty(e)) if e.local_name().as_ref() == "c" => {
                let ev_end = reader.buffer_position() as usize;
                let raw = inner[ev_start..ev_end].to_string();
                if let Some(r) = extract_attr(&raw, "r") {
                    if let Some((col, _)) = split_cell_ref(&r) {
                        let style = extract_attr(&raw, "s");
                        cells.insert(col_letter_to_index(&col), (col, style, raw));
                    }
                }
            }
            Ok(Event::Start(e)) if e.local_name().as_ref() == "c" => {
                let open_slice = &inner[ev_start..reader.buffer_position() as usize];
                let r = extract_attr(open_slice, "r");
                let style = extract_attr(open_slice, "s");
                let mut depth = 1_usize;
                let mut cell_end = reader.buffer_position() as usize;
                while depth > 0 {
                    match reader.read_event() {
                        Ok(Event::Start(ie)) if ie.local_name().as_ref() == "c" => depth += 1,
                        Ok(Event::End(ie)) if ie.local_name().as_ref() == "c" => {
                            depth -= 1;
                            cell_end = reader.buffer_position() as usize;
                        }
                        Ok(Event::Eof) => {
                            return Err(format!("Unclosed <c> tag inside row {row_num}."));
                        }
                        Err(err) => {
                            return Err(format!("XML parse error inside row {row_num}: {err}"));
                        }
                        _ => {}
                    }
                }
                let raw = inner[ev_start..cell_end].to_string();
                if let Some(r_str) = r {
                    if let Some((col, _)) = split_cell_ref(&r_str) {
                        cells.insert(col_letter_to_index(&col), (col, style, raw));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML parse error in row {row_num}: {e}")),
            _ => {}
        }
        pos_before = ev_start;
    }
    let _ = pos_before;

    for (col_letter, patch) in row_patches {
        let col_idx = col_letter_to_index(col_letter);
        let orig_style = cells
            .get(&col_idx)
            .and_then(|(_, s, _)| s.clone())
            .or_else(|| fallback_styles.get(col_letter).cloned());
        let patched_xml = format_patched_cell(col_letter, row_num, orig_style.as_deref(), patch);
        cells.insert(col_idx, (col_letter.clone(), orig_style, patched_xml));
    }

    let mut out = String::with_capacity(inner.len() + 64);
    for (_, (_, _, raw)) in cells {
        out.push_str(&raw);
    }
    Ok(out)
}

fn collect_fallback_styles(xml: &str) -> HashMap<String, String> {
    let mut styles: HashMap<String, String> = HashMap::new();
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) if e.local_name().as_ref() == "c" => {
                let mut r_val = None;
                let mut s_val = None;
                for attr in e.attributes().flatten() {
                    match attr.key.local_name().as_ref() {
                        "r" => {
                            r_val = attr
                                .normalized_value(XmlVersion::Explicit1_0)
                                .ok()
                                .map(|s| s.into_owned());
                        }
                        "s" => {
                            s_val = attr
                                .normalized_value(XmlVersion::Explicit1_0)
                                .ok()
                                .map(|s| s.into_owned());
                        }
                        _ => {}
                    }
                }
                if let (Some(r), Some(s)) = (r_val, s_val) {
                    if let Some((col, row)) = split_cell_ref(&r) {
                        if row >= 18 {
                            styles.entry(col).or_insert(s);
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
    }
    styles
}

fn patch_worksheet_xml(
    original_xml: &str,
    patches: &HashMap<(u32, String), CellPatch>,
) -> Result<String, String> {
    if patches.is_empty() {
        return Ok(original_xml.to_string());
    }

    let mut patches_by_row: HashMap<u32, HashMap<String, CellPatch>> = HashMap::new();
    for ((row, col), patch) in patches {
        if *row < 18 {
            continue; // Never patch rows 1–17
        }
        patches_by_row
            .entry(*row)
            .or_default()
            .insert(col.clone(), patch.clone());
    }

    let fallback_styles = collect_fallback_styles(original_xml);
    let mut reader = Reader::from_str(original_xml);
    let mut out = String::with_capacity(original_xml.len() + 512);
    let mut last_copied = 0_usize;

    loop {
        let ev_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Ok(Event::Start(e)) if e.local_name().as_ref() == "row" => {
                let open_end = reader.buffer_position() as usize;
                let open_tag = &original_xml[ev_start..open_end];
                let row_num = extract_attr(open_tag, "r").and_then(|s| s.parse::<u32>().ok());

                if let Some(rn) = row_num {
                    if let Some(row_patches) = patches_by_row.get(&rn) {
                        // Find matching </row>
                        let (end_tag_start, end_tag_end) = loop {
                            let s = reader.buffer_position() as usize;
                            match reader.read_event() {
                                Ok(Event::End(ie)) if ie.local_name().as_ref() == "row" => {
                                    break (s, reader.buffer_position() as usize);
                                }
                                Ok(Event::Eof) => {
                                    return Err(format!("Unclosed <row r=\"{rn}\"> tag."));
                                }
                                Err(err) => {
                                    return Err(format!("XML parse error in worksheet: {err}"));
                                }
                                _ => {}
                            }
                        };

                        out.push_str(&original_xml[last_copied..open_end]);
                        let inner = &original_xml[open_end..end_tag_start];
                        let patched_inner =
                            patch_row_inner(inner, rn, row_patches, &fallback_styles)?;
                        out.push_str(&patched_inner);
                        out.push_str(&original_xml[end_tag_start..end_tag_end]);
                        last_copied = end_tag_end;
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML parse error while patching worksheet: {e}")),
            _ => {}
        }
    }

    out.push_str(&original_xml[last_copied..]);
    Ok(out)
}

fn replace_sst_count_attr(sst_open: &str, attr_name: &str, add_delta: usize) -> String {
    let needle = format!("{attr_name}=\"");
    if let Some(pos) = sst_open.find(&needle) {
        let start = pos + needle.len();
        if let Some(end_rel) = sst_open[start..].find('"') {
            if let Ok(cur) = sst_open[start..start + end_rel].parse::<usize>() {
                let updated = cur + add_delta;
                return format!(
                    "{}{updated}{}",
                    &sst_open[..start],
                    &sst_open[start + end_rel..]
                );
            }
        }
    }
    sst_open.to_string()
}

fn patch_shared_strings_xml(original_xml: &str, additions: &[String]) -> Result<String, String> {
    if additions.is_empty() {
        return Ok(original_xml.to_string());
    }
    let Some(sst_start) = original_xml.find("<sst") else {
        return Err("xl/sharedStrings.xml missing <sst> root element.".to_string());
    };
    let Some(sst_gt_rel) = original_xml[sst_start..].find('>') else {
        return Err("Malformed <sst> tag in xl/sharedStrings.xml.".to_string());
    };
    let sst_end = sst_start + sst_gt_rel + 1;
    let sst_open = &original_xml[sst_start..sst_end];
    let updated_open = replace_sst_count_attr(
        &replace_sst_count_attr(sst_open, "count", additions.len()),
        "uniqueCount",
        additions.len(),
    );

    let Some(close_pos) = original_xml.rfind("</sst>") else {
        return Err("xl/sharedStrings.xml missing closing </sst> tag.".to_string());
    };

    let mut inserted = String::new();
    for text in additions {
        let preserve = text.starts_with(char::is_whitespace)
            || text.ends_with(char::is_whitespace)
            || text.contains('\n')
            || text.contains('\r')
            || text.contains('\t');
        let escaped = xml_escape(text);
        if preserve {
            inserted.push_str(&format!("<si><t xml:space=\"preserve\">{escaped}</t></si>"));
        } else {
            inserted.push_str(&format!("<si><t>{escaped}</t></si>"));
        }
    }

    let mut out = String::with_capacity(original_xml.len() + inserted.len() + 32);
    out.push_str(&original_xml[..sst_start]);
    out.push_str(&updated_open);
    out.push_str(&original_xml[sst_end..close_pos]);
    out.push_str(&inserted);
    out.push_str(&original_xml[close_pos..]);
    Ok(out)
}

fn write_patched_xlsx(
    template_path: &Path,
    destination_path: &Path,
    notes_cc_path: &str,
    patches: &HashMap<(u32, String), CellPatch>,
    sst_additions: &[String],
) -> Result<(), String> {
    let tpl_file = File::open(template_path)
        .map_err(|e| format!("Failed to open stored template: {e}"))?;
    let mut archive =
        ZipArchive::new(tpl_file).map_err(|e| format!("Failed to read template ZIP: {e}"))?;
    let original_entry_count = archive.len();

    let patched_notes = {
        let xml = read_zip_text(&mut archive, notes_cc_path)?
            .ok_or_else(|| format!("Worksheet '{notes_cc_path}' missing in template."))?;
        patch_worksheet_xml(&xml, patches)?
    };

    let patched_sst = if !sst_additions.is_empty() {
        let xml = read_zip_text(&mut archive, "xl/sharedStrings.xml")?
            .ok_or_else(|| "xl/sharedStrings.xml missing in template.".to_string())?;
        Some(patch_shared_strings_xml(&xml, sst_additions)?)
    } else {
        None
    };

    let parent = destination_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let tmp_path = parent.join(format!(".massar_tmp_{}.xlsx", Uuid::new_v4()));

    {
        let out_file = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temporary export file: {e}"))?;
        let mut writer = ZipWriter::new(out_file);

        for i in 0..archive.len() {
            let file = archive
                .by_index(i)
                .map_err(|e| format!("Failed to read template ZIP entry #{i}: {e}"))?;
            let name = file.name().to_string();
            let method = file.compression();

            if name == notes_cc_path {
                drop(file);
                let opts = SimpleFileOptions::default().compression_method(if method == CompressionMethod::Stored {
                    CompressionMethod::Stored
                } else {
                    CompressionMethod::Deflated
                });
                writer
                    .start_file(&name, opts)
                    .map_err(|e| format!("Failed to start '{name}' in export ZIP: {e}"))?;
                writer
                    .write_all(patched_notes.as_bytes())
                    .map_err(|e| format!("Failed to write patched worksheet: {e}"))?;
            } else if name == "xl/sharedStrings.xml" && patched_sst.is_some() {
                drop(file);
                let opts = SimpleFileOptions::default().compression_method(if method == CompressionMethod::Stored {
                    CompressionMethod::Stored
                } else {
                    CompressionMethod::Deflated
                });
                writer
                    .start_file(&name, opts)
                    .map_err(|e| format!("Failed to start '{name}' in export ZIP: {e}"))?;
                if let Some(ref sst_xml) = patched_sst {
                    writer
                        .write_all(sst_xml.as_bytes())
                        .map_err(|e| format!("Failed to write patched sharedStrings.xml: {e}"))?;
                }
            } else {
                writer
                    .raw_copy_file(file)
                    .map_err(|e| format!("Failed to copy ZIP entry '{name}' verbatim: {e}"))?;
            }
        }

        writer
            .finish()
            .map_err(|e| format!("Failed to finalize export ZIP: {e}"))?;
    }

    // Verify written archive opens cleanly and preserves exact entry count
    {
        let check_file = File::open(&tmp_path)
            .map_err(|e| format!("Failed to reopen export file for verification: {e}"))?;
        let check_archive = ZipArchive::new(check_file)
            .map_err(|e| format!("Exported file failed ZIP verification: {e}"))?;
        if check_archive.len() != original_entry_count {
            let _ = std::fs::remove_file(&tmp_path);
            return Err("Exported ZIP entry count mismatch; aborting save.".to_string());
        }
    }

    if destination_path.exists() {
        std::fs::remove_file(destination_path)
            .map_err(|e| format!("Failed to replace existing file at destination: {e}"))?;
    }
    std::fs::rename(&tmp_path, destination_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("Failed to move verified export to destination: {e}")
    })?;

    Ok(())
}

fn load_template_record(
    conn: &Connection,
    class_id: &str,
    semester: i32,
) -> Result<Option<(String, String, String)>, String> {
    conn.query_row(
        "SELECT stored_path, original_filename, imported_at
         FROM massar_templates
         WHERE class_id = ?1 AND semester = ?2",
        params![class_id, semester],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
    .map_err(|e| format!("Failed to read massar template record: {e}"))
}

fn build_template_info(
    class_id: &str,
    semester: i32,
    stored_path: String,
    original_filename: String,
    imported_at: String,
    parsed: &ParsedTemplate,
) -> MassarTemplateInfo {
    let semester_mismatch = parsed
        .template_semester
        .map(|s| s != semester)
        .unwrap_or(false);
    MassarTemplateInfo {
        class_id: class_id.to_string(),
        semester,
        stored_path,
        original_filename,
        sheet_class_label: parsed.sheet_class_label.clone(),
        template_semester: parsed.template_semester,
        subject_code: parsed.subject_code.clone(),
        track_code: parsed.track_code.clone(),
        student_count: parsed.rows.len() as i32,
        has_export_guid: parsed.has_export_guid,
        imported_at,
        semester_mismatch,
    }
}

fn save_mappings_in_conn(
    conn: &mut Connection,
    class_id: &str,
    semester: i32,
    mappings: &[MassarColumnMapping],
) -> Result<(), String> {
    validate_semester(semester)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start mappings transaction: {e}"))?;

    for m in mappings {
        let mode = match m.combine_mode.as_str() {
            "single" | "avg_equal" | "avg_weighted" => m.combine_mode.as_str(),
            _ => "avg_equal",
        };
        let ids_json = serde_json::to_string(&m.grade_column_ids)
            .map_err(|e| format!("Failed to serialize grade column ids: {e}"))?;
        tx.execute(
            "INSERT INTO massar_column_mappings
                (class_id, semester, massar_marker, grade_column_ids_json, combine_mode, overwrite_existing)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(class_id, semester, massar_marker) DO UPDATE SET
                grade_column_ids_json = excluded.grade_column_ids_json,
                combine_mode = excluded.combine_mode,
                overwrite_existing = excluded.overwrite_existing",
            params![
                class_id,
                semester,
                m.massar_marker,
                ids_json,
                mode,
                if m.overwrite_existing { 1 } else { 0 }
            ],
        )
        .map_err(|e| format!("Failed to save mapping for '{}': {e}", m.massar_marker))?;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit massar mappings: {e}"))
}

fn save_student_links_in_conn(
    conn: &mut Connection,
    links: &[(String, String)],
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start student link transaction: {e}"))?;
    for (student_id, code) in links {
        let norm_code = code.trim().to_ascii_uppercase();
        if norm_code.is_empty() {
            continue;
        }
        tx.execute(
            "UPDATE students SET massar_code = ?1 WHERE id = ?2",
            params![norm_code, student_id],
        )
        .map_err(|e| format!("Failed to save Massar code for student '{student_id}': {e}"))?;
    }
    tx.commit()
        .map_err(|e| format!("Failed to commit student Massar links: {e}"))
}

fn export_massar_in_conn(
    conn: &mut Connection,
    class_id: &str,
    semester: i32,
    destination_path: &Path,
    row_overrides: &[MassarRowOverride],
    column_mappings: &[MassarColumnMapping],
    persist_links: bool,
) -> Result<MassarExportSummary, String> {
    validate_semester(semester)?;
    let (stored_path, _orig_name, _imported_at) = load_template_record(conn, class_id, semester)?
        .ok_or_else(|| "No Massar template imported for this class and semester.".to_string())?;
    let template_path = PathBuf::from(&stored_path);
    let parsed = parse_massar_xlsx(&template_path)?;
    let gb = get_gradebook_in_conn(conn, class_id, semester)?;

    // Save the latest column mappings used for export
    if !column_mappings.is_empty() {
        save_mappings_in_conn(conn, class_id, semester, column_mappings)?;
    }
    let effective_mappings = if column_mappings.is_empty() {
        resolve_effective_mappings(conn, class_id, semester, &parsed.detected_columns, &gb.columns)?
    } else {
        column_mappings.to_vec()
    };

    let mut grade_lookup: HashMap<&str, HashMap<&str, f64>> = HashMap::new();
    for g in &gb.grades {
        grade_lookup
            .entry(g.student_id.as_str())
            .or_default()
            .insert(g.column_id.as_str(), g.score);
    }

    let override_map: HashMap<u32, Option<String>> = row_overrides
        .iter()
        .map(|ov| (ov.row_number, ov.student_id.clone()))
        .collect();

    let preview_rows = build_preview_rows(
        &parsed,
        &effective_mappings,
        &gb.columns,
        &gb.students,
        &grade_lookup,
        &override_map,
    );

    let marker_to_col: HashMap<&str, &MassarDetectedColumn> = parsed
        .detected_columns
        .iter()
        .map(|c| (c.marker.as_str(), c))
        .collect();

    let mut patches: HashMap<(u32, String), CellPatch> = HashMap::new();
    let sst_additions: Vec<String> = Vec::new();
    let _ = parsed.shared_strings_count;
    let mut written_cells = 0_usize;
    let mut kept_template_cells = 0_usize;
    let mut skipped_unmatched = 0_usize;
    let mut links_to_persist: Vec<(String, String)> = Vec::new();

    for row in &preview_rows {
        if let Some(ref sid) = row.matched_student_id {
            if persist_links && !row.massar_code.is_empty() {
                links_to_persist.push((sid.clone(), row.massar_code.clone()));
            }
        } else {
            skipped_unmatched += 1;
        }

        for cell in &row.cells {
            let Some(det) = marker_to_col.get(cell.marker.as_str()) else {
                continue;
            };
            if det.is_remarks {
                continue;
            }
            match cell.action.as_str() {
                "write" => {
                    if let Some(ref val) = cell.exported_value {
                        patches.insert(
                            (row.row_number, det.col_letter.clone()),
                            CellPatch::Number(val.clone()),
                        );
                        written_cells += 1;
                    }
                }
                "clear" => {
                    patches.insert((row.row_number, det.col_letter.clone()), CellPatch::Clear);
                    written_cells += 1;
                }
                "keep" => kept_template_cells += 1,
                _ => {}
            }
        }
    }

    write_patched_xlsx(
        &template_path,
        destination_path,
        &parsed.notes_cc_path,
        &patches,
        &sst_additions,
    )?;

    if persist_links && !links_to_persist.is_empty() {
        save_student_links_in_conn(conn, &links_to_persist)?;
    }

    Ok(MassarExportSummary {
        written_cells,
        kept_template_cells,
        skipped_unmatched,
        output_path: destination_path.to_string_lossy().into_owned(),
    })
}

// --- Tauri Commands ---

#[tauri::command]
pub fn import_massar_template(
    app: tauri::AppHandle,
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    source_path: String,
) -> Result<MassarTemplateInfo, String> {
    validate_semester(semester)?;
    let src = PathBuf::from(&source_path);
    let parsed = parse_massar_xlsx(&src)?;

    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
    let tpl_dir = app_data_dir.join("massar_templates");
    std::fs::create_dir_all(&tpl_dir)
        .map_err(|e| format!("Failed to create massar_templates directory: {e}"))?;

    let dest_path = tpl_dir.join(format!("{class_id}_s{semester}.xlsx"));
    std::fs::copy(&src, &dest_path)
        .map_err(|e| format!("Failed to store Massar template copy: {e}"))?;

    let original_filename = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "template.xlsx".to_string());
    let stored_path_str = dest_path.to_string_lossy().into_owned();
    let imported_at = Utc::now().to_rfc3339();
    let student_count = parsed.rows.len() as i32;

    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    conn.execute(
        "INSERT INTO massar_templates
            (class_id, semester, stored_path, original_filename, sheet_class_label,
             template_semester, subject_code, student_count, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(class_id, semester) DO UPDATE SET
            stored_path = excluded.stored_path,
            original_filename = excluded.original_filename,
            sheet_class_label = excluded.sheet_class_label,
            template_semester = excluded.template_semester,
            subject_code = excluded.subject_code,
            student_count = excluded.student_count,
            imported_at = excluded.imported_at",
        params![
            class_id,
            semester,
            stored_path_str,
            original_filename,
            parsed.sheet_class_label,
            parsed.template_semester,
            parsed.subject_code,
            student_count,
            imported_at
        ],
    )
    .map_err(|e| format!("Failed to save Massar template metadata: {e}"))?;

    Ok(build_template_info(
        &class_id,
        semester,
        stored_path_str,
        original_filename,
        imported_at,
        &parsed,
    ))
}

#[tauri::command]
pub fn get_massar_template_info(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
) -> Result<Option<MassarTemplatePreview>, String> {
    validate_semester(semester)?;
    let conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let Some((stored_path, original_filename, imported_at)) =
        load_template_record(&conn, &class_id, semester)?
    else {
        return Ok(None);
    };

    let path = PathBuf::from(&stored_path);
    if !path.exists() {
        return Err("Stored Massar template file is missing. Please re-import it.".to_string());
    }

    let parsed = parse_massar_xlsx(&path)?;
    let gb = get_gradebook_in_conn(&conn, &class_id, semester)?;
    let mappings =
        resolve_effective_mappings(&conn, &class_id, semester, &parsed.detected_columns, &gb.columns)?;

    let mut grade_lookup: HashMap<&str, HashMap<&str, f64>> = HashMap::new();
    for g in &gb.grades {
        grade_lookup
            .entry(g.student_id.as_str())
            .or_default()
            .insert(g.column_id.as_str(), g.score);
    }

    let empty_overrides = HashMap::new();
    let rows = build_preview_rows(
        &parsed,
        &mappings,
        &gb.columns,
        &gb.students,
        &grade_lookup,
        &empty_overrides,
    );

    let info = build_template_info(
        &class_id,
        semester,
        stored_path,
        original_filename,
        imported_at,
        &parsed,
    );

    let mut warnings = Vec::new();
    if !info.has_export_guid {
        warnings.push(
            "Template cell E5 (export GUID) is empty — Massar may reject imports without a valid export GUID."
                .to_string(),
        );
    }
    if info.semester_mismatch {
        warnings.push(format!(
            "Template semester (G5: S{}) does not match active Gradebook Semester {}.",
            info.template_semester.unwrap_or(0),
            semester
        ));
    }
    if info.student_count as usize != gb.students.len() {
        warnings.push(format!(
            "Student count mismatch: template has {} row(s), app roster has {} student(s).",
            info.student_count,
            gb.students.len()
        ));
    }

    Ok(Some(MassarTemplatePreview {
        template: info,
        detected_columns: parsed.detected_columns,
        mappings,
        grade_columns: gb.columns,
        students: gb.students,
        rows,
        warnings,
    }))
}

#[tauri::command]
pub fn delete_massar_template(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
) -> Result<(), String> {
    validate_semester(semester)?;
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    let stored = load_template_record(&conn, &class_id, semester)?.map(|(p, _, _)| p);

    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start delete template transaction: {e}"))?;
    tx.execute(
        "DELETE FROM massar_column_mappings WHERE class_id = ?1 AND semester = ?2",
        params![class_id, semester],
    )
    .map_err(|e| format!("Failed to delete massar mappings: {e}"))?;
    tx.execute(
        "DELETE FROM massar_templates WHERE class_id = ?1 AND semester = ?2",
        params![class_id, semester],
    )
    .map_err(|e| format!("Failed to delete massar template record: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit template deletion: {e}"))?;

    if let Some(p) = stored {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
pub fn save_massar_column_mappings(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    mappings: Vec<MassarColumnMapping>,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    save_mappings_in_conn(&mut conn, &class_id, semester, &mappings)
}

#[tauri::command]
pub fn save_student_massar_links(
    state: State<'_, DbState>,
    links: Vec<(String, String)>,
) -> Result<(), String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    save_student_links_in_conn(&mut conn, &links)
}

#[tauri::command]
pub fn export_massar_xlsx(
    state: State<'_, DbState>,
    class_id: String,
    semester: i32,
    destination_path: String,
    row_overrides: Vec<MassarRowOverride>,
    column_mappings: Vec<MassarColumnMapping>,
    persist_links: bool,
) -> Result<MassarExportSummary, String> {
    let mut conn = state
        .conn
        .lock()
        .map_err(|_| "Database lock poisoned".to_string())?;
    export_massar_in_conn(
        &mut conn,
        &class_id,
        semester,
        Path::new(&destination_path),
        &row_overrides,
        &column_mappings,
        persist_links,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classes::{bulk_add_students_in_conn, create_class_in_conn, CreateClassInput};
    use crate::db::run_migrations;
    use crate::gradebook::{create_grade_column_in_conn, upsert_grade_in_conn};

    fn create_mock_xlsx(path: &Path) -> HashMap<String, Vec<u8>> {
        let mut entries: HashMap<String, Vec<u8>> = HashMap::new();

        entries.insert(
            "[Content_Types].xml".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>"#.to_vec(),
        );
        entries.insert(
            "_rels/.rels".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.to_vec(),
        );
        entries.insert(
            "xl/workbook.xml".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookProtection lockStructure="1" workbookPassword="ABCD"/><sheets><sheet name="NotesCC" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>"#.to_vec(),
        );
        entries.insert(
            "xl/_rels/workbook.xml.rels".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#.to_vec(),
        );
        entries.insert(
            "xl/styles.xml".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="1"><xf/></cellXfs></styleSheet>"#.to_vec(),
        );
        entries.insert(
            "xl/sharedStrings.xml".into(),
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><sst xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" count=\"12\" uniqueCount=\"12\"><si><t>GUID-FAKE-0000</t></si><si><t>ENG</t></si><si><t>TC</t></si><si><t>TCS-1</t></si><si><t>#1#</t></si><si><t>#2#</t></si><si><t>#4#</t></si><si><t>#100#</t></si><si><t>الفرض الأول</t></si><si><t>الفرض الثاني</t></si><si><t>الأنشطة المندمجة</t></si><si><t>ملاحظات الأستاذ</t></si></sst>".as_bytes().to_vec(),
        );
        entries.insert(
            "xl/worksheets/sheet2.xml".into(),
            br#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>SampleReason</t></is></c></row></sheetData></worksheet>"#.to_vec(),
        );

        let notes_xml = concat!(
            r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
            r#"<sheetData>"#,
            r#"<row r="5" hidden="1"><c r="E5" t="s"><v>0</v></c><c r="G5"><v>1</v></c><c r="K5" t="s"><v>1</v></c><c r="O5" t="s"><v>2</v></c></row>"#,
            r#"<row r="9"><c r="I9" t="s"><v>3</v></c></row>"#,
            r#"<row r="15" hidden="1"><c r="G15" t="s"><v>4</v></c><c r="I15" t="s"><v>5</v></c><c r="K15" t="s"><v>6</v></c><c r="M15" t="s"><v>7</v></c></row>"#,
            r#"<row r="16"><c r="G16" t="s"><v>8</v></c><c r="I16" t="s"><v>9</v></c><c r="K16" t="s"><v>10</v></c><c r="M16" t="s"><v>11</v></c></row>"#,
            r#"<row r="17"><c r="H17" t="inlineStr"><is><t>التغيب</t></is></c><c r="J17" t="inlineStr"><is><t>التغيب</t></is></c></row>"#,
            r#"<row r="18" ht="20"><c r="B18" s="2"><v>123456</v></c><c r="C18" s="2" t="inlineStr"><is><t>TEST001</t></is></c><c r="D18" s="3" t="inlineStr"><is><t>Student A</t></is></c><c r="G18" s="7"><v>10</v></c><c r="H18" s="8" t="inlineStr"><is><t>KEEP_ABS</t></is></c><c r="I18" s="9"><v>13</v></c><c r="K18" s="11"><v>15</v></c></row>"#,
            r#"<row r="19" ht="20"><c r="B19" s="2"><v>7654321</v></c><c r="C19" s="2" t="inlineStr"><is><t>TEST002</t></is></c><c r="D19" s="3" t="inlineStr"><is><t>Student B</t></is></c><c r="G19" s="7"><v>14.5</v></c><c r="I19" s="9"><v>16</v></c></row>"#,
            r#"</sheetData>"#,
            r#"<sheetProtection sheet="1" objects="1" scenarios="1" password="1234"/>"#,
            r#"<mergeCells count="1"><mergeCell ref="D18:E18"/></mergeCells>"#,
            r#"<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}"><x14:dataValidations count="1"/></ext></extLst>"#,
            r#"</worksheet>"#,
        );
        entries.insert("xl/worksheets/sheet1.xml".into(), notes_xml.as_bytes().to_vec());

        let file = File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut keys: Vec<&String> = entries.keys().collect();
        keys.sort();
        for k in keys {
            writer.start_file(k, opts).unwrap();
            writer.write_all(&entries[k]).unwrap();
        }
        writer.finish().unwrap();
        entries
    }

    #[test]
    fn half_to_even_rounding_and_excel_formatting() {
        assert_eq!(round_half_to_even_2(9.125), 9.12);
        assert_eq!(round_half_to_even_2(7.625), 7.62);
        assert_eq!(round_half_to_even_2(8.375), 8.38);
        assert_eq!(round_half_to_even_2(10.875), 10.88);
        assert_eq!(format_excel_number(10.0), "10");
        assert_eq!(format_excel_number(12.5), "12.5");
        assert_eq!(format_excel_number(10.875), "10.88");
        assert_eq!(format_excel_number(9.125), "9.12");
        assert_eq!(format_excel_number(25.0), "20");
    }

    #[test]
    fn quiz_averaging_normalizes_and_tracks_partial_coverage() {
        let q1 = GradeColumnRecord {
            id: "q1".into(),
            class_id: "c1".into(),
            semester: 1,
            name: "Quiz 1".into(),
            weight: 10.0,
            max_score: 10.0,
            sort_order: 1,
            system_role: None,
        };
        let q2 = GradeColumnRecord {
            id: "q2".into(),
            class_id: "c1".into(),
            semester: 1,
            name: "Quiz 2".into(),
            weight: 20.0,
            max_score: 20.0,
            sort_order: 2,
            system_role: None,
        };
        let q3 = GradeColumnRecord {
            id: "q3".into(),
            class_id: "c1".into(),
            semester: 1,
            name: "Quiz 3".into(),
            weight: 20.0,
            max_score: 20.0,
            sort_order: 3,
            system_role: None,
        };

        // 1 quiz entered: 7/10 -> 14/20
        let mut g1 = HashMap::new();
        g1.insert("q1", 7.0);
        assert_eq!(compute_combined_score(&[&q1, &q2], &g1, "avg_equal"), (Some(14.0), 1, 2));

        // 2 quizzes: 7/10 (14/20) and 11/20 -> equal avg 12.5
        let mut g2 = HashMap::new();
        g2.insert("q1", 7.0);
        g2.insert("q2", 11.0);
        assert_eq!(compute_combined_score(&[&q1, &q2], &g2, "avg_equal"), (Some(12.5), 2, 2));

        // 3 quizzes selected, 1 blank -> 2/3 used
        assert_eq!(compute_combined_score(&[&q1, &q2, &q3], &g2, "avg_equal"), (Some(12.5), 2, 3));

        // Weighted avg: (14*10 + 11*20) / 30 = 360 / 30 = 12.0
        assert_eq!(compute_combined_score(&[&q1, &q2, &q3], &g2, "avg_weighted"), (Some(12.0), 2, 3));
    }

    #[test]
    fn round_trip_zip_preserves_protection_extlst_and_non_notes_entries() {
        let tmp_dir = std::env::temp_dir().join(format!("massar_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let tpl_path = tmp_dir.join("template.xlsx");
        let out_path = tmp_dir.join("filled.xlsx");
        let original_entries = create_mock_xlsx(&tpl_path);

        let parsed = parse_massar_xlsx(&tpl_path).unwrap();
        assert_eq!(parsed.template_semester, Some(1));
        assert_eq!(parsed.subject_code.as_deref(), Some("ENG"));
        assert_eq!(parsed.sheet_class_label.as_deref(), Some("TCS-1"));
        assert!(parsed.has_export_guid);
        assert_eq!(parsed.detected_columns.len(), 4);
        assert_eq!(parsed.detected_columns[0].absence_col.as_deref(), Some("H"));
        assert_eq!(parsed.rows.len(), 2);

        let mut conn = Connection::open_in_memory().unwrap();
        run_migrations(&conn).unwrap();
        let cls = create_class_in_conn(
            &mut conn,
            CreateClassInput {
                name: "TCS-1".into(),
                grade: "common_core".into(),
                textbook_id: "almassar".into(),
                schedule_json: "[]".into(),
                desk_rows: None,
                desk_cols: None,
            },
        )
        .unwrap();
        let students = bulk_add_students_in_conn(
            &mut conn,
            &cls.id,
            vec!["Alpha Student".into(), "Beta Student".into()],
        )
        .unwrap();
        let gb = get_gradebook_in_conn(&conn, &cls.id, 1).unwrap();
        let q1 = &gb.columns[0];
        let q2 = &gb.columns[1];
        let global = &gb.columns[2];
        let extra = &gb.columns[3];
        let _q3 = create_grade_column_in_conn(&conn, &cls.id, 1, "Quiz 3", 10.0, 10.0).unwrap();

        // Student 1: Q1=9.0, Q2=9.25 -> avg 9.125 -> half-to-even 9.12; Global=15; Extra=18
        upsert_grade_in_conn(&conn, &students[0].id, &q1.id, Some(9.0)).unwrap();
        upsert_grade_in_conn(&conn, &students[0].id, &q2.id, Some(9.25)).unwrap();
        upsert_grade_in_conn(&conn, &students[0].id, &global.id, Some(15.0)).unwrap();
        upsert_grade_in_conn(&conn, &students[0].id, &extra.id, Some(18.0)).unwrap();

        // Store template record
        conn.execute(
            "INSERT INTO massar_templates (class_id, semester, stored_path, original_filename, imported_at)
             VALUES (?1, 1, ?2, 'template.xlsx', '2026-12-30T00:00:00Z')",
            params![cls.id, tpl_path.to_string_lossy().into_owned()],
        )
        .unwrap();

        let mappings = vec![
            MassarColumnMapping {
                massar_marker: "#1#".into(),
                grade_column_ids: vec![q1.id.clone(), q2.id.clone()],
                combine_mode: "avg_equal".into(),
                overwrite_existing: false,
            },
            MassarColumnMapping {
                massar_marker: "#2#".into(),
                grade_column_ids: vec![global.id.clone()],
                combine_mode: "single".into(),
                overwrite_existing: false,
            },
            MassarColumnMapping {
                massar_marker: "#4#".into(),
                grade_column_ids: vec![extra.id.clone()],
                combine_mode: "single".into(),
                overwrite_existing: false,
            },
        ];

        let summary = export_massar_in_conn(
            &mut conn,
            &cls.id,
            1,
            &out_path,
            &[],
            &mappings,
            true,
        )
        .unwrap();
        assert_eq!(summary.written_cells, 3);
        assert_eq!(summary.kept_template_cells, 3); // Student 2 blank -> kept original
        assert_eq!(summary.skipped_unmatched, 0);

        // Verify byte-for-byte identity of EVERY non-NotesCC ZIP entry
        let out_file = File::open(&out_path).unwrap();
        let mut out_zip = ZipArchive::new(out_file).unwrap();
        assert_eq!(out_zip.len(), original_entries.len());
        for (name, orig_bytes) in &original_entries {
            if name == "xl/worksheets/sheet1.xml" {
                continue;
            }
            let mut buf = Vec::new();
            out_zip.by_name(name).unwrap().read_to_end(&mut buf).unwrap();
            assert_eq!(&buf, orig_bytes, "Entry {name} must stay byte-identical");
        }

        // Verify patched NotesCC preserves protection, mergeCells, extLst, style attrs, absence col, and values
        let mut patched_xml = String::new();
        out_zip
            .by_name("xl/worksheets/sheet1.xml")
            .unwrap()
            .read_to_string(&mut patched_xml)
            .unwrap();
        assert!(patched_xml.contains(r#"<sheetProtection sheet="1" objects="1" scenarios="1" password="1234"/>"#));
        assert!(patched_xml.contains(r#"<mergeCells count="1"><mergeCell ref="D18:E18"/></mergeCells>"#));
        assert!(patched_xml.contains(r#"<extLst><ext uri="{CCE6A557-97BC-4b89-ADB6-D9C93CAAB3DF}"><x14:dataValidations count="1"/></ext></extLst>"#));
        assert!(patched_xml.contains(r#"<c r="G18" s="7"><v>9.12</v></c>"#));
        assert!(patched_xml.contains(r#"<c r="H18" s="8" t="inlineStr"><is><t>KEEP_ABS</t></is></c>"#));
        assert!(patched_xml.contains(r#"<c r="I18" s="9"><v>15</v></c>"#));
        assert!(patched_xml.contains(r#"<c r="K18" s="11"><v>18</v></c>"#));
        // Student 2 kept original value 14.5
        assert!(patched_xml.contains(r#"<c r="G19" s="7"><v>14.5</v></c>"#));

        // Verify Massar codes were persisted onto students
        let saved_code: Option<String> = conn
            .query_row(
                "SELECT massar_code FROM students WHERE id = ?1",
                params![students[0].id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(saved_code.as_deref(), Some("TEST001"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
