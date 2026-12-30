import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Download,
  FileSpreadsheet,
  GraduationCap,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { ExtraRubricView } from "../components/gradebook/ExtraRubricView";
import { MassarExportModal } from "../components/gradebook/MassarExportModal";
import { StudentProfileDrawer } from "../components/students/StudentProfileDrawer";
import { useLiveCockpit } from "../context/LiveCockpitContext";
import {
  createGradeColumn,
  deleteGradeColumn,
  exportGradebookCsv,
  isTauriRuntime,
  getGradebook,
  listClasses,
  reorderGradeColumns,
  updateGradeColumn,
  upsertGrade,
} from "../lib/tauri";
import type {
  ClassRecord,
  GradebookResponse,
  GradeColumnRecord,
} from "../types/models";

function cellKey(studentId: string, columnId: string): string {
  return `${studentId}::${columnId}`;
}

export function GradebookView() {
  const { activeClassId: cockpitClassId } = useLiveCockpit();

  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(cockpitClassId);
  const [semester, setSemester] = useState<1 | 2>(1);
  const [subTab, setSubTab] = useState<"main" | "extra">("main");
  const [profileStudentId, setProfileStudentId] = useState<string | null>(null);
  const [massarModalOpen, setMassarModalOpen] = useState(false);
  const [extraRefreshToken, setExtraRefreshToken] = useState(0);
  const [data, setData] = useState<GradebookResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Local cell draft strings and validation errors
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [cellErrors, setCellErrors] = useState<Record<string, string>>({});
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map());

  // Add / Edit Column modal
  const [columnModalOpen, setColumnModalOpen] = useState(false);
  const [editingColumn, setEditingColumn] = useState<GradeColumnRecord | null>(null);
  const [colName, setColName] = useState("");
  const [colWeight, setColWeight] = useState("1");
  const [colMaxScore, setColMaxScore] = useState("20");
  const [colSaving, setColSaving] = useState(false);

  // Confirm delete column modal
  const [deletingColumn, setDeletingColumn] = useState<GradeColumnRecord | null>(null);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 3500);
  };

  useEffect(() => {
    listClasses()
      .then((list) => {
        setClasses(list);
        setSelectedClassId((prev) => {
          if (prev && list.some((c) => c.id === prev)) return prev;
          if (cockpitClassId && list.some((c) => c.id === cockpitClassId)) {
            return cockpitClassId;
          }
          return list[0]?.id ?? null;
        });
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false));
  }, [cockpitClassId]);

  const loadGradebook = useCallback(async (classId: string | null, sem: 1 | 2) => {
    if (!classId) {
      setData(null);
      return;
    }
    try {
      const gb = await getGradebook(classId, sem);
      setData(gb);
      const nextDrafts: Record<string, string> = {};
      for (const g of gb.grades) {
        nextDrafts[cellKey(g.student_id, g.column_id)] = String(g.score);
      }
      setDrafts(nextDrafts);
      setCellErrors({});
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void loadGradebook(selectedClassId, semester);
  }, [selectedClassId, semester, loadGradebook]);

  // Keep synced when quick class switcher in top header changes
  useEffect(() => {
    if (cockpitClassId && classes.some((c) => c.id === cockpitClassId)) {
      setSelectedClassId(cockpitClassId);
    }
  }, [cockpitClassId, classes]);

  const scoreMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of data?.grades ?? []) {
      map.set(cellKey(g.student_id, g.column_id), g.score);
    }
    return map;
  }, [data?.grades]);

  const { studentAverages, columnAverages, overallClassAverage } = useMemo(() => {
    const sAvgs = new Map<string, number | null>();
    const cols = data?.columns ?? [];
    const students = data?.students ?? [];
    const colSums = cols.map(() => 0);
    const colCounts = cols.map(() => 0);
    let overallSum = 0;
    let overallCount = 0;

    for (const s of students) {
      let wNum = 0;
      let wDen = 0;
      cols.forEach((col, ci) => {
        const sc = scoreMap.get(cellKey(s.id, col.id));
        if (sc !== undefined) {
          colSums[ci] += sc;
          colCounts[ci] += 1;
          if (col.max_score > 0 && col.weight > 0) {
            wNum += (sc / col.max_score) * 20 * col.weight;
            wDen += col.weight;
          }
        }
      });
      if (wDen > 0) {
        const avg = wNum / wDen;
        sAvgs.set(s.id, avg);
        overallSum += avg;
        overallCount += 1;
      } else {
        sAvgs.set(s.id, null);
      }
    }

    const cAvgs = cols.map((_, ci) =>
      colCounts[ci] > 0 ? colSums[ci] / colCounts[ci] : null
    );
    return {
      studentAverages: sAvgs,
      columnAverages: cAvgs,
      overallClassAverage: overallCount > 0 ? overallSum / overallCount : null,
    };
  }, [data?.columns, data?.students, scoreMap]);

  const commitCell = async (studentId: string, col: GradeColumnRecord): Promise<boolean> => {
    const key = cellKey(studentId, col.id);
    const raw = (drafts[key] ?? "").trim().replace(",", ".");

    if (raw === "") {
      setCellErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      if (scoreMap.has(key)) {
        try {
          await upsertGrade(studentId, col.id, null);
          setData((prev) =>
            prev
              ? {
                  ...prev,
                  grades: prev.grades.filter(
                    (g) => !(g.student_id === studentId && g.column_id === col.id)
                  ),
                }
              : prev
          );
        } catch (err) {
          setError(String(err));
          return false;
        }
      }
      return true;
    }

    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0 || num > col.max_score) {
      setCellErrors((prev) => ({
        ...prev,
        [key]: `0–${col.max_score}`,
      }));
      return false;
    }

    setCellErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });

    const existing = scoreMap.get(key);
    if (existing === num) return true;

    try {
      await upsertGrade(studentId, col.id, num);
      setData((prev) => {
        if (!prev) return prev;
        const idx = prev.grades.findIndex(
          (g) => g.student_id === studentId && g.column_id === col.id
        );
        const nextGrades =
          idx >= 0
            ? prev.grades.map((g, i) => (i === idx ? { ...g, score: num } : g))
            : [...prev.grades, { student_id: studentId, column_id: col.id, score: num }];
        return { ...prev, grades: nextGrades };
      });
      return true;
    } catch (err) {
      setError(String(err));
      return false;
    }
  };

  const focusCell = (rowIdx: number, colIdx: number) => {
    const el = inputRefs.current.get(`${rowIdx}:${colIdx}`);
    if (el) {
      el.focus();
      el.select();
    }
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    colIdx: number,
    studentId: string,
    col: GradeColumnRecord
  ) => {
    const maxRow = (data?.students.length ?? 1) - 1;
    const maxCol = (data?.columns.length ?? 1) - 1;

    if (e.key === "Enter") {
      e.preventDefault();
      void commitCell(studentId, col);
      if (rowIdx < maxRow) focusCell(rowIdx + 1, colIdx);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      void commitCell(studentId, col);
      if (rowIdx < maxRow) focusCell(rowIdx + 1, colIdx);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      void commitCell(studentId, col);
      if (rowIdx > 0) focusCell(rowIdx - 1, colIdx);
    } else if (e.key === "ArrowRight" && e.currentTarget.selectionEnd === e.currentTarget.value.length) {
      e.preventDefault();
      void commitCell(studentId, col);
      if (colIdx < maxCol) focusCell(rowIdx, colIdx + 1);
    } else if (e.key === "ArrowLeft" && e.currentTarget.selectionStart === 0) {
      e.preventDefault();
      void commitCell(studentId, col);
      if (colIdx > 0) focusCell(rowIdx, colIdx - 1);
    }
  };

  const totalWeight = useMemo(
    () => (data?.columns ?? []).reduce((sum, col) => sum + (col.weight || 0), 0),
    [data?.columns]
  );
  const weightIsExact = Math.abs(totalWeight - 100) < 0.01;
  const formattedTotalWeight = Number.isInteger(totalWeight)
    ? String(totalWeight)
    : totalWeight.toFixed(2).replace(/\.?0+$/, "");

  const openAddColumn = () => {
    setEditingColumn(null);
    setColName("");
    const remaining = Math.max(0, Math.round((100 - totalWeight) * 100) / 100);
    setColWeight(String(remaining > 0 ? remaining : 25));
    setColMaxScore("20");
    setColumnModalOpen(true);
  };

  const openEditColumn = (col: GradeColumnRecord) => {
    setEditingColumn(col);
    setColName(col.name);
    setColWeight(String(col.weight));
    setColMaxScore(String(col.max_score));
    setColumnModalOpen(true);
  };

  const handleSaveColumn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClassId) return;
    const weight = Number(colWeight);
    const maxScore = Number(colMaxScore);
    if (
      !colName.trim() ||
      !Number.isFinite(weight) ||
      weight < 0 ||
      weight > 100 ||
      !Number.isFinite(maxScore) ||
      maxScore <= 0
    ) {
      setError("Enter a valid column name, weight percentage (0–100), and positive max score.");
      return;
    }

    setColSaving(true);
    try {
      if (editingColumn) {
        await updateGradeColumn(editingColumn.id, colName.trim(), weight, maxScore);
      } else {
        await createGradeColumn(selectedClassId, semester, colName.trim(), weight, maxScore);
      }
      setColumnModalOpen(false);
      await loadGradebook(selectedClassId, semester);
    } catch (err) {
      setError(String(err));
    } finally {
      setColSaving(false);
    }
  };

  const handleMoveColumn = async (colIdx: number, direction: -1 | 1) => {
    if (!data || !selectedClassId) return;
    const targetIdx = colIdx + direction;
    if (targetIdx < 0 || targetIdx >= data.columns.length) return;
    const nextOrder = data.columns.map((c) => c.id);
    const [moved] = nextOrder.splice(colIdx, 1);
    nextOrder.splice(targetIdx, 0, moved);
    try {
      await reorderGradeColumns(selectedClassId, semester, nextOrder);
      await loadGradebook(selectedClassId, semester);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleConfirmDeleteColumn = async () => {
    if (!deletingColumn) return;
    try {
      await deleteGradeColumn(deletingColumn.id);
      setDeletingColumn(null);
      await loadGradebook(selectedClassId, semester);
      flashNotice(`Deleted column "${deletingColumn.name}".`);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleExportCsv = async () => {
    if (!data || !selectedClassId) return;
    if (!isTauriRuntime()) {
      setError("Native Save dialog requires the Tauri desktop app.");
      return;
    }
    const safeName = data.class_name.replace(/[^a-zA-Z0-9_-]+/g, "_");
    try {
      const dest = await save({
        defaultPath: `${safeName}_Semester${semester}_Grades.csv`,
        filters: [{ name: "CSV Spreadsheet", extensions: ["csv"] }],
      });
      if (!dest) return;
      const count = await exportGradebookCsv(selectedClassId, semester, dest);
      flashNotice(`Exported ${count} student row(s) to CSV.`);
    } catch (err) {
      setError(String(err));
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-12 flex items-center justify-center gap-3 text-sm text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Loading gradebook...
      </div>
    );
  }

  if (classes.length === 0) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-12 text-center space-y-2 max-w-xl">
        <GraduationCap className="h-10 w-10 mx-auto text-accent/80" />
        <h3 className="text-lg font-bold text-text-main">No classes yet</h3>
        <p className="text-sm text-text-muted">
          Create a class under Classes &amp; Rosters to start entering grades.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Bar */}
      <section className="rounded-2xl bg-bg-surface border border-border p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedClassId ?? ""}
            onChange={(e) => setSelectedClassId(e.target.value)}
            aria-label="Class selector"
            className="rounded-xl bg-bg-elevated border border-border px-3 py-2 text-xs font-semibold text-text-main hover:border-accent focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer transition-colors"
          >
            {classes.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {cls.name} ({cls.student_count})
              </option>
            ))}
          </select>

          <div className="segmented-track">
            {([1, 2] as const).map((sem) => (
              <button
                key={sem}
                type="button"
                onClick={() => setSemester(sem)}
                className={`rounded-lg px-3.5 py-1.5 text-xs cursor-pointer transition-colors ${
                  semester === sem
                    ? "segmented-pill-active"
                    : "font-medium text-text-muted hover:text-text-main"
                }`}
              >
                Semester {sem}
              </button>
            ))}
          </div>

          <div className="segmented-track">
            {(
              [
                { key: "main", label: "Main Grades" },
                { key: "extra", label: "Participation / Extra" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setSubTab(tab.key);
                  if (tab.key === "main") {
                    void loadGradebook(selectedClassId, semester);
                  }
                }}
                className={`rounded-lg px-3.5 py-1.5 text-xs cursor-pointer transition-colors ${
                  subTab === tab.key
                    ? "segmented-pill-active"
                    : "font-medium text-text-muted hover:text-text-main"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {subTab === "main" && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold tabular-nums ${
                weightIsExact ? "wcag-pass-badge" : "wcag-warning-banner"
              }`}
            >
              {weightIsExact
                ? `Total: ${formattedTotalWeight}%`
                : `Total: ${formattedTotalWeight}% (should equal 100%)`}
            </span>
            <button
              type="button"
              onClick={openAddColumn}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-bg-main hover:opacity-90 cursor-pointer transition-opacity"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Column
            </button>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
            >
              <Download className="h-3.5 w-3.5 text-accent" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => setMassarModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-accent/60 px-3.5 py-2 text-xs font-semibold text-accent hover:bg-accent hover:text-bg-main cursor-pointer transition-colors"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Export for Massar
            </button>
          </div>
        )}
      </section>

      {subTab === "extra" && selectedClassId ? (
        <ExtraRubricView
          classId={selectedClassId}
          semester={semester}
          refreshToken={extraRefreshToken}
          onSelectStudent={(sid) => setProfileStudentId(sid)}
          onSynced={() => void loadGradebook(selectedClassId, semester)}
        />
      ) : (
        <>

      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">{error}</div>
      )}
      {notice && (
        <div className="wcag-pass-badge rounded-xl px-4 py-2 text-xs font-semibold">
          {notice}
        </div>
      )}

      {/* Keyboard-Navigable Spreadsheet Table */}
      <section className="rounded-2xl bg-bg-surface border border-border overflow-hidden">
        <div className="overflow-auto max-h-[65vh]">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-bg-surface border-b-2 border-border">
              <tr>
                <th className="sticky left-0 z-20 bg-bg-surface border-r border-border px-2 py-3 text-center font-bold text-text-muted w-12 min-w-[48px]">
                  #
                </th>
                <th className="sticky left-[48px] z-20 bg-bg-surface border-r border-border px-4 py-3 text-left font-bold text-text-main min-w-[200px]">
                  Student Name
                </th>
                {(data?.columns ?? []).map((col, colIdx) => (
                  <th
                    key={col.id}
                    className="border-r border-border px-3 py-2.5 text-center min-w-[148px] align-top"
                  >
                    <div className="font-bold text-text-main text-xs truncate" title={col.name}>
                      {col.name}
                    </div>
                    {col.system_role === "extra" && (
                      <div className="mt-0.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-bg-elevated border border-accent/60 px-2 py-0.5 text-[9px] font-bold text-accent">
                          Linked
                        </span>
                      </div>
                    )}
                    <div className="text-[10px] font-mono text-text-muted mt-0.5">
                      {Number.isInteger(col.weight)
                        ? `${col.weight}%`
                        : `${col.weight.toFixed(2).replace(/\.?0+$/, "")}%`}{" "}
                      · /{col.max_score}
                    </div>
                    <div className="flex items-center justify-center gap-1 mt-1.5">
                      <button
                        type="button"
                        disabled={colIdx === 0}
                        onClick={() => void handleMoveColumn(colIdx, -1)}
                        title="Move left"
                        className="rounded p-1 bg-bg-main border border-border text-text-muted hover:text-text-main disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowLeft className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditColumn(col)}
                        title="Edit column"
                        className="rounded p-1 bg-bg-main border border-border text-text-muted hover:text-accent cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingColumn(col)}
                        title="Delete column"
                        className="rounded p-1 bg-bg-main border border-border text-text-muted hover:text-[#ef4444] cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={colIdx === (data?.columns.length ?? 1) - 1}
                        onClick={() => void handleMoveColumn(colIdx, 1)}
                        title="Move right"
                        className="rounded p-1 bg-bg-main border border-border text-text-muted hover:text-text-main disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    </div>
                  </th>
                ))}
                <th className="px-4 py-3 text-center font-extrabold text-accent min-w-[120px]">
                  Weighted Avg
                  <div className="text-[10px] font-mono text-text-muted font-normal mt-0.5">
                    normalized /20
                  </div>
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-border">
              {(data?.students.length ?? 0) === 0 ? (
                <tr>
                  <td
                    colSpan={(data?.columns.length ?? 0) + 3}
                    className="px-4 py-10 text-center text-text-muted"
                  >
                    No students in this class yet. Import a roster in Classes &amp; Rosters.
                  </td>
                </tr>
              ) : (
                (data?.students ?? []).map((student, rowIdx) => {
                  const avg = studentAverages.get(student.id) ?? null;
                  return (
                    <tr key={student.id} className="hover:bg-bg-elevated/60 transition-colors">
                      <td className="sticky left-0 z-10 bg-bg-surface border-r border-border px-2 py-2 text-center font-mono tabular-nums text-[11px] font-bold text-text-muted w-12 min-w-[48px]">
                        {student.roster_order || rowIdx + 1}
                      </td>
                      <td className="sticky left-[48px] z-10 bg-bg-surface border-r border-border px-4 py-2 font-semibold text-text-main">
                        <button
                          type="button"
                          onClick={() => setProfileStudentId(student.id)}
                          className="text-left hover:text-accent cursor-pointer transition-colors"
                        >
                          {student.full_name}
                        </button>
                      </td>

                      {(data?.columns ?? []).map((col, colIdx) => {
                        const key = cellKey(student.id, col.id);
                        const errMsg = cellErrors[key];
                        return (
                          <td
                            key={col.id}
                            className="border-r border-border p-1.5 text-center"
                          >
                            <input
                              ref={(el) => {
                                const rk = `${rowIdx}:${colIdx}`;
                                if (el) inputRefs.current.set(rk, el);
                                else inputRefs.current.delete(rk);
                              }}
                              type="text"
                              inputMode="decimal"
                              value={drafts[key] ?? ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDrafts((prev) => ({ ...prev, [key]: val }));
                                if (cellErrors[key]) {
                                  setCellErrors((prev) => {
                                    const next = { ...prev };
                                    delete next[key];
                                    return next;
                                  });
                                }
                              }}
                              onBlur={() => void commitCell(student.id, col)}
                              onKeyDown={(e) =>
                                handleCellKeyDown(e, rowIdx, colIdx, student.id, col)
                              }
                              placeholder="—"
                              className={`w-full rounded-lg bg-bg-elevated border px-2 py-1.5 text-center font-mono tabular-nums text-xs text-text-main placeholder:text-text-muted/60 focus:outline-none focus:ring-2 ${
                                errMsg
                                  ? "border-[#ef4444] focus:ring-[#ef4444]"
                                  : "border-border focus:ring-accent"
                              }`}
                            />
                            {errMsg && (
                              <div className="text-[9px] font-bold text-[#ef4444] mt-0.5">
                                {errMsg}
                              </div>
                            )}
                          </td>
                        );
                      })}

                      <td className="px-4 py-2 text-center font-mono tabular-nums font-bold text-sm text-accent">
                        {avg !== null ? avg.toFixed(2) : "—"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>

            {/* Sticky Class Average Footer */}
            {(data?.students.length ?? 0) > 0 && (
              <tfoot className="sticky bottom-0 z-10 bg-bg-elevated border-t border-accent font-bold">
                <tr>
                  <td className="sticky left-0 z-20 bg-bg-elevated border-r border-border px-2 py-3 w-12 min-w-[48px]" />
                  <td className="sticky left-[48px] z-20 bg-bg-elevated border-r border-border px-4 py-3 text-text-main">
                    Class Average
                  </td>
                  {(data?.columns ?? []).map((col, ci) => {
                    const avg = columnAverages[ci];
                    return (
                      <td
                        key={`avg-${col.id}`}
                        className="border-r border-border px-3 py-3 text-center font-mono tabular-nums text-text-main"
                      >
                        {avg !== null ? avg.toFixed(2) : "—"}
                      </td>
                    );
                  })}
                  <td className="px-4 py-3 text-center font-mono tabular-nums text-sm text-accent">
                    {overallClassAverage !== null
                      ? overallClassAverage.toFixed(2)
                      : "—"}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <p className="text-[11px] text-text-muted">
        Keyboard shortcuts: <kbd className="font-mono">Enter</kbd> / <kbd className="font-mono">↓</kbd>{" "}
        save &amp; move down · <kbd className="font-mono">Tab</kbd> move right · Arrow keys navigate.
        Clear a cell to remove a grade. Click any student name to view their profile.
      </p>
        </>
      )}

      <StudentProfileDrawer
        studentId={profileStudentId}
        initialSemester={semester}
        onClose={() => setProfileStudentId(null)}
        onDataChanged={() => {
          void loadGradebook(selectedClassId, semester);
          setExtraRefreshToken((t) => t + 1);
        }}
      />

      {massarModalOpen && selectedClassId && data && (
        <MassarExportModal
          classId={selectedClassId}
          className={data.class_name}
          semester={semester}
          onClose={() => setMassarModalOpen(false)}
          onExported={(summary) => {
            flashNotice(
              `Massar export saved (${summary.written_cells} written · ${summary.kept_template_cells} kept · ${summary.skipped_unmatched} unmatched).`
            );
            void loadGradebook(selectedClassId, semester);
          }}
        />
      )}

      {/* Add / Edit Column Modal */}
      {columnModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
        >
          <div className="w-full max-w-md rounded-2xl bg-bg-surface border border-border shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h3 className="text-base font-bold text-text-main">
                {editingColumn ? "Edit Grade Column" : "Add Grade Column"}
              </h3>
              <button
                type="button"
                onClick={() => setColumnModalOpen(false)}
                className="rounded-lg p-1 text-text-muted hover:text-text-main cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveColumn} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-text-muted mb-1">
                  Column Name
                </label>
                <input
                  type="text"
                  value={colName}
                  onChange={(e) => setColName(e.target.value)}
                  placeholder="e.g., Oral Test, Writing Draft"
                  autoFocus
                  className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-text-muted mb-1">
                    Weight (%)
                  </label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    max="100"
                    value={colWeight}
                    onChange={(e) => setColWeight(e.target.value)}
                    className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm font-mono tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-text-muted mb-1">
                    Max Score
                  </label>
                  <input
                    type="number"
                    step="1"
                    min="1"
                    value={colMaxScore}
                    onChange={(e) => setColMaxScore(e.target.value)}
                    className="w-full rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm font-mono tabular-nums text-text-main focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setColumnModalOpen(false)}
                  className="rounded-xl bg-bg-elevated border border-border px-4 py-2 text-xs font-semibold text-text-main cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={colSaving}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main cursor-pointer disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {colSaving ? "Saving..." : "Save Column"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Column Confirmation Modal */}
      {deletingColumn && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-bg-surface border border-border shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-[#ef4444] shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-text-main">
                  Delete "{deletingColumn.name}"?
                </h3>
                <p className="text-xs text-text-muted mt-1">
                  This permanently deletes the column and all saved student scores inside
                  it.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingColumn(null)}
                className="rounded-xl bg-bg-main border border-border px-3.5 py-1.5 text-xs font-semibold text-text-main cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteColumn()}
                className="rounded-xl bg-[#ef4444] px-3.5 py-1.5 text-xs font-bold text-[#fef2f2] cursor-pointer"
              >
                Delete Column
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
