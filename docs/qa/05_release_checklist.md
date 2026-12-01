# 05 — Release Checklist, Post-Release Smoke Test & Rollback Plan

## 1. Pre-Release Checklist (Before Merging `fix/prelaunch-bugs` to `master`)

- [ ] Confirm `backups/prod_backup_2026-12-01.json` (or a fresh export via **Backup & Cloud Sync → Export Complete Workspace (JSON)** as `Saachi`/`Jessica Mam`) is saved safely outside the repo.
- [ ] Confirm in Vercel Dashboard (**Settings → Environment Variables**) that `MONGODB_URI` is configured for Production (and Preview if using `brahman_hub_preview`).
- [ ] Run `npm test` locally on `fix/prelaunch-bugs` and confirm `9 pass, 0 fail`.
- [ ] Verify the Vercel Preview URL for `fix/prelaunch-bugs` loads cleanly on desktop and a mobile phone without console errors.
- [ ] Merge `fix/prelaunch-bugs` into `master` and push `master` (`git push origin master`) only after user approval.

## 2. Post-Release Smoke Test (First 10 Minutes After Deploy)

1. **Health Check:** Open `https://brahman-team-hub.vercel.app/api/health` → confirm `"status": "online"` and `"database": "MongoDB Atlas Connected (brahman_hub)"`.
2. **Existing Data Intact:** Open `https://brahman-team-hub.vercel.app/` → confirm existing TrackSheet(s) and all 12 roster members appear.
3. **Topbar Sync Indicator:** Confirm the top-right pill shows **`🟢 Synced`**.
4. **Team Chat (Client Bug #1):** Open **Team Chat**, send 3 messages back-to-back, confirm `#chatInput` stays pinned and focused. Send a **Direct Message** to `Jessica Mam` and verify `Vineet` cannot see it.
5. **Rankings (Client Bug #2):** Switch to `Jessica Mam` → **Rankings & Analytics** → move a student rank with `▲`/`▼` and test `✏️ XP`. Switch back to a student and verify rank controls are hidden.
6. **TrackSheet & Mentor Review:** Switch to a student, add/tick a step; switch to `Jessica Mam`, click **Verify**; switch back and untick → confirm `✅ Mentor Verified` clears.
7. **Mobile Check:** Open on a phone (or 360px devtools) → tap `☰`, switch tabs, confirm layout does not clip.

## 3. Rollback Plan (If Anything Goes Wrong After Release)

### Rollback Code (Instant, ~5 seconds)
1. Go to **Vercel Dashboard → `brahman-team-hub` → Deployments**.
2. Locate the previous working Production deployment (`c675ada`), click the **`...`** menu → **Instant Rollback**.
3. Alternatively via git: revert the merge commit on `master` and `git push origin master`.

### Rollback Database Data (~30 seconds)
1. Open the app, click **Switch** → **`Saachi` (Host)** or **`Jessica Mam` (Teacher)**.
2. Go to **Backup & Cloud Sync → Complete Workspace Backup & Restore**.
3. Click **Restore from JSON File** and select `backups/prod_backup_2026-12-01.json` (or your latest export) → confirm the prompt.
4. Reload the page on another device to confirm MongoDB Atlas restored the previous state.
