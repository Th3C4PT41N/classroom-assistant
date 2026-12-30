import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Loader2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import {
  deleteStudentSessionEvent,
  getStudentProfile,
  updateStudentTaskFlag,
  upsertStudentExtraScores,
  upsertStudentSessionEvent,
} from "../../lib/tauri";
import type {
  AttendanceStatus,
  BehaviorColor,
  ExtraRubricRules,
  ExtraSyncStatus,
  StudentProfileResponse,
  StudentSessionEvent,
  StudentSessionStats,
} from "../../types/models";

interface StudentProfileDrawerProps {
  studentId: string | null;
  initialSemester?: 1 | 2;
  onClose: () => void;
  onDataChanged?: () => void;
}

const BEHAVIOR_DOT_CLASS: Record<BehaviorColor, string> = {
  green: "status-marker-good",
  yellow: "status-marker-noisy",
  red: "status-marker-misbehavior",
  black: "status-marker-disinterest",
};

const BEHAVIOR_LABEL: Record<BehaviorColor, string> = {
  green: "Good",
  yellow: "Noisy",
  red: "Misbeh.",
  black: "Disint.",
};

const ATTENDANCE_BADGE: Record<AttendanceStatus, string> = {
  present: "attendance-badge-present",
  late: "attendance-badge-late",
  absent: "attendance-badge-absent",
};

function fmtNum(val: number): string {
  return val.toFixed(2).replace(/\.?0+$/, "");
}

function buildBehaviorFormula(
  stats: StudentSessionStats,
  rules: ExtraRubricRules,
  suggested: number
): string {
  const parts: string[] = ["5"];
  const pushTerm = (count: number, delta: number, label: string) => {
    if (count === 0 || delta === 0) return;
    const total = count * delta;
    parts.push(`${total >= 0 ? "+" : "-"} ${fmtNum(Math.abs(total))} ${label}`);
  };
  pushTerm(stats.absent_count, rules.absent_delta, "abs");
  pushTerm(stats.late_count, rules.late_delta, "late");
  pushTerm(stats.green_count, rules.green_delta, "green");
  pushTerm(stats.yellow_count, rules.yellow_delta, "yellow");
  pushTerm(stats.red_count, rules.red_delta, "red");
  pushTerm(stats.black_count, rules.black_delta, "black");
  return `${parts.join(" ")} = ${suggested.toFixed(2)}`;
}

function syncBadgeMeta(status: ExtraSyncStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case "synced":
      return { label: "Synced", className: "wcag-pass-badge" };
    case "out_of_sync":
      return { label: "Pending Sync", className: "wcag-warning-banner" };
    case "draft":
      return {
        label: "Draft",
        className: "bg-bg-elevated border border-border text-text-muted",
      };
    default:
      return {
        label: "Unlinked",
        className: "bg-bg-elevated border border-border text-text-muted",
      };
  }
}

export function StudentProfileDrawer({
  studentId,
  initialSemester = 1,
  onClose,
  onDataChanged,
}: StudentProfileDrawerProps) {
  const [semester, setSemester] = useState<1 | 2>(initialSemester);
  const [profile, setProfile] = useState<StudentProfileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timelineScope, setTimelineScope] = useState<"semester" | "all">("semester");

  // Sticky purple task state
  const [taskFlag, setTaskFlag] = useState(false);
  const [taskNote, setTaskNote] = useState("");
  const [taskSaving, setTaskSaving] = useState(false);

  // Extra rubric input drafts
  const [behDraft, setBehDraft] = useState("");
  const [partDraft, setPartDraft] = useState("");
  const [hwDraft, setHwDraft] = useState("");
  const [nbDraft, setNbDraft] = useState("");
  const [rubricError, setRubricError] = useState<string | null>(null);
  const [savingRubric, setSavingRubric] = useState(false);

  // Timeline edit / delete state
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editAtt, setEditAtt] = useState<AttendanceStatus>("present");
  const [editColor, setEditColor] = useState<BehaviorColor | null>(null);
  const [editPart, setEditPart] = useState(0);
  const [editNote, setEditNote] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    setSemester(initialSemester);
  }, [initialSemester, studentId]);

  const syncDraftsFromProfile = useCallback((p: StudentProfileResponse) => {
    setTaskFlag(p.student.task_flag === 1);
    setTaskNote(p.student.task_note ?? "");
    const er = p.extra_row;
    setBehDraft(
      er.behavior_override !== null
        ? String(er.behavior_override)
        : String(er.behavior_suggested)
    );
    setPartDraft(
      er.participation_override !== null
        ? String(er.participation_override)
        : String(er.participation_suggested)
    );
    setHwDraft(er.homework_score !== null ? String(er.homework_score) : "");
    setNbDraft(er.notebook_score !== null ? String(er.notebook_score) : "");
    setRubricError(null);
  }, []);

  const loadProfile = useCallback(
    async (sid: string, sem: 1 | 2) => {
      setLoading(true);
      try {
        const res = await getStudentProfile(sid, sem);
        setProfile(res);
        syncDraftsFromProfile(res);
        setError(null);
      } catch (err) {
        setError(String(err));
      } finally {
        setLoading(false);
      }
    },
    [syncDraftsFromProfile]
  );

  useEffect(() => {
    if (!studentId) {
      setProfile(null);
      setEditingEventId(null);
      setConfirmDeleteId(null);
      return;
    }
    void loadProfile(studentId, semester);
  }, [studentId, semester, loadProfile]);

  useEffect(() => {
    if (!studentId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studentId, onClose]);

  const filteredEvents = useMemo(() => {
    if (!profile) return [];
    if (timelineScope === "all") return profile.events;
    const r = profile.settings.semester_ranges;
    const start = (semester === 1 ? r.semester_1_start : r.semester_2_start).trim();
    const end = (semester === 1 ? r.semester_1_end : r.semester_2_end).trim();
    return profile.events.filter((ev) => {
      if (start && ev.session_date < start) return false;
      if (end && ev.session_date > end) return false;
      return true;
    });
  }, [profile, timelineScope, semester]);

  if (!studentId) return null;

  const parseScoreField = (raw: string, label: string): number | null | "ERR" => {
    const clean = raw.trim().replace(",", ".");
    if (clean === "") return null;
    const num = Number(clean);
    if (!Number.isFinite(num) || num < 0 || num > 5) {
      setRubricError(`${label} must be between 0 and 5.`);
      return "ERR";
    }
    return num;
  };

  const commitExtraScores = async (overrides?: {
    behaviorOverride?: number | null;
    participationOverride?: number | null;
    homeworkScore?: number | null;
    notebookScore?: number | null;
  }) => {
    if (!profile) return;
    const er = profile.extra_row;

    let behOv: number | null;
    if (overrides && "behaviorOverride" in overrides) {
      behOv = overrides.behaviorOverride ?? null;
    } else {
      const parsed = parseScoreField(behDraft, "Behavior");
      if (parsed === "ERR") return;
      behOv =
        parsed !== null &&
        er.behavior_override === null &&
        Math.abs(parsed - er.behavior_suggested) < 0.001
          ? null
          : parsed;
    }

    let partOv: number | null;
    if (overrides && "participationOverride" in overrides) {
      partOv = overrides.participationOverride ?? null;
    } else {
      const parsed = parseScoreField(partDraft, "Participation");
      if (parsed === "ERR") return;
      partOv =
        parsed !== null &&
        er.participation_override === null &&
        Math.abs(parsed - er.participation_suggested) < 0.001
          ? null
          : parsed;
    }

    let hw: number | null;
    if (overrides && "homeworkScore" in overrides) {
      hw = overrides.homeworkScore ?? null;
    } else {
      const parsed = parseScoreField(hwDraft, "Homework");
      if (parsed === "ERR") return;
      hw = parsed;
    }

    let nb: number | null;
    if (overrides && "notebookScore" in overrides) {
      nb = overrides.notebookScore ?? null;
    } else {
      const parsed = parseScoreField(nbDraft, "Notebook");
      if (parsed === "ERR") return;
      nb = parsed;
    }

    setRubricError(null);
    setSavingRubric(true);
    try {
      await upsertStudentExtraScores(
        profile.student.id,
        semester,
        behOv,
        partOv,
        hw,
        nb
      );
      await loadProfile(profile.student.id, semester);
      onDataChanged?.();
    } catch (err) {
      setRubricError(String(err));
    } finally {
      setSavingRubric(false);
    }
  };

  const handleSaveTask = async (nextFlag: boolean, nextNote: string) => {
    if (!profile) return;
    setTaskFlag(nextFlag);
    setTaskNote(nextNote);
    setTaskSaving(true);
    try {
      await updateStudentTaskFlag(
        profile.student.id,
        nextFlag,
        nextFlag ? nextNote.trim() || null : null
      );
      await loadProfile(profile.student.id, semester);
      onDataChanged?.();
    } catch (err) {
      setError(String(err));
    } finally {
      setTaskSaving(false);
    }
  };

  const startEditEvent = (ev: StudentSessionEvent) => {
    setEditingEventId(ev.id);
    setEditAtt(ev.attendance);
    setEditColor(ev.behavior_color);
    setEditPart(ev.participation_count);
    setEditNote(ev.note ?? "");
    setConfirmDeleteId(null);
  };

  const saveEditEvent = async (ev: StudentSessionEvent) => {
    if (!profile) return;
    try {
      await upsertStudentSessionEvent({
        classId: ev.class_id,
        studentId: ev.student_id,
        sessionDate: ev.session_date,
        attendance: editAtt,
        behaviorColor: editColor,
        participationCount: editPart,
        note: editNote.trim() || null,
      });
      setEditingEventId(null);
      await loadProfile(profile.student.id, semester);
      onDataChanged?.();
    } catch (err) {
      setError(String(err));
    }
  };

  const confirmDeleteEvent = async (eventId: string) => {
    if (!profile) return;
    try {
      await deleteStudentSessionEvent(eventId);
      setConfirmDeleteId(null);
      await loadProfile(profile.student.id, semester);
      onDataChanged?.();
    } catch (err) {
      setError(String(err));
    }
  };

  const seatLabel =
    profile &&
    profile.student.seat_row !== null &&
    profile.student.seat_col !== null &&
    profile.student.seat_side
      ? `Row ${profile.student.seat_row + 1} · Desk ${profile.student.seat_col + 1} · ${profile.student.seat_side}`
      : "Unseated";

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close student profile drawer"
        onClick={onClose}
        className="absolute inset-0 cursor-default backdrop-blur-xs"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.55)" }}
      />

      {/* Slide-over Panel */}
      <aside className="relative z-10 w-full max-w-xl h-full bg-bg-surface border-l border-border shadow-2xl flex flex-col">
        {/* Header */}
        <header className="px-6 py-4 border-b border-border space-y-3 shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                {profile && (
                  <span className="rounded-lg bg-bg-elevated border border-border px-2 py-0.5 text-xs font-mono font-bold tabular-nums text-accent">
                    #{profile.student.roster_order}
                  </span>
                )}
                {profile?.student.massar_code && (
                  <span className="rounded-lg bg-bg-elevated border border-border px-2 py-0.5 text-[11px] font-mono tabular-nums text-text-muted">
                    {profile.student.massar_code}
                  </span>
                )}
                <h2 className="text-lg font-bold text-text-main truncate">
                  {profile ? profile.student.full_name : "Student Profile"}
                </h2>
              </div>
              {profile && (
                <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-text-muted">
                  <span className="font-semibold text-text-main">
                    {profile.class_name}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">{seatLabel}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="segmented-track">
                {([1, 2] as const).map((sem) => (
                  <button
                    key={sem}
                    type="button"
                    onClick={() => setSemester(sem)}
                    className={`rounded-lg px-2.5 py-1 text-xs cursor-pointer transition-colors ${
                      semester === sem
                        ? "segmented-pill-active"
                        : "font-medium text-text-muted hover:text-text-main"
                    }`}
                  >
                    S{sem}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close drawer"
                className="rounded-xl bg-bg-elevated border border-border p-1.5 text-text-muted hover:text-text-main hover:border-accent cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Sticky Purple Task Editor */}
          {profile && (
            <div className="rounded-xl bg-bg-elevated border border-border p-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveTask(!taskFlag, taskNote)}
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold cursor-pointer shrink-0 ${
                  taskFlag
                    ? "status-marker-task"
                    : "bg-bg-surface border border-border text-text-muted hover:text-text-main"
                }`}
              >
                <span className="status-marker-task h-2.5 w-2.5 rounded-full" />
                {taskFlag ? "Task Active" : "Mark Task"}
              </button>
              <input
                type="text"
                value={taskNote}
                onChange={(e) => setTaskNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSaveTask(true, taskNote);
                  }
                }}
                onBlur={() => {
                  if (taskFlag && (taskNote.trim() || null) !== (profile.student.task_note ?? null)) {
                    void handleSaveTask(true, taskNote);
                  }
                }}
                placeholder="Sticky task note (e.g., Present vocab)..."
                className="flex-1 min-w-[160px] rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-xs text-text-main placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
              />
              {taskSaving && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" />
              )}
            </div>
          )}
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-3.5 py-2.5 text-xs">
              {error}
            </div>
          )}

          {loading && !profile ? (
            <div className="py-16 flex items-center justify-center gap-2 text-xs text-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              Loading student profile...
            </div>
          ) : profile ? (
            <>
              {/* Top KPI Bento Row */}
              <section className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
                <div className="rounded-xl bg-bg-elevated border border-border p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Present
                  </div>
                  <div className="text-base font-bold tabular-nums text-text-main mt-0.5">
                    {profile.stats.present_count}
                  </div>
                </div>
                <div className="rounded-xl bg-bg-elevated border border-border p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Absent
                  </div>
                  <div className="text-base font-bold tabular-nums text-[#ef4444] mt-0.5">
                    {profile.stats.absent_count}
                  </div>
                </div>
                <div className="rounded-xl bg-bg-elevated border border-border p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Late
                  </div>
                  <div className="text-base font-bold tabular-nums text-[#f59e0b] mt-0.5">
                    {profile.stats.late_count}
                  </div>
                </div>
                <div className="rounded-xl bg-bg-elevated border border-border p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Partic.
                  </div>
                  <div className="text-base font-bold tabular-nums text-accent mt-0.5">
                    +{profile.stats.total_participation}
                  </div>
                </div>
                <div className="rounded-xl bg-bg-elevated border border-border p-2.5 flex flex-col items-center justify-center gap-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Behavior
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] font-bold tabular-nums text-text-main">
                    <span className="inline-flex items-center gap-1">
                      <span className="status-marker-good h-2 w-2 rounded-full" />
                      {profile.stats.green_count}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="status-marker-noisy h-2 w-2 rounded-full" />
                      {profile.stats.yellow_count}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="status-marker-misbehavior h-2 w-2 rounded-full" />
                      {profile.stats.red_count}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="status-marker-disinterest h-2 w-2 rounded-full" />
                      {profile.stats.black_count}
                    </span>
                  </div>
                </div>
                <div className="rounded-xl bg-bg-elevated border border-accent/50 p-2.5 text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                    Avg /20
                  </div>
                  <div className="text-base font-extrabold tabular-nums text-accent mt-0.5">
                    {profile.weighted_average !== null
                      ? profile.weighted_average.toFixed(2)
                      : "—"}
                  </div>
                </div>
              </section>

              {/* Extra Rubric (/20) Card */}
              <section className="rounded-2xl bg-bg-elevated border border-border p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-text-main">
                      Participation / Extra Rubric (/20)
                    </h3>
                    <p className="text-[11px] font-mono tabular-nums text-text-muted mt-0.5">
                      Beh: {buildBehaviorFormula(profile.stats, profile.settings.rules, profile.extra_row.behavior_suggested)} · Part:{" "}
                      {profile.stats.total_participation}/{profile.settings.rules.participation_target} →{" "}
                      {profile.extra_row.participation_suggested.toFixed(2)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {savingRubric && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                    )}
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        syncBadgeMeta(profile.extra_row.sync_status).className
                      }`}
                    >
                      {syncBadgeMeta(profile.extra_row.sync_status).label}
                    </span>
                  </div>
                </div>

                {rubricError && (
                  <div className="text-[11px] font-semibold text-[#ef4444]">
                    {rubricError}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {/* Behavior */}
                  <div className="rounded-xl bg-bg-surface border border-border p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-bold uppercase text-text-muted">
                        Behavior /5
                      </span>
                      {profile.extra_row.behavior_override !== null ? (
                        <button
                          type="button"
                          onClick={() => void commitExtraScores({ behaviorOverride: null })}
                          title="Reset to auto-calculated value"
                          className="inline-flex items-center gap-0.5 text-[9px] font-bold text-accent hover:underline cursor-pointer"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          MAN
                        </button>
                      ) : (
                        <span className="text-[9px] font-bold text-text-muted">
                          AUTO
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={behDraft}
                      onChange={(e) => setBehDraft(e.target.value)}
                      onBlur={() => void commitExtraScores()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitExtraScores();
                      }}
                      className="w-full rounded-lg bg-bg-elevated border border-border px-2 py-1 text-center font-mono tabular-nums text-xs font-semibold text-text-main focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>

                  {/* Homework */}
                  <div className="rounded-xl bg-bg-surface border border-border p-2.5 space-y-1.5">
                    <span className="block text-[10px] font-bold uppercase text-text-muted">
                      Homework /5
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={hwDraft}
                      onChange={(e) => setHwDraft(e.target.value)}
                      onBlur={() => void commitExtraScores()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitExtraScores();
                      }}
                      placeholder="—"
                      className="w-full rounded-lg bg-bg-elevated border border-border px-2 py-1 text-center font-mono tabular-nums text-xs font-semibold text-text-main placeholder:text-text-muted/60 focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>

                  {/* Participation */}
                  <div className="rounded-xl bg-bg-surface border border-border p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] font-bold uppercase text-text-muted">
                        Partic. /5
                      </span>
                      {profile.extra_row.participation_override !== null ? (
                        <button
                          type="button"
                          onClick={() =>
                            void commitExtraScores({ participationOverride: null })
                          }
                          title="Reset to auto-calculated value"
                          className="inline-flex items-center gap-0.5 text-[9px] font-bold text-accent hover:underline cursor-pointer"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          MAN
                        </button>
                      ) : (
                        <span className="text-[9px] font-bold text-text-muted">
                          AUTO
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={partDraft}
                      onChange={(e) => setPartDraft(e.target.value)}
                      onBlur={() => void commitExtraScores()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitExtraScores();
                      }}
                      className="w-full rounded-lg bg-bg-elevated border border-border px-2 py-1 text-center font-mono tabular-nums text-xs font-semibold text-text-main focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>

                  {/* Notebook */}
                  <div className="rounded-xl bg-bg-surface border border-border p-2.5 space-y-1.5">
                    <span className="block text-[10px] font-bold uppercase text-text-muted">
                      Notebook /5
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={nbDraft}
                      onChange={(e) => setNbDraft(e.target.value)}
                      onBlur={() => void commitExtraScores()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitExtraScores();
                      }}
                      placeholder="—"
                      className="w-full rounded-lg bg-bg-elevated border border-border px-2 py-1 text-center font-mono tabular-nums text-xs font-semibold text-text-main placeholder:text-text-muted/60 focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-border text-xs">
                  <span className="text-text-muted">
                    {profile.linked_column
                      ? `Linked to "${profile.linked_column.name}" (/${profile.linked_column.max_score})`
                      : "No Gradebook column linked"}
                    {!profile.extra_row.is_complete && " · Enter Homework & Notebook to finalize"}
                  </span>
                  <span className="font-mono tabular-nums text-base font-extrabold text-accent">
                    {profile.extra_row.total_20.toFixed(2)} / 20
                  </span>
                </div>
              </section>

              {/* Grades Snapshot Card */}
              <section className="rounded-2xl bg-bg-elevated border border-border p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-text-main">
                    Semester {semester} Grades Snapshot
                  </h3>
                  <span className="font-mono tabular-nums text-xs font-bold text-accent">
                    Avg:{" "}
                    {profile.weighted_average !== null
                      ? `${profile.weighted_average.toFixed(2)} / 20`
                      : "—"}
                  </span>
                </div>
                {profile.grades.length === 0 ? (
                  <p className="text-xs text-text-muted">No grade columns configured.</p>
                ) : (
                  <div className="divide-y divide-border rounded-xl bg-bg-surface border border-border">
                    {profile.grades.map((g) => (
                      <div
                        key={g.column_id}
                        className="flex items-center justify-between px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-semibold text-text-main truncate">
                            {g.column_name}
                          </span>
                          <span className="text-[10px] font-mono tabular-nums text-text-muted">
                            {fmtNum(g.weight)}%
                          </span>
                          {g.system_role === "extra" && (
                            <span className="rounded-full bg-bg-elevated border border-accent/60 px-2 py-0.5 text-[9px] font-bold text-accent">
                              Linked
                            </span>
                          )}
                        </div>
                        <span className="font-mono tabular-nums font-bold text-text-main shrink-0">
                          {g.score !== null ? `${g.score.toFixed(2)} / ${g.max_score}` : "—"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Session History Timeline */}
              <section className="rounded-2xl bg-bg-elevated border border-border p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-text-main">
                    Session History ({filteredEvents.length})
                  </h3>
                  <div className="segmented-track">
                    {(
                      [
                        { key: "semester", label: "This Semester" },
                        { key: "all", label: "All Time" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setTimelineScope(opt.key)}
                        className={`rounded-lg px-2.5 py-1 text-[11px] cursor-pointer transition-colors ${
                          timelineScope === opt.key
                            ? "segmented-pill-active"
                            : "font-medium text-text-muted hover:text-text-main"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredEvents.length === 0 ? (
                  <p className="rounded-xl bg-bg-surface border border-border p-6 text-center text-xs text-text-muted">
                    No logged session events in this range.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {filteredEvents.map((ev) => {
                      const isEditing = editingEventId === ev.id;
                      const isConfirmDel = confirmDeleteId === ev.id;
                      return (
                        <div
                          key={ev.id}
                          className="rounded-xl bg-bg-surface border border-border p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono tabular-nums text-xs font-bold text-text-main">
                                {ev.session_date}
                              </span>
                              <span
                                className={`${ATTENDANCE_BADGE[ev.attendance]} rounded-full px-2 py-0.5 text-[10px] font-bold capitalize`}
                              >
                                {ev.attendance}
                              </span>
                              {ev.behavior_color && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-bg-elevated border border-border px-2 py-0.5 text-[10px] font-semibold text-text-main">
                                  <span
                                    className={`${BEHAVIOR_DOT_CLASS[ev.behavior_color]} h-2.5 w-2.5 rounded-full`}
                                  />
                                  {BEHAVIOR_LABEL[ev.behavior_color]}
                                </span>
                              )}
                              {ev.participation_count > 0 && (
                                <span className="rounded-full bg-bg-elevated border border-accent/60 px-2 py-0.5 text-[10px] font-mono tabular-nums font-bold text-accent">
                                  +{ev.participation_count} part
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              {isConfirmDel ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void confirmDeleteEvent(ev.id)}
                                    className="rounded-lg bg-[#ef4444] px-2 py-1 text-[10px] font-bold text-[#fef2f2] cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded-lg bg-bg-elevated border border-border px-2 py-1 text-[10px] text-text-main cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      isEditing
                                        ? setEditingEventId(null)
                                        : startEditEvent(ev)
                                    }
                                    title="Edit session event"
                                    className="rounded-lg bg-bg-elevated border border-border p-1 text-text-muted hover:text-accent cursor-pointer"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteId(ev.id);
                                      setEditingEventId(null);
                                    }}
                                    title="Delete session event"
                                    className="rounded-lg bg-bg-elevated border border-border p-1 text-text-muted hover:text-[#ef4444] cursor-pointer"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {!isEditing && ev.note && (
                            <p className="text-xs text-text-muted">{ev.note}</p>
                          )}

                          {isEditing && (
                            <div className="pt-2 border-t border-border space-y-2.5">
                              <div className="grid grid-cols-3 gap-1.5">
                                {(["present", "late", "absent"] as const).map(
                                  (att) => (
                                    <button
                                      key={att}
                                      type="button"
                                      onClick={() => setEditAtt(att)}
                                      className={`rounded-lg py-1 text-[10px] font-bold capitalize cursor-pointer ${
                                        editAtt === att
                                          ? ATTENDANCE_BADGE[att]
                                          : "bg-bg-elevated border border-border text-text-muted"
                                      }`}
                                    >
                                      {att}
                                    </button>
                                  )
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {(["green", "yellow", "red", "black"] as const).map(
                                  (col) => (
                                    <button
                                      key={col}
                                      type="button"
                                      onClick={() =>
                                        setEditColor(editColor === col ? null : col)
                                      }
                                      className={`${BEHAVIOR_DOT_CLASS[col]} rounded-lg px-2 py-1 text-[10px] font-bold cursor-pointer ${
                                        editColor === col
                                          ? "ring-2 ring-accent"
                                          : "opacity-70"
                                      }`}
                                    >
                                      {BEHAVIOR_LABEL[col]}
                                    </button>
                                  )
                                )}
                                <div className="ml-auto inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={editPart <= 0}
                                    onClick={() => setEditPart((p) => Math.max(0, p - 1))}
                                    className="rounded bg-bg-elevated border border-border p-1 text-text-main cursor-pointer disabled:opacity-40"
                                  >
                                    <Minus className="h-3 w-3" />
                                  </button>
                                  <span className="w-6 text-center font-mono tabular-nums text-xs font-bold text-text-main">
                                    {editPart}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setEditPart((p) => p + 1)}
                                    className="rounded bg-bg-elevated border border-border p-1 text-text-main cursor-pointer"
                                  >
                                    <Plus className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={editNote}
                                  onChange={(e) => setEditNote(e.target.value)}
                                  placeholder="Session note..."
                                  className="flex-1 rounded-lg bg-bg-elevated border border-border px-2.5 py-1 text-xs text-text-main focus:outline-none focus:ring-1 focus:ring-accent"
                                />
                                <button
                                  type="button"
                                  onClick={() => void saveEditEvent(ev)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-[11px] font-bold text-bg-main cursor-pointer"
                                >
                                  <Check className="h-3 w-3" />
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingEventId(null)}
                                  className="rounded-lg bg-bg-elevated border border-border px-2 py-1 text-[11px] text-text-muted cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
