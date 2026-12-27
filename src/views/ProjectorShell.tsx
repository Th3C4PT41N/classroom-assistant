import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Monitor } from "lucide-react";
import { ProjectorCanvas } from "../components/projector/ProjectorCanvas";
import { getProjectorState, isTauriRuntime } from "../lib/tauri";
import { DEFAULT_PROJECTOR_PRESET, applyThemeColors } from "../theme/presets";
import type { ProjectorState } from "../types/projector";

export function ProjectorShell() {
  const [state, setState] = useState<ProjectorState | null>(null);

  // Apply default high-contrast theme immediately before first state packet arrives
  useEffect(() => {
    applyThemeColors(state?.theme ?? DEFAULT_PROJECTOR_PRESET.colors);
  }, [state?.theme]);

  // Hydrate immediately from Rust in-memory cache & subscribe to live updates (ZERO SQLite access!)
  useEffect(() => {
    if (!isTauriRuntime()) return;

    let unlistenFn: (() => void) | null = null;
    let cancelled = false;

    void getProjectorState()
      .then((cached) => {
        if (!cancelled && cached && cached.theme) {
          setState(cached);
        }
      })
      .catch(() => {});

    listen<ProjectorState>("projector:update", (event) => {
      if (event.payload && event.payload.theme) {
        setState(event.payload);
      }
    })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlistenFn = fn;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (unlistenFn) unlistenFn();
    };
  }, []);

  if (!state) {
    return (
      <div className="h-screen w-screen bg-bg-main text-text-main flex flex-col items-center justify-center p-12 text-center select-none overflow-hidden">
        <div className="h-16 w-16 rounded-2xl bg-bg-surface border border-border flex items-center justify-center text-accent mb-6">
          <Monitor className="h-8 w-8" />
        </div>
        <h1 className="text-5xl font-extrabold tracking-tight text-text-main mb-3">
          Classroom Assistant
        </h1>
        <p className="text-2xl text-text-muted">
          Projector ready — waiting for Teacher Live Cockpit
        </p>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen overflow-hidden">
      <ProjectorCanvas state={state} />
    </div>
  );
}
