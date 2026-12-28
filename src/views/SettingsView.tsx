import { BookOpen, Calendar, Database, Keyboard, Palette } from "lucide-react";
import { AppearancePanel } from "../components/settings/AppearancePanel";
import { CalendarSyncPanel } from "../components/settings/CalendarSyncPanel";
import { CurriculumInspector } from "../components/settings/CurriculumInspector";
import { DataPanel } from "../components/settings/DataPanel";
import { ShortcutsPanel } from "../components/settings/ShortcutsPanel";

export type SettingsTab =
  | "appearance"
  | "shortcuts"
  | "calendar_sync"
  | "data"
  | "curriculum";

interface SettingsViewProps {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
}

export function SettingsView({ activeTab, onTabChange }: SettingsViewProps) {
  return (
    <div className="space-y-5">
      <div className="segmented-track flex-wrap">
        <button
          type="button"
          onClick={() => onTabChange("appearance")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs cursor-pointer transition-colors ${
            activeTab === "appearance"
              ? "segmented-pill-active"
              : "font-medium text-text-muted hover:text-text-main"
          }`}
        >
          <Palette className="h-3.5 w-3.5" />
          Appearance
        </button>
        <button
          type="button"
          onClick={() => onTabChange("shortcuts")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs cursor-pointer transition-colors ${
            activeTab === "shortcuts"
              ? "segmented-pill-active"
              : "font-medium text-text-muted hover:text-text-main"
          }`}
        >
          <Keyboard className="h-3.5 w-3.5" />
          Shortcuts
        </button>
        <button
          type="button"
          onClick={() => onTabChange("calendar_sync")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs cursor-pointer transition-colors ${
            activeTab === "calendar_sync"
              ? "segmented-pill-active"
              : "font-medium text-text-muted hover:text-text-main"
          }`}
        >
          <Calendar className="h-3.5 w-3.5" />
          Calendar Sync
        </button>
        <button
          type="button"
          onClick={() => onTabChange("data")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs cursor-pointer transition-colors ${
            activeTab === "data"
              ? "segmented-pill-active"
              : "font-medium text-text-muted hover:text-text-main"
          }`}
        >
          <Database className="h-3.5 w-3.5" />
          Data
        </button>
        <button
          type="button"
          onClick={() => onTabChange("curriculum")}
          className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs cursor-pointer transition-colors ${
            activeTab === "curriculum"
              ? "segmented-pill-active"
              : "font-medium text-text-muted hover:text-text-main"
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          Curriculum Inspector
        </button>
      </div>

      {activeTab === "appearance" && <AppearancePanel />}
      {activeTab === "shortcuts" && <ShortcutsPanel />}
      {activeTab === "calendar_sync" && <CalendarSyncPanel />}
      {activeTab === "data" && <DataPanel />}
      {activeTab === "curriculum" && <CurriculumInspector />}
    </div>
  );
}
