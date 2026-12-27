import { useState } from "react";
import { PlusCircle, X } from "lucide-react";
import { getTodayIso } from "../../lib/rosterParser";
import { logSession } from "../../lib/tauri";

interface InsertSessionModalProps {
  classId: string;
  className: string;
  onClose: () => void;
  onInserted: () => void;
}

const PRESET_TITLES = ["Quiz", "Review", "Remediation", "Test Correction"];

export function InsertSessionModal({
  classId,
  className,
  onClose,
  onInserted,
}: InsertSessionModalProps) {
  const [title, setTitle] = useState("");
  const [sessionDate, setSessionDate] = useState(getTodayIso());
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Please enter a custom session title.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await logSession({
        class_id: classId,
        status: "inserted",
        session_date: sessionDate,
        custom_title: title.trim(),
        notes: notes.trim() || null,
      });
      onInserted();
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
      <div className="w-full max-w-md rounded-2xl bg-bg-surface border border-border shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div>
            <h3 className="text-base font-bold text-text-main">
              Insert Custom Session
            </h3>
            <p className="text-xs text-text-muted">
              {className} · Logs a session without advancing the textbook pointer.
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

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">
              {error}
            </div>
          )}

          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-2">
              Quick Presets
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_TITLES.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setTitle(preset)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                    title === preset
                      ? "bg-accent border-accent text-bg-main font-semibold"
                      : "bg-bg-main border-border text-text-muted hover:text-text-main hover:border-accent/60"
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">
              Session Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Unit 2 Quiz, Grammar Remediation"
              autoFocus
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">
              Date
            </label>
            <input
              type="date"
              value={sessionDate}
              onChange={(e) => setSessionDate(e.target.value)}
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">
              Notes (Optional)
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Optional reminder or session summary..."
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-bg-main border border-border px-4 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !title.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main disabled:opacity-45 cursor-pointer"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              {saving ? "Logging..." : "Insert Session"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
