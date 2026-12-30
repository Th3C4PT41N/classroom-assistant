export interface TextbookManifestEntry {
  id: string;
  title: string;
  grade: string;
  default_sessions_per_week: number;
  file: string;
}

export interface CurriculumLesson {
  /** Opaque lesson identifier key. Never parse week numbers from it. */
  lesson_id: string;
  title: string;
  type: string;
  sub_points?: string[];
}

export interface CurriculumWeek {
  week_number: number;
  lessons: CurriculumLesson[];
}

export interface CurriculumUnit {
  unit: number;
  theme: string;
  weeks: CurriculumWeek[];
}

export interface DbStatus {
  db_path: string;
  table_count: number;
  tables: string[];
}
