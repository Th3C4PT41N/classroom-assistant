import { useEffect, useMemo, useState } from "react";
import { Clock, Save, X } from "lucide-react";
import { createClass, updateClass } from "../../lib/tauri";
import type { TextbookManifestEntry } from "../../types/curriculum";
import {
  GRADE_OPTIONS,
  WEEKDAYS,
  type ClassRecord,
  type ScheduleSlot,
} from "../../types/models";

interface ClassFormModalProps {
  textbooks: TextbookManifestEntry[];
  editingClass: ClassRecord | null;
  onClose: () => void;
  onSaved: (saved: ClassRecord) => void;
}

function parseInitialSchedule(raw: string | undefined): ScheduleSlot[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (s): s is ScheduleSlot =>
            Boolean(s && typeof s.day === "string" && typeof s.start_time === "string")
        )
      : [];
  } catch {
    return [];
  }
}

export function ClassFormModal({
  textbooks,
  editingClass,
  onClose,
  onSaved,
}: ClassFormModalProps) {
  const initialGrade = editingClass?.grade ?? "common_core";
  const [name, setName] = useState(editingClass?.name ?? "");
  const [grade, setGrade] = useState(initialGrade);
  const [textbookId, setTextbookId] = useState(editingClass?.textbook_id ?? "");
  const [slots, setSlots] = useState<ScheduleSlot[]>(() =>
    parseInitialSchedule(editingClass?.schedule_json)
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredTextbooks = useMemo(
    () => textbooks.filter((tb) => tb.grade === grade),
    [textbooks, grade]
  );

  // Keep textbook selection synced when grade changes
  useEffect(() => {
    if (filteredTextbooks.length === 0) {
      setTextbookId("");
      return;
    }
    const stillValid = filteredTextbooks.some((tb) => tb.id === textbookId);
    if (!stillValid) {
      setTextbookId(filteredTextbooks[0].id);
    }
  }, [filteredTextbooks, textbookId]);

  const toggleDay = (day: string) => {
    setSlots((prev) => {
      const exists = prev.some((s) => s.day === day);
      if (exists) {
        return prev.filter((s) => s.day !== day);
      }
      const next = [...prev, { day, start_time: "08:30" }];
      next.sort(
        (a, b) =>
          WEEKDAYS.indexOf(a.day as (typeof WEEKDAYS)[number]) -
          WEEKDAYS.indexOf(b.day as (typeof WEEKDAYS)[number])
      );
      return next;
    });
  };

  const updateDayTime = (day: string, startTime: string) => {
    setSlots((prev) =>
      prev.map((s) => (s.day === day ? { ...s, start_time: startTime } : s))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("Please enter a class name.");
      return;
    }
    if (!textbookId) {
      setError("Please select a textbook for this grade.");
      return;
    }

    setSaving(true);
    try {
      const scheduleJson = JSON.stringify(slots);
      const saved = editingClass
        ? await updateClass({
            id: editingClass.id,
            name: name.trim(),
            grade,
            textbook_id: textbookId,
            schedule_json: scheduleJson,
            desk_rows: editingClass.desk_rows,
            desk_cols: editingClass.desk_cols,
          })
        : await createClass({
            name: name.trim(),
            grade,
            textbook_id: textbookId,
            schedule_json: scheduleJson,
          });
      onSaved(saved);
    } catch (err) {
      setError(String(err));
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
    >
      <div className="w-full max-w-xl rounded-2xl bg-bg-surface border border-border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div>
            <h3 className="text-base font-bold text-text-main">
              {editingClass ? "Edit Class" : "Create New Class"}
            </h3>
            <p className="text-xs text-text-muted">
              Configure grade, textbook curriculum, and weekly timetable.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-text-muted hover:text-text-main hover:bg-bg-main cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1.5">
              Class Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., TC-S1, 1BAC-SE2, 2BAC-PC1"
              autoFocus
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-text-muted mb-1.5">
                Grade
              </label>
              <select
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
                className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
              >
                {GRADE_OPTIONS.map((g) => (
                  <option key={g.key} value={g.key}>
                    {g.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-text-muted mb-1.5">
                Textbook
              </label>
              <select
                value={textbookId}
                onChange={(e) => setTextbookId(e.target.value)}
                disabled={filteredTextbooks.length === 0}
                className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-50"
              >
                {filteredTextbooks.length === 0 && (
                  <option value="">No textbooks found</option>
                )}
                {filteredTextbooks.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    {tb.title} ({tb.default_sessions_per_week}/wk)
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Weekly Schedule Selector */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-text-muted flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-accent" />
                Weekly Schedule
              </label>
              <span className="text-[11px] text-text-muted">
                {slots.length} session{slots.length === 1 ? "" : "s"} / week
              </span>
            </div>

            <div className="flex flex-wrap gap-2 mb-3">
              {WEEKDAYS.map((day) => {
                const selected = slots.some((s) => s.day === day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleDay(day)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold border cursor-pointer transition-colors ${
                      selected
                        ? "bg-accent border-accent text-bg-main"
                        : "bg-bg-main border-border text-text-muted hover:text-text-main hover:border-accent/60"
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>

            {slots.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {slots.map((slot) => (
                  <div
                    key={slot.day}
                    className="rounded-xl bg-bg-main border border-border px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <span className="text-xs font-bold text-text-main">{slot.day}</span>
                    <input
                      type="time"
                      value={slot.start_time}
                      onChange={(e) => updateDayTime(slot.day, e.target.value)}
                      className="rounded-lg bg-bg-surface border border-border px-2 py-1 text-xs font-mono text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl bg-bg-main border border-border px-4 py-3 text-xs text-text-muted">
                Select one or more weekdays above to enable holiday-aware date projection.
              </div>
            )}
          </div>

          {!editingClass && (
            <div className="rounded-xl bg-bg-main border border-border px-4 py-3 text-xs text-text-muted">
              Default grade columns (<span className="font-semibold text-text-main">Quiz 1</span>,{" "}
              <span className="font-semibold text-text-main">Quiz 2</span>,{" "}
              <span className="font-semibold text-text-main">Global Exam</span>,{" "}
              <span className="font-semibold text-text-main">Participation / Extra</span>) will be
              seeded automatically for both Semester 1 and Semester 2 (25% each, max 20.0).
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-bg-main border border-border px-4 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving..." : editingClass ? "Save Changes" : "Create Class"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
