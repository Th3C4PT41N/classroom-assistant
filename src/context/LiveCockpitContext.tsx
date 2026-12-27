import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  computeWheelTargetAngle,
  wheelEaseOut,
} from "../components/projector/SpinningWheel";
import {
  playTimerChime,
  playWheelTick,
  playWheelWinnerChime,
} from "../lib/audio";
import { getTodayIso } from "../lib/rosterParser";
import {
  closeProjectorWindowCmd,
  getDashboardQueue,
  getShortcutsStatus,
  isProjectorOpen,
  isTauriRuntime,
  listAbsentStudentIds,
  listMonitors,
  listStudents,
  openProjectorWindowCmd,
  pushProjectorState,
} from "../lib/tauri";
import { useTheme } from "../theme/ThemeContext";
import { useToast } from "./ToastContext";
import {
  formatGradeLabel,
  type ClassDashboardCard,
  type StudentRecord,
} from "../types/models";
import type {
  GroupItem,
  GroupsPayload,
  LessonHeaderPayload,
  MonitorInfo,
  ProjectorMode,
  ProjectorState,
  TimerKind,
  TimerPayload,
  WheelSpinData,
} from "../types/projector";

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildLessonHeader(card: ClassDashboardCard | undefined): LessonHeaderPayload | null {
  if (!card) return null;
  const dateLabel = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  return {
    className: card.class_name,
    dateLabel,
    gradeLabel: formatGradeLabel(card.grade),
    textbookTitle: card.textbook_title,
    unitTheme: card.current_lesson?.theme ?? "Curriculum Complete",
    lessonTitle:
      card.current_lesson?.title ?? "All scheduled textbook lessons are finished!",
    lessonType: card.current_lesson?.type ?? "Done",
    isCarryOver: card.is_carry_over,
  };
}

const DEFAULT_TIMER: TimerPayload = {
  kind: "countdown",
  totalSeconds: 300,
  remainingSeconds: 300,
  elapsedSeconds: 0,
  running: false,
  finished: false,
};

interface LiveCockpitContextValue {
  classesQueue: ClassDashboardCard[];
  activeClassId: string | null;
  setActiveClassId: (id: string) => void;
  refreshActiveClassData: () => Promise<void>;
  students: StudentRecord[];
  absentIds: string[];
  presentStudents: StudentRecord[];
  monitors: MonitorInfo[];
  selectedMonitorValue: string;
  setSelectedMonitorValue: (val: string) => void;
  refreshMonitors: () => Promise<void>;
  projectorOpen: boolean;
  launchProjector: () => Promise<void>;
  closeProjector: () => Promise<void>;
  projectorError: string | null;
  projectorState: ProjectorState;
  setMode: (mode: ProjectorMode) => void;
  toggleBlackout: () => void;
  // Timer
  setTimerKind: (kind: TimerKind) => void;
  setCountdownDuration: (seconds: number) => void;
  toggleTimer: () => void;
  resetTimer: () => void;
  muted: boolean;
  setMuted: (muted: boolean) => void;
  testChime: () => void;
  // Picker & Groups
  pickRandomStudent: () => void;
  resetPickerCycle: () => void;
  calledCount: number;
  isSpinning: boolean;
  makeDeskPartners: () => void;
  makeRandomGroups: (size: 3 | 4 | 5) => void;
  // Scratchpad
  setScratchpadText: (text: string) => void;
  clearScratchpad: () => void;
  adjustScratchpadFontSize: (delta: number) => void;
}

const LiveCockpitContext = createContext<LiveCockpitContextValue | null>(null);

export function LiveCockpitProvider({ children }: { children: React.ReactNode }) {
  const { activeProjectorColors, activeProjectorThemeName, config } = useTheme();
  const { showToast } = useToast();

  const [classesQueue, setClassesQueue] = useState<ClassDashboardCard[]>([]);
  const [activeClassId, setActiveClassIdState] = useState<string | null>(null);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [absentIds, setAbsentIds] = useState<string[]>([]);
  const [calledByClass, setCalledByClass] = useState<Record<string, string[]>>({});

  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [selectedMonitorValue, setSelectedMonitorValue] = useState<string>("auto");
  const [projectorOpen, setProjectorOpen] = useState<boolean>(false);
  const [projectorError, setProjectorError] = useState<string | null>(null);

  const [mode, setMode] = useState<ProjectorMode>("lesson");
  const [blackout, setBlackout] = useState<boolean>(false);
  const [timer, setTimer] = useState<TimerPayload>(DEFAULT_TIMER);
  const [muted, setMuted] = useState<boolean>(false);
  const mutedRef = useRef(false);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const [pickedName, setPickedName] = useState<string | null>(null);
  const [pickNonce, setPickNonce] = useState<number>(0);
  const [activeSpin, setActiveSpin] = useState<WheelSpinData | null>(null);
  const [isSpinning, setIsSpinning] = useState<boolean>(false);
  const [groups, setGroups] = useState<GroupsPayload | null>(null);
  const [scratchpadText, setScratchpadText] = useState<string>("");
  const [scratchpadFontSize, setScratchpadFontSize] = useState<number>(64);

  const presentStudents = useMemo(() => {
    const absentSet = new Set(absentIds);
    return students.filter((s) => !absentSet.has(s.id));
  }, [students, absentIds]);

  const calledIdsForActive = useMemo(() => {
    if (!activeClassId) return [];
    const presentSet = new Set(presentStudents.map((s) => s.id));
    return (calledByClass[activeClassId] ?? []).filter((id) => presentSet.has(id));
  }, [activeClassId, calledByClass, presentStudents]);

  const activeCard = useMemo(
    () => classesQueue.find((c) => c.class_id === activeClassId),
    [classesQueue, activeClassId]
  );

  const lessonHeader = useMemo(() => buildLessonHeader(activeCard), [activeCard]);

  const wheelNames = useMemo(
    () => presentStudents.map((s) => s.full_name),
    [presentStudents]
  );

  const projectorState: ProjectorState = useMemo(
    () => ({
      theme: activeProjectorColors,
      themeName: activeProjectorThemeName,
      isThemeOverride: config.projectorOverride,
      blackout,
      mode,
      lessonHeader,
      timer,
      picker: {
        pickedName,
        calledCount: calledIdsForActive.length,
        presentCount: presentStudents.length,
        pickNonce,
        wheelNames,
        activeSpin,
      },
      groups,
      scratchpad: {
        text: scratchpadText,
        fontSizePx: scratchpadFontSize,
      },
    }),
    [
      activeProjectorColors,
      activeProjectorThemeName,
      config.projectorOverride,
      blackout,
      mode,
      lessonHeader,
      timer,
      pickedName,
      calledIdsForActive.length,
      presentStudents.length,
      pickNonce,
      wheelNames,
      activeSpin,
      groups,
      scratchpadText,
      scratchpadFontSize,
    ]
  );

  // Push every unified ProjectorState update to Rust cache & #projector window
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void pushProjectorState(projectorState).catch(() => {
      // Ignore transient IPC errors
    });
  }, [projectorState]);

  const refreshMonitors = useCallback(async () => {
    try {
      const list = await listMonitors();
      setMonitors(list);
    } catch (err) {
      setMonitors([]);
      showToast(String(err), "warning", "Display detection failed");
    }
  }, [showToast]);

  const refreshClassQueue = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const queue = await getDashboardQueue();
      setClassesQueue(queue);
      setActiveClassIdState((prev) => {
        if (prev && queue.some((c) => c.class_id === prev)) return prev;
        return queue[0]?.class_id ?? null;
      });
    } catch (err) {
      showToast(String(err), "error", "Failed to load class queue");
    }
  }, [showToast]);

  const refreshRoster = useCallback(async (classId: string | null) => {
    if (!classId || !isTauriRuntime()) {
      setStudents([]);
      setAbsentIds([]);
      return;
    }
    try {
      const [roster, absent] = await Promise.all([
        listStudents(classId),
        listAbsentStudentIds(classId, getTodayIso()),
      ]);
      setStudents(roster);
      setAbsentIds(absent);
    } catch (err) {
      showToast(String(err), "error", "Failed to load roster");
    }
  }, [showToast]);

  const refreshActiveClassData = useCallback(async () => {
    await refreshClassQueue();
    await refreshRoster(activeClassId);
  }, [refreshClassQueue, refreshRoster, activeClassId]);

  useEffect(() => {
    void refreshMonitors();
    void refreshClassQueue();
    if (isTauriRuntime()) {
      void isProjectorOpen().then(setProjectorOpen).catch(() => {});
      void getShortcutsStatus()
        .then((statuses) => {
          const conflicts = statuses.filter(
            (s) => s.enabled && (!s.registered || Boolean(s.error))
          );
          if (conflicts.length > 0) {
            const list = conflicts.map((c) => c.shortcut).join(", ");
            showToast(
              `Could not register: ${list}. Another Windows app may hold them. Rebind in Settings > Shortcuts.`,
              "warning",
              "Global Shortcut Conflict"
            );
          }
        })
        .catch(() => {});
    }
  }, [refreshMonitors, refreshClassQueue, showToast]);

  useEffect(() => {
    void refreshRoster(activeClassId);
  }, [activeClassId, refreshRoster]);

  // Listen to projector open/close status events from Rust
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    listen<boolean>("projector:status", (event) => {
      setProjectorOpen(Boolean(event.payload));
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Authoritative 1-second timer tick in Teacher window
  useEffect(() => {
    if (!timer.running) return;

    const id = window.setInterval(() => {
      setTimer((prev) => {
        if (!prev.running) return prev;
        if (prev.kind === "stopwatch") {
          return {
            ...prev,
            elapsedSeconds: prev.elapsedSeconds + 1,
          };
        }
        if (prev.remainingSeconds <= 1) {
          if (!mutedRef.current) {
            playTimerChime();
          }
          return {
            ...prev,
            remainingSeconds: 0,
            running: false,
            finished: true,
          };
        }
        return {
          ...prev,
          remainingSeconds: prev.remainingSeconds - 1,
          finished: false,
        };
      });
    }, 1000);

    return () => window.clearInterval(id);
  }, [timer.running]);

  // Authoritative single-source audio tick & landing chime for Spinning Wheel
  useEffect(() => {
    if (!activeSpin) {
      setIsSpinning(false);
      return;
    }

    const n = Math.max(1, activeSpin.wheelNames.length);
    const sliceAngle = (Math.PI * 2) / n;
    const targetAngle = computeWheelTargetAngle(activeSpin);
    let lastSliceIdx = -1;
    let rafId = 0;

    if (Date.now() - activeSpin.startedAtMs >= activeSpin.durationMs) {
      setIsSpinning(false);
      return;
    }

    setIsSpinning(true);

    const frame = () => {
      const elapsed = Date.now() - activeSpin.startedAtMs;
      const t = Math.min(1, Math.max(0, elapsed / activeSpin.durationMs));
      const eased = wheelEaseOut(t);
      const currentAngle = targetAngle * eased;
      const sliceTick = Math.floor(currentAngle / sliceAngle);

      if (sliceTick !== lastSliceIdx) {
        if (lastSliceIdx !== -1 && !mutedRef.current) {
          playWheelTick();
        }
        lastSliceIdx = sliceTick;
      }

      if (t < 1) {
        rafId = window.requestAnimationFrame(frame);
      } else {
        setIsSpinning(false);
        if (!mutedRef.current) {
          playWheelWinnerChime();
        }
      }
    };

    rafId = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [activeSpin]);

  const setActiveClassId = useCallback((id: string) => {
    setActiveClassIdState(id);
    setPickedName(null);
    setActiveSpin(null);
    setIsSpinning(false);
    setGroups(null);
  }, []);

  const launchProjector = useCallback(async () => {
    setProjectorError(null);
    if (!isTauriRuntime()) {
      window.open("#projector", "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await pushProjectorState(projectorState);
      let res;
      if (selectedMonitorValue === "preview") {
        res = await openProjectorWindowCmd(null, true);
      } else if (selectedMonitorValue === "auto") {
        res = await openProjectorWindowCmd(null, false);
      } else {
        const idx = Number.parseInt(selectedMonitorValue, 10);
        res = await openProjectorWindowCmd(Number.isNaN(idx) ? null : idx, false);
      }
      setProjectorOpen(res.open);
      if (res.fallback_notice) {
        setSelectedMonitorValue("preview");
        void refreshMonitors();
        showToast(res.fallback_notice, "warning", "Monitor Disconnected");
      }
    } catch (err) {
      const msg = String(err);
      setProjectorError(msg);
      showToast(msg, "error", "Projector Error");
    }
  }, [projectorState, selectedMonitorValue, refreshMonitors, showToast]);

  const closeProjector = useCallback(async () => {
    setProjectorError(null);
    try {
      await closeProjectorWindowCmd();
      setProjectorOpen(false);
    } catch (err) {
      const msg = String(err);
      setProjectorError(msg);
      showToast(msg, "error", "Failed to close Projector");
    }
  }, [showToast]);

  const toggleBlackout = useCallback(() => {
    setBlackout((prev) => !prev);
  }, []);

  const setTimerKind = useCallback((kind: TimerKind) => {
    setTimer((prev) => ({
      ...prev,
      kind,
      running: false,
      finished: false,
      remainingSeconds: prev.totalSeconds,
      elapsedSeconds: 0,
    }));
  }, []);

  const setCountdownDuration = useCallback((seconds: number) => {
    const safe = Math.max(5, Math.min(36000, Math.round(seconds)));
    setTimer({
      kind: "countdown",
      totalSeconds: safe,
      remainingSeconds: safe,
      elapsedSeconds: 0,
      running: false,
      finished: false,
    });
  }, []);

  const toggleTimer = useCallback(() => {
    setMode("timer");
    setTimer((prev) => {
      if (prev.kind === "countdown" && prev.remainingSeconds === 0) {
        return {
          ...prev,
          remainingSeconds: prev.totalSeconds,
          finished: false,
          running: true,
        };
      }
      return {
        ...prev,
        running: !prev.running,
        finished: false,
      };
    });
  }, []);

  const resetTimer = useCallback(() => {
    setTimer((prev) => ({
      ...prev,
      remainingSeconds: prev.totalSeconds,
      elapsedSeconds: 0,
      running: false,
      finished: false,
    }));
  }, []);

  const pickRandomStudent = useCallback(() => {
    setMode("picker");
    if (!activeClassId || presentStudents.length === 0) {
      setPickedName(null);
      setActiveSpin(null);
      return;
    }

    const presentIds = new Set(presentStudents.map((s) => s.id));
    const currentCalled = (calledByClass[activeClassId] ?? []).filter((id) =>
      presentIds.has(id)
    );
    let remaining = presentStudents.filter((s) => !currentCalled.includes(s.id));
    let nextCalledBase = currentCalled;

    if (remaining.length === 0) {
      // Automatically start a fresh cycle once every present student has been called
      remaining = presentStudents;
      nextCalledBase = [];
    }

    const choice = remaining[Math.floor(Math.random() * remaining.length)];
    const namesForWheel = presentStudents.map((s) => s.full_name);
    const targetIndex = Math.max(
      0,
      presentStudents.findIndex((s) => s.id === choice.id)
    );
    const now = Date.now();
    const spin: WheelSpinData = {
      spinId: now,
      wheelNames: namesForWheel,
      targetIndex,
      winnerName: choice.full_name,
      durationMs: 4500,
      fullRotations: 6 + Math.floor(Math.random() * 3), // 6–8 turns
      startedAtMs: now,
    };

    setCalledByClass((prev) => ({
      ...prev,
      [activeClassId]: [...nextCalledBase, choice.id],
    }));
    setPickedName(choice.full_name);
    setActiveSpin(spin);
    setPickNonce((n) => n + 1);
  }, [activeClassId, presentStudents, calledByClass]);

  const resetPickerCycle = useCallback(() => {
    if (!activeClassId) return;
    setCalledByClass((prev) => ({ ...prev, [activeClassId]: [] }));
    setPickedName(null);
    setActiveSpin(null);
    setIsSpinning(false);
  }, [activeClassId]);

  const makeDeskPartners = useCallback(() => {
    setMode("groups");
    if (presentStudents.length === 0) {
      setGroups({ title: "Desk Partners", notice: "No present students available.", groups: [] });
      return;
    }

    const seatedMap = new Map<string, StudentRecord[]>();
    const unseated: StudentRecord[] = [];
    for (const s of presentStudents) {
      if (s.seat_row !== null && s.seat_col !== null) {
        const key = `${s.seat_row}:${s.seat_col}`;
        const list = seatedMap.get(key) ?? [];
        list.push(s);
        seatedMap.set(key, list);
      } else {
        unseated.push(s);
      }
    }

    const seatedCount = presentStudents.length - unseated.length;
    if (seatedCount < 2) {
      // Graceful fallback to random pairs
      const shuffled = shuffle(presentStudents);
      const result: GroupItem[] = [];
      for (let i = 0; i < shuffled.length; i += 2) {
        result.push({
          label: `Pair ${result.length + 1}`,
          members: shuffled.slice(i, i + 2).map((s) => s.full_name),
        });
      }
      setGroups({
        title: "Random Pairs",
        notice: "Seats not assigned yet — generated random pairs instead.",
        groups: result,
      });
      return;
    }

    const deskKeys = [...seatedMap.keys()].sort((a, b) => {
      const [ar, ac] = a.split(":").map(Number);
      const [br, bc] = b.split(":").map(Number);
      return ar !== br ? ar - br : ac - bc;
    });

    const result: GroupItem[] = deskKeys.map((key, idx) => ({
      label: `Desk ${idx + 1}`,
      members: (seatedMap.get(key) ?? []).map((s) => s.full_name),
    }));

    if (unseated.length > 0) {
      const shuffled = shuffle(unseated);
      for (let i = 0; i < shuffled.length; i += 2) {
        result.push({
          label: `Pair ${result.length + 1}`,
          members: shuffled.slice(i, i + 2).map((s) => s.full_name),
        });
      }
    }

    setGroups({
      title: "Desk Partners",
      notice:
        unseated.length > 0
          ? `${unseated.length} unassigned student(s) paired randomly.`
          : null,
      groups: result,
    });
  }, [presentStudents]);

  const makeRandomGroups = useCallback(
    (size: 3 | 4 | 5) => {
      setMode("groups");
      if (presentStudents.length === 0) {
        setGroups({
          title: `Groups of ${size}`,
          notice: "No present students available.",
          groups: [],
        });
        return;
      }

      const shuffled = shuffle(presentStudents);
      const result: GroupItem[] = [];
      for (let i = 0; i < shuffled.length; i += size) {
        result.push({
          label: `Group ${result.length + 1}`,
          members: shuffled.slice(i, i + size).map((s) => s.full_name),
        });
      }
      setGroups({
        title: `Random Groups of ${size}`,
        notice: null,
        groups: result,
      });
    },
    [presentStudents]
  );

  const clearScratchpad = useCallback(() => {
    setScratchpadText("");
  }, []);

  const adjustScratchpadFontSize = useCallback((delta: number) => {
    setScratchpadFontSize((prev) => Math.max(28, Math.min(120, prev + delta)));
  }, []);

  // Global Windows hotkey listener emitted from Rust
  const toggleTimerRef = useRef(toggleTimer);
  const pickRandomStudentRef = useRef(pickRandomStudent);
  const toggleBlackoutRef = useRef(toggleBlackout);
  useEffect(() => {
    toggleTimerRef.current = toggleTimer;
    pickRandomStudentRef.current = pickRandomStudent;
    toggleBlackoutRef.current = toggleBlackout;
  }, [toggleTimer, pickRandomStudent, toggleBlackout]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    listen<string>("shortcut:triggered", (event) => {
      switch (event.payload) {
        case "toggle_timer":
          toggleTimerRef.current();
          break;
        case "pick_student":
          pickRandomStudentRef.current();
          break;
        case "toggle_blackout":
          toggleBlackoutRef.current();
          break;
        default:
          break;
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const value: LiveCockpitContextValue = {
    classesQueue,
    activeClassId,
    setActiveClassId,
    refreshActiveClassData,
    students,
    absentIds,
    presentStudents,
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
    testChime: playTimerChime,
    pickRandomStudent,
    resetPickerCycle,
    calledCount: calledIdsForActive.length,
    isSpinning,
    makeDeskPartners,
    makeRandomGroups,
    setScratchpadText,
    clearScratchpad,
    adjustScratchpadFontSize,
  };

  return (
    <LiveCockpitContext.Provider value={value}>
      {children}
    </LiveCockpitContext.Provider>
  );
}

export function useLiveCockpit(): LiveCockpitContextValue {
  const ctx = useContext(LiveCockpitContext);
  if (!ctx) {
    throw new Error("useLiveCockpit must be used within LiveCockpitProvider");
  }
  return ctx;
}
