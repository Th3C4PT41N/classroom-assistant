import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";
import { blendHex, getContrastRatio } from "../../theme/contrast";
import type { ThemeColors } from "../../theme/presets";
import type { PickerPayload, WheelSpinData } from "../../types/projector";

export function wheelEaseOut(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3.6);
}

/**
 * Deterministic sub-slice offset (-0.34 .. +0.34) derived from spinId so both
 * Teacher preview and Projector wheel land at the exact same angle.
 */
export function wheelTargetOffsetFraction(spinId: number): number {
  const s = Math.sin(spinId * 12.9898) * 43758.5453;
  const frac = s - Math.floor(s);
  return (frac - 0.5) * 0.68;
}

export function computeWheelTargetAngle(spin: WheelSpinData): number {
  const n = Math.max(1, spin.wheelNames.length);
  const sliceAngle = (Math.PI * 2) / n;
  const offset = wheelTargetOffsetFraction(spin.spinId) * sliceAngle;
  // Pointer sits at right edge (angle = 0). Align targetIndex center (+offset) to 0.
  const targetCenter = (spin.targetIndex + 0.5) * sliceAngle + offset;
  const baseRotation = (Math.PI * 2 - (targetCenter % (Math.PI * 2))) % (Math.PI * 2);
  return spin.fullRotations * Math.PI * 2 + baseRotation;
}

function buildSlicePalette(theme: ThemeColors): string[] {
  return [
    theme.accent,
    blendHex(theme.bgSurface, theme.textMain, 0.85),
    blendHex(theme.accent, theme.bgMain, 0.55),
    blendHex(theme.bgMain, theme.accent, 0.72),
  ];
}

function pickSliceTextColor(bgHex: string, theme: ThemeColors): string {
  const lightCandidate = "#f8fafc";
  const darkCandidate = "#09090b";
  const themeMain = getContrastRatio(theme.textMain, bgHex);
  const lightRatio = getContrastRatio(lightCandidate, bgHex);
  const darkRatio = getContrastRatio(darkCandidate, bgHex);

  if (themeMain >= 4.5 && themeMain >= lightRatio - 0.5 && themeMain >= darkRatio - 0.5) {
    return theme.textMain;
  }
  return lightRatio >= darkRatio ? lightCandidate : darkCandidate;
}

function truncateLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 2 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

interface SpinningWheelProps {
  picker: PickerPayload;
  theme: ThemeColors;
  preview?: boolean;
}

export function SpinningWheel({
  picker,
  theme,
  preview = false,
}: SpinningWheelProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [landedSpinId, setLandedSpinId] = useState<number | null>(null);
  const angleRef = useRef<number>(0);

  const names =
    picker.activeSpin && picker.activeSpin.wheelNames.length > 0
      ? picker.activeSpin.wheelNames
      : picker.wheelNames;

  const isWinnerVisible = Boolean(
    picker.activeSpin && landedSpinId === picker.activeSpin.spinId
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const palette = buildSlicePalette(theme);

    const drawWheel = (angle: number) => {
      const rect = container.getBoundingClientRect();
      const size = Math.max(120, Math.floor(Math.min(rect.width, rect.height)));
      if (size <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
        canvas.style.width = `${size}px`;
        canvas.style.height = `${size}px`;
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const outerPad = preview ? 12 : 28;
      const radius = Math.max(40, size / 2 - outerPad);

      // Empty state circle
      if (names.length === 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fillStyle = theme.bgSurface;
        ctx.fill();
        ctx.lineWidth = preview ? 2 : 5;
        ctx.strokeStyle = theme.border;
        ctx.stroke();

        ctx.fillStyle = theme.textMuted;
        ctx.font = `700 ${preview ? 11 : 24}px Inter, Segoe UI, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("No students available", cx, cy);
        return;
      }

      const n = names.length;
      const sliceAngle = (Math.PI * 2) / n;

      // Dynamic font size scaling cleanly for 2..40+ students
      const baseFont =
        n <= 8
          ? radius * 0.1
          : n <= 16
          ? radius * 0.08
          : n <= 26
          ? radius * 0.062
          : Math.max(preview ? 5 : 10, radius * 0.048);
      const fontSize = Math.max(preview ? 5 : 10, Math.round(baseFont));

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);

      for (let i = 0; i < n; i++) {
        const startA = i * sliceAngle;
        const endA = startA + sliceAngle;
        // Avoid identical wrap-around color when (n - 1) mod palette.length === 0
        let colorIdx = i % palette.length;
        if (n > 1 && i === n - 1 && colorIdx === 0) {
          colorIdx = 1;
        }
        const fill = palette[colorIdx];

        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, radius, startA, endA);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = preview ? 1 : 2;
        ctx.strokeStyle = theme.bgMain;
        ctx.stroke();

        // Slice label
        const midA = startA + sliceAngle / 2;
        ctx.save();
        ctx.rotate(midA);
        ctx.fillStyle = pickSliceTextColor(fill, theme);
        ctx.font = `700 ${fontSize}px Inter, Segoe UI, sans-serif`;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        const maxTextW = radius * 0.72;
        const label = truncateLabel(ctx, names[i], maxTextW);
        ctx.fillText(label, radius * 0.92, 0);
        ctx.restore();
      }

      ctx.restore();

      // Outer rim
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.lineWidth = preview ? 2.5 : 6;
      ctx.strokeStyle = theme.border;
      ctx.stroke();

      // Center hub
      const hubR = Math.max(preview ? 7 : 18, radius * 0.085);
      ctx.beginPath();
      ctx.arc(cx, cy, hubR, 0, Math.PI * 2);
      ctx.fillStyle = theme.bgMain;
      ctx.fill();
      ctx.lineWidth = preview ? 2 : 5;
      ctx.strokeStyle = theme.accent;
      ctx.stroke();

      // Fixed high-contrast pointer triangle at right edge (angle = 0)
      const ptrTipX = cx + radius - (preview ? 2 : 6);
      const ptrBaseX = cx + radius + (preview ? 10 : 24);
      const ptrHalfH = preview ? 6 : 18;

      ctx.beginPath();
      ctx.moveTo(ptrTipX, cy);
      ctx.lineTo(ptrBaseX, cy - ptrHalfH);
      ctx.lineTo(ptrBaseX, cy + ptrHalfH);
      ctx.closePath();
      ctx.fillStyle = "#facc15";
      ctx.fill();
      ctx.lineWidth = preview ? 1.5 : 3;
      ctx.strokeStyle = "#09090b";
      ctx.stroke();
    };

    const spin = picker.activeSpin;
    if (!spin) {
      setLandedSpinId(null);
      drawWheel(angleRef.current);
      return;
    }

    const targetAngle = computeWheelTargetAngle(spin);
    const elapsedInitial = Date.now() - spin.startedAtMs;

    if (elapsedInitial >= spin.durationMs) {
      angleRef.current = targetAngle;
      drawWheel(targetAngle);
      setLandedSpinId(spin.spinId);
      return;
    }

    setLandedSpinId(null);
    let rafId = 0;

    const frame = () => {
      const elapsed = Date.now() - spin.startedAtMs;
      const t = Math.min(1, Math.max(0, elapsed / spin.durationMs));
      const eased = wheelEaseOut(t);
      const currentAngle = targetAngle * eased;
      angleRef.current = currentAngle;
      drawWheel(currentAngle);

      if (t < 1) {
        rafId = window.requestAnimationFrame(frame);
      } else {
        setLandedSpinId(spin.spinId);
      }
    };

    rafId = window.requestAnimationFrame(frame);

    const onResize = () => drawWheel(angleRef.current);
    window.addEventListener("resize", onResize);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
    };
  }, [picker.activeSpin, names, theme, preview]);

  return (
    <div className="relative h-full w-full flex flex-col items-center justify-center overflow-hidden">
      {/* Cycle badge */}
      <div
        className={`shrink-0 mb-1.5 inline-flex items-center gap-1.5 rounded-full bg-bg-surface border border-border font-semibold text-accent ${
          preview ? "px-2 py-0.5 text-[8px]" : "px-5 py-1.5 text-lg mb-3"
        }`}
      >
        <Users className={preview ? "h-2.5 w-2.5" : "h-5 w-5"} />
        {picker.calledCount} / {picker.presentCount} called
      </div>

      {/* Responsive Wheel Canvas */}
      <div
        ref={containerRef}
        className="flex-1 w-full min-h-0 flex items-center justify-center"
      >
        <canvas ref={canvasRef} className="block" />
      </div>

      {/* Animated Winner Reveal Card once wheel stops */}
      {isWinnerVisible && picker.activeSpin && (
        <div
          key={`winner-${picker.activeSpin.spinId}`}
          className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none"
        >
          <div
            className={`animate-picker-reveal rounded-3xl bg-bg-surface border-4 border-accent shadow-2xl text-center max-w-[90%] ${
              preview ? "px-4 py-2 border-2 rounded-xl" : "px-12 py-8"
            }`}
          >
            <div
              className={`font-bold uppercase tracking-widest text-accent ${
                preview ? "text-[7px] mb-0.5" : "text-lg mb-2"
              }`}
            >
              Selected Student
            </div>
            <div
              className={`font-extrabold text-text-main leading-tight break-words ${
                preview ? "text-base" : "text-7xl"
              }`}
            >
              {picker.activeSpin.winnerName}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
