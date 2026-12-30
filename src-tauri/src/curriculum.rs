use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{path::BaseDirectory, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub schema_version: String,
    pub textbooks: Vec<TextbookManifestEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TextbookManifestEntry {
    pub id: String,
    pub title: String,
    pub grade: String,
    pub default_sessions_per_week: u32,
    pub file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CurriculumLesson {
    /// Opaque lesson key. Never parse week numbers or structure from this value.
    pub lesson_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub lesson_type: String,
    #[serde(default)]
    pub sub_points: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CurriculumWeek {
    pub week_number: u32,
    pub lessons: Vec<CurriculumLesson>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CurriculumUnit {
    pub unit: u32,
    pub theme: String,
    pub weeks: Vec<CurriculumWeek>,
}

fn validate_filename(filename: &str) -> Result<(), String> {
    if filename.is_empty()
        || filename.contains("..")
        || filename.contains('/')
        || filename.contains('\\')
    {
        return Err(format!("Invalid curriculum filename: {filename}"));
    }
    Ok(())
}

fn resolve_curricula_file(app: &tauri::AppHandle, filename: &str) -> Result<PathBuf, String> {
    validate_filename(filename)?;

    // 1. Explicit production lookup via app.path().resource_dir()
    let mut searched_resource_dir: Option<String> = None;
    if let Ok(res_dir) = app.path().resource_dir() {
        searched_resource_dir = Some(res_dir.display().to_string());
        for candidate in [
            res_dir.join("resources").join("curricula").join(filename),
            res_dir.join("curricula").join(filename),
            res_dir.join(filename),
        ] {
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }

    // 2. Fallback via Tauri BaseDirectory::Resource resolver
    for rel in [
        format!("resources/curricula/{filename}"),
        format!("curricula/{filename}"),
    ] {
        if let Ok(path) = app.path().resolve(&rel, BaseDirectory::Resource) {
            if path.exists() {
                return Ok(path);
            }
        }
    }

    // 3. Development-only workspace resource fallback
    #[cfg(debug_assertions)]
    {
        let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("curricula")
            .join(filename);
        if dev_path.exists() {
            return Ok(dev_path);
        }
    }

    Err(format!(
        "Curriculum resource file not found: '{filename}' (resource_dir: {})",
        searched_resource_dir.unwrap_or_else(|| "unavailable".to_string())
    ))
}

fn load_manifest_from_path(manifest_path: &PathBuf) -> Result<Manifest, String> {
    let raw = std::fs::read_to_string(manifest_path)
        .map_err(|e| format!("Failed to read manifest {}: {e}", manifest_path.display()))?;
    serde_json::from_str::<Manifest>(&raw)
        .map_err(|e| format!("Failed to parse manifest JSON: {e}"))
}

fn load_curriculum_from_path(file_path: &PathBuf) -> Result<Vec<CurriculumUnit>, String> {
    let raw = std::fs::read_to_string(file_path)
        .map_err(|e| format!("Failed to read curriculum {}: {e}", file_path.display()))?;
    serde_json::from_str::<Vec<CurriculumUnit>>(&raw)
        .map_err(|e| format!("Failed to parse curriculum JSON {}: {e}", file_path.display()))
}

pub fn load_manifest(app: &tauri::AppHandle) -> Result<Manifest, String> {
    let manifest_path = resolve_curricula_file(app, "manifest.json")?;
    load_manifest_from_path(&manifest_path)
}

pub fn load_textbook_curriculum(
    app: &tauri::AppHandle,
    textbook_id: &str,
) -> Result<Vec<CurriculumUnit>, String> {
    let manifest = load_manifest(app)?;

    let entry = manifest
        .textbooks
        .into_iter()
        .find(|t| t.id == textbook_id)
        .ok_or_else(|| format!("Unknown textbook_id: {textbook_id}"))?;

    let file_path = resolve_curricula_file(app, &entry.file)?;
    load_curriculum_from_path(&file_path)
}

#[tauri::command]
pub fn list_textbooks(app: tauri::AppHandle) -> Result<Vec<TextbookManifestEntry>, String> {
    let manifest = load_manifest(&app)?;
    Ok(manifest.textbooks)
}

#[tauri::command]
pub fn get_textbook_curriculum(
    app: tauri::AppHandle,
    textbook_id: String,
) -> Result<Vec<CurriculumUnit>, String> {
    load_textbook_curriculum(&app, &textbook_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_manifest_and_all_textbook_files() {
        let base = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("curricula");
        let manifest = load_manifest_from_path(&base.join("manifest.json"))
            .expect("manifest.json should parse");
        assert_eq!(manifest.textbooks.len(), 7);

        let expected_ids = [
            "almassar",
            "outlook",
            "visa_to_the_world",
            "gateway_1",
            "ticket_1",
            "gateway_2",
            "ticket_2",
        ];
        for id in expected_ids {
            assert!(
                manifest.textbooks.iter().any(|t| t.id == id),
                "missing expected textbook id: {id}"
            );
        }

        for tb in &manifest.textbooks {
            validate_filename(&tb.file).expect("valid filename");
            let units = load_curriculum_from_path(&base.join(&tb.file))
                .unwrap_or_else(|e| panic!("failed to parse {}: {e}", tb.file));
            assert!(!units.is_empty(), "{} should have units", tb.id);

            let mut seen_ids = std::collections::HashSet::new();
            let mut lesson_count = 0_usize;
            for u in &units {
                for w in &u.weeks {
                    for l in &w.lessons {
                        assert!(!l.lesson_id.trim().is_empty(), "empty lesson_id in {}", tb.id);
                        assert!(
                            !l.sub_points.is_empty(),
                            "missing sub_points for lesson '{}' in {}",
                            l.lesson_id,
                            tb.id
                        );
                        assert!(
                            seen_ids.insert(l.lesson_id.clone()),
                            "duplicate opaque lesson_id '{}' in {}",
                            l.lesson_id,
                            tb.id
                        );
                        lesson_count += 1;
                    }
                }
            }
            assert!(lesson_count > 0, "{} should have lessons", tb.id);
        }
    }
}
