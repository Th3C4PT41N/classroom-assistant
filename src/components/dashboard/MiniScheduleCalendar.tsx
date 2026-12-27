import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ClassDashboardCard, HolidayRecord } from "../../types/models";

interface MiniScheduleCalendarProps {
  cards: ClassDashboardCard[];
  holidays: HolidayRecord[];
  todayIso: string;
}

const WEEKDAY_HEADERS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const DAY_NAME_TO_INDEX: Record<string, number> = {
  Mon: 0,
  Monday: 0,
  Tue: 1,
  Tuesday: 1,
  Wed: 2,
  Wednesday: 2,
  Thu: 3,
  Thursday: 3,
  Fri: 4,
  Friday: 4,
  Sat: 5,
  Saturday: 5,
  Sun: 6,
  Sunday: 6,
};

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseIsoYearMonth(iso: string): { year: number; month: number } {
  const [y, m] = iso.split("-").map((v) => Number.parseInt(v, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m)) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  }
  return { year: y, month: m - 1 };
}

export function MiniScheduleCalendar({
  cards,
  holidays,
  todayIso,
}: MiniScheduleCalendarProps) {
  const todayYm = useMemo(() => parseIsoYearMonth(todayIso), [todayIso]);
  const [viewYear, setViewYear] = useState(todayYm.year);
  const [viewMonth, setViewMonth] = useState(todayYm.month);

  const isViewingCurrentMonth = viewYear === todayYm.year && viewMonth === todayYm.month;

  const teachingWeekdayIndices = useMemo(() => {
    const set = new Set<number>();
    for (const card of cards) {
      for (const slot of card.schedule_slots) {
        const idx = DAY_NAME_TO_INDEX[slot.day];
        if (idx !== undefined) {
          set.add(idx);
        }
      }
    }
    if (set.size === 0) {
      // Fallback: Mon–Fri when no schedule slots exist yet
      return new Set<number>([0, 1, 2, 3, 4]);
    }
    return set;
  }, [cards]);

  const monthLabel = useMemo(
    () =>
      new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      }),
    [viewYear, viewMonth]
  );

  const cells = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // Mon=0 .. Sun=6
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

    const list: Array<
      | { empty: true; key: string }
      | {
          empty: false;
          key: string;
          day: number;
          iso: string;
          isToday: boolean;
          isTeachingDay: boolean;
          holidayLabel: string | null;
        }
    > = [];

    for (let i = 0; i < startOffset; i++) {
      list.push({ empty: true, key: `empty-${i}` });
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const iso = toIsoDate(viewYear, viewMonth, d);
      const weekdayIdx = (startOffset + d - 1) % 7;
      const isTeachingDay = teachingWeekdayIndices.has(weekdayIdx);
      const matchingHoliday =
        holidays.find((h) => h.date_start <= iso && iso <= h.date_end) ?? null;

      list.push({
        empty: false,
        key: iso,
        day: d,
        iso,
        isToday: iso === todayIso,
        isTeachingDay,
        holidayLabel: matchingHoliday?.label ?? null,
      });
    }

    return list;
  }, [viewYear, viewMonth, teachingWeekdayIndices, holidays, todayIso]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const goToday = () => {
    setViewYear(todayYm.year);
    setViewMonth(todayYm.month);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-text-main truncate">
            {monthLabel}
          </h3>
          <p className="text-[11px] text-text-muted">Schedule Calendar</p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!isViewingCurrentMonth && (
            <button
              type="button"
              onClick={goToday}
              className="rounded-lg bg-bg-elevated border border-border px-2 py-1 text-[10px] font-semibold text-accent hover:border-accent cursor-pointer mr-1"
            >
              Today
            </button>
          )}
          <button
            type="button"
            onClick={goPrevMonth}
            aria-label="Previous month"
            className="h-7 w-7 rounded-lg bg-bg-elevated border border-border flex items-center justify-center text-text-muted hover:text-text-main hover:border-accent cursor-pointer transition-colors"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={goNextMonth}
            aria-label="Next month"
            className="h-7 w-7 rounded-lg bg-bg-elevated border border-border flex items-center justify-center text-text-muted hover:text-text-main hover:border-accent cursor-pointer transition-colors"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Weekday headers */}
      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAY_HEADERS.map((wd) => (
          <div
            key={wd}
            className="text-[10px] font-semibold uppercase tracking-wider text-text-muted py-1"
          >
            {wd}
          </div>
        ))}
      </div>

      {/* Calendar days */}
      <div className="grid grid-cols-7 gap-1.5">
        {cells.map((cell) => {
          if (cell.empty) {
            return <div key={cell.key} className="aspect-square" />;
          }

          const isHolidayOrOff = Boolean(cell.holidayLabel) || !cell.isTeachingDay;
          const titleText = cell.holidayLabel
            ? `${cell.iso} — Holiday: ${cell.holidayLabel}`
            : cell.isToday
            ? `${cell.iso} — Today`
            : cell.isTeachingDay
            ? `${cell.iso} — Teaching day`
            : `${cell.iso} — Non-teaching day`;

          return (
            <div
              key={cell.key}
              title={titleText}
              className={`relative aspect-square rounded-lg flex flex-col items-center justify-center text-xs tabular-nums select-none transition-colors ${
                cell.isToday
                  ? "bg-accent text-bg-main font-bold shadow-xs"
                  : isHolidayOrOff
                  ? "calendar-hatched border border-border text-text-muted"
                  : "bg-bg-elevated border border-border text-text-main font-medium"
              }`}
            >
              <span className="leading-none">{cell.day}</span>
              {!cell.isToday && cell.isTeachingDay && !cell.holidayLabel && (
                <span className="h-1 w-1 rounded-full bg-accent mt-1" />
              )}
              {!cell.isToday && cell.holidayLabel && (
                <span
                  className="h-1 w-1 rounded-full mt-1"
                  style={{ backgroundColor: "#f59e0b" }}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Compact legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border text-[10px] text-text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] bg-accent" />
          Today
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] bg-bg-elevated border border-border inline-flex items-center justify-center">
            <span className="h-1 w-1 rounded-full bg-accent" />
          </span>
          Teaching
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-[3px] calendar-hatched border border-border" />
          Holiday / Off
        </span>
      </div>
    </div>
  );
}
