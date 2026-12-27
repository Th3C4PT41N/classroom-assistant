import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Keyboard, RotateCcw } from "lucide-react";
import {
  getShortcutsStatus,
  isTauriRuntime,
  resetShortcutsConfig,
  updateShortcutsConfig,
} from "../../lib/tauri";
import type { ShortcutBinding, ShortcutStatus } from "../../types/projector";

function formatKeyEvent(e: KeyboardEvent): string | null {
  const key = e.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) return null;

  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");

  if (mods.length === 0) return null;

  let normalizedKey = key.length === 1 ? key.toUpperCase() : key;
  if (normalizedKey === " ") normalizedKey = "Space";

  return [...mods, normalizedKey].join("+");
}

export function ShortcutsPanel() {
  const [statuses, setStatuses] = useState<ShortcutStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rebindingAction, setRebindingAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatuses = useCallback(async () => {
    try {
      const list = await getShortcutsStatus();
      setStatuses(list);
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatuses();
  }, [loadStatuses]);

  const applyBindings = useCallback(async (nextBindings: ShortcutBinding[]) => {
    setSaving(true);
    setError(null);
    try {
      const updated = await updateShortcutsConfig(nextBindings);
      setStatuses(updated);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }, []);

  // Capture keydown combo while rebinding
  useEffect(() => {
    if (!rebindingAction) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        setRebindingAction(null);
        return;
      }

      const combo = formatKeyEvent(e);
      if (!combo) return;

      const next: ShortcutBinding[] = statuses.map((s) => ({
        action: s.action,
        label: s.label,
        shortcut: s.action === rebindingAction ? combo : s.shortcut,
        enabled: s.action === rebindingAction ? true : s.enabled,
      }));
      setRebindingAction(null);
      void applyBindings(next);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [rebindingAction, statuses, applyBindings]);

  const handleToggleEnabled = (action: string) => {
    const next: ShortcutBinding[] = statuses.map((s) => ({
      action: s.action,
      label: s.label,
      shortcut: s.shortcut,
      enabled: s.action === action ? !s.enabled : s.enabled,
    }));
    void applyBindings(next);
  };

  const handleReset = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await resetShortcutsConfig();
      setStatuses(updated);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  if (!isTauriRuntime()) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-6 text-sm text-text-muted">
        Global Windows shortcuts are active only in the Tauri desktop app.
      </div>
    );
  }

  return (
    <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-5 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-bg-main border border-border flex items-center justify-center text-accent">
            <Keyboard className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-text-main">
              Global Windows Hotkeys
            </h3>
            <p className="text-xs text-text-muted">
              Work system-wide even when your browser or HTML slides are focused.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => void handleReset()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-bg-main border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Defaults
        </button>
      </div>

      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}

      {loading ? (
        <div className="py-8 text-center text-sm text-text-muted">
          Loading shortcut registrations...
        </div>
      ) : (
        <div className="space-y-3">
          {statuses.map((item) => {
            const isRebinding = rebindingAction === item.action;
            return (
              <div
                key={item.action}
                className="rounded-xl bg-bg-elevated border border-border p-4 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleToggleEnabled(item.action)}
                      aria-label={`Toggle ${item.label}`}
                      className={`h-6 w-11 rounded-full border transition-colors p-0.5 cursor-pointer shrink-0 ${
                        item.enabled
                          ? "bg-accent border-accent"
                          : "bg-bg-surface border-border"
                      }`}
                    >
                      <span
                        className={`block h-4.5 w-4.5 rounded-full bg-bg-main transition-transform ${
                          item.enabled ? "translate-x-5" : "translate-x-0"
                        }`}
                      />
                    </button>

                    <div className="min-w-0">
                      <div className="text-sm font-bold text-text-main">
                        {item.label}
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 text-[11px]">
                        {item.enabled ? (
                          item.registered ? (
                            <span className="inline-flex items-center gap-1 text-[#22c55e] font-semibold">
                              <CheckCircle2 className="h-3 w-3" />
                              Registered
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#f59e0b] font-semibold">
                              <AlertTriangle className="h-3 w-3" />
                              Not Registered
                            </span>
                          )
                        ) : (
                          <span className="text-text-muted">Disabled</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <kbd className="rounded-lg bg-bg-surface border border-border px-3 py-1.5 font-mono text-xs font-bold text-text-main">
                      {isRebinding ? "Press keys... (Esc)" : item.shortcut}
                    </kbd>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        setRebindingAction(isRebinding ? null : item.action)
                      }
                      className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        isRebinding
                          ? "bg-accent border-accent text-bg-main"
                          : "bg-bg-surface border-border text-text-main hover:border-accent"
                      }`}
                    >
                      {isRebinding ? "Cancel" : "Rebind"}
                    </button>
                  </div>
                </div>

                {item.error && (
                  <div className="wcag-warning-banner rounded-lg px-3 py-2 text-xs flex items-start gap-2">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#f59e0b] mt-0.5" />
                    <span>{item.error}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="text-xs text-text-muted">
        Click <span className="font-semibold text-text-main">Rebind</span> and press a
        modifier combination (for example <code className="font-mono">Ctrl+Alt+R</code>).
        All changes are persisted in SQLite settings.
      </p>
    </section>
  );
}
