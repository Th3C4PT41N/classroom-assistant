import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { FileSpreadsheet, Trash2, Upload, Users, X } from "lucide-react";
import { parseRosterText } from "../../lib/rosterParser";
import { bulkAddStudents, isTauriRuntime } from "../../lib/tauri";
import type { StudentRecord } from "../../types/models";

interface BulkRosterModalProps {
  classId: string;
  className: string;
  onClose: () => void;
  onImported: (added: StudentRecord[]) => void;
}

export function BulkRosterModal({
  classId,
  className,
  onClose,
  onImported,
}: BulkRosterModalProps) {
  const [rawText, setRawText] = useState("");
  const [isCsvMode, setIsCsvMode] = useState(false);
  const [removedIndices, setRemovedIndices] = useState<Set<number>>(new Set());
  const [importedFileName, setImportedFileName] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsedNames = useMemo(
    () => parseRosterText(rawText, isCsvMode),
    [rawText, isCsvMode]
  );

  const visibleNames = useMemo(
    () => parsedNames.filter((_, idx) => !removedIndices.has(idx)),
    [parsedNames, removedIndices]
  );

  const handleTextChange = (value: string) => {
    setRawText(value);
    setIsCsvMode(false);
    setRemovedIndices(new Set());
    setImportedFileName(null);
  };

  const handlePickCsv = async () => {
    setError(null);
    if (!isTauriRuntime()) {
      setError("Native file dialog requires the Tauri desktop app.");
      return;
    }

    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Roster Files (CSV / TXT)", extensions: ["csv", "txt"] }],
      });

      if (!selected || typeof selected !== "string") return;

      const content = await readTextFile(selected);
      const fileName = selected.split(/[\\/]/).pop() ?? selected;
      setRawText(content);
      setIsCsvMode(fileName.toLowerCase().endsWith(".csv"));
      setRemovedIndices(new Set());
      setImportedFileName(fileName);
    } catch (err) {
      setError(`Failed to read file: ${String(err)}`);
    }
  };

  const handleRemovePreview = (originalIdx: number) => {
    setRemovedIndices((prev) => {
      const next = new Set(prev);
      next.add(originalIdx);
      return next;
    });
  };

  const handleConfirmImport = async () => {
    if (visibleNames.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const added = await bulkAddStudents(classId, visibleNames);
      onImported(added);
    } catch (err) {
      setError(String(err));
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "rgba(0, 0, 0, 0.6)" }}
    >
      <div className="w-full max-w-3xl rounded-2xl bg-bg-surface border border-border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div>
            <h3 className="text-base font-bold text-text-main">
              Bulk Roster Import — {className}
            </h3>
            <p className="text-xs text-text-muted">
              Paste one student per line or import a .csv file. Numbering and bullets are
              stripped automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-text-muted hover:text-text-main hover:bg-bg-main cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {error && (
            <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs">
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => void handlePickCsv()}
              className="inline-flex items-center gap-2 rounded-xl bg-bg-main border border-border px-4 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
            >
              <FileSpreadsheet className="h-4 w-4 text-accent" />
              Import CSV File
            </button>

            <div className="flex items-center gap-2">
              {importedFileName && (
                <span className="rounded-lg bg-bg-main border border-border px-2.5 py-1 font-mono text-[11px] text-text-muted">
                  {importedFileName}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 rounded-full bg-bg-main border border-accent px-3 py-1 text-xs font-bold text-accent">
                <Users className="h-3.5 w-3.5" />
                {visibleNames.length} student{visibleNames.length === 1 ? "" : "s"} detected
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Raw Input */}
            <div className="flex flex-col">
              <label className="text-xs font-semibold text-text-muted mb-1.5">
                Raw Text / CSV Content
              </label>
              <textarea
                value={rawText}
                onChange={(e) => handleTextChange(e.target.value)}
                rows={12}
                placeholder={"1. Amina El Idrissi\n02 - Youssef Benali\n3) Salma Tazi\n• Omar Khayyam"}
                className="flex-1 rounded-xl bg-bg-elevated border border-border p-3 font-mono text-xs text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent resize-none"
              />
            </div>

            {/* Cleaned Live Preview */}
            <div className="flex flex-col">
              <label className="text-xs font-semibold text-text-muted mb-1.5">
                Cleaned Preview
              </label>
              <div className="flex-1 min-h-[240px] max-h-[280px] overflow-y-auto rounded-xl bg-bg-elevated border border-border divide-y divide-border">
                {visibleNames.length === 0 ? (
                  <div className="h-full min-h-[220px] flex items-center justify-center p-4 text-center text-xs text-text-muted">
                    Paste names or import a CSV file to preview cleaned student names.
                  </div>
                ) : (
                  parsedNames.map((name, originalIdx) => {
                    if (removedIndices.has(originalIdx)) return null;
                    return (
                      <div
                        key={`${originalIdx}-${name}`}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-6 text-right font-mono text-[10px] text-text-muted shrink-0">
                            {parsedNames
                              .slice(0, originalIdx + 1)
                              .filter((_, i) => !removedIndices.has(i)).length}
                          </span>
                          <span className="text-text-main truncate font-medium">
                            {name}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemovePreview(originalIdx)}
                          aria-label={`Remove ${name}`}
                          className="text-text-muted hover:text-[#ef4444] p-0.5 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-bg-main border border-border px-4 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={visibleNames.length === 0 || submitting}
            onClick={() => void handleConfirmImport()}
            className="inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main disabled:opacity-45 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" />
            {submitting
              ? "Importing..."
              : `Import ${visibleNames.length} Student${visibleNames.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
