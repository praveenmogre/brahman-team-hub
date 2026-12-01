# 04 — Test Report

## 1. Test Suites Added (Zero Extra NPM Dependencies)

- **Command:** `npm test` (`node --test tests/*.test.js`)
- **Database Isolation:** All tests run locally with `MONGODB_URI=""` against isolated in-memory state + a mocked MongoDB collection adapter (`_setMockCollection`). Production MongoDB Atlas is **never** written to during testing.
- **Note on Windows Sandbox:** Running `npm test` requires `BypassSandbox: true` on Windows because `node:test` binds/connects to ephemeral `127.0.0.1` loopback TCP ports (`EACCES` under standard sandbox).

| Suite | File | Scope |
| :--- | :--- | :--- |
| **API, RBAC, Validation & Backup Restore** | `tests/api.test.js` | `/api/health`, `resolveDbName` preview vs prod, `?sinceVersion=` unchanged check, restoring `backups/prod_backup_2026-12-01.json` into isolated test state, `403` RBAC checks, DM privacy filtering, `javascript:` URL & bad ID rejection (`400`), `1.5 MB` file cap (`413`), `/api/files/:id` download, and last-admin lockout protection. |
| **Concurrency & CAS Locking** | `tests/concurrency.test.js` | Mocked MongoDB CAS retry test injecting 2 concurrent version conflicts (`matchedCount: 0`) + **12 concurrent simulated users** running parallel chats, TrackSheet step ticks, reactions on the same shared message, and polling. |
| **Cross-Browser E2E (Chrome & Edge)** | `tests/e2e.test.js` | Launches `server.js` + real headless Google Chrome (`1280×800` desktop & `360×800` Android mobile) and Microsoft Edge via CDP: tests consecutive chat sends, Mentor rank changes vs student read-only view, TrackSheet verification reset on untick, cross-student isolation, `O'Connor` ID sanitization, all 3 themes, IST `DD/MM/YYYY` dates, mobile drawer toggle, and CDP offline network simulation. |

## 2. Pre-Fix Reproduction Evidence

Before the fixes, running the checks against `c675ada` confirmed:
- Student (`Member`) API requests were accepted with `200` for `fullState` restore, `announcements`, `roster` rank/XP edits, forged `senderId`, and cross-student TrackSheet edits; `GET /api/state` exposed all `directMessages` to every user.
- `tests/concurrency.test.js` failed immediately because `lib/hubBackend.js` did not exist and `api/index.js` performed unguarded read-modify-write without CAS locking or sub-item merging.
- `index.html` left `mentorApproved: true` when a student unticked a verified step, generated raw-quote IDs for names like `O'Connor`, skipped `pendingRender` permanently on input blur, and lacked `100dvh` mobile support and `?sinceVersion` polling.

## 3. Latest Post-Fix Test Run Output (`npm test`)

- **Result:** **9 passed, 0 failed** (`8133.59ms` total across all 3 suites):
  - `GET /api/health reports online and isolated test mode`: **PASS** (`56ms`)
  - `Preview environment selects separate preview DB name`: **PASS** (`0.3ms`)
  - `Seed workspace, sinceVersion unchanged check, and backup restore from prod snapshot`: **PASS** (`58ms`)
  - `RBAC: blocks student privilege escalation, cross-user tampering, and DM eavesdropping`: **PASS** (`36ms`)
  - `Validation: rejects javascript: file URLs, bad IDs, and oversized files; serves files on demand`: **PASS** (`52ms`)
  - `Admin lockout protection: cannot delete or demote the last Host/Teacher`: **PASS** (`7ms`)
  - `Mocked MongoDB CAS retries on version conflicts without losing concurrent edits`: **PASS** (`6ms`)
  - `12 concurrent users sending chats, reactions, tasks, and polling lose zero updates`: **PASS** (`642ms`; 37/37 messages, 12/12 TrackSheets, 12/12 concurrent reactions on `m-shared`, `p95 < 200ms`)
  - `E2E Chrome & Edge: Chat consecutive sends, Mentor ranks, RBAC UI, Themes, Mobile, Slow 3G & Offline`: **PASS** (`7979ms`; 0 page errors)

## 4. Preview Deployment Status

- Vercel Preview browser E2E against `brahman_hub_preview` is **UNVERIFIED** until `fix/prelaunch-bugs` is pushed and Vercel finishes building the preview deployment (and only testable publicly if Vercel Deployment Protection is disabled for previews).
