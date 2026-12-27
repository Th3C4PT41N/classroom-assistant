import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getSetting,
  isTauriRuntime,
  openProjectorWindowCmd,
  setSetting,
} from "../lib/tauri";
import { useToast } from "../context/ToastContext";
import {
  BUILT_IN_PRESETS,
  DEFAULT_PROJECTOR_PRESET,
  DEFAULT_TEACHER_PRESET,
  type ThemeColors,
  type ThemePreset,
  applyThemeColors,
  deriveElevatedColor,
  deriveSecondaryColors,
  findPresetById,
} from "./presets";

const THEME_CONFIG_KEY = "theme_config";

export interface ThemeConfig {
  teacherPresetId: string;
  teacherColors: ThemeColors;
  projectorOverride: boolean;
  projectorPresetId: string;
  projectorColors: ThemeColors;
  customPresets: ThemePreset[];
}

export const DEFAULT_THEME_CONFIG: ThemeConfig = {
  teacherPresetId: DEFAULT_TEACHER_PRESET.id,
  teacherColors: { ...DEFAULT_TEACHER_PRESET.colors },
  projectorOverride: false,
  projectorPresetId: DEFAULT_PROJECTOR_PRESET.id,
  projectorColors: { ...DEFAULT_PROJECTOR_PRESET.colors },
  customPresets: [],
};

function sanitizeThemeColors(
  candidate: Partial<ThemeColors> | undefined,
  fallback: ThemeColors
): ThemeColors {
  if (!candidate || typeof candidate !== "object") return { ...fallback };
  const bgMain = typeof candidate.bgMain === "string" ? candidate.bgMain : fallback.bgMain;
  const bgSurface =
    typeof candidate.bgSurface === "string" ? candidate.bgSurface : fallback.bgSurface;
  const textMain =
    typeof candidate.textMain === "string" ? candidate.textMain : fallback.textMain;
  const bgElevated =
    typeof candidate.bgElevated === "string" && candidate.bgElevated.trim()
      ? candidate.bgElevated
      : deriveElevatedColor(bgMain, bgSurface, textMain);

  return {
    bgMain,
    bgSurface,
    bgElevated,
    textMain,
    textMuted:
      typeof candidate.textMuted === "string" ? candidate.textMuted : fallback.textMuted,
    accent: typeof candidate.accent === "string" ? candidate.accent : fallback.accent,
    border: typeof candidate.border === "string" ? candidate.border : fallback.border,
  };
}

function parseThemeConfig(raw: string | null): ThemeConfig {
  if (!raw) return DEFAULT_THEME_CONFIG;
  try {
    const parsed = JSON.parse(raw) as Partial<ThemeConfig>;
    const customPresets: ThemePreset[] = Array.isArray(parsed.customPresets)
      ? parsed.customPresets
          .filter(
            (p): p is ThemePreset =>
              Boolean(p && typeof p.id === "string" && typeof p.name === "string")
          )
          .map((p) => ({
            id: p.id,
            name: p.name,
            description:
              typeof p.description === "string" ? p.description : "Custom saved preset",
            builtIn: false,
            colors: sanitizeThemeColors(p.colors, DEFAULT_TEACHER_PRESET.colors),
          }))
      : [];

    return {
      teacherPresetId:
        typeof parsed.teacherPresetId === "string"
          ? parsed.teacherPresetId
          : DEFAULT_TEACHER_PRESET.id,
      teacherColors: sanitizeThemeColors(
        parsed.teacherColors,
        DEFAULT_TEACHER_PRESET.colors
      ),
      projectorOverride: Boolean(parsed.projectorOverride),
      projectorPresetId:
        typeof parsed.projectorPresetId === "string"
          ? parsed.projectorPresetId
          : DEFAULT_PROJECTOR_PRESET.id,
      projectorColors: sanitizeThemeColors(
        parsed.projectorColors,
        DEFAULT_PROJECTOR_PRESET.colors
      ),
      customPresets,
    };
  } catch {
    return DEFAULT_THEME_CONFIG;
  }
}

interface ThemeContextValue {
  config: ThemeConfig;
  allPresets: ThemePreset[];
  isLoaded: boolean;
  saveError: string | null;
  activeTeacherThemeName: string;
  activeProjectorColors: ThemeColors;
  activeProjectorThemeName: string;
  selectTeacherPreset: (presetId: string) => void;
  updateTeacherCustomColors: (
    patch: Partial<Pick<ThemeColors, "bgMain" | "bgSurface" | "textMain" | "accent">>
  ) => void;
  setProjectorOverride: (enabled: boolean) => void;
  selectProjectorPreset: (presetId: string) => void;
  updateProjectorCustomColors: (
    patch: Partial<Pick<ThemeColors, "bgMain" | "bgSurface" | "textMain" | "accent">>
  ) => void;
  saveCustomPreset: (name: string, colors: ThemeColors) => ThemePreset | null;
  deleteCustomPreset: (presetId: string) => void;
  resetToDefault: () => void;
  openProjectorWindow: () => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function TeacherThemeProvider({ children }: { children: React.ReactNode }) {
  const { showToast } = useToast();
  const [config, setConfig] = useState<ThemeConfig>(DEFAULT_THEME_CONFIG);
  const [isLoaded, setIsLoaded] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const configRef = useRef<ThemeConfig>(DEFAULT_THEME_CONFIG);

  const allPresets = useMemo(
    () => [...BUILT_IN_PRESETS, ...config.customPresets],
    [config.customPresets]
  );

  const activeTeacherThemeName = useMemo(() => {
    const found = findPresetById(config.teacherPresetId, config.customPresets);
    return found ? found.name : "Custom";
  }, [config.teacherPresetId, config.customPresets]);

  const activeProjectorColors = useMemo(
    () =>
      config.projectorOverride ? config.projectorColors : config.teacherColors,
    [config.projectorOverride, config.projectorColors, config.teacherColors]
  );

  const activeProjectorThemeName = useMemo(() => {
    if (!config.projectorOverride) return activeTeacherThemeName;
    const found = findPresetById(config.projectorPresetId, config.customPresets);
    return found ? found.name : "Custom";
  }, [
    config.projectorOverride,
    config.projectorPresetId,
    config.customPresets,
    activeTeacherThemeName,
  ]);

  const persistConfig = useCallback((next: ThemeConfig) => {
    configRef.current = next;
    setConfig(next);
    applyThemeColors(next.teacherColors);
    void setSetting(THEME_CONFIG_KEY, JSON.stringify(next))
      .then(() => setSaveError(null))
      .catch((err) => {
        const msg = String(err);
        setSaveError(msg);
        showToast(msg, "error", "Failed to save theme");
      });
  }, [showToast]);

  // Apply defaults immediately on first mount, then hydrate from SQLite
  useEffect(() => {
    applyThemeColors(DEFAULT_THEME_CONFIG.teacherColors);
    let cancelled = false;

    getSetting(THEME_CONFIG_KEY)
      .then((raw) => {
        if (cancelled) return;
        const hydrated = parseThemeConfig(raw);
        configRef.current = hydrated;
        setConfig(hydrated);
        applyThemeColors(hydrated.teacherColors);
        setIsLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = String(err);
        setSaveError(msg);
        showToast(msg, "error", "Failed to load saved theme");
        setIsLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const selectTeacherPreset = useCallback(
    (presetId: string) => {
      const current = configRef.current;
      const preset = findPresetById(presetId, current.customPresets);
      if (!preset) return;
      persistConfig({
        ...current,
        teacherPresetId: preset.id,
        teacherColors: { ...preset.colors },
      });
    },
    [persistConfig]
  );

  const updateTeacherCustomColors = useCallback(
    (
      patch: Partial<Pick<ThemeColors, "bgMain" | "bgSurface" | "textMain" | "accent">>
    ) => {
      const current = configRef.current;
      const bgMain = patch.bgMain ?? current.teacherColors.bgMain;
      const bgSurface = patch.bgSurface ?? current.teacherColors.bgSurface;
      const textMain = patch.textMain ?? current.teacherColors.textMain;
      const accent = patch.accent ?? current.teacherColors.accent;
      const derived = deriveSecondaryColors(bgMain, bgSurface, textMain);

      persistConfig({
        ...current,
        teacherPresetId: "custom",
        teacherColors: {
          bgMain,
          bgSurface,
          textMain,
          accent,
          ...derived,
        },
      });
    },
    [persistConfig]
  );

  const setProjectorOverride = useCallback(
    (enabled: boolean) => {
      const current = configRef.current;
      persistConfig({
        ...current,
        projectorOverride: enabled,
      });
    },
    [persistConfig]
  );

  const selectProjectorPreset = useCallback(
    (presetId: string) => {
      const current = configRef.current;
      const preset = findPresetById(presetId, current.customPresets);
      if (!preset) return;
      persistConfig({
        ...current,
        projectorPresetId: preset.id,
        projectorColors: { ...preset.colors },
      });
    },
    [persistConfig]
  );

  const updateProjectorCustomColors = useCallback(
    (
      patch: Partial<Pick<ThemeColors, "bgMain" | "bgSurface" | "textMain" | "accent">>
    ) => {
      const current = configRef.current;
      const bgMain = patch.bgMain ?? current.projectorColors.bgMain;
      const bgSurface = patch.bgSurface ?? current.projectorColors.bgSurface;
      const textMain = patch.textMain ?? current.projectorColors.textMain;
      const accent = patch.accent ?? current.projectorColors.accent;
      const derived = deriveSecondaryColors(bgMain, bgSurface, textMain);

      persistConfig({
        ...current,
        projectorPresetId: "custom",
        projectorColors: {
          bgMain,
          bgSurface,
          textMain,
          accent,
          ...derived,
        },
      });
    },
    [persistConfig]
  );

  const saveCustomPreset = useCallback(
    (name: string, colors: ThemeColors): ThemePreset | null => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const current = configRef.current;
      const id = `custom-${Date.now()}`;
      const newPreset: ThemePreset = {
        id,
        name: trimmed,
        description: "Custom saved preset",
        builtIn: false,
        colors: { ...colors },
      };
      persistConfig({
        ...current,
        teacherPresetId: id,
        teacherColors: { ...colors },
        customPresets: [...current.customPresets, newPreset],
      });
      return newPreset;
    },
    [persistConfig]
  );

  const deleteCustomPreset = useCallback(
    (presetId: string) => {
      const current = configRef.current;
      const nextCustom = current.customPresets.filter((p) => p.id !== presetId);
      const nextTeacherPresetId =
        current.teacherPresetId === presetId ? "custom" : current.teacherPresetId;
      const nextProjectorPresetId =
        current.projectorPresetId === presetId ? "custom" : current.projectorPresetId;

      persistConfig({
        ...current,
        teacherPresetId: nextTeacherPresetId,
        projectorPresetId: nextProjectorPresetId,
        customPresets: nextCustom,
      });
    },
    [persistConfig]
  );

  const resetToDefault = useCallback(() => {
    persistConfig({
      ...DEFAULT_THEME_CONFIG,
      teacherColors: { ...DEFAULT_TEACHER_PRESET.colors },
      projectorColors: { ...DEFAULT_PROJECTOR_PRESET.colors },
      customPresets: [],
    });
  }, [persistConfig]);

  const openProjectorWindow = useCallback(async () => {
    if (!isTauriRuntime()) {
      window.open("#projector", "_blank", "noopener,noreferrer");
      return;
    }
    await openProjectorWindowCmd(null, false);
  }, []);

  const value: ThemeContextValue = {
    config,
    allPresets,
    isLoaded,
    saveError,
    activeTeacherThemeName,
    activeProjectorColors,
    activeProjectorThemeName,
    selectTeacherPreset,
    updateTeacherCustomColors,
    setProjectorOverride,
    selectProjectorPreset,
    updateProjectorCustomColors,
    saveCustomPreset,
    deleteCustomPreset,
    resetToDefault,
    openProjectorWindow,
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within TeacherThemeProvider");
  }
  return ctx;
}
