# 03 — Fixes Changelog (Branch: `fix/prelaunch-bugs`)

All fixes were committed cleanly on `fix/prelaunch-bugs` without touching `master` (`c675ada`):

1. **`a2497cd` — `fix(security,sync): add shared hubBackend with RBAC, DM privacy, CAS versioning, and file limits`**
   - Created `lib/hubBackend.js` and refactored both `api/index.js` and `server.js` to share one codebase.
   - Added environment-aware database isolation (`VERCEL_ENV === 'preview'` -> `brahman_hub_preview`; production -> `brahman_hub`; tests -> in-memory/mock).
   - Added `X-Actor-Id` RBAC enforcement (`403`), DM privacy filtering (`GET /api/state`), `?backup=1` admin export gate, strict ID/URL/file-size (`1.5 MB` file / `8.5 MB` total) validation (`400`/`413`), and last-admin lockout protection.
   - Added MongoDB `version` compare-and-swap retry loop (`MAX_CAS_RETRIES = 6`), deep sub-item merging (`steps`, `subtasks`, `reactions`), `?sinceVersion=` lightweight polling, `GET /api/files/:id` on-demand download, and `maxPoolSize: 5`.

2. **`5d78219` — `fix(sync,ux): add client sync queue, RBAC UI guards, IST dates, step edit/reorder, and 100dvh mobile layout`**
   - Updated `index.html` (and synced `bhramaan team hub code.txt`) with `syncInFlight`/`syncQueued` serialization, advancing `lastCloudState` only after `res.ok`, and re-applying newer local deltas.
   - Added `document.hidden` polling pause, `visibilitychange` resume, `isPolling` + 10s `AbortController`, `pendingRender` flush on `focusout`/`closeModal`, and scroll position preservation.
   - Added matching UI RBAC guards (read-only view for other students' TrackSheets/Tasks, Admin-only backup/restore), strict ID slug sanitization, `http(s)://` URL checks, and `safe()` escaping.
   - Added IST (`Asia/Kolkata`) `DD/MM/YYYY` formatting, Overdue task badges, TrackSheet step edit modal + `▲`/`▼` reorder + auto-clearing `mentorApproved` on untick/edit, Task edit modal, random 14-char Jitsi room tokens, `100dvh` mobile layout, `Escape`/backdrop modal close, notification outside-click close, topbar `#syncStatusPill`, and `aria-label`s.

3. **`c67f7fd` — `test: add API, 12-user concurrency, and Chrome/Edge mobile+desktop e2e test suites`**
   - Added `npm test` script in `package.json`, gitignored `backups/`, `brahman-team-hub/`, and `.tmp*` in `.gitignore`, and created `tests/api.test.js`, `tests/concurrency.test.js`, and `tests/e2e.test.js`.

4. **Hotfix (`BUG-21` & `BUG-22`) — Legacy MongoDB Version CAS & Profile-Switch Sync Isolation**
   - Updated `lib/hubBackend.js` (`MAX_CAS_RETRIES = 15`, legacy unversioned document `$or: [{ version: { $exists: false } }, { version: null }]` filter upgrading to `version: 2`, and safe handling of concurrent `_reactionPatch` / `_attendancePatch` when target item was just deleted).
   - Updated `index.html` (and `bhramaan team hub code.txt`) with `sanitizeClientOpsForActor`, `userSwitchSeq` + clean state isolation in `switchUser`, `syncFromCloud(true)` bypass of `isPolling`, persistent `_reactionPatch` / `_attendancePatch` until sync completion, and automatic rebase + backoff retry on `409`/5xx responses.
   - Added regression tests in `tests/concurrency.test.js` and `tests/e2e.test.js` (`10/10` passing).
