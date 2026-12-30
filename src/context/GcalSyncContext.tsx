import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  gcalClearCalendar,
  gcalConnect,
  gcalDisconnect,
  gcalGetStatus,
  gcalSaveConfig,
  gcalSyncNow,
  isTauriRuntime,
} from "../lib/tauri";
import type {
  GcalConfigInput,
  GcalStatus,
  GcalSyncSummary,
} from "../types/models";
import { useToast } from "./ToastContext";

interface GcalSyncContextValue {
  status: GcalStatus | null;
  loading: boolean;
  syncing: boolean;
  clearing: boolean;
  connecting: boolean;
  lastSummary: GcalSyncSummary | null;
  refreshStatus: () => Promise<void>;
  saveConfig: (input: GcalConfigInput) => Promise<GcalStatus>;
  connect: () => Promise<GcalStatus>;
  disconnect: () => Promise<GcalStatus>;
  syncNow: (silent?: boolean) => Promise<GcalSyncSummary | null>;
  clearCalendar: () => Promise<number | null>;
  scheduleAutoSync: () => void;
}

const GcalSyncContext = createContext<GcalSyncContextValue | null>(null);

const AUTO_SYNC_DEBOUNCE_MS = 5000;

export function GcalSyncProvider({ children }: { children: React.ReactNode }) {
  const { showToast } = useToast();
  const [status, setStatus] = useState<GcalStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [lastSummary, setLastSummary] = useState<GcalSyncSummary | null>(null);

  const statusRef = useRef<GcalStatus | null>(null);
  statusRef.current = status;
  const debounceTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await gcalGetStatus();
      setStatus(next);
    } catch {
      // Keep previous status cleanly if unavailable
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, []);

  const saveConfig = useCallback(async (input: GcalConfigInput) => {
    const next = await gcalSaveConfig(input);
    setStatus(next);
    return next;
  }, []);

  const connect = useCallback(async () => {
    setConnecting(true);
    try {
      const next = await gcalConnect();
      setStatus(next);
      showToast(
        "Google Calendar connected. Dedicated \"Classroom Assistant\" calendar is ready.",
        "success",
        "Calendar Connected"
      );
      return next;
    } catch (err) {
      await refreshStatus();
      throw err;
    } finally {
      setConnecting(false);
    }
  }, [refreshStatus, showToast]);

  const disconnect = useCallback(async () => {
    const next = await gcalDisconnect();
    setStatus(next);
    setLastSummary(null);
    showToast("Google Calendar disconnected and tokens cleared.", "info", "Disconnected");
    return next;
  }, [showToast]);

  const syncNow = useCallback(
    async (silent = false): Promise<GcalSyncSummary | null> => {
      if (!isTauriRuntime()) return null;
      setSyncing(true);
      try {
        const summary = await gcalSyncNow();
        setLastSummary(summary);
        await refreshStatus();

        if (!silent) {
          const detail = `${summary.created} created · ${summary.updated} updated · ${summary.deleted} deleted · ${summary.unchanged} unchanged`;
          if (summary.errors.length > 0) {
            showToast(
              `${detail}. ${summary.errors[0]}`,
              "warning",
              "Calendar Sync Finished with Warnings"
            );
          } else {
            showToast(detail, "success", "Google Calendar Synced");
          }
        }
        return summary;
      } catch (err) {
        await refreshStatus();
        if (!silent) {
          showToast(String(err), "error", "Calendar Sync Failed");
        }
        return null;
      } finally {
        setSyncing(false);
      }
    },
    [refreshStatus, showToast]
  );

  const clearCalendar = useCallback(async (): Promise<number | null> => {
    if (!isTauriRuntime()) return null;
    setClearing(true);
    try {
      const deleted = await gcalClearCalendar();
      setLastSummary(null);
      await refreshStatus();
      showToast(
        `Cleared ${deleted} event${deleted === 1 ? "" : "s"} from Classroom Assistant calendar.`,
        "success",
        "Calendar Cleared"
      );
      return deleted;
    } catch (err) {
      await refreshStatus();
      showToast(String(err), "error", "Failed to Clear Calendar");
      return null;
    } finally {
      setClearing(false);
    }
  }, [refreshStatus, showToast]);

  const scheduleAutoSync = useCallback(() => {
    const current = statusRef.current;
    if (!current?.connected || !current?.auto_sync) return;

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void syncNow(true);
    }, AUTO_SYNC_DEBOUNCE_MS);
  }, [syncNow]);

  return (
    <GcalSyncContext.Provider
      value={{
        status,
        loading,
        syncing,
        clearing,
        connecting,
        lastSummary,
        refreshStatus,
        saveConfig,
        connect,
        disconnect,
        syncNow,
        clearCalendar,
        scheduleAutoSync,
      }}
    >
      {children}
    </GcalSyncContext.Provider>
  );
}

export function useGcalSync(): GcalSyncContextValue {
  const ctx = useContext(GcalSyncContext);
  if (!ctx) {
    throw new Error("useGcalSync must be used within GcalSyncProvider");
  }
  return ctx;
}
