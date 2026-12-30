import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRightCircle,
  Calendar,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useLiveCockpit } from "../../context/LiveCockpitContext";
import { useToast } from "../../context/ToastContext";
import { formatShortDate } from "../../lib/rosterParser";
import {
  deleteSessionLog,
  getClassCurriculumTree,
  jumpToLesson,
  resetClassProgression,
} from "../../lib/tauri";
import { formatGradeLabel, type ClassCurriculumTree } from "../../types/models";

interface CurriculumTreeModalProps {
  classId: string;
  onClose: () => void;
  onChanged: () => void;
}

export function CurriculumTreeModal({
  classId,
  onClose,
  onChanged,
}: CurriculumTreeModalProps) {
  const { showToast } = useToast();
  const { refreshActiveClassData } = useLiveCockpit();
  const [tree, setTree] = useState<ClassCurriculumTree | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedUnits, setExpandedUnits] = useState<Record<number, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const totalLoggedSessions = useMemo(() => {
    if (!tree) return 0;
    const lessonLogs = tree.units.reduce(
      (sum, u) => sum + u.lessons.reduce((ls, l) => ls + l.logs.length, 0),
      0
    );
    return lessonLogs + tree.inserted_logs.length;
  }, [tree]);

  const loadTree = useCallback(async (forceResetExpanded = false) => {
    try {
      const data = await getClassCurriculumTree(classId);
      setTree(data);
      setError(null);
      setExpandedUnits((prev) => {
        if (!forceResetExpanded && Object.keys(prev).length > 0) return prev;
        // Auto-expand the unit containing the current active lesson (or unit 1)
        const currentUnit = data.units.find((u) =>
          u.lessons.some((l) => l.is_current)
        );
        const fallbackUnit = currentUnit?.unit ?? data.units[0]?.unit;
        return fallbackUnit !== undefined ? { [fallbackUnit]: true } : {};
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [classId]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const toggleUnit = (unitNum: number) => {
    setExpandedUnits((prev) => ({ ...prev, [unitNum]: !prev[unitNum] }));
  };

  const handleDeleteLog = async (logId: string) => {
    setBusyId(logId);
    try {
      await deleteSessionLog(logId);
      await loadTree();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleJump = async (targetLessonId: string) => {
    setBusyId(targetLessonId);
    try {
      await jumpToLesson(classId, targetLessonId);
      await loadTree();
      onChanged();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmReset = async () => {
    if (!tree) return;
    setResetting(true);
    setError(null);
    try {
      const deleted = await resetClassProgression(classId);
      setConfirmResetOpen(false);
      await loadTree(true);
      onChanged();
      void refreshActiveClassData();
      showToast(
        `Reset ${tree.class_name} back to Unit 1, Lesson 1 (${deleted} logged session${
          deleted === 1 ? "" : "s"
        } cleared).`,
        "success",
        "Progression Reset"
      );
    } catch (err) {
      setError(String(err));
      showToast(String(err), "error", "Failed to Reset Progression");
    } finally {
      setResetting(false);
    }
  };

  const renderStatusBadge = (
    status: "completed" | "skipped" | "overflow" | "pending",
    isCurrent: boolean
  ) => {
    if (status === "completed") {
      return (
        <span className="status-marker-good rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0">
          Completed
        </span>
      );
    }
    if (status === "skipped") {
      return (
        <span className="rounded-full bg-bg-surface border border-border px-2 py-0.5 text-[10px] font-bold text-text-muted shrink-0">
          Skipped
        </span>
      );
    }
    if (status === "overflow") {
      return (
        <span className="status-marker-noisy rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0">
          Carry-over
        </span>
      );
    }
    if (isCurrent) {
      return (
        <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold text-bg-main shrink-0">
          Current
        </span>
      );
    }
    return (
      <span className="rounded-full bg-bg-surface border border-border px-2 py-0.5 text-[10px] font-medium text-text-muted shrink-0">
        Pending
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-end"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
    >
      <div className="h-full w-full max-w-3xl bg-bg-surface border-l border-border shadow-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-border shrink-0">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-text-main truncate">
              {tree ? `${tree.class_name} — Curriculum Tree` : "Curriculum Tree"}
            </h3>
            {tree && (
              <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-text-muted">
                <span>{formatGradeLabel(tree.grade)}</span>
                <span>·</span>
                <span className="font-semibold text-accent">{tree.textbook_title}</span>
                <span>·</span>
                <span>
                  {tree.completed_count} / {tree.total_lessons} completed
                  {tree.skipped_count > 0 ? ` (${tree.skipped_count} skipped)` : ""}
                </span>
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!tree || totalLoggedSessions === 0 || resetting}
              onClick={() => setConfirmResetOpen(true)}
              title={
                totalLoggedSessions === 0
                  ? "No logged sessions to reset"
                  : "Clear all logged sessions and restart at Unit 1, Lesson 1"
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#ef4444]/50 bg-[#ef4444]/10 px-3 py-1.5 text-xs font-semibold text-[#ef4444] hover:border-[#ef4444] hover:bg-[#ef4444]/15 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Progression
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close curriculum tree"
              className="rounded-lg p-1.5 text-text-muted hover:text-text-main hover:bg-bg-elevated cursor-pointer shrink-0"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-16 flex items-center justify-center gap-2.5 text-sm text-text-muted">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
              Loading curriculum progression...
            </div>
          ) : tree ? (
            <>
              {/* Inserted Custom Sessions */}
              {tree.inserted_logs.length > 0 && (
                <div className="rounded-xl bg-bg-main border border-border p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-accent">
                      Inserted Custom Sessions ({tree.inserted_logs.length})
                    </h4>
                    <span className="text-[11px] text-text-muted">
                      Do not advance textbook pointer
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {tree.inserted_logs.map((log) => (
                      <div
                        key={log.id}
                        className="rounded-lg bg-bg-surface border border-border px-3 py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-text-main">
                            {log.custom_title ?? "Custom Session"}
                          </span>
                          <span className="ml-2 font-mono text-[11px] text-text-muted">
                            {formatShortDate(log.session_date)}
                          </span>
                          {log.notes && (
                            <p className="text-[11px] text-text-muted mt-0.5 truncate">
                              {log.notes}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={busyId === log.id}
                          onClick={() => void handleDeleteLog(log.id)}
                          aria-label="Delete inserted session"
                          className="rounded-lg border border-border bg-bg-main p-1.5 text-text-muted hover:text-[#ef4444] cursor-pointer shrink-0"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Units & Lessons */}
              <div className="space-y-2.5">
                {tree.units.map((unit) => {
                  const isOpen = Boolean(expandedUnits[unit.unit]);
                  const doneInUnit = unit.lessons.filter(
                    (l) => l.status === "completed" || l.status === "skipped"
                  ).length;
                  const hasCurrent = unit.lessons.some((l) => l.is_current);

                  return (
                    <div
                      key={unit.unit}
                      className={`rounded-xl bg-bg-main border overflow-hidden ${
                        hasCurrent ? "border-accent" : "border-border"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleUnit(unit.unit)}
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left cursor-pointer hover:bg-bg-surface/60 transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isOpen ? (
                            <ChevronDown className="h-4 w-4 text-accent shrink-0" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-text-muted shrink-0" />
                          )}
                          <span className="font-semibold text-sm text-text-main truncate">
                            {unit.theme}
                          </span>
                          {hasCurrent && (
                            <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-bold text-bg-main shrink-0">
                              Active
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-mono text-text-muted shrink-0">
                          {doneInUnit}/{unit.lessons.length}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="border-t border-border p-3 space-y-2">
                          {unit.lessons.map((item) => (
                            <div
                              key={item.lesson.lesson_id}
                              className={`rounded-xl bg-bg-surface border p-3 space-y-2 ${
                                item.is_current
                                  ? "border-accent ring-1 ring-accent/50"
                                  : "border-border"
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5 mb-1">
                                    {renderStatusBadge(item.status, item.is_current)}
                                    <span className="rounded bg-bg-main border border-border px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                                      {item.lesson.type}
                                    </span>
                                    <span className="text-[10px] text-text-muted">
                                      Week {item.lesson.week_number}
                                    </span>
                                    <span className="font-mono text-[10px] text-text-muted">
                                      {item.lesson.lesson_id}
                                    </span>
                                  </div>
                                  <div className="text-sm font-semibold text-text-main">
                                    {item.lesson.title}
                                  </div>
                                  {item.lesson.sub_points &&
                                    item.lesson.sub_points.length > 0 && (
                                      <ul className="space-y-0.5 text-[11px] text-text-muted mt-1">
                                        {item.lesson.sub_points.map((pt, i) => (
                                          <li key={i} className="flex items-start gap-1.5">
                                            <span className="text-accent leading-tight">•</span>
                                            <span className="leading-snug">{pt}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  {item.projected_date && (
                                    <div className="inline-flex items-center gap-1 text-[11px] text-text-muted mt-1">
                                      <Calendar className="h-3 w-3 text-accent" />
                                      Projected: {formatShortDate(item.projected_date)}
                                      {item.projected_time
                                        ? ` · ${item.projected_time}`
                                        : ""}
                                    </div>
                                  )}
                                </div>

                                {!item.is_current && (
                                  <button
                                    type="button"
                                    disabled={busyId === item.lesson.lesson_id}
                                    onClick={() => void handleJump(item.lesson.lesson_id)}
                                    className="inline-flex items-center gap-1 rounded-lg bg-bg-main border border-border px-2.5 py-1.5 text-[11px] font-semibold text-text-main hover:border-accent cursor-pointer shrink-0 disabled:opacity-50"
                                    title="Jump class pointer to this lesson"
                                  >
                                    <ArrowRightCircle className="h-3.5 w-3.5 text-accent" />
                                    Jump Here
                                  </button>
                                )}
                              </div>

                              {/* Logs on this lesson */}
                              {item.logs.length > 0 && (
                                <div className="border-t border-border pt-2 space-y-1">
                                  {item.logs.map((log) => (
                                    <div
                                      key={log.id}
                                      className="flex items-center justify-between gap-2 text-[11px] text-text-muted bg-bg-main rounded-lg px-2.5 py-1.5"
                                    >
                                      <div className="min-w-0 truncate">
                                        <span className="font-semibold text-text-main uppercase">
                                          {log.status}
                                        </span>{" "}
                                        · {formatShortDate(log.session_date)}
                                        {log.notes ? ` — ${log.notes}` : ""}
                                      </div>
                                      <button
                                        type="button"
                                        disabled={busyId === log.id}
                                        onClick={() => void handleDeleteLog(log.id)}
                                        title="Revert / delete this log entry"
                                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-text-muted hover:text-[#ef4444] cursor-pointer shrink-0"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                        Revert
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      </div>

      {/* Reset Progression Confirmation Dialog */}
      {confirmResetOpen && tree && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.65)" }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="reset-progression-title"
            className="w-full max-w-md rounded-2xl bg-bg-surface border border-border shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="h-9 w-9 rounded-xl bg-[#ef4444]/10 border border-[#ef4444]/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-4.5 w-4.5 text-[#ef4444]" />
              </div>
              <div className="min-w-0 space-y-1.5">
                <h4
                  id="reset-progression-title"
                  className="text-sm font-bold text-text-main"
                >
                  Reset Progression
                </h4>
                <p className="text-xs text-text-muted leading-relaxed">
                  Reset progression for{" "}
                  <span className="font-semibold text-text-main">
                    {tree.class_name}
                  </span>{" "}
                  back to Unit 1, Lesson 1? This clears all logged lessons for this
                  class. Attendance, seating, grades, and pinned resources will not be
                  affected.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                disabled={resetting}
                onClick={() => setConfirmResetOpen(false)}
                className="rounded-xl bg-bg-elevated border border-border px-4 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={resetting}
                onClick={() => void handleConfirmReset()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#ef4444] px-4 py-2 text-xs font-bold text-[#fef2f2] hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                {resetting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                {resetting ? "Resetting..." : "Reset Progression"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
