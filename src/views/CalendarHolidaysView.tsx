import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarOff, Pencil, Plus, RefreshCw, Save, Trash2, X } from "lucide-react";
import { useGcalSync } from "../context/GcalSyncContext";
import {
  countDaysInclusive,
  formatShortDate,
  getTodayIso,
} from "../lib/rosterParser";
import {
  createHoliday,
  deleteHoliday,
  listHolidays,
  updateHoliday,
} from "../lib/tauri";
import type { HolidayRecord } from "../types/models";

export function CalendarHolidaysView() {
  const { status: gcalStatus, syncing: gcalSyncing, syncNow, scheduleAutoSync } =
    useGcalSync();
  const today = useMemo(() => getTodayIso(), []);
  const [holidays, setHolidays] = useState<HolidayRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [dateStart, setDateStart] = useState(today);
  const [dateEnd, setDateEnd] = useState(today);
  const [endTouched, setEndTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadHolidays = useCallback(async () => {
    try {
      const list = await listHolidays();
      setHolidays(list);
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHolidays();
  }, [loadHolidays]);

  const { upcoming, past } = useMemo(() => {
    const up: HolidayRecord[] = [];
    const pa: HolidayRecord[] = [];
    for (const h of holidays) {
      if (h.date_end >= today) {
        up.push(h);
      } else {
        pa.push(h);
      }
    }
    up.sort((a, b) => a.date_start.localeCompare(b.date_start));
    pa.sort((a, b) => b.date_start.localeCompare(a.date_start));
    return { upcoming: up, past: pa };
  }, [holidays, today]);

  const resetForm = () => {
    setEditingId(null);
    setLabel("");
    setDateStart(today);
    setDateEnd(today);
    setEndTouched(false);
  };

  const handleStartChange = (nextStart: string) => {
    setDateStart(nextStart);
    if (!endTouched || dateEnd < nextStart) {
      setDateEnd(nextStart);
    }
  };

  const handleEdit = (holiday: HolidayRecord) => {
    setEditingId(holiday.id);
    setLabel(holiday.label);
    setDateStart(holiday.date_start);
    setDateEnd(holiday.date_end);
    setEndTouched(holiday.date_end !== holiday.date_start);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!label.trim()) {
      setError("Please provide a holiday or break label.");
      return;
    }
    setSaving(true);
    try {
      if (editingId) {
        await updateHoliday(editingId, dateStart, dateEnd, label.trim());
      } else {
        await createHoliday(dateStart, dateEnd, label.trim());
      }
      resetForm();
      await loadHolidays();
      scheduleAutoSync();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteHoliday(id);
      if (editingId === id) resetForm();
      await loadHolidays();
      scheduleAutoSync();
    } catch (err) {
      setError(String(err));
    }
  };

  const renderHolidayRow = (h: HolidayRecord, isPast: boolean) => {
    const days = countDaysInclusive(h.date_start, h.date_end);
    const isActiveToday = h.date_start <= today && today <= h.date_end;
    const isSingle = h.date_start === h.date_end;

    return (
      <div
        key={h.id}
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bg-elevated border px-4 py-3 ${
          isActiveToday ? "border-accent ring-1 ring-accent" : "border-border"
        } ${isPast ? "opacity-75" : ""}`}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-sm text-text-main">{h.label}</span>
            {isActiveToday && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-0.5 text-[10px] font-bold text-bg-main">
                <span className="h-1.5 w-1.5 rounded-full bg-bg-main" />
                Active Today
              </span>
            )}
            <span className="rounded-full bg-bg-surface border border-border px-2 py-0.5 text-[10px] font-semibold tabular-nums text-text-muted">
              {days} day{days === 1 ? "" : "s"}
            </span>
          </div>
          <div className="text-xs font-mono tabular-nums text-text-muted mt-0.5">
            {isSingle
              ? formatShortDate(h.date_start)
              : `${formatShortDate(h.date_start)} → ${formatShortDate(h.date_end)}`}
            <span className="ml-2 opacity-75">
              ({isSingle ? h.date_start : `${h.date_start} to ${h.date_end}`})
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => handleEdit(h)}
            aria-label={`Edit ${h.label}`}
            className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-text-main hover:border-accent cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleDelete(h.id)}
            aria-label={`Delete ${h.label}`}
            className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-[#ef4444] cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const formDays = countDaysInclusive(dateStart, dateEnd);

  return (
    <div className="space-y-6 max-w-4xl">
      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}

      {/* Add / Edit Holiday Form */}
      <section className="rounded-2xl bg-bg-surface border border-border p-6">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-bg-main border border-border flex items-center justify-center text-accent">
              <CalendarOff className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-bold text-text-main">
                {editingId ? "Edit Holiday / Break" : "Add Holiday, Strike, or Day Off"}
              </h3>
              <p className="text-xs text-text-muted">
                Dates inside any range are automatically skipped by Dashboard schedule
                projections.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {gcalStatus?.connected && (
              <button
                type="button"
                disabled={gcalSyncing}
                onClick={() => void syncNow(false)}
                className="inline-flex items-center gap-1.5 rounded-full bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-50 transition-colors"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-accent ${gcalSyncing ? "animate-spin" : ""}`}
                />
                {gcalSyncing ? "Syncing..." : "Sync Calendar"}
              </button>
            )}
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="inline-flex items-center gap-1 rounded-lg bg-bg-elevated border border-border px-2.5 py-1.5 text-xs text-text-muted hover:text-text-main cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
                Cancel Edit
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label className="block text-xs font-semibold text-text-muted mb-1">
              Label
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g., Winter Break, Strike, Sick Day"
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-xs font-semibold text-text-muted mb-1">
              Start Date
            </label>
            <input
              type="date"
              value={dateStart}
              onChange={(e) => handleStartChange(e.target.value)}
              className="w-full rounded-xl bg-bg-elevated border border-border px-3 py-2 text-sm tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div className="md:col-span-3">
            <label className="flex items-center justify-between text-xs font-semibold text-text-muted mb-1">
              <span>End Date</span>
              <span className="font-mono tabular-nums text-[10px] text-accent">
                {formDays}d
              </span>
            </label>
            <input
              type="date"
              value={dateEnd}
              min={dateStart}
              onChange={(e) => {
                setDateEnd(e.target.value);
                setEndTouched(true);
              }}
              className="w-full rounded-xl bg-bg-elevated border border-border px-3 py-2 text-sm tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <div className="md:col-span-1">
            <button
              type="submit"
              disabled={saving || !label.trim()}
              className="w-full inline-flex items-center justify-center gap-1 rounded-xl bg-accent px-3 py-2.5 text-xs font-bold text-bg-main disabled:opacity-45 cursor-pointer"
              title={editingId ? "Save Changes" : "Add Holiday"}
            >
              {editingId ? <Save className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            </button>
          </div>
        </form>
      </section>

      {loading ? (
        <div className="rounded-2xl bg-bg-surface border border-border p-8 text-center text-sm text-text-muted">
          Loading holidays...
        </div>
      ) : (
        <>
          {/* Upcoming & Active */}
          <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-text-main">
                Upcoming & Active Holidays
              </h3>
              <span className="text-xs text-text-muted">{upcoming.length} entries</span>
            </div>
            {upcoming.length === 0 ? (
              <div className="rounded-xl bg-bg-main border border-border p-6 text-center text-xs text-text-muted">
                No upcoming holidays or breaks scheduled.
              </div>
            ) : (
              <div className="space-y-2">{upcoming.map((h) => renderHolidayRow(h, false))}</div>
            )}
          </section>

          {/* Past */}
          {past.length > 0 && (
            <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-text-main">Past Holidays</h3>
                <span className="text-xs text-text-muted">{past.length} entries</span>
              </div>
              <div className="space-y-2">{past.map((h) => renderHolidayRow(h, true))}</div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
