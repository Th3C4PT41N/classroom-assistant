import { useCallback, useEffect, useMemo, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowRight,
  Download,
  FileSpreadsheet,
  Loader2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  deleteMassarTemplate,
  exportMassarXlsx,
  getMassarTemplateInfo,
  importMassarTemplate,
  isTauriRuntime,
  saveMassarColumnMappings,
} from "../../lib/tauri";
import type {
  MassarColumnMapping,
  MassarCombineMode,
  MassarDetectedColumn,
  MassarExportSummary,
  MassarMatchType,
  MassarRowOverride,
  MassarTemplatePreview,
} from "../../types/models";

interface MassarExportModalProps {
  classId: string;
  className: string;
  semester: 1 | 2;
  onClose: () => void;
  onExported: (summary: MassarExportSummary) => void;
}

function matchBadge(type: MassarMatchType): { label: string; cls: string } {
  switch (type) {
    case "exact_code":
      return { label: "Exact Code", cls: "wcag-pass-badge" };
    case "exact_name":
      return { label: "Name", cls: "wcag-pass-badge" };
    case "manual":
      return {
        label: "Manual",
        cls: "bg-bg-elevated border border-accent/60 text-accent",
      };
    case "by_order":
      return { label: "By #Order — verify", cls: "wcag-warning-banner" };
    default:
      return {
        label: "Unmatched",
        cls: "bg-bg-elevated border border-border text-text-muted",
      };
  }
}

export function MassarExportModal({
  classId,
  className,
  semester,
  onClose,
  onExported,
}: MassarExportModalProps) {
  const [preview, setPreview] = useState<MassarTemplatePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [mappings, setMappings] = useState<MassarColumnMapping[]>([]);
  const [multiExpanded, setMultiExpanded] = useState<Record<string, boolean>>({});
  const [rowOverrides, setRowOverrides] = useState<Record<number, string | null>>({});
  const [persistLinks, setPersistLinks] = useState(true);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getMassarTemplateInfo(classId, semester);
      setPreview(data);
      if (data) {
        setMappings(data.mappings);
        setMultiExpanded((prev) => {
          const next = { ...prev };
          for (const m of data.mappings) {
            if (
              !(m.massar_marker in next) &&
              (m.massar_marker === "#1#" || m.grade_column_ids.length > 1)
            ) {
              next[m.massar_marker] = true;
            }
          }
          return next;
        });
      } else {
        setMappings([]);
      }
      setError(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [classId, semester]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleImportTemplate = async () => {
    if (!isTauriRuntime()) {
      setError("Native file picker requires the Tauri desktop app.");
      return;
    }
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Massar Excel Template", extensions: ["xlsx"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      setImporting(true);
      setError(null);
      await importMassarTemplate(classId, semester, selected);
      setRowOverrides({});
      await loadInfo();
    } catch (err) {
      setError(String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteTemplate = async () => {
    try {
      await deleteMassarTemplate(classId, semester);
      setPreview(null);
      setMappings([]);
      setRowOverrides({});
    } catch (err) {
      setError(String(err));
    }
  };

  const persistAndRefreshMappings = async (next: MassarColumnMapping[]) => {
    setMappings(next);
    try {
      await saveMassarColumnMappings(classId, semester, next);
      const refreshed = await getMassarTemplateInfo(classId, semester);
      if (refreshed) {
        setPreview(refreshed);
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const updateMapping = (
    marker: string,
    patch: Partial<MassarColumnMapping>
  ) => {
    const next = mappings.map((m) =>
      m.massar_marker === marker ? { ...m, ...patch } : m
    );
    void persistAndRefreshMappings(next);
  };

  const toggleColumnId = (marker: string, columnId: string) => {
    const current = mappings.find((m) => m.massar_marker === marker);
    if (!current) return;
    const exists = current.grade_column_ids.includes(columnId);
    const nextIds = exists
      ? current.grade_column_ids.filter((id) => id !== columnId)
      : [...current.grade_column_ids, columnId];
    const nextMode: MassarCombineMode =
      nextIds.length <= 1
        ? "single"
        : current.combine_mode === "single"
        ? "avg_equal"
        : current.combine_mode;
    updateMapping(marker, { grade_column_ids: nextIds, combine_mode: nextMode });
  };

  const mappedColumns: MassarDetectedColumn[] = useMemo(() => {
    if (!preview) return [];
    const activeSet = new Set(
      mappings
        .filter((m) => m.grade_column_ids.length > 0)
        .map((m) => m.massar_marker)
    );
    return preview.detected_columns.filter((c) => !c.is_remarks && activeSet.has(c.marker));
  }, [preview, mappings]);

  const effectiveRows = useMemo(() => {
    if (!preview) return [];
    return preview.rows.map((r) => {
      if (r.row_number in rowOverrides) {
        const ovId = rowOverrides[r.row_number];
        const st = preview.students.find((s) => s.id === ovId) ?? null;
        return {
          ...r,
          matched_student_id: st ? st.id : null,
          matched_student_name: st ? st.full_name : null,
          match_type: (st ? "manual" : "unmatched") as MassarMatchType,
        };
      }
      return r;
    });
  }, [preview, rowOverrides]);

  const handleExport = async () => {
    if (!preview) return;
    if (!isTauriRuntime()) {
      setError("Native Save dialog requires the Tauri desktop app.");
      return;
    }
    const stem = preview.template.original_filename.replace(/\.xlsx$/i, "");
    try {
      const dest = await save({
        defaultPath: `${stem}_filled.xlsx`,
        filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
      });
      if (!dest) return;
      setExporting(true);
      setError(null);

      // Include every row's final confirmed student match so UI dropdowns match the exported file 100%
      const overrides: MassarRowOverride[] = effectiveRows.map((r) => ({
        row_number: r.row_number,
        student_id: r.matched_student_id,
      }));

      const summary = await exportMassarXlsx(
        classId,
        semester,
        dest,
        overrides,
        mappings,
        persistLinks
      );
      onExported(summary);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.62)" }}
    >
      <div className="w-full max-w-5xl max-h-[90vh] rounded-2xl bg-bg-surface border border-border shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <header className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
          <div className="flex items-center gap-3">
            <span className="h-9 w-9 rounded-xl bg-bg-elevated border border-border flex items-center justify-center text-accent">
              <FileSpreadsheet className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-text-main">
                Export for Massar (.xlsx)
              </h2>
              <p className="text-xs text-text-muted">
                {className} · Semester {semester} — Lossless round-trip XML patching
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Massar export modal"
            className="rounded-xl bg-bg-elevated border border-border p-1.5 text-text-muted hover:text-text-main cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-16 flex items-center justify-center gap-2 text-sm text-text-muted">
              <Loader2 className="h-5 w-5 animate-spin text-accent" />
              Reading Massar template...
            </div>
          ) : (
            <>
              {/* Step 1: Template Card */}
              <section className="rounded-2xl bg-bg-elevated border border-border p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">
                      1 · Official Massar Template
                    </h3>
                    {preview ? (
                      <div className="mt-1 space-y-1">
                        <div className="text-sm font-bold text-text-main">
                          {preview.template.original_filename}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums text-text-muted">
                          {preview.template.sheet_class_label && (
                            <span className="rounded-md bg-bg-surface border border-border px-2 py-0.5 text-text-main">
                              {preview.template.sheet_class_label}
                            </span>
                          )}
                          <span>
                            Template S{preview.template.template_semester ?? "?"}
                          </span>
                          {preview.template.subject_code && (
                            <span>Subject: {preview.template.subject_code}</span>
                          )}
                          <span>{preview.template.student_count} students</span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-text-muted mt-1">
                        Import this class&apos;s official Massar `.xlsx` file. It is stored privately
                        inside your local app data folder and never modified directly.
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => void handleImportTemplate()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-bg-main hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {importing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      {preview ? "Replace Template" : "Upload Template"}
                    </button>
                    {preview && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteTemplate()}
                        className="inline-flex items-center gap-1 rounded-xl bg-bg-surface border border-border px-3 py-2 text-xs font-semibold text-text-muted hover:text-[#ef4444] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {preview && preview.warnings.length > 0 && (
                  <div className="space-y-1.5">
                    {preview.warnings.map((w, i) => (
                      <div
                        key={i}
                        className="wcag-warning-banner rounded-xl px-3 py-2 text-xs flex items-start gap-2"
                      >
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-[#f59e0b]" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {preview && (
                <>
                  {/* Step 2: Dynamic Column Mapping */}
                  <section className="rounded-2xl bg-bg-elevated border border-border p-4 space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">
                      2 · Dynamic Column Mapping (Hidden Row 15 Markers)
                    </h3>

                    <div className="space-y-2.5">
                      {preview.detected_columns.map((det) => {
                        const mapping = mappings.find(
                          (m) => m.massar_marker === det.marker
                        ) ?? {
                          massar_marker: det.marker,
                          grade_column_ids: [],
                          combine_mode: "single" as MassarCombineMode,
                          overwrite_existing: false,
                        };
                        const isMulti = !!multiExpanded[det.marker];
                        const count = mapping.grade_column_ids.length;

                        return (
                          <div
                            key={det.marker}
                            className="rounded-xl bg-bg-surface border border-border p-3 space-y-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="rounded-md bg-bg-elevated border border-border px-2 py-0.5 text-[11px] font-mono font-bold text-accent">
                                  {det.marker}
                                </span>
                                <span
                                  dir="rtl"
                                  className="text-xs font-bold text-text-main"
                                >
                                  {det.label || det.marker}
                                </span>
                                <span className="text-[10px] font-mono text-text-muted">
                                  Col {det.col_letter}
                                  {det.absence_col ? ` (Abs: ${det.absence_col})` : ""}
                                </span>
                                {!det.is_remarks && count >= 2 && (
                                  <span className="rounded-full bg-bg-elevated border border-accent/50 px-2 py-0.5 text-[10px] font-semibold text-accent tabular-nums">
                                    {count} columns → averaged to /20
                                  </span>
                                )}
                              </div>

                              {!det.is_remarks && (
                                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                                  <label className="inline-flex items-center gap-1.5 text-text-muted cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={!mapping.overwrite_existing}
                                      onChange={(e) =>
                                        updateMapping(det.marker, {
                                          overwrite_existing: !e.target.checked,
                                        })
                                      }
                                      className="accent-accent"
                                    />
                                    Keep template if blank
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setMultiExpanded((prev) => ({
                                        ...prev,
                                        [det.marker]: !prev[det.marker],
                                      }))
                                    }
                                    className="text-[10px] font-semibold text-accent hover:underline cursor-pointer"
                                  >
                                    {isMulti ? "Single dropdown" : "Combine multiple"}
                                  </button>
                                </div>
                              )}
                            </div>

                            {det.is_remarks ? (
                              <p className="text-[11px] text-text-muted">
                                Teacher remarks column — unmapped by default.
                              </p>
                            ) : isMulti ? (
                              <div className="space-y-2">
                                <div className="flex flex-wrap gap-2">
                                  {preview.grade_columns.map((gc) => {
                                    const checked = mapping.grade_column_ids.includes(
                                      gc.id
                                    );
                                    return (
                                      <label
                                        key={gc.id}
                                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs cursor-pointer transition-colors ${
                                          checked
                                            ? "bg-bg-elevated border-accent text-text-main font-semibold"
                                            : "bg-bg-elevated border-border text-text-muted hover:text-text-main"
                                        }`}
                                      >
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() =>
                                            toggleColumnId(det.marker, gc.id)
                                          }
                                          className="accent-accent"
                                        />
                                        <span>{gc.name}</span>
                                        <span className="font-mono text-[10px] text-text-muted">
                                          /{gc.max_score}
                                        </span>
                                      </label>
                                    );
                                  })}
                                </div>
                                {count >= 2 && (
                                  <div className="segmented-track">
                                    {(
                                      [
                                        { key: "avg_equal", label: "Equal Avg" },
                                        { key: "avg_weighted", label: "Weighted Avg" },
                                      ] as const
                                    ).map((opt) => (
                                      <button
                                        key={opt.key}
                                        type="button"
                                        onClick={() =>
                                          updateMapping(det.marker, {
                                            combine_mode: opt.key,
                                          })
                                        }
                                        className={`rounded-lg px-2.5 py-1 text-[11px] cursor-pointer ${
                                          mapping.combine_mode === opt.key
                                            ? "segmented-pill-active"
                                            : "text-text-muted hover:text-text-main"
                                        }`}
                                      >
                                        {opt.label}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <select
                                value={mapping.grade_column_ids[0] ?? ""}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateMapping(det.marker, {
                                    grade_column_ids: val ? [val] : [],
                                    combine_mode: "single",
                                  });
                                }}
                                className="rounded-xl bg-bg-elevated border border-border px-3 py-1.5 text-xs font-semibold text-text-main focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer"
                              >
                                <option value="">— Unmapped —</option>
                                {preview.grade_columns.map((gc) => (
                                  <option key={gc.id} value={gc.id}>
                                    {gc.name} ({gc.weight}% · /{gc.max_score})
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {/* Step 3: Row Match & Diff Preview */}
                  <section className="rounded-2xl bg-bg-elevated border border-border overflow-hidden">
                    <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-text-muted">
                        3 · Row Match &amp; Diff Preview ({effectiveRows.length} rows)
                      </h3>
                    </div>
                    <div className="overflow-auto max-h-[36vh]">
                      <table className="w-full border-collapse text-xs">
                        <thead className="sticky top-0 z-10 bg-bg-surface border-b border-border">
                          <tr>
                            <th className="px-2.5 py-2 text-center font-bold text-text-muted w-12">
                              Row
                            </th>
                            <th className="px-2.5 py-2 text-left font-bold text-text-muted">
                              Massar Code
                            </th>
                            <th className="px-2.5 py-2 text-right font-bold text-text-muted">
                              Template Name
                            </th>
                            <th className="px-2.5 py-2 text-left font-bold text-text-main min-w-[180px]">
                              Matched App Student
                            </th>
                            <th className="px-2.5 py-2 text-center font-bold text-text-muted">
                              Match
                            </th>
                            {mappedColumns.map((col) => (
                              <th
                                key={col.marker}
                                className="px-2.5 py-2 text-center font-bold text-accent whitespace-nowrap"
                              >
                                {col.marker}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border bg-bg-surface">
                          {effectiveRows.map((row) => {
                            const badge = matchBadge(row.match_type);
                            return (
                              <tr key={row.row_number} className="hover:bg-bg-elevated/50">
                                <td className="px-2.5 py-2 text-center font-mono tabular-nums text-text-muted">
                                  {row.row_number}
                                </td>
                                <td className="px-2.5 py-2 font-mono tabular-nums font-semibold text-text-main">
                                  {row.massar_code || "—"}
                                </td>
                                <td
                                  dir="rtl"
                                  className="px-2.5 py-2 text-right text-text-main font-medium"
                                >
                                  {row.template_name || "—"}
                                </td>
                                <td className="px-2.5 py-2">
                                  <select
                                    value={row.matched_student_id ?? ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setRowOverrides((prev) => ({
                                        ...prev,
                                        [row.row_number]: val ? val : null,
                                      }));
                                    }}
                                    className="w-full rounded-lg bg-bg-elevated border border-border px-2 py-1 text-xs text-text-main focus:outline-none focus:ring-1 focus:ring-accent cursor-pointer"
                                  >
                                    <option value="">— Unmatched —</option>
                                    {preview.students.map((st) => (
                                      <option key={st.id} value={st.id}>
                                        #{st.roster_order} · {st.full_name}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="px-2.5 py-2 text-center">
                                  <span
                                    className={`inline-block rounded-full px-2 py-0.5 text-[9px] font-bold whitespace-nowrap ${badge.cls}`}
                                  >
                                    {badge.label}
                                  </span>
                                </td>
                                {mappedColumns.map((col) => {
                                  const cell = row.cells.find(
                                    (c) => c.marker === col.marker
                                  );
                                  if (!cell) return <td key={col.marker} className="px-2 py-2 text-center">—</td>;
                                  const isPartial =
                                    cell.used_count > 0 &&
                                    cell.used_count < cell.selected_count;
                                  return (
                                    <td
                                      key={col.marker}
                                      className="px-2.5 py-2 text-center font-mono tabular-nums whitespace-nowrap"
                                    >
                                      <span className="inline-flex items-center gap-1 justify-center">
                                        <span className="text-text-muted">
                                          {cell.template_value ?? "—"}
                                        </span>
                                        <ArrowRight className="h-3 w-3 text-text-muted" />
                                        <span
                                          className={
                                            cell.action === "write"
                                              ? "font-bold text-accent"
                                              : "text-text-muted"
                                          }
                                        >
                                          {cell.exported_value ?? "—"}
                                        </span>
                                        {isPartial && (
                                          <span
                                            title={`Only ${cell.used_count} of ${cell.selected_count} selected columns entered`}
                                            className="wcag-warning-banner rounded px-1 py-0.5 text-[9px] font-bold"
                                          >
                                            {cell.used_count}/{cell.selected_count}
                                          </span>
                                        )}
                                      </span>
                                    </td>
                                  );
                                })}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <footer className="px-6 py-4 border-t border-border bg-bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
          <label className="inline-flex items-center gap-2 text-xs text-text-main cursor-pointer">
            <input
              type="checkbox"
              checked={persistLinks}
              onChange={(e) => setPersistLinks(e.target.checked)}
              className="accent-accent"
            />
            Remember matched Massar codes for future exports
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-bg-elevated border border-border px-4 py-2 text-xs font-semibold text-text-main cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!preview || exporting}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {exporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Export Massar .xlsx
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
