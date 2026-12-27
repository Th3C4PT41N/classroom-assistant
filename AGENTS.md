# Project Rules: Classroom Assistant (Tauri v2)

## Stack
- Backend: Rust (Tauri v2), SQLite via `tauri-plugin-sql` (or `rusqlite` in Rust commands—pick one and stay consistent; prefer `rusqlite` bundled in Rust commands for full transactional control and zero JS SQL injection/async race issues).
- Frontend: React + TypeScript + Tailwind CSS (Vite).
- Routing: Single React bundle with hash routes (`#teacher` and `#projector`).

## Hard Architectural Invariants
1. **Dual-Monitor Single Source of Truth:** Only the Teacher window reads/writes SQLite. The Projector window is a stateless high-contrast renderer receiving live state via Tauri events (`projector:update`).
2. **Curriculum JSONs Are Read-Only Assets:** Never hardcode textbook units or lessons in Rust or TS. Load `manifest.json` and the 7 textbook JSON files from bundled resources. Treat `lesson_id` as an opaque string key—never parse week numbers from `lesson_id`.
3. **Theme Engine:** All UI colors must use CSS custom properties (`--bg-main`, `--bg-surface`, `--text-main`, `--text-muted`, `--accent`, `--border`). Never hardcode raw slate/gray/white Tailwind colors on layout containers.
4. **Protected Semantic Status Colors:** Seating chart markers (Green=Good, Yellow=Noisy, Red=Misbehavior, Black=Disinterest with high-contrast light border, Purple=Task) and attendance badges must use fixed semantic colors with visible outlines so they stay readable on any custom theme.
5. **Verification Gate:** After every change, run `npm run build` and `cargo check` inside `src-tauri` and fix all errors before finishing.