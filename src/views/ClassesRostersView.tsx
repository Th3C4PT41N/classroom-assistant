import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Clock,
  Pencil,
  Plus,
  Trash2,
  Upload,
  User,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { BulkRosterModal } from "../components/classes/BulkRosterModal";
import { ClassFormModal } from "../components/classes/ClassFormModal";
import { StudentProfileDrawer } from "../components/students/StudentProfileDrawer";
import { useGcalSync } from "../context/GcalSyncContext";
import {
  addStudent,
  deleteClass,
  deleteStudent,
  listClasses,
  listStudents,
  listTextbooks,
  renameStudent,
  reorderStudents,
} from "../lib/tauri";
import type { TextbookManifestEntry } from "../types/curriculum";
import {
  formatGradeLabel,
  type ClassRecord,
  type ScheduleSlot,
  type StudentRecord,
} from "../types/models";

function parseScheduleSlots(raw: string): ScheduleSlot[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function ClassesRostersView() {
  const { scheduleAutoSync } = useGcalSync();
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [textbooks, setTextbooks] = useState<TextbookManifestEntry[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [classModalOpen, setClassModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassRecord | null>(null);
  const [confirmDeleteClassId, setConfirmDeleteClassId] = useState<string | null>(null);

  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [newStudentName, setNewStudentName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [profileStudentId, setProfileStudentId] = useState<string | null>(null);

  const textbookMap = useMemo(() => {
    const map = new Map<string, string>();
    textbooks.forEach((tb) => map.set(tb.id, tb.title));
    return map;
  }, [textbooks]);

  const loadData = useCallback(async (preferredClassId?: string | null) => {
    try {
      const [clsList, tbList] = await Promise.all([listClasses(), listTextbooks()]);
      setClasses(clsList);
      setTextbooks(tbList);
      setError(null);
      setSelectedClassId((prev) => {
        const target = preferredClassId ?? prev;
        if (target && clsList.some((c) => c.id === target)) return target;
        return clsList[0]?.id ?? null;
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadStudents = useCallback(async (classId: string | null) => {
    if (!classId) {
      setStudents([]);
      return;
    }
    try {
      const rows = await listStudents(classId);
      setStudents(rows);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void loadStudents(selectedClassId);
    setRenamingId(null);
  }, [selectedClassId, loadStudents]);

  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? null,
    [classes, selectedClassId]
  );

  const handleClassSaved = async (saved: ClassRecord) => {
    setClassModalOpen(false);
    setEditingClass(null);
    await loadData(saved.id);
    scheduleAutoSync();
  };

  const handleDeleteClass = async (classId: string) => {
    try {
      await deleteClass(classId);
      setConfirmDeleteClassId(null);
      await loadData(selectedClassId === classId ? null : selectedClassId);
      scheduleAutoSync();
    } catch (err) {
      setError(String(err));
    }
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClassId || !newStudentName.trim()) return;
    try {
      await addStudent(selectedClassId, newStudentName.trim());
      setNewStudentName("");
      await Promise.all([loadStudents(selectedClassId), loadData(selectedClassId)]);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleStartRename = (student: StudentRecord) => {
    setRenamingId(student.id);
    setRenameDraft(student.full_name);
  };

  const handleSaveRename = async (studentId: string) => {
    if (!renameDraft.trim()) return;
    try {
      await renameStudent(studentId, renameDraft.trim());
      setRenamingId(null);
      await loadStudents(selectedClassId);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDeleteStudent = async (studentId: string) => {
    if (!selectedClassId) return;
    try {
      await deleteStudent(studentId);
      await Promise.all([loadStudents(selectedClassId), loadData(selectedClassId)]);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleBulkImported = async () => {
    setBulkModalOpen(false);
    await Promise.all([loadStudents(selectedClassId), loadData(selectedClassId)]);
  };

  const handleMoveStudent = async (idx: number, direction: -1 | 1) => {
    if (!selectedClassId) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= students.length) return;
    const nextIds = students.map((s) => s.id);
    const [moved] = nextIds.splice(idx, 1);
    nextIds.splice(targetIdx, 0, moved);
    try {
      await reorderStudents(selectedClassId, nextIds);
      await loadStudents(selectedClassId);
    } catch (err) {
      setError(String(err));
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl bg-bg-surface border border-border p-10 text-center text-sm text-text-muted">
        Loading classes and textbooks...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {error && (
        <div className="wcag-warning-banner rounded-xl px-4 py-3 text-xs">{error}</div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Classes List */}
        <section className="lg:col-span-5 rounded-2xl bg-bg-surface border border-border p-5 space-y-4 h-fit">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-text-main">Classes</h3>
              <p className="text-xs text-text-muted">
                {classes.length} class{classes.length === 1 ? "" : "es"} configured
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingClass(null);
                setClassModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-bg-main cursor-pointer hover:opacity-90 transition-opacity"
            >
              <Plus className="h-3.5 w-3.5" />
              New Class
            </button>
          </div>

          {classes.length === 0 ? (
            <div className="rounded-xl bg-bg-main border border-border p-6 text-center text-xs text-text-muted space-y-2">
              <Users className="h-8 w-8 mx-auto text-accent/70" />
              <p className="font-semibold text-text-main">No classes yet</p>
              <p>Create your first class to assign a textbook, schedule, and roster.</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {classes.map((cls) => {
                const active = cls.id === selectedClassId;
                const slots = parseScheduleSlots(cls.schedule_json);
                return (
                  <div
                    key={cls.id}
                    className={`rounded-xl border transition-all ${
                      active
                        ? "bg-bg-elevated border-accent ring-1 ring-accent"
                        : "bg-bg-elevated border-border hover:border-accent/60"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedClassId(cls.id)}
                      className="w-full text-left p-4 cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="font-bold text-sm text-text-main truncate">
                            {cls.name}
                          </h4>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className="rounded-md bg-bg-surface border border-border px-2 py-0.5 text-[11px] font-medium text-text-muted">
                              {formatGradeLabel(cls.grade)}
                            </span>
                            <span className="rounded-md bg-bg-surface border border-border px-2 py-0.5 text-[11px] font-semibold text-accent">
                              {textbookMap.get(cls.textbook_id) ?? cls.textbook_id}
                            </span>
                          </div>
                        </div>
                        <span className="rounded-full bg-bg-surface border border-border px-2.5 py-0.5 text-[11px] font-semibold text-text-main shrink-0">
                          {cls.student_count} students
                        </span>
                      </div>

                      {slots.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-3">
                          {slots.map((s) => (
                            <span
                              key={`${s.day}-${s.start_time}`}
                              className="inline-flex items-center gap-1 rounded bg-bg-surface border border-border px-2 py-0.5 text-[10px] font-mono text-text-muted"
                            >
                              <Clock className="h-2.5 w-2.5 text-accent" />
                              {s.day} {s.start_time}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>

                    <div className="flex items-center justify-end gap-1.5 px-3 py-2 border-t border-border">
                      {confirmDeleteClassId === cls.id ? (
                        <>
                          <span className="text-[11px] text-text-muted mr-auto">
                            Delete class & roster?
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteClass(cls.id)}
                            className="rounded-lg bg-[#ef4444] px-2.5 py-1 text-[11px] font-bold text-[#fef2f2] cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteClassId(null)}
                            className="rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-[11px] text-text-main cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingClass(cls);
                              setClassModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-[11px] font-medium text-text-main hover:border-accent cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteClassId(cls.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-bg-surface border border-border px-2.5 py-1 text-[11px] font-medium text-text-muted hover:text-[#ef4444] cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: Student Roster Panel */}
        <section className="lg:col-span-7 rounded-2xl bg-bg-surface border border-border p-5 space-y-4">
          {!selectedClass ? (
            <div className="min-h-[300px] flex flex-col items-center justify-center text-center text-text-muted">
              <Users className="h-10 w-10 mb-3 text-accent/70" />
              <p className="font-semibold text-text-main">Select a class</p>
              <p className="text-xs mt-1">
                Choose a class on the left to view, add, rename, or bulk-import students.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                <div>
                  <h3 className="text-base font-bold text-text-main">
                    {selectedClass.name} — Roster
                  </h3>
                  <p className="text-xs text-text-muted">
                    {students.length} student{students.length === 1 ? "" : "s"} enrolled
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-xs font-semibold text-text-main hover:border-accent cursor-pointer transition-colors"
                >
                  <Upload className="h-3.5 w-3.5 text-accent" />
                  Bulk Import
                </button>
              </div>

              {/* Add single student */}
              <form onSubmit={handleAddStudent} className="flex items-center gap-2.5">
                <input
                  type="text"
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  placeholder="Add student full name..."
                  className="flex-1 rounded-xl bg-bg-elevated border border-border px-3.5 py-2 text-sm text-text-main placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
                />
                <button
                  type="submit"
                  disabled={!newStudentName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-bold text-bg-main disabled:opacity-45 cursor-pointer"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Add
                </button>
              </form>

              {/* Student List */}
              <div className="rounded-xl bg-bg-elevated border border-border divide-y divide-border max-h-[480px] overflow-y-auto">
                {students.length === 0 ? (
                  <div className="p-8 text-center text-xs text-text-muted">
                    No students yet. Add one above or click{" "}
                    <span className="font-semibold text-text-main">Bulk Import</span> to
                    paste a list or load a CSV file.
                  </div>
                ) : (
                  students.map((student, idx) => {
                    const isEditing = renamingId === student.id;
                    return (
                      <div
                        key={student.id}
                        className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-bg-surface/60 transition-colors"
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          <span className="w-7 text-right font-mono tabular-nums text-[11px] font-bold text-text-muted shrink-0">
                            {student.roster_order || idx + 1}
                          </span>
                          {isEditing ? (
                            <input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  void handleSaveRename(student.id);
                                } else if (e.key === "Escape") {
                                  setRenamingId(null);
                                }
                              }}
                              autoFocus
                              className="flex-1 rounded-lg bg-bg-surface border border-accent px-2.5 py-1 text-sm text-text-main focus:outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => setProfileStudentId(student.id)}
                              className="text-sm font-medium text-text-main hover:text-accent truncate text-left cursor-pointer transition-colors"
                            >
                              {student.full_name}
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleSaveRename(student.id)}
                                aria-label="Save name"
                                className="rounded-lg bg-accent p-1.5 text-bg-main cursor-pointer"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingId(null)}
                                aria-label="Cancel rename"
                                className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => setProfileStudentId(student.id)}
                                aria-label={`View profile for ${student.full_name}`}
                                title="View Student Profile"
                                className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-accent hover:border-accent cursor-pointer"
                              >
                                <User className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => void handleMoveStudent(idx, -1)}
                                aria-label={`Move ${student.full_name} up`}
                                title="Move up"
                                className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-text-main hover:border-accent cursor-pointer disabled:opacity-30"
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === students.length - 1}
                                onClick={() => void handleMoveStudent(idx, 1)}
                                aria-label={`Move ${student.full_name} down`}
                                title="Move down"
                                className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-text-main hover:border-accent cursor-pointer disabled:opacity-30"
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartRename(student)}
                                aria-label={`Rename ${student.full_name}`}
                                className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-text-main hover:border-accent cursor-pointer"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteStudent(student.id)}
                                aria-label={`Delete ${student.full_name}`}
                                className="rounded-lg bg-bg-surface border border-border p-1.5 text-text-muted hover:text-[#ef4444] cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {classModalOpen && (
        <ClassFormModal
          textbooks={textbooks}
          editingClass={editingClass}
          onClose={() => {
            setClassModalOpen(false);
            setEditingClass(null);
          }}
          onSaved={(saved) => void handleClassSaved(saved)}
        />
      )}

      {bulkModalOpen && selectedClass && (
        <BulkRosterModal
          classId={selectedClass.id}
          className={selectedClass.name}
          onClose={() => setBulkModalOpen(false)}
          onImported={() => void handleBulkImported()}
        />
      )}

      <StudentProfileDrawer
        studentId={profileStudentId}
        onClose={() => setProfileStudentId(null)}
        onDataChanged={() => void loadStudents(selectedClassId)}
      />
    </div>
  );
}
