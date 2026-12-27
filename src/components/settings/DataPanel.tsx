import { useCallback, useEffect, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Database,
  Download,
  HardDrive,
  Loader2,
  Upload,
} from "lucide-react";
import { getTodayIso } from "../../lib/rosterParser";
import {
  backupDatabase,
  getDbFileInfo,
  isTauriRuntime,
  restoreDatabase,
} from "../../lib/tauri";
import type { DbFileInfo } from "../../types/models";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DataPanel() {
  const [info, setInfo] = useState<DbFileInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingRestorePath, setPendingRestorePath] = useState<string | null>(null);

  const loadInfo = useCallback(async () => {
    try {
      const data = await getDbFileInfo();
      setInfo(data);
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleBackup = async () => {
    setError(null);
    setNotice(null);
    if (!isTauriRuntime()) {
      setError("Database backup requires the Tauri desktop app.");
      return;
    }
    try {
      const dest = await save({
        defaultPath: `classroom_assistant_backup_${getTodayIso()}.db`,
        filters: [{ name: "SQLite Database", extensions: ["db"] }],
      });
      if (!dest) return;
      setBusy(true);
      const bytes = await backupDatabase(dest);
      setNotice(`Backup created successfully (${formatBytes(bytes)}): ${dest}`);
      await loadInfo();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickRestore = async () => {
    setError(null);
    setNotice(null);
    if (!isTauriRuntime()) {
      setError("Database restore requires the Tauri desktop app.");
      return;
    }
    try {
      const src = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "SQLite Database", extensions: ["db"] }],
      });
      if (!src || typeof src !== "string") return;
      setPendingRestorePath(src);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestorePath) return;
    const src = pendingRestorePath;
    setPendingRestorePath(null);
    setBusy(true);
    setError(null);
    try {
      await restoreDatabase(src);
      setNotice("Database restored successfully. Reloading application...");
      window.setTimeout(() => {
        window.location.reload();
      }, 600);
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}
      {notice && (
        <div className="wcag-pass-badge rounded-xl px-4 py-3 text-xs font-semibold">
          {notice}
        </div>
      )}

      {/* Database File Info */}
      <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-bg-main border border-border flex items-center justify-center text-accent">
            <Database className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-base font-bold text-text-main">
              Local SQLite Database
            </h3>
            <p className="text-xs text-text-muted">
              100% offline local storage — back up regularly to keep your data safe.
            </p>
          </div>
        </div>

        {loading ? (
          <div className="py-4 flex items-center gap-2 text-xs text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            Reading database metadata...
          </div>
        ) : info ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 rounded-xl bg-bg-elevated border border-border p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1">
                Database File Path
              </div>
              <div className="font-mono text-xs text-text-main break-all">
                {info.db_path}
              </div>
            </div>
            <div className="rounded-xl bg-bg-elevated border border-border p-3.5 flex flex-col justify-center">
              <div className="text-[10px] font-bold uppercase tracking-wider text-text-muted mb-1 flex items-center gap-1">
                <HardDrive className="h-3 w-3 text-accent" />
                Size · Tables
              </div>
              <div className="font-mono tabular-nums text-sm font-bold text-text-main">
                {formatBytes(info.size_bytes)} · {info.table_count} tables
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* Backup & Restore Actions */}
      <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-4">
        <h3 className="text-base font-bold text-text-main">Backup &amp; Restore</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-xl bg-bg-elevated border border-border p-4 space-y-3">
            <h4 className="text-sm font-bold text-text-main">Backup Database</h4>
            <p className="text-xs text-text-muted">
              Saves a clean, consistent snapshot using SQLite <code className="font-mono">VACUUM INTO</code>.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleBackup()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-bg-main hover:opacity-90 cursor-pointer disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              Backup Database
            </button>
          </div>

          <div className="rounded-xl bg-bg-elevated border border-border p-4 space-y-3">
            <h4 className="text-sm font-bold text-text-main">Restore Database</h4>
            <p className="text-xs text-text-muted">
              Validates the SQLite file header &amp; required tables before replacing the
              live database and reloading.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePickRestore()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-bg-surface border border-border px-4 py-2.5 text-xs font-bold text-text-main hover:border-[#f59e0b] cursor-pointer disabled:opacity-50"
            >
              <Upload className="h-4 w-4 text-[#f59e0b]" />
              Restore Database
            </button>
          </div>
        </div>
      </section>

      {/* Restore Confirmation Modal */}
      {pendingRestorePath && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
        >
          <div className="w-full max-w-md rounded-2xl bg-bg-surface border-2 border-[#f59e0b] shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-[#f59e0b] shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-text-main">
                  Replace live database?
                </h3>
                <p className="text-xs text-text-muted mt-1">
                  This will overwrite all current classes, rosters, logs, grades, and
                  settings with the selected backup file and reload the app. Consider
                  creating a backup first.
                </p>
                <div className="mt-2 rounded-lg bg-bg-main border border-border p-2 font-mono text-[10px] text-text-main break-all">
                  {pendingRestorePath}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRestorePath(null)}
                className="rounded-xl bg-bg-main border border-border px-4 py-2 text-xs font-semibold text-text-main cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRestore()}
                className="rounded-xl bg-[#f59e0b] px-4 py-2 text-xs font-extrabold text-[#451a03] cursor-pointer"
              >
                Confirm Restore
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
