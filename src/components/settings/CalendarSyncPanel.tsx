import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Unlink,
} from "lucide-react";
import { useGcalSync } from "../../context/GcalSyncContext";
import { useToast } from "../../context/ToastContext";
import { isTauriRuntime } from "../../lib/tauri";

const HORIZON_OPTIONS = [2, 4, 8, 12] as const;

const COMMON_TIMEZONES = [
  "Africa/Casablanca",
  "UTC",
  "Europe/Paris",
  "Europe/London",
  "Europe/Madrid",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Asia/Dubai",
  "Asia/Riyadh",
];

function formatSyncTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function CalendarSyncPanel() {
  const { showToast } = useToast();
  const {
    status,
    loading,
    syncing,
    clearing,
    connecting,
    lastSummary,
    saveConfig,
    connect,
    disconnect,
    syncNow,
    clearCalendar,
  } = useGcalSync();

  const detectedTz = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    []
  );

  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [horizonWeeks, setHorizonWeeks] = useState(4);
  const [durationMin, setDurationMin] = useState("55");
  const [timezone, setTimezone] = useState(detectedTz);
  const [autoSync, setAutoSync] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (!status || hydrated) return;
    setClientId(status.client_id || "");
    setHorizonWeeks(status.horizon_weeks || 4);
    setDurationMin(String(status.session_duration_min || 55));
    setTimezone(status.timezone ? status.timezone : detectedTz);
    setAutoSync(Boolean(status.auto_sync));
    setHydrated(true);
  }, [status, hydrated, detectedTz]);

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    const parsedDur = Number.parseInt(durationMin, 10);
    if (!Number.isFinite(parsedDur) || parsedDur < 10 || parsedDur > 360) {
      setError("Session duration must be between 10 and 360 minutes.");
      return;
    }
    setSaving(true);
    try {
      await saveConfig({
        client_id: clientId.trim(),
        client_secret: clientSecret.trim() ? clientSecret.trim() : null,
        horizon_weeks: horizonWeeks,
        session_duration_min: parsedDur,
        timezone: timezone.trim() || detectedTz,
        auto_sync: autoSync,
      });
      setClientSecret("");
      showToast("Google Calendar sync settings saved.", "success", "Settings Saved");
    } catch (err) {
      const msg = String(err);
      setError(msg);
      showToast(msg, "error", "Failed to Save Settings");
    } finally {
      setSaving(false);
    }
  };

  const handleConnect = async () => {
    setError(null);
    if (!clientId.trim()) {
      setError("Enter your Google OAuth Client ID before connecting.");
      return;
    }
    try {
      const parsedDur = Math.max(10, Math.min(360, Number.parseInt(durationMin, 10) || 55));
      await saveConfig({
        client_id: clientId.trim(),
        client_secret: clientSecret.trim() ? clientSecret.trim() : null,
        horizon_weeks: horizonWeeks,
        session_duration_min: parsedDur,
        timezone: timezone.trim() || detectedTz,
        auto_sync: autoSync,
      });
      setClientSecret("");
      await connect();
    } catch (err) {
      const msg = String(err);
      setError(msg);
      showToast(msg, "error", "Google Sign-In Failed");
    }
  };

  const handleDisconnect = async () => {
    setError(null);
    try {
      await disconnect();
    } catch (err) {
      const msg = String(err);
      setError(msg);
      showToast(msg, "error", "Disconnect Failed");
    }
  };

  if (!isTauriRuntime()) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-6 text-sm text-text-muted">
        Google Calendar sync uses Windows Credential Manager and a local loopback
        OAuth listener, so it runs only inside the Tauri desktop app.
      </div>
    );
  }

  if (loading && !status) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-10 flex items-center justify-center gap-3 text-sm text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Loading Google Calendar sync status...
      </div>
    );
  }

  const isConnected = Boolean(status?.connected);
  const isExpired = Boolean(
    !isConnected && status?.last_error?.toLowerCase().includes("session expired")
  );

  return (
    <div className="space-y-4 max-w-4xl">
      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}

      {/* Setup Hint Card */}
      <section className="rounded-2xl bg-bg-surface border border-border p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-bg-elevated border border-border flex items-center justify-center text-accent shrink-0">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-text-main">
                Google Cloud Desktop OAuth Setup
              </h3>
              <p className="text-xs text-text-muted">
                Push-only sync into a dedicated secondary calendar (&ldquo;Classroom
                Assistant&rdquo;) using least-privilege{" "}
                <code className="font-mono">calendar.app.created</code> scope.
              </p>
            </div>
          </div>
        </div>

        <ol className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-text-muted pt-1">
          <li className="rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5">
            <span className="font-bold text-text-main tabular-nums mr-1.5">1.</span>
            Open Google Cloud Console and create or select a project.
          </li>
          <li className="rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5">
            <span className="font-bold text-text-main tabular-nums mr-1.5">2.</span>
            Enable the <span className="font-semibold text-text-main">Google Calendar API</span>{" "}
            for that project.
          </li>
          <li className="rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5">
            <span className="font-bold text-text-main tabular-nums mr-1.5">3.</span>
            Under Credentials, create an{" "}
            <span className="font-semibold text-text-main">OAuth 2.0 Client ID</span>{" "}
            (type: <span className="font-semibold text-text-main">Desktop app</span>).
          </li>
          <li className="rounded-xl bg-bg-elevated border border-border px-3.5 py-2.5">
            <span className="font-bold text-text-main tabular-nums mr-1.5">4.</span>
            Paste your Client ID &amp; Secret below. Never commit credentials to Git.
          </li>
        </ol>
      </section>

      {/* Credentials & Connection Card */}
      <section className="rounded-2xl bg-bg-surface border border-border p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-bg-elevated border border-border flex items-center justify-center text-accent shrink-0">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-text-main">
                Credentials &amp; Account Connection
              </h3>
              <p className="text-xs text-text-muted">
                Client secret and OAuth tokens are stored exclusively in Windows
                Credential Manager.
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
              isConnected
                ? "border-[#34d399]/50 bg-[#34d399]/10 text-text-main"
                : isExpired
                ? "wcag-warning-banner"
                : "bg-bg-elevated border-border text-text-muted"
            }`}
          >
            {isConnected ? (
              <span
                className="h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: "#34d399" }}
              />
            ) : isExpired ? (
              <AlertTriangle className="h-3.5 w-3.5 text-[#f59e0b]" />
            ) : (
              <span className="h-2 w-2 rounded-full border border-text-muted shrink-0" />
            )}
            {isConnected
              ? "Connected"
              : isExpired
              ? "Session Expired"
              : "Not Connected"}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">
              OAuth Client ID
            </label>
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="xxxxxxxxxx.apps.googleusercontent.com"
              spellCheck={false}
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-mono text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
            />
            {status?.client_id_masked && (
              <p className="text-[10px] text-text-muted mt-1 font-mono">
                Saved: {status.client_id_masked}
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-text-muted mb-1">
              OAuth Client Secret
            </label>
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={
                status?.has_client_secret
                  ? "Stored securely (leave blank to keep)"
                  : "Optional for PKCE / paste from Google Cloud"
              }
              spellCheck={false}
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-mono text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
            />
            {status?.has_client_secret && (
              <p className="text-[10px] text-[#34d399] font-medium mt-1">
                Secret saved in Windows Credential Manager
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
          <div className="text-[11px] text-text-muted font-mono truncate max-w-md">
            {status?.calendar_id
              ? `Calendar ID: ${status.calendar_id}`
              : "No dedicated calendar linked yet"}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isConnected ? (
              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-[#ef4444]/50 px-3.5 py-2 text-xs font-semibold text-[#ef4444] hover:border-[#ef4444] hover:bg-[#ef4444]/10 cursor-pointer transition-colors"
              >
                <Unlink className="h-3.5 w-3.5" />
                Disconnect
              </button>
            ) : (
              <button
                type="button"
                disabled={connecting || !clientId.trim()}
                onClick={() => void handleConnect()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main hover:opacity-90 cursor-pointer disabled:opacity-45 transition-opacity"
              >
                {connecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                {connecting ? "Waiting for Browser..." : "Connect Google Calendar"}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Sync Preferences Card */}
      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-2xl bg-bg-surface border border-border p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-bg-elevated border border-border flex items-center justify-center text-accent shrink-0">
              <Calendar className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-text-main">Sync Preferences</h3>
              <p className="text-xs text-text-muted">
                Past events before today are never deleted or overwritten.
              </p>
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-50 transition-colors"
          >
            <Save className="h-3.5 w-3.5 text-accent" />
            {saving ? "Saving..." : "Save Settings"}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Sync Horizon Segmented Pill */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-text-muted">
              Sync Horizon
            </label>
            <div className="segmented-track w-full">
              {HORIZON_OPTIONS.map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setHorizonWeeks(w)}
                  className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs tabular-nums cursor-pointer transition-colors ${
                    horizonWeeks === w
                      ? "segmented-pill-active"
                      : "font-medium text-text-muted hover:text-text-main"
                  }`}
                >
                  {w}w
                </button>
              ))}
            </div>
          </div>

          {/* Default Session Duration */}
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-text-muted">
              Default Session Duration (minutes)
            </label>
            <input
              type="number"
              min={10}
              max={360}
              value={durationMin}
              onChange={(e) => setDurationMin(e.target.value)}
              className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-mono tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
        </div>

        {/* Timezone */}
        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-text-muted">
            Timezone (IANA)
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              list="gcal-timezone-options"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="Africa/Casablanca"
              className="flex-1 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-mono text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
            />
            <datalist id="gcal-timezone-options">
              {Array.from(new Set([detectedTz, ...COMMON_TIMEZONES])).map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
            <button
              type="button"
              onClick={() => setTimezone(detectedTz)}
              className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer shrink-0 transition-colors"
            >
              Detect
            </button>
          </div>
          <p className="text-[11px] text-text-muted">
            Match this to your Google Calendar display timezone (e.g.,{" "}
            <code className="font-mono">Africa/Casablanca</code> for GMT+1, or{" "}
            <code className="font-mono">UTC</code> for GMT+0).
          </p>
        </div>

        {/* Auto-sync Toggle */}
        <div className="rounded-xl bg-bg-elevated border border-border p-3.5 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-text-main">
              Auto-sync after classroom changes
            </div>
            <p className="text-[11px] text-text-muted mt-0.5">
              Debounced (~5s) background sync after Lesson Finished, Overflow, Skip,
              Insert, Reset, Holiday, or Schedule updates.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={autoSync}
            aria-label="Toggle auto-sync"
            onClick={() => setAutoSync((v) => !v)}
            className={`h-6 w-11 rounded-full border transition-colors p-0.5 cursor-pointer shrink-0 ${
              autoSync ? "bg-accent border-accent" : "bg-bg-surface border-border"
            }`}
          >
            <span
              className={`block h-4.5 w-4.5 rounded-full bg-bg-main transition-transform ${
                autoSync ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>
      </form>

      {/* Manual Sync & Status Card */}
      <section className="rounded-2xl bg-bg-surface border border-border p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-text-main">Manual Sync</h3>
            <p className="text-xs text-text-muted tabular-nums">
              Last synced: {formatSyncTimestamp(status?.last_sync_at ?? null)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!isConnected || syncing || clearing}
              onClick={() => setConfirmClearOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-[#ef4444]/50 px-3.5 py-2 text-xs font-semibold text-[#ef4444] hover:border-[#ef4444] hover:bg-[#ef4444]/10 cursor-pointer disabled:opacity-45 transition-colors"
            >
              {clearing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              {clearing ? "Clearing..." : "Clear Calendar"}
            </button>
            <button
              type="button"
              disabled={!isConnected || syncing || clearing}
              onClick={() => void syncNow(false)}
              className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main hover:opacity-90 cursor-pointer disabled:opacity-45 transition-opacity"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Syncing..." : "Sync Now"}
            </button>
          </div>
        </div>

        {lastSummary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
            {[
              { label: "Created", value: lastSummary.created },
              { label: "Updated", value: lastSummary.updated },
              { label: "Deleted", value: lastSummary.deleted },
              { label: "Unchanged", value: lastSummary.unchanged },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-center"
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                  {item.label}
                </div>
                <div className="text-lg font-bold text-text-main mt-0.5">
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {status?.last_error ? (
          <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-[#f59e0b] shrink-0 mt-0.5" />
            <span className="break-words">{status.last_error}</span>
          </div>
        ) : isConnected && status?.last_sync_at ? (
          <div className="wcag-pass-badge rounded-xl px-4 py-2.5 text-xs flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-[#22c55e] shrink-0" />
            <span>Calendar is up to date.</span>
          </div>
        ) : null}
      </section>

      {/* Clear Calendar Confirmation Dialog */}
      {confirmClearOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.65)" }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="clear-gcal-title"
            className="w-full max-w-md rounded-2xl bg-bg-surface border border-border shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="h-9 w-9 rounded-xl bg-[#ef4444]/10 border border-[#ef4444]/40 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-4.5 w-4.5 text-[#ef4444]" />
              </div>
              <div className="min-w-0 space-y-1.5">
                <h4 id="clear-gcal-title" className="text-sm font-bold text-text-main">
                  Clear Classroom Assistant Calendar?
                </h4>
                <p className="text-xs text-text-muted leading-relaxed">
                  This deletes all events inside the dedicated{" "}
                  <span className="font-semibold text-text-main">
                    Classroom Assistant
                  </span>{" "}
                  Google Calendar and resets the local sync map. Your classes, logs,
                  grades, and personal calendars will not be affected. You can click{" "}
                  <span className="font-semibold text-text-main">Sync Now</span>{" "}
                  afterward for a clean refresh.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmClearOpen(false)}
                className="rounded-xl bg-bg-elevated border border-border px-4 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => {
                  setConfirmClearOpen(false);
                  void clearCalendar();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#ef4444] px-4 py-2 text-xs font-bold text-[#fef2f2] hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear All Events
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
