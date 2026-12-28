import { useEffect, useState } from "react";
import { GcalSyncProvider } from "./context/GcalSyncContext";
import { LiveCockpitProvider } from "./context/LiveCockpitContext";
import { ToastProvider } from "./context/ToastContext";
import { TeacherThemeProvider } from "./theme/ThemeContext";
import { ProjectorShell } from "./views/ProjectorShell";
import { TeacherShell } from "./views/TeacherShell";

function resolveRoute(): "teacher" | "projector" {
  const hash = window.location.hash.toLowerCase();
  return hash.startsWith("#projector") ? "projector" : "teacher";
}

export function App() {
  const [route, setRoute] = useState<"teacher" | "projector">(resolveRoute);

  useEffect(() => {
    if (!window.location.hash) {
      window.location.hash = "#teacher";
    }
    const onHashChange = () => setRoute(resolveRoute());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Stateless Projector route never mounts TeacherThemeProvider or LiveCockpitProvider.
  if (route === "projector") {
    return <ProjectorShell />;
  }

  return (
    <ToastProvider>
      <TeacherThemeProvider>
        <LiveCockpitProvider>
          <GcalSyncProvider>
            <TeacherShell />
          </GcalSyncProvider>
        </LiveCockpitProvider>
      </TeacherThemeProvider>
    </ToastProvider>
  );
}

export default App;
