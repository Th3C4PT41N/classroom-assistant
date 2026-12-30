import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Minus, Plus, User, UserMinus, X } from "lucide-react";
import type {
  AttendanceStatus,
  BehaviorColor,
  StudentRecord,
  StudentSessionEvent,
} from "../../types/models";

interface SeatActionPopoverProps {
  student: StudentRecord;
  event: StudentSessionEvent | undefined;
  anchorRect: DOMRect;
  sessionDate: string;
  onClose: () => void;
  onSaveEvent: (patch: {
    attendance: AttendanceStatus;
    behaviorColor: BehaviorColor | null;
    participationCount: number;
    note: string | null;
  }) => void;
  onSaveTaskFlag: (taskFlag: boolean, taskNote: string | null) => void;
  onUnseat: () => void;
  onOpenProfile?: () => void;
}

const BEHAVIOR_OPTIONS: Array<{
  key: BehaviorColor;
  label: string;
  className: string;
}> = [
  { key: "green", label: "Good", className: "status-marker-good" },
  { key: "yellow", label: "Noisy", className: "status-marker-noisy" },
  { key: "red", label: "Misbeh.", className: "status-marker-misbehavior" },
  { key: "black", label: "Disint.", className: "status-marker-disinterest" },
];

export function SeatActionPopover({
  student,
  event,
  anchorRect,
  sessionDate,
  onClose,
  onSaveEvent,
  onSaveTaskFlag,
  onUnseat,
  onOpenProfile,
}: SeatActionPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({
    left: anchorRect.right + 8,
    top: anchorRect.top,
  });

  const attendance: AttendanceStatus = event?.attendance ?? "present";
  const behaviorColor: BehaviorColor | null = event?.behavior_color ?? null;
  const participationCount: number = event?.participation_count ?? 0;

  const [noteDraft, setNoteDraft] = useState(event?.note ?? "");
  const [taskFlag, setTaskFlag] = useState(student.task_flag === 1);
  const [taskNoteDraft, setTaskNoteDraft] = useState(student.task_note ?? "");

  useEffect(() => {
    setNoteDraft(event?.note ?? "");
  }, [event?.note, student.id, sessionDate]);

  useEffect(() => {
    setTaskFlag(student.task_flag === 1);
    setTaskNoteDraft(student.task_note ?? "");
  }, [student.id, student.task_flag, student.task_note]);

  // Clamp cleanly inside viewport
  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const width = el.offsetWidth || 320;
    const height = el.offsetHeight || 380;
    const pad = 12;

    let left = anchorRect.right + 10;
    if (left + width > window.innerWidth - pad) {
      left = anchorRect.left - width - 10;
    }
    left = Math.max(pad, Math.min(left, window.innerWidth - width - pad));

    let top = anchorRect.top;
    if (top + height > window.innerHeight - pad) {
      top = window.innerHeight - height - pad;
    }
    top = Math.max(pad, top);

    setCoords({ left, top });
  }, [anchorRect]);

  // Close on Escape or click outside
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [onClose]);

  const emitEvent = (overrides: {
    attendance?: AttendanceStatus;
    behaviorColor?: BehaviorColor | null;
    participationCount?: number;
    note?: string | null;
  }) => {
    onSaveEvent({
      attendance: overrides.attendance ?? attendance,
      behaviorColor:
        overrides.behaviorColor !== undefined
          ? overrides.behaviorColor
          : behaviorColor,
      participationCount:
        overrides.participationCount !== undefined
          ? overrides.participationCount
          : participationCount,
      note: overrides.note !== undefined ? overrides.note : noteDraft || null,
    });
  };

  const handleToggleTaskFlag = () => {
    const next = !taskFlag;
    setTaskFlag(next);
    onSaveTaskFlag(next, next ? taskNoteDraft.trim() || null : null);
  };

  const handleSaveTaskNote = () => {
    const active = true;
    setTaskFlag(active);
    onSaveTaskFlag(active, taskNoteDraft.trim() || null);
  };

  const rowLabel = student.seat_row !== null ? `Row ${student.seat_row + 1}` : "Unseated";
  const colLabel = student.seat_col !== null ? `Desk ${student.seat_col + 1}` : "";
  const sideLabel = student.seat_side ?? "";

  return (
    <div
      ref={popoverRef}
      style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
      className="fixed z-50 w-80 rounded-2xl bg-bg-surface border-2 border-border shadow-2xl p-4 space-y-3.5"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-border pb-2.5">
        <div className="min-w-0">
          <h4 className="font-bold text-sm text-text-main truncate">
            {student.full_name}
          </h4>
          <p className="text-[11px] text-text-muted">
            {rowLabel}
            {colLabel ? ` · ${colLabel} (${sideLabel})` : ""} · {sessionDate}
          </p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onUnseat}
            title="Move to Unseated sidebar"
            className="rounded-lg bg-bg-main border border-border p-1.5 text-text-muted hover:text-[#ef4444] cursor-pointer"
          >
            <UserMinus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close popover"
            className="rounded-lg p-1.5 text-text-muted hover:text-text-main hover:bg-bg-main cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Attendance (per-session) */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1.5">
          Attendance (Today)
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { key: "present", label: "Present", activeCls: "attendance-badge-present" },
              { key: "late", label: "Late", activeCls: "attendance-badge-late" },
              { key: "absent", label: "Absent", activeCls: "attendance-badge-absent" },
            ] as const
          ).map((opt) => {
            const active = attendance === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => emitEvent({ attendance: opt.key })}
                className={`rounded-lg px-2 py-1.5 text-xs font-bold cursor-pointer transition-all ${
                  active
                    ? opt.activeCls
                    : "bg-bg-main border border-border text-text-muted hover:text-text-main"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Behavior Color (per-session) */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
            Behavior (Session)
          </span>
          {behaviorColor && (
            <button
              type="button"
              onClick={() => emitEvent({ behaviorColor: null })}
              className="text-[10px] font-semibold text-accent hover:underline cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {BEHAVIOR_OPTIONS.map((opt) => {
            const active = behaviorColor === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() =>
                  emitEvent({ behaviorColor: active ? null : opt.key })
                }
                className={`${opt.className} rounded-lg py-1.5 text-[10px] font-extrabold cursor-pointer transition-transform ${
                  active ? "ring-2 ring-accent scale-[1.03]" : "opacity-80 hover:opacity-100"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sticky Purple Task Marker (persists across dates on students table) */}
      <div className="rounded-xl bg-bg-main border border-border p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-text-main">
            <span className="status-marker-task inline-block h-3 w-3 rounded-full" />
            Sticky Task Marker
          </span>
          <button
            type="button"
            onClick={handleToggleTaskFlag}
            className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold cursor-pointer ${
              taskFlag
                ? "status-marker-task"
                : "bg-bg-surface border border-border text-text-muted"
            }`}
          >
            {taskFlag ? "Active" : "Off"}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={taskNoteDraft}
            onChange={(e) => setTaskNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSaveTaskNote();
              }
            }}
            onBlur={() => {
              if (taskFlag) {
                onSaveTaskFlag(true, taskNoteDraft.trim() || null);
              }
            }}
            placeholder="Task note (e.g., Present vocab)"
            className="flex-1 rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-xs text-text-main placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <button
            type="button"
            onClick={handleSaveTaskNote}
            className="rounded-lg bg-bg-surface border border-border px-2 py-1 text-[10px] font-bold text-text-main hover:border-accent cursor-pointer shrink-0"
          >
            Save
          </button>
        </div>
      </div>

      {/* Participation & Session Note */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
            Participation
          </span>
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              disabled={participationCount <= 0}
              onClick={() =>
                emitEvent({
                  participationCount: Math.max(0, participationCount - 1),
                })
              }
              aria-label="Decrease participation"
              className="rounded-lg bg-bg-main border border-border p-1 text-text-main hover:border-accent cursor-pointer disabled:opacity-40"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="w-8 text-center font-mono text-sm font-bold text-text-main">
              {participationCount}
            </span>
            <button
              type="button"
              onClick={() =>
                emitEvent({ participationCount: participationCount + 1 })
              }
              aria-label="Increase participation"
              className="rounded-lg bg-bg-main border border-border p-1 text-text-main hover:border-accent cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                emitEvent({ note: noteDraft.trim() || null });
              }
            }}
            onBlur={() => emitEvent({ note: noteDraft.trim() || null })}
            placeholder="Session note..."
            className="flex-1 rounded-lg bg-bg-main border border-border px-2.5 py-1.5 text-xs text-text-main placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          />
        </div>
      </div>

      {onOpenProfile && (
        <div className="pt-2 border-t border-border">
          <button
            type="button"
            onClick={onOpenProfile}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent hover:text-accent cursor-pointer transition-colors"
          >
            <User className="h-3.5 w-3.5" />
            View Full Profile
          </button>
        </div>
      )}
    </div>
  );
}
