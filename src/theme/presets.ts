import type React from "react";
import { blendHex, getRelativeLuminance } from "./contrast";

export interface ThemeColors {
  bgMain: string;
  bgSurface: string;
  bgElevated: string;
  textMain: string;
  textMuted: string;
  accent: string;
  border: string;
}

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  colors: ThemeColors;
}

export const BUILT_IN_PRESETS: ThemePreset[] = [
  {
    id: "obsidian-bento",
    name: "Obsidian Bento",
    description: "Minimalist dark-first bento dashboard with crisp hairlines",
    builtIn: true,
    colors: {
      bgMain: "#0A0A0D",
      bgSurface: "#131418",
      bgElevated: "#1B1D23",
      textMain: "#F5F6FA",
      textMuted: "#8B90A0",
      accent: "#639BFF",
      border: "rgba(255, 255, 255, 0.08)",
    },
  },
  {
    id: "slate-dark",
    name: "Slate Dark",
    description: "Balanced dark workspace for daily desk use",
    builtIn: true,
    colors: {
      bgMain: "#0f172a",
      bgSurface: "#1e293b",
      bgElevated: "#263348",
      textMain: "#f8fafc",
      textMuted: "#94a3b8",
      accent: "#38bdf8",
      border: "#334155",
    },
  },
  {
    id: "clean-light",
    name: "Clean Light",
    description: "Crisp daylight palette for bright classrooms",
    builtIn: true,
    colors: {
      bgMain: "#f8fafc",
      bgSurface: "#ffffff",
      bgElevated: "#EEF2F6",
      textMain: "#0f172a",
      textMuted: "#475569",
      accent: "#2563eb",
      border: "rgba(15, 23, 42, 0.10)",
    },
  },
  {
    id: "midnight-blue",
    name: "Midnight Blue",
    description: "Deep navy tones with calm sky accents",
    builtIn: true,
    colors: {
      bgMain: "#0b1120",
      bgSurface: "#13203d",
      bgElevated: "#1B2D52",
      textMain: "#e2e8f0",
      textMuted: "#93a7c8",
      accent: "#60a5fa",
      border: "#233863",
    },
  },
  {
    id: "warm-paper",
    name: "Warm Paper",
    description: "Low-glare sepia paper theme for long reading sessions",
    builtIn: true,
    colors: {
      bgMain: "#f5f0e6",
      bgSurface: "#fcfaf5",
      bgElevated: "#EDE6D8",
      textMain: "#292524",
      textMuted: "#57534e",
      accent: "#b45309",
      border: "#d6cfc2",
    },
  },
  {
    id: "projector-high-contrast",
    name: "Projector High-Contrast",
    description: "Maximum legibility for classroom projectors",
    builtIn: true,
    colors: {
      bgMain: "#000000",
      bgSurface: "#121212",
      bgElevated: "#1E1E1E",
      textMain: "#ffffff",
      textMuted: "#e5e7eb",
      accent: "#facc15",
      border: "#525252",
    },
  },
];

export const DEFAULT_TEACHER_PRESET = BUILT_IN_PRESETS[0];
export const DEFAULT_PROJECTOR_PRESET =
  BUILT_IN_PRESETS.find((p) => p.id === "projector-high-contrast") ??
  BUILT_IN_PRESETS[BUILT_IN_PRESETS.length - 1];

export function deriveElevatedColor(
  _bgMain: string,
  bgSurface: string,
  textMain: string
): string {
  const isDark = getRelativeLuminance(bgSurface) < 0.35;
  return isDark
    ? blendHex(textMain, bgSurface, 0.06)
    : blendHex(textMain, bgSurface, 0.055);
}

export function deriveSecondaryColors(
  bgMain: string,
  bgSurface: string,
  textMain: string
): Pick<ThemeColors, "bgElevated" | "textMuted" | "border"> {
  return {
    bgElevated: deriveElevatedColor(bgMain, bgSurface, textMain),
    textMuted: blendHex(textMain, bgMain, 0.65),
    border: blendHex(textMain, bgSurface, 0.18),
  };
}

export function applyThemeColors(colors: ThemeColors): void {
  const root = document.documentElement;
  const elevated =
    colors.bgElevated ||
    deriveElevatedColor(colors.bgMain, colors.bgSurface, colors.textMain);
  root.style.setProperty("--bg-main", colors.bgMain);
  root.style.setProperty("--bg-surface", colors.bgSurface);
  root.style.setProperty("--bg-elevated", elevated);
  root.style.setProperty("--text-main", colors.textMain);
  root.style.setProperty("--text-muted", colors.textMuted);
  root.style.setProperty("--accent", colors.accent);
  root.style.setProperty("--border", colors.border);
}

export function themeColorsToCssVars(colors: ThemeColors): React.CSSProperties {
  const elevated =
    colors.bgElevated ||
    deriveElevatedColor(colors.bgMain, colors.bgSurface, colors.textMain);
  return {
    "--bg-main": colors.bgMain,
    "--bg-surface": colors.bgSurface,
    "--bg-elevated": elevated,
    "--text-main": colors.textMain,
    "--text-muted": colors.textMuted,
    "--accent": colors.accent,
    "--border": colors.border,
  } as React.CSSProperties;
}

export interface ProjectorUpdatePayload {
  theme: ThemeColors;
  themeName: string;
  isOverride: boolean;
}

export function findPresetById(
  id: string,
  customPresets: ThemePreset[]
): ThemePreset | undefined {
  return [...BUILT_IN_PRESETS, ...customPresets].find((p) => p.id === id);
}
