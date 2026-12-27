import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  File,
  FileAudio,
  FileCode,
  FileText,
  Folder,
} from "lucide-react";
import { useToast } from "../../context/ToastContext";
import { listLessonResources, openLocalResource } from "../../lib/tauri";
import type { LessonResourceRecord, ResourceType } from "../../types/models";

export function ResourceTypeIcon({
  type,
  className = "h-3.5 w-3.5",
}: {
  type: ResourceType;
  className?: string;
}) {
  switch (type) {
    case "html":
      return <FileCode className={className} />;
    case "pdf":
    case "doc":
      return <FileText className={className} />;
    case "audio":
      return <FileAudio className={className} />;
    case "folder":
      return <Folder className={className} />;
    default:
      return <File className={className} />;
  }
}

interface LessonResourceChipsProps {
  textbookId: string;
  lessonId: string;
  compact?: boolean;
}

export function LessonResourceChips({
  textbookId,
  lessonId,
  compact = false,
}: LessonResourceChipsProps) {
  const { showToast } = useToast();
  const [resources, setResources] = useState<LessonResourceRecord[]>([]);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listLessonResources(textbookId, lessonId)
      .then((list) => {
        if (!cancelled) {
          setResources(list);
          setOpenError(null);
        }
      })
      .catch(() => {
        if (!cancelled) setResources([]);
      });
    return () => {
      cancelled = true;
    };
  }, [textbookId, lessonId]);

  if (resources.length === 0) return null;

  const handleOpen = async (res: LessonResourceRecord) => {
    setOpenError(null);
    try {
      await openLocalResource(res.file_path);
    } catch (err) {
      const msg = String(err);
      setOpenError(msg);
      showToast(msg, "warning", "Resource Unavailable");
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {resources.map((res) => (
          <button
            key={res.id}
            type="button"
            onClick={() => void handleOpen(res)}
            title={
              res.exists
                ? `Open: ${res.file_path}`
                : `Missing file: ${res.file_path} (Relink in Resources view)`
            }
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 font-semibold cursor-pointer transition-colors ${
              compact ? "py-1 text-[10px]" : "py-1 text-[11px]"
            } ${
              res.exists
                ? "bg-bg-surface border-border text-text-main hover:border-accent"
                : "wcag-warning-banner"
            }`}
          >
            {res.exists ? (
              <ResourceTypeIcon type={res.resource_type} className="h-3 w-3 text-accent shrink-0" />
            ) : (
              <AlertTriangle className="h-3 w-3 text-[#f59e0b] shrink-0" />
            )}
            <span className="truncate max-w-[160px]">{res.label}</span>
            {res.exists && (
              <ExternalLink className="h-2.5 w-2.5 text-text-muted shrink-0" />
            )}
          </button>
        ))}
      </div>
      {openError && (
        <div className="text-[11px] text-[#f59e0b] font-medium">{openError}</div>
      )}
    </div>
  );
}
