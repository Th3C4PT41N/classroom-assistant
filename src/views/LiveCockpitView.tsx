import { useState } from "react";
import {
  BookOpen,
  Eraser,
  Eye,
  EyeOff,
  Minus,
  Monitor,
  MonitorOff,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Shuffle,
  Timer,
  Type,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import { ProjectorCanvas } from "../components/projector/ProjectorCanvas";
import { LessonResourceChips } from "../components/resources/LessonResourceChips";
import { useLiveCockpit } from "../context/LiveCockpitContext";
import { themeColorsToCssVars } from "../theme/presets";
import type { ProjectorMode } from "../types/projector";

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

const MODE_TABS: Array<{
  id: ProjectorMode | "picker_groups";
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "lesson", label: "Lesson Header", icon: BookOpen },
  { id: "timer", label: "Timer", icon: Timer },
  { id: "picker_groups", label: "Picker & Groups", icon: Shuffle },
  { id: "scratchpad", label: "Scratchpad", icon: Type },
];

export function LiveCockpitView() {
  const {
    classesQueue,
    activeClassId,
    setActiveClassId,
    refreshActiveClassData,
    presentStudents,
    absentIds,
    monitors,
    selectedMonitorValue,
    setSelectedMonitorValue,
    refreshMonitors,
    projectorOpen,
    launchProjector,
    closeProjector,
    projectorError,
    projectorState,
    setMode,
    toggleBlackout,
    setTimerKind,
    setCountdownDuration,
    toggleTimer,
    resetTimer,
    muted,
    setMuted,
    testChime,
    pickRandomStudent,
    resetPickerCycle,
    calledCount,
    isSpinning,
    makeDeskPartners,
    makeRandomGroups,
    setScratchpadText,
    clearScratchpad,
    adjustScratchpadFontSize,
  } = useLiveCockpit();

  const [customMin, setCustomMin] = useState("5");
  const [customSec, setCustomSec] = useState("0");

  const activeTab: ProjectorMode | "picker_groups" =
    projectorState.mode === "picker" || projectorState.mode === "groups"
      ? "picker_groups"
      : projectorState.mode;

  const handleSelectTab = (tab: ProjectorMode | "picker_groups") => {
    if (tab === "picker_groups") {
      setMode(projectorState.mode === "groups" ? "groups" : "picker");
    } else {
      setMode(tab);
    }
  };

  const applyCustomTimer = (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Math.max(0, Number.parseInt(customMin, 10) || 0);
    const secs = Math.max(0, Number.parseInt(customSec, 10) || 0);
    const total = mins * 60 + secs;
    if (total > 0) {
      setCountdownDuration(total);
    }
  };

  const { timer, picker, groups, scratchpad, lessonHeader, blackout } = projectorState;
  const activeCard = classesQueue.find((c) => c.class_id === activeClassId) ?? null;
  const isCountdown = timer.kind === "countdown";
  const timeShiftColor =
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
    <div className="space-y-5 max-w-7xl">
      {projectorError && (
        <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">
          Projector error: {projectorError}
        </div>
      )}

      {/* Top Control Bar */}
      <section className="rounded-2xl bg-bg-surface border border-border p-4 flex flex-wrap items-center gap-3 justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Active Class Selector */}
          <select
            value={activeClassId ?? ""}
            onChange={(e) => setActiveClassId(e.target.value)}
            aria-label="Active Class"
            className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-semibold text-text-main hover:border-accent focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer transition-colors"
          >
            {classesQueue.length === 0 && (
              <option value="">No classes configured</option>
            )}
            {classesQueue.map((c) => (
              <option key={c.class_id} value={c.class_id}>
                {c.class_name} — {c.textbook_title}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void refreshActiveClassData()}
            title="Refresh active lesson & today's absences"
            className="rounded-xl bg-bg-elevated border border-border p-2 text-text-muted hover:text-text-main hover:border-accent cursor-pointer transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          {/* Monitor Picker */}
          <select
            value={selectedMonitorValue}
            onChange={(e) => setSelectedMonitorValue(e.target.value)}
            aria-label="Projector Monitor"
            className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-medium text-text-main hover:border-accent focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer transition-colors"
          >
            <option value="auto">Auto (Secondary Monitor)</option>
            <option value="preview">Preview Mode (Floating 1024×600)</option>
            {monitors.map((m) => (
              <option key={m.index} value={String(m.index)}>
                {m.name} ({m.width}×{m.height}){m.is_primary ? " · Primary" : " · Secondary"}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void refreshMonitors()}
            title="Refresh displays"
            className="rounded-xl bg-bg-elevated border border-border p-2 text-text-muted hover:text-text-main hover:border-accent cursor-pointer transition-colors"
          >
            <Monitor className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Live Status Badge */}
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${
              projectorOpen
                ? "border-[#34d399]/50 bg-[#34d399]/10 text-text-main"
                : "bg-bg-elevated border-border text-text-muted"
            }`}
          >
            {projectorOpen ? (
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: "#34d399" }}
              />
            ) : (
              <span className="inline-block h-2 w-2 rounded-full border border-text-muted" />
            )}
            {projectorOpen ? "Projector: Live" : "Closed"}
          </span>

          {/* Launch / Close Projector */}
          {projectorOpen ? (
            <button
              type="button"
              onClick={() => void closeProjector()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-[#ef4444] cursor-pointer transition-colors"
            >
              <MonitorOff className="h-3.5 w-3.5 text-[#ef4444]" />
              Close Projector
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void launchProjector()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-bg-main hover:opacity-90 cursor-pointer transition-opacity"
            >
              <Monitor className="h-3.5 w-3.5" />
              Launch Projector
            </button>
          )}

          {/* Blackout Curtain Toggle */}
          <button
            type="button"
            onClick={toggleBlackout}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors ${
              blackout
                ? "bg-[#ef4444] border-[#fca5a5] text-[#fef2f2]"
                : "bg-bg-elevated border-border text-text-main hover:border-accent"
            }`}
          >
            {blackout ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {blackout ? "Reveal Screen" : "Blackout"}
          </button>
        </div>

        {/* One-click Lesson Resource Chips for Active Lesson */}
        {activeCard?.current_lesson && (
          <div className="w-full pt-2.5 border-t border-border flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-text-muted shrink-0">
              Lesson Resources:
            </span>
            <LessonResourceChips
              textbookId={activeCard.textbook_id}
              lessonId={activeCard.current_lesson.lesson_id}
              compact
            />
          </div>
        )}
      </section>

      {/* Main 2-Column Cockpit */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Mode Switcher & Controls */}
        <section className="lg:col-span-7 rounded-2xl bg-bg-surface border border-border p-5 space-y-5">
          <div className="segmented-track flex-wrap w-full">
            {MODE_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectTab(tab.id)}
                  className={`flex-1 min-w-[110px] inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs cursor-pointer transition-colors ${
                    active
                      ? "segmented-pill-active"
                      : "font-medium text-text-muted hover:text-text-main"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* LESSON HEADER CONTROLS */}
          {activeTab === "lesson" && (
            <div className="space-y-4">
              {lessonHeader ? (
                <div className="rounded-xl bg-bg-elevated border border-border p-5 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-accent">{lessonHeader.className}</span>
                    <span className="text-text-muted tabular-nums">· {lessonHeader.dateLabel}</span>
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-surface border border-border px-2.5 py-0.5 text-[11px] font-semibold text-text-main">
                      <span className="h-1.5 w-1.5 rounded-full bg-accent shrink-0" />
                      {lessonHeader.lessonType}
                    </span>
                    {lessonHeader.isCarryOver && (
                      <span className="status-marker-noisy rounded-full px-2 py-0.5 text-[10px] font-bold">
                        Carry-over
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-semibold text-text-muted">
                    {lessonHeader.unitTheme}
                  </div>
                  <h3 className="text-xl font-bold text-text-main">
                    {lessonHeader.lessonTitle}
                  </h3>
                  <p className="text-xs text-text-muted">
                    {lessonHeader.gradeLabel} · {lessonHeader.textbookTitle}
                  </p>
                </div>
              ) : (
                <div className="rounded-xl bg-bg-elevated border border-border p-8 text-center text-sm text-text-muted">
                  Select a class from the top bar to project its active lesson header.
                </div>
              )}
              <p className="text-xs text-text-muted">
                The Lesson Header is synced automatically from the Dashboard progression
                engine. Click Refresh in the top bar after marking a lesson finished.
              </p>
            </div>
          )}

          {/* TIMER CONTROLS */}
          {activeTab === "timer" && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="segmented-track">
                  <button
                    type="button"
                    onClick={() => setTimerKind("countdown")}
                    className={`rounded-lg px-3.5 py-1.5 text-xs cursor-pointer transition-colors ${
                      timer.kind === "countdown"
                        ? "segmented-pill-active"
                        : "font-medium text-text-muted hover:text-text-main"
                    }`}
                  >
                    Countdown
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimerKind("stopwatch")}
                    className={`rounded-lg px-3.5 py-1.5 text-xs cursor-pointer transition-colors ${
                      timer.kind === "stopwatch"
                        ? "segmented-pill-active"
                        : "font-medium text-text-muted hover:text-text-main"
                    }`}
                  >
                    Stopwatch
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMuted(!muted)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    {muted ? (
                      <VolumeX className="h-3.5 w-3.5 text-text-muted" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 text-accent" />
                    )}
                    {muted ? "Muted" : "Chime On"}
                  </button>
                  <button
                    type="button"
                    onClick={testChime}
                    className="rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-muted hover:text-text-main cursor-pointer transition-colors"
                  >
                    Test
                  </button>
                </div>
              </div>

              {/* Big Readout & Progress */}
              <div className="rounded-2xl bg-bg-elevated border border-border p-6 text-center space-y-4">
                <div
                  className={`font-mono text-6xl font-bold tracking-tight tabular-nums ${
                    !timeShiftColor ? "text-text-main" : ""
                  }`}
                  style={timeShiftColor ? { color: timeShiftColor } : undefined}
                >
                  {formatClock(
                    timer.kind === "countdown"
                      ? timer.remainingSeconds
                      : timer.elapsedSeconds
                  )}
                </div>

                {timer.kind === "countdown" && (
                  <div className="h-2.5 w-full rounded-full bg-bg-surface border border-border overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        !timeShiftColor ? "bg-accent" : ""
                      }`}
                      style={{
                        width: `${timerProgressPct}%`,
                        backgroundColor: timeShiftColor,
                      }}
                    />
                  </div>
                )}

                <div className="flex items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={toggleTimer}
                    className="inline-flex items-center gap-2 rounded-xl bg-accent px-6 py-2.5 text-sm font-bold text-bg-main hover:opacity-90 cursor-pointer transition-opacity"
                  >
                    {timer.running ? (
                      <>
                        <Pause className="h-4 w-4" />
                        Pause
                      </>
                    ) : (
                      <>
                        <Play className="h-4 w-4" />
                        Start
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={resetTimer}
                    className="inline-flex items-center gap-2 rounded-xl bg-bg-surface border border-border px-4 py-2.5 text-sm font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Reset
                  </button>
                </div>
              </div>

              {/* Presets & Custom Duration */}
              {timer.kind === "countdown" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {[
                      { label: "2m", secs: 120 },
                      { label: "5m", secs: 300 },
                      { label: "10m", secs: 600 },
                      { label: "15m", secs: 900 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setCountdownDuration(preset.secs)}
                        className={`rounded-xl border px-4 py-2 text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                          timer.totalSeconds === preset.secs
                            ? "bg-text-main border-text-main text-bg-main"
                            : "bg-bg-elevated border-border text-text-main hover:border-accent"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <form
                    onSubmit={applyCustomTimer}
                    className="flex flex-wrap items-center gap-2 pt-1"
                  >
                    <label className="text-xs font-semibold text-text-muted">Custom:</label>
                    <input
                      type="number"
                      min="0"
                      max="180"
                      value={customMin}
                      onChange={(e) => setCustomMin(e.target.value)}
                      aria-label="Custom minutes"
                      className="w-20 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 font-mono text-xs tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                    <span className="text-xs text-text-muted">min</span>
                    <input
                      type="number"
                      min="0"
                      max="59"
                      value={customSec}
                      onChange={(e) => setCustomSec(e.target.value)}
                      aria-label="Custom seconds"
                      className="w-20 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 font-mono text-xs tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                    <span className="text-xs text-text-muted">sec</span>
                    <button
                      type="submit"
                      className="rounded-xl bg-bg-elevated border border-border px-3.5 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                    >
                      Set
                    </button>
                  </form>
                </div>
              )}
            </div>
          )}

          {/* PICKER & GROUPS CONTROLS */}
          {activeTab === "picker_groups" && (
            <div className="space-y-4">
              {/* Random Student Picker */}
              <div className="rounded-xl bg-bg-elevated border border-border p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-text-main">
                      Smart Random Student Picker
                    </h4>
                    <p className="text-xs text-text-muted tabular-nums">
                      No repeats until all present students are called
                      {absentIds.length > 0
                        ? ` · ${absentIds.length} absent excluded today`
                        : ""}
                    </p>
                  </div>
                  <span className="rounded-full bg-bg-surface border border-accent px-3 py-1 text-xs font-semibold text-accent tabular-nums">
                    {calledCount} / {presentStudents.length} called
                  </span>
                </div>

                {picker.pickedName && (
                  <div className="rounded-xl bg-bg-surface border border-border px-4 py-3 text-center">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
                      Selected
                    </span>
                    <div className="text-xl font-bold text-text-main">
                      {picker.pickedName}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={pickRandomStudent}
                    disabled={presentStudents.length === 0}
                    className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-bg-main hover:opacity-90 cursor-pointer disabled:opacity-45 transition-opacity"
                  >
                    <Shuffle className={`h-4 w-4 ${isSpinning ? "animate-spin" : ""}`} />
                    {isSpinning ? "Spinning Wheel..." : "Spin Wheel"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMuted(!muted)}
                    title={muted ? "Unmute wheel ticks & chimes" : "Mute wheel ticks & chimes"}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-bg-surface border border-border px-3 py-3 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    {muted ? (
                      <VolumeX className="h-3.5 w-3.5 text-text-muted" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 text-accent" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={resetPickerCycle}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-bg-surface border border-border px-4 py-3 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset Cycle
                  </button>
                </div>
              </div>

              {/* Group Maker */}
              <div className="rounded-xl bg-bg-elevated border border-border p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-accent" />
                  <h4 className="text-sm font-bold text-text-main">Group Maker</h4>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={makeDeskPartners}
                    disabled={presentStudents.length === 0}
                    className="rounded-xl bg-bg-surface border border-border px-3 py-2.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-45 transition-colors"
                  >
                    Desk Partners
                  </button>
                  {([3, 4, 5] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => makeRandomGroups(size)}
                      disabled={presentStudents.length === 0}
                      className="rounded-xl bg-bg-surface border border-border px-3 py-2.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer disabled:opacity-45 transition-colors"
                    >
                      Groups of {size}
                    </button>
                  ))}
                </div>
                {groups?.notice && (
                  <p className="text-xs text-accent font-medium">{groups.notice}</p>
                )}
              </div>
            </div>
          )}

          {/* SCRATCHPAD CONTROLS */}
          {activeTab === "scratchpad" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-text-muted">
                  Streams live to Projector in high-contrast typography
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => adjustScratchpadFontSize(-8)}
                    aria-label="Decrease font size"
                    className="rounded-lg bg-bg-elevated border border-border p-1.5 text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-12 text-center font-mono text-xs font-bold tabular-nums text-text-main">
                    {scratchpad.fontSizePx}px
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustScratchpadFontSize(8)}
                    aria-label="Increase font size"
                    className="rounded-lg bg-bg-elevated border border-border p-1.5 text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={clearScratchpad}
                    className="ml-2 inline-flex items-center gap-1 rounded-lg bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    Clear
                  </button>
                </div>
              </div>

              <textarea
                value={scratchpad.text}
                onChange={(e) => setScratchpadText(e.target.value)}
                rows={7}
                placeholder="Type a quick question, vocabulary word, page number, or sentence to project instantly..."
                className="w-full rounded-xl bg-bg-elevated border border-border p-4 text-base text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent resize-none"
              />
            </div>
          )}
        </section>

        {/* Right: Live Preview Card & Hotkey Reference */}
        <aside className="lg:col-span-5 space-y-4">
          <div className="rounded-2xl bg-bg-surface border border-border p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider text-accent">
                Live Projector Preview
              </span>
              <span className="text-text-muted">
                {projectorState.themeName}
                {projectorState.isThemeOverride ? " (Override)" : ""}
              </span>
            </div>

            <div
              style={themeColorsToCssVars(projectorState.theme)}
              className="aspect-video w-full rounded-xl overflow-hidden border border-border"
            >
              <ProjectorCanvas state={projectorState} preview />
            </div>
          </div>

          <div className="rounded-2xl bg-bg-surface border border-border p-4 space-y-2.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Global Windows Hotkeys
            </h4>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-text-muted">Start / Pause Timer</span>
                <kbd className="rounded-md bg-bg-elevated border border-border px-2 py-0.5 font-mono text-[11px] text-text-main">
                  Ctrl+Alt+T
                </kbd>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-muted">Pick Random Student</span>
                <kbd className="rounded-md bg-bg-elevated border border-border px-2 py-0.5 font-mono text-[11px] text-text-main">
                  Ctrl+Alt+P
                </kbd>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-text-muted">Toggle Blackout Curtain</span>
                <kbd className="rounded-md bg-bg-elevated border border-border px-2 py-0.5 font-mono text-[11px] text-text-main">
                  Ctrl+Alt+B
                </kbd>
              </div>
            </div>
            <p className="text-[11px] text-text-muted pt-1">
              Customize or disable shortcuts anytime under{" "}
              <span className="font-semibold text-text-main">Settings &gt; Shortcuts</span>.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
