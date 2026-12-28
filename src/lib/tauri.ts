import { invoke } from "@tauri-apps/api/core";
import type {
  CurriculumUnit,
  DbStatus,
  TextbookManifestEntry,
} from "../types/curriculum";
import type {
  ClassCurriculumTree,
  ClassDashboardCard,
  ClassRecord,
  CreateClassInput,
  DbFileInfo,
  GcalConfigInput,
  GcalStatus,
  GcalSyncSummary,
  GradebookResponse,
  GradeColumnRecord,
  HolidayRecord,
  LessonResourceRecord,
  LogSessionInput,
  SeatingSessionResponse,
  SessionLogRecord,
  StudentRecord,
  StudentSessionEvent,
  UpdateClassInput,
  UpsertStudentSessionEventInput,
} from "../types/models";
import type {
  MonitorInfo,
  OpenProjectorResult,
  ProjectorState,
  ShortcutBinding,
  ShortcutStatus,
} from "../types/projector";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export async function getSetting(key: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    return window.localStorage.getItem(`ca:${key}`);
  }
  return invoke<string | null>("get_setting", { key });
}

export async function setSetting(key: string, value: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.localStorage.setItem(`ca:${key}`, value);
    return;
  }
  return invoke<void>("set_setting", { key, value });
}

export async function getDbStatus(): Promise<DbStatus> {
  if (!isTauriRuntime()) {
    return {
      db_path: "(browser preview — Tauri SQLite unavailable)",
      table_count: 0,
      tables: [],
    };
  }
  return invoke<DbStatus>("get_db_status");
}

export async function listTextbooks(): Promise<TextbookManifestEntry[]> {
  if (!isTauriRuntime()) {
    throw new Error("Curriculum loading requires the Tauri desktop runtime.");
  }
  return invoke<TextbookManifestEntry[]>("list_textbooks");
}

export async function getTextbookCurriculum(
  textbookId: string
): Promise<CurriculumUnit[]> {
  if (!isTauriRuntime()) {
    throw new Error("Curriculum loading requires the Tauri desktop runtime.");
  }
  return invoke<CurriculumUnit[]>("get_textbook_curriculum", {
    textbookId,
  });
}

// --- Classes & Rosters ---
export async function listClasses(): Promise<ClassRecord[]> {
  return invoke<ClassRecord[]>("list_classes");
}

export async function createClass(input: CreateClassInput): Promise<ClassRecord> {
  return invoke<ClassRecord>("create_class", { input });
}

export async function updateClass(input: UpdateClassInput): Promise<ClassRecord> {
  return invoke<ClassRecord>("update_class", { input });
}

export async function deleteClass(classId: string): Promise<void> {
  return invoke<void>("delete_class", { classId });
}

export async function listStudents(classId: string): Promise<StudentRecord[]> {
  return invoke<StudentRecord[]>("list_students", { classId });
}

export async function addStudent(
  classId: string,
  fullName: string
): Promise<StudentRecord> {
  return invoke<StudentRecord>("add_student", { classId, fullName });
}

export async function bulkAddStudents(
  classId: string,
  names: string[]
): Promise<StudentRecord[]> {
  return invoke<StudentRecord[]>("bulk_add_students", { classId, names });
}

export async function renameStudent(
  studentId: string,
  fullName: string
): Promise<StudentRecord> {
  return invoke<StudentRecord>("rename_student", { studentId, fullName });
}

export async function deleteStudent(studentId: string): Promise<void> {
  return invoke<void>("delete_student", { studentId });
}

export async function reorderStudents(
  classId: string,
  orderedStudentIds: string[]
): Promise<void> {
  return invoke<void>("reorder_students", { classId, orderedStudentIds });
}

// --- Holidays ---
export async function listHolidays(): Promise<HolidayRecord[]> {
  return invoke<HolidayRecord[]>("list_holidays");
}

export async function createHoliday(
  dateStart: string,
  dateEnd: string,
  label: string
): Promise<HolidayRecord> {
  return invoke<HolidayRecord>("create_holiday", { dateStart, dateEnd, label });
}

export async function updateHoliday(
  id: string,
  dateStart: string,
  dateEnd: string,
  label: string
): Promise<HolidayRecord> {
  return invoke<HolidayRecord>("update_holiday", { id, dateStart, dateEnd, label });
}

export async function deleteHoliday(id: string): Promise<void> {
  return invoke<void>("delete_holiday", { id });
}

// --- Progression & Dashboard ---
export async function getDashboardQueue(): Promise<ClassDashboardCard[]> {
  return invoke<ClassDashboardCard[]>("get_dashboard_queue");
}

export async function getClassCurriculumTree(
  classId: string
): Promise<ClassCurriculumTree> {
  return invoke<ClassCurriculumTree>("get_class_curriculum_tree", { classId });
}

export async function logSession(input: LogSessionInput): Promise<SessionLogRecord> {
  return invoke<SessionLogRecord>("log_session", { input });
}

export async function deleteSessionLog(logId: string): Promise<void> {
  return invoke<void>("delete_session_log", { logId });
}

export async function jumpToLesson(
  classId: string,
  targetLessonId: string
): Promise<void> {
  return invoke<void>("jump_to_lesson", { classId, targetLessonId });
}

export async function resetClassProgression(classId: string): Promise<number> {
  return invoke<number>("reset_class_progression", { classId });
}

export async function listAbsentStudentIds(
  classId: string,
  sessionDate?: string
): Promise<string[]> {
  return invoke<string[]>("list_absent_student_ids", {
    classId,
    sessionDate: sessionDate ?? null,
  });
}

// --- Projector Window Manager ---
export async function listMonitors(): Promise<MonitorInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<MonitorInfo[]>("list_monitors");
}

export async function isProjectorOpen(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("is_projector_open");
}

export async function openProjectorWindowCmd(
  monitorIndex: number | null,
  previewMode = false
): Promise<OpenProjectorResult> {
  return invoke<OpenProjectorResult>("open_projector_window", {
    monitorIndex,
    previewMode,
  });
}

export async function closeProjectorWindowCmd(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("close_projector_window");
}

export async function pushProjectorState(state: ProjectorState): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("push_projector_state", { state });
}

export async function getProjectorState(): Promise<ProjectorState | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ProjectorState | null>("get_projector_state");
}

// --- Global Shortcuts ---
export async function getShortcutsStatus(): Promise<ShortcutStatus[]> {
  if (!isTauriRuntime()) return [];
  return invoke<ShortcutStatus[]>("get_shortcuts_status");
}

export async function updateShortcutsConfig(
  bindings: ShortcutBinding[]
): Promise<ShortcutStatus[]> {
  return invoke<ShortcutStatus[]>("update_shortcuts_config", { bindings });
}

export async function resetShortcutsConfig(): Promise<ShortcutStatus[]> {
  return invoke<ShortcutStatus[]>("reset_shortcuts_config");
}

// --- Seating Chart & Per-Session Events ---
export async function updateClassLayout(
  classId: string,
  deskRows: number,
  deskCols: number
): Promise<number> {
  return invoke<number>("update_class_layout", { classId, deskRows, deskCols });
}

export async function assignOrSwapSeat(
  classId: string,
  studentId: string,
  targetRow: number,
  targetCol: number,
  targetSide: "L" | "R"
): Promise<void> {
  return invoke<void>("assign_or_swap_seat", {
    classId,
    studentId,
    targetRow,
    targetCol,
    targetSide,
  });
}

export async function unseatStudent(studentId: string): Promise<void> {
  return invoke<void>("unseat_student", { studentId });
}

export async function autoSeatStudents(classId: string): Promise<number> {
  return invoke<number>("auto_seat_students", { classId });
}

export async function getSeatingSession(
  classId: string,
  sessionDate: string
): Promise<SeatingSessionResponse> {
  return invoke<SeatingSessionResponse>("get_seating_session", {
    classId,
    sessionDate,
  });
}

export async function upsertStudentSessionEvent(
  input: UpsertStudentSessionEventInput
): Promise<StudentSessionEvent> {
  return invoke<StudentSessionEvent>("upsert_student_session_event", {
    classId: input.classId,
    studentId: input.studentId,
    sessionDate: input.sessionDate,
    attendance: input.attendance,
    behaviorColor: input.behaviorColor,
    participationCount: input.participationCount,
    note: input.note,
  });
}

export async function updateStudentTaskFlag(
  studentId: string,
  taskFlag: boolean,
  taskNote: string | null
): Promise<StudentRecord> {
  return invoke<StudentRecord>("update_student_task_flag", {
    studentId,
    taskFlag,
    taskNote,
  });
}

// --- Gradebook ---
export async function getGradebook(
  classId: string,
  semester: number
): Promise<GradebookResponse> {
  return invoke<GradebookResponse>("get_gradebook", { classId, semester });
}

export async function createGradeColumn(
  classId: string,
  semester: number,
  name: string,
  weight: number,
  maxScore: number
): Promise<GradeColumnRecord> {
  return invoke<GradeColumnRecord>("create_grade_column", {
    classId,
    semester,
    name,
    weight,
    maxScore,
  });
}

export async function updateGradeColumn(
  columnId: string,
  name: string,
  weight: number,
  maxScore: number
): Promise<GradeColumnRecord> {
  return invoke<GradeColumnRecord>("update_grade_column", {
    columnId,
    name,
    weight,
    maxScore,
  });
}

export async function reorderGradeColumns(
  classId: string,
  semester: number,
  orderedColumnIds: string[]
): Promise<void> {
  return invoke<void>("reorder_grade_columns", {
    classId,
    semester,
    orderedColumnIds,
  });
}

export async function deleteGradeColumn(columnId: string): Promise<void> {
  return invoke<void>("delete_grade_column", { columnId });
}

export async function upsertGrade(
  studentId: string,
  columnId: string,
  score: number | null
): Promise<void> {
  return invoke<void>("upsert_grade", { studentId, columnId, score });
}

export async function exportGradebookCsv(
  classId: string,
  semester: number,
  destinationPath: string
): Promise<number> {
  return invoke<number>("export_gradebook_csv", {
    classId,
    semester,
    destinationPath,
  });
}

// --- Lesson-Linked Local Resources ---
export async function listLessonResources(
  textbookId: string,
  lessonId?: string | null
): Promise<LessonResourceRecord[]> {
  return invoke<LessonResourceRecord[]>("list_lesson_resources", {
    textbookId,
    lessonId: lessonId ?? null,
  });
}

export async function addLessonResource(
  textbookId: string,
  lessonId: string,
  label: string,
  filePath: string,
  resourceType: string
): Promise<LessonResourceRecord> {
  return invoke<LessonResourceRecord>("add_lesson_resource", {
    textbookId,
    lessonId,
    label,
    filePath,
    resourceType,
  });
}

export async function relinkLessonResource(
  resourceId: string,
  newFilePath: string
): Promise<LessonResourceRecord> {
  return invoke<LessonResourceRecord>("relink_lesson_resource", {
    resourceId,
    newFilePath,
  });
}

export async function deleteLessonResource(resourceId: string): Promise<void> {
  return invoke<void>("delete_lesson_resource", { resourceId });
}

export async function openLocalResource(filePath: string): Promise<void> {
  return invoke<void>("open_local_resource", { filePath });
}

// --- Backup & Restore ---
export async function getDbFileInfo(): Promise<DbFileInfo> {
  return invoke<DbFileInfo>("get_db_file_info");
}

export async function backupDatabase(destinationPath: string): Promise<number> {
  return invoke<number>("backup_database", { destinationPath });
}

export async function restoreDatabase(sourcePath: string): Promise<void> {
  return invoke<void>("restore_database", { sourcePath });
}

// --- Google Calendar Push-Only Sync ---
export async function gcalGetStatus(): Promise<GcalStatus> {
  if (!isTauriRuntime()) {
    return {
      connected: false,
      has_client_id: false,
      client_id: "",
      client_id_masked: null,
      has_client_secret: false,
      calendar_id: null,
      horizon_weeks: 4,
      session_duration_min: 55,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      auto_sync: false,
      last_sync_at: null,
      last_error: null,
      connected_email: null,
    };
  }
  return invoke<GcalStatus>("gcal_get_status");
}

export async function gcalSaveConfig(input: GcalConfigInput): Promise<GcalStatus> {
  return invoke<GcalStatus>("gcal_save_config", { input });
}

export async function gcalConnect(): Promise<GcalStatus> {
  return invoke<GcalStatus>("gcal_connect");
}

export async function gcalDisconnect(): Promise<GcalStatus> {
  return invoke<GcalStatus>("gcal_disconnect");
}

export async function gcalSyncNow(): Promise<GcalSyncSummary> {
  return invoke<GcalSyncSummary>("gcal_sync_now");
}
