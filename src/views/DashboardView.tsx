import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CheckCircle2,
  GitBranch,
  Loader2,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Undo2,
  Users,
  X,
} from "lucide-react";
import { CurriculumTreeModal } from "../components/dashboard/CurriculumTreeModal";
import { InsertSessionModal } from "../components/dashboard/InsertSessionModal";
import { MiniScheduleCalendar } from "../components/dashboard/MiniScheduleCalendar";
import { SegmentedTickMeter } from "../components/dashboard/SegmentedTickMeter";
import { LessonResourceChips } from "../components/resources/LessonResourceChips";
import { useGcalSync } from "../context/GcalSyncContext";
import { formatShortDate, getTodayIso } from "../lib/rosterParser";
import {
  deleteSessionLog,
  getClassCurriculumTree,
  getDashboardQueue,
  listHolidays,
  logSession,
} from "../lib/tauri";
import {
  formatGradeLabel,
  type ClassDashboardCard,
  type HolidayRecord,
} from "../types/models";

interface UndoToastState {
  logId: string;
  className: string;
  lessonTitle: string;
  statusLabel: string;
  startedAt: number;
}

const UNDO_DURATION_MS = 5000;

function getCurrentWeekRangeIso(todayIso: string): { start: string; end: string } {
  const [y, m, d] = todayIso.split("-").map((v) => Number.parseInt(v, 10));
  const date = new Date(y, m - 1, d);
  const offset = (date.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const start = new Date(date);
  start.setDate(date.getDate() - offset);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  const fmt = (dt: Date) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(
      dt.getDate()
    ).padStart(2, "0")}`;
  return { start: fmt(start), end: fmt(end) };
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split("-").map((v) => Number.parseInt(v, 10));
  const [ty, tm, td] = toIso.split("-").map((v) => Number.parseInt(v, 10));
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.round((b - a) / 86_400_000);
}

interface DashboardViewProps {
  onOpenClasses: () => void;
}

export function DashboardView({ onOpenClasses }: DashboardViewProps) {
  const { status: gcalStatus, syncing: gcalSyncing, syncNow, scheduleAutoSync } =
    useGcalSync();
  const todayIso = useMemo(() => getTodayIso(), []);
  const weekRange = useMemo(() => getCurrentWeekRangeIso(todayIso), [todayIso]);
  const todayReadable = useMemo(
    () =>
      new Date().toLocaleDateString(undefined, {
        weekday: "long",
        month: "long",
        day: "numeric",
        year: "numeric",
      }),
    []
  );

  const [cards, setCards] = useState<ClassDashboardCard[]>([]);
  const [holidays, setHolidays] = useState<HolidayRecord[]>([]);
  const [completedThisWeek, setCompletedThisWeek] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyClassId, setBusyClassId] = useState<string | null>(null);

  const [insertTarget, setInsertTarget] = useState<ClassDashboardCard | null>(null);
  const [treeClassId, setTreeClassId] = useState<string | null>(null);

  const [toast, setToast] = useState<UndoToastState | null>(null);
  const [toastProgress, setToastProgress] = useState(100);
  const toastTimerRef = useRef<number | null>(null);
  const toastIntervalRef = useRef<number | null>(null);

  const clearToastTimers = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (toastIntervalRef.current !== null) {
      window.clearInterval(toastIntervalRef.current);
      toastIntervalRef.current = null;
    }
  }, []);

  useEffect(() => clearToastTimers, [clearToastTimers]);

  const showUndoToast = useCallback(
    (logId: string, className: string, lessonTitle: string, statusLabel: string) => {
      clearToastTimers();
      const startedAt = Date.now();
      setToast({ logId, className, lessonTitle, statusLabel, startedAt });
      setToastProgress(100);

      toastIntervalRef.current = window.setInterval(() => {
        const elapsed = Date.now() - startedAt;
        const remaining = Math.max(0, 100 - (elapsed / UNDO_DURATION_MS) * 100);
        setToastProgress(remaining);
      }, 60);

      toastTimerRef.current = window.setTimeout(() => {
        clearToastTimers();
        setToast(null);
      }, UNDO_DURATION_MS);
    },
    [clearToastTimers]
  );

  const loadQueue = useCallback(async () => {
    try {
      const [queue, hols] = await Promise.all([
        getDashboardQueue(),
        listHolidays(),
      ]);
      setCards(queue);
      setHolidays(hols);
      setError(null);

      // Compute exact count of sessions completed this week using existing tree command
      if (queue.length > 0) {
        const results = await Promise.allSettled(
          queue.map((c) => getClassCurriculumTree(c.class_id))
        );
        let weeklyCount = 0;
        for (const res of results) {
          if (res.status !== "fulfilled") continue;
          const tree = res.value;
          for (const unit of tree.units) {
            for (const lesson of unit.lessons) {
              for (const log of lesson.logs) {
                if (
                  log.status === "completed" &&
                  log.session_date >= weekRange.start &&
                  log.session_date <= weekRange.end
                ) {
                  weeklyCount += 1;
                }
              }
            }
          }
          for (const log of tree.inserted_logs) {
            if (log.session_date >= weekRange.start && log.session_date <= weekRange.end) {
              weeklyCount += 1;
            }
          }
        }
        setCompletedThisWeek(weeklyCount);
      } else {
        setCompletedThisWeek(0);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [weekRange.end, weekRange.start]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const totalStudents = useMemo(
    () => cards.reduce((acc, c) => acc + c.student_count, 0),
    [cards]
  );

  const activeHoliday = useMemo(
    () => holidays.find((h) => h.date_start <= todayIso && todayIso <= h.date_end) ?? null,
    [holidays, todayIso]
  );

  const nextHolidayInfo = useMemo(() => {
    if (activeHoliday) {
      return { value: "Active", subtitle: activeHoliday.label };
    }
    const upcoming = holidays
      .filter((h) => h.date_start > todayIso)
      .sort((a, b) => a.date_start.localeCompare(b.date_start))[0];
    if (!upcoming) {
      return { value: "None", subtitle: "No upcoming breaks" };
    }
    const days = diffDaysIso(todayIso, upcoming.date_start);
    return {
      value: days === 1 ? "1d" : `${days}d`,
      subtitle: upcoming.label,
    };
  }, [activeHoliday, holidays, todayIso]);

  const handleLogAction = async (
    card: ClassDashboardCard,
    status: "completed" | "overflow" | "skipped",
    statusLabel: string
  ) => {
    if (!card.current_lesson) return;
    setBusyClassId(card.class_id);
    try {
      const log = await logSession({
        class_id: card.class_id,
        lesson_id: card.current_lesson.lesson_id,
        status,
        session_date: todayIso,
      });
      await loadQueue();
      scheduleAutoSync();
      showUndoToast(
        log.id,
        card.class_name,
        card.current_lesson.title,
        statusLabel
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setBusyClassId(null);
    }
  };

  const handleUndo = async () => {
    if (!toast) return;
    const logId = toast.logId;
    clearToastTimers();
    setToast(null);
    try {
      await deleteSessionLog(logId);
      await loadQueue();
      scheduleAutoSync();
    } catch (err) {
      setError(String(err));
    }
  };

  if (loading) {
    return (
      <div className="bento-card p-12 flex items-center justify-center gap-3 text-sm text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Computing today's queue and schedule projections...
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-[1440px] pb-20">
      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}

      {/* Active Holiday Banner */}
      {activeHoliday && (
        <div className="wcag-warning-banner rounded-2xl px-5 py-3.5 flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 shrink-0 text-[#f59e0b]" />
          <div className="text-sm">
            <span className="font-bold">Holiday Active Today: {activeHoliday.label}</span>
            <span className="text-text-muted ml-2 tabular-nums">
              ({activeHoliday.date_start}
              {activeHoliday.date_end !== activeHoliday.date_start
                ? ` → ${activeHoliday.date_end}`
                : ""}
              ). Next class dates automatically skip this break.
            </span>
          </div>
        </div>
      )}

      {/* 3-Column Bento Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-start">
        {/* Left 2 Columns: Primary Bento Panel — Today's Queue */}
        <section className="xl:col-span-2 rounded-2xl bg-bg-surface border border-border p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
            <div>
              <h2 className="text-lg font-bold tracking-tight text-text-main">
                Today's Queue
              </h2>
              <p className="text-xs text-text-muted mt-0.5">{todayReadable}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {gcalStatus?.connected && (
                <button
                  type="button"
                  disabled={gcalSyncing}
                  onClick={() => void syncNow(false)}
                  title={
                    gcalStatus.last_error
                      ? `Calendar sync issue: ${gcalStatus.last_error}`
                      : "Click to sync Google Calendar now"
                  }
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60 ${
                    gcalStatus.last_error
                      ? "wcag-warning-banner"
                      : "bg-bg-elevated border-border text-text-main hover:border-accent"
                  }`}
                >
                  {gcalSyncing ? (
                    <RefreshCw className="h-3 w-3 text-accent animate-spin" />
                  ) : (
                    <span
                      className="h-1.5 w-1.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: gcalStatus.last_error ? "#f59e0b" : "#34d399",
                      }}
                    />
                  )}
                  <span>{gcalSyncing ? "Syncing..." : "Calendar"}</span>
                </button>
              )}
              <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-elevated border border-border px-3 py-1 text-xs font-semibold text-text-main tabular-nums">
                {cards.length} Class{cards.length === 1 ? "" : "es"}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-elevated border border-border px-3 py-1 text-xs font-semibold text-text-main tabular-nums">
                <Users className="h-3.5 w-3.5 text-accent" />
                {totalStudents}
              </span>
            </div>
          </div>

          {cards.length === 0 ? (
            <div className="rounded-2xl bg-bg-elevated border border-border p-10 text-center space-y-4">
              <Users className="h-10 w-10 mx-auto text-accent/80" />
              <div>
                <h3 className="text-base font-bold text-text-main">No classes yet</h3>
                <p className="text-xs text-text-muted max-w-md mx-auto mt-1">
                  Create your classes, assign textbooks, and set weekly schedules to
                  populate your holiday-aware teaching queue.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenClasses}
                className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-xs font-bold text-bg-main cursor-pointer hover:opacity-90 transition-opacity"
              >
                Go to Classes &amp; Rosters →
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {cards.map((card) => {
                const doneCount = card.completed_count + card.skipped_count;
                const isBusy = busyClassId === card.class_id;

                const isScheduledToday = card.next_scheduled_date === todayIso;
                const nextDateLabel = card.next_scheduled_date
                  ? `${isScheduledToday ? "Today" : formatShortDate(card.next_scheduled_date)}${
                      card.next_scheduled_time ? ` · ${card.next_scheduled_time}` : ""
                    }`
                  : card.schedule_slots.length === 0
                  ? "No schedule"
                  : "All done";

                return (
                  <article
                    key={card.class_id}
                    className={`rounded-2xl bg-bg-elevated border p-4 space-y-3.5 transition-colors ${
                      card.is_carry_over ? "border-[#eab308]" : "border-border"
                    }`}
                  >
                    {/* Card Top Metadata Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <h3 className="text-base font-bold text-text-main">
                          {card.class_name}
                        </h3>
                        <span className="rounded-full bg-bg-surface border border-border px-2.5 py-0.5 text-[11px] font-medium text-text-muted">
                          {formatGradeLabel(card.grade)}
                        </span>
                        <span className="rounded-full bg-bg-surface border border-border px-2.5 py-0.5 text-[11px] font-semibold text-accent">
                          {card.textbook_title}
                        </span>
                        <span className="text-[11px] text-text-muted tabular-nums">
                          {card.student_count} students
                        </span>
                      </div>

                      <div
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold border tabular-nums ${
                          isScheduledToday
                            ? "bg-bg-surface border-accent text-accent"
                            : "bg-bg-surface border-border text-text-muted"
                        }`}
                      >
                        <Calendar className="h-3 w-3" />
                        {nextDateLabel}
                      </div>
                    </div>

                    {/* Current Active Lesson Box */}
                    <div className="rounded-xl bg-bg-surface border border-border p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                      {card.current_lesson ? (
                        <>
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-md bg-bg-elevated border border-border px-2 py-0.5 text-[11px] font-medium text-text-muted">
                                {card.current_lesson.theme}
                              </span>
                              {/* Dot-prefixed Lesson Type Pill */}
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-elevated border border-border px-2.5 py-0.5 text-[11px] font-semibold text-text-main">
                                <span className="h-1.5 w-1.5 rounded-full bg-accent shrink-0" />
                                {card.current_lesson.type}
                              </span>
                              {card.is_carry_over && (
                                <span className="status-marker-noisy rounded-full px-2 py-0.5 text-[10px] font-bold">
                                  Carry-over
                                  {card.overflow_count > 1 ? ` ×${card.overflow_count}` : ""}
                                </span>
                              )}
                            </div>

                            <div className="text-[15px] font-bold text-text-main leading-snug">
                              {card.current_lesson.title}
                            </div>

                            {card.current_lesson.sub_points &&
                              card.current_lesson.sub_points.length > 0 && (
                                <ul className="space-y-0.5 text-xs text-text-muted pt-0.5">
                                  {card.current_lesson.sub_points.map((pt, i) => (
                                    <li key={i} className="flex items-start gap-1.5">
                                      <span className="text-accent leading-tight mt-[1px]">•</span>
                                      <span className="leading-snug">{pt}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}

                            <div className="flex items-center gap-2 text-[11px] text-text-muted tabular-nums">
                              <span>Week {card.current_lesson.week_number}</span>
                              <span>·</span>
                              <span className="font-mono">{card.current_lesson.lesson_id}</span>
                            </div>

                            <div className="pt-1">
                              <LessonResourceChips
                                textbookId={card.textbook_id}
                                lessonId={card.current_lesson.lesson_id}
                                compact
                              />
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleLogAction(card, "completed", "Lesson Finished")
                            }
                            className="inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-bg-main hover:opacity-90 transition-opacity cursor-pointer shrink-0 disabled:opacity-50 shadow-xs"
                          >
                            <CheckCircle2 className="h-4 w-4 stroke-[2.3]" />
                            Lesson Finished
                          </button>
                        </>
                      ) : (
                        <div className="flex items-center gap-3 text-sm">
                          <span className="status-marker-good rounded-full px-2.5 py-1 text-xs font-bold">
                            Complete
                          </span>
                          <span className="font-semibold text-text-main tabular-nums">
                            All {card.total_lessons} textbook lessons are finished or skipped.
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Segmented Vertical Tick-Bar Progress Meter */}
                    <SegmentedTickMeter
                      done={doneCount}
                      total={card.total_lessons}
                      skipped={card.skipped_count}
                    />

                    {/* Secondary Compact Pill Actions */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={!card.current_lesson || isBusy}
                        onClick={() =>
                          void handleLogAction(card, "overflow", "Marked Overflow")
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-bg-surface border border-border px-2.5 py-1.5 text-xs font-medium text-text-main hover:border-accent cursor-pointer disabled:opacity-45 transition-colors"
                      >
                        <RotateCcw className="h-3.5 w-3.5 text-accent" />
                        Overflow
                      </button>
                      <button
                        type="button"
                        disabled={!card.current_lesson || isBusy}
                        onClick={() =>
                          void handleLogAction(card, "skipped", "Lesson Skipped")
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg bg-bg-surface border border-border px-2.5 py-1.5 text-xs font-medium text-text-main hover:border-accent cursor-pointer disabled:opacity-45 transition-colors"
                      >
                        <SkipForward className="h-3.5 w-3.5 text-accent" />
                        Skip
                      </button>
                      <button
                        type="button"
                        onClick={() => setInsertTarget(card)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-bg-surface border border-border px-2.5 py-1.5 text-xs font-medium text-text-main hover:border-accent cursor-pointer transition-colors"
                      >
                        <PlusCircle className="h-3.5 w-3.5 text-accent" />
                        Insert
                      </button>
                      <button
                        type="button"
                        onClick={() => setTreeClassId(card.class_id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-bg-surface border border-border px-2.5 py-1.5 text-xs font-medium text-text-main hover:border-accent cursor-pointer transition-colors"
                      >
                        <GitBranch className="h-3.5 w-3.5 text-accent" />
                        Curriculum Tree
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 1 Column: Mini Schedule Calendar & Quick Stats */}
        <aside className="xl:col-span-1 space-y-4">
          <section className="rounded-2xl bg-bg-surface border border-border p-5">
            <MiniScheduleCalendar
              cards={cards}
              holidays={holidays}
              todayIso={todayIso}
            />
          </section>

          <section className="rounded-2xl bg-bg-surface border border-border p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-text-main">At a Glance</h3>
              <span className="text-[11px] text-text-muted">Live metrics</span>
            </div>

            <div className="space-y-2.5">
              <div className="rounded-xl bg-bg-elevated border border-border p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-text-muted">
                    Active Classes
                  </div>
                  <div className="text-xs text-text-muted mt-0.5 tabular-nums">
                    {totalStudents} total students
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Users className="h-4 w-4 text-accent" />
                  <span className="text-2xl font-bold text-text-main tabular-nums leading-none">
                    {cards.length}
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-bg-elevated border border-border p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-text-muted">
                    Completed This Week
                  </div>
                  <div className="text-xs text-text-muted mt-0.5">
                    Lessons &amp; custom sessions
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <CheckCircle2 className="h-4 w-4 text-accent" />
                  <span className="text-2xl font-bold text-text-main tabular-nums leading-none">
                    {completedThisWeek}
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-bg-elevated border border-border p-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-text-muted">
                    Next Holiday
                  </div>
                  <div className="text-xs text-text-muted mt-0.5 truncate">
                    {nextHolidayInfo.subtitle}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <CalendarClock className="h-4 w-4 text-accent" />
                  <span className="text-xl font-bold text-text-main tabular-nums leading-none">
                    {nextHolidayInfo.value}
                  </span>
                </div>
              </div>
            </div>
          </section>
        </aside>
      </div>

      {/* Insert Custom Session Modal */}
      {insertTarget && (
        <InsertSessionModal
          classId={insertTarget.class_id}
          className={insertTarget.class_name}
          onClose={() => setInsertTarget(null)}
          onInserted={() => {
            setInsertTarget(null);
            void loadQueue();
            scheduleAutoSync();
          }}
        />
      )}

      {/* Curriculum Tree Drawer */}
      {treeClassId && (
        <CurriculumTreeModal
          classId={treeClassId}
          onClose={() => setTreeClassId(null)}
          onChanged={() => {
            void loadQueue();
            scheduleAutoSync();
          }}
        />
      )}

      {/* 5-second Undo Toast */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 w-full max-w-sm rounded-2xl bg-bg-surface border border-accent shadow-2xl overflow-hidden">
          <div className="p-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-accent uppercase tracking-wider">
                {toast.statusLabel}
              </div>
              <div className="text-sm font-semibold text-text-main truncate mt-0.5">
                {toast.className}
              </div>
              <div className="text-xs text-text-muted truncate">
                {toast.lessonTitle}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleUndo()}
                className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-bg-main cursor-pointer hover:opacity-90"
              >
                <Undo2 className="h-3.5 w-3.5" />
                Undo
              </button>
              <button
                type="button"
                onClick={() => {
                  clearToastTimers();
                  setToast(null);
                }}
                aria-label="Dismiss toast"
                className="rounded-lg p-1 text-text-muted hover:text-text-main cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="h-1 w-full bg-bg-elevated">
            <div
              className="h-full bg-accent transition-all duration-75"
              style={{ width: `${toastProgress}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
