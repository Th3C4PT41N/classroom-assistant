import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Monitor,
  Palette,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { getContrastRating, getContrastRatio, normalizeHex } from "../../theme/contrast";
import {
  BUILT_IN_PRESETS,
  type ThemeColors,
  type ThemePreset,
  themeColorsToCssVars,
} from "../../theme/presets";
import { useTheme } from "../../theme/ThemeContext";

interface HexColorPickerProps {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}

function HexColorPicker({ label, value, onChange }: HexColorPickerProps) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const handleTextChange = (raw: string) => {
    setDraft(raw);
    const normalized = normalizeHex(raw);
    if (normalized) {
      onChange(normalized);
    }
  };

  return (
    <div className="rounded-xl bg-bg-elevated border border-border p-3 flex flex-col gap-2">
      <label className="text-xs font-medium text-text-muted">{label}</label>
      <div className="flex items-center gap-2.5">
        <input
          type="color"
          aria-label={`${label} color picker`}
          value={normalizeHex(value) ?? "#000000"}
          onChange={(e) => onChange(e.target.value.toLowerCase())}
          className="h-9 w-11 shrink-0 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
        />
        <input
          type="text"
          aria-label={`${label} hex value`}
          value={draft}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={() => setDraft(value)}
          spellCheck={false}
          className="w-full rounded-lg bg-bg-surface border border-border px-2.5 py-1.5 font-mono text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
        />
      </div>
    </div>
  );
}

interface ContrastStatusProps {
  label: string;
  textHex: string;
  bgHex: string;
}

function ContrastStatus({ label, textHex, bgHex }: ContrastStatusProps) {
  const ratio = getContrastRatio(textHex, bgHex);
  const rating = getContrastRating(ratio);
  const passes = ratio >= 4.5;

  if (passes) {
    return (
      <div className="wcag-pass-badge rounded-xl px-4 py-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[#22c55e]" />
          <span>{label} contrast passes WCAG AA</span>
        </div>
        <span className="font-mono tabular-nums text-xs font-bold shrink-0">
          {ratio.toFixed(2)}:1 ({rating})
        </span>
      </div>
    );
  }

  return (
    <div className="wcag-warning-banner rounded-xl px-4 py-3 flex items-start gap-3">
      <AlertTriangle className="h-5 w-5 shrink-0 text-[#f59e0b] mt-0.5" />
      <div className="flex-1 text-sm">
        <div className="font-semibold">
          Low contrast warning ({ratio.toFixed(2)}:1 · {rating})
        </div>
        <p className="text-text-muted mt-0.5">
          {label} text vs. background contrast is below the WCAG AA 4.5:1 threshold.
          Adjust Background or Text color for comfortable classroom reading.
        </p>
      </div>
    </div>
  );
}

interface PresetCardProps {
  preset: ThemePreset;
  active: boolean;
  onSelect: () => void;
  onDelete?: () => void;
}

function PresetCard({ preset, active, onSelect, onDelete }: PresetCardProps) {
  return (
    <div
      className={`group relative rounded-xl border transition-all ${
        active
          ? "border-accent ring-2 ring-accent/40 bg-bg-elevated"
          : "border-border bg-bg-elevated hover:border-accent/60"
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="w-full text-left p-3.5 cursor-pointer"
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="font-semibold text-sm text-text-main truncate">
            {preset.name}
          </span>
          {active && (
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent text-bg-main shrink-0">
              <Check className="h-3 w-3 stroke-[3]" />
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 mb-2">
          {[
            preset.colors.bgMain,
            preset.colors.bgSurface,
            preset.colors.bgElevated,
            preset.colors.textMain,
            preset.colors.accent,
          ].map((hex, i) => (
            <span
              key={`${preset.id}-${i}`}
              className="h-4 flex-1 rounded-sm border border-border"
              style={{ backgroundColor: hex }}
              title={hex}
            />
          ))}
        </div>
        <p className="text-xs text-text-muted line-clamp-1">{preset.description}</p>
      </button>

      {!preset.builtIn && onDelete && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete preset ${preset.name}`}
          title="Delete custom preset"
          className="absolute top-2 right-2 p-1 rounded-md bg-bg-surface border border-border text-text-muted hover:text-[#ef4444] cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function AppearancePanel() {
  const {
    config,
    allPresets,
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
  } = useTheme();

  const [presetName, setPresetName] = useState("");
  const [presetFeedback, setPresetFeedback] = useState<string | null>(null);

  const handleSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const saved = saveCustomPreset(presetName, config.teacherColors);
    if (saved) {
      setPresetName("");
      setPresetFeedback(`Saved "${saved.name}"`);
      setTimeout(() => setPresetFeedback(null), 2500);
    }
  };

  return (
    <div className="space-y-6">
      {saveError && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-sm">
          Failed to save theme settings to SQLite: {saveError}
        </div>
      )}

      {/* Teacher Window Theme */}
      <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-bg-main border border-border flex items-center justify-center text-accent">
              <Palette className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-text-main">
                Teacher Window Theme
              </h3>
              <p className="text-xs text-text-muted">
                Active preset: <span className="font-semibold text-text-main">{activeTeacherThemeName}</span> · Persisted in SQLite settings
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={resetToDefault}
            className="inline-flex items-center gap-2 rounded-xl bg-bg-main border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset to Default
          </button>
        </div>

        {/* Built-in Presets */}
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2.5">
            Built-in Presets
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {BUILT_IN_PRESETS.map((preset) => (
              <PresetCard
                key={preset.id}
                preset={preset}
                active={config.teacherPresetId === preset.id}
                onSelect={() => selectTeacherPreset(preset.id)}
              />
            ))}
          </div>
        </div>

        {/* Custom Saved Presets */}
        {config.customPresets.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2.5">
              Custom Presets
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {config.customPresets.map((preset) => (
                <PresetCard
                  key={preset.id}
                  preset={preset}
                  active={config.teacherPresetId === preset.id}
                  onSelect={() => selectTeacherPreset(preset.id)}
                  onDelete={() => deleteCustomPreset(preset.id)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Custom Hex Pickers */}
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-2.5">
            Custom Colors
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <HexColorPicker
              label="Background (--bg-main)"
              value={config.teacherColors.bgMain}
              onChange={(hex) => updateTeacherCustomColors({ bgMain: hex })}
            />
            <HexColorPicker
              label="Surface (--bg-surface)"
              value={config.teacherColors.bgSurface}
              onChange={(hex) => updateTeacherCustomColors({ bgSurface: hex })}
            />
            <HexColorPicker
              label="Text (--text-main)"
              value={config.teacherColors.textMain}
              onChange={(hex) => updateTeacherCustomColors({ textMain: hex })}
            />
            <HexColorPicker
              label="Accent (--accent)"
              value={config.teacherColors.accent}
              onChange={(hex) => updateTeacherCustomColors({ accent: hex })}
            />
          </div>
        </div>

        {/* Live WCAG Contrast Status */}
        <ContrastStatus
          label="Teacher"
          textHex={config.teacherColors.textMain}
          bgHex={config.teacherColors.bgMain}
        />

        {/* Save Custom Preset */}
        <form
          onSubmit={handleSavePreset}
          className="flex flex-wrap items-center gap-3 pt-2 border-t border-border"
        >
          <input
            type="text"
            placeholder="Name your custom preset (e.g., Afternoon Lab)"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            className="flex-1 min-w-[220px] rounded-xl bg-bg-main border border-border px-3.5 py-2 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
          />
          <button
            type="submit"
            disabled={!presetName.trim()}
            className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-bg-main disabled:opacity-45 cursor-pointer transition-opacity"
          >
            <Save className="h-4 w-4" />
            Save Custom Preset
          </button>
          {presetFeedback && (
            <span className="text-xs font-medium text-accent">{presetFeedback}</span>
          )}
        </form>
      </section>

      {/* Projector Theme Override */}
      <section className="rounded-2xl bg-bg-surface border border-border p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-bg-main border border-border flex items-center justify-center text-accent">
              <Monitor className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-text-main">
                Projector Theme Override
              </h3>
              <p className="text-xs text-text-muted">
                {config.projectorOverride
                  ? `Dedicated Projector theme: ${activeProjectorThemeName}`
                  : `Matching Teacher window (${activeTeacherThemeName})`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="segmented-track">
              <button
                type="button"
                onClick={() => setProjectorOverride(false)}
                className={`rounded-lg px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                  !config.projectorOverride
                    ? "segmented-pill-active"
                    : "font-medium text-text-muted hover:text-text-main"
                }`}
              >
                Match Teacher Window
              </button>
              <button
                type="button"
                onClick={() => setProjectorOverride(true)}
                className={`rounded-lg px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                  config.projectorOverride
                    ? "segmented-pill-active"
                    : "font-medium text-text-muted hover:text-text-main"
                }`}
              >
                Dedicated Projector Theme
              </button>
            </div>

            <button
              type="button"
              onClick={() => void openProjectorWindow()}
              className="inline-flex items-center gap-2 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
            >
              <Monitor className="h-3.5 w-3.5 text-accent" />
              Open Projector
            </button>
          </div>
        </div>

        {config.projectorOverride && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {allPresets.map((preset) => (
                <PresetCard
                  key={`proj-${preset.id}`}
                  preset={preset}
                  active={config.projectorPresetId === preset.id}
                  onSelect={() => selectProjectorPreset(preset.id)}
                />
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <HexColorPicker
                label="Background (--bg-main)"
                value={config.projectorColors.bgMain}
                onChange={(hex) => updateProjectorCustomColors({ bgMain: hex })}
              />
              <HexColorPicker
                label="Surface (--bg-surface)"
                value={config.projectorColors.bgSurface}
                onChange={(hex) => updateProjectorCustomColors({ bgSurface: hex })}
              />
              <HexColorPicker
                label="Text (--text-main)"
                value={config.projectorColors.textMain}
                onChange={(hex) => updateProjectorCustomColors({ textMain: hex })}
              />
              <HexColorPicker
                label="Accent (--accent)"
                value={config.projectorColors.accent}
                onChange={(hex) => updateProjectorCustomColors({ accent: hex })}
              />
            </div>

            <ContrastStatus
              label="Projector"
              textHex={config.projectorColors.textMain}
              bgHex={config.projectorColors.bgMain}
            />
          </div>
        )}

        {/* Live Projector Mini Preview (scoped CSS variables) */}
        <ProjectorPreview colors={activeProjectorColors} name={activeProjectorThemeName} />
      </section>

      {/* Protected Semantic Status Colors Reference */}
      <section className="rounded-2xl bg-bg-surface border border-border p-6">
        <h3 className="text-sm font-bold text-text-main mb-1">
          Protected Semantic Status Markers
        </h3>
        <p className="text-xs text-text-muted mb-4">
          Seating chart and attendance badges retain fixed high-contrast colors and visible outlines on every theme.
        </p>
        <div className="flex flex-wrap gap-2.5">
          <span className="status-marker-good rounded-full px-3 py-1 text-xs font-bold">
            Good
          </span>
          <span className="status-marker-noisy rounded-full px-3 py-1 text-xs font-bold">
            Noisy
          </span>
          <span className="status-marker-misbehavior rounded-full px-3 py-1 text-xs font-bold">
            Misbehavior
          </span>
          <span className="status-marker-disinterest rounded-full px-3 py-1 text-xs font-bold">
            Disinterest
          </span>
          <span className="status-marker-task rounded-full px-3 py-1 text-xs font-bold">
            Task
          </span>
        </div>
      </section>
    </div>
  );
}

function ProjectorPreview({ colors, name }: { colors: ThemeColors; name: string }) {
  return (
    <div
      style={themeColorsToCssVars(colors)}
      className="rounded-xl bg-bg-main text-text-main border border-border p-5"
    >
      <div className="flex items-center justify-between text-xs text-text-muted mb-3">
        <span className="uppercase tracking-wider font-semibold text-accent">
          Live Projector Preview
        </span>
        <span>{name}</span>
      </div>
      <div className="rounded-lg bg-bg-surface border border-border p-4 flex items-center justify-between gap-4">
        <div>
          <div className="text-lg font-bold text-text-main">
            Unit 1: Sample Projected Slide
          </div>
          <div className="text-sm text-text-muted">
            High-contrast preview rendered with resolved Projector theme tokens.
          </div>
        </div>
        <span className="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold tabular-nums text-bg-main shrink-0">
          05:00
        </span>
      </div>
    </div>
  );
}
