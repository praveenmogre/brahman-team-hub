# 01 — Architecture & Top Risks

## 1. Repository & System Map

| Component | Path | Purpose |
| :--- | :--- | :--- |
| **Frontend SPA** | `index.html` | Single-file HTML/CSS/JS application (~3,100 lines) containing 15 views, modal system, localStorage cache (`brahman_master_v2`, `brahman_local_prefs`), and delta-sync polling loop. |
| **Shared Backend Core** | `lib/hubBackend.js` | Shared Express business logic: MongoDB connection pooling (`maxPoolSize: 5`), environment-aware database selection (`brahman_hub` vs `brahman_hub_preview`), CAS optimistic locking (`version`), RBAC enforcement, DM filtering, and file size/URL validation. |
| **Vercel Serverless Entry** | `api/index.js` | Serverless wrapper exposing `GET /api/state`, `POST /api/state`, `GET /api/files/:id`, and `GET /api/health` with a `4mb` JSON body limit. |
| **Express Server (Local / Render)** | `server.js` | Standalone Node/Express server serving static assets and `/api/*` routes for local dev, automated E2E tests, and Render (`render.yaml`). |
| **Deployment Config** | `vercel.json`, `render.yaml`, `package.json` | Rewrites `/api/*` to `api/index.js` and `/*` to `index.html`. Zero external test dependencies; uses built-in `node:test`. |
| **Automated Tests** | `tests/api.test.js`, `tests/concurrency.test.js`, `tests/e2e.test.js` | API/RBAC/backup tests, 12-user concurrency & CAS conflict retry tests, and headless Chrome/Edge desktop + mobile E2E tests. |

## 2. Data Model & Storage
- **MongoDB Collection:** `workspace`, single document `{ id: 'main_hub', version: Number, state: Object, updatedAt: Date }`.
- **Shared Collections in `state`:** `roster`, `projects`, `tasks`, `tracksheets`, `channels`, `messages`, `directMessages`, `meetings`, `announcements`, `files`, `notes`, `notifications`.
- **Client-Only Preferences (`brahman_local_prefs`):** `currentUser`, `activeTab`, `theme` (never synced to MongoDB).
- **Files:** Binary uploads (`<= 1.5 MB` / `2,150,000` base64 chars, capped at `8.5 MB` total) are stored on `files[].dataUrl`, stripped from normal `GET /api/state` responses (`hasData: true`), and fetched on demand via `GET /api/files/:id`.

## 3. Identity & Polling
- **Identity:** Name-picker login (`Saachi` Host, `Jessica Mam` Teacher, 10 student `Member` profiles) with no passwords. Client sends `X-Actor-Id` header on API requests.
- **Polling:** Every `5000ms` when `!document.hidden`, sending `?sinceVersion=<syncVersion>` so unchanged polls return `{ unchanged: true }` without re-downloading data, and flushing immediately on `visibilitychange`.

## 4. Top Remaining Risks & Free-Tier Capacity Estimates

1. **No Password Authentication (Accepted Known Limitation):**
   - `X-Actor-Id` is trusted from the client. Anyone with the URL can switch to `Jessica Mam` or `Saachi` in the UI or forge `X-Actor-Id` in HTTP requests. See `06_decisions_needed.md` for lightweight PIN mitigations.
2. **16 MB MongoDB BSON Document Limit:**
   - Because all collections live in `workspace.main_hub`, we enforced an `8.5 MB` cap on embedded `dataUrl` files so text data (tasks, chats, TrackSheets) always has ~7.5 MB of headroom. Heavy files should use Google Drive links.
3. **Vercel Hobby Limits (12 Users):**
   - With `document.hidden` pause and `?sinceVersion`, 12 students active 2 hours/day generate ~`12 * 720 * 2 * 30 ≈ 518,400` lightweight function invocations/month (previously ~6.2M if tabs stayed open 24/7). Still, Vercel Hobby includes 1M invocations/month — leaving tabs open continuously by all 12 students can approach that cap unless poll interval is tuned or tabs close.
4. **MongoDB Atlas M0 (512 MB Storage, 500 Max Connections):**
   - `maxPoolSize: 5` prevents connection exhaustion across Vercel serverless instances. Text data for 12 users uses `< 5 MB`/year; embedded files are capped at `8.5 MB`.
5. **Jitsi Public Server (`meet.jit.si`):**
   - Free public rooms have no SLA and occasionally enforce a 5-minute or lobby prompt depending on Jitsi load; random 14-char room tokens prevent unauthorized strangers from guessing meeting URLs.
6. **Git History Secret Hygiene (UNVERIFIED on Remote Account):**
   - Production `MONGODB_URI` is stored in Vercel Environment Variables (not committed to git). Note: `git log` history contains no hardcoded `MONGODB_URI` strings (only the `.env.example` placeholder). However, the Atlas password was pasted in chat during initial setup — rotating the Atlas DB password in MongoDB Atlas + Vercel is recommended as standard hygiene.
