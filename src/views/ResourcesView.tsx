import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderPlus,
  Link2,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { ResourceTypeIcon } from "../components/resources/LessonResourceChips";
import {
  addLessonResource,
  deleteLessonResource,
  getTextbookCurriculum,
  isTauriRuntime,
  listLessonResources,
  listTextbooks,
  openLocalResource,
  relinkLessonResource,
} from "../lib/tauri";
import type { CurriculumUnit, TextbookManifestEntry } from "../types/curriculum";
import { GRADE_OPTIONS, type LessonResourceRecord } from "../types/models";

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function ResourcesView() {
  const [textbooks, setTextbooks] = useState<TextbookManifestEntry[]>([]);
  const [gradeFilter, setGradeFilter] = useState<string>("all");
  const [selectedTextbookId, setSelectedTextbookId] = useState<string>("");
  const [units, setUnits] = useState<CurriculumUnit[]>([]);
  const [resources, setResources] = useState<LessonResourceRecord[]>([]);
  const [expandedUnits, setExpandedUnits] = useState<Record<number, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listTextbooks()
      .then((list) => {
        setTextbooks(list);
        if (list.length > 0) {
          setSelectedTextbookId(list[0].id);
        }
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false));
  }, []);

  const filteredTextbooks = useMemo(
    () =>
      gradeFilter === "all"
        ? textbooks
        : textbooks.filter((tb) => tb.grade === gradeFilter),
    [textbooks, gradeFilter]
  );

  useEffect(() => {
    if (filteredTextbooks.length === 0) return;
    if (!filteredTextbooks.some((tb) => tb.id === selectedTextbookId)) {
      setSelectedTextbookId(filteredTextbooks[0].id);
    }
  }, [filteredTextbooks, selectedTextbookId]);

  const loadTextbookData = useCallback(async (tbId: string) => {
    if (!tbId) return;
    try {
      const [curr, resList] = await Promise.all([
        getTextbookCurriculum(tbId),
        listLessonResources(tbId, null),
      ]);
      setUnits(curr);
      setResources(resList);
      setExpandedUnits((prev) =>
        Object.keys(prev).length > 0
          ? prev
          : curr[0]
          ? { [curr[0].unit]: true }
          : {}
      );
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    setExpandedUnits({});
    void loadTextbookData(selectedTextbookId);
  }, [selectedTextbookId, loadTextbookData]);

  const resourcesByLesson = useMemo(() => {
    const map = new Map<string, LessonResourceRecord[]>();
    for (const r of resources) {
      const bucket = map.get(r.lesson_id) ?? [];
      bucket.push(r);
      map.set(r.lesson_id, bucket);
    }
    return map;
  }, [resources]);

  const handlePin = async (lessonId: string, isFolder: boolean) => {
    if (!selectedTextbookId) return;
    if (!isTauriRuntime()) {
      setError("File/folder dialog requires the Tauri desktop app.");
      return;
    }
    try {
      const picked = await open({
        multiple: false,
        directory: isFolder,
      });
      if (!picked || typeof picked !== "string") return;
      await addLessonResource(
        selectedTextbookId,
        lessonId,
        basename(picked),
        picked,
        isFolder ? "folder" : ""
      );
      const updated = await listLessonResources(selectedTextbookId, null);
      setResources(updated);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleRelink = async (res: LessonResourceRecord) => {
    if (!isTauriRuntime()) return;
    try {
      const picked = await open({
        multiple: false,
        directory: res.resource_type === "folder",
      });
      if (!picked || typeof picked !== "string") return;
      await relinkLessonResource(res.id, picked);
      const updated = await listLessonResources(selectedTextbookId, null);
      setResources(updated);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleRemove = async (resourceId: string) => {
    try {
      await deleteLessonResource(resourceId);
      setResources((prev) => prev.filter((r) => r.id !== resourceId));
    } catch (err) {
      setError(String(err));
    }
  };

  const handleOpen = async (filePath: string) => {
    setError(null);
    try {
      await openLocalResource(filePath);
    } catch (err) {
      setError(String(err));
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-12 flex items-center justify-center gap-3 text-sm text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Loading textbooks...
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-6xl">
      {/* Top Toolbar */}
      <section className="rounded-2xl bg-bg-surface border border-border p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* Segmented Grade Filter Pill Track */}
          <div className="segmented-track flex-wrap">
            <button
              type="button"
              onClick={() => setGradeFilter("all")}
              className={`rounded-lg px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                gradeFilter === "all"
                  ? "segmented-pill-active"
                  : "font-medium text-text-muted hover:text-text-main"
              }`}
            >
              All Grades
            </button>
            {GRADE_OPTIONS.map((g) => (
              <button
                key={g.key}
                type="button"
                onClick={() => setGradeFilter(g.key)}
                className={`rounded-lg px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                  gradeFilter === g.key
                    ? "segmented-pill-active"
                    : "font-medium text-text-muted hover:text-text-main"
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>

          <select
            value={selectedTextbookId}
            onChange={(e) => setSelectedTextbookId(e.target.value)}
            aria-label="Select textbook"
            className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-semibold text-text-main hover:border-accent focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer transition-colors"
          >
            {filteredTextbooks.map((tb) => (
              <option key={tb.id} value={tb.id}>
                {tb.title}
              </option>
            ))}
          </select>

          <span className="rounded-full bg-bg-elevated border border-border px-3 py-1 text-xs font-semibold text-text-muted tabular-nums">
            {resources.length} pinned
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const all: Record<number, boolean> = {};
              units.forEach((u) => (all[u.unit] = true));
              setExpandedUnits(all);
            }}
            className="rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
          >
            Expand All
          </button>
          <button
            type="button"
            onClick={() => setExpandedUnits({})}
            className="rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-muted hover:text-text-main cursor-pointer transition-colors"
          >
            Collapse All
          </button>
        </div>
      </section>

      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}

      {/* Collapsible Unit -> Week -> Lesson Tree */}
      <div className="space-y-3">
        {units.map((unit) => {
          const isOpen = Boolean(expandedUnits[unit.unit]);
          const pinnedInUnit = unit.weeks.reduce(
            (sum, w) =>
              sum +
              w.lessons.reduce(
                (ls, l) => ls + (resourcesByLesson.get(l.lesson_id)?.length ?? 0),
                0
              ),
            0
          );

          return (
            <section
              key={unit.unit}
              className="rounded-2xl bg-bg-surface border border-border overflow-hidden"
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedUnits((prev) => ({ ...prev, [unit.unit]: !prev[unit.unit] }))
                }
                className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-bg-main/40"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {isOpen ? (
                    <ChevronDown className="h-4 w-4 text-accent shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-text-muted shrink-0" />
                  )}
                  <span className="font-bold text-sm text-text-main truncate">
                    {unit.theme}
                  </span>
                </div>
                <span className="text-xs font-mono text-text-muted shrink-0">
                  {pinnedInUnit > 0 ? `${pinnedInUnit} pinned` : "—"}
                </span>
              </button>

              {isOpen && (
                <div className="border-t border-border p-4 space-y-4">
                  {unit.weeks.map((week) => (
                    <div key={`${unit.unit}-w-${week.week_number}`} className="space-y-2">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-text-muted">
                        Week {week.week_number}
                      </div>

                      {week.lessons.map((lesson) => {
                        const pinned = resourcesByLesson.get(lesson.lesson_id) ?? [];
                        return (
                          <div
                            key={lesson.lesson_id}
                            className="rounded-xl bg-bg-elevated border border-border p-3.5 space-y-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-surface border border-border px-2.5 py-0.5 text-[10px] font-semibold text-text-main shrink-0">
                                  <span className="h-1.5 w-1.5 rounded-full bg-accent shrink-0" />
                                  {lesson.type}
                                </span>
                                <span className="text-xs font-bold text-text-main">
                                  {lesson.title}
                                </span>
                                <span className="font-mono text-[10px] text-text-muted">
                                  {lesson.lesson_id}
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handlePin(lesson.lesson_id, false)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-[11px] font-semibold text-text-main hover:border-accent cursor-pointer"
                                >
                                  <Plus className="h-3 w-3 text-accent" />
                                  Pin File
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handlePin(lesson.lesson_id, true)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-[11px] font-semibold text-text-main hover:border-accent cursor-pointer"
                                >
                                  <FolderPlus className="h-3 w-3 text-accent" />
                                  Pin Folder
                                </button>
                              </div>
                            </div>

                            {pinned.length > 0 && (
                              <div className="space-y-1.5 pt-1 border-t border-border">
                                {pinned.map((res) => (
                                  <div
                                    key={res.id}
                                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs ${
                                      res.exists
                                        ? "bg-bg-surface border border-border"
                                        : "wcag-warning-banner"
                                    }`}
                                  >
                                    <div className="flex items-center gap-2 min-w-0 flex-1">
                                      <ResourceTypeIcon
                                        type={res.resource_type}
                                        className="h-3.5 w-3.5 text-accent shrink-0"
                                      />
                                      <span className="font-semibold text-text-main truncate">
                                        {res.label}
                                      </span>
                                      <span className="rounded bg-bg-main border border-border px-1.5 py-0.5 font-mono text-[9px] uppercase text-text-muted shrink-0">
                                        {res.resource_type}
                                      </span>
                                      {!res.exists && (
                                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#f59e0b] shrink-0">
                                          <AlertTriangle className="h-3 w-3" />
                                          Missing file — Relink
                                        </span>
                                      )}
                                      <span
                                        title={res.file_path}
                                        className="font-mono text-[10px] text-text-muted truncate hidden md:inline"
                                      >
                                        {res.file_path}
                                      </span>
                                    </div>

                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => void handleOpen(res.file_path)}
                                        className="inline-flex items-center gap-1 rounded-md bg-bg-main border border-border px-2 py-1 text-[11px] font-semibold text-text-main hover:border-accent cursor-pointer"
                                      >
                                        <ExternalLink className="h-3 w-3 text-accent" />
                                        Open
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleRelink(res)}
                                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold cursor-pointer ${
                                          res.exists
                                            ? "bg-bg-main border-border text-text-main hover:border-accent"
                                            : "bg-accent border-accent text-bg-main"
                                        }`}
                                      >
                                        <Link2 className="h-3 w-3" />
                                        Relink
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void handleRemove(res.id)}
                                        aria-label={`Remove ${res.label}`}
                                        className="rounded-md bg-bg-main border border-border p-1 text-text-muted hover:text-[#ef4444] cursor-pointer"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
