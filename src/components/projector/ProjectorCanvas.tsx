import { SpinningWheel } from "./SpinningWheel";
import type { ProjectorState } from "../../types/projector";

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

interface ProjectorCanvasProps {
  state: ProjectorState;
  preview?: boolean;
}

export function ProjectorCanvas({ state, preview = false }: ProjectorCanvasProps) {
  if (state.blackout) {
    return (
      <div
        className="h-full w-full flex items-center justify-center select-none"
        style={{ backgroundColor: "#000000" }}
      >
        {preview && (
          <span
            className="rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-widest"
            style={{ borderColor: "#525252", color: "#a3a3a3" }}
          >
            Blackout Active
          </span>
        )}
      </div>
    );
  }

  const { mode, lessonHeader, timer, picker, groups, scratchpad } = state;

  // Timer color shift for final 30s (amber) and final 10s / finished (red)
  const isCountdown = timer.kind === "countdown";
  const timeColor =
    isCountdown && (timer.finished || timer.remainingSeconds <= 10)
      ? "#ef4444"
      : isCountdown && timer.remainingSeconds <= 30
      ? "#f59e0b"
      : undefined;

  const timerProgressPct =
    isCountdown && timer.totalSeconds > 0
      ? Math.max(0, Math.min(100, (timer.remainingSeconds / timer.totalSeconds) * 100))
      : 100;

  return (
    <div
      className={`h-full w-full bg-bg-main text-text-main flex flex-col justify-center overflow-hidden select-none ${
        preview ? "p-4" : "p-12"
      }`}
    >
      {/* LESSON HEADER MODE */}
      {mode === "lesson" && (
        <div className="w-full max-w-6xl mx-auto text-center space-y-4">
          {lessonHeader ? (
            <>
              <div
                className={`flex flex-wrap items-center justify-center gap-2 ${
                  preview ? "text-[10px]" : "text-xl"
                }`}
              >
                <span className="rounded-full bg-bg-surface border border-border px-3 py-1 font-bold text-text-main">
                  {lessonHeader.className}
                </span>
                <span className="text-text-muted font-medium">
                  {lessonHeader.dateLabel}
                </span>
              </div>

              <div
                className={`flex flex-wrap items-center justify-center gap-2 ${
                  preview ? "text-[9px]" : "text-lg"
                }`}
              >
                <span className="rounded-lg bg-bg-surface border border-border px-3 py-1 font-semibold text-accent">
                  {lessonHeader.lessonType}
                </span>
                <span className="rounded-lg bg-bg-surface border border-border px-3 py-1 font-medium text-text-muted">
                  {lessonHeader.unitTheme}
                </span>
                {lessonHeader.isCarryOver && (
                  <span className="status-marker-noisy rounded-full px-3 py-1 font-bold">
                    Carry-over
                  </span>
                )}
              </div>

              <h1
                className={`font-extrabold tracking-tight text-text-main leading-tight mx-auto max-w-5xl ${
                  preview ? "text-lg pt-1" : "text-7xl pt-6"
                }`}
              >
                {lessonHeader.lessonTitle}
              </h1>

              {!preview && (
                <p className="text-xl text-text-muted pt-4">
                  {lessonHeader.gradeLabel} · {lessonHeader.textbookTitle}
                </p>
              )}
            </>
          ) : (
            <div className="space-y-2">
              <p
                className={`font-semibold uppercase tracking-widest text-accent ${
                  preview ? "text-[10px]" : "text-2xl"
                }`}
              >
                Classroom Assistant
              </p>
              <h1
                className={`font-extrabold text-text-main ${
                  preview ? "text-base" : "text-6xl"
                }`}
              >
                Select a class in Live Cockpit
              </h1>
            </div>
          )}
        </div>
      )}

      {/* TIMER MODE */}
      {mode === "timer" && (
        <div className="w-full max-w-5xl mx-auto flex flex-col items-center justify-center text-center gap-4">
          <span
            className={`uppercase tracking-widest font-bold text-text-muted ${
              preview ? "text-[10px]" : "text-2xl"
            }`}
          >
            {timer.kind === "countdown"
              ? timer.finished
                ? "Time's Up!"
                : "Countdown Timer"
              : "Stopwatch"}
          </span>

          <div
            className={`font-mono font-extrabold tabular-nums leading-none ${
              preview ? "text-5xl" : "text-[13rem]"
            } ${!timeColor ? "text-text-main" : ""}`}
            style={timeColor ? { color: timeColor } : undefined}
          >
            {formatClock(
              timer.kind === "countdown" ? timer.remainingSeconds : timer.elapsedSeconds
            )}
          </div>

          {timer.kind === "countdown" && (
            <div
              className={`w-full rounded-full bg-bg-surface border border-border overflow-hidden ${
                preview ? "h-2 max-w-[260px]" : "h-6 max-w-4xl mt-6"
              }`}
            >
              <div
                className={`h-full transition-all duration-300 ${
                  !timeColor ? "bg-accent" : ""
                }`}
                style={{
                  width: `${timerProgressPct}%`,
                  backgroundColor: timeColor,
                }}
              />
            </div>
          )}

          {!preview && lessonHeader && (
            <p className="text-xl text-text-muted mt-4">
              {lessonHeader.className} · {lessonHeader.lessonTitle}
            </p>
          )}
        </div>
      )}

      {/* PICKER MODE — Suspense HTML5 Canvas Spinning Wheel */}
      {mode === "picker" && (
        <div className="w-full h-full flex items-center justify-center overflow-hidden">
          <SpinningWheel picker={picker} theme={state.theme} preview={preview} />
        </div>
      )}

      {/* GROUPS MODE */}
      {mode === "groups" && (
        <div className="w-full h-full flex flex-col justify-center gap-3 overflow-hidden">
          <div className="text-center shrink-0">
            <h2
              className={`font-extrabold text-text-main ${
                preview ? "text-sm" : "text-5xl"
              }`}
            >
              {groups?.title ?? "Groups"}
            </h2>
            {groups?.notice && (
              <p
                className={`text-accent font-medium ${
                  preview ? "text-[9px] mt-0.5" : "text-xl mt-2"
                }`}
              >
                {groups.notice}
              </p>
            )}
          </div>

          {groups && groups.groups.length > 0 ? (
            <div
              className={`grid gap-3 overflow-y-auto ${
                preview
                  ? "grid-cols-3 gap-1.5 max-h-[75%]"
                  : groups.groups.length <= 4
                  ? "grid-cols-2 max-w-6xl mx-auto w-full"
                  : groups.groups.length <= 9
                  ? "grid-cols-3 max-w-7xl mx-auto w-full"
                  : "grid-cols-4 max-w-7xl mx-auto w-full"
              }`}
            >
              {groups.groups.map((grp) => (
                <div
                  key={grp.label}
                  className={`rounded-2xl bg-bg-surface border-2 border-border ${
                    preview ? "p-1.5 rounded-lg border" : "p-5"
                  }`}
                >
                  <div
                    className={`font-bold text-accent uppercase tracking-wider ${
                      preview ? "text-[7px] mb-0.5" : "text-base mb-2"
                    }`}
                  >
                    {grp.label}
                  </div>
                  <ul className={preview ? "space-y-0" : "space-y-1.5"}>
                    {grp.members.map((member, idx) => (
                      <li
                        key={`${grp.label}-${idx}-${member}`}
                        className={`font-bold text-text-main truncate ${
                          preview ? "text-[8px] leading-tight" : "text-2xl"
                        }`}
                      >
                        {member}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <div
              className={`text-center text-text-muted ${
                preview ? "text-xs" : "text-3xl"
              }`}
            >
              Choose a grouping option in the cockpit.
            </div>
          )}
        </div>
      )}

      {/* SCRATCHPAD MODE */}
      {mode === "scratchpad" && (
        <div className="w-full max-w-6xl mx-auto flex items-center justify-center text-center">
          {scratchpad.text.trim() ? (
            <div
              className="font-bold text-text-main whitespace-pre-wrap break-words leading-snug max-w-full"
              style={{
                fontSize: `${
                  preview
                    ? Math.max(10, Math.round(scratchpad.fontSizePx * 0.24))
                    : scratchpad.fontSizePx
                }px`,
              }}
            >
              {scratchpad.text}
            </div>
          ) : (
            <div
              className={`text-text-muted font-semibold ${
                preview ? "text-xs" : "text-4xl"
              }`}
            >
              Type in the Scratchpad to project text live
            </div>
          )}
        </div>
      )}
    </div>
  );
}
