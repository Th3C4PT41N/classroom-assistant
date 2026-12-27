import type { ThemeColors } from "../theme/presets";

export interface MonitorInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
  scale_factor: number;
  is_primary: boolean;
}

export interface OpenProjectorResult {
  open: boolean;
  mode: "fullscreen" | "floating";
  fallback_notice: string | null;
}

export interface ShortcutBinding {
  action: string;
  label: string;
  shortcut: string;
  enabled: boolean;
}

export interface ShortcutStatus extends ShortcutBinding {
  registered: boolean;
  error: string | null;
}

export type ProjectorMode = "lesson" | "timer" | "picker" | "groups" | "scratchpad";

export interface LessonHeaderPayload {
  className: string;
  dateLabel: string;
  gradeLabel: string;
  textbookTitle: string;
  unitTheme: string;
  lessonTitle: string;
  lessonType: string;
  isCarryOver: boolean;
}

export type TimerKind = "countdown" | "stopwatch";

export interface TimerPayload {
  kind: TimerKind;
  totalSeconds: number;
  remainingSeconds: number;
  elapsedSeconds: number;
  running: boolean;
  finished: boolean;
}

export interface WheelSpinData {
  spinId: number;
  wheelNames: string[];
  targetIndex: number;
  winnerName: string;
  durationMs: number;
  fullRotations: number;
  startedAtMs: number;
}

export interface PickerPayload {
  pickedName: string | null;
  calledCount: number;
  presentCount: number;
  pickNonce: number;
  wheelNames: string[];
  activeSpin: WheelSpinData | null;
}

export interface GroupItem {
  label: string;
  members: string[];
}

export interface GroupsPayload {
  title: string;
  notice: string | null;
  groups: GroupItem[];
}

export interface ScratchpadPayload {
  text: string;
  fontSizePx: number;
}

export interface ProjectorState {
  theme: ThemeColors;
  themeName: string;
  isThemeOverride: boolean;
  blackout: boolean;
  mode: ProjectorMode;
  lessonHeader: LessonHeaderPayload | null;
  timer: TimerPayload;
  picker: PickerPayload;
  groups: GroupsPayload | null;
  scratchpad: ScratchpadPayload;
}
