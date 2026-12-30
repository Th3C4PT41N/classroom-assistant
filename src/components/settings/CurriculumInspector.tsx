import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileJson,
  Layers,
  Loader2,
} from "lucide-react";
import { getTextbookCurriculum, listTextbooks } from "../../lib/tauri";
import type { CurriculumUnit, TextbookManifestEntry } from "../../types/curriculum";

const GRADE_ORDER: Array<{ key: string; label: string }> = [
  { key: "common_core", label: "Common Core" },
  { key: "1st_bac", label: "1st Year Baccalaureate" },
  { key: "2nd_bac", label: "2nd Year Baccalaureate" },
];

export function CurriculumInspector() {
  const [textbooks, setTextbooks] = useState<TextbookManifestEntry[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [units, setUnits] = useState<CurriculumUnit[] | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [expandedUnits, setExpandedUnits] = useState<Record<number, boolean>>({});

  useEffect(() => {
    let cancelled = false;
    setLoadingList(true);
    listTextbooks()
      .then((entries) => {
        if (cancelled) return;
        setTextbooks(entries);
        setListError(null);
        setLoadingList(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setListError(String(err));
        setLoadingList(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const grouped = useMemo(() => {
    const map = new Map<string, TextbookManifestEntry[]>();
    for (const tb of textbooks) {
      const bucket = map.get(tb.grade) ?? [];
      bucket.push(tb);
      map.set(tb.grade, bucket);
    }

    const ordered: Array<{ grade: string; label: string; items: TextbookManifestEntry[] }> = [];
    for (const g of GRADE_ORDER) {
      const items = map.get(g.key);
      if (items && items.length > 0) {
        ordered.push({ grade: g.key, label: g.label, items });
        map.delete(g.key);
      }
    }
    for (const [grade, items] of map.entries()) {
      ordered.push({ grade, label: grade, items });
    }
    return ordered;
  }, [textbooks]);

  const selectedBook = useMemo(
    () => textbooks.find((t) => t.id === selectedId) ?? null,
    [textbooks, selectedId]
  );

  const totals = useMemo(() => {
    if (!units) return { units: 0, weeks: 0, lessons: 0 };
    const weeks = units.reduce((acc, u) => acc + u.weeks.length, 0);
    const lessons = units.reduce(
      (acc, u) => acc + u.weeks.reduce((wAcc, w) => wAcc + w.lessons.length, 0),
      0
    );
    return { units: units.length, weeks, lessons };
  }, [units]);

  const handleSelectBook = (tb: TextbookManifestEntry) => {
    setSelectedId(tb.id);
    setUnits(null);
    setDetailError(null);
    setExpandedUnits({});
    setLoadingDetail(true);

    getTextbookCurriculum(tb.id)
      .then((data) => {
        setUnits(data);
        if (data.length > 0) {
          setExpandedUnits({ [data[0].unit]: true });
        }
        setLoadingDetail(false);
      })
      .catch((err) => {
        setDetailError(String(err));
        setLoadingDetail(false);
      });
  };

  const toggleUnit = (unitNum: number) => {
    setExpandedUnits((prev) => ({ ...prev, [unitNum]: !prev[unitNum] }));
  };

  if (loadingList) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-10 flex items-center justify-center gap-3 text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Loading bundled curriculum manifest...
      </div>
    );
  }

  if (listError) {
    return (
      <div className="wcag-warning-banner rounded-2xl p-5 flex items-start gap-3">
        <AlertCircle className="h-5 w-5 shrink-0 text-[#f59e0b] mt-0.5" />
        <div>
          <h4 className="font-semibold text-sm">Could not load curriculum manifest</h4>
          <p className="text-xs text-text-muted mt-1">{listError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Grouped Textbook List */}
      <aside className="lg:col-span-4 rounded-2xl bg-bg-surface border border-border p-5 space-y-5 h-fit">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-text-main">Loaded Textbooks</h3>
            <p className="text-xs text-text-muted">
              {textbooks.length} bundled JSON curricula
            </p>
          </div>
          <BookOpen className="h-5 w-5 text-accent" />
        </div>

        <div className="space-y-4">
          {grouped.map((group) => (
            <div key={group.grade}>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  {group.label}
                </span>
                <span className="text-[11px] font-mono text-text-muted">
                  {group.grade}
                </span>
              </div>
              <div className="space-y-1.5">
                {group.items.map((tb) => {
                  const active = selectedId === tb.id;
                  return (
                    <button
                      key={tb.id}
                      type="button"
                      onClick={() => handleSelectBook(tb)}
                      className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-colors cursor-pointer ${
                        active
                          ? "bg-bg-elevated border-accent ring-1 ring-accent"
                          : "bg-bg-elevated border-border hover:border-accent/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-text-main">
                          {tb.title}
                        </span>
                        <span className="text-[11px] text-text-muted shrink-0">
                          {tb.default_sessions_per_week} / wk
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-text-muted truncate mt-0.5">
                        {tb.file}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* Right: Unit / Week / Lesson Inspector */}
      <section className="lg:col-span-8 rounded-2xl bg-bg-surface border border-border p-6">
        {!selectedBook && (
          <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center text-text-muted">
            <Layers className="h-10 w-10 mb-3 text-accent/70" />
            <h4 className="font-semibold text-text-main mb-1">
              Select a textbook to inspect
            </h4>
            <p className="text-sm max-w-sm">
              Click any textbook on the left to load its bundled JSON and verify unit,
              week, and lesson counts.
            </p>
          </div>
        )}

        {selectedBook && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
              <div>
                <h3 className="text-lg font-bold text-text-main">
                  {selectedBook.title}
                </h3>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-text-muted">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <FileJson className="h-3.5 w-3.5 text-accent" />
                    {selectedBook.file}
                  </span>
                  <span>·</span>
                  <span>Grade: {selectedBook.grade}</span>
                  <span>·</span>
                  <span>{selectedBook.default_sessions_per_week} sessions / week</span>
                </div>
              </div>

              {units && (
                <div className="flex items-center gap-2 tabular-nums">
                  <span className="rounded-lg bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main">
                    {totals.units} Units
                  </span>
                  <span className="rounded-lg bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main">
                    {totals.weeks} Weeks
                  </span>
                  <span className="rounded-lg bg-bg-elevated border border-accent px-3 py-1.5 text-xs font-semibold text-accent">
                    {totals.lessons} Lessons
                  </span>
                </div>
              )}
            </div>

            {loadingDetail && (
              <div className="py-12 flex items-center justify-center gap-2.5 text-text-muted">
                <Loader2 className="h-5 w-5 animate-spin text-accent" />
                Parsing curriculum JSON...
              </div>
            )}

            {detailError && (
              <div className="wcag-warning-banner rounded-xl p-4 text-sm">
                Failed to load {selectedBook.title}: {detailError}
              </div>
            )}

            {units && (
              <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                {units.map((unit) => {
                  const unitLessons = unit.weeks.reduce(
                    (acc, w) => acc + w.lessons.length,
                    0
                  );
                  const isOpen = Boolean(expandedUnits[unit.unit]);
                  return (
                    <div
                      key={unit.unit}
                      className="rounded-xl bg-bg-main border border-border overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => toggleUnit(unit.unit)}
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left cursor-pointer hover:bg-bg-surface/60 transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isOpen ? (
                            <ChevronDown className="h-4 w-4 shrink-0 text-accent" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 text-text-muted" />
                          )}
                          <span className="font-semibold text-sm text-text-main truncate">
                            {unit.theme}
                          </span>
                        </div>
                        <span className="text-xs text-text-muted shrink-0">
                          {unit.weeks.length} wks · {unitLessons} lessons
                        </span>
                      </button>

                      {isOpen && (
                        <div className="border-t border-border px-4 py-3 space-y-3">
                          {unit.weeks.map((week) => (
                            <div key={`${unit.unit}-w-${week.week_number}`}>
                              <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-1.5">
                                Week {week.week_number}
                              </div>
                              <div className="space-y-1.5">
                                {week.lessons.map((lesson) => (
                                  <div
                                    key={lesson.lesson_id}
                                    className="rounded-lg bg-bg-surface border border-border px-3 py-2 space-y-1.5 text-xs"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="rounded bg-bg-main border border-border px-1.5 py-0.5 text-[10px] font-semibold text-accent shrink-0">
                                          {lesson.type}
                                        </span>
                                        <span className="text-text-main font-medium truncate">
                                          {lesson.title}
                                        </span>
                                      </div>
                                      <span className="font-mono text-[10px] text-text-muted shrink-0">
                                        {lesson.lesson_id}
                                      </span>
                                    </div>
                                    {lesson.sub_points && lesson.sub_points.length > 0 && (
                                      <ul className="space-y-0.5 text-[11px] text-text-muted pl-1">
                                        {lesson.sub_points.map((pt, i) => (
                                          <li key={i} className="flex items-start gap-1.5">
                                            <span className="text-accent leading-tight">•</span>
                                            <span className="leading-snug">{pt}</span>
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
