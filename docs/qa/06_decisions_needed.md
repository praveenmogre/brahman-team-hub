# 06 — Decisions Needed From You & the Client

## 1. Login Security (Known No-Password Limitation) — *Decision Needed*
Because login is currently a name picker (`Switch`), any student who opens the app can switch into `Jessica Mam` (Teacher) or `Saachi` (Host) and pass `X-Actor-Id` checks. **We kept this unchanged per your rules**, and recommend choosing one of these low-friction options:

| Option | Effort | Trade-Offs | Recommendation |
| :--- | :--- | :--- | :--- |
| **A. Shared 4-digit Team Passcode + Separate Mentor/Host PIN** | Small (~2 hours) | Students enter one easy class code once (remembered in browser); `Jessica Mam` & `Saachi` enter a secret 4-digit PIN verified on the server (`POST /api/auth/verify`). Zero forgotten student passwords, stops accidental/playful mentor impersonation. | **Recommended** for a school team |
| **B. Individual 4-digit PIN per Member** | Medium (~4 hours) | Full per-student isolation (prevents students opening each other's DMs), but mentor/host will occasionally need to reset forgotten student PINs in Admin. | Best if private 1-on-1 DMs are sensitive |
| **C. Keep No Passwords (Status Quo)** | Zero | Fastest for classroom demo, but relies 100% on student honor system. | Only for short-term trusted demos |

## 2. Data Retention & Free-Tier Cleanup Policy — *Decision Needed*
- **Chat Messages & Notifications:** Currently retained forever inside `workspace.main_hub`. With 12 active students over a full semester, old notifications and thousands of chat messages could slowly bloat the 16 MB single-document limit.
  - **Recommended:** Add an auto-trim rule (e.g., keep latest `500` channel messages, latest `100` notifications, and archive/prune dismissed notifications older than 30 days).
- **Embedded File Uploads (`files[].dataUrl`):** Currently capped at `1.5 MB` per file and `8.5 MB` total across the whole hub.
  - **Recommended:** Keep the `8.5 MB` cap and instruct students to paste **Google Drive links** for all videos, CAD models, and multi-page PDFs.

## 3. Automated Off-Platform Backups
- **Current State:** In-app JSON backup (`Export Complete Workspace`) exists for `Host`/`Teacher`, and we captured `backups/prod_backup_2026-12-01.json`.
- **Recommendation:** Ask `Saachi` or `Jessica Mam` to click **Export Complete Workspace (JSON)** once a week (every Friday), or set up a free GitHub Action cron job that calls `GET /api/state?backup=1` with `X-Actor-Id: saachi` once a day into a private backup repo/artifact (requires adding a secret token if PINs are enabled).
- **Credential Rotation:** Since the Atlas database password was shared in plain text during setup, rotate the `rajdhage9_db_user` password in MongoDB Atlas and update `MONGODB_URI` in Vercel Settings when convenient.
