import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Search,
  Users,
  Wand2,
} from "lucide-react";
import { SeatActionPopover } from "../components/seating/SeatActionPopover";
import { StudentProfileDrawer } from "../components/students/StudentProfileDrawer";
import { useLiveCockpit } from "../context/LiveCockpitContext";
import { getTodayIso } from "../lib/rosterParser";
import {
  assignOrSwapSeat,
  autoSeatStudents,
  getSeatingSession,
  listClasses,
  unseatStudent,
  updateClassLayout,
  updateStudentTaskFlag,
  upsertStudentSessionEvent,
} from "../lib/tauri";
import type {
  AttendanceStatus,
  BehaviorColor,
  ClassRecord,
  SeatingSessionResponse,
  StudentRecord,
  StudentSessionEvent,
} from "../types/models";

const BEHAVIOR_DOT_CLASS: Record<BehaviorColor, string> = {
  green: "status-marker-good",
  yellow: "status-marker-noisy",
  red: "status-marker-misbehavior",
  black: "status-marker-disinterest",
};

const BEHAVIOR_BAR_COLOR: Record<BehaviorColor, string> = {
  green: "var(--status-good)",
  yellow: "var(--status-noisy)",
  red: "var(--status-misbehavior)",
  black: "#000000",
};

interface ActivePopoverState {
  studentId: string;
  anchorRect: DOMRect;
}

const DRAG_THRESHOLD_PX = 6;

interface PendingDragSession {
  pointerId: number;
  student: StudentRecord;
  source: "seat" | "sidebar";
  sourceSeatKey: string | null;
  startX: number;
  startY: number;
  anchorRect: DOMRect;
  active: boolean;
}

interface ActiveDragVisual {
  student: StudentRecord;
  source: "seat" | "sidebar";
  sourceSeatKey: string | null;
  x: number;
  y: number;
}

function resolveDropTarget(
  clientX: number,
  clientY: number,
  source: "seat" | "sidebar",
  sourceSeatKey: string | null
): string | null {
  const el = document.elementFromPoint(clientX, clientY);
  if (!el) return null;
  const seatEl = el.closest<HTMLElement>("[data-drop-seat]");
  if (seatEl?.dataset.dropSeat) {
    return seatEl.dataset.dropSeat === sourceSeatKey ? null : seatEl.dataset.dropSeat;
  }
  if (source === "seat" && el.closest("[data-drop-sidebar]")) {
    return "sidebar";
  }
  return null;
}

export function SeatingChartView() {
  const { activeClassId: cockpitClassId, refreshActiveClassData } = useLiveCockpit();
  const todayIso = useMemo(() => getTodayIso(), []);

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(cockpitClassId);
  const [sessionDate, setSessionDate] = useState<string>(todayIso);
  const [session, setSession] = useState<SeatingSessionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [boardAtTop, setBoardAtTop] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");

  const [activeDrag, setActiveDrag] = useState<ActiveDragVisual | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [popover, setPopover] = useState<ActivePopoverState | null>(null);
  const [profileStudentId, setProfileStudentId] = useState<string | null>(null);

  const pendingDragRef = useRef<PendingDragSession | null>(null);
  const dropTargetRef = useRef<string | null>(null);

  // Load class list initially
  useEffect(() => {
    listClasses()
      .then((list) => {
        setClasses(list);
        setSelectedClassId((prev) => {
          if (prev && list.some((c) => c.id === prev)) return prev;
          if (cockpitClassId && list.some((c) => c.id === cockpitClassId)) {
            return cockpitClassId;
          }
          return list[0]?.id ?? null;
        });
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false));
  }, [cockpitClassId]);

  const loadSession = useCallback(async (classId: string | null, date: string) => {
    if (!classId) {
      setSession(null);
      return;
    }
    try {
      const data = await getSeatingSession(classId, date);
      setSession(data);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void loadSession(selectedClassId, sessionDate);
    setPopover(null);
  }, [selectedClassId, sessionDate, loadSession]);

  // Keep synced when quick class switcher in top header changes
  useEffect(() => {
    if (cockpitClassId && classes.some((c) => c.id === cockpitClassId)) {
      setSelectedClassId(cockpitClassId);
    }
  }, [cockpitClassId, classes]);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  const eventMap = useMemo(() => {
    const map = new Map<string, StudentSessionEvent>();
    session?.events.forEach((ev) => map.set(ev.student_id, ev));
    return map;
  }, [session?.events]);

  const { seatMap, unseatedStudents, attendanceSummary } = useMemo(() => {
    const map = new Map<string, StudentRecord>();
    const unseated: StudentRecord[] = [];
    let present = 0;
    let absent = 0;
    let late = 0;

    for (const s of session?.students ?? []) {
      const att = eventMap.get(s.id)?.attendance ?? "present";
      if (att === "absent") absent++;
      else if (att === "late") late++;
      else present++;

      if (s.seat_row !== null && s.seat_col !== null && s.seat_side) {
        map.set(`${s.seat_row}:${s.seat_col}:${s.seat_side}`, s);
      } else {
        unseated.push(s);
      }
    }

    return {
      seatMap: map,
      unseatedStudents: unseated,
      attendanceSummary: { present, absent, late },
    };
  }, [session?.students, eventMap]);

  const filteredUnseated = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return unseatedStudents;
    return unseatedStudents.filter((s) => s.full_name.toLowerCase().includes(q));
  }, [unseatedStudents, searchQuery]);

  const handleLayoutChange = async (nextRows: number, nextCols: number) => {
    if (!selectedClassId) return;
    const rows = Math.max(1, Math.min(8, nextRows));
    const cols = Math.max(1, Math.min(6, nextCols));
    try {
      const cleared = await updateClassLayout(selectedClassId, rows, cols);
      await loadSession(selectedClassId, sessionDate);
      void refreshActiveClassData();
      if (cleared > 0) {
        flashNotice(
          `${cleared} out-of-bounds student${cleared === 1 ? "" : "s"} moved to Unseated.`
        );
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const handleAutoSeat = async () => {
    if (!selectedClassId) return;
    try {
      const placed = await autoSeatStudents(selectedClassId);
      await loadSession(selectedClassId, sessionDate);
      void refreshActiveClassData();
      flashNotice(
        placed > 0
          ? `Auto-seated ${placed} student${placed === 1 ? "" : "s"}.`
          : "No empty seats or unseated students available."
      );
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDropOnSeat = useCallback(
    async (row: number, col: number, side: "L" | "R", studentId: string) => {
      if (!selectedClassId || !studentId) return;

      try {
        await assignOrSwapSeat(selectedClassId, studentId, row, col, side);
        await loadSession(selectedClassId, sessionDate);
        void refreshActiveClassData();
      } catch (err) {
        setError(String(err));
      }
    },
    [selectedClassId, sessionDate, loadSession, refreshActiveClassData]
  );

  const handleDropOnSidebar = useCallback(
    async (studentId: string) => {
      if (!selectedClassId || !studentId) return;

      try {
        await unseatStudent(studentId);
        setPopover((prev) => (prev?.studentId === studentId ? null : prev));
        await loadSession(selectedClassId, sessionDate);
        void refreshActiveClassData();
      } catch (err) {
        setError(String(err));
      }
    },
    [selectedClassId, sessionDate, loadSession, refreshActiveClassData]
  );

  const handleDropOnSeatRef = useRef(handleDropOnSeat);
  handleDropOnSeatRef.current = handleDropOnSeat;
  const handleDropOnSidebarRef = useRef(handleDropOnSidebar);
  handleDropOnSidebarRef.current = handleDropOnSidebar;

  const cancelActiveDrag = useCallback(() => {
    pendingDragRef.current = null;
    dropTargetRef.current = null;
    setActiveDrag(null);
    setDropTargetKey(null);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  }, []);

  const beginPointerDrag = useCallback(
    (
      e: React.PointerEvent<HTMLElement>,
      student: StudentRecord,
      source: "seat" | "sidebar",
      sourceSeatKey: string | null
    ) => {
      if (e.button !== 0) return;
      pendingDragRef.current = {
        pointerId: e.pointerId,
        student,
        source,
        sourceSeatKey,
        startX: e.clientX,
        startY: e.clientY,
        anchorRect: e.currentTarget.getBoundingClientRect(),
        active: false,
      };
    },
    []
  );

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const session = pendingDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      const dist = Math.hypot(e.clientX - session.startX, e.clientY - session.startY);
      if (!session.active) {
        if (dist < DRAG_THRESHOLD_PX) return;
        session.active = true;
        setPopover(null);
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
      }

      e.preventDefault();
      const target = resolveDropTarget(
        e.clientX,
        e.clientY,
        session.source,
        session.sourceSeatKey
      );
      if (target !== dropTargetRef.current) {
        dropTargetRef.current = target;
        setDropTargetKey(target);
      }
      setActiveDrag({
        student: session.student,
        source: session.source,
        sourceSeatKey: session.sourceSeatKey,
        x: e.clientX,
        y: e.clientY,
      });
    };

    const onPointerUp = (e: PointerEvent) => {
      const session = pendingDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      const wasActive = session.active;
      pendingDragRef.current = null;
      document.body.style.userSelect = "";
      document.body.style.cursor = "";

      if (!wasActive) {
        if (session.source === "seat") {
          setPopover({
            studentId: session.student.id,
            anchorRect: session.anchorRect,
          });
        }
        return;
      }

      const finalTarget = resolveDropTarget(
        e.clientX,
        e.clientY,
        session.source,
        session.sourceSeatKey
      );
      dropTargetRef.current = null;
      setActiveDrag(null);
      setDropTargetKey(null);

      if (!finalTarget) return;

      if (finalTarget === "sidebar") {
        if (session.source === "seat") {
          void handleDropOnSidebarRef.current(session.student.id);
        }
        return;
      }

      const parts = finalTarget.split(":");
      if (parts.length === 3) {
        const row = Number.parseInt(parts[0], 10);
        const col = Number.parseInt(parts[1], 10);
        const side = parts[2];
        if (
          Number.isFinite(row) &&
          Number.isFinite(col) &&
          (side === "L" || side === "R")
        ) {
          void handleDropOnSeatRef.current(row, col, side, session.student.id);
        }
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      const session = pendingDragRef.current;
      if (session && e.pointerId === session.pointerId) {
        cancelActiveDrag();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pendingDragRef.current) {
        cancelActiveDrag();
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
  }, [cancelActiveDrag]);

  const handleSaveEvent = async (
    studentId: string,
    patch: {
      attendance: AttendanceStatus;
      behaviorColor: BehaviorColor | null;
      participationCount: number;
      note: string | null;
    }
  ) => {
    if (!selectedClassId) return;
    try {
      const updated = await upsertStudentSessionEvent({
        classId: selectedClassId,
        studentId,
        sessionDate,
        attendance: patch.attendance,
        behaviorColor: patch.behaviorColor,
        participationCount: patch.participationCount,
        note: patch.note,
      });

      setSession((prev) => {
        if (!prev) return prev;
        const idx = prev.events.findIndex((e) => e.student_id === studentId);
        const nextEvents =
          idx >= 0
            ? prev.events.map((e, i) => (i === idx ? updated : e))
            : [...prev.events, updated];
        return { ...prev, events: nextEvents };
      });

      if (sessionDate === todayIso) {
        void refreshActiveClassData();
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSaveTaskFlag = async (
    studentId: string,
    taskFlag: boolean,
    taskNote: string | null
  ) => {
    try {
      const updated = await updateStudentTaskFlag(studentId, taskFlag, taskNote);
      setSession((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          students: prev.students.map((s) => (s.id === studentId ? updated : s)),
        };
      });
    } catch (err) {
      setError(String(err));
    }
  };

  const handleUnseatFromPopover = async (studentId: string) => {
    setPopover(null);
    try {
      await unseatStudent(studentId);
      await loadSession(selectedClassId, sessionDate);
      void refreshActiveClassData();
    } catch (err) {
      setError(String(err));
    }
  };

  const popoverStudent = useMemo(
    () => session?.students.find((s) => s.id === popover?.studentId) ?? null,
    [session?.students, popover?.studentId]
  );

  if (loading) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-12 flex items-center justify-center gap-3 text-sm text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Loading seating chart...
      </div>
    );
  }

  if (classes.length === 0) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-12 text-center space-y-2 max-w-xl">
        <LayoutGrid className="h-10 w-10 mx-auto text-accent/80" />
        <h3 className="text-lg font-bold text-text-main">No classes yet</h3>
        <p className="text-sm text-text-muted">
          Create a class and import a roster under Classes &amp; Rosters to start building
          your seating chart.
        </p>
      </div>
    );
  }

  const deskRows = session?.desk_rows ?? 4;
  const deskCols = session?.desk_cols ?? 4;

  const rowIndices = Array.from({ length: deskRows }, (_, i) => i);
  const colIndices = Array.from({ length: deskCols }, (_, i) => i);
  const renderedRows = boardAtTop ? rowIndices : [...rowIndices].reverse();
  const renderedCols = boardAtTop ? colIndices : [...colIndices].reverse();
  const sideOrder: Array<"L" | "R"> = boardAtTop ? ["L", "R"] : ["R", "L"];

  const boardBar = (
    <div className="w-full rounded-xl bg-bg-elevated border border-accent/60 px-4 py-2 text-center text-[11px] font-bold uppercase tracking-widest text-accent">
      Board / Teacher Desk
    </div>
  );

  return (
    <div className="flex flex-col h-full min-h-[580px] gap-4">
      {/* Top Toolbar */}
      <section className="rounded-2xl bg-bg-surface border border-border p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedClassId ?? ""}
            onChange={(e) => setSelectedClassId(e.target.value)}
            aria-label="Class selector"
            className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-semibold text-text-main hover:border-accent focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer transition-colors"
          >
            {classes.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {cls.name} ({cls.student_count})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={sessionDate}
              onChange={(e) => setSessionDate(e.target.value || todayIso)}
              aria-label="Session date"
              className="rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-mono tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
            />
            {sessionDate !== todayIso && (
              <button
                type="button"
                onClick={() => setSessionDate(todayIso)}
                className="rounded-lg bg-bg-elevated border border-border px-2.5 py-1.5 text-[11px] font-semibold text-accent hover:border-accent cursor-pointer"
              >
                Today
              </button>
            )}
          </div>

          {/* Rows & Cols Steppers */}
          <div className="inline-flex items-center gap-2 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs">
            <label className="text-text-muted font-medium">Rows</label>
            <input
              type="number"
              min={1}
              max={8}
              value={deskRows}
              onChange={(e) =>
                void handleLayoutChange(Number.parseInt(e.target.value, 10) || 1, deskCols)
              }
              className="w-11 rounded-lg bg-bg-surface border border-border px-1.5 py-0.5 text-center font-mono tabular-nums font-bold text-text-main focus:outline-none"
            />
            <span className="text-text-muted">×</span>
            <label className="text-text-muted font-medium">Cols</label>
            <input
              type="number"
              min={1}
              max={6}
              value={deskCols}
              onChange={(e) =>
                void handleLayoutChange(deskRows, Number.parseInt(e.target.value, 10) || 1)
              }
              className="w-11 rounded-lg bg-bg-surface border border-border px-1.5 py-0.5 text-center font-mono tabular-nums font-bold text-text-main focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Segmented Orientation Toggle */}
          <div className="segmented-track">
            <button
              type="button"
              onClick={() => setBoardAtTop(true)}
              className={`rounded-lg px-2.5 py-1 text-[11px] cursor-pointer transition-colors ${
                boardAtTop
                  ? "segmented-pill-active"
                  : "font-medium text-text-muted hover:text-text-main"
              }`}
            >
              Board at Top
            </button>
            <button
              type="button"
              onClick={() => setBoardAtTop(false)}
              className={`rounded-lg px-2.5 py-1 text-[11px] cursor-pointer transition-colors ${
                !boardAtTop
                  ? "segmented-pill-active"
                  : "font-medium text-text-muted hover:text-text-main"
              }`}
            >
              Board at Bottom
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleAutoSeat()}
            disabled={unseatedStudents.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-bg-main hover:opacity-90 cursor-pointer disabled:opacity-45 transition-opacity"
          >
            <Wand2 className="h-3.5 w-3.5" />
            Auto-Seat Unseated
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer tabular-nums transition-colors"
          >
            {sidebarOpen ? (
              <ChevronRight className="h-3.5 w-3.5 text-accent" />
            ) : (
              <ChevronLeft className="h-3.5 w-3.5 text-accent" />
            )}
            Unseated ({unseatedStudents.length})
          </button>
        </div>
      </section>

      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl bg-bg-surface border border-accent px-4 py-2 text-xs font-semibold text-accent">
          {notice}
        </div>
      )}

      {/* Main Workspace: Paired Desk Grid + Collapsible Unseated Sidebar */}
      <div className="flex-1 flex gap-4 min-h-0">
        {/* Paired-Desk Classroom Grid */}
        <section className="flex-1 rounded-2xl bg-bg-surface border border-border p-5 flex flex-col gap-4 overflow-auto">
          {boardAtTop && boardBar}

          <div className="flex-1 flex flex-col justify-center gap-4 py-2">
            {renderedRows.map((r) => (
              <div
                key={`row-${r}`}
                className="flex items-stretch justify-center gap-x-6 min-w-fit"
              >
                {renderedCols.map((c) => (
                  <div
                    key={`desk-${r}-${c}`}
                    className="rounded-2xl bg-bg-elevated border border-border p-1.5 flex items-stretch gap-1"
                  >
                    {sideOrder.map((side) => {
                      const seatKey = `${r}:${c}:${side}`;
                      const student = seatMap.get(seatKey);
                      const ev = student ? eventMap.get(student.id) : undefined;
                      const isOver = dropTargetKey === seatKey;
                      const isDraggedSource =
                        activeDrag?.source === "seat" &&
                        activeDrag.sourceSeatKey === seatKey;
                      const att: AttendanceStatus = ev?.attendance ?? "present";
                      const behavior = ev?.behavior_color ?? null;
                      const isTask = student?.task_flag === 1;
                      const partCount = ev?.participation_count ?? 0;

                      return (
                        <div
                          key={seatKey}
                          data-drop-seat={seatKey}
                          onPointerDown={(e) => {
                            if (!student) return;
                            beginPointerDrag(e, student, "seat", seatKey);
                          }}
                          className={`relative w-32 min-h-[76px] rounded-xl p-2 flex flex-col justify-between transition-all select-none overflow-hidden ${
                            isOver
                              ? "border-2 border-accent ring-2 ring-accent/50 bg-bg-surface"
                              : student
                              ? "bg-bg-surface border border-border hover:border-accent cursor-grab active:cursor-grabbing"
                              : "bg-bg-main/50 border border-dashed border-border"
                          } ${
                            isDraggedSource
                              ? "opacity-40"
                              : student && att === "absent"
                              ? "opacity-55"
                              : ""
                          }`}
                        >
                          {/* Behavior left accent bar */}
                          {student && behavior && (
                            <span
                              className="absolute left-0 top-0 bottom-0 w-1.5"
                              style={{
                                backgroundColor: BEHAVIOR_BAR_COLOR[behavior],
                                borderRight:
                                  behavior === "black"
                                    ? "1px solid #ffffff"
                                    : undefined,
                              }}
                            />
                          )}

                          {/* Sticky Purple Task Marker (top-right corner, never hides behavior color) */}
                          {student && isTask && (
                            <span
                              title={
                                student.task_note
                                  ? `Task: ${student.task_note}`
                                  : "Marked for a task"
                              }
                              className="status-marker-task absolute top-1.5 right-1.5 h-3.5 w-3.5 rounded-full shadow-sm"
                            />
                          )}

                          {student ? (
                            <>
                              <div className="pl-1.5 pr-4">
                                <div className="text-xs font-bold text-text-main leading-tight line-clamp-2">
                                  {student.full_name}
                                </div>
                              </div>

                              <div className="pl-1.5 flex items-center justify-between gap-1 mt-1.5">
                                <div className="flex items-center gap-1">
                                  {behavior && (
                                    <span
                                      title={`Behavior: ${behavior}`}
                                      className={`${BEHAVIOR_DOT_CLASS[behavior]} inline-block h-3 w-3 rounded-full shrink-0`}
                                    />
                                  )}
                                  {att === "absent" && (
                                    <span className="attendance-badge-absent rounded px-1 py-0 text-[9px] font-extrabold leading-tight">
                                      ABS
                                    </span>
                                  )}
                                  {att === "late" && (
                                    <span className="attendance-badge-late rounded px-1 py-0 text-[9px] font-extrabold leading-tight">
                                      LATE
                                    </span>
                                  )}
                                </div>

                                <div className="flex items-center gap-1">
                                  {ev?.note && (
                                    <span title={`Note: ${ev.note}`}>
                                      <MessageSquare className="h-3 w-3 text-accent" />
                                    </span>
                                  )}
                                  {partCount > 0 && (
                                    <span className="rounded bg-bg-main border border-accent px-1 font-mono text-[9px] font-bold text-accent">
                                      +{partCount}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </>
                          ) : (
                            <div className="flex-1 flex flex-col items-center justify-center text-[10px] text-text-muted/60 font-mono">
                              <span>
                                R{r + 1}·C{c + 1}
                              </span>
                              <span>{side}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ))}
          </div>

          {!boardAtTop && boardBar}
        </section>

        {/* Collapsible Unseated Students Sidebar */}
        {sidebarOpen && (
          <aside
            data-drop-sidebar="true"
            className={`w-64 shrink-0 rounded-2xl bg-bg-surface border-2 p-4 flex flex-col gap-3 transition-colors ${
              dropTargetKey === "sidebar"
                ? "border-accent ring-2 ring-accent/40"
                : "border-border"
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-accent" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-text-main">
                  Unseated ({unseatedStudents.length})
                </h3>
              </div>
            </div>

            <div className="relative">
              <Search className="h-3.5 w-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter students..."
                className="w-full rounded-xl bg-bg-elevated border border-border pl-8 pr-2.5 py-1.5 text-xs text-text-main placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
              />
            </div>

            <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5 max-h-[420px]">
              {filteredUnseated.length === 0 ? (
                <div className="rounded-xl bg-bg-elevated border border-dashed border-border p-4 text-center text-[11px] text-text-muted">
                  {unseatedStudents.length === 0
                    ? "Every student is seated! Drop a seat here to unseat."
                    : "No matching students."}
                </div>
              ) : (
                filteredUnseated.map((student) => {
                  const isDragged =
                    activeDrag?.source === "sidebar" &&
                    activeDrag.student.id === student.id;
                  return (
                    <div
                      key={student.id}
                      onPointerDown={(e) =>
                        beginPointerDrag(e, student, "sidebar", null)
                      }
                      className={`rounded-xl bg-bg-elevated border border-border px-3 py-2 flex items-center justify-between gap-2 text-xs font-semibold text-text-main select-none touch-pan-y cursor-grab active:cursor-grabbing hover:border-accent transition-colors ${
                        isDragged ? "opacity-40" : ""
                      }`}
                    >
                      <span className="truncate">{student.full_name}</span>
                      {student.task_flag === 1 && (
                        <span
                          title={student.task_note ?? "Task"}
                          className="status-marker-task h-3 w-3 rounded-full shrink-0"
                        />
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <p className="text-[10px] text-text-muted text-center">
              Drag to assign or swap · Drop here to unseat
            </p>
          </aside>
        )}
      </div>

      {/* Bottom Status Bar: Legend & Live Attendance Counts */}
      <footer className="rounded-2xl bg-bg-surface border border-border px-5 py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-text-muted">
            <span className="status-marker-good h-3 w-3 rounded-full" />
            Good
          </span>
          <span className="inline-flex items-center gap-1.5 text-text-muted">
            <span className="status-marker-noisy h-3 w-3 rounded-full" />
            Noisy
          </span>
          <span className="inline-flex items-center gap-1.5 text-text-muted">
            <span className="status-marker-misbehavior h-3 w-3 rounded-full" />
            Misbehavior
          </span>
          <span className="inline-flex items-center gap-1.5 text-text-muted">
            <span className="status-marker-disinterest h-3 w-3 rounded-full" />
            Disinterest
          </span>
          <span className="inline-flex items-center gap-1.5 text-text-muted">
            <span className="status-marker-task h-3 w-3 rounded-full" />
            Sticky Task
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="attendance-badge-present rounded-full px-2.5 py-0.5 text-[11px] font-bold">
            Present: {attendanceSummary.present}
          </span>
          <span className="attendance-badge-absent rounded-full px-2.5 py-0.5 text-[11px] font-bold">
            Absent: {attendanceSummary.absent}
          </span>
          <span className="attendance-badge-late rounded-full px-2.5 py-0.5 text-[11px] font-bold">
            Late: {attendanceSummary.late}
          </span>
        </div>
      </footer>

      {/* Anchored In-Seat Action Popover */}
      {popover && popoverStudent && (
        <SeatActionPopover
          student={popoverStudent}
          event={eventMap.get(popoverStudent.id)}
          anchorRect={popover.anchorRect}
          sessionDate={sessionDate}
          onClose={() => setPopover(null)}
          onSaveEvent={(patch) => void handleSaveEvent(popoverStudent.id, patch)}
          onSaveTaskFlag={(flag, note) =>
            void handleSaveTaskFlag(popoverStudent.id, flag, note)
          }
          onUnseat={() => void handleUnseatFromPopover(popoverStudent.id)}
          onOpenProfile={() => {
            const targetId = popoverStudent.id;
            setPopover(null);
            setProfileStudentId(targetId);
          }}
        />
      )}

      <StudentProfileDrawer
        studentId={profileStudentId}
        onClose={() => setProfileStudentId(null)}
        onDataChanged={() => {
          void loadSession(selectedClassId, sessionDate);
          void refreshActiveClassData();
        }}
      />

      {/* Floating Ghost Pill while Pointer-Dragging */}
      {activeDrag && (
        <div
          style={{
            left: `${activeDrag.x + 12}px`,
            top: `${activeDrag.y - 18}px`,
          }}
          className="fixed z-50 pointer-events-none flex items-center gap-2 rounded-xl bg-bg-surface border-2 border-accent px-3 py-1.5 text-xs font-bold text-text-main shadow-2xl max-w-[220px]"
        >
          <span className="truncate">{activeDrag.student.full_name}</span>
          {activeDrag.student.task_flag === 1 && (
            <span className="status-marker-task h-3 w-3 rounded-full shrink-0" />
          )}
        </div>
      )}
    </div>
  );
}
