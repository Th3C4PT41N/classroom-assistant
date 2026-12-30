# Classroom Assistant

An offline-first Windows desktop application for classroom management, curriculum progression tracking, and dual-monitor live projection. Built with **Tauri v2**, **React**, **TypeScript**, **Tailwind CSS v4**, **Rust**, and bundled **SQLite** (`rusqlite`).

## Core Features

- **Dashboard ("Today's Queue")**
  - Holiday-aware next session date projection derived from each class's weekly timetable and saved breaks.
  - Segmented vertical tick-bar syllabus progress meter, unit/lesson type badges, and carry-over indicators.
  - One-click **Lesson Finished** button with a 5-second **Undo** toast, plus **Overflow**, **Skip**, and **Insert Session** actions.
  - **Curriculum Tree** drawer showing all units/lessons with projected dates, log history, **Jump Here**, and transactional **Reset Progression** (with confirmation dialog).
  - Interactive mini schedule calendar highlighting today, teaching days, and hatched holiday/off days alongside quick weekly completion and upcoming holiday stats.

- **Classes & Rosters**
  - Full CRUD for classes, grade-filtered textbook selection, and weekly weekday/time schedule slots.
  - Sequential administrative `roster_order` numbering with up/down reordering.
  - Bulk paste and `.csv` roster import with automatic stripping of leading numbers/bullets, trimming, blank-line removal, and live preview.

- **Seating Chart**
  - Configurable paired-desk grid (`L` / `R` seats) with **Board at Top / Bottom** toggle and **Auto-Seat Unseated**.
  - Pointer Events drag-and-drop (click vs. drag separation with floating ghost pill) supporting assign, swap, move, and unseat across the desk grid and collapsible Unseated sidebar.
  - Per-session attendance (`Present`, `Absent`, `Late`), participation counter, session notes, and fixed high-contrast semantic status markers (Green=Good, Yellow=Noisy, Red=Misbehavior, white-bordered Black=Disinterest, sticky Purple=Task).

- **Live Classroom Cockpit & Dual-Monitor Projector**
  - Dedicated stateless `#projector` window supporting borderless fullscreen on a secondary monitor or floating preview mode (`1024×600`).
  - **Lesson Header**, **Countdown / Stopwatch Timer** (presets, custom duration, final-30s color shift, synthesized Web Audio chime), **Canvas Spinning Wheel Picker** (auto-excludes students marked absent today, no-repeat cycle), **Group Maker** (Desk Partners or random groups of 3/4/5), **Big Text Scratchpad**, and **Blackout Curtain**.
  - Customizable global Windows shortcuts (`Ctrl+Alt+T` Timer, `Ctrl+Alt+P` Pick Student, `Ctrl+Alt+B` Blackout) managed under **Settings > Shortcuts**.

- **Gradebook & Participation / Extra Rubric**
  - Semester 1 & 2 spreadsheet views with customizable columns (rename, percentage weight, max score, reorder, delete) and live `Total: 100%` indicator.
  - Keyboard-navigable grid (`Enter`, `Tab`, arrow keys), inline validation, live `/20` weighted student averages, sticky class average footer, and UTF-8 BOM CSV export.
  - **Participation / Extra (`/20`) Rubric Calculator** powered by live `student_session_events` (Behavior/Absence, Homework, Participation, and Notebook `/5` each), configurable semester date ranges & deltas, rounding modes (`exact`, `0.25`, `0.5`), manual override with reset-to-auto, and auto-sync to the linked Gradebook column.
  - **Export for Massar (`.xlsx`)**: Lossless ZIP/XML round-trip patching of user-supplied official Massar templates stored privately inside the app data directory (`<app_data_dir>/massar_templates/`), preserving workbook/sheet protections, hidden sheets, styles, and `<extLst>` validations. Supports multi-quiz `/20` averaging, half-to-even rounding, partial-average warnings, dynamic row 15 `#x#` marker detection, and persistent Massar code matching.

- **Student Profile Drawer**
  - Unified slide-over drawer accessible from Classes & Rosters, Seating Chart seat popovers, and Gradebook (`Main Grades` & `Participation / Extra`).
  - Shows `#roster_order`, optional saved `massar_code`, seat assignment, inline sticky Purple task editor, attendance/behavior/participation KPIs, Extra Rubric breakdown with live formula preview, grades snapshot, and `This Semester | All Time` session timeline with inline edit & delete.

- **Lesson-Linked Local Resources**
  - Pin local files (HTML slide decks, PDFs, docs, audio) or folders to any textbook lesson keyed by opaque `lesson_id`.
  - Live file-existence checks with relink prompts, plus one-click resource launch chips inside the Dashboard and Live Cockpit.

- **Calendar, Holidays & Google Calendar Sync**
  - Manage single-day and multi-day holidays, strikes, or breaks that are automatically skipped by Dashboard schedule projections.
  - Optional push-only **Google Calendar sync** (**Settings > Calendar Sync**) using OAuth 2.0 PKCE loopback and Windows Credential Manager (`keyring`). Pushes upcoming class sessions with target lessons and `sub_points` into a dedicated `"Classroom Assistant"` secondary calendar, with deterministic reconciliation, auto-sync option, and a **Clear Calendar** button.

- **Themes & Data Management**
  - CSS custom property theme engine with 6 built-in presets (`Obsidian Bento`, `Slate Dark`, `Clean Light`, `Midnight Blue`, `Warm Paper`, `Projector High-Contrast`), custom hex pickers with live WCAG contrast checks, and an independent **Projector Theme Override**.
  - Consistent SQLite snapshot backup (`VACUUM INTO`) and validated database restore under **Settings > Data**.
  - **Curriculum Inspector** under **Settings** to browse all loaded textbooks and unit/week/lesson counts.

## Tech Stack & Architecture

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS v4, Lucide icons (`#teacher` and `#projector` hash routes in a single bundle).
- **Backend:** Rust (Tauri v2), `rusqlite` (`bundled`), `zip`, `quick-xml`, `reqwest` (rustls), `keyring` (Windows Credential Manager), `tauri-plugin-dialog`, `tauri-plugin-fs`, `tauri-plugin-opener`, `tauri-plugin-global-shortcut`.
- **Dual-Monitor Single Source of Truth:** Only the Teacher window (`#teacher`) reads and writes SQLite. The Projector window (`#projector`) is a stateless high-contrast renderer fed by Tauri `projector:update` events and cached state.
- **Local Storage:** All user data lives locally in `classroom_assistant.db` inside the Tauri app data directory (plus private imported Massar templates under `massar_templates/`). Optional Google Calendar credentials are stored in Windows Credential Manager—never committed or logged.
- **Read-Only Bundled Curricula:** Textbook JSONs are loaded from `src-tauri/resources/curricula/` and bundled via `tauri.conf.json`. `lesson_id` values are treated as opaque string keys.
- **Theme Engine:** All UI layout colors use CSS custom properties (`--bg-main`, `--bg-surface`, `--bg-elevated`, `--text-main`, `--text-muted`, `--accent`, `--border`), while seating markers and attendance badges use protected fixed semantic colors.

## Prerequisites (Windows)

- Windows 10/11 with Microsoft Edge WebView2 Runtime
- Node.js v20+ and npm
- Rust toolchain via `rustup`
- Visual Studio Build Tools 2022 (Desktop development with C++)

## Development & Build Commands

```bash
# Install frontend dependencies
npm install

# Run the desktop app in development mode
npm run tauri dev

# Type-check and build frontend assets
npm run build

# Check and test the Rust backend
cd src-tauri
cargo check
cargo test

# Build the Windows release binary and installers (.exe / .msi)
npm run tauri build
```

## Bundled Curricula & Adding Textbooks

The app bundles 7 Moroccan high-school English textbook plans under `src-tauri/resources/curricula/`, enriched with lesson target `sub_points`:

- **Common Core (`common_core`):** Al Massar, Outlook, Visa to the World
- **1st Year Bac (`1st_bac`):** Gateway to English 1, Ticket to English 1
- **2nd Year Bac (`2nd_bac`):** Gateway to English 2, Ticket to English 2

To add a new textbook:
1. Place its planning JSON file in `src-tauri/resources/curricula/`.
2. Add an entry (`id`, `title`, `grade`, `default_sessions_per_week`, `file`) to `src-tauri/resources/curricula/manifest.json`.
3. Restart `npm run tauri dev` (or rebuild with `npm run tauri build`). Keep every `lesson_id` unique within its textbook—it is treated strictly as an opaque key.
