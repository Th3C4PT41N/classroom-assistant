import { useCallback, useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  Download,
  Loader2,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
  exportExtraMatrixCsv,
  getClassExtraMatrix,
  isTauriRuntime,
  linkExtraGradeColumn,
  syncExtraToGradebook,
  upsertStudentExtraScores,
} from "../../lib/tauri";
import type {
  ClassExtraMatrixResponse,
  ExtraMatrixRow,
  ExtraSyncStatus,
} from "../../types/models";
import { ExtraRulesPopover } from "./ExtraRulesPopover";

type FieldKey = "behavior" | "homework" | "participation" | "notebook";
const FIELD_ORDER: FieldKey[] = ["behavior", "homework", "participation", "notebook"];

interface ExtraRubricViewProps {
  classId: string;
  semester: 1 | 2;
  onSelectStudent: (studentId: string) => void;
  onSynced?: () => void;
  refreshToken: number;
}

function fieldKey(studentId: string, field: FieldKey): string {
  return `${studentId}::${field}`;
}

function syncBadge(status: ExtraSyncStatus): { label: string; cls: string } {
  switch (status) {
    case "synced":
      return { label: "Synced", cls: "wcag-pass-badge" };
    case "out_of_sync":
      return { label: "Pending", cls: "wcag-warning-banner" };
    case "draft":
      return {
        label: "Draft",
        cls: "bg-bg-elevated border border-border text-text-muted",
      };
    default:
      return {
        label: "Unlinked",
        cls: "bg-bg-elevated border border-border text-text-muted",
      };
  }
}

export function ExtraRubricView({
  classId,
  semester,
  onSelectStudent,
  onSynced,
  refreshToken,
}: ExtraRubricViewProps) {
  const [matrix, setMatrix] = useState<ClassExtraMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [cellErrors, setCellErrors] = useState<Record<string, string>>({});
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map());

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev));
    }, 4500);
  };

  const populateDrafts = (rows: ExtraMatrixRow[]) => {
    const next: Record<string, string> = {};
    for (const r of rows) {
      next[fieldKey(r.student_id, "behavior")] =
        r.behavior_override !== null
          ? String(r.behavior_override)
          : String(r.behavior_suggested);
      next[fieldKey(r.student_id, "homework")] =
        r.homework_score !== null ? String(r.homework_score) : "";
      next[fieldKey(r.student_id, "participation")] =
        r.participation_override !== null
          ? String(r.participation_override)
          : String(r.participation_suggested);
      next[fieldKey(r.student_id, "notebook")] =
        r.notebook_score !== null ? String(r.notebook_score) : "";
    }
    setDrafts(next);
    setCellErrors({});
  };

  const loadMatrix = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getClassExtraMatrix(classId, semester);
      setMatrix(res);
      populateDrafts(res.rows);
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [classId, semester]);

  useEffect(() => {
    void loadMatrix();
  }, [loadMatrix, refreshToken]);

  const handleLinkColumn = async (columnId: string) => {
    if (!columnId) return;
    try {
      await linkExtraGradeColumn(classId, semester, columnId);
      await loadMatrix();
      onSynced?.();
      flashNotice("Updated linked Participation / Extra Gradebook column.");
    } catch (err) {
      setError(String(err));
    }
  };

  const handleSyncAll = async () => {
    if (!matrix) return;
    setSyncing(true);
    setError(null);
    try {
      const includeIncomplete = matrix.settings.rules.sync_incomplete;
      const res = await syncExtraToGradebook(classId, semester, includeIncomplete);
      await loadMatrix();
      onSynced?.();
      if (res.skipped_incomplete > 0) {
        flashNotice(
          `Synced ${res.synced_count} student(s). Skipped ${res.skipped_incomplete} incomplete row(s) missing Homework/Notebook.`
        );
      } else {
        flashNotice(`Synced ${res.synced_count} student(s) to Gradebook.`);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleExportCsv = async () => {
    if (!matrix) return;
    if (!isTauriRuntime()) {
      setError("Native Save dialog requires the Tauri desktop app.");
      return;
    }
    const safeName = matrix.class_name.replace(/[^a-zA-Z0-9_-]+/g, "_");
    try {
      const dest = await save({
        defaultPath: `${safeName}_Semester${semester}_Extra_Rubric.csv`,
        filters: [{ name: "CSV Spreadsheet", extensions: ["csv"] }],
      });
      if (!dest) return;
      const count = await exportExtraMatrixCsv(classId, semester, dest);
      flashNotice(`Exported ${count} Extra Rubric row(s) to CSV.`);
    } catch (err) {
      setError(String(err));
    }
  };

  const parseDraft = (key: string): number | null | "ERR" => {
    const raw = (drafts[key] ?? "").trim().replace(",", ".");
    if (raw === "") return null;
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0 || num > 5) {
      setCellErrors((prev) => ({ ...prev, [key]: "0–5" }));
      return "ERR";
    }
    setCellErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    return num;
  };

  const commitRow = async (
    row: ExtraMatrixRow,
    editedField?: FieldKey,
    forceOverride?: {
      behaviorOverride?: number | null;
      participationOverride?: number | null;
    }
  ) => {
    let behOv = row.behavior_override;
    let partOv = row.participation_override;
    let hw = row.homework_score;
    let nb = row.notebook_score;

    if (forceOverride && "behaviorOverride" in forceOverride) {
      behOv = forceOverride.behaviorOverride ?? null;
    } else if (editedField === "behavior") {
      const parsed = parseDraft(fieldKey(row.student_id, "behavior"));
      if (parsed === "ERR") return;
      if (parsed === null) {
        behOv = null;
      } else if (
        row.behavior_override === null &&
        Math.abs(parsed - row.behavior_suggested) < 0.001
      ) {
        return; // Unchanged auto value
      } else {
        behOv = parsed;
      }
    }

    if (forceOverride && "participationOverride" in forceOverride) {
      partOv = forceOverride.participationOverride ?? null;
    } else if (editedField === "participation") {
      const parsed = parseDraft(fieldKey(row.student_id, "participation"));
      if (parsed === "ERR") return;
      if (parsed === null) {
        partOv = null;
      } else if (
        row.participation_override === null &&
        Math.abs(parsed - row.participation_suggested) < 0.001
      ) {
        return; // Unchanged auto value
      } else {
        partOv = parsed;
      }
    }

    if (editedField === "homework") {
      const parsed = parseDraft(fieldKey(row.student_id, "homework"));
      if (parsed === "ERR") return;
      if (parsed === row.homework_score) return;
      hw = parsed;
    }

    if (editedField === "notebook") {
      const parsed = parseDraft(fieldKey(row.student_id, "notebook"));
      if (parsed === "ERR") return;
      if (parsed === row.notebook_score) return;
      nb = parsed;
    }

    try {
      const updated = await upsertStudentExtraScores(
        row.student_id,
        semester,
        behOv,
        partOv,
        hw,
        nb
      );
      setMatrix((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) =>
                r.student_id === updated.student_id ? updated : r
              ),
            }
          : prev
      );
      setDrafts((prev) => ({
        ...prev,
        [fieldKey(updated.student_id, "behavior")]:
          updated.behavior_override !== null
            ? String(updated.behavior_override)
            : String(updated.behavior_suggested),
        [fieldKey(updated.student_id, "homework")]:
          updated.homework_score !== null ? String(updated.homework_score) : "",
        [fieldKey(updated.student_id, "participation")]:
          updated.participation_override !== null
            ? String(updated.participation_override)
            : String(updated.participation_suggested),
        [fieldKey(updated.student_id, "notebook")]:
          updated.notebook_score !== null ? String(updated.notebook_score) : "",
      }));
      onSynced?.();
    } catch (err) {
      setError(String(err));
    }
  };

  const focusCell = (rowIdx: number, colIdx: number) => {
    const el = inputRefs.current.get(`${rowIdx}:${colIdx}`);
    if (el) {
      el.focus();
      el.select();
    }
  };

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    colIdx: number,
    row: ExtraMatrixRow,
    field: FieldKey
  ) => {
    const maxRow = (matrix?.rows.length ?? 1) - 1;
    const maxCol = FIELD_ORDER.length - 1;
    if (e.key === "Enter" || e.key === "ArrowDown") {
      e.preventDefault();
      void commitRow(row, field);
      if (rowIdx < maxRow) focusCell(rowIdx + 1, colIdx);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      void commitRow(row, field);
      if (rowIdx > 0) focusCell(rowIdx - 1, colIdx);
    } else if (
      e.key === "ArrowRight" &&
      e.currentTarget.selectionEnd === e.currentTarget.value.length
    ) {
      e.preventDefault();
      void commitRow(row, field);
      if (colIdx < maxCol) focusCell(rowIdx, colIdx + 1);
    } else if (e.key === "ArrowLeft" && e.currentTarget.selectionStart === 0) {
      e.preventDefault();
      void commitRow(row, field);
      if (colIdx > 0) focusCell(rowIdx, colIdx - 1);
    }
  };

  if (loading && !matrix) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-12 flex items-center justify-center gap-3 text-sm text-text-muted">
        <Loader2 className="h-5 w-5 animate-spin text-accent" />
        Loading Participation / Extra rubric...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Rubric Toolbar */}
      <section className="rounded-2xl bg-bg-surface border border-border px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="font-semibold text-text-muted">Linked column:</span>
          <select
            value={matrix?.linked_column?.id ?? ""}
            onChange={(e) => void handleLinkColumn(e.target.value)}
            aria-label="Linked Gradebook column"
            className="rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer"
          >
            {!matrix?.linked_column && <option value="">Not linked…</option>}
            {(matrix?.columns ?? []).map((col) => (
              <option key={col.id} value={col.id}>
                {col.name} (/{col.max_score})
              </option>
            ))}
          </select>
          {matrix && (
            <span className="text-[11px] font-mono tabular-nums text-text-muted">
              Target: {matrix.settings.rules.participation_target} (+1) · Round:{" "}
              {matrix.settings.rules.rounding}
              {matrix.settings.rules.auto_sync ? " · Auto-sync ON" : " · Auto-sync OFF"}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRulesOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-accent" />
            Rules &amp; Dates
          </button>
          <button
            type="button"
            disabled={syncing || !matrix?.linked_column}
            onClick={() => void handleSyncAll()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-1.5 text-xs font-bold text-bg-main hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
            Sync All to Gradebook
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main hover:border-accent cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-accent" />
            Export CSV
          </button>
        </div>
      </section>

      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">
          {error}
        </div>
      )}
      {notice && (
        <div className="wcag-pass-badge rounded-xl px-4 py-2 text-xs font-semibold">
          {notice}
        </div>
      )}

      {/* Keyboard-Navigable Rubric Matrix */}
      <section className="rounded-2xl bg-bg-surface border border-border overflow-hidden">
        <div className="overflow-auto max-h-[65vh]">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-bg-surface border-b-2 border-border">
              <tr>
                <th className="sticky left-0 z-20 bg-bg-surface border-r border-border px-2 py-3 text-center font-bold text-text-muted w-12 min-w-[48px]">
                  #
                </th>
                <th className="sticky left-[48px] z-20 bg-bg-surface border-r border-border px-4 py-3 text-left font-bold text-text-main min-w-[190px]">
                  Student Name
                </th>
                <th className="border-r border-border px-3 py-3 text-left font-bold text-text-muted min-w-[205px]">
                  Live Session Stats
                </th>
                <th className="border-r border-border px-2.5 py-2.5 text-center font-bold text-text-main min-w-[125px]">
                  Behavior / Abs
                  <div className="text-[10px] font-mono text-text-muted font-normal">/5</div>
                </th>
                <th className="border-r border-border px-2.5 py-2.5 text-center font-bold text-text-main min-w-[110px]">
                  Homework
                  <div className="text-[10px] font-mono text-text-muted font-normal">/5</div>
                </th>
                <th className="border-r border-border px-2.5 py-2.5 text-center font-bold text-text-main min-w-[125px]">
                  Participation
                  <div className="text-[10px] font-mono text-text-muted font-normal">/5</div>
                </th>
                <th className="border-r border-border px-2.5 py-2.5 text-center font-bold text-text-main min-w-[110px]">
                  Notebook
                  <div className="text-[10px] font-mono text-text-muted font-normal">/5</div>
                </th>
                <th className="px-4 py-2.5 text-center font-extrabold text-accent min-w-[130px]">
                  Total
                  <div className="text-[10px] font-mono text-text-muted font-normal">/20 · Status</div>
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-border">
              {(matrix?.rows.length ?? 0) === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-text-muted">
                    No students in this class yet.
                  </td>
                </tr>
              ) : (
                (matrix?.rows ?? []).map((row, rowIdx) => {
                  const badge = syncBadge(row.sync_status);
                  return (
                    <tr
                      key={row.student_id}
                      className="hover:bg-bg-elevated/60 transition-colors"
                    >
                      <td className="sticky left-0 z-10 bg-bg-surface border-r border-border px-2 py-2 text-center font-mono tabular-nums text-[11px] font-bold text-text-muted w-12 min-w-[48px]">
                        {row.roster_order || rowIdx + 1}
                      </td>
                      <td className="sticky left-[48px] z-10 bg-bg-surface border-r border-border px-4 py-2">
                        <button
                          type="button"
                          onClick={() => onSelectStudent(row.student_id)}
                          className="font-semibold text-text-main hover:text-accent text-left cursor-pointer transition-colors"
                        >
                          {row.full_name}
                        </button>
                      </td>
                      <td className="border-r border-border px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums text-[10px] font-bold">
                          <span className="rounded bg-bg-elevated border border-border px-1.5 py-0.5 text-text-muted">
                            Abs <span className="text-[#ef4444]">{row.stats.absent_count}</span>
                          </span>
                          <span className="rounded bg-bg-elevated border border-border px-1.5 py-0.5 text-text-muted">
                            Late <span className="text-[#f59e0b]">{row.stats.late_count}</span>
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-text-main">
                            <span className="status-marker-good h-2 w-2 rounded-full" />
                            {row.stats.green_count}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-text-main">
                            <span className="status-marker-noisy h-2 w-2 rounded-full" />
                            {row.stats.yellow_count}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-text-main">
                            <span className="status-marker-misbehavior h-2 w-2 rounded-full" />
                            {row.stats.red_count}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-text-main">
                            <span className="status-marker-disinterest h-2 w-2 rounded-full" />
                            {row.stats.black_count}
                          </span>
                          <span className="rounded bg-bg-elevated border border-accent/50 px-1.5 py-0.5 text-accent">
                            +{row.stats.total_participation}
                          </span>
                        </div>
                      </td>

                      {FIELD_ORDER.map((field, colIdx) => {
                        const k = fieldKey(row.student_id, field);
                        const errMsg = cellErrors[k];
                        const isBehavior = field === "behavior";
                        const isPart = field === "participation";
                        const isManual =
                          (isBehavior && row.behavior_override !== null) ||
                          (isPart && row.participation_override !== null);
                        const isAuto = (isBehavior || isPart) && !isManual;

                        return (
                          <td
                            key={field}
                            className="border-r border-border p-1.5 text-center align-middle"
                          >
                            <div className="flex items-center gap-1 justify-center">
                              <input
                                ref={(el) => {
                                  const rk = `${rowIdx}:${colIdx}`;
                                  if (el) inputRefs.current.set(rk, el);
                                  else inputRefs.current.delete(rk);
                                }}
                                type="text"
                                inputMode="decimal"
                                value={drafts[k] ?? ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDrafts((prev) => ({ ...prev, [k]: val }));
                                  if (cellErrors[k]) {
                                    setCellErrors((prev) => {
                                      const next = { ...prev };
                                      delete next[k];
                                      return next;
                                    });
                                  }
                                }}
                                onBlur={() => void commitRow(row, field)}
                                onKeyDown={(e) =>
                                  handleKeyDown(e, rowIdx, colIdx, row, field)
                                }
                                placeholder="—"
                                className={`w-16 rounded-lg bg-bg-elevated border px-1.5 py-1 text-center font-mono tabular-nums text-xs text-text-main placeholder:text-text-muted/60 focus:outline-none focus:ring-2 ${
                                  errMsg
                                    ? "border-[#ef4444] focus:ring-[#ef4444]"
                                    : "border-border focus:ring-accent"
                                }`}
                              />
                              {isAuto && (
                                <span className="text-[8px] font-bold text-text-muted tracking-wider">
                                  AUTO
                                </span>
                              )}
                              {isManual && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void commitRow(
                                      row,
                                      field,
                                      isBehavior
                                        ? { behaviorOverride: null }
                                        : { participationOverride: null }
                                    )
                                  }
                                  title="Reset to auto-calculated value"
                                  className="inline-flex items-center gap-0.5 rounded bg-bg-elevated border border-accent/50 px-1 py-0.5 text-[8px] font-bold text-accent hover:bg-accent hover:text-bg-main cursor-pointer"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" />
                                </button>
                              )}
                            </div>
                            {errMsg && (
                              <div className="text-[9px] font-bold text-[#ef4444] mt-0.5">
                                {errMsg}
                              </div>
                            )}
                          </td>
                        );
                      })}

                      <td className="px-3 py-2 text-center">
                        <div className="flex items-center justify-center gap-2">
                          <span className="font-mono tabular-nums font-bold text-sm text-accent">
                            {row.total_20.toFixed(2)}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <p className="text-[11px] text-text-muted">
        Scores must be between <span className="font-mono">0</span> and{" "}
        <span className="font-mono">5</span> (decimals like <span className="font-mono">3.5</span>{" "}
        or <span className="font-mono">4.25</span> allowed). Click any student name to open their full
        profile and session timeline.
      </p>

      {rulesOpen && matrix && (
        <ExtraRulesPopover
          settings={matrix.settings}
          onClose={() => setRulesOpen(false)}
          onSaved={() => {
            void loadMatrix();
            onSynced?.();
            flashNotice("Saved rubric rules & semester dates.");
          }}
        />
      )}
    </div>
  );
}
