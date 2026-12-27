interface SegmentedTickMeterProps {
  done: number;
  total: number;
  skipped?: number;
  segments?: number;
}

export function SegmentedTickMeter({
  done,
  total,
  skipped = 0,
  segments = 36,
}: SegmentedTickMeterProps) {
  const safeTotal = Math.max(0, total);
  const safeDone = Math.max(0, Math.min(safeTotal, done));
  const pct = safeTotal > 0 ? Math.min(100, Math.round((safeDone / safeTotal) * 100)) : 0;
  const filledCount = safeTotal > 0 ? Math.round((safeDone / safeTotal) * segments) : 0;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-text-main tabular-nums">
          {safeDone} / {safeTotal} lessons
          {skipped > 0 && (
            <span className="text-text-muted font-normal ml-1.5">
              ({skipped} skipped)
            </span>
          )}
        </span>
        <span className="font-semibold text-text-muted tabular-nums">{pct}%</span>
      </div>

      <div
        className="flex items-center gap-[3px] h-3.5"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`Syllabus completion: ${pct}%`}
      >
        {Array.from({ length: segments }, (_, idx) => {
          const filled = idx < filledCount;
          return (
            <span
              key={idx}
              className={`h-full flex-1 rounded-[2px] transition-colors duration-300 ${
                filled
                  ? "bg-accent"
                  : "bg-bg-main border border-border"
              }`}
            />
          );
        })}
      </div>
    </div>
  );
}
