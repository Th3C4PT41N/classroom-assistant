export type GradeKey = "common_core" | "1st_bac" | "2nd_bac";

export const GRADE_OPTIONS: Array<{ key: GradeKey; label: string }> = [
  { key: "common_core", label: "Common Core" },
  { key: "1st_bac", label: "1st Year Bac" },
  { key: "2nd_bac", label: "2nd Year Bac" },
];

export function formatGradeLabel(grade: string): string {
  return GRADE_OPTIONS.find((g) => g.key === grade)?.label ?? grade;
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export type WeekdayKey = (typeof WEEKDAYS)[number];

export interface ScheduleSlot {
  day: string;
  start_time: string;
}

export interface ClassRecord {
  id: string;
  name: string;
  grade: string;
  textbook_id: string;
  schedule_json: string;
  desk_rows: number;
  desk_cols: number;
  created_at: string;
  student_count: number;
}

export interface CreateClassInput {
  name: string;
  grade: string;
  textbook_id: string;
  schedule_json: string;
  desk_rows?: number;
  desk_cols?: number;
}

export interface UpdateClassInput {
  id: string;
  name: string;
  grade: string;
  textbook_id: string;
  schedule_json: string;
  desk_rows?: number;
  desk_cols?: number;
}

export interface StudentRecord {
  id: string;
  class_id: string;
  full_name: string;
  seat_row: number | null;
  seat_col: number | null;
  seat_side: string | null;
  task_flag: number;
  task_note: string | null;
  roster_order: number;
}

export interface HolidayRecord {
  id: string;
  date_start: string;
  date_end: string;
  label: string;
}

export interface FlattenedLesson {
  index: number;
  unit: number;
  theme: string;
  week_number: number;
  /** Opaque lesson identifier key — never parse week numbers from it. */
  lesson_id: string;
  title: string;
  type: string;
}

export type SessionLogStatus = "completed" | "overflow" | "skipped" | "inserted";

export interface SessionLogRecord {
  id: string;
  class_id: string;
  session_date: string;
  lesson_id: string | null;
  status: SessionLogStatus;
  custom_title: string | null;
  notes: string | null;
  created_at: string;
}

export interface LogSessionInput {
  class_id: string;
  lesson_id?: string | null;
  status: SessionLogStatus;
  session_date?: string | null;
  custom_title?: string | null;
  notes?: string | null;
}

export interface ClassDashboardCard {
  class_id: string;
  class_name: string;
  grade: string;
  textbook_id: string;
  textbook_title: string;
  student_count: number;
  schedule_slots: ScheduleSlot[];
  current_lesson: FlattenedLesson | null;
  is_carry_over: boolean;
  overflow_count: number;
  completed_count: number;
  skipped_count: number;
  total_lessons: number;
  next_scheduled_date: string | null;
  next_scheduled_time: string | null;
  inserted_count: number;
}

export interface TreeLessonItem {
  lesson: FlattenedLesson;
  status: "completed" | "skipped" | "overflow" | "pending";
  is_current: boolean;
  projected_date: string | null;
  projected_time: string | null;
  logs: SessionLogRecord[];
}

export interface TreeUnitGroup {
  unit: number;
  theme: string;
  lessons: TreeLessonItem[];
}

export interface ClassCurriculumTree {
  class_id: string;
  class_name: string;
  grade: string;
  textbook_id: string;
  textbook_title: string;
  completed_count: number;
  skipped_count: number;
  total_lessons: number;
  current_lesson_id: string | null;
  units: TreeUnitGroup[];
  inserted_logs: SessionLogRecord[];
}

export type AttendanceStatus = "present" | "absent" | "late";
export type BehaviorColor = "green" | "yellow" | "red" | "black";

export interface StudentSessionEvent {
  id: string;
  class_id: string;
  student_id: string;
  session_date: string;
  attendance: AttendanceStatus;
  behavior_color: BehaviorColor | null;
  participation_count: number;
  note: string | null;
}

export interface SeatingSessionResponse {
  class_id: string;
  class_name: string;
  desk_rows: number;
  desk_cols: number;
  session_date: string;
  students: StudentRecord[];
  events: StudentSessionEvent[];
}

export interface UpsertStudentSessionEventInput {
  classId: string;
  studentId: string;
  sessionDate: string;
  attendance: AttendanceStatus;
  behaviorColor: BehaviorColor | null;
  participationCount: number;
  note: string | null;
}

export interface GradeColumnRecord {
  id: string;
  class_id: string;
  semester: number;
  name: string;
  weight: number;
  max_score: number;
  sort_order: number;
}

export interface GradeCellRecord {
  student_id: string;
  column_id: string;
  score: number;
}

export interface GradebookResponse {
  class_id: string;
  class_name: string;
  semester: number;
  columns: GradeColumnRecord[];
  students: StudentRecord[];
  grades: GradeCellRecord[];
}

export type ResourceType = "html" | "pdf" | "doc" | "audio" | "folder" | "other";

export interface LessonResourceRecord {
  id: string;
  textbook_id: string;
  lesson_id: string;
  label: string;
  file_path: string;
  resource_type: ResourceType;
  exists: boolean;
}

export interface DbFileInfo {
  db_path: string;
  size_bytes: number;
  table_count: number;
}

export interface GcalStatus {
  connected: boolean;
  has_client_id: boolean;
  client_id: string;
  client_id_masked: string | null;
  has_client_secret: boolean;
  calendar_id: string | null;
  horizon_weeks: number;
  session_duration_min: number;
  timezone: string;
  auto_sync: boolean;
  last_sync_at: string | null;
  last_error: string | null;
  connected_email: string | null;
}

export interface GcalConfigInput {
  client_id: string;
  client_secret?: string | null;
  horizon_weeks: number;
  session_duration_min: number;
  timezone: string;
  auto_sync: boolean;
}

export interface GcalSyncSummary {
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  errors: string[];
}
