import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";

export type ToastVariant = "error" | "warning" | "info" | "success";

interface ToastItem {
  id: number;
  variant: ToastVariant;
  title?: string;
  message: string;
}

interface ToastContextValue {
  showToast: (message: string, variant?: ToastVariant, title?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const VARIANT_BORDER: Record<ToastVariant, string> = {
  error: "#ef4444",
  warning: "#f59e0b",
  info: "var(--accent)",
  success: "#22c55e",
};

function ToastIcon({ variant }: { variant: ToastVariant }) {
  switch (variant) {
    case "error":
      return <XCircle className="h-4 w-4 shrink-0 text-[#ef4444] mt-0.5" />;
    case "warning":
      return <AlertTriangle className="h-4 w-4 shrink-0 text-[#f59e0b] mt-0.5" />;
    case "success":
      return <CheckCircle2 className="h-4 w-4 shrink-0 text-[#22c55e] mt-0.5" />;
    default:
      return <Info className="h-4 w-4 shrink-0 text-accent mt-0.5" />;
  }
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());

  const dismiss = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
    };
  }, []);

  const showToast = useCallback(
    (message: string, variant: ToastVariant = "info", title?: string) => {
      const cleaned = message.trim();
      if (!cleaned) return;

      setToasts((prev) => {
        // Deduplicate identical active message
        if (prev.some((t) => t.message === cleaned && t.variant === variant)) {
          return prev;
        }
        const id = nextIdRef.current++;
        const duration = variant === "error" || variant === "warning" ? 7000 : 4500;
        const timer = window.setTimeout(() => {
          dismiss(id);
        }, duration);
        timersRef.current.set(id, timer);
        return [...prev.slice(-3), { id, variant, title, message: cleaned }];
      });
    },
    [dismiss]
  );

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}

      {/* Top-right toast stack (never overlaps Dashboard bottom-right Undo toast) */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed top-20 right-6 z-50 flex flex-col gap-2.5 w-full max-w-sm pointer-events-none"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              style={{ borderColor: VARIANT_BORDER[t.variant] }}
              className="pointer-events-auto rounded-xl bg-bg-surface border-2 shadow-2xl px-4 py-3 flex items-start gap-2.5"
            >
              <ToastIcon variant={t.variant} />
              <div className="min-w-0 flex-1">
                {t.title && (
                  <div className="text-xs font-bold text-text-main leading-tight mb-0.5">
                    {t.title}
                  </div>
                )}
                <div className="text-xs text-text-muted break-words leading-snug">
                  {t.message}
                </div>
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label="Dismiss notification"
                className="rounded p-0.5 text-text-muted hover:text-text-main cursor-pointer shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    return {
      showToast: () => {},
    };
  }
  return ctx;
}
