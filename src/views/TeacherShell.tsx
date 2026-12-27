import { useState } from "react";
import {
  Calendar,
  FolderOpen,
  GraduationCap,
  Grid3X3,
  LayoutDashboard,
  Moon,
  Play,
  Settings,
  Sun,
  Users,
} from "lucide-react";
import { useLiveCockpit } from "../context/LiveCockpitContext";
import { useTheme } from "../theme/ThemeContext";
import { CalendarHolidaysView } from "./CalendarHolidaysView";
import { ClassesRostersView } from "./ClassesRostersView";
import { DashboardView } from "./DashboardView";
import { GradebookView } from "./GradebookView";
import { LiveCockpitView } from "./LiveCockpitView";
import { ResourcesView } from "./ResourcesView";
import { SeatingChartView } from "./SeatingChartView";
import { SettingsView, type SettingsTab } from "./SettingsView";

export type NavSection =
  | "dashboard"
  | "classes"
  | "seating"
  | "cockpit"
  | "gradebook"
  | "resources"
  | "calendar"
  | "settings";

const PRIMARY_NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "classes", label: "Classes & Rosters", icon: Users },
  { id: "seating", label: "Seating Chart", icon: Grid3X3 },
  { id: "cockpit", label: "Live Cockpit", icon: Play },
  { id: "gradebook", label: "Gradebook", icon: GraduationCap },
  { id: "resources", label: "Resources", icon: FolderOpen },
  { id: "calendar", label: "Calendar & Holidays", icon: Calendar },
];

const SETTINGS_NAV_ITEM: {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
} = { id: "settings", label: "Settings", icon: Settings };

const ALL_NAV_ITEMS = [...PRIMARY_NAV_ITEMS, SETTINGS_NAV_ITEM];

export function TeacherShell() {
  const [activeNav, setActiveNav] = useState<NavSection>("dashboard");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [projectorNotice, setProjectorNotice] = useState<string | null>(null);

  const { config, activeTeacherThemeName, selectTeacherPreset } = useTheme();
  const {
    classesQueue,
    activeClassId,
    setActiveClassId,
    projectorOpen,
    launchProjector,
    closeProjector,
  } = useLiveCockpit();

  const currentItem = ALL_NAV_ITEMS.find((i) => i.id === activeNav) ?? PRIMARY_NAV_ITEMS[0];
  const isLightPreset =
    config.teacherPresetId === "clean-light" || config.teacherPresetId === "warm-paper";

  const handleToggleProjector = async () => {
    try {
      if (projectorOpen) {
        await closeProjector();
      } else {
        await launchProjector();
      }
      setProjectorNotice(null);
    } catch (err) {
      setProjectorNotice(String(err));
    }
  };

  const handleProjectorPillClick = () => {
    if (activeNav !== "cockpit") {
      setActiveNav("cockpit");
      return;
    }
    void handleToggleProjector();
  };

  const handleQuickThemeToggle = () => {
    selectTeacherPreset(isLightPreset ? "obsidian-bento" : "clean-light");
  };

  const renderRailButton = (item: {
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }) => {
    const Icon = item.icon;
    const active = activeNav === item.id;
    return (
      <div key={item.id} className="relative group flex justify-center">
        <button
          type="button"
          onClick={() => setActiveNav(item.id)}
          aria-label={item.label}
          aria-current={active ? "page" : undefined}
          className={`h-10 w-10 rounded-xl flex items-center justify-center transition-all cursor-pointer ${
            active
              ? "bg-text-main text-bg-main shadow-xs"
              : "text-text-muted hover:text-text-main hover:bg-bg-elevated"
          }`}
        >
          <Icon className="h-[18px] w-[18px] stroke-[1.9]" />
        </button>
        <div
          role="tooltip"
          className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-3 z-50 rounded-lg bg-bg-elevated border border-border px-2.5 py-1.5 text-xs font-semibold text-text-main whitespace-nowrap shadow-xl opacity-0 group-hover:opacity-100 transition-opacity"
        >
          {item.label}
        </div>
      </div>
    );
  };

  return (
    <div className="h-screen w-full flex bg-bg-main text-text-main overflow-hidden">
      {/* Slim Vertical Icon Rail (68px) */}
      <aside className="w-[68px] shrink-0 bg-bg-surface border-r border-border flex flex-col items-center py-3.5 justify-between z-30">
        {/* Brand Mark */}
        <button
          type="button"
          onClick={() => setActiveNav("dashboard")}
          title="Classroom Assistant"
          className="h-10 w-10 rounded-xl bg-bg-elevated border border-border flex items-center justify-center text-accent font-extrabold text-xs tracking-tight hover:border-accent transition-colors cursor-pointer shrink-0"
        >
          CA
        </button>

        {/* Primary Nav Group */}
        <nav
          aria-label="Primary navigation"
          className="flex-1 flex flex-col items-center justify-start pt-6 space-y-1.5 w-full"
        >
          {PRIMARY_NAV_ITEMS.map(renderRailButton)}
        </nav>

        {/* Bottom-Anchored Settings */}
        <div className="mt-auto pt-3 border-t border-border w-full flex flex-col items-center">
          {renderRailButton(SETTINGS_NAV_ITEM)}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Slim Top Utility Header (56px) */}
        <header className="h-14 shrink-0 bg-bg-surface border-b border-border px-5 flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-center gap-3">
            <h1 className="text-base font-semibold tracking-tight text-text-main truncate">
              {currentItem.label}
            </h1>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Quick Class Switcher Pill */}
            {classesQueue.length > 0 && (
              <select
                value={activeClassId ?? ""}
                onChange={(e) => setActiveClassId(e.target.value)}
                aria-label="Quick class switcher"
                className="hidden sm:block rounded-full bg-bg-elevated border border-border px-3.5 py-1.5 text-xs font-medium text-text-main max-w-[200px] truncate hover:border-accent focus:outline-none focus:ring-2 focus:ring-accent cursor-pointer transition-colors"
              >
                {classesQueue.map((c) => (
                  <option key={c.class_id} value={c.class_id}>
                    {c.class_name}
                  </option>
                ))}
              </select>
            )}

            {/* Live Projector Status Pill */}
            <button
              type="button"
              onClick={handleProjectorPillClick}
              title={
                activeNav === "cockpit"
                  ? projectorOpen
                    ? "Close Projector"
                    : "Launch Projector"
                  : "Open Live Cockpit"
              }
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                projectorOpen
                  ? "border-[#34d399]/50 bg-[#34d399]/10 text-text-main hover:border-[#34d399]"
                  : "bg-bg-elevated border-border text-text-muted hover:border-accent hover:text-text-main"
              }`}
            >
              {projectorOpen ? (
                <span
                  className="inline-block h-2 w-2 rounded-full shrink-0"
                  style={{ backgroundColor: "#34d399" }}
                />
              ) : (
                <span className="inline-block h-2 w-2 rounded-full border border-text-muted shrink-0" />
              )}
              <span>{projectorOpen ? "Live" : "Closed"}</span>
            </button>

            {/* Quick Theme Preset Toggle */}
            <button
              type="button"
              onClick={handleQuickThemeToggle}
              title={`Theme: ${activeTeacherThemeName} — Click to toggle ${
                isLightPreset ? "Obsidian Bento" : "Clean Light"
              }`}
              aria-label={`Toggle theme between Obsidian Bento and Clean Light (current: ${activeTeacherThemeName})`}
              className="inline-flex items-center gap-1.5 rounded-full bg-bg-elevated border border-border px-3 py-1.5 text-xs font-medium text-text-main hover:border-accent cursor-pointer transition-colors"
            >
              {isLightPreset ? (
                <Moon className="h-3.5 w-3.5 text-accent" />
              ) : (
                <Sun className="h-3.5 w-3.5 text-accent" />
              )}
              <span className="hidden md:inline max-w-[110px] truncate">
                {activeTeacherThemeName}
              </span>
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-5 lg:p-6">
          {projectorNotice && (
            <div className="wcag-warning-banner rounded-xl px-4 py-2.5 text-xs mb-4">
              Projector window notice: {projectorNotice}
            </div>
          )}

          {activeNav === "dashboard" && (
            <DashboardView onOpenClasses={() => setActiveNav("classes")} />
          )}

          {activeNav === "classes" && <ClassesRostersView />}

          {activeNav === "seating" && <SeatingChartView />}

          {activeNav === "cockpit" && <LiveCockpitView />}

          {activeNav === "gradebook" && <GradebookView />}

          {activeNav === "resources" && <ResourcesView />}

          {activeNav === "calendar" && <CalendarHolidaysView />}

          {activeNav === "settings" && (
            <SettingsView activeTab={settingsTab} onTabChange={setSettingsTab} />
          )}
        </main>
      </div>
    </div>
  );
}
