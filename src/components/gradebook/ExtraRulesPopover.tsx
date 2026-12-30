import { useState } from "react";
import { Save, X } from "lucide-react";
import { saveExtraRubricSettings } from "../../lib/tauri";
import type {
  ExtraRubricRules,
  ExtraRubricSettings,
  RoundingMode,
  SemesterDateRanges,
} from "../../types/models";

interface ExtraRulesPopoverProps {
  settings: ExtraRubricSettings;
  onClose: () => void;
  onSaved: (updated: ExtraRubricSettings) => void;
}

export function ExtraRulesPopover({
  settings,
  onClose,
  onSaved,
}: ExtraRulesPopoverProps) {
  const [ranges, setRanges] = useState<SemesterDateRanges>({
    ...settings.semester_ranges,
  });
  const [rules, setRules] = useState<ExtraRubricRules>({
    ...settings.rules,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const updated = await saveExtraRubricSettings(ranges, rules);
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const setDelta = (key: keyof ExtraRubricRules, raw: string) => {
    const val = Number(raw);
    if (Number.isFinite(val)) {
      setRules((prev) => ({ ...prev, [key]: val }));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
    >
      <div className="w-full max-w-lg rounded-2xl bg-bg-surface border border-border shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div>
            <h3 className="text-base font-bold text-text-main">
              Rubric Rules &amp; Semester Dates
            </h3>
            <p className="text-xs text-text-muted mt-0.5">
              Leave dates blank to include all logged sessions.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rules modal"
            className="rounded-lg p-1 text-text-muted hover:text-text-main cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-3.5 py-2 text-xs">
              {error}
            </div>
          )}

          {/* Semester Date Ranges */}
          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-muted">
              Semester Date Ranges
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(
                [
                  { label: "Semester 1 Start", key: "semester_1_start" },
                  { label: "Semester 1 End", key: "semester_1_end" },
                  { label: "Semester 2 Start", key: "semester_2_start" },
                  { label: "Semester 2 End", key: "semester_2_end" },
                ] as const
              ).map((field) => (
                <div key={field.key}>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-text-muted">
                      {field.label}
                    </label>
                    {ranges[field.key] && (
                      <button
                        type="button"
                        onClick={() =>
                          setRanges((prev) => ({ ...prev, [field.key]: "" }))
                        }
                        className="text-[10px] text-accent hover:underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <input
                    type="date"
                    value={ranges[field.key]}
                    onChange={(e) =>
                      setRanges((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                    className="w-full rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Behavior Deltas */}
          <div className="space-y-3 pt-2 border-t border-border">
            <h4 className="text-xs font-bold uppercase tracking-wider text-text-muted">
              Behavior / Attendance Deltas (from 5.0 base)
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {(
                [
                  { label: "Absent", key: "absent_delta", dotClass: "attendance-badge-absent" },
                  { label: "Late", key: "late_delta", dotClass: "attendance-badge-late" },
                  { label: "Good (Green)", key: "green_delta", dotClass: "status-marker-good" },
                  { label: "Noisy (Yellow)", key: "yellow_delta", dotClass: "status-marker-noisy" },
                  { label: "Misbeh. (Red)", key: "red_delta", dotClass: "status-marker-misbehavior" },
                  { label: "Disint. (Black)", key: "black_delta", dotClass: "status-marker-disinterest" },
                ] as const
              ).map((item) => (
                <div key={item.key}>
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-text-muted mb-1">
                    <span className={`${item.dotClass} inline-block h-2.5 w-2.5 rounded-full`} />
                    {item.label}
                  </label>
                  <input
                    type="number"
                    step="0.25"
                    min="-5"
                    max="5"
                    value={rules[item.key]}
                    onChange={(e) => setDelta(item.key, e.target.value)}
                    className="w-full rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-mono tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Participation Target & Rounding */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-border">
            <div>
              <label className="block text-[11px] font-semibold text-text-muted mb-1">
                Participation Target (+1 marks for 5/5)
              </label>
              <input
                type="number"
                step="1"
                min="1"
                max="100"
                value={rules.participation_target}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (Number.isFinite(n) && n >= 1) {
                    setRules((prev) => ({ ...prev, participation_target: n }));
                  }
                }}
                className="w-full rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-mono tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-text-muted mb-1">
                Total (/20) Rounding
              </label>
              <div className="segmented-track w-full justify-between">
                {(["exact", "0.25", "0.5"] as RoundingMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setRules((prev) => ({ ...prev, rounding: mode }))}
                    className={`flex-1 rounded-lg px-2 py-1 text-xs cursor-pointer transition-colors ${
                      rules.rounding === mode
                        ? "segmented-pill-active"
                        : "font-medium text-text-muted hover:text-text-main"
                    }`}
                  >
                    {mode === "exact" ? "Exact" : mode}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Auto-Sync Toggles */}
          <div className="space-y-2.5 pt-2 border-t border-border">
            <label className="flex items-start gap-2.5 cursor-pointer text-xs text-text-main">
              <input
                type="checkbox"
                checked={rules.auto_sync}
                onChange={(e) =>
                  setRules((prev) => ({ ...prev, auto_sync: e.target.checked }))
                }
                className="mt-0.5 accent-accent"
              />
              <span>
                <span className="font-semibold">Auto-sync to Gradebook</span>
                <span className="block text-[11px] text-text-muted">
                  Automatically push recalculated scores when editing rubric fields or logging seating chart events.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer text-xs text-text-main">
              <input
                type="checkbox"
                checked={rules.sync_incomplete}
                onChange={(e) =>
                  setRules((prev) => ({ ...prev, sync_incomplete: e.target.checked }))
                }
                className="mt-0.5 accent-accent"
              />
              <span>
                <span className="font-semibold">Sync incomplete rows</span>
                <span className="block text-[11px] text-text-muted">
                  When off, Gradebook cells are not overwritten until both Homework and Notebook scores are entered.
                </span>
              </span>
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-bg-elevated border border-border px-4 py-2 text-xs font-semibold text-text-main cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main cursor-pointer disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving..." : "Save Rules"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
